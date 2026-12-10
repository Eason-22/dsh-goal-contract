/**
 * lane-anomaly-group：第 2 列「未完结事项」把**异常提醒单独分一组显示**。
 *
 * ★ 用户原话（2026-11-26）：「这种就是纯提醒，不用处理，用户看了想处理的话自行去处理就好了」
 *   ⇒ 异常提醒（工具可能坏了那类）**单独一组**，在欠账组**下面**，
 *     而且**不参与「还有 N 条没清」的计数**（那是欠账数，不是提醒数）。
 *
 * ★ 要钉住的五件事：
 *   ① 2 条欠账 + 2 条异常提醒 → 渲染出**两个组标题**，欠账组在上、异常组在下；
 *   ② **计数对照**：2 欠账 + 3 异常 → 「还有 N 条没清」那个 N 必须是 **2**（异常不计入）；
 *   ③ **空组不显示标题**：只有欠账没有异常 → 不许出现「异常提醒」这个组标题（不许空标题）；
 *   ④ 异常提醒**每条**后面带一句「纯提醒 / 不用清账」的小字；
 *   ⑤ **零定位**：`grep -c "position:"` 仍是 1（本仓硬约束：滚动靠 overflow）。
 *
 * ★ 2026-11-26（用户要求：「这一列别出现两处同名文字」）：① 那个「两个组标题」**已改成只有一个** ——
 *   欠账组的组标题**已删**（列标题本来就写着「未完结事项」，再画一遍就是界面上两处同名文字）；
 *   异常提醒组的小标题**照旧在**（它跟列标题不同名，不算重复）。
 *
 * ★ 图谱闸：测试文件里**不写命名辅助函数** —— 一律用「数组 + Object.fromEntries」
 *   组装，箭头函数挂在数组元素上，建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createGoalPanel,
    countPendingDebts,
    DASHBOARD_ANOMALY_GROUP_TITLE,
    DASHBOARD_ANOMALY_HINT,
    splitDebts,
} from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'src', 'client.js'), 'utf8');

/** 固定时刻（**只当数据用**，**不许改 Date.now** —— 全量套件在同一个进程里跑）。 */
const NOW = 1700000000000;

/**
 * 假 React（照抄 test/queue-failure-visible.test.mjs 的写法）：
 * useState 按**调用顺序**喂状态，多出来的那几个用初始值补齐。
 * @param {{list: any[], cursor: number}} harness
 */
const FAKE_REACT = [
    (harness) => Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = harness.cursor++;
            if (harness.list.length <= i) {
                harness.list[i] = typeof initial === 'function' ? initial() : initial;
            }
            const set = (next) => {
                harness.list[i] = typeof next === 'function' ? next(harness.list[i]) : next;
            };
            return [harness.list[i], set];
        }],
        ['useEffect', () => {}],
        ['useRef', () => ({ current: null })],
    ]),
];

/**
 * 渲染面板，返回**摊平后**的节点数组（数组 children 也要摊平，否则 map() 出来的子树会丢）。
 * @param {any} state
 * @returns {any[]}
 */
const RENDER = [
    (state) => {
        const harness = { list: [], cursor: 0 };
        const React = FAKE_REACT[0](harness);
        harness.list[0] = state;
        harness.cursor = 0;
        const root = createGoalPanel(React)({ sessionId: 'lane-anomaly-group' });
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
    },
];

/**
 * 按 data-role 取节点（找不到就是空数组）。
 * @param {any[]} nodes
 * @param {string} role
 * @returns {any[]}
 */
const BY_ROLE = [
    (nodes, role) => nodes.filter((one) => one.props?.['data-role'] === role),
];

/**
 * 在**一个节点的整棵子树**里按 data-role 取节点（找不到就是空数组）。
 * @param {any} node 子树根。
 * @param {string} role
 * @returns {any[]}
 */
const ROLES_IN = [
    (node, role) => {
        const found = [];
        const walk = (one) => {
            if (Array.isArray(one)) { for (const item of one) walk(item); return; }
            if (!one || typeof one !== 'object') return;
            if (one.props?.['data-role'] === role) found.push(one);
            for (const child of one.children ?? []) walk(child);
        };
        walk(node);
        return found;
    },
];

/**
 * 一个节点**整棵子树**里的全部文字（摊平后的字符串叶子）。
 * @param {any} node
 * @returns {string}
 */
const SUBTREE_TEXT = [
    (node) => {
        const out = [];
        const walk = (one) => {
            if (typeof one === 'string') { out.push(one); return; }
            if (Array.isArray(one)) { for (const item of one) walk(item); return; }
            if (!one || typeof one !== 'object') return;
            for (const child of one.children ?? []) walk(child);
        };
        walk(node);
        return out.join('');
    },
];

