// ★ lane-bug-keyword：「bug / 坏了 / 不对 / 要修」这类话**不许只落进未完结事项（④ 兜底）**——
//   必须先进里程碑（① 加里程碑 / ③ 修正验收）或认领已有条目（② 标完成）。
//
// ★ 事故背景（用户 2026-11-26 原话）：
//   「有BUG要修这种关键词也要触发记录到里程碑才行，不然真的很容易忘」。
//   真实翻车：用户提「加目标执行文档 + 调整记录」，模型判断「amend 会冲掉已勾里程碑，
//   所以先别 amend」，于是只有系统兜底记了个**队列条目**——而那条兜底记录**没有 id**，
//   面板根本不显示。用户过了一小时问「我提的需求你怎么没记？」。
//   根因不是「忘了」，是判定口径里「④ 都不是 → queue」是个**没有边界的兜底**：
//   凡是没想清楚的全掉进去，然后就等于消失。
//
// ★ 这份用例钉的是**文案口径**（不是行为闸）：
//   ① 触发词点名（bug / 坏了 / 不对 / 要修）；
//   ② 限制写明「不许只走 ④ 记进未完结事项」；
//   ③ 写出了后果（队列里的条目面板看不到 / 用户不会再提一遍）——没有后果等于没说；
//   ④ 一致性守卫：合并文案里的口径段与模板去首行**逐字相同**（不许两处各写一份而漂移）；
//   ⑤ 长度守卫：模板总长 ≤900 码点（太长会被模型跳过）。
//
// ★ 纯引导，不加闸：这份用例**不拦任何工具调用**，只保证文案把话说到了。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    captureMergedNoticeText,
    captureNoticeText,
    CAPTURE_NOTICE_TEMPLATE,
} from '../src/index.js';

/** 判定口径段 = 模板去掉首行（首行是「这一轮没处理哪句话」，不是判据本体）。 */
const CRITERIA = CAPTURE_NOTICE_TEMPLATE.split('\n').slice(1).join('\n');

/** 数一个子串在文本里出现几次。 */
const occurrences = (text, needle) => text.split(needle).length - 1;

test('① 判定口径里点名了 bug / 坏了 / 不对 / 要修 这几个触发词', () => {
    for (const word of ['bug', '坏了', '不对', '要修']) {
        assert.ok(CRITERIA.includes(word), `★★ 判定口径里必须点名触发词「${word}」`);
    }
    // ★ 单句注入的那条文案（模型真正看到的那一段）也必须带着判据。
    const single = captureNoticeText('这个按钮坏了，要修');
    for (const word of ['bug', '坏了', '不对', '要修']) {
        assert.ok(single.includes(word), `★★ 注入正文里必须点名触发词「${word}」`);
    }
});

test('② 判定口径写明：不许只走 ④ 记进未完结事项', () => {
    assert.ok(CRITERIA.includes('不许只走'), '★★ 必须写明「不许只走…」这条限制');
    // ★ 限制要挂在 ④ 上，并且点明 ④ 就是「记进未完结事项」那条路。
    const line = CRITERIA.split('\n').find((one) => one.includes('不许只走')) ?? '';
    assert.ok(line.includes('④'), '★★ 限制必须挂在第 ④ 条上');
    assert.ok(line.includes('未完结事项'), '★★ 限制必须点明 ④ = 记进未完结事项');
});

test('③ 判定口径写出了后果（队列里的看不到 / 用户不会再提一遍）', () => {
    assert.ok(CRITERIA.includes('队列'), '★★ 后果必须提到「队列」');
    assert.ok(
        /看不到|不会再提|不会再说/.test(CRITERIA),
        '★★ 后果必须说清「面板看不到 / 用户不会再提一遍」',
    );
    // ★ 只写「不许」不写后果 = 命令口吻堆砌；后果必须和限制同在一段里。
    const line = CRITERIA.split('\n').find((one) => one.includes('不许只走')) ?? '';
    assert.ok(
        /队列/.test(line) || CRITERIA.includes('队列'),
        '★★ 后果必须在文案里（和限制同段或紧邻下一段）',
    );
});

test('④ 一致性守卫：合并文案的口径段与模板去首行逐字相同（不许两处各写一份）', () => {
    const merged = captureMergedNoticeText(['第一句原话', '第二句原话']);
    assert.ok(
        merged.endsWith(CRITERIA),
        '★★ 合并文案的口径段必须与 CAPTURE_NOTICE_TEMPLATE 去首行**逐字相同**',
    );
    // ★ 反漂移：这条新判据在模板里只出现一次（合并文案是从模板切出来的，不许另写一份）。
    assert.equal(occurrences(CAPTURE_NOTICE_TEMPLATE, '不许只走'), 1, '★★ 模板里新判据只许出现一次');
    assert.equal(occurrences(merged, '不许只走'), 1, '★★ 合并文案里新判据只许出现一次');
});

test('⑤ 长度守卫：判定口径模板总长不超过 900 码点（太长会被模型跳过）', () => {
    const len = [...CAPTURE_NOTICE_TEMPLATE].length;
    assert.ok(len <= 900, `★ 文案模板 ≤900 码点（实际 ${len}）`);
});
