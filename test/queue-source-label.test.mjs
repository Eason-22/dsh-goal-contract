/**
 * ★★ task-132：面板「未完结事项」那几行的**来源标签**要真的**看得见字**。
 *
 * ── 这份文件在钉什么 ────────────────────────────────────────────────────────
 * 用户拍板（task-131 之后核出来的真缺口）：
 *   「面板『未完结事项』那几行**能看见来源标签**，能一眼分清哪条是你说的、哪条是助手说的」。
 *
 * ★ 改之前的**真实样子**（读数）：
 *   ① 队列行（「你说的待定」那些）的数据里**压根没有** `sourceLabel` 字段；
 *   ② 渲染处的判断是 `one.sourceLabel === ''` —— `undefined === ''` 是 **false**
 *      ⇒ **照样渲染** ⇒ 每条队列行下面多一个 `children: [null]` 的**空 span**
 *      （界面上一个字都没有，只多一截空白）。
 *
 * ★ 这份文件钉住三条（都是**界面级**的读数，不是「代码里有这个字符串」）：
 *   ① 队列行**有来源** ⇒ 面板上那个来源标签节点**有文字**（不是空的）；
 *   ② 欠账行（承诺本）⇒「机器从你的话里抓到的承诺」/「机器从助手的话里抓到的承诺」
 *      **逐字**渲染出来（用户要能一眼分清哪句是自己的、哪句是助手说的）；
 *   ③ 队列行**没有来源** ⇒ 整棵子树里**找不到** `data-role="debt-source"`
 *      （不许再渲染那个空 span）。
 *
 * ★ 图谱闸：测试文件里**不写命名辅助函数** —— 一律用「数组 + Object.fromEntries」
 *   组装，箭头函数挂在数组元素上，建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEBT_PROMISE_ASSISTANT_LABEL,
    DEBT_PROMISE_AUTO_LABEL,
    QUEUE_SOURCE_LABELS,
    createGoalPanel,
    queueSourceLabel,
} from '../src/client.js';

/**
 * 固定时刻（**只当数据用**，**不许改 Date.now** —— test/index.js 把所有用例装进同一个进程，
 * 在这里改全局 Date.now 会泄漏到整轮套件）。
 */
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
 * 在渲染树里按 data-role 找**第一个**节点（找不到返回 null）。
 * @param {any} tree
 * @param {string} role
 * @returns {any|null}
 */
