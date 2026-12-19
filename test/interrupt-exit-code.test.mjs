/**
 * 工具失败的唯一判定口径（2026-12-19 扩大修复方案）—— 替换旧的 t102「退出码非 0 算失败」用例。
 *
 * ★ 旧口径（已废弃，不再保留替它撑腰的断言）：
 *   曾把命令退出码非 0（meta.opsShell.exitCode / value.exitCode / 正文 `[exit code: N]`）
 *   当作工具失败，并断言「连续 6 次非 0 退出码第 7 次被拦」。
 * ★ 现行口径（以最终源码为准）：
 *   ① 工具调用失败**只认宿主明确报告的真实执行失败**：
 *      `isError === true`，或 `isError` 不是布尔时 `error` 是非空有效对象 / 非空字符串。
 *   ② `isError === false` ⇒ 成功：退出码非 0、正文里有 `[exit code: 1]` 行都不再算失败
 *      （命令退出码只是命令结果；只读日志 / 普通工具输出里的标记也不是失败）。
 *   ③ 空 error 字段（空串 / 空白 / false / 0 / null / undefined / 空对象 / 只有空 message）不算失败。
 *   ④ 畸形输入安全返回 false，绝不抛错。
 *   ⑤ 连续失败追踪器只数「同一个工具 + 连续同一个归一化报错」；
 *      退出码非 0 的 6 次正常命令**不触发** toolFail；真正宿主失败重复 6 次仍会被拦。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    interruptResultErrorText,
    interruptResultIsError,
    interruptResultIsRejection,
} from '../src/index.js';
import { createInterruptTracker } from '../src/interrupt.js';
import { toolFailSoftText } from '../src/round-control-soft.js';
import { applyToolResult, createTurnActivity, isErrorResult } from '../src/activity.js';

/**
 * 宿主给的**命令结果**真实形状（照 dsh-ops / 宿主 bash 工具的输出契约拼的）。
 * ★ isError 永远是 false：宿主契约是「退出码非 0 照样算调用成功，只把退出码报告出来」。
 *
 * @param {number} exitCode 真实退出码。
 * @returns {object} 宿主给 post-execute 钩子的那个结果对象。
 */
function hostCommandResult(exitCode) {
    const stdout = exitCode === 0 ? 'all good\n' : 'boom\n';
    const stderr = exitCode === 0 ? '' : 'boom: command failed\n';
    return {
        isError: false,
        content: [{
            type: 'text',
            text: `[cwd: resolvedFrom="C:\\\\repo"; cwdSource="workingDirectory"]\n${stdout}${stderr}[exit code: ${exitCode}]\n`,
        }],
        value: {
            status: exitCode === 0 ? 'completed' : 'failed',
            timedOut: false,
            timeoutMs: 120000,
            stdout: { text: stdout, truncated: false },
            stderr: { text: stderr, truncated: false },
            exitCode,
            kind: 'foreground',
        },
        meta: { opsShell: { exitCode } },
    };
}

/** 宿主明确报告的失败结果（isError:true，带人话错误正文）。 */
function hostFailure(message) {
    return {
        isError: true,
        content: [{ type: 'text', text: `Error: ${message}` }],
        error: { message },
    };
}

