/**
 * 车道 B：三个检测器的单测（2026-11-26）。
 *
 * ★ 口径（2 人复核过）：每个检测器 **≥3 个命中例 + ≥2 个反例（对照组）**。
 *   反例是**对照组** —— 它们证明判据不是「见字就抓」，而是真有信号才抓。
 *
 * ★ 三条最容易误判的，必须钉死：
 *   ① 同一条命令跑两次但**输出变了** → 不算循环（指纹里含结果）；
 *   ② markdown 表格线 `------` 与表格行 `| a | b |` → 不算文本重复；
 *   ③ 「这个方案可以」「继续」→ 不算用户驳回。
 *
 * ★ 这份文件只测 `src/stuck.js` 里的三个**纯函数**，不碰任何接线行为。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    DEFAULT_LOOP_THRESHOLD,
    DEFAULT_TEXT_REPEAT_THRESHOLD,
    detectLoop,
    detectTextRepeat,
    detectUserReject,
} from '../src/stuck.js';

/** 造一条工具调用记录（字段与 detectLoop 的入参一致）。 */
function call(tool, args, resultText, at = 0, isError = false) {
    return { tool, args, resultText, isError, at };
}

/* ══════════════════════════════════════════════════════════════════════════
 * detectLoop —— 循环检测
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 循环检测 · 命中①：同一个「参数+结果」连续 3 次 = 原地打转', () => {
    const history = [
        call('ops_bash', { command: 'echo a' }, 'a\n', 1),
        call('ops_bash', { command: 'echo a' }, 'a\n', 2),
        call('ops_bash', { command: 'echo a' }, 'a\n', 3),
    ];
    const r = detectLoop(history);
    assert.equal(r.hit, true, '连续 3 次同样调用同样输出应命中');
    assert.equal(r.kind, 'repeat');
    assert.ok(r.evidence.length > 0, '命中必须给出证据（证据要能定位到第几条）');
    assert.match(r.evidence, /ops_bash/, '证据里要能看出是哪个工具');
});

test('★ 循环检测 · 命中②：来回摆动 A→B→A→B（连续两个来回）', () => {
    const history = [
        call('ops_bash', { command: 'ls -a' }, 'a.txt\n', 1),
        call('ops_bash', { command: 'cat b.txt' }, 'bbb\n', 2),
        call('ops_bash', { command: 'ls -a' }, 'a.txt\n', 3),
        call('ops_bash', { command: 'cat b.txt' }, 'bbb\n', 4),
    ];
    const r = detectLoop(history);
    assert.equal(r.hit, true, 'A→B→A→B 应命中');
    assert.equal(r.kind, 'oscillate');
    assert.ok(r.evidence.length > 0);
});

test('★ 循环检测 · 命中③：连续 5 次同样调用（超过阈值也算）', () => {
    const history = [];
    for (let i = 1; i <= 5; i += 1) {
        history.push(call('ops_bash', { command: 'npm test' }, 'failed: 3 errors\n', i));
    }
    const r = detectLoop(history);
    assert.equal(r.hit, true);
    assert.equal(r.kind, 'repeat');
    assert.match(r.evidence, /5/, '证据里要写清连续了几次');
});

test('★ 循环检测 · 命中④：参数键顺序不同也算同一次调用（指纹稳定）', () => {
    const history = [
        call('ops_bash', { command: 'x', cwd: 'C:/a' }, 'r\n', 1),
        call('ops_bash', { cwd: 'C:/a', command: 'x' }, 'r\n', 2),
        call('ops_bash', { command: 'x', cwd: 'C:/a' }, 'r\n', 3),
    ];
    const r = detectLoop(history);
    assert.equal(r.hit, true, '键顺序不同的同一组参数应算同一次调用');
    assert.equal(r.kind, 'repeat');
});

test('★ 循环检测 · 阈值参数化：默认 3，调成 4 就得 4 次才命中', () => {
    assert.equal(DEFAULT_LOOP_THRESHOLD, 3, '默认阈值必须是 3');
    const three = [
        call('ops_bash', { command: 'echo a' }, 'a\n', 1),
        call('ops_bash', { command: 'echo a' }, 'a\n', 2),
        call('ops_bash', { command: 'echo a' }, 'a\n', 3),
    ];
    assert.equal(detectLoop(three).hit, true, '默认阈值 3 → 3 次命中');
    assert.equal(detectLoop(three, { threshold: 4 }).hit, false, '阈值 4 → 3 次不够');
    assert.equal(detectLoop(three, 4).hit, false, '阈值也接受直接传数字');
    const four = [...three, call('ops_bash', { command: 'echo a' }, 'a\n', 4)];
    assert.equal(detectLoop(four, { threshold: 4 }).hit, true, '阈值 4 → 4 次命中');
});

test('★ 循环检测 · 反例①：同一条命令跑两次但输出变了 = 有进展，不算循环', () => {
    const twice = [
        call('ops_bash', { command: 'echo a' }, 'a\n', 1),
        call('ops_bash', { command: 'echo a' }, 'b\n', 2),
    ];
    assert.equal(detectLoop(twice).hit, false, '输出变了 → 指纹不同 → 不算循环');

    // 更强的一版：连着 3 次同参数但每次输出都不同 —— 数量够阈值，信号仍是「有进展」
    const threeDiff = [
        call('ops_bash', { command: 'echo a' }, 'a\n', 1),
        call('ops_bash', { command: 'echo a' }, 'b\n', 2),
        call('ops_bash', { command: 'echo a' }, 'c\n', 3),
    ];
    const r = detectLoop(threeDiff);
    assert.equal(r.hit, false, '指纹必须包含结果：输出变过就不算原地打转');
    assert.equal(r.kind, '');
});

test('★ 循环检测 · 反例②：工具/参数各不相同 = 正常干活，不算循环', () => {
    const history = [
        call('ops_bash', { command: 'ls' }, 'a\n', 1),
        call('ops_bash', { command: 'cat' }, 'b\n', 2),
        call('ops_bash', { command: 'grep' }, 'c\n', 3),
    ];
    assert.equal(detectLoop(history).hit, false);
});

test('★ 循环检测 · 反例③：只有一个来回（A→B→A）不算摆动', () => {
    const history = [
        call('ops_bash', { command: 'ls -a' }, 'a.txt\n', 1),
        call('ops_bash', { command: 'cat b.txt' }, 'bbb\n', 2),
        call('ops_bash', { command: 'ls -a' }, 'a.txt\n', 3),
    ];
    const r = detectLoop(history);
    assert.equal(r.hit, false, '一个来回不够（要连续两个来回）');
    assert.equal(r.kind, '');
});

test('★ 循环检测 · 空输入不崩、不误报', () => {
    for (const bad of [undefined, null, [], 'nope', 42]) {
        const r = detectLoop(bad);
        assert.equal(r.hit, false);
        assert.equal(r.kind, '');
        assert.equal(r.evidence, '');
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * detectTextRepeat —— 文本重复
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 文本重复 · 命中①：同一行报错连着出现 6 次', () => {
    const text = '错误：文件不存在\n'.repeat(6);
    const r = detectTextRepeat(text);
    assert.equal(r.hit, true, '同一行重复 6 次应命中');
    assert.ok(r.times >= 6, `重复次数要 ≥6，实际 ${r.times}`);
    assert.ok(r.unit.length > 0, '命中必须给出重复单元');
    assert.match(r.unit, /文件不存在/, '重复单元要能看出是哪一段');
});

test('★ 文本重复 · 命中②：一整段中文重复 8 次', () => {
    const text = '我已经检查过这个文件了。'.repeat(8);
    const r = detectTextRepeat(text);
    assert.equal(r.hit, true);
    assert.ok(r.times >= 6, `重复次数要 ≥6，实际 ${r.times}`);
    assert.match(r.unit, /我已经检查过/);
});

test('★ 文本重复 · 命中③：前面一段引言、后面整块重复（块重复也算）', () => {
    const block = '第一步：读取配置\n第二步：解析配置\n';
    const text = `好的，开始处理。\n${block.repeat(6)}`;
    const r = detectTextRepeat(text);
    assert.equal(r.hit, true, '引言 + 整块重复应命中');
    assert.ok(r.times >= 6, `重复次数要 ≥6，实际 ${r.times}`);
    assert.match(r.unit, /第一步/);
});

test('★ 文本重复 · 阈值参数化：默认 6，调成 3 就得 3 次才命中', () => {
    assert.equal(DEFAULT_TEXT_REPEAT_THRESHOLD, 6, '默认阈值必须是 6');
    const text = '同样的内容。'.repeat(3);
    assert.equal(detectTextRepeat(text).hit, false, '默认阈值 6 → 3 次不够');
    assert.equal(detectTextRepeat(text, { threshold: 3 }).hit, true, '阈值 3 → 3 次命中');
    assert.equal(detectTextRepeat(text, 3).hit, true, '阈值也接受直接传数字');
});

test('★ 文本重复 · 反例①：markdown 表格线 `------` 不算重复', () => {
    const text = '------\n'.repeat(8);
    const r = detectTextRepeat(text);
    assert.equal(r.hit, false, '只有 1 个不同字符 → 不算「有内容的重复」');
    assert.equal(r.unit, '');
    assert.equal(r.times, 0);
});

test('★ 文本重复 · 反例②：表格行 `| a | b |` 不算重复', () => {
    const text = '| a | b |\n'.repeat(8);
    const r = detectTextRepeat(text);
    assert.equal(r.hit, false, '实义字符只占 25%（2/8）→ 不到 30% → 不算重复');
    assert.equal(r.unit, '');
    assert.equal(r.times, 0);
});

test('★ 文本重复 · 反例③：一整张真实 markdown 表格不算重复', () => {
    const text = [
        '| 名称 | 状态 |',
        '| --- | --- |',
        '| alpha | ok |',
        '| beta | ok |',
        '| gamma | ok |',
        '| delta | ok |',
    ].join('\n');
    const r = detectTextRepeat(text);
    assert.equal(r.hit, false, '表格本身不是「在重复」');
    assert.equal(r.times, 0);
});

test('★ 文本重复 · 反例④：正常的一段文字不算重复', () => {
    const text = '第一步读取配置，第二步解析配置，第三步写入结果，第四步校验输出。';
    const r = detectTextRepeat(text);
    assert.equal(r.hit, false);
    assert.equal(r.times, 0);
});

test('★ 文本重复 · 空输入不崩、不误报', () => {
    for (const bad of [undefined, null, '', '   ', 42]) {
        const r = detectTextRepeat(bad);
        assert.equal(r.hit, false);
        assert.equal(r.unit, '');
        assert.equal(r.times, 0);
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * detectUserReject —— 用户驳回分档
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 用户驳回 · 命中①：明确驳回（高置信）', () => {
    const sure = [
        '不对，重做',
        '还是不行',
        '这不是我要的',
        '你没有做到',
        '错了',
        '方向不对，换一个思路',
    ];
    for (const text of sure) {
        const r = detectUserReject(text);
        assert.equal(r.hit, true, `「${text}」应判为驳回`);
        assert.equal(r.level, 'sure', `「${text}」应是明确档`);
    }
});

test('★ 用户驳回 · 命中②：语气模糊（低置信）', () => {
    const vague = ['嗯…', '这样行吗', '好像不太对', '嗯...'];
    for (const text of vague) {
        const r = detectUserReject(text);
        assert.equal(r.hit, true, `「${text}」应判为驳回（模糊）`);
        assert.equal(r.level, 'vague', `「${text}」应是模糊档`);
    }
});

test('★ 用户驳回 · 反例①：「这个方案可以」「继续」不算驳回', () => {
    for (const text of ['这个方案可以', '继续', '看起来没问题，继续吧', '好的，辛苦了']) {
        const r = detectUserReject(text);
        assert.equal(r.hit, false, `「${text}」不该被判成驳回`);
        assert.equal(r.level, '', `「${text}」不该有任何档位`);
    }
});

test('★ 用户驳回 · 反例②：「对不对」是反问，不算明确驳回', () => {
    const r = detectUserReject('这样对不对');
    assert.equal(r.hit, true, '反问也算「有信号」，但不该是明确档');
    assert.equal(r.level, 'vague', '反问归模糊档');
});

test('★ 用户驳回 · 空输入不崩、不误报', () => {
    for (const bad of [undefined, null, '', '   ', 42]) {
        const r = detectUserReject(bad);
        assert.equal(r.hit, false);
        assert.equal(r.level, '');
    }
});
