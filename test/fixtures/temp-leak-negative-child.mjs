/**
 * 统一守卫的「故意漏清」负例夹具（由 test/temp-sandbox-guard.test.mjs 以子进程运行）。
 *
 * 用法：node temp-leak-negative-child.mjs <ok|fail|signal>
 *   · 先接入共享沙箱（每轮一个运行根），再用 os.tmpdir() 造一个一次性目录并写文件；
 *   · **从不手动删除**它 —— 用来证明回收不是靠用例自己记得删，而是统一守卫整根收走；
 *   · ok     = 正常结束（exit 0）
 *   · fail   = 故意断言失败（非 0 退出）
 *   · signal = 自计时到点后向本进程投递 SIGTERM（模拟测试超时/终止信号走进程内守卫）
 *
 * 运行根/临时目录路径只打到 stdout 供父进程断言；回收失败信息由共享守卫写 stderr。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandbox } from '../support/dsh-test-sandbox/index.mjs';
import { guardForcedRunId } from '../_dsh-sandbox.mjs';

const mode = process.argv[2] ?? 'ok';
const forcedRunId = guardForcedRunId(process.env);
const sandbox = createSandbox({
    kind: 'test',
    owner: 'dsh-goal-contract',
    label: 'fixtures/temp-leak-negative-child',
    runId: forcedRunId,
});

// 故意漏清：mkdtemp 之后一个字节都不删，也没有任何 exit/after 清理。
const leakedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-deliberate-leak-'));
fs.writeFileSync(path.join(leakedDir, 'still-here.tmp'), 'deliberately never deleted by the child\n', 'utf8');

process.stdout.write(`${JSON.stringify({ mode, root: sandbox.root, tempDir: sandbox.tempDir, leakedDir })}\n`);

if (mode === 'fail') {
    assert.fail('deliberate assertion failure after leaking a temp dir (negative fixture)');
}
if (mode === 'signal') {
    // 真实计时器到点 → 走共享守卫安装的 SIGTERM 处理器（与超时取消同一回收路径）。
    setTimeout(() => {
        process.emit('SIGTERM');
    }, 30);
}
