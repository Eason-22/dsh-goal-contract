/**
 * lane-ledger-count：改动记录「一条都不砍」+ 筛选 / 加载全部迁进浮窗后的行为守卫。
 *
 * ★ 历史病根：仪表盘第三列台账曾经「只显示 5 条」；修法是 visibleRows 有几条画几条，
 *   并套自己的滚动容器。现在第三列已删，改动记录改为左卡标题右侧入口打开的浮窗：
 *   - 全部变更行原样复用 visibleRows（已按 ledgerFilter 过滤），一条不砍；
 *   - 列表容器 panel-changes-body 带 overflowY: auto + maxHeight（不撑爆浮窗）；
 *   - 「全部 / 仅主代理 / 仅子代理」筛选迁进浮窗，点击只改显示、不重新取数；
 *   - 裁剪提示与「加载全部」（entryLimit: 0）迁进浮窗；已到硬上限时不再给按钮。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createGoalPanel,
    filterLedgerRows,
    PANEL_ENTRY_HARD_LIMIT,
} from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'src', 'client.js'), 'utf8');

const CONTRACT = {
    objective: '把目标面板的台账对上数',
    allow: ['src/**'],
    deny: [],
    acceptance: [{ title: '台账条数对得上', milestones: [{ title: '子里程碑甲' }] }],
};

const SOURCES = {
    's-root': { role: 'root', label: '队长', parentLabel: '' },
    's-member': { role: 'member', label: 'ui2', parentLabel: '队长' },
};

// ★ 12 条**可见**记录（kind 全在 LEDGER_VISIBLE_KINDS 白名单里：`declare` / `amend`），时刻一条比一条晚。
//   每 3 条里有 1 条属于子代理（s-member）：8 条主代理 + 4 条子代理，供筛选测试用。
const VISIBLE_ENTRIES = Array.from({ length: 12 }, (_one, index) => ({
    revision: index + 1,
    at: Date.UTC(2026, 0, 2, 3, index, 0),
    kind: index % 2 === 0 ? 'amend' : 'declare',
    from: CONTRACT,
    to: CONTRACT,
    reason: `可见记录第 ${index + 1} 条`,
    goalId: index % 3 === 2 ? 's-member' : 's-root',
}));

// ★ 对照用的**不可见**记录：kind='ack' 不在白名单里 ⇒ 任何时候都不许出现在改动记录上。
const HIDDEN_ENTRY = {
    revision: 99,
    at: Date.UTC(2026, 0, 2, 4, 0, 0),
    kind: 'ack',
    from: CONTRACT,
    to: CONTRACT,
    reason: '这条不该出现在台账上',
    goalId: 's-root',
};

const STATE = {
    contract: CONTRACT,
    revision: 2,
    entries: [...VISIBLE_ENTRIES, HIDDEN_ENTRY],
    sources: SOURCES,
    debts: [],
    queue: [],
    critic: {},
};

// 假 React：状态可改（点按钮 setState 后重新渲染 = 模拟真实交互），effect 不跑。
const hookValues = [];
let cursor = 0;
const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
        const i = cursor++;
        if (hookValues.length <= i) {
            hookValues[i] = typeof initial === 'function' ? initial() : initial;
        }
        const set = (next) => {
            hookValues[i] = typeof next === 'function' ? next(hookValues[i]) : next;
        };
        return [hookValues[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
};

/** 把渲染树摊平成节点数组。 */
const flatten = (root) => {
    const nodes = [];
    const walk = (node) => {
        if (Array.isArray(node)) {
            for (const one of node) walk(one);
            return;
        }
        if (!node || typeof node !== 'object') return;
        nodes.push(node);
        for (const child of node.children ?? []) walk(child);
    };
    walk(root);
    return nodes;
};

/** 全新渲染一帧（状态槽位清空）。 */
const renderFresh = (state = STATE, sessionId = 'lane-ledger-count') => {
    hookValues.length = 0;
    cursor = 0;
    hookValues[0] = state;
    return flatten(createGoalPanel(React)({ sessionId }));
};

