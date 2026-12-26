/**
 * 运行层移除守卫（原 t245 数据目录过期清理）：**启动不再清理旧数据目录**。
 *
 * ★ 2026-12-17 用户拍板：整套移除执行方案 / 执行文档 / 调整记录落盘及其过期清理。
 *   ⇒ 旧 `data/<goalId>/` 目录**原样保留**，不自动清理、不删除、不改写。
 * ★ 本文件钉住：
 *   ① index 不再导出清理 / 落盘相关函数（runChangelogCleanupOnce 等已删）；
 *   ② 挂上插件（apply）后，预置在 `data/` 下的老目录仍在、内容与 mtime 不变；
 *   ③ 状态目录不出现「数据目录过期清理」读数。
 *
 * ★ 探针目录只在插件根 `data/` 下放本次测试自己的随机名目录，测完立刻删掉。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as index from '../src/index.js';
import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/t245-data-cleanup.test.mjs' });

const DAY_MS = 24 * 60 * 60 * 1000;
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(PLUGIN_ROOT, 'data');
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

test('① 运行层不再导出执行文档 / 调整记录 / 数据目录清理函数', () => {
    for (const name of [
        'writePlanHintNote',
        'writePlanDriftNote',
        'shouldSyncChangelog',
        'changelogTextOf',
        'changelogFilePathOf',
        'syncChangelogDoc',
        'runChangelogCleanupOnce',
    ]) {
        assert.equal(Object.prototype.hasOwnProperty.call(index, name), false, `★ index 不再导出 ${name}`);
    }
});

test('② 启动不清理旧数据目录：预置的过期目录原样保留（内容与 mtime 不变、无清理读数）', async () => {
    const probeId = 't245-retain-probe-' + process.pid + '-' + Date.now();
    const probeDir = path.join(DATA_DIR, probeId);
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 't245-retain-boot-'));
    try {
        // 40 天没更新的旧目录：按已删功能的口径它会被删；新口径必须原样留着。
        fs.mkdirSync(probeDir, { recursive: true });
        const probeFile = path.join(probeDir, 'changelog.md');
        fs.writeFileSync(probeFile, '# 调整记录\n旧内容\n', 'utf8');
        const stamp = (Date.now() - 40 * DAY_MS) / 1000;
        fs.utimesSync(probeFile, stamp, stamp);
        const before = fs.statSync(probeFile);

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

        // 等一会儿，确认没有异步清理路径在启动后删除它。
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(fs.existsSync(probeDir), true, '★★ 启动后旧 data 目录仍在（不自动清理）');
        assert.equal(fs.existsSync(probeFile), true, '★ 旧文件仍在');
        assert.equal(fs.readFileSync(probeFile, 'utf8'), '# 调整记录\n旧内容\n', '★ 旧文件内容不变');
        const after = fs.statSync(probeFile);
        assert.equal(after.mtimeMs, before.mtimeMs, '★ 旧文件 mtime 不变（不被改写 / 不清理）');

        const { flushBoundedAppends } = await import('../src/state-route.js');
        await flushBoundedAppends();
        const logFile = path.join(stateDir, 'apply-error.log');
        const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
        assert.equal(log.includes('数据目录过期清理'), false, '★ 不再有数据目录清理的读数');
        assert.equal(log.includes('数据目录清理'), false, '★ 不再有数据目录清理的日志');
    } finally {
        fs.rmSync(probeDir, { recursive: true, force: true });
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});
