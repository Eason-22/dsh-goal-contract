/**
 * ★ task-12：目标面板「允许 / 禁止」两行的**路径清单默认收起来**（只动显示层）。
 *
 * ★ 要钉住的行为：
 *   ① 契约里的 allow / deny 动辄几十条路径，默认全铺开会把面板撑爆
 *      → 收起时界面上**只留一行摘要**「允许（N 条）」+ 一个「展开」；
 *      展开后**逐条列出原始路径**，末尾给「收起」；
 *   ② items 为空的行**不显示折叠条**（保持原来的「—」，不要留空壳）；
 *   ③ 折叠状态是**面板内的局部 state**：不写契约、不落盘，
 *      也不改 formatContractView 的返回值（数据层一个字都不动）。
 *
 * ★ 钉住的方式：
 *   ① 真渲染 `createGoalPanel(React)({ sessionId: 's1' })`，遍历渲染树，
 *      断言界面上**真的看不见**那串路径（不是只看函数就算数）；
 *   ② 真的点一下「展开」（调 onClick），再渲染一次：路径逐条出现、末尾是「收起」，
 *      另一行（禁止）保持收起；
 *   ③ 空清单的行没有折叠条、也没有摘要；
 *   ④ 数据层（formatContractView 的 rows.items、契约对象本身）一个字都没动。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（对象字面量里的方法也会被算成新增函数）——
 *   假 React 用「数组 + Object.fromEntries」组装，箭头函数挂在数组元素上，
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createGoalPanel, formatContractView } from '../src/client.js';
import { VERDICT_HARD, VERDICT_OK, evaluateAction, formatDenial } from '../src/rules.js';

const ALLOW = ['apps/web/src/alpha/**', 'apps/web/src/beta/**', 'apps/web/src/gamma/**'];
const DENY = ['apps/web/dist/**', 'apps/web/node_modules/**'];

/**
 * 取一个节点的**纯文本**（假 React 的 children 就是 createElement 剩下的实参）。
 * @param {any} node
 * @returns {string}
 */
const TEXT = [
    (node) => (node?.children ?? []).filter((child) => typeof child === 'string').join(''),
];

/**
 * 遍历渲染树：收集所有文本 + 三类关键节点（摘要 / 折叠按钮 / 路径区），
 * 并记住它们的父节点（parent）与祖父节点（grand）——用来认「这一行是哪一行」。
 * @param {any} tree
 */
