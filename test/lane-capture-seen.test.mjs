/**
 * lane-capture-seen：捕获提醒去重状态（指纹 → 上次提醒时刻）的**纯函数层**。
 *
 * 缺口（用户 2026-11-26 报障「【捕获】同一句话连续多轮反复出现」）：
 *   `createCaptureReminderStore`（src/index.js）单实例内同一句只提醒一次，
 *   但去重状态活在**内存 Map** 里 —— 插件重载 / DSH 重启就清空，同一句被当成新话再提醒。
 *   解法是把「已提醒指纹」落盘；本单只做**可测、零 fs 依赖**的纯函数层（磁盘接线是下一单）。
 *
 * 本文件盯九件事（每条用例名都带 ★，跑全量时一眼能认出这条车道）：
 *   ① 窗口内（29 分钟）→ isRecentlySeen = true
 *   ② **对照组**：窗口外（31 分钟）→ false —— 这条是核心，证明它**不会永久静音**
 *   ③ 边界：恰好 30 分钟 → **按窗口内处理**（闭区间 age <= WINDOW）
 *   ④ markSeen **不改入参**（长度不变）+ 返回**新 Map** + 记录的时刻正确
 *   ⑤ markSeen 把窗口外的旧项剪掉（防落盘文件无限增长）
 *   ⑥ serializeSeen → deserializeSeen 往返一致（含中文指纹）
 *   ⑦ **容错**：空串 / 非 JSON / null / 数组 / 负数值 → 全部空 Map 且**绝不抛错**
 *   ⑧ 两个不同指纹互不影响（A 在窗口内、B 在窗口外）
 *   ⑨ 空 Map 的 serializeSeen 输出能被还原成空 Map
 *
 * 另加两条守卫：
 *   ⑩ pruneSeen 只留窗口内的项；
 *   ⑪ 非法参数一律 false / 空 Map（不猜、不崩）；
 *   ⑫ 源码守卫：src/capture-seen.js **零 fs/path 依赖**（本单硬要求：纯函数层）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    CAPTURE_SEEN_WINDOW_MS,
    isRecentlySeen,
    markSeen,
    pruneSeen,
    serializeSeen,
    deserializeSeen,
} from '../src/capture-seen.js';

const MINUTE = 60 * 1000;
/** 固定的「现在」：不依赖真实时钟，测试可重放。 */
const NOW = 1_700_000_000_000;

// ── ① 窗口内 ────────────────────────────────────────────────────────────────
test('★ ① 窗口内（29 分钟）→ isRecentlySeen 为 true', () => {
    const seen = new Map([['fp-a', NOW - 29 * MINUTE]]);
    assert.equal(isRecentlySeen(seen, 'fp-a', NOW), true);
});

// ── ② 对照组：窗口外 ────────────────────────────────────────────────────────
test('★ ② 对照组：窗口外（31 分钟）→ isRecentlySeen 为 false（不会永久静音）', () => {
    const seen = new Map([['fp-a', NOW - 31 * MINUTE]]);
    assert.equal(isRecentlySeen(seen, 'fp-a', NOW), false);
    // 对照口径：① 窗口内为 true、② 窗口外为 false —— 两者必须同时成立。
    const inside = new Map([['fp-a', NOW - 29 * MINUTE]]);
    assert.equal(isRecentlySeen(inside, 'fp-a', NOW), true);
    assert.notEqual(isRecentlySeen(inside, 'fp-a', NOW), isRecentlySeen(seen, 'fp-a', NOW));
});

// ── ③ 边界：恰好 30 分钟 ────────────────────────────────────────────────────
test('★ ③ 边界：恰好 30 分钟按「窗口内」处理（闭区间 age <= WINDOW）', () => {
    assert.equal(CAPTURE_SEEN_WINDOW_MS, 30 * MINUTE, '★ 时间窗常量必须是 30 分钟');
    const seen = new Map([['fp-a', NOW - CAPTURE_SEEN_WINDOW_MS]]);
    assert.equal(isRecentlySeen(seen, 'fp-a', NOW), true, '★ 恰好 30 分钟仍算窗口内');
    // 边界口径写清楚：再往前 1 毫秒就出窗口。
    const justOutside = new Map([['fp-a', NOW - CAPTURE_SEEN_WINDOW_MS - 1]]);
    assert.equal(isRecentlySeen(justOutside, 'fp-a', NOW), false, '★ 超过 30 分钟 1 毫秒就出窗口');
});

