/**
 * 「工具连续失败」判据认得出**命令退出码非 0**（task-180）。
 *
 * ★ 这份要钉死的病根（2026-12-07 实测坐实）：
 *   命令类工具（`ops_bash` 等）在宿主层的契约是「**退出码非 0 仍然算调用成功**」，
 *   只把退出码拼进输出文本（dsh-ops `lib/shells/tool.js` 原文：
 *   `A non-zero exit is reported rather than raised; only an infrastructure failure
 *    (a spawn failure) rejects the call.`）。
 *   ⇒ 老的失败判定只看 `result.isError` / `result.error`，命令的失败在插件眼里
 *     **永远是成功** ⇒ `failStreak` 每次都被清零 ⇒「工具连续失败」检测器
 *     对命令类工具**在所有会话里都永远不会触发**。
 *
 * ★ 宿主把退出码放在哪（**读 dsh-ops 源码 + 真机会话日志核实，不是猜的**）：
 *   ① `result.meta.opsShell.exitCode` —— dsh-ops 的 shell 事实命名空间
 *      （`lib/shells/presentation.js` 的 `bashPresentationMeta`）。
 *      ★ 真机实测：本次会话 2050 条 tool/result 事件里，577 条带这个字段；
 *        其中退出码 0 的 552 条、非 0 的 29 条 —— **非 0 的 29 条 `isError` 全是 false**。
 *   ② `result.value.exitCode` —— 工具**规范返回值**的顶层字段
 *      （`BASH_OUTPUT_SCHEMA` / `HOST_BASH_OUTPUT_SCHEMA` 都声明了它）。
 *   ③ 渲染文本里的 `[ exit code: N]` 标记 —— 兜底（宿主只把退出码拼进文本时的形状）。
 *
 * ★ 判据（**只扩大**失败判定，一个字都不许动别的检测器）：
 *   ① 原来认的仍然认：`isError === true` ⇒ 失败。
 *   ② `isError === false` 且**没有**退出码非 0 迹象 ⇒ 成功（不许把正常成功判成失败）。
 *   ③ 退出码非 0 ⇒ 失败（这条是修复本体）。
 *   ④ 畸形输入（null / undefined / 字符串 / 数组 / 数字）⇒ 安全返回 false，绝不抛错。
 *   ⑤ **不许误伤**：本仓 goal_* 工具的拒绝载荷里也带一个顶层 exitCode
 *     （那是**证据命令**的退出码，不是这次调用失败）—— 那不是命令结果，不许当成失败。
 *
 * ★ 反证（这条链要能走通）：退出码非 0 连着 6 次 ⇒ **第 7 次被拦**
 *   （用 `src/interrupt.js` 的 tracker 直接喂数据，**不真调宿主**）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { interruptResultIsError } from '../src/index.js';
import { createInterruptTracker } from '../src/interrupt.js';

/**
 * 宿主给的**命令结果**真实形状（照 dsh-ops / 宿主 bash 工具的输出契约拼的）。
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
            // 宿主把退出码拼在输出**最后**（dsh-ops renderBashResult / 宿主 renderHostBash 都是这么拼的）。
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

/* ══════════════════════════════════════════════════════════════════════════
 * ① 原来认的仍然认 + 普通成功仍是成功
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 老口径①：isError === true ⇒ 失败（原来就认的，一个字没改）', () => {
    assert.equal(interruptResultIsError({ isError: true }), true);
    assert.equal(
        interruptResultIsError({ isError: true, error: { message: '炸了' } }),
        true,
        '带 error 字段的失败当然还是失败',
    );
});

test('★ 老口径②：isError === false 且没有退出码迹象 ⇒ 成功（不许把正常成功判成失败）', () => {
    assert.equal(interruptResultIsError({ isError: false }), false);
    assert.equal(
        interruptResultIsError({ content: [{ type: 'text', text: '一切正常' }], isError: false }),
        false,
        '普通成功不许变成失败',
    );
    assert.equal(
        interruptResultIsError({ content: [{ type: 'text', text: 'ok' }], isError: false, value: { ok: true } }),
        false,
        '本仓 goal_* 工具的成功返回不许变成失败',
    );
});

test('★ 老口径③：isError 缺失时，老的「带 error 字段就算失败」仍然生效', () => {
    assert.equal(interruptResultIsError({ error: { message: '炸了' } }), true);
    assert.equal(interruptResultIsError({}), false);
    assert.equal(interruptResultIsError({ content: [{ type: 'text', text: 'x' }] }), false);
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 宿主真实形状：退出码 0 ⇒ 成功 / 退出码 1 ⇒ 失败（★ 修复本体）
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ 宿主真实形状 + 退出码 0 ⇒ 成功（不许误判）', () => {
    const result = hostCommandResult(0);
    assert.equal(result.isError, false, '★ 前提：宿主把退出码 0 报成成功（这是宿主的契约）');
    assert.equal(interruptResultIsError(result), false, '退出码 0 是成功，不许判成失败');
});

test('★★★ 宿主真实形状 + 退出码 1 ⇒ 失败（★ 本次修复本体）', () => {
    const result = hostCommandResult(1);
    assert.equal(result.isError, false, '★ 前提：宿主把退出码 1 也报成成功（老判据漏掉的就是这条）');
    assert.equal(interruptResultIsError(result), true, '退出码非 0 必须判成失败');
});

test('★★★ 退出码非 0 的三个来源各自都要认得出（结构化字段 + 文本标记兜底）', () => {
    // ① meta.opsShell.exitCode（dsh-ops 的 shell 事实命名空间）
    assert.equal(
        interruptResultIsError({ isError: false, meta: { opsShell: { exitCode: 2 } } }),
        true,
        'meta.opsShell.exitCode 非 0 ⇒ 失败',
    );
    assert.equal(
        interruptResultIsError({ isError: false, meta: { opsShell: { exitCode: 0 } } }),
        false,
        'meta.opsShell.exitCode 为 0 ⇒ 成功',
    );
    // ② value.exitCode（工具规范返回值顶层）
    assert.equal(
        interruptResultIsError({
            isError: false,
            value: { stdout: { text: 'boom\n', truncated: false }, stderr: { text: '', truncated: false }, exitCode: 1 },
        }),
        true,
        'value.exitCode 非 0 ⇒ 失败',
    );
    assert.equal(
        interruptResultIsError({
            isError: false,
            value: { stdout: { text: 'ok\n', truncated: false }, stderr: { text: '', truncated: false }, exitCode: 0 },
        }),
        false,
        'value.exitCode 为 0 ⇒ 成功',
    );
    // ③ 文本标记兜底（宿主只把退出码拼进文本时的形状）
    assert.equal(
        interruptResultIsError({
            isError: false,
            content: [{ type: 'text', text: 'boom\n[exit code: 1]\n' }],
        }),
        true,
        '文本里的 [exit code: 1] ⇒ 失败',
    );
    assert.equal(
        interruptResultIsError({
            isError: false,
            content: [{ type: 'text', text: 'all good\n[exit code: 0]\n' }],
        }),
        false,
        '★ 文本里的 [exit code: 0] ⇒ 成功（0 必须判成功）',
    );
});

test('★ 文本标记取**最后一个**（命令自己的输出里可能也有同样的字样）', () => {
    assert.equal(
        interruptResultIsError({
            isError: false,
            content: [{ type: 'text', text: '日志里写着 [exit code: 1]\n[exit code: 0]\n' }],
        }),
        false,
        '★ 最后一个标记是 0 ⇒ 成功（前面那个 1 是输出内容，不是这次调用的退出码）',
    );
    assert.equal(
        interruptResultIsError({
            isError: false,
            content: [{ type: 'text', text: '[exit code: 0]\n[exit code: 1]\n' }],
        }),
        true,
        '最后一个标记是 1 ⇒ 失败',
    );
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ 不许误伤：本仓 goal_* 工具的拒绝载荷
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
        '★ 证据命令的退出码不是「这次工具调用失败」—— 不许算成失败（否则会误伤 goal_item）',
    );
});

/* ══════════════════════════════════════════════════════════════════════════
 * ④ 畸形输入：绝不抛错
 * ══════════════════════════════════════════════════════════════════════════ */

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
 * ⑤ 反证：退出码非 0 连着 6 次 ⇒ 第 7 次被拦
 * ══════════════════════════════════════════════════════════════════════════ */