/* ══════════════════════════════════════════════════════════════════════════
 * ① 唯一失败定义：interruptResultIsError
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 唯一失败定义①：isError === true ⇒ 失败（宿主明确报告）', () => {
    assert.equal(interruptResultIsError({ isError: true }), true);
    assert.equal(interruptResultIsError({ isError: true, error: { message: '炸了' } }), true);
    assert.equal(interruptResultIsError(hostFailure('boom')), true);
    // 即使正文 / 结构化字段里带着退出码 0，宿主报 isError:true 仍是失败（失败只看宿主报告）。
    assert.equal(
        interruptResultIsError({ isError: true, content: '[exit code: 0]', meta: { opsShell: { exitCode: 0 } } }),
        true,
        'isError:true 是宿主明确的失败结论，不被退出码 0 推翻',
    );
});

test('★ 唯一失败定义②：isError === false 且没有退出码迹象 ⇒ 成功', () => {
    assert.equal(interruptResultIsError({ isError: false }), false);
    assert.equal(interruptResultIsError({ content: [{ type: 'text', text: '一切正常' }], isError: false }), false);
    assert.equal(interruptResultIsError({ content: [{ type: 'text', text: 'ok' }], isError: false, value: { ok: true } }), false);
    // isError 显式为 false 时，即使 error 里带了东西也只是普通结果（宿主已判定成功）。
    assert.equal(interruptResultIsError({ isError: false, error: { message: '提示信息' }, text: 'ok' }), false);
});

test('★★★ 新口径：宿主真实形状 + 退出码 1（isError:false，有正常输出）⇒ 不算失败', () => {
    const result = hostCommandResult(1);
    assert.equal(result.isError, false, '前提：宿主把退出码 1 报成成功（这是宿主的契约）');
    assert.equal(interruptResultIsError(result), false, '退出码非 0 是命令结果，不是工具失败');
    assert.equal(isErrorResult(result), false, '采集层同一把尺：不算失败');
    assert.equal(interruptResultErrorText(result) !== '', true, '报错正文读取器仍能读到输出文本（但不会被当失败）');
});

test('★★★ 新口径：退出码非 0 的三个来源都不再判失败（结构化字段 + 值对象 + 正文标记）', () => {
    // ① meta.opsShell.exitCode（dsh-ops 的 shell 事实命名空间）
    assert.equal(interruptResultIsError({ isError: false, meta: { opsShell: { exitCode: 2 } } }), false, 'meta.opsShell.exitCode 非 0 不算失败');
    assert.equal(interruptResultIsError({ isError: false, meta: { opsShell: { exitCode: 0 } } }), false, 'meta.opsShell.exitCode 为 0 也是成功');
    // ② value.exitCode（工具规范返回值顶层）
    assert.equal(
        interruptResultIsError({
            isError: false,
            value: { stdout: { text: 'boom\n', truncated: false }, stderr: { text: '', truncated: false }, exitCode: 1 },
        }),
        false,
        'value.exitCode 非 0 不算失败',
    );
    // ③ 文本标记（宿主把退出码拼进文本）
    assert.equal(
        interruptResultIsError({ isError: false, content: [{ type: 'text', text: 'boom\n[exit code: 1]\n' }] }),
        false,
        '正文里的 [exit code: 1] 不算失败',
    );
    assert.equal(
        interruptResultIsError({ isError: false, content: [{ type: 'text', text: 'all good\n[exit code: 0]\n' }] }),
        false,
        '正文里的 [exit code: 0] 也是成功',
    );
});

test('★★ 非命令工具结果 isError=false 但正文有 `[exit code: 1]` 行 ⇒ 不算失败（含只读日志场景）', () => {
    const readLog = {
        isError: false,
        content: [{
            type: 'text',
            text: '日志摘录（只读）：\n2026-12-19 01:02:03 [exit code: 1] build script exited\n2026-12-19 01:02:04 done',
        }],
    };
    assert.equal(interruptResultIsError(readLog), false, '读到的日志里出现 [exit code: 1] 不是这次调用失败');
    assert.equal(isErrorResult(readLog), false);
    const turn = createTurnActivity({ sessionId: 's1', turnId: 'log', at: 1 });
    applyToolResult(turn, { tool: 'ops_inspect_local_file', args: { path: 'build.log' }, isError: false, result: readLog, at: 2 });
    assert.equal(turn.tools[0].ok, true, '只读日志工具：ok=true');
    assert.equal(turn.tools[0].errorSignature, '', '只读日志工具：errorSignature 为空');
});

test('★ 唯一失败定义③：isError 缺失时只认非空有效 error（对象 / 字符串）', () => {
    assert.equal(interruptResultIsError({ error: { message: '炸了' } }), true, '非空错误对象 ⇒ 失败');
    assert.equal(interruptResultIsError({ error: 'boom' }), true, '非空错误字符串 ⇒ 失败');
    assert.equal(interruptResultIsError({ error: new Error('boom') }), true, 'Error 实例 ⇒ 失败');
    assert.equal(interruptResultIsError({}), false);
    assert.equal(interruptResultIsError({ content: [{ type: 'text', text: 'x' }] }), false);
    // isError 是字符串等非布尔值时，仍走 error 兼容判断。
    assert.equal(interruptResultIsError({ isError: 'true' }), false, '非布尔 isError 且无有效 error ⇒ 不算失败');
    assert.equal(interruptResultIsError({ isError: 'true', error: { message: '炸了' } }), true, '非布尔 isError 但有有效 error ⇒ 失败');
});

test('★★★ 空 error 字段不算失败（空串 / 空白 / false / 0 / null / undefined / 空对象 / 只有空 message）', () => {
    const empties = [
        { error: '' },
        { error: '   ' },
        { error: false },
        { error: 0 },
        { error: null },
        { error: undefined },
        { error: {} },
        { error: { message: '' } },
        { error: { message: '   ' } },
        { error: [] },
        { error: { message: '', detail: null, reason: false } },
    ];
    for (const shape of empties) {
        assert.equal(
            interruptResultIsError(shape),
            false,
            `空 / 无效 error 不算失败：${JSON.stringify(shape)}`,
        );
        assert.equal(
            isErrorResult(shape),
            false,
            `采集层同样：空 / 无效 error 不算失败：${JSON.stringify(shape)}`,
        );
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 不许误伤：本仓 goal_* 工具的拒绝载荷 / 畸形输入
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ 不许误伤：本仓 goal_* 工具的拒绝载荷（顶层 exitCode 是「证据命令」的退出码）', () => {
    // 这形状照 src/tools.js 的 failure() 拼：stdout/stderr 是**字符串**，不是流对象。
    assert.equal(
        interruptResultIsError({
            isError: false,
            value: {
                ok: false,
                status: 'error',
                goalId: 'g1',
                message: '证据没通过（退出码 1）',
                stdout: 'boom',
                stderr: '',
                exitCode: 1,
            },
        }),
        false,
        '★ 证据命令的退出码不是「这次工具调用失败」—— 不算失败',
    );
});

test('★★ 畸形输入一律安全返回 false（null / undefined / 字符串 / 数组 / 数字）', () => {
    const weird = [null, undefined, '炸了', ['exit code: 1'], 42, true, NaN];
    for (const value of weird) {
        assert.equal(
            interruptResultIsError(value),
            false,
            `畸形输入 ${JSON.stringify(value)} 必须安全返回 false，不许抛错`,
        );
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ tracker（2026-12-19 v4：record 返回一次事件，不再有 judge / deny）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ 反证（新口径）：退出码 1 且有正常输出的命令连着 6 次 ⇒ 一次 toolFail 事件都不产生', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 6; i += 1) {
        const result = hostCommandResult(1);
        const event = tracker.record({
            toolName: 'pwsh',
            args: { command: `Write-Output "attempt ${i}"` }, // 参数每次不同 ⇒ 隔离循环检测
            isError: interruptResultIsError(result),
            errorText: interruptResultErrorText(result),
            resultText: `boom-${i}`,
        });
        assert.equal(event, null, `第 ${i} 次退出码 1 的正常命令不该累计失败计数`);
    }
    assert.equal(
        tracker.record({ toolName: 'pwsh', args: { command: 'Write-Output "after six"' }, isError: false, errorText: '', resultText: 'ok-7' }),
        null,
        '★ 6 次退出码 1 的正常命令之后第 7 次也不会触发 toolFail',
    );
});

test('★★ 对照：isError===true 的真正宿主失败（同一个错连续 6 次）⇒ 第 6 次返回 toolFail 事件（软提醒素材），不再有 deny 文案', () => {
    const tracker = createInterruptTracker({});
    const errorText = 'EACCES: permission denied, open "C:/data/out.txt"';
    const failure = hostFailure(errorText);
    assert.equal(interruptResultIsError(failure), true, '前提：这是宿主明确报告的失败');
    assert.equal(interruptResultIsRejection(failure), false, '前提：这是真失败，不是拒绝回执');
    for (let i = 1; i <= 5; i += 1) {
        const event = tracker.record({
            toolName: 'write',
            args: { file_path: `C:/data/out-${i}.txt` }, // 参数每次不同 ⇒ 隔离循环检测
            isError: interruptResultIsError(failure),
            errorText: interruptResultErrorText(failure),
            resultText: `失败 #${i}`,
        });
        assert.equal(event, null, `第 ${i} 次失败还没到阈值 6，不产生事件`);
    }
    const event = tracker.record({
        toolName: 'write',
        args: { file_path: 'C:/data/out-6.txt' },
        isError: true,
        errorText: interruptResultErrorText(failure),
        resultText: '失败 #6',
    });
    assert.deepEqual(event, { kind: 'toolFail', count: 6, threshold: 6, toolName: 'write' }, '同一工具同一个错第 6 次 ⇒ 只返回一次 toolFail 事件');
    assert.equal('deny' in event || 'reason' in event || 'cancel' in event, false, '事件里没有 deny/cancel/拒绝文案');
    // 下一轮给模型的是 v4 软提示原文（只提醒，不说已拦截）
    assert.equal(
        toolFailSoftText({ toolName: event.toolName, count: event.count }),
        '【轮次控制 · 软提示】工具「write」已连续 6 次报同一个错。请自行判断是否异常；若确实有问题，建议转换思路，不要原样反复尝试。',
    );
    assert.equal(/已拦截|强制打断/.test(toolFailSoftText({ toolName: event.toolName, count: event.count })), false);
});

test('★ 文案（真实计数）：toolFail 软提醒用真实计数；旧 buildToolFailInterruptRecord 导出不再存在', async () => {
    assert.equal(
        toolFailSoftText({ toolName: 'write', count: 6 }),
        '【轮次控制 · 软提示】工具「write」已连续 6 次报同一个错。请自行判断是否异常；若确实有问题，建议转换思路，不要原样反复尝试。',
    );
    assert.ok(toolFailSoftText({ toolName: 'pwsh', count: 3 }).includes('工具「pwsh」已连续 3 次报同一个错'), '次数/工具名来自判定结果，不是写死的 6');
    const idx = await import('../src/index.js');
    assert.equal('buildToolFailInterruptRecord' in idx, false, '旧「异常提醒/拦截记录」构造器已退场');
    assert.ok(!JSON.stringify(idx.toolFailSoftText?.({ toolName: 'pwsh', count: 3 }) ?? toolFailSoftText({ toolName: 'pwsh', count: 3 })).includes('【连续失败拦截】'));
});
