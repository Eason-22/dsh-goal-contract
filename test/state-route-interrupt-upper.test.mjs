/**
 * state-route-interrupt-upper：服务端**保存路由** `parseInterruptPatch` 的「按 kind 取上限」守卫。
 *
 * ★ 为什么有这份测试（2026-11-28 真机报障）：
 *   客户端把「文本重复」的次数下拉改成 15/30/50/75/100 五档（task-40），
 *   `src/stuck.js` 的 `MAX_TEXT_REPEAT_THRESHOLD` 也跟着抬到 100（task-40）——
 *   但**服务端保存路由** `src/state-route.js` 的 `parseInterruptPatch()` 把
 *   `interrupt.*.max` 统一钳在 `MAX_STUCK_THRESHOLD(10)`，**漏了 textRepeat 分支**。
 *   于是：界面能选 15/50/75/100，存进去却全部变成默认 30 ——
 *   **改了等于没改（界面选对了、存进去是错的）**。
 *
 * ★ 这份测试守住五件事：
 *   ① textRepeat 的 6/15/30/50/75/100（界面下拉的每一档）**能原样存进去**；
 *   ② textRepeat 超过上限（999）**仍被拒** → 回落默认值 30（上限不是无限放大）；
 *   ③ toolFail / loop 的上限**没被顺手放大**：max=15 仍被拒 → 回落默认 6 / 3；
 *   ④ **基准值那条路**（当前配置）也按 kind 取上限 —— 当前已是 textRepeat.max=100
 *      时不该被当成非法值回落成 30；当前是 toolFail.max=15 时该回落成 6；
 *   ⑤ 端到端：parseInterruptPatch → normalizeStuckConfig 一路走完**不产生说明**
 *      （不产生说明 = 保存不会被判「参数不合法」打回 400）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseInterruptPatch } from '../src/state-route.js';
import {
    DEFAULT_STUCK_CONFIG,
    MAX_STUCK_THRESHOLD,
    MAX_TEXT_REPEAT_THRESHOLD,
    normalizeStuckConfig,
} from '../src/stuck.js';

// ── ① 界面下拉的每一档都要能存进去（修前 15/50/75/100 全被钳成 30）──────
test('parseInterruptPatch：textRepeat 的 6/15/30/50/75/100 都能原样存进去', () => {
    for (const max of [6, 15, 30, 50, 75, 100]) {
        const out = parseInterruptPatch({ textRepeat: { max } }, null);
        assert.equal(
            out.textRepeat.max,
            max,
            `textRepeat.max=${max} 没能存进去（实际存成 ${out.textRepeat.max}）——`
                + '服务端把 textRepeat 钳在 MAX_STUCK_THRESHOLD(10) 了',
        );
    }
});

// ── ② textRepeat 超过 100 仍被拒（回落默认 30）───────────────────────────
test('parseInterruptPatch：textRepeat.max=999 仍被拒，回落默认值 30', () => {
    const out = parseInterruptPatch({ textRepeat: { max: 999 } }, null);
    assert.equal(
        out.textRepeat.max,
        DEFAULT_STUCK_CONFIG.interrupt.textRepeat.max,
        'textRepeat.max=999 不该被接受（上限是 '
            + `${MAX_TEXT_REPEAT_THRESHOLD}，999 越界）`,
    );
    assert.equal(out.textRepeat.max, 30, 'textRepeat 的默认回落值是 30');
});

// ── ③ 另两个检测器的上限没被顺手放大（这是本次改动最容易带坏的地方）────
test('parseInterruptPatch：toolFail.max=15 仍被拒，回落默认值 6', () => {
    const out = parseInterruptPatch({ toolFail: { max: 15 } }, null);
    assert.equal(
        out.toolFail.max,
        DEFAULT_STUCK_CONFIG.interrupt.toolFail.max,
        'toolFail 的上限仍是 '
            + `${MAX_STUCK_THRESHOLD} —— 15 越界，必须回落默认 6（不许被顺手放大）`,
    );
    assert.equal(out.toolFail.max, 6, 'toolFail 的默认回落值是 6');
});

test('parseInterruptPatch：loop.max=15 仍被拒，回落默认值 3', () => {
    const out = parseInterruptPatch({ loop: { max: 15 } }, null);
    assert.equal(
        out.loop.max,
        DEFAULT_STUCK_CONFIG.interrupt.loop.max,
        'loop 的上限仍是 '
            + `${MAX_STUCK_THRESHOLD} —— 15 越界，必须回落默认 3（不许被顺手放大）`,
    );
    assert.equal(out.loop.max, 3, 'loop 的默认回落值是 3');
});

// ── ④ 基准值那条路（当前生效配置）也按 kind 取上限 ──────────────────────
test('parseInterruptPatch：当前配置已是 textRepeat.max=100 时原样保留（不被回落成 30）', () => {
    const out = parseInterruptPatch(null, { textRepeat: { enabled: true, max: 100 } });
    assert.equal(
        out.textRepeat.max,
        100,
        '当前生效的 textRepeat.max=100 是合法值，不该在基准值那一步被回落成 30',
    );
});

test('parseInterruptPatch：当前配置是 toolFail.max=15 时回落成 6', () => {
    const out = parseInterruptPatch(null, { toolFail: { enabled: true, max: 15 } });
    assert.equal(
        out.toolFail.max,
        6,
        'toolFail.max=15 越界（上限 10），在基准值那一步就该回落成 6',
    );
});

// ── ⑤ 端到端：保存路径（parseInterruptPatch → normalizeStuckConfig）不被打回 ──
test('parseInterruptPatch → normalizeStuckConfig：textRepeat.max=100 一路不被判非法', () => {
    const patched = parseInterruptPatch({ textRepeat: { enabled: true, max: 100 } }, null);
    const probe = normalizeStuckConfig({ ...DEFAULT_STUCK_CONFIG, interrupt: patched });
    assert.equal(
        probe.note,
        '',
        `保存路径产生了说明（${probe.note}）—— index.js 会据此判「参数不合法」打回 400`,
    );
    assert.equal(probe.interrupt.textRepeat.max, 100, '归一化之后 textRepeat.max 仍是 100');
});