/** 一条**真欠账**（四类欠账之一）。 */
const DEBT = [
    (index) => ({
        id: `d-${index}`,
        type: index === 1 ? 'owed' : 'promise',
        status: 'open',
        at: 0,
        content: `欠账第 ${index} 条`,
        evidence: '',
        dueHint: '',
        sessionId: '',
        source: 'model',
        check: '',
    }),
];

/**
 * 一条**异常提醒**（工具可能坏了那类）—— 类型是 anomaly，不进「还有 N 条没清」。
 * @param {number} index
 */
const ANOMALY = [
    (index) => ({
        id: `a-${index}`,
        type: 'anomaly',
        kind: 'anomaly',
        status: 'open',
        at: 0,
        content: `工具 tool-${index} 可能坏了（连续失败 ${index + 3} 次都没成功过）`,
        evidence: '',
        dueHint: '',
        sessionId: '',
        source: 'auto',
        check: 'tool-failed-broken',
    }),
];

/**
 * 面板状态（**只给第 2 列要用的那几样**）。
 * @param {any[]} debts 欠账 + 异常提醒混在一起的清单。
 */
const STATE_OF = [
    (debts) => ({
        contract: {
            objective: '把异常提醒单独分一组显示',
            allow: [],
            deny: [],
            acceptance: ['验收一'],
        },
        revision: 2,
        entries: [],
        queue: [],
        debts,
        sources: {},
    }),
];

test('★ 异常提醒分组 ① 2 条欠账 + 2 条异常提醒 → 欠账组不再画组标题，异常提醒组的小标题在', () => {
    const debts = [DEBT[0](1), DEBT[0](2), ANOMALY[0](1), ANOMALY[0](2)];
    const nodes = RENDER[0](STATE_OF[0](debts));

    const anomalyTitles = BY_ROLE[0](nodes, 'panel-pending-anomaly-title');
    assert.equal(anomalyTitles.length, 1, '★ 异常提醒组有且只有一个小标题');
    assert.equal(
        (anomalyTitles[0].children ?? []).join(''),
        DASHBOARD_ANOMALY_GROUP_TITLE,
        '★ 异常提醒组的小标题就是「异常提醒（纯提醒，不用处理）」',
    );

    // ★ **顺序**：欠账组在上、异常提醒组在下（欠账条目在异常提醒组的小标题**之前**）。
    const order = nodes.map((one) => one.props?.['data-role']);
    const debtAt = order.indexOf('panel-debt-item');
    const anomalyAt = order.indexOf('panel-pending-anomaly-title');
    assert.ok(debtAt >= 0 && anomalyAt >= 0, '★ 欠账条目和异常提醒组的小标题都得在界面上');
    assert.ok(debtAt < anomalyAt, '★ 欠账组在上、异常提醒组在下');

    // ★★ 2026-11-26：这一列里「未完结事项」**只许出现一次**（就是列标题那一次）——
    //   那个多余的组标题已删（同一个词不许在界面上出现两处）。
    const columnText = SUBTREE_TEXT[0](BY_ROLE[0](nodes, 'panel-col-debts')[0]);
    assert.equal(columnText.split('未完结事项').length - 1, 1,
        '★★ 第 2 列里「未完结事项」只许出现一次（列标题）——不许再有第二个同名标题');

    // ★ 两组的条目**都在同一个滚动容器里**（不许新增第二个滚动容器）。
    const scrolls = BY_ROLE[0](nodes, 'panel-pending-scroll');
    assert.equal(scrolls.length, 1, '★ 第 2 列有且只有一个滚动容器');
    const scrollText = SUBTREE_TEXT[0](scrolls[0]);
    assert.ok(scrollText.includes('欠账第 1 条'), '★ 欠账条目在滚动容器里');
    assert.ok(scrollText.includes('可能坏了'), '★ 异常提醒条目也在同一个滚动容器里');
    assert.equal(BY_ROLE[0](nodes, 'panel-debt-item').length, 2, '★ 2 条欠账都在');
    assert.equal(BY_ROLE[0](nodes, 'panel-anomaly-item').length, 2, '★ 2 条异常提醒都在');
});