// ── ④ markSeen：不可变 + 新 Map + 时刻正确 ─────────────────────────────────
test('★ ④ markSeen 不改入参（长度不变）+ 返回新 Map + 记录的时刻正确', () => {
    const before = new Map([['fp-old', NOW - 1 * MINUTE]]);
    const sizeBefore = before.size;
    const after = markSeen(before, 'fp-new', NOW);

    assert.equal(before.size, sizeBefore, '★ 入参 Map 的长度不许变');
    assert.equal(before.has('fp-new'), false, '★ 入参 Map 不许被写入');
    assert.notEqual(after, before, '★ 必须返回新 Map（不许就地改）');
    assert.equal(after.get('fp-new'), NOW, '★ 记录的时刻必须就是 now');
    assert.equal(NOW - after.get('fp-new'), 0, '★ 记录时长：刚提醒 → 与 now 相差 0ms');
    assert.equal(after.get('fp-old'), NOW - 1 * MINUTE, '★ 窗口内的旧项要留着');
});

// ── ⑤ markSeen：剪掉过期项 ──────────────────────────────────────────────────
test('★ ⑤ markSeen 会把窗口外的旧项剪掉（40 分钟前的项 mark 后消失）', () => {
    const before = new Map([
        ['fp-stale', NOW - 40 * MINUTE],
        ['fp-fresh', NOW - 5 * MINUTE],
    ]);
    const after = markSeen(before, 'fp-new', NOW);

    assert.equal(after.has('fp-stale'), false, '★ 窗口外的旧项必须被剪掉');
    assert.equal(after.has('fp-fresh'), true, '★ 窗口内的项必须留着');
    assert.equal(after.has('fp-new'), true, '★ 新项必须在');
    assert.equal(after.size, 2, '★ 剪完只剩 2 项（fp-fresh + fp-new）');
    assert.equal(before.size, 2, '★ 入参 Map 长度不变（剪枝只发生在新 Map 上）');
});

// ── ⑥ 往返一致（含中文指纹）───────────────────────────────────────────────
test('★ ⑥ serializeSeen → deserializeSeen 往返一致（含中文指纹）', () => {
    const original = new Map([
        ['指纹·同一句话', NOW - 1 * MINUTE],
        ['fp-b', NOW - 20 * MINUTE],
    ]);
    const text = serializeSeen(original);
    assert.equal(typeof text, 'string', '★ serializeSeen 必须返回字符串');
    assert.doesNotThrow(() => JSON.parse(text), '★ 序列化结果必须是合法 JSON');

    const restored = deserializeSeen(text);
    assert.ok(restored instanceof Map, '★ deserializeSeen 必须返回 Map');
    assert.equal(restored.size, original.size, '★ 往返后项数一致');
    assert.equal(restored.get('指纹·同一句话'), NOW - 1 * MINUTE, '★ 中文指纹原样还原');
    assert.equal(restored.get('fp-b'), NOW - 20 * MINUTE, '★ 时刻原样还原');
});

// ── ⑦ 容错：坏内容一律空 Map，绝不抛错 ─────────────────────────────────────
test('★ ⑦ 容错：空串 / 非 JSON / null / 数组 / 负数值 → 全部空 Map 且绝不抛错', () => {
    const badTexts = ['', '   ', 'not json', 'null', '[1,2]', '{"a":-1}', '{"a":"NaN"}'];
    for (const text of badTexts) {
        let restored;
        assert.doesNotThrow(() => {
            restored = deserializeSeen(text);
        }, `★ deserializeSeen(${JSON.stringify(text)}) 不许抛错`);
        assert.ok(restored instanceof Map, `★ deserializeSeen(${JSON.stringify(text)}) 必须返回 Map`);
        assert.equal(restored.size, 0, `★ deserializeSeen(${JSON.stringify(text)}) 必须还原成空 Map`);
    }
});