/** 用当前状态槽位重渲（onClick 里的 setState 已写回槽位）。 */
const rerender = (sessionId = 'lane-ledger-count') => {
    cursor = 0;
    return flatten(createGoalPanel(React)({ sessionId }));
};

/** 一个节点**整棵子树**里的全部文字。 */
const subtreeText = (node) => {
    const out = [];
    const walk = (one) => {
        if (typeof one === 'string') { out.push(one); return; }
        if (Array.isArray(one)) { for (const item of one) walk(item); return; }
        if (!one || typeof one !== 'object') return;
        for (const child of one.children ?? []) walk(child);
    };
    walk(node);
    return out.join('');
};

const collect = (nodes, role) => nodes.filter((one) => one.props?.['data-role'] === role);

/** 从任意子树里递归找 data-role。 */
const collectDeep = (node, role, out = []) => {
    if (Array.isArray(node)) {
        for (const one of node) collectDeep(one, role, out);
        return out;
    }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collectDeep(child, role, out);
    return out;
};

/** 打开「改动记录」浮窗，返回新树的摊平节点。 */
const openChanges = (sessionId = 'lane-ledger-count') => {
    collect(renderFresh(STATE, sessionId), 'panel-changes-btn')[0].props.onClick();
    return rerender(sessionId);
};

// ★ 第 2 列「未完结事项」用的状态：**12 条待办**（6 条欠账 + 6 条未完结事项）。
const PENDING_DEBTS = Array.from({ length: 6 }, (_one, index) => ({
    id: `d-${index + 1}`,
    type: 'owed',
    status: 'open',
    at: 0,
    content: `欠账第 ${index + 1} 条`,
    evidence: '',
    dueHint: '',
    sessionId: '',
    source: 'user',
    check: '',
}));
const PENDING_QUEUE = Array.from({ length: 6 }, (_one, index) => ({
    id: `q-${index + 1}`,
    text: `待定第 ${index + 1} 条`,
    quote: `待定第 ${index + 1} 条`,
    hint: '',
    near: '',
    conf: 0.6,
    status: 'open',
    source: 'auto',
    at: 0,
}));
const PENDING_STATE = {
    ...STATE,
    debts: PENDING_DEBTS,
    queue: PENDING_QUEUE,
};

// ★★ 2026-12-26（B+C / t23 徽章）：src/client.js 里唯一允许的「取前 5」——
//   taskReadinessBadgeNode 把「已通过任务 id」截前 5 个用于徽章 title / data-task-ids（另用 passedTotal 写「等 N 个」），
//   防止一件 ready 项绑了几十个任务时把 title / 属性撑爆。这与台账条数 bug（改动记录被 slice(0, 5) 砍成 5 条）无关。
//   ⇒ 守卫保留并精确到上下文：除该函数体内那一条精确语句外，任何 slice(0, 5) 写法（含空白变体）都必须红。
const ALLOWED_FIVE_ID_SLICE_LINE = 'const shownIds = passedIds.slice(0, 5);';

/**
 * 扫 src/client.js 里的「取前 5」切片：只放行 taskReadinessBadgeNode 函数体内那一条精确的徽章 id 截断语句。
 *
 * @param {string} source 源码全文。
 * @returns {{allowed: number[], violations: Array<{line: number, text: string}>, badgeStart: number, badgeEnd: number}}
 */
function fiveSliceAudit(source) {
    const lines = String(source).split(/\r?\n/);
    const badgeStart = lines.findIndex((line) => line.includes('function taskReadinessBadgeNode('));
    const badgeEnd = badgeStart < 0 ? -1 : lines.findIndex((line, index) => index > badgeStart && line === '}');
    const allowed = [];
    const violations = [];
    lines.forEach((line, index) => {
        if (!/\.slice\(\s*0\s*,\s*5\s*\)/.test(line)) return;
        const inBadge = badgeStart >= 0 && badgeEnd > badgeStart && index > badgeStart && index < badgeEnd;
        if (inBadge && line.trim() === ALLOWED_FIVE_ID_SLICE_LINE) allowed.push(index + 1);
        else violations.push({ line: index + 1, text: line.trim() });
    });
    return { allowed, violations, badgeStart: badgeStart + 1, badgeEnd: badgeEnd + 1 };
}

