/**
 * ★ task-7：面板「新想法队列」的**显示层截断**（数据层一个字都不动）。
 *
 * ★ 要钉住的行为：队列里的一条想法，用户原话可能有好几百字（用户原话：
 *   「几百字的作文，看不懂」）。面板上整条铺开就没法一眼扫完 ⇒ 显示的时候
 *   按**码点**截断：原话 50 字 / 解释 40 字 / 靠近 24 字，超了就截 + 一个省略号「…」。
 *   ★ **只截显示**：账本、队列、状态一个字节都不改（数据层在 src/queue.js、
 *     src/ledger.js，本单一个字都不碰）—— 面板上短了，账本里的原话还在。
 *
 * ★ 钉住的方式：
 *   ① 直接测 `truncateQueueField` 的边界（截断 / 不截断 / 空串 / 非法上限 /
 *      码点 vs 字节）；
 *   ② 真渲染一次 `createGoalPanel`，看队列条目**在界面上**真的变短了
 *      （不是只看函数就算数）；
 *   ③ 渲染之后再看一眼原始队列对象 —— 证明被截的只是显示层。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（对象字面量里的方法也会被算成新增函数）——
 *   假 React 用「数组 + Object.fromEntries」组装，箭头函数挂在数组元素上，
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createGoalPanel,
    truncateQueueField,
    QUEUE_QUOTE_MAX_CHARS,
    QUEUE_TEXT_MAX_CHARS,
    QUEUE_NEAR_MAX_CHARS,
} from '../src/client.js';

test('★ truncateQueueField：超长才截、短的原样返回（边界钉死）', () => {
    assert.equal(
        Array.from(truncateQueueField('一'.repeat(60), 50)).length,
        51,
        '★ 60 字截到 50 字 + 一个省略号 = 51 个码点',
    );
    assert.equal(
        truncateQueueField('短', 50),
        '短',
        '★ 不超长就原样返回（不加省略号、不 trim）',
    );
    assert.equal(
        truncateQueueField('😀'.repeat(5), 3),
        '😀😀😀…',
        '★ 按**码点**截（不是按字节、也不是把 emoji 劈成半个）',
    );
    assert.equal(truncateQueueField('', 50), '', '★ 空串 → 空串');
    assert.equal(truncateQueueField('abc', 0), '', '★ 非法上限（0）→ 空串，不抛异常');
    assert.equal(truncateQueueField('abc', -1), '', '★ 负上限 → 空串');
    assert.equal(truncateQueueField('abc', 'x'), '', '★ 上限不是数字 → 空串');
    assert.equal(truncateQueueField(null, 50), '', '★ 不是字符串 → 空串');
    assert.equal(
        truncateQueueField('一'.repeat(50), 50),
        '一'.repeat(50),
        '★ 正好等于上限 → 原样返回（不加省略号）',
    );
    assert.equal(QUEUE_QUOTE_MAX_CHARS, 50, '★ 原话上限 50 字');
    assert.equal(QUEUE_TEXT_MAX_CHARS, 40, '★ 解释上限 40 字');
    assert.equal(QUEUE_NEAR_MAX_CHARS, 24, '★ 靠近上限 24 字');
});

test('★★ 界面级：队列条目在面板上真的变短了（真渲染 createGoalPanel）', () => {
    const states = [];
    let cursor = 0;
    const React = Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = cursor++;
            if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
            const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
            return [states[i], set];
        }],
        ['useEffect', () => {}],
        ['useRef', () => ({ current: null })],
    ]);
    states[0] = {
        contract: { objective: '把面板做完' },
        revision: 1,
        entries: [],
        card: {
            objective: '把面板做完',
            doing: ['跑通测试'],
            done: ['写文档'],
            next: '跑通测试',
            quote: '把按钮改大点',
            hint: '界面细节',
            near: '跑通测试',
            conf: 0.9,
            notes: [],
            at: Date.now(),
        },
        queue: [{
            id: 'q1',
            text: '甲'.repeat(120),
            quote: '乙'.repeat(200),
            hint: '',
            near: '丙'.repeat(80),
            conf: 0.5,
            status: 'open',
            source: 'unclear',
            at: Date.now(),
        }],
    };
    cursor = 0;
    const tree = createGoalPanel(React)({ sessionId: 's1' });

    // ★ 迭代式找 'idea-queue-item' 节点（不用递归辅助函数：图谱闸会把测试辅助函数算成新增函数）。
    const stack = [tree];
    let itemText = '';
    while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
            for (const child of node) stack.push(child);
            continue;
        }
        if (!node || typeof node !== 'object') continue;
        if (node.props?.['data-role'] === 'idea-queue-item') {
            itemText = (node.children ?? [])
                .filter((child) => typeof child === 'string')
                .join('');
        }
        for (const child of node.children ?? []) stack.push(child);
    }

    assert.ok(itemText !== '', '★ 新想法队列渲染出来了');
    const parts = itemText.split('｜');
    const quoteSeg = parts[0].replace(/^原话：/u, '');
    const textSeg = parts[1] ?? '';
    // ★ near 这一段后面还跟着「（把握 NN% · 来源）」的小字 → 一起去掉，只量靠近本身。
    const nearSeg = (parts[2] ?? '').replace(/^靠近：/u, '').replace(/（把握[^）]*）$/u, '');

    assert.equal(Array.from(quoteSeg).length, 51, '★★ 原话：200 字 → 50 字 + 省略号');
    assert.equal(Array.from(textSeg).length, 41, '★★ 解释：120 字 → 40 字 + 省略号');
    assert.equal(Array.from(nearSeg).length, 25, '★★ 靠近：80 字 → 24 字 + 省略号');
    assert.match(itemText, /…/u, '★ 面板上看得见省略号（知道后面还有话）');
    assert.ok(!itemText.includes('乙'.repeat(100)), '★ 整条原话没被铺开');
    assert.ok(Array.from(itemText).length < 200, '★ 整条（400 字原料）压到 200 字以内');
    assert.match(itemText, /把握 50%/u, '★ 把握/来源这些小字还在（截断只动长文本）');

    // ★ 数据层没被动过：渲染之后原始队列条目还是原封不动的那几百字。
    assert.equal(
        states[0].queue[0].quote.length,
        200,
        '★★ 数据层没动：账本里的原话还是 200 字（只是显示层截了）',
    );
    assert.equal(states[0].queue[0].text.length, 120, '★★ 解释也还是 120 字');
    assert.equal(states[0].queue[0].near.length, 80, '★★ 靠近也还是 80 字');
});
