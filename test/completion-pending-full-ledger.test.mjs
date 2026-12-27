/**
 * ★★★ t37（中-4 判别力）：`completionPending` 必须按**全量账本**算，
 *   不能按「面板只回最近 200 条」那份 visible 算。
 *
 * ★ 病根（t37 复验发现）：`buildStatePayload` 里那句
 *   `completionPending: completionRequestOf(allEntries).pending === true`
 *   改成 `completionRequestOf(visible).pending`（visible = 回包裁剪后的最近 200 条）
 *   ⇒ 仓内 goal-confirm-gate + client-v5-panel + goal-lifecycle-output-enum **62/0 全绿**
 *   ⇒ 仓内**测不出来**（只有验证员自写探针抓到）。
 *
 * ★ 这份用例把那条判据**钉进仓内**：
 *   ① 造 **261 条**条目（visible 只回最近 200 条 ⇒ 最早的 61 条在 visible 之外），
 *      pending 的 `complete-requested` 放在**最早**（第 6 条）与**中间**（第 131 条）两处；
 *   ② 服务端 `buildStatePayload` 的 `completionPending` 必须为 **true**；
 *   ③ 面板/徽标/按钮那一侧必须显示「等你确认完成」（awaiting）；
 *   ④ 追加一条 `complete` 之后 ⇒ `completionPending=false`（回 synced）；
 *   ⑤ **反证锚点**：把源码改成 `completionRequestOf(visible)`（临时副本）⇒ 这条断言当场红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildStatePayload } from '../src/state-route.js';
import { completionRequestOf } from '../src/ledger.js';
import { formatSyncButtonState, COMPLETION_PENDING_HINT } from '../src/client.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/completion-pending-full-ledger.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 回包裁剪的条数上限（与服务端那条一致）。 */
const VISIBLE_LIMIT = 200;
/** 造的条目总数（比上限多 ⇒ 最早那批在 visible 之外）。 */
const TOTAL = 261;

/**
 * 造 N 条条目：第 indexFrom（1 起）条是「申请完成、等你点头」的那条。
 *
 * @param {number} total 条目总数。
 * @param {number} pendingAt 「申请完成」那条的位置（1 起）。
 * @returns {Array<object>} 条目（时间正序）。
 */
function makeEntries(total, pendingAt) {
    const out = [];
    for (let i = 1; i <= total; i += 1) {
        if (i === pendingAt) {
            out.push({
                kind: 'complete-requested',
                at: 1_700_000_000_000 + i,
                by: 'model',
                reason: '收尾：验收条目都判完了',
                request: { status: 'pending', reason: '验收条目都判完了' },
            });
            continue;
        }
        out.push({ kind: 'action', at: 1_700_000_000_000 + i, by: 'model', reason: `第 ${i} 轮动了 1 种工具调用` });
    }
    return out;
}

/** 面板只回最近 200 条（服务端那条裁剪）。 */
const visibleOf = (entries) => entries.slice(Math.max(0, entries.length - VISIBLE_LIMIT));

test('★ t37 中-4（判别力）：pending 的完成申请在**裁剪之外**（第 6 条 / 共 261 条）⇒ completionPending 仍为 true', () => {
    const entries = makeEntries(TOTAL, 6);
    const visible = visibleOf(entries);
    assert.equal(entries.length, 261);
    assert.equal(visible.length, VISIBLE_LIMIT, '★ 回包只给最近 200 条');
    assert.equal(visible.includes(entries[5]), false, '★ 第 6 条**不在** visible 里（这才是这条用例的判别点）');

    // ★ 反证锚点（写进测试，不许留空断言）：**旧口径**（按 visible 算）在这里给的是 false。
    assert.equal(completionRequestOf(visible).pending, false, '★ 旧口径（按 visible 算）给 false ⇒ 改回去必红');
    // ★ 全量口径给的是 true。
    assert.equal(completionRequestOf(entries).pending, true, '★ 全量口径给 true');

    const payload = buildStatePayload({
        sessionId: 's-pending-early',
        entries,
        visibleEntries: visible,
        entryTotal: entries.length,
        entriesTruncated: true,
        now: 1_700_000_000_000,
    });
    assert.equal(payload.completionPending, true, '★★ 服务端 completionPending 必须按全量账本算（不受 200 条裁剪影响）');
});

