/**
 * 收尾清单构建器（`src/rules.js` 的 `buildClosingList`）—— P3 真实行为用例。
 *
 * ★ 为什么单列这一份：收尾清单的 300 字上限常量曾经被误删，函数一调用就抛
 *   ReferenceError，又被上层 try/catch 吞掉 ⇒ 12-19 之后收尾清单 0 条注入，
 *   只做源码字符串断言的用例全绿。这里**真正调用** buildClosingList 钉住：
 *   ① 空输入 ⇒ 空串；目标完成 + 欠账 + 未结 note ⇒ 正常成文（不抛）；
 *   ② ≤300 码点（与 README 口径一致）：不超过上限时原样、正好 300 不截断、
 *      超过 300 截到 300 并以「…」收尾；删掉上限常量时本文件立刻变红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { CLOSING_LIST_MAX, buildClosingList } from '../src/rules.js';

test('★ P3：收尾清单空输入 ⇒ 空串（不抛错）', () => {
    assert.equal(buildClosingList(), '');
    assert.equal(buildClosingList({}), '');
    assert.equal(buildClosingList({ debts: [], notes: [] }), '');
    assert.equal(buildClosingList({ goalDone: false, debts: [], notes: [] }), '');
});

test('★ P3：收尾清单正常成文（目标完成 + 欠账 + 未结 note 全带上，不截断短文本）', () => {
    const out = buildClosingList({
        goalDone: true,
        debts: [{ content: '补 README 口径' }, { text: '清临时文件' }],
        notes: [{ text: '回头补一个边界用例' }],
    });
    assert.equal(out, '【收尾清单】目标已完成 ｜ 欠账 2 条：「补 README 口径」、「清临时文件」 ｜ 未结 note 1 条：「回头补一个边界用例」');
    assert.equal(Array.from(out).length <= CLOSING_LIST_MAX, true);
    assert.equal(out.endsWith('…'), false, '短文本不许被截断');
});

test('★ P3：收尾清单上限 = 300 码点（≤300 原样、正好 300 不截断、301 截成 300 且以「…」收尾）', () => {
    assert.equal(CLOSING_LIST_MAX, 300, '上限常量必须是 300（与 README 口径一致）');
    const short = buildClosingList({ goalDone: true, debts: [{ content: 'x' }] });
    // 初始前缀 + 一条欠账的固定包装（「」）占多少码点：用 n=1 的全长反推。
    const baseLen = Array.from(short).length - 1;
    const exact300 = buildClosingList({ goalDone: true, debts: [{ content: 'x'.repeat(300 - baseLen) }] });
    assert.equal(Array.from(exact300).length, 300, '正好 300 码点');
    assert.equal(exact300.endsWith('…'), false, '正好 300 不截断');
    const full301 = buildClosingList({ goalDone: true, debts: [{ content: 'x'.repeat(301 - baseLen) }] });
    const original301 = `【收尾清单】目标已完成 ｜ 欠账 1 条：「${'x'.repeat(301 - baseLen)}」`;
    assert.equal(Array.from(original301).length, 301, '夹具本身正好 301 码点');
    assert.equal(Array.from(full301).length, 300, '超过 300 必须截到 300 码点');
    assert.equal(full301, `${Array.from(original301).slice(0, 299).join('')}…`, '截断结果 = 前 299 码点 + 省略号');
});

test('★ P3：收尾清单超长（多欠账 + 多 note）⇒ 真正调用不抛、按码点截到 ≤300 并以「…」收尾', () => {
    const out = buildClosingList({
        goalDone: true,
        debts: [{ content: '欠'.repeat(400) }, { content: '账'.repeat(200) }],
        notes: [{ text: '记'.repeat(300) }],
    });
    const points = Array.from(out);
    assert.equal(points.length, CLOSING_LIST_MAX, '截断后正好 300 码点');
    assert.equal(points.length <= 300, true, '≤300 字（按码点）');
    assert.equal(out.endsWith('…'), true, '截断后用「…」收尾');
    assert.equal(out.startsWith('【收尾清单】目标已完成 ｜ 欠账 2 条：「欠欠欠'), true, '保留抬头与内容前缀');
});
