/**
 * ★★ t12（t245）机制①：`data/` 的**过期清理**接进启动流程。
 *
 * ★ 钉的是**行为**，不是源码字样：
 *   ① 清理函数本身按用户 2026-11-26 拍板的两档口径删（30 天一律删 / 14~30 天且已结束才删）；
 *   ② **启动流程真的会调用它** —— 挂上插件 ⇒ 过期目录被真删掉（不是"函数存在"就算数）；
 *   ③ 启动那次的**读数**落在状态目录里（扫了多少、删了多少）—— 排障能一眼看清；
 *   ④ 不该删的一个都没删（14 天内更新过的、进行中但只过了 20 天的）。
 *
 * ★★ 夹具只在**系统临时目录**里造（`os.tmpdir()`），用完删干净。
 *   ★ 唯一碰 `data/` 的是第②条：它要证明**启动路径**真的会删 ——
 *     所以那一处用**插件根下的 data/**（与生产同一个来源 `PLUGIN_ROOT`），
 *     但只放**本次测试自己造的一个探针目录**（名字带随机后缀），
 *     测完立刻删掉 —— 不碰用户的任何目标文档。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply, runChangelogCleanupOnce } from '../src/index.js';

/** 一天多少毫秒。 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** 判定基准时刻（固定 ⇒ 用例不受"今天几号"影响）。 */
const NOW = Date.UTC(2026, 11, 12, 8, 0);

/** 插件根目录（与 `src/index.js` 里的 `PLUGIN_ROOT` **同一个算法**）。 */
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 数据目录（`data/` 在插件根底下）。 */
const DATA_DIR = path.join(PLUGIN_ROOT, 'data');

/** 不吵的 logger。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * 造一个「假插件根」：底下有 `data/<目标id>/changelog.md`，mtime 是 given 的那一刻。
 *
 * @param {string} root 插件根目录（会被造出来）。
 * @param {Array<{id: string, ageDays: number}>} goals 要造的目标。
 * @returns {void}
 */
function makeGoalDirs(root, goals) {
    for (const one of goals) {
        const dir = path.join(root, 'data', one.id);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'changelog.md');
        fs.writeFileSync(file, '# 调整记录\n', 'utf8');
        const stamp = (NOW - one.ageDays * DAY_MS) / 1000;
        fs.utimesSync(file, stamp, stamp);
    }
}

/**
 * 等某个条件成立（轮询）。
 *
 * ★ 为什么不用固定 sleep：清理是**异步**的（要问账本「目标结束了没」），
 *   落盘时刻不确定 ⇒ 轮询到条件成立为止（最多 5 秒）。
 *
 * @param {() => boolean|Promise<boolean>} cond 条件。
 * @returns {Promise<boolean>} 成立 ⇒ true。
 */