const FIND_ROLE = [
    (tree, role) => {
        const stack = [tree];
        while (stack.length > 0) {
            const node = stack.pop();
            if (Array.isArray(node)) {
                for (const item of node) stack.push(item);
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (node.props?.['data-role'] === role) return node;
            for (const child of node.children ?? []) {
                if (Array.isArray(child)) {
                    for (const item of child) stack.push(item);
                } else {
                    stack.push(child);
                }
            }
        }
        return null;
    },
];

/**
 * 在渲染树里按 data-role 找**全部**节点（一个都没有就返回空数组）。
 * @param {any} tree
 * @param {string} role
 * @returns {any[]}
 */
const FIND_ALL_ROLES = [
    (tree, role) => {
        const found = [];
        const stack = [tree];
        while (stack.length > 0) {
            const node = stack.pop();
            if (Array.isArray(node)) {
                for (const item of node) stack.push(item);
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (node.props?.['data-role'] === role) found.push(node);
            for (const child of node.children ?? []) {
                if (Array.isArray(child)) {
                    for (const item of child) stack.push(item);
                } else {
                    stack.push(child);
                }
            }
        }
        return found;
    },
];

/**
 * 一个节点里的**纯文字**（假 React 的 children 就是 createElement 剩下的实参）。
 * @param {any} node
 * @returns {string}
 */
const TEXT_OF = [
    (node) => (node?.children ?? []).filter((child) => typeof child === 'string').join(''),
];

/**
 * 面板状态（契约 + 账本条目 + 队列 + 欠账）。
 * @param {{queue?: any[], debts?: any[], entries?: any[]}} parts
 */
const STATE_OF = [
    (parts) => ({
        contract: {
            objective: '让面板那几行真的看得见来源标签',
            allow: [],
            deny: [],
            acceptance: ['验收一'],
        },
        revision: 2,
        entries: parts.entries ?? [],
        queue: parts.queue ?? [],
        debts: parts.debts ?? [],
        sources: {},
    }),
];

/**
 * 渲染面板，返回整棵渲染树。
 * @param {any} state
 * @returns {any}
 */
const RENDER = [
    (state) => {
        const harness = { list: [], cursor: 0 };
        const React = FAKE_REACT[0](harness);
        harness.list[0] = state;
        harness.cursor = 0;
        return createGoalPanel(React)({ sessionId: 's1' });
    },
];

/**
 * 一条队列条目（面板「未完结事项」里「你说的待定」那种）。
 * @param {string} id
 * @param {string} source
 */
const QUEUE_ITEM = [
    (id, source) => ({
        id,
        text: '顺手把 README 补一节',
        quote: '顺手把 README 补一节',
        hint: '',
        near: '',
        conf: 0.6,
        status: 'open',
        source,
        at: 0,
    }),
];

/**
 * 一条承诺欠账（`source='auto'` = 规则层从**用户**的话里抓到的；
 * `source='auto-assistant'` = 从**助手**的话里抓到的）。
 * @param {string} id
 * @param {string} source
 */
const PROMISE_DEBT = [
    (id, source) => ({
        id,
        type: 'promise',
        content: '回头把那个边界情况检查一下',
        evidence: '原话：「我回头把那个边界情况看一下」',
        dueHint: '',
        status: 'open',
        at: NOW - 1000,
        source,
        check: '',
    }),
];

test('★★ task-132：队列行有来源 ⇒ 面板「未完结事项」那行下面渲染出**有文字**的来源标签', () => {
    const tree = RENDER[0](STATE_OF[0]({ queue: [QUEUE_ITEM[0]('q-1', 'auto')] }));
    const item = FIND_ROLE[0](tree, 'panel-queue-item');
    assert.ok(item !== null, '★ 面板上有这条队列条目（「你说的待定」那一行）');
    const labels = FIND_ALL_ROLES[0](item, 'debt-source');
    assert.equal(labels.length, 1, '★ 这一行下面**恰好一个**来源标签节点');
    const text = TEXT_OF[0](labels[0]);
    assert.notEqual(text, '', '★★ 来源标签**必须有文字**（以前是 `children: [null]` 的空节点）');
    assert.equal(text, QUEUE_SOURCE_LABELS.auto, '★ 文字 = 这条待定的来源标签（机器从你的话里抓到的）');
});

test('★★ task-132：欠账行（承诺本）⇒「机器从你的话里抓到的承诺」/「机器从助手的话里抓到的承诺」逐字渲染出来', () => {
    const tree = RENDER[0](STATE_OF[0]({
        debts: [PROMISE_DEBT[0]('d1', 'auto'), PROMISE_DEBT[0]('d2', 'auto-assistant')],
    }));
    const column = FIND_ROLE[0](tree, 'panel-col-debts');
    assert.ok(column !== null, '★ 「未完结事项」那一列在');
    const texts = FIND_ALL_ROLES[0](column, 'debt-source').map((node) => TEXT_OF[0](node));
    assert.ok(
        texts.includes(DEBT_PROMISE_AUTO_LABEL),
        `★★ 那一列必须渲染出「${DEBT_PROMISE_AUTO_LABEL}」`,
    );
    assert.ok(
        texts.includes(DEBT_PROMISE_ASSISTANT_LABEL),
        `★★ 那一列必须渲染出「${DEBT_PROMISE_ASSISTANT_LABEL}」`,
    );
});

test('★★ task-132：队列行**没有来源** ⇒ 面板上**一个**来源标签节点都不许有（不许再渲染空 span）', () => {
    const tree = RENDER[0](STATE_OF[0]({ queue: [QUEUE_ITEM[0]('q-1', '')] }));
    const item = FIND_ROLE[0](tree, 'panel-queue-item');
    assert.ok(item !== null, '★ 面板上有这条队列条目');
    assert.deepEqual(
        FIND_ALL_ROLES[0](tree, 'debt-source'),
        [],
        '★★ 没有来源的行**不许**渲染来源标签节点（以前是一个 `children: [null]` 的空 span）',
    );
});

test('★★ task-132：渲染出来的每一个来源标签节点都必须**有文字**（面板上不许有空标签）', () => {
    const tree = RENDER[0](STATE_OF[0]({
        debts: [PROMISE_DEBT[0]('d1', 'auto'), PROMISE_DEBT[0]('d2', 'auto-assistant')],
        queue: [QUEUE_ITEM[0]('q-1', 'auto'), QUEUE_ITEM[0]('q-2', '')],
    }));
    const labels = FIND_ALL_ROLES[0](tree, 'debt-source');
    assert.ok(labels.length >= 3, `★ 至少三个来源标签节点（两个欠账 + 一个有来源的队列行），实际 ${labels.length}`);
    for (const node of labels) {
        assert.notEqual(
            TEXT_OF[0](node),
            '',
            '★★ 来源标签节点不许是空的（用户要看得见字）',
        );
    }
});

test('★★ task-132：来源标签的取值口径（没有来源 ⇒ 没有标签，不是空串）', () => {
    assert.equal(queueSourceLabel('auto'), QUEUE_SOURCE_LABELS.auto, '★ auto = 机器从你的话里抓到的待定');
    assert.equal(queueSourceLabel('capture'), QUEUE_SOURCE_LABELS.capture, '★ capture 同口径');
    assert.equal(queueSourceLabel('unclear'), QUEUE_SOURCE_LABELS.unclear, '★ 路由标签也有标签');
    assert.equal(queueSourceLabel(''), undefined, '★ 没有来源 ⇒ **undefined**（不是空串）');
    assert.equal(queueSourceLabel('认不出来的来源'), undefined, '★ 认不出的来源 ⇒ 没有标签');
});