test('★ 台账条数 ① 源码守卫：无「只取前 5 条」切片（唯一放行徽章 taskReadinessBadgeNode 的任务 id 截断）；改动记录原样用 visibleRows；第三列已删', () => {
    const audit = fiveSliceAudit(SOURCE);
    assert.deepEqual(
        audit.violations,
        [],
        '★ src/client.js 里除 taskReadinessBadgeNode 的 `const shownIds = passedIds.slice(0, 5);`（仅徽章 title/data-task-ids 列前 5 个已通过任务 id + 「等 N 个」；t23）外，'
        + '不许再出现任何「取前 5」切片 —— 改动记录被砍成 5 条的 bug 不许回来：\n'
        + audit.violations.map((one) => `  L${one.line}: ${one.text}`).join('\n'),
    );
    assert.equal(audit.allowed.length, 1, '★ 允许的「取前 5」恰好在徽章函数里出现一次（多一处都要先登记理由）');
    assert.ok(
        audit.badgeStart > 0 && audit.badgeEnd > audit.badgeStart && audit.allowed[0] > audit.badgeStart && audit.allowed[0] < audit.badgeEnd,
        '★ 放行的那一处必须在 taskReadinessBadgeNode 函数体内（不在徽章上下文里一律不放行）',
    );
    // 登记理由的源码证据：截出来的前 5 个 id 只喂给徽章 title / data-task-ids（「等 N 个」用总数），不碰台账行。
    assert.match(SOURCE, /const passedTotal = passedIds\.length;\n\s+const shownIds = passedIds\.slice\(0, 5\);/u,
        '★ 徽章截断前先取 passedTotal（总数不受截断影响）');
    assert.match(SOURCE, /'data-task-ids': shownIds\.join\(','\)/u, '★ 前 5 个 id 只用于徽章 data-task-ids');
    assert.match(SOURCE, /等 \$\{passedTotal\} 个已通过/u, '★ 徽章 title 说明还有多少个（等 N 个已通过）');
    const changesDecl = SOURCE.split(/\r?\n/).filter((line) => line.includes('const v5Changes ='));
    assert.equal(changesDecl.length, 1, '★ 改动记录取数只许有一处');
    assert.match(changesDecl[0], /=\s*Array\.isArray\(visibleRows\)\s*\?\s*visibleRows\s*:\s*\[\];/,
        '★ 改动记录原样用 visibleRows（已按 ledgerFilter 过滤，不再切一刀）');
    for (const gone of ['panel-col-recent', 'panel-recent-item', 'panel-recent-scroll', 'panel-recent-empty', 'dashboardRecent']) {
        assert.equal(SOURCE.includes(gone), false, `★ 旧第三列残留 ${gone} 已删`);
    }
    // ★★ 反证（旧 bug 必红）：把改动记录改回「只取前 5 条」⇒ 同一把尺必须报出违规，徽章那一处仍不误伤。
    const originalDecl = 'const v5Changes = Array.isArray(visibleRows) ? visibleRows : [];';
    const buggy = SOURCE.replace(originalDecl, 'const v5Changes = Array.isArray(visibleRows) ? visibleRows.slice(0, 5) : [];');
    assert.notEqual(buggy, SOURCE, '★★ 反证必须真的改到源码文本（否则证明不了守卫会红）');
    const buggyAudit = fiveSliceAudit(buggy);
    assert.equal(buggyAudit.violations.length, 1, '★★ 改动记录被截 5 条 ⇒ 守卫必须报出恰好 1 处违规');
    assert.match(buggyAudit.violations[0].text, /visibleRows\.slice\(0, 5\)/u, '★★ 报出的必须是改动记录那一处');
    assert.deepEqual(buggyAudit.allowed, audit.allowed, '★ 反证里徽章那处仍被精确放行（只挡 bug，不误伤徽章）');
    // ★★ 对照反证：徽章函数外任何 slice(0, 5)（含无空格写法）都必红；改写法/不在徽章上下文也不放行。
    const outside = fiveSliceAudit('const rows = visibleRows.slice(0, 5);\n');
    assert.equal(outside.violations.length, 1, '★ 徽章函数外的 slice(0, 5) 必须违规');
    assert.deepEqual(outside.allowed, [], '★ 徽章函数外没有放行名额');
    const variant = fiveSliceAudit(SOURCE.replace(ALLOWED_FIVE_ID_SLICE_LINE, 'const shownIds = passedIds.slice(0,5);'));
    assert.equal(variant.violations.length, 1, '★ 无空格写法同样算「取前 5」，不在精确放行语句里 ⇒ 违规');
    assert.deepEqual(variant.allowed, [], '★ 放行只认那一条精确语句（改了写法就要重新登记理由）');
});