test('★ 异常提醒分组 ② 计数对照：2 欠账 + 3 异常 → 「还有 N 条没清」那个 N 必须是 2', () => {
    const debts = [DEBT[0](1), DEBT[0](2), ANOMALY[0](1), ANOMALY[0](2), ANOMALY[0](3)];

    // ★ 面板用的那个数（src/client.js 里的 dashboardPendingCount 就是它）。
    assert.equal(countPendingDebts(debts), 2,
        '★★ 「还有 N 条没清」只数真欠账 —— 3 条异常提醒**不许**计入');
    // ★ 源码守卫：面板里那个 dashboardPendingCount 确实取的是这个数（别被改成别的口径）。
    assert.match(
        SOURCE,
        /const dashboardPendingCount = countPendingDebts\(/,
        '★ 面板的 dashboardPendingCount 必须取 countPendingDebts（异常不计入）',
    );
    // ★ 分组函数本身也把两组分开了（服务端 src/debts.js 的同款口径）。
    const split = splitDebts(debts);
    assert.equal(split.debts.length, 2, '★ 分组后真欠账 2 条');
    assert.equal(split.anomalies.length, 3, '★ 分组后异常提醒 3 条');

    // ★ 界面上：2 条欠账 + 3 条异常提醒（提醒**照常显示**，只是不计入那个数）。
    const nodes = RENDER[0](STATE_OF[0](debts));
    assert.equal(BY_ROLE[0](nodes, 'panel-debt-item').length, 2, '★ 界面上是 2 条欠账');
    assert.equal(BY_ROLE[0](nodes, 'panel-anomaly-item').length, 3, '★ 界面上是 3 条异常提醒');
});

test('★ 异常提醒分组 ③ 空组不显示标题：只有欠账没有异常 → 不许出现「异常提醒」这个组标题', () => {
    const nodes = RENDER[0](STATE_OF[0]([DEBT[0](1), DEBT[0](2)]));
    assert.equal(BY_ROLE[0](nodes, 'panel-pending-anomaly-title').length, 0,
        '★★ 没有异常提醒 ⇒ 不许出现异常提醒组的空标题');
    const column = BY_ROLE[0](nodes, 'panel-col-debts')[0];
    assert.ok(!SUBTREE_TEXT[0](column).includes('异常提醒'),
        '★★ 这一列里连「异常提醒」四个字都不许出现（不许空标题）');
    assert.equal(BY_ROLE[0](nodes, 'panel-anomaly-item').length, 0, '★ 也没有异常提醒条目');
});

test('★ 异常提醒分组 ④ 异常提醒每条后面带一句「纯提醒 / 不用清账」的小字', () => {
    const nodes = RENDER[0](STATE_OF[0]([DEBT[0](1), ANOMALY[0](1), ANOMALY[0](2)]));
    const items = BY_ROLE[0](nodes, 'panel-anomaly-item');
    assert.equal(items.length, 2, '★ 2 条异常提醒');
    for (const item of items) {
        const hints = ROLES_IN[0](item, 'panel-anomaly-hint');
        assert.equal(hints.length, 1, '★ 每条异常提醒后面**恰好一句**小字');
        const text = (hints[0].children ?? []).join('');
        assert.ok(text.includes('纯提醒'), `★ 小字里要有「纯提醒」（现在：${text}）`);
        assert.ok(text.includes('不用清账'), `★ 小字里要有「不用清账」（现在：${text}）`);
        assert.equal(text, DASHBOARD_ANOMALY_HINT, '★ 小字是那句定稿的话（一个字都不许改）');
    }
});

test('★ 异常提醒分组 ⑤ 零定位：`position:` 仍只有那一处（2026-11-06 的 sticky 页签栏）', () => {
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 只放行「面板浮层」那一段
    //   （src/client.js 的 PANEL-OVERLAY:BEGIN … END），其余部分一个定位都不许有。
    const overlayBegin = SOURCE.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const overlayEnd = SOURCE.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(overlayBegin >= 0 && overlayEnd > overlayBegin, '★ 浮层那一段要有 BEGIN/END 标记');
    const outsideOverlay = SOURCE.slice(0, overlayBegin) + SOURCE.slice(overlayEnd);
    // ★ 等价于 `grep -c "position:" src/client.js`（grep -c 数的是**匹配的行数**）——
    //   但**浮层那一段不计入**（受控豁免：那一段就是浮窗，允许定位）。
    const positionLines = outsideOverlay.split(/\r?\n/).filter((line) => line.includes('position:'));
    assert.equal(positionLines.length, 1,
        `★ src/client.js 里 position: 仍必须**只有一处**（现在 ${positionLines.length} 处）——`
        + '本仓硬约束：滚动靠 overflow，不许新增 fixed/absolute/sticky');
    assert.match(positionLines[0], /position:\s*'sticky'/,
        '★ 唯一那一处必须还是 2026-11-06 那处 sticky 页签栏');
    // ★ 分组标题的样式里也不许带定位。
    const titleStyle = SOURCE.split(/\r?\n/).find((line) => line.includes('DASHBOARD_GROUP_TITLE_STYLE = {'));
    assert.ok(titleStyle !== undefined, '★ 组小标题的样式常量在');
    const block = SOURCE.slice(SOURCE.indexOf('DASHBOARD_GROUP_TITLE_STYLE = {'));
    const close = block.indexOf('};');
    assert.ok(!block.slice(0, close).includes('position'),
        '★ 组小标题的样式里不许出现 position');
});