test('★★★ 反证：退出码非 0 连着 6 次 ⇒ 第 7 次被拦（用 interrupt.js 的 tracker 直接喂数据）', () => {
    const tracker = createInterruptTracker({});

    // 前 5 次：还没到阈值，一次都不该拦。
    for (let i = 1; i <= 5; i += 1) {
        // ★ 参数每次不同 ⇒ 循环检测不会跟着响，这里隔离的就是「工具连续失败」这一条。
        tracker.record({
            toolName: 'ops_bash',
            args: { command: `第 ${i} 次` },
            isError: interruptResultIsError(hostCommandResult(1)),
            resultText: `boom-${i}`,
        });
        assert.equal(
            tracker.judge({ toolName: 'ops_bash', args: { command: `第 ${i} 次` } }),
            null,
            `第 ${i} 次失败还没到阈值，不该拦`,
        );
    }

    // 第 6 次失败：计数到 6。
    tracker.record({
        toolName: 'ops_bash',
        args: { command: '第 6 次' },
        isError: interruptResultIsError(hostCommandResult(1)),
        resultText: 'boom-6',
    });

    // 第 7 次：必须被拦 —— 这就是老判据下**永远不发生**的那一步。
    const blocked = tracker.judge({ toolName: 'ops_bash', args: { command: '第 7 次' } });
    assert.equal(blocked?.kind, 'toolFail', '退出码非 0 连着 6 次 ⇒ 第 7 次必须被拦');
    assert.equal(blocked?.count, 6, '理由里的次数要是真实的 6');
});

test('★ 反证（对照组）：退出码 0 连着 6 次 ⇒ 第 7 次**不拦**（不许误伤正常成功）', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 6; i += 1) {
        tracker.record({
            toolName: 'ops_bash',
            args: { command: `第 ${i} 次` },
            isError: interruptResultIsError(hostCommandResult(0)),
            resultText: `ok-${i}`,
        });
    }
    assert.equal(
        tracker.judge({ toolName: 'ops_bash', args: { command: '第 7 次' } }),
        null,
        '★ 全是成功的命令连着 6 次也不该拦（不许把正常成功判成失败）',
    );
});