test('★ 台账条数 ② 改动记录浮窗：12 条可见记录 → 画 12 条（不是 5 条），最新在最上', () => {
    const nodes = openChanges();
    assert.equal(collect(nodes, 'goal-page-changes').length, 1, '★ 改动记录浮窗已在');
    const items = collect(nodes, 'panel-change-item');
    assert.equal(items.length, 12,
        `★ 12 条可见记录就该渲染 12 条（现在 ${items.length} 条 —— 被砍成 5 条了）`);
    // ★ 排序：上游已经 sortLedgerRowsNewestFirst（最新在上）⇒ 新记录在**上面**。
    assert.match(subtreeText(items[0]), /第 12 次/,
        '★ 最新的一条（第 12 次）必须在最上面');
    assert.match(subtreeText(items[items.length - 1]), /第 1 次/,
        '★ 最老的一条（第 1 次）必须在最下面');
    // ★ 仪表盘本身不再直接渲染台账列表。
    assert.equal(collect(nodes, 'panel-recent-item').length, 0, '★ 仪表盘不再有 panel-recent-item');
    assert.equal(collect(nodes, 'panel-dashboard-cols')[0].children.filter((one) => one && typeof one === 'object').length, 2,
        '★ 仪表盘恰两列（左 + 中）');
});

test('★ 台账条数 ③ 改动记录列表带自己的滚动容器（overflowY: auto + maxHeight），不许把浮窗撑爆', () => {
    const nodes = openChanges();
    const bodies = collect(nodes, 'panel-changes-body');
    assert.equal(bodies.length, 1, '★ 改动记录有且只有一个列表容器');
    const style = bodies[0].props?.style ?? {};
    assert.equal(style.overflowY, 'auto',
        '★ 列表容器必须 overflowY: auto（条数多时滚着看，不是砍掉）');
    assert.equal(typeof style.maxHeight, 'string', '★ 列表容器必须有 maxHeight（上限）');
    assert.ok(style.maxHeight.endsWith('px'), '★ maxHeight 得是个像素值');
    // ★ 容器里装着**全部**记录 —— 滚动容器不是「另加一个只给 5 条的层」。
    assert.equal(collect(bodies[0].children.flat(Infinity), 'panel-change-item').length, 12,
        '★ 滚动容器里装的是全部 12 条，不是一个子集');
});