// ── ⑧ 两个指纹互不影响 ─────────────────────────────────────────────────────
test('★ ⑧ 两个不同指纹互不影响（A 在窗口内、B 在窗口外）', () => {
    const seen = new Map([
        ['fp-a', NOW - 10 * MINUTE],
        ['fp-b', NOW - 45 * MINUTE],
    ]);
    assert.equal(isRecentlySeen(seen, 'fp-a', NOW), true, '★ A 在窗口内');
    assert.equal(isRecentlySeen(seen, 'fp-b', NOW), false, '★ B 在窗口外');

    // 标记 A 不许把 B 的判定带偏。
    const after = markSeen(seen, 'fp-a', NOW);
    assert.equal(isRecentlySeen(after, 'fp-a', NOW), true, '★ 标记后 A 仍在窗口内');
    assert.equal(isRecentlySeen(after, 'fp-b', NOW), false, '★ 标记 A 不影响 B');
    assert.equal(isRecentlySeen(after, 'fp-c', NOW), false, '★ 没提醒过的指纹仍是 false');
});

// ── ⑨ 空 Map 往返 ───────────────────────────────────────────────────────────
test('★ ⑨ 空 Map 的 serializeSeen 输出能被 deserializeSeen 还原成空 Map', () => {
    const text = serializeSeen(new Map());
    assert.equal(typeof text, 'string');
    assert.equal(text, '{}', '★ 空 Map 序列化出来是合法 JSON 对象');
    const restored = deserializeSeen(text);
    assert.ok(restored instanceof Map);
    assert.equal(restored.size, 0, '★ 还原后仍是空 Map');
});

// ── ⑩ pruneSeen：只留窗口内的项 ────────────────────────────────────────────
test('★ ⑩ pruneSeen 只留窗口内的项（窗口外的被剪掉，入参不改）', () => {
    const before = new Map([
        ['fp-fresh', NOW - 2 * MINUTE],
        ['fp-edge', NOW - CAPTURE_SEEN_WINDOW_MS],
        ['fp-stale', NOW - 31 * MINUTE],
    ]);
    const after = pruneSeen(before, NOW);
    assert.equal(after.has('fp-fresh'), true, '★ 窗口内的留着');
    assert.equal(after.has('fp-edge'), true, '★ 边界项（恰好 30 分钟）按窗口内处理');
    assert.equal(after.has('fp-stale'), false, '★ 窗口外的剪掉');
    assert.equal(after.size, 2);
    assert.equal(before.size, 3, '★ 入参 Map 长度不变');
    assert.notEqual(after, before, '★ 返回新 Map');
});

// ── ⑪ 非法参数：一律 false / 空 Map ────────────────────────────────────────
test('★ ⑪ 非法参数一律 false / 空 Map（不猜、不崩）', () => {
    const good = new Map([['fp-a', NOW - 1 * MINUTE]]);
    assert.equal(isRecentlySeen(null, 'fp-a', NOW), false, '★ seen 不是 Map → false');
    assert.equal(isRecentlySeen(good, '', NOW), false, '★ 指纹是空串 → false');
    assert.equal(isRecentlySeen(good, null, NOW), false, '★ 指纹不是字符串 → false');
    assert.equal(isRecentlySeen(good, 'fp-a', Number.NaN), false, '★ now 是 NaN → false');
    assert.equal(isRecentlySeen(good, 'fp-missing', NOW), false, '★ 没见过的指纹 → false');
    assert.equal(isRecentlySeen(new Map([['fp-bad', '不是数字']]), 'fp-bad', NOW), false, '★ 存的值非法 → false');

    assert.equal(deserializeSeen(null).size, 0, '★ null 输入 → 空 Map');
    assert.equal(deserializeSeen(undefined).size, 0, '★ undefined 输入 → 空 Map');
    assert.equal(deserializeSeen(123).size, 0, '★ 非字符串输入 → 空 Map');
    assert.equal(markSeen(null, 'fp-a', NOW).get('fp-a'), NOW, '★ seen 不是 Map 时按空 Map 处理');
});

// ── ⑫ 源码守卫：零 fs/path 依赖 ────────────────────────────────────────────
test('★ ⑫ 源码守卫：src/capture-seen.js 零 fs/path 依赖（纯函数层）', () => {
    const src = readFileSync(
        fileURLToPath(new URL('../src/capture-seen.js', import.meta.url)),
        'utf8',
    );
    assert.equal(/node:fs/.test(src), false, '★ src/capture-seen.js 不许 import fs');
    assert.equal(/node:path/.test(src), false, '★ src/capture-seen.js 不许 import path');
    assert.equal(/from\s+['"]fs['"]/.test(src), false, '★ src/capture-seen.js 不许 import fs');
    assert.equal(/from\s+['"]path['"]/.test(src), false, '★ src/capture-seen.js 不许 import path');
});
