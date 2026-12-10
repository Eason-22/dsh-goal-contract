/**
 * lane-ledger-count：「目标和里程碑变更台账」**只显示 5 条**（2026-11-26 用户报障）。
 *
 * ★ 用户现象（原文）：「左边完成了那么多点，右边怎么就 5 条，对不上啊」。
 *   左列（契约卡里的验收条）打了几次勾，右列（台账）就该有对应几条记录 ——
 *   但台账那一栏**永远只有 5 条**，怎么改都对不上。
 *
 * ★ 根因（已定位，就在 src/client.js 仪表盘第三列那一处）：
 *   渲染前有一刀「**只取前 5 条**」把 `visibleRows` 砍成 5 行 ——
 *   而 `visibleRows` 上游已经按 `LEDGER_VISIBLE_KINDS` 过滤好了（只留目标内容的变化）。
 *   ⇒ 记录其实是有的，只是**渲染时被砍掉了**。
 *
 * ★ 修法（两件事必须**同时**成立，缺一件都是 bug）：
 *   ① **一条都不砍**：visibleRows 有几条就渲染几条（12 条 → 12 条）；
 *   ② **不许撑爆页面**：这一栏套**自己的滚动容器**（overflowY: auto + maxHeight），
 *      30 条也是 30 条（滚着看），不是「只给 5 条」，也不是「30 条平铺出去把页面撑爆」。
 *   ★ **不新增任何定位**（本仓硬约束：全仓只有 2026-11-06 那处 sticky 页签栏）——
 *     滚动靠 overflow，不靠 fixed/absolute。
 *
 * ★ 本文件是**源码守卫 + 渲染取证**（不起服务、不连宿主）：
 *   ① 源码里那一句「只取前 5 条」的写法已消失（这条 bug 不许回来）；
 *   ② 12 条可见记录 → 渲染出 12 条（不是 5 条），且最新的在最上；
 *   ③ 渲染容器带 overflowY: auto 与 maxHeight（不许把页面撑爆）；
 *   ④ 零定位：`position:` 仍只有那一处 sticky；
 *   ⑤ 对照组：`LEDGER_VISIBLE_KINDS` 白名单仍在用（不在名单里的记录**仍然不显示**）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createGoalPanel } from '../src/client.js';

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
};

// ★ 12 条**可见**记录（kind 全在 LEDGER_VISIBLE_KINDS 白名单里：`declare` / `amend`），时刻一条比一条晚。
//   第 12 条（最新）在最上 —— 台账应该先看到最近发生了什么。
const VISIBLE_ENTRIES = Array.from({ length: 12 }, (_one, index) => ({
    revision: index + 1,
    at: Date.UTC(2026, 0, 2, 3, index, 0),
    kind: index % 2 === 0 ? 'amend' : 'declare',
    from: CONTRACT,
    to: CONTRACT,
    reason: `可见记录第 ${index + 1} 条`,
    goalId: 's-root',
}));

// ★ 对照用的**不可见**记录：kind='ack' 不在白名单里 ⇒ 任何时候都不许出现在台账上。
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

// 假 React：createElement 只记录结构（**不调用**子组件 ⇒ 子组件的钩子不参与喂状态），
// useState 按调用顺序返回预设（第一个 = 状态本身，其余 = 各自的初值），useEffect 不跑。
const makeReact = (preset) => {
    const hooks = [];
    return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (initial) => {
            hooks.push(initial);
            return [hooks.length === 1 ? preset : initial, () => {}];
        },
        useEffect: () => {},
        useRef: () => ({ current: null }),
    };
};

/** 渲染面板，返回摊平后的节点数组（数组 children 也要摊平，否则 map() 出来的子树会丢）。 */
const renderPanel = (state = STATE) => {
    const root = createGoalPanel(makeReact(state))({ sessionId: 'lane-ledger-count' });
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

// ★ 第 2 列「未完结事项」用的状态：**12 条待办**（6 条欠账 + 6 条未完结事项）。
//   ★ 真实场景：用户那边有 17 条欠账，这一列当时只显示 5 条 ⇒ **12 条用户根本看不见**。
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

const nodes = renderPanel();
const byRole = (role) => nodes.filter((one) => one.props?.['data-role'] === role);
const pendingNodes = renderPanel(PENDING_STATE);
const pendingByRole = (role) => pendingNodes.filter((one) => one.props?.['data-role'] === role);
/** 一个节点**整棵子树**里的全部文字（摊平后的字符串叶子）。 */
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

test('★ 台账条数 ① 源码守卫：「只取前 5 条」那一句写法已从 src/client.js 里消失', () => {
    // ★ 这条 bug 的指纹就是那半句字面量。它在源码里**一处都不许有** ——
    //   注释里也不许（注释里留着 = 下次有人照着抄回来）。
    assert.ok(!SOURCE.includes('slice(0, 5)'),
        '★ src/client.js 里不许再出现「只取前 5 条」那半句写法（这条 bug 不许回来）');
    // ★ 顺带把台账那一行的取数钉死：它现在**没有**任何「砍条数」的切片。
    const recentDecl = SOURCE.split(/\r?\n/).filter((line) => line.includes('const dashboardRecent'));
    assert.equal(recentDecl.length, 1, '★ 台账那一行取数只许有一处');
    assert.match(recentDecl[0], /=\s*visibleRows;/,
        '★ 台账取数必须**原样用** visibleRows（不许再切一刀）');
});

test('★ 台账条数 ② 12 条可见记录 → 渲染出 12 条（不是 5 条），且最新的在最上', () => {
    const items = byRole('panel-recent-item');
    assert.equal(items.length, 12,
        `★ 12 条可见记录就该渲染 12 条（现在 ${items.length} 条 —— 被砍成 5 条了）`);
    // ★ 排序：上游已经 sortLedgerRowsNewestFirst（最新在上）⇒ 新记录在**上面**。
    assert.match(subtreeText(items[0]), /第 12 次/,
        '★ 最新的一条（第 12 次）必须在最上面');
    assert.match(subtreeText(items[items.length - 1]), /第 1 次/,
        '★ 最老的一条（第 1 次）必须在最下面');
});

test('★ 台账条数 ③ 渲染容器带自己的滚动容器（overflowY: auto + maxHeight），不许把页面撑爆', () => {
    const scrollers = byRole('panel-recent-scroll');
    assert.equal(scrollers.length, 1, '★ 台账这一栏有且只有一个滚动容器');
    const style = scrollers[0].props?.style ?? {};
    assert.equal(style.overflowY, 'auto',
        '★ 滚动容器必须 overflowY: auto（条数多时滚着看，不是砍掉）');
    assert.equal(typeof style.maxHeight, 'string', '★ 滚动容器必须有 maxHeight（上限）');
    assert.ok(style.maxHeight.endsWith('px'), '★ maxHeight 得是个像素值');
    // ★ 容器里装着**全部**记录 —— 滚动容器不是「另加一个只给 5 条的层」。
    assert.equal(byRole('panel-recent-item').length, 12,
        '★ 滚动容器里装的是全部 12 条，不是一个子集');
});

test('★ 台账条数 ④ 零定位：`position:` 仍只有那一处（2026-11-06 的 sticky 页签栏）', () => {
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 只放行「面板浮层」那一段
    //   （src/client.js 的 PANEL-OVERLAY:BEGIN … END），其余部分一个定位都不许有。
    const overlayBegin = SOURCE.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const overlayEnd = SOURCE.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(overlayBegin >= 0 && overlayEnd > overlayBegin, '★ 浮层那一段要有 BEGIN/END 标记');
    const outsideOverlay = SOURCE.slice(0, overlayBegin) + SOURCE.slice(overlayEnd);
    // ★ 等价于 `grep -c "position:" src/client.js`（grep -c 数的是**匹配的行数**）——
    //   浮层那一段不计入（受控豁免）。
    const positionLines = outsideOverlay.split(/\r?\n/).filter((line) => line.includes('position:'));
    assert.equal(positionLines.length, 1,
        `★ src/client.js 里 position: 仍必须**只有一处**（现在 ${positionLines.length} 处）——`
        + '本仓硬约束：滚动靠 overflow，不许新增 fixed/absolute/sticky');
    assert.match(positionLines[0], /position:\s*'sticky'/,
        '★ 唯一那一处必须还是 2026-11-06 那处 sticky 页签栏');
});

test('★ 台账条数 ⑤ 对照组：LEDGER_VISIBLE_KINDS 白名单仍在用（不在名单里的仍然不显示）', () => {
    // ★ 源码层：白名单过滤那一步不许被顺手删掉。
    assert.ok(SOURCE.includes('LEDGER_VISIBLE_KINDS'), '★ 白名单常量还在');
    assert.ok(SOURCE.includes('LEDGER_VISIBLE_KINDS.has('),
        '★ 过滤那一步还在用白名单（不许改成「什么都显示」）');
    // ★ 行为层：那条 kind='ack' 的记录**不许**出现在台账上（12 条 = 只有白名单里的 12 条）。
    const col = byRole('panel-col-recent')[0];
    assert.ok(col, '★ 台账在仪表盘第三列');
    assert.ok(!subtreeText(col).includes(HIDDEN_ENTRY.reason),
        '★ 不在白名单里的记录（ack）不许出现在台账上');
    assert.equal(byRole('panel-recent-item').length, 12,
        '★ 白名单里的 12 条一条不少');
});

test('★ 台账条数 ⑥ 第 2 列「未完结事项」：12 条待办 → 渲染出 12 条（不是 5 条）', () => {
    // ★ 真实场景：用户那边有 17 条欠账，这一列当时只显示 5 条 ⇒ **12 条用户根本看不见**。
    const debtItems = pendingByRole('panel-debt-item');
    const queueItems = pendingByRole('panel-queue-item');
    assert.equal(debtItems.length, 6, `★ 6 条欠账一条不少（现在 ${debtItems.length} 条）`);
    assert.equal(queueItems.length, 6, `★ 6 条未完结事项一条不少（现在 ${queueItems.length} 条）`);
    assert.equal(debtItems.length + queueItems.length, 12,
        '★ 第 2 列合计 12 条（原来只有 5 条 —— 12 条用户根本看不见）');
    // ★ 条目**都在滚动容器里**（不是散在卡片外）。
    const scroll = pendingByRole('panel-pending-scroll')[0];
    assert.ok(scroll, '★ 第 2 列有滚动容器');
    assert.equal(subtreeText(scroll).includes('欠账第 1 条'), true,
        '★ 滚动容器里装的是全部条目（第一条在里面）');
});

test('★ 台账条数 ⑦ 第 2 列容器也有自己的滚动容器（overflowY: auto + maxHeight），不许把页面撑爆', () => {
    const scrollers = pendingByRole('panel-pending-scroll');
    assert.equal(scrollers.length, 1, '★ 第 2 列有且只有一个滚动容器');
    const style = scrollers[0].props?.style ?? {};
    assert.equal(style.overflowY, 'auto',
        '★ 滚动容器必须 overflowY: auto（条数多时滚着看，不是砍掉）');
    assert.equal(typeof style.maxHeight, 'string', '★ 滚动容器必须有 maxHeight（上限）');
    assert.ok(style.maxHeight.endsWith('px'), '★ maxHeight 得是个像素值');
    // ★ **零定位**：这一栏不许新增 fixed / absolute / sticky（滚动靠 overflow）。
    assert.equal(style.position, undefined, '★ 滚动容器不许带定位');
});
