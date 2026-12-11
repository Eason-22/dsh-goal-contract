#!/usr/bin/env node
/**
 * ★★★ t197（机制四 / P1）②：**验证窗口锁**（审计第 13 项）。
 *
 * ★ 为什么要有它：「冻结期不改」只是**口头约定**，已经被打破过 2 次 ⇒ 产生了**幻红**
 *   （验证者测的是 A 版字节，结论却按 B 版算）。
 *   ⇒ 现在：派验证任务前**写锁文件**（HEAD + 时间 + 验证主题 + 当时的工作区指纹）；
 *     窗口内任何成员动仓库 ⇒ 验证结论标记「**字节失效**」并**拒绝**作为通过依据；
 *     锁未清 ⇒ **不许改代码**（write-gate 这一路会非零退出）。
 *
 * 用法：
 *     node scripts/verify-lock.mjs lock --topic "第十五轮真机复验" [--task-id t175] [--repo .]
 *     node scripts/verify-lock.mjs check [--repo .] [--json]
 *     node scripts/verify-lock.mjs write-gate [--repo .]
 *     node scripts/verify-lock.mjs unlock [--repo .]
 *
 * ★ 锁文件放在 .work/verification-lock.json（.gitignore 已忽略 ⇒ 锁不进版本库）。
 */
import path from 'node:path';
import {
    assertNoLockForWrite,
    checkVerificationLock,
    clearLock,
    lockVerification,
} from './agent-mechanisms.mjs';

const argv = process.argv.slice(2);
const action = argv[0] ?? 'check';
const arg = (name, fallback = '') => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const repo = path.resolve(arg('repo', process.cwd()));

if (action === 'lock') {
    const topic = arg('topic', '');
    if (topic === '') {
        console.error('lock 必须给 --topic（验证主题：这条锁是给哪次验证开的）');
        process.exit(2);
    }
    const lock = lockVerification({ repo, topic, taskId: arg('task-id', '') });
    console.log(`验证窗口已锁：HEAD ${lock.head.slice(0, 12)}｜${lock.startedAt}｜${lock.topic}`);
    console.log('（窗口内仓库被动过 ⇒ 验证结论「字节失效」；锁未清 ⇒ 不许改代码）');
    process.exit(0);
}

if (action === 'unlock') {
    const cleared = clearLock(repo);
    console.log(cleared ? '验证窗口已解锁（锁文件已删）' : '没有锁文件（本来就是开着的）');
    process.exit(0);
}

if (action === 'write-gate') {
    const result = assertNoLockForWrite(repo);
    console.log(result.ok
        ? '写闸：没有验证窗口 ⇒ 可以改代码'
        : `写闸：**${result.reason}**`);
    process.exit(result.ok ? 0 : 1);
}

if (action !== 'check') {
    console.error(`用法：lock | check | write-gate | unlock（收到的是「${action}」）`);
    process.exit(2);
}

const result = checkVerificationLock(repo);
if (flag('json')) {
    console.log(JSON.stringify(result, null, 2));
} else {
    console.log(`验证窗口核对（扫了 ${result.scanned.changedCount} 个改动文件）：${result.reason}`);
}
process.exit(result.valid ? 0 : 1);