async function waitFor(cond) {
    for (let i = 0; i < 100; i += 1) {
        if (await cond()) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return Boolean(await cond());
}

// ══ ① 清理函数本身：两档口径 ══════════════════════════════════════════════
//
// ★ 这条钉的是「函数按什么口径删」；接线（启动流程真的会调它）在第②条。
test('① 清理函数：30 天一律删 / 14~30 天且已结束才删 / 14 天内更新过的不删', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't245-cleanup-'));
    try {
        makeGoalDirs(root, [
            { id: 'g-stale-31d', ageDays: 31 },   // 30 天档：进行中也删
            { id: 'g-inactive-20d', ageDays: 20 }, // 14~30 天档：已结束 ⇒ 删
            { id: 'g-active-20d', ageDays: 20 },   // 14~30 天档：进行中 ⇒ 留
            { id: 'g-fresh-2d', ageDays: 2 },      // 14 天内 ⇒ 留（哪怕已结束）
        ]);

        const summary = await runChangelogCleanupOnce(root, {
            logger: quiet,
            now: NOW,
            // 「已结束」= 这三个：stale-31d（进行中）、inactive-20d（结束）、active-20d（进行中）、fresh-2d（结束）
            isActive: (goalId) => goalId !== 'g-inactive-20d' && goalId !== 'g-fresh-2d',
        });

        assert.ok(summary !== null, '★ 清理函数要返回摘要（不是 null）');
        assert.equal(summary.scanned, 4, '★ 扫了 4 个目标（真实扫描数量，不许写死）');
        assert.equal(summary.deleted, 2, '★ 只删 2 个（31 天那个 + 已结束 20 天那个）');
        assert.equal(summary.failed, 0, '没有删不掉的');
        assert.equal(fs.existsSync(path.join(root, 'data', 'g-stale-31d')), false, '★ 31 天没更新的目录被删了');
        assert.equal(fs.existsSync(path.join(root, 'data', 'g-inactive-20d')), false, '★ 20 天没更新且已结束的目录被删了');
        assert.equal(fs.existsSync(path.join(root, 'data', 'g-active-20d')), true, '★ 20 天没更新但还在进行中 ⇒ 留着');
        assert.equal(fs.existsSync(path.join(root, 'data', 'g-fresh-2d')), true, '★ 2 天前刚更新过 ⇒ 留着');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('① 反证：判不出「目标结束了没」⇒ 一律当进行中（宁留不误删）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 't245-cleanup-unknown-'));
    try {
        makeGoalDirs(root, [{ id: 'g-unknown-20d', ageDays: 20 }]);
        // ★ 不给 isActive（= 判不出来）⇒ 按进行中算 ⇒ 20 天那个也不删。
        const summary = await runChangelogCleanupOnce(root, { logger: quiet, now: NOW });
        assert.equal(summary.deleted, 0, '★ 判不出来就不删');
        assert.equal(fs.existsSync(path.join(root, 'data', 'g-unknown-20d')), true, '★ 目录还在');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

// ══ ② 接线：启动流程真的会调用它 ══════════════════════════════════════════
//
// ★★ 这是这条缺陷的**根**：以前那三件套（listTrackedGoals / planCleanup / applyCleanup）
//   **全仓零调用点** ⇒ `data/` 只增不删 ⇒ 所以这里必须钉「挂上插件就真的会删」。
test('② 启动流程会调用清理：挂上插件 ⇒ 过期目录被真删 + 状态目录里留下读数', async () => {
    const probeId = 't245-cleanup-probe-' + process.pid + '-' + Date.now();
    const probeDir = path.join(DATA_DIR, probeId);
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 't245-cleanup-boot-'));
    try {
        // 探针目录：文档 40 天没更新 ⇒ 落在「30 天一律删」那档（不问账本也该删）。
        fs.mkdirSync(probeDir, { recursive: true });
        const probeFile = path.join(probeDir, 'changelog.md');
        fs.writeFileSync(probeFile, '# 调整记录\n', 'utf8');
        const stamp = (Date.now() - 40 * DAY_MS) / 1000;
        fs.utimesSync(probeFile, stamp, stamp);

        // 挂上插件（真 apply()）。
        const handlers = new Map();
        const ctx = {
            logger: quiet,
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            reflect: { get: () => undefined },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        apply(ctx, { stateDir });

        // ★ 清理是异步的（要问账本）⇒ 轮询等它删完。
        const gone = await waitFor(() => !fs.existsSync(probeDir));
        assert.equal(gone, true, '★★ 启动流程必须真的把过期目录删掉（这条机制以前整个不可达）');

        // ★ 读数落在状态目录里（排障能一眼看清扫了多少、删了多少）。
        //   ★ 追加型日志是**异步写**（唯一写入口 appendBoundedLine）⇒ 读之前先冲一次。
        const { flushBoundedAppends } = await import('../src/state-route.js');
        const logFile = path.join(stateDir, 'apply-error.log');
        const written = await waitFor(async () => {
            await flushBoundedAppends();
            return fs.existsSync(logFile);
        });
        assert.equal(written, true, '★ 状态目录里要有这次的清理读数');
        const log = fs.readFileSync(logFile, 'utf8');
        assert.ok(log.includes('数据目录过期清理'), '★★ 读数里要写清这是数据目录清理：\n' + log);
        assert.ok(/扫 \d+ 个目标/.test(log), '★★ 读数里要有扫了多少个（真实数量）：\n' + log);
    } finally {
        fs.rmSync(probeDir, { recursive: true, force: true });
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});
