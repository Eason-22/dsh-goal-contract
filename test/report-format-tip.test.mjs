import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { firstGoalGuideText, objectiveOverLimitText } from '../src/index.js';

/**
 * 2026-11-26 用户拍板删掉「汇报进度用表格」这条注入；本文件从 300 行行为测试改成 4 条防回归断言。
 *
 * ★ 来历（这个文件为什么变成这样）：
 *   这个文件原来测的是「汇报进度用表格」这条注入的**行为**（文案逐字、字数上限、
 *   触发时机、注入次数、引导里那句……），300+ 行。用户 2026-11-26 拍板把这条注入删掉，
 *   那些行为**没有存在物可测了** —— 继续留着只会变成「测一个已经不存在的东西」，
 *   而且其中 4 条会直接变红（它们断言那行提示还在）。
 *   所以整份重写成 4 条**「不许回来」**守卫：
 *
 *   ① reportFormatTip 这个标识符不许再出现在 src/index.js 里；
 *   ② 「汇报进度用表格」这串字不许再出现在 src/index.js 里（更严格：换一种说法也不许）；
 *   ③ **对照组**：objectiveOverLimitText 还在、还接在同一条注入通道上、行为边界也没变
 *      —— 证明删「汇报格式」的时候没把「目标写太长了」那个真功能连坐删掉；
 *   ④ 注入那条**通道**没拆：reportFormatText 变量与 injectedSessionMessage(reportFormatText)
 *      都还在 —— 证明只是内容空了，机制保留（以后这条通道还要用）。
 *
 * ★ 为什么用「读源码」而不是「跑行为」：被删掉的行为没有可观测输出了；
 *   而「不许回来」这件事本身是可观测的 —— 源码里出现那个标识符 / 那串字，就是它回来了。
 *
 * ★ 通道**没拆**这件事要特别说清：用户删的是**内容**（那句汇报格式的话），
 *   不是这条注入通道。工具成功 → 置位 → 下一轮 pre-step 消费一次 → 注入，
 *   这套机制原样保留，现在注入的是「目标超过 100 字，把目标压短」那一句。
 */

/** 被查的源码（src/index.js 的正文）。 */
const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');

test('★ ① reportFormatTip 不许再出现在 src/index.js 里（2026-11-26 用户拍板删掉这条注入）', () => {
    assert.ok(
        !src.includes('reportFormatTip'),
        '★ reportFormatTip 不许回来（连注释里提一句都不行 —— 那说明有人准备把它接回去）',
    );
});

test('★ ② 「汇报进度用表格」这串字不许再出现在 src/index.js 里（首句引导那半句也一起删了）', () => {
    assert.ok(
        !src.includes('汇报进度用表格'),
        '★ 「汇报进度用表格」不许回来（换个说法也不许 —— 这条注入整个没了）',
    );
    // ★ 附带：首句引导第 3 行的**幸存内容**还在（删的是末尾那半句，不是整行）。
    //   极简任务的边界钉子（问一句话就答完）是 2026-11-24 用户定稿的三要素之一，
    //   别的文件只钉到「极简的任务」四个字，这两个字钉子只有这里有 —— 别丢。
    const text = firstGoalGuideText(null);
    const lines = text.split('\n');
    assert.equal(lines.length, 3, `★ 引导仍是 3 行（实际 ${lines.length} 行）`);
    assert.match(lines[2], /极简的任务/, '★ 第 3 行仍说清「极简的任务不用建」');
    assert.match(lines[2], /问一句话就答完/, '★ 极简的边界钉子（问一句话就答完）仍在');
    assert.doesNotMatch(text, /不建也不拦你|照常干活/, '★ 旧口径「通用退出许可」不许回来');
});

test('★ ③ 对照组：objectiveOverLimitText 还在、还接在同一条通道上、行为边界也没变', () => {
    // 源码级：函数还在，且仍被 pre-step 那条通道调用（没被连坐删掉）。
    assert.ok(src.includes('objectiveOverLimitText'), '★ objectiveOverLimitText 还在');
    assert.ok(
        src.includes('objectiveOverLimitText(contract)'),
        '★ 它仍被 pre-step 那条注入通道调用（删的时候没把它连坐）',
    );
    // 行为级：边界一条没变（50 字不提 / 恰好 100 字不提 / 101 字才提并说清怎么压）。
    // ★ 全仓只有这一个文件测它的行为 —— 只做源码级断言就等于真丢了一条真功能的覆盖。
    assert.equal(objectiveOverLimitText({ objective: '目'.repeat(50) }), '', '★ 50 字 → 不提');
    assert.equal(objectiveOverLimitText({ objective: '目'.repeat(100) }), '', '★ 恰好 100 字 → 不提');
    const over = objectiveOverLimitText({ objective: '目'.repeat(101) });
    assert.notEqual(over, '', '★ 101 字 → 要补一句');
    assert.match(over, /101 字/, '★ 要说清当前多少字');
    assert.match(over, /goal_contract/, '★ 要给出能直接用的下一步（goal_contract 压短）');
    assert.doesNotMatch(over, /必须|否则拒绝|不建就|会被拦/, '★ 不许用威胁句式');
});

test('★ ④ 注入那条通道没拆：reportFormatText 变量与 injectedSessionMessage(reportFormatText) 都还在', () => {
    assert.ok(src.includes('reportFormatText'), '★ reportFormatText 变量还在');
    assert.ok(
        src.includes('injectedSessionMessage(reportFormatText)'),
        '★ 注入那一步还在（内容空了，机制保留 —— 以后这条通道还要用）',
    );
});
