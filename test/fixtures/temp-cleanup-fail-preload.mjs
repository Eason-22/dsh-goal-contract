/**
 * 回收失败可见性负例的预加载夹具（node --import 本文件 运行 temp-leak-negative-child.mjs ok）。
 *
 * 只让「本次运行根目录本身」的 rmdirSync 持续抛 EBUSY（模拟 Windows 上仍被占用的根），
 * 其它路径/其它进程完全不受影响。共享守卫应在有界重试后放弃，并在 stderr 报告
 * `[dsh-sandbox] cleanup-failed:` 与 `[dsh-sandbox] cleanup-record`，绝不静默吞掉。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardForcedRunId } from '../_dsh-sandbox.mjs';

const originalRmdirSync = fs.rmdirSync;

fs.rmdirSync = function patchedRmdirSync(target, ...rest) {
    const runId = guardForcedRunId(process.env);
    if (typeof runId === 'string' && runId !== '') {
        const guardedRoot = path.resolve(path.join(os.homedir(), '.dsh-scratch', 'test-runs', 'dsh-goal-contract', runId));
        if (path.resolve(String(target)) === guardedRoot) {
            const error = new Error('EBUSY: injected cleanup failure for temp-sandbox-guard negative case');
            error.code = 'EBUSY';
            throw error;
        }
    }
    return originalRmdirSync.call(this, target, ...rest);
};
