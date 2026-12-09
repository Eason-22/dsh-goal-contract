/**
 * t61/t87 离线探针：同样的 3 次「同一失败动作」喂给运行层，看层3 会不会命中。
 * 目的：把真机「层3 不命中」区分成
 *   ① 采集层把「退出码非 0」记成 ok=true（isError 只看宿主 isError） ⇒ 报错签名为空
 *   ② userTurn 分组散了
 *   ③ 指纹不稳定（t101 修掉之后应该不是这条）
 */
import { pathToFileURL } from 'node:url';

const SRC = pathToFileURL('C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/src/detect-runtime.js').href;
const { createDetectRuntime } = await import(SRC);
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NOW = 1_700_000_000_000;
const quiet = { warn() {}, debug() {}, info() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'probe-t87-'));

// 模拟宿主给的失败工具结果：退出码 9
const failingResult = {
    content: [{ type: 'text', text: '[exit code: 9]\n命令失败：node -e "process.exit(9)"\n耗时 12ms\n临时文件 /tmp/abc123' }],
    isError: false,       // ★ 宿主层：命令退出码非 0 **不算失败**（老 interruptResultIsError 的注释说得很清楚）
    value: { exitCode: 9 },
};

function run(label, { isError, count }) {
    const rt = createDetectRuntime({
        stateDir: tmp(), mode: 'active', now: () => NOW, logger: quiet,
        rhythm: 'r3-hint2-stop5', idleEnabled: true,
    });
    rt.recordUserMessage('s1', { quote: '请连续跑四次同一条失败命令', at: NOW });
    for (let i = 0; i < count; i += 1) {
        rt.recordToolResult('s1', {
            tool: 'bash',
            args: { command: 'node -e "process.exit(9)"', label: '重复验证' },
            isError,
            result: failingResult,
            at: NOW + 1000 * (i + 1),
        });
    }
    const d = rt.onTurnEnd({ sessionId: 's1', turn: { id: '7' } });
    console.log(`--- ${label}（${count} 次，isError=${isError}）---`);
    console.log('  verdict =', d.idle?.verdict?.verdict, '| layer =', d.idle?.verdict?.layer);
    console.log('  evidence =', JSON.stringify(d.idle?.verdict?.evidence));
    console.log('  reason =', String(d.idle?.verdict?.reason).slice(0, 160));
    return d;
}

run('A 宿主 isError=false（真机口径：退出码非 0 不算失败）', { isError: false, count: 3 });
run('B 宿主 isError=true', { isError: true, count: 3 });
run('C isError=true × 4 次', { isError: true, count: 4 });
run('D isError=false × 4 次', { isError: false, count: 4 });
