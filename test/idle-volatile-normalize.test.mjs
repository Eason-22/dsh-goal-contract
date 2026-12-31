import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { idleV2ErrorSignature, idleV2ResultFingerprint } from '../src/idle-v2.js';
import { stableErrorSignature, stableResultFingerprint } from '../src/activity.js';

test('临时路径归一化保持原有匹配口径，含大小写、Unicode 空白和独立 /tmp/ 规则', () => {
    const cases = [
        ['a prefixTemp/suffix b', 'a <tmp> b'],
        ['x temp/one\tTemp/two\n y', 'x <tmp> <tmp> y'],
        ['x TEMP TEMP42 tEmp tempish', 'x TEMP TEMP# tEmp <tmp>'],
        ['A\u00a0汉字Temp目录\u2003B', 'A <tmp> B'],
        ['a prefix/tmp/suffix b', 'a prefix<tmp> b'],
        ['a /tmp/Temp42 b', 'a <tmp> b'],
        ['a attempt template b', 'a <tmp> <tmp> b'],
        ['at 2026-12-31T09:25:00Z 0xabcdef 12345678-1234-1234-1234-123456789abc 123', 'at <time> <addr> <uuid> #'],
        ['x /tmp/a\u2028temp/z', 'x <tmp> <tmp>'],
        ['ok', 'ok'],
    ];
    for (const [input, expected] of cases) {
        assert.equal(idleV2ErrorSignature({ text: input, isError: true }), expected);
        assert.equal(idleV2ResultFingerprint(input), expected.slice(0, 200));
        assert.equal(stableResultFingerprint(input), stableResultFingerprint(expected));
        assert.equal(stableErrorSignature(input), stableErrorSignature(expected));
    }
});

test('长的无空白工具返回能完成指纹和整条报错签名计算，不阻塞采集', () => {
    const activityUrl = new URL('../src/activity.js', import.meta.url).href;
    const idleUrl = new URL('../src/idle-v2.js', import.meta.url).href;
    // 子进程超时防止回归时同步正则阻塞测试主进程；不依赖毫秒级计时阈值。
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { stableResultFingerprint, stableErrorSignature, createTurnActivity, applyToolResult } from ${JSON.stringify(activityUrl)};
        import { idleV2ErrorSignature, idleV2ResultFingerprint } from ${JSON.stringify(idleUrl)};
        const token = 'a'.repeat(1_000_000);
        const input = token + ' tail';
        assert.equal(idleV2ResultFingerprint(input), token.slice(0, 200));
        assert.equal(idleV2ErrorSignature({ text: input, isError: true }), input);
        assert.equal(idleV2ErrorSignature({ text: token + 'Temp tail', isError: true }), '<tmp> tail');
        assert.equal(stableResultFingerprint(input), stableResultFingerprint(token.slice(0, 200)));
        assert.notEqual(stableErrorSignature(input), stableErrorSignature(token + ' other'));
        for (const isError of [false, true]) {
            const turn = createTurnActivity({ sessionId: 'synthetic', turnId: 'long', at: 1 });
            applyToolResult(turn, {
                tool: 'read',
                args: { file_path: 'synthetic.txt' },
                isError,
                result: { isError, content: [{ type: 'text', text: input }] },
                at: 2,
            });
            assert.equal(turn.tools[0].ok, !isError);
            assert.equal(turn.tools[0].resultFingerprint, stableResultFingerprint(input));
            assert.equal(turn.tools[0].errorSignature, isError ? stableErrorSignature(input) : '');
        }
    `], { encoding: 'utf8', timeout: 15000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
});