test('★ t37 中-4：pending 的完成申请在**中间**（第 131 条 / 共 261 条）⇒ completionPending 为 true', () => {
    const entries = makeEntries(TOTAL, 131);
    const visible = visibleOf(entries);
    const payload = buildStatePayload({
        sessionId: 's-pending-middle',
        entries,
        visibleEntries: visible,
        entryTotal: entries.length,
        entriesTruncated: true,
        now: 1_700_000_000_000,
    });
    assert.equal(payload.completionPending, true, '★★ 中间那条也要算出来');
});

test('★ t37 中-4：追加「已完成」之后 ⇒ completionPending=false（回 synced，不再提示「等你确认完成」）', () => {
    const entries = makeEntries(TOTAL, 6);
    entries.push({ kind: 'complete', at: 1_700_000_001_000, by: 'user', reason: '确认完成' });
    const visible = visibleOf(entries);
    const payload = buildStatePayload({
        sessionId: 's-pending-done',
        entries,
        visibleEntries: visible,
        entryTotal: entries.length,
        entriesTruncated: true,
        now: 1_700_000_001_000,
    });
    assert.equal(payload.completionPending, false, '★ 已完成 ⇒ 不再是「等你确认完成」');
});

test('★ t37 中-4：按钮那一侧读到服务端权威标志 ⇒ 显示「等你确认完成」（awaiting），不是「同步丢了」', () => {
    const view = formatSyncButtonState(
        { available: true, enabled: true, source: 'session' },
        false,
        null,
        null,
        {
            nativeGoal: { phase: 'active', activation: 'armed', roundsStarted: 3 },
            goalState: 'active',
            completionPending: true,
            entries: [],
        },
        true,
    );
    assert.equal(view.state, 'awaiting', '★★ 按钮必须显示「等你确认完成」（实际 ' + view.state + '）');
    assert.equal(view.text, COMPLETION_PENDING_HINT, '★ 文案逐字是「等你确认完成」');
});

test('★ t37 中-4 反证：把源码改回 `completionRequestOf(visible)` ⇒ 上面那条断言当场红', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t37-mut-'));
    try {
        fs.cpSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), { recursive: true });
        const mutatedPath = path.join(tmp, 'src', 'state-route.js');
        const text = fs.readFileSync(mutatedPath, 'utf8');
        const needle = 'completionPending: completionRequestOf(allEntries).pending === true,';
        assert.ok(text.includes(needle), '★ 源码里要有全量口径那一句（测试锚点）');
        fs.writeFileSync(
            mutatedPath,
            text.replace(needle, 'completionPending: completionRequestOf(visible).pending === true,'),
            'utf8',
        );
        const mutated = await import(`${pathToFileURL(mutatedPath).href}?t37=${Date.now()}`);

        const entries = makeEntries(TOTAL, 6);
        const visible = visibleOf(entries);
        const broken = mutated.buildStatePayload({
            sessionId: 's-pending-early',
            entries,
            visibleEntries: visible,
            entryTotal: entries.length,
            entriesTruncated: true,
            now: 1_700_000_000_000,
        });
        // ★ 改回旧口径 ⇒ completionPending 变 false ⇒ 上面那条用例（断言 true）当场红。
        assert.equal(broken.completionPending, false, '★ 旧口径下确实是 false ⇒ 本文件的用例改回必红');

        // 修好的这份（真源码）：同输入 ⇒ true。
        const fixed = buildStatePayload({
            sessionId: 's-pending-early',
            entries,
            visibleEntries: visible,
            entryTotal: entries.length,
            entriesTruncated: true,
            now: 1_700_000_000_000,
        });
        assert.equal(fixed.completionPending, true, '★★ 真源码按全量账本算 ⇒ true');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