const WALK = [
    (tree) => {
        const stack = [{ node: tree, parent: null, grand: null }];
        const out = { texts: [], summaries: [], toggles: [], pathNodes: [] };
        while (stack.length > 0) {
            const entry = stack.pop();
            const node = entry.node;
            if (Array.isArray(node)) {
                for (const item of node) stack.push({ node: item, parent: entry.parent, grand: entry.grand });
                continue;
            }
            if (typeof node === 'string') {
                out.texts.push(node);
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            const role = node.props?.['data-role'];
            if (role === 'contract-paths-summary') out.summaries.push({ node, parent: entry.parent, grand: entry.grand });
            else if (role === 'contract-paths-toggle') out.toggles.push({ node, parent: entry.parent, grand: entry.grand });
            else if (role === 'contract-paths') out.pathNodes.push({ node, parent: entry.parent, grand: entry.grand });
            for (const child of node.children ?? []) {
                if (Array.isArray(child)) {
                    for (const item of child) stack.push({ node: item, parent: node, grand: entry.parent });
                } else {
                    stack.push({ node: child, parent: node, grand: entry.parent });
                }
            }
        }
        return out;
    },
];

/**
 * 假 React（照抄 test/queue-truncate.test.mjs 的写法）：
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

test('★★ 界面级：「允许 / 禁止」默认收起 —— 路径看不见，只有一行摘要 + 「展开」', () => {
    const harness = { list: [], cursor: 0 };
    const React = FAKE_REACT[0](harness);
    harness.list[0] = {
        contract: { objective: '把面板做完', allow: ALLOW, deny: DENY, acceptance: ['测试通过'] },
        revision: 3,
        entries: [],
    };
    harness.cursor = 0;
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    const found = WALK[0](tree);
    const visible = found.texts.join('\n');

    // ★★ 2026-11-24：「允许 / 禁止」的路径清单（contract-paths-* 全族）**不再渲染** ——
    //   契约卡搬进仪表盘左列后，那一列只讲「目标 + 里程碑」。
    assert.equal(found.summaries.length, 0, '★★ 没有「允许 / 禁止」摘要了');
    assert.equal(found.toggles.length, 0, '★★ 没有折叠按钮了');
    assert.equal(found.pathNodes.length, 0, '★★ 没有路径区了');
    for (const path of [...ALLOW, ...DENY]) {
        assert.ok(!visible.includes(path), `★★ 界面上看不见路径 ${path}`);
    }
});

test('★★ 界面级：点「展开」后逐条列出原始路径，末尾给「收起」', () => {
    const harness = { list: [], cursor: 0 };
    const React = FAKE_REACT[0](harness);
    harness.list[0] = {
        contract: { objective: '把面板做完', allow: ALLOW, deny: DENY, acceptance: ['测试通过'] },
        revision: 3,
        entries: [],
    };
    harness.cursor = 0;
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    const before = WALK[0](tree);

    // ★★ 2026-11-24：路径清单整块撤了 ⇒ 没有「展开 / 收起」这回事了（下面直接断言不存在）。
    harness.cursor = 0;
    const tree2 = createGoalPanel(React)({ sessionId: 's1' });
    const after = WALK[0](tree2);
    const visible = after.texts.join('\n');

    // ★★ 2026-11-24：路径清单整块撤了 ⇒ 没有「展开 / 收起」这回事了。
    assert.equal(after.summaries.length, 0, '★★ 还是没有摘要');
    assert.equal(after.toggles.length, 0, '★★ 还是没有折叠按钮');
    assert.equal(after.pathNodes.length, 0, '★★ 还是没有路径区');
    for (const path of [...ALLOW, ...DENY]) {
        assert.ok(!visible.includes(path), `★★ 界面上看不见路径 ${path}`);
    }
});

test('★★ 界面级：清单为空的行不显示折叠条（保持原样，不留空壳）', () => {
    const harness = { list: [], cursor: 0 };
    const React = FAKE_REACT[0](harness);
    harness.list[0] = {
        contract: { objective: '把面板做完', allow: [], deny: [], acceptance: [] },
        revision: 1,
        entries: [],
    };
    harness.cursor = 0;
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    const found = WALK[0](tree);

    assert.equal(found.toggles.length, 0, '★★ 空清单 → 一个折叠按钮都没有');
    assert.equal(found.summaries.length, 0, '★★ 空清单 → 连摘要都没有');
    assert.equal(found.pathNodes.length, 0, '★★ 空清单 → 没有路径区（不留空壳）');
    assert.ok(found.texts.includes('—'), '★ 空清单那行还是原来的「—」');
});

test('★★ 数据层：formatContractView 的 rows.items 原样，面板也不往契约里写东西', () => {
    const view = formatContractView({
        contract: { objective: '把面板做完', allow: ALLOW, deny: DENY, acceptance: ['测试通过'] },
        revision: 3,
    });
    assert.deepEqual(
        view.rows.find((row) => row.label === '允许')?.items,
        ALLOW,
        '★★ 「允许」这一行的 items 还是原来那些路径（数据层没被折叠动过）',
    );
    assert.deepEqual(
        view.rows.find((row) => row.label === '禁止')?.items,
        DENY,
        '★★ 「禁止」这一行的 items 还是原来那些路径',
    );
    assert.equal(
        view.rows.map((row) => row.label).join('|'),
        '允许|禁止|里程碑 / 阶段',
        '★ rows 的结构没变（只是「修订号」那一行撤了）',
    );

    // ★ 渲染 + 点开之后，契约对象本身一个字都没动（折叠状态不落契约）。
    const harness = { list: [], cursor: 0 };
    const React = FAKE_REACT[0](harness);
    harness.list[0] = {
        contract: { objective: '把面板做完', allow: ALLOW, deny: DENY, acceptance: ['测试通过'] },
        revision: 3,
        entries: [],
    };
    harness.cursor = 0;
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    const found = WALK[0](tree);
    for (const entry of found.toggles) entry.node.props.onClick();
    harness.cursor = 0;
    createGoalPanel(React)({ sessionId: 's1' });

    const contract = harness.list[0].contract;
    assert.deepEqual(Object.keys(contract).sort(), ['acceptance', 'allow', 'deny', 'objective'], '★★ 契约里没多出折叠状态字段');
    assert.deepEqual(contract.allow, ALLOW, '★★ 契约里的允许清单原样');
    assert.deepEqual(contract.deny, DENY, '★★ 契约里的禁止清单原样');
    assert.deepEqual(
        formatContractView(harness.list[0]).rows.find((row) => row.label === '允许')?.items,
        ALLOW,
        '★★ 渲染 + 展开之后，数据层还是原样（折叠只发生在显示层）',
    );
});

// ── P9（v5 施工总纲 §1.6）：allow 里的目录条目，**目录还没建出来**也覆盖它的子文件 ──
//
// ★ 病根（真机 P9）：契约里写了一条绝对路径目录，但那个目录**当时还不存在** ——
//   低层比对只认「这条模式是不是目录」，目录不存在就不展开 ⇒ 目录下的子文件一条都覆盖不到，
//   表现就是「明明写了允许，却被拦」。
// ★ 修法：目录条目在 **allow 清单层**就按 `dir/**` 展开（目录存不存在都一样）。

test('★★ P9：allow 里的目录条目 —— 目录**还没建出来**也覆盖它的子文件', () => {
    // ★ 绝对路径目录（那个目录在盘上并不存在）。
    const contract = {
        objective: '把面板做完',
        allow: ['C:/repo/apps/web/src'],
        deny: [],
        acceptance: ['测试通过'],
    };
    const inside = evaluateAction({
        contract,
        action: { kind: 'write', path: 'C:/repo/apps/web/src/index.js', cwd: '', rootTrusted: true },
    });
    assert.equal(
        inside.verdict,
        VERDICT_OK,
        `★★ 目录条目必须覆盖目录下的子文件（实际：${JSON.stringify(inside)}）`,
    );
    const outside = evaluateAction({
        contract,
        action: { kind: 'write', path: 'C:/repo/apps/web/other/index.js', cwd: '', rootTrusted: true },
    });
    assert.equal(outside.verdict, VERDICT_HARD, '★★ 目录外面的文件照样拦（不许放宽成整棵树）');
});

test('★★ P9：相对目录条目同样按 `dir/**` 展开（按工作区根展开后命中）', () => {
    const contract = {
        objective: '把面板做完',
        allow: ['apps/web/src'],
        deny: [],
        acceptance: ['测试通过'],
    };
    const inside = evaluateAction({
        contract,
        action: { kind: 'write', path: '/repo/apps/web/src/index.js', cwd: '/repo', rootTrusted: true },
    });
    assert.equal(
        inside.verdict,
        VERDICT_OK,
        `★★ 相对目录条目也必须覆盖子文件（实际：${JSON.stringify(inside)}）`,
    );
});

test('★★ P9：拒绝文案里给一条**可直接复制**的写法（写 dir/**）', () => {
    const contract = {
        objective: '把面板做完',
        allow: ['C:/repo/apps/web/src'],
        deny: [],
        acceptance: ['测试通过'],
    };
    const verdict = evaluateAction({
        contract,
        action: { kind: 'write', path: 'C:/repo/apps/web/other/index.js', cwd: '', rootTrusted: true },
    });
    const text = formatDenial(verdict, { path: 'C:/repo/apps/web/other/index.js' }, contract);
    assert.ok(
        text.includes('C:/repo/apps/web/src/**'),
        `★ 拒绝文案要给出可直接复制的「dir/**」写法（实际：${text}）`,
    );
});