test('★ 台账条数 ④ 零定位：浮层之外一个定位都不许有（唯一 sticky 是页签栏）', () => {
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 只放行「面板浮层」那一段。
    const overlayBegin = SOURCE.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const overlayEnd = SOURCE.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(overlayBegin >= 0 && overlayEnd > overlayBegin, '★ 浮层那一段要有 BEGIN/END 标记');
    const outsideOverlay = SOURCE.slice(0, overlayBegin) + SOURCE.slice(overlayEnd);
    const positionLines = outsideOverlay.split(/\r?\n/).filter((line) => line.includes('position:'));
    assert.equal(positionLines.length, 1,
        `★ src/client.js 里 position: 仍必须**只有一处**（现在 ${positionLines.length} 处）——`
        + '本仓硬约束：滚动靠 overflow，不许新增 fixed/absolute/sticky');
    assert.match(positionLines[0], /position:\s*'sticky'/,
        '★ 唯一那一处必须还是 2026-11-06 那处 sticky 页签栏');
});

test('★ 台账条数 ⑤ 对照组：LEDGER_VISIBLE_KINDS 白名单仍在用（ack 记录不进改动记录）', () => {
    // ★ 源码层：白名单过滤那一步不许被顺手删掉。
    assert.ok(SOURCE.includes('LEDGER_VISIBLE_KINDS'), '★ 白名单常量还在');
    assert.ok(SOURCE.includes('LEDGER_VISIBLE_KINDS.has('),
        '★ 过滤那一步还在用白名单（不许改成「什么都显示」）');
    // ★ 行为层：那条 kind='ack' 的记录**不许**出现在改动记录里（12 条 = 只有白名单里的 12 条）。
    const nodes = openChanges();
    const modal = collect(nodes, 'goal-page-changes')[0];
    assert.ok(modal, '★ 改动记录浮窗在');
    assert.ok(!subtreeText(modal).includes(HIDDEN_ENTRY.reason),
        '★ 不在白名单里的记录（ack）不许出现在改动记录上');
    assert.equal(collect(nodes, 'panel-change-item').length, 12,
        '★ 白名单里的 12 条一条不少');
});

test('★ 台账条数 ⑥ 第 2 列「未完结事项」：12 条待办 → 渲染出 12 条（不是 5 条）', () => {
    const pendingNodes = renderFresh(PENDING_STATE);
    const pendingByRole = (role) => collect(pendingNodes, role);
    const debtItems = pendingByRole('panel-debt-item');
    const queueItems = pendingByRole('panel-queue-item');
    assert.equal(debtItems.length, 6, `★ 6 条欠账一条不少（现在 ${debtItems.length} 条）`);
    assert.equal(queueItems.length, 6, `★ 6 条未完结事项一条不少（现在 ${queueItems.length} 条）`);
    assert.equal(debtItems.length + queueItems.length, 12,
        '★ 第 2 列合计 12 条（原来只有 5 条 —— 12 条用户根本看不见）');
    const scroll = pendingByRole('panel-pending-scroll')[0];
    assert.ok(scroll, '★ 第 2 列有滚动容器');
    assert.equal(subtreeText(scroll).includes('欠账第 1 条'), true,
        '★ 滚动容器里装的是全部条目（第一条在里面）');
});

test('★ 台账条数 ⑦ 第 2 列容器也有自己的滚动容器（overflowY: auto + maxHeight），不许把页面撑爆', () => {
    const pendingNodes = renderFresh(PENDING_STATE);
    const scrollers = collect(pendingNodes, 'panel-pending-scroll');
    assert.equal(scrollers.length, 1, '★ 第 2 列有且只有一个滚动容器');
    const style = scrollers[0].props?.style ?? {};
    assert.equal(style.overflowY, 'auto',
        '★ 滚动容器必须 overflowY: auto（条数多时滚着看，不是砍掉）');
    assert.equal(typeof style.maxHeight, 'string', '★ 滚动容器必须有 maxHeight（上限）');
    assert.ok(style.maxHeight.endsWith('px'), '★ maxHeight 得是个像素值');
    assert.equal(style.position, undefined, '★ 滚动容器不许带定位');
});

