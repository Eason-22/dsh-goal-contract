// 测试闸：注入文本必须有一个硬预算上限（task-2）。
//
// 真机事故：注入文本是直接进 decision.messages 的，那一轮要送的还包含整个会话历史。
// 真机上撞过 `maximum context length is 1048576 tokens`（那次请求 5,448,793 token）——
// 账本/简报把注入撑爆，模型请求直接被宿主拒掉，整轮作废。
// 所以「注入字符串长度 ≤ 预算」必须是硬保证，不是「尽量」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    INJECTION_BUDGET_CHARS,
    INJECTION_KEEP_RECENT,
    fitInjectionBudget,
} from '../src/index.js';

// 假数据：模拟超长账本条目（不碰真实那份 23MB 账本文件）
const pad = (tag, size) => `${tag}:${'x'.repeat(size)}`;

test('导出预算常量（预算与保留条数都是正整数）', () => {
    assert.equal(typeof INJECTION_BUDGET_CHARS, 'number');
    assert.ok(INJECTION_BUDGET_CHARS > 0, '预算必须是正数');
    assert.equal(typeof INJECTION_KEEP_RECENT, 'number');
    assert.ok(INJECTION_KEEP_RECENT > 0, '保留条数必须是正数');
});

test('不超预算：原文照发，一个字都不改，也不打 WARN', () => {
    const warns = [];
    const logger = { warn: (message) => warns.push(message) };
    const entries = [
        { label: '卡住提醒', text: 'A'.repeat(100) },
        { label: '欠账清单', text: 'B'.repeat(100) },
    ];
    const result = fitInjectionBudget(entries, { budget: 1000, logger });
    assert.equal(result.truncated, false);
    assert.equal(result.text, `${'A'.repeat(100)}\n${'B'.repeat(100)}`);
    assert.equal(result.kept, 2);
    assert.equal(result.dropped, 0);
    assert.equal(warns.length, 0, '没超预算不许打 WARN');
});

test('超预算：注入长度 ≤ 预算（硬保证），并在文本里写明被截断', () => {
    const warns = [];
    const logger = { warn: (message) => warns.push(message) };
    const entries = [
        { label: '欠账1', text: pad('欠账1', 5000) },
        { label: '欠账2', text: pad('欠账2', 5000) },
        { label: '欠账3', text: pad('欠账3', 5000) },
    ];
    const budget = 2000;
    const result = fitInjectionBudget(entries, { budget, logger });
    assert.equal(result.truncated, true);
    assert.ok(result.text.length <= budget, `注入长度必须 ≤ 预算（实测 ${result.text.length}，预算 ${budget}）`);
    assert.ok(result.text.includes('已截断'), '注入文本里必须写明被截断');
    assert.equal(result.originalLength, 3 * (4 + 5000) + 2);
    console.log(`[注入预算] 原始 ${result.originalLength} 字符 → 预算 ${budget} → 实测 ${result.text.length} 字符（保留 ${result.kept} 条 / 丢掉 ${result.dropped} 条）`);
});

test('超预算：只保留最近 N 条（更早的丢掉），并打一条 WARN 留痕', () => {
    const warns = [];
    const logger = { warn: (message) => warns.push(message) };
    const keepRecent = 2;
    const entries = [
        { label: 'OLD-1', text: pad('OLD-1', 100) },
        { label: 'OLD-2', text: pad('OLD-2', 100) },
        { label: 'OLD-3', text: pad('OLD-3', 100) },
        { label: 'OLD-4', text: pad('OLD-4', 100) },
        { label: 'NEWEST-1', text: pad('NEWEST-1', 100) },
        { label: 'NEWEST-2', text: pad('NEWEST-2', 100) },
    ];
    const result = fitInjectionBudget(entries, { budget: 200, keepRecent, logger });
    assert.equal(result.truncated, true);
    assert.equal(result.kept, keepRecent, '只保留最近 N 条');
    assert.equal(result.dropped, entries.length - keepRecent, '其余条目丢掉');
    assert.ok(!result.text.includes('OLD-1'), '最早的条目必须被丢掉');
    assert.ok(result.text.includes('NEWEST-2'), '最近的条目必须保留');
    assert.equal(warns.length, 1, '超预算必须打且只打一条 WARN');
    const warn = warns[0];
    assert.ok(warn.includes('超预算'), 'WARN 要写明超预算');
    assert.ok(warn.includes('原始'), 'WARN 要带原始长度读数');
    assert.ok(warn.includes('预算'), 'WARN 要带预算读数');
    console.log(`[注入预算] WARN 留痕：${warn}`);
});

test('单条就超预算：照样硬兜底（结果依然 ≤ 预算）', () => {
    const result = fitInjectionBudget([{ label: '巨无霸', text: pad('巨无霸', 100000) }], { budget: 500 });
    assert.equal(result.truncated, true);
    assert.ok(result.text.length <= 500, `必须被硬切（实测 ${result.text.length}）`);
    console.log(`[注入预算] 单条 100008 字符 → 预算 500 → 实测 ${result.text.length} 字符`);
});

test('开工前注入通道接了硬闸（源码级）', () => {
    const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.ok(source.includes('fitInjectionBudget(['), '注入点必须走 fitInjectionBudget');
    assert.ok(source.includes('budget: INJECTION_BUDGET_CHARS'), '注入点必须用统一预算常量');
    assert.ok(source.includes('keepRecent: INJECTION_KEEP_RECENT'), '注入点必须用统一保留条数');
});