test('★ 迁移筛选：改动记录浮窗有「全部 / 仅主代理 / 仅子代理」三档，点击只改显示、影响行集合、不重新取数', () => {
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => { fetchCount += 1; return { status: 200, json: async () => ({ ok: true }) }; };
    try {
        let nodes = openChanges();
        for (const [id, label] of [['all', '全部'], ['root', '仅主代理'], ['member', '仅子代理']]) {
            const btn = collect(nodes, `ledger-filter-${id}`)[0];
            assert.ok(btn, `★ 浮窗里有筛选按钮 ${id}`);
            assert.equal(subtreeText(btn), label, `★ 筛选按钮 ${id} 文案「${label}」`);
            assert.equal(btn.props['aria-pressed'], id === 'all' ? 'true' : 'false', `★ 默认只有「全部」选中（${id}）`);
        }
        const group = collect(nodes, 'ledger-filter-chips')[0];
        assert.equal(group.props.role, 'group', '★ 筛选组 role=group');
        assert.equal(group.props['aria-label'], '台账筛选', '★ 筛选组 aria-label');
        assert.equal(collect(nodes, 'panel-change-item').length, 12, '★ 全部：12 条');

        // 切「仅主代理」：8 条，且没有子代理行。
        collect(nodes, 'ledger-filter-root')[0].props.onClick();
        nodes = rerender();
        let items = collect(nodes, 'panel-change-item');
        assert.equal(items.length, 8, '★ 仅主代理：8 条');
        assert.equal(items.every((one) => subtreeText(one).includes('主代理')), true, '★ 只剩主代理的行');
        assert.equal(items.some((one) => subtreeText(one).includes('子代理')), false, '★ 不含子代理的行');
        assert.equal(collect(nodes, 'ledger-filter-root')[0].props['aria-pressed'], 'true', '★ 仅主代理选中');
        assert.equal(collect(nodes, 'ledger-filter-all')[0].props['aria-pressed'], 'false', '★ 全部取消选中');

        // 切「仅子代理」：4 条，全部是子代理 ui2。
        collect(nodes, 'ledger-filter-member')[0].props.onClick();
        nodes = rerender();
        items = collect(nodes, 'panel-change-item');
        assert.equal(items.length, 4, '★ 仅子代理：4 条');
        assert.equal(items.every((one) => subtreeText(one).includes('子代理 ui2')), true, '★ 只剩子代理 ui2 的行');
        assert.equal(collect(nodes, 'ledger-filter-member')[0].props['aria-pressed'], 'true', '★ 仅子代理选中');

        // 切回「全部」：12 条。
        collect(nodes, 'ledger-filter-all')[0].props.onClick();
        nodes = rerender();
        items = collect(nodes, 'panel-change-item');
        assert.equal(items.length, 12, '★ 切回全部：12 条');
        assert.equal(collect(nodes, 'ledger-filter-all')[0].props['aria-pressed'], 'true', '★ 全部重新选中');
        assert.equal(fetchCount, 0, '★★ 切换筛选只改显示，没有重新取数');

        // 行集合与 filterLedgerRows 同一口径（源码级函数直接对账）。
        const expectedRoot = filterLedgerRows(items.map((one) => ({ sourceRole: subtreeText(one).includes('子代理') ? 'member' : 'root' })), 'root');
        assert.equal(expectedRoot.length, 8, '★ 对照组：filterLedgerRows(root) 从 12 条里只留 8 条 root 行');
        assert.equal(filterLedgerRows([{ sourceRole: 'root' }, { sourceRole: 'member' }, { sourceRole: 'unknown' }], 'member').length, 1, '★ filterLedgerRows(member) 只留 member');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★ 迁移裁剪提示与「加载全部」：只在浮窗内出现；点击发 {sessionId, entryLimit: 0}；提示文案来自 formatLedgerTruncationNotice', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null });
        return {
            status: 200,
            json: async () => ({
                ok: true,
                contract: CONTRACT,
                entries: VISIBLE_ENTRIES,
                sources: SOURCES,
                entryTotal: 12,
                entriesTruncated: false,
            }),
        };
    };
    try {
        const TRUNCATED_STATE = { ...STATE, entries: VISIBLE_ENTRIES, entriesTruncated: true, entryTotal: 34 };
        // ① 仪表盘本身不渲染提示 / 加载全部。
        let nodes = renderFresh(TRUNCATED_STATE, 'lane-trunc-1');
        assert.equal(collect(nodes, 'ledger-truncation').length, 0, '★ 主视图不再直接渲染裁剪提示');
        assert.equal(collect(nodes, 'ledger-load-all').length, 0, '★ 主视图不再直接渲染「加载全部」');
        assert.equal(collect(nodes, 'ledger-filter-chips').length, 0, '★ 主视图不再直接渲染筛选');
        // ② 打开改动记录浮窗后，三者都在浮窗里。
        collect(nodes, 'panel-changes-btn')[0].props.onClick();
        nodes = rerender('lane-trunc-1');
        const modal = collect(nodes, 'goal-page-changes')[0];
        assert.ok(modal, '★ 浮窗在');
        const trunc = collectDeep(modal, 'ledger-truncation');
        assert.equal(trunc.length, 1, '★ 浮窗里有裁剪提示');
        assert.equal(subtreeText(collectDeep(modal, 'ledger-truncation-text')[0]),
            '回包里只有最近 12 条（会话共 34 条）', '★ 提示文案');
        const loadAll = collectDeep(modal, 'ledger-load-all');
        assert.equal(loadAll.length, 1, '★ 浮窗里有「加载全部」按钮');
        assert.equal(subtreeText(loadAll[0]), '加载全部', '★ 按钮文案');
        // ③ 点击加载全部：请求体带 entryLimit: 0。
        loadAll[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        assert.equal(calls.length, 1, '★ 只发一条请求');
        assert.equal(calls[0].body.sessionId, 'lane-trunc-1', '★ 请求带 sessionId');
        assert.equal(calls[0].body.entryLimit, 0, '★★ 「加载全部」发 entryLimit: 0');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★ 已到服务端硬上限：浮窗显示「已到服务端上限」且不再给「加载全部」按钮', () => {
    const HUGE_STATE = {
        ...STATE,
        entries: Array.from({ length: PANEL_ENTRY_HARD_LIMIT }, (_one, index) => ({
            ...HIDDEN_ENTRY,
            revision: index + 1,
            at: Date.UTC(2026, 0, 2, 4, 0, 0) + index,
        })),
        entriesTruncated: true,
        entryTotal: 9000,
    };
    let nodes = renderFresh(HUGE_STATE, 'lane-hardlimit-1');
    collect(nodes, 'panel-changes-btn')[0].props.onClick();
    nodes = rerender('lane-hardlimit-1');
    const modal = collect(nodes, 'goal-page-changes')[0];
    assert.ok(modal, '★ 浮窗在');
    const truncText = subtreeText(collectDeep(modal, 'ledger-truncation-text')[0]);
    assert.match(truncText, /已到服务端上限：只带回 \d+ 条（会话共 9000 条）/u, '★ 硬上限提示如实说已到上限');
    assert.equal(collectDeep(modal, 'ledger-load-all').length, 0, '★★ 硬上限时不再给「加载全部」（点了也没有更多）');
    assert.equal(collect(nodes, 'panel-changes-empty').length, 1, '★ 全是不可见记录时列表空态仍在浮窗内');
});

test('★ 裁剪提示缺省（老服务端没有 entriesTruncated）：浮窗只有筛选与列表，不渲染提示块', () => {
    let nodes = openChanges();
    assert.equal(collect(nodes, 'ledger-truncation').length, 0, '★ 没有 entriesTruncated 不渲染提示块');
    assert.equal(collect(nodes, 'ledger-load-all').length, 0, '★ 不渲染加载全部');
    assert.equal(collect(nodes, 'ledger-filter-chips').length, 1, '★ 筛选仍在');
});
