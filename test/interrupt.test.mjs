/**
 * 「强制打断」两个检测器的**纯逻辑**用例（工具连续失败 / 循环检测）。
 *
 * ★ 这一张单**只建零件、不接线**：这里测的三个能力（record / judge / reset）
 *   在本仓**没有任何调用点** —— 接线（把记录喂进 pre-execute → 拒绝这一条调用）
 *   是**下一张单**的事。所以这份用例只碰新建的纯逻辑，不启动任何东西、
 *   不碰任何真实会话、不读写磁盘。
 *
 * ★ 判据口径（照交接文档 2.3「强制打断」）：
 *   ① 工具连续失败：同一工具 isError 连续 N 次（默认 6）→ 再调它就拦；
 *      中间成功一次就清零；不同工具各自独立。
 *   ② 循环检测：「调用参数 + 结果」指纹连续没新东西（默认 3），
 *      或来回摆 A→B→A→B。
 *
 * ★ 三条最容易误判的，必须钉死（尤其第二条 —— 它是本检测器的命门）：
 *   ① 同一条命令跑两次但**输出变了** → 不算循环（指纹里含结果 = 有进展）；
 *   ② 参数里带**每次都变的时间戳**、但**结果相同** → 算循环（归一化后视作同一次调用
 *      在重试；**「结果相同」才是关键** —— 只差时间戳不构成「有新进展」）；
 *   ③ 命中之后判一个**别的**调用 → 不许连坐（模型换路走就得放行）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_LOOP_MAX,
    DEFAULT_TOOL_FAIL_MAX,
    createInterruptTracker,
} from '../src/interrupt.js';

/** 登记一次「成功」的工具调用。 */
function ok(toolName, args, resultText) {
    return { toolName, args, isError: false, resultText };
}

/** 登记一次「失败」的工具调用（参数与结果各不相同，免得循环检测器跟着一起响）。 */
function fail(toolName, n) {
    return { toolName, args: { n }, isError: true, resultText: `err-${n}` };
}

/* ══════════════════════════════════════════════════════════════════════════
 * ① 工具连续失败
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 工具连续失败 · 连续 5 次不拦，第 6 次才拦（默认阈值 6）', () => {
    assert.equal(DEFAULT_TOOL_FAIL_MAX, 6, '默认阈值必须是 6');

    const tracker = createInterruptTracker({});

    // 前 5 次：还没到阈值，一次都不该拦。
    for (let i = 1; i <= 5; i += 1) {
        tracker.record(fail('ops_bash', i));
        assert.equal(
            tracker.judge({ toolName: 'ops_bash', args: { n: i } }),
            null,
            `第 ${i} 次失败还没到阈值，不该拦`,
        );
    }

    // 第 6 次：到阈值 → 再调这个工具就该拦了。
    tracker.record(fail('ops_bash', 6));
    const blocked = tracker.judge({ toolName: 'ops_bash', args: { n: 6 } });
    assert.ok(blocked, '第 6 次失败之后必须拦');
    assert.equal(blocked.kind, 'toolFail', '拦的理由必须是「工具连续失败」');
    assert.equal(blocked.count, 6, '拦的时候要报出连续失败了几次');
    assert.match(blocked.reason, /ops_bash/, '理由里要能看出是哪个工具');
});

test('★ 工具连续失败 · 中间成功一次 → 计数归零（重新从头数）', () => {
    const tracker = createInterruptTracker({});

    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, '5 次失败还没到阈值');

    // 中间成功一次 → 连续性清零。
    tracker.record(ok('ops_bash', { n: 99 }, 'fine'));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, '成功一次后必须清零');

    // 重新数：再失败 5 次还是不到阈值。
    for (let i = 10; i <= 14; i += 1) tracker.record(fail('ops_bash', i));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, '清零后重新数，还没到 6 次');
});

test('★ 工具连续失败 · 两个工具各自独立（A 失败不带动 B）', () => {
    const tracker = createInterruptTracker({});

    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('edit', i));

    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, 'A 失败 5 次还没到阈值');
    assert.equal(tracker.judge({ toolName: 'edit', args: {} }), null, 'B 失败 5 次还没到阈值');

    // A 自己再失败一次 → 只拦 A。
    tracker.record(fail('ops_bash', 6));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} })?.kind, 'toolFail', 'A 到阈值了，该拦');
    assert.equal(tracker.judge({ toolName: 'edit', args: {} }), null, 'B 没到阈值，不许被 A 带走');
});

test('★ 工具连续失败 · isError 非布尔当 false（不算失败，且按成功清零）', () => {
    const tracker = createInterruptTracker({});

    // 非布尔值一律当 false —— 也就是「不是失败」。
    for (let i = 1; i <= 8; i += 1) {
        tracker.record({ toolName: 'ops_bash', args: { n: i }, isError: 'true', resultText: 'x' });
    }
    assert.equal(
        tracker.judge({ toolName: 'ops_bash', args: {} }),
        null,
        'isError 是字符串 "true" 也不算失败，永远不该拦',
    );

    // 5 次真失败之后来一条非布尔 → 当成功 → 连续性清零。
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    tracker.record({ toolName: 'ops_bash', args: { n: 0 }, isError: undefined, resultText: 'x' });
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, '非布尔当成功 → 清零，不该拦');
});

test('★ 工具连续失败 · 只拦「再调同一个工具」（别的工具不连坐）', () => {
    const tracker = createInterruptTracker({});

    for (let i = 1; i <= 6; i += 1) tracker.record(fail('ops_bash', i));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} })?.kind, 'toolFail', '老犯错的工具该拦');
    assert.equal(tracker.judge({ toolName: 'read', args: {} }), null, '没失败过的工具不该被连坐');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 循环检测
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 循环检测 · 一模一样：同参数 + 同结果连续 3 次 → 拦（默认阈值 3）', () => {
    assert.equal(DEFAULT_LOOP_MAX, 3, '默认阈值必须是 3');

    const tracker = createInterruptTracker({});
    const call = ok('ops_bash', { command: 'echo a' }, 'a\n');

    tracker.record(call);
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }), null, '第 1 次还不够');

    tracker.record(call);
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }), null, '第 2 次还不够');

    tracker.record(call);
    const blocked = tracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } });
    assert.ok(blocked, '连续 3 次一模一样必须拦');
    assert.equal(blocked.kind, 'loop', '拦的理由必须是「循环」');
    assert.equal(blocked.count, 3, '要报出连续了几次');
});

test('★★ 循环检测 · 同参数但**结果每次都不同** → 不拦（有进展，不许误报）', () => {
    const tracker = createInterruptTracker({});

    tracker.record(ok('ops_bash', { command: 'echo a' }, 'a\n'));
    tracker.record(ok('ops_bash', { command: 'echo a' }, 'b\n'));
    tracker.record(ok('ops_bash', { command: 'echo a' }, 'c\n'));

    assert.equal(
        tracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }),
        null,
        '指纹必须包含结果：输出变过 = 有进展 = 不算循环',
    );
});

test('★★★ 循环检测 · 结果里只有**耗时**不同（durationMs）→ 拦（耗时不是进展）', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 6 }, loop: { max: 3 } });
    const call = { toolName: 'ops_bash', args: { command: 'echo hi', description: 'same' } };

    for (let i = 1; i <= 4; i += 1) {
        const blocked = tracker.judge(call);
        if (i === 4) {
            assert.equal(
                blocked?.kind,
                'loop',
                '只有耗时（durationMs）不同 = 结果本身没变 = 在原地打转，第 4 次必须拦',
            );
        }
        tracker.record(ok(call.toolName, call.args, `ok\ndurationMs: ${100 + i * 7}`));
    }
});

test('★★★ 循环检测 · 结果**文字**不同 → 不拦（归一化不许过头）', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 6 }, loop: { max: 3 } });
    const call = { toolName: 'ops_bash', args: { command: 'echo hi', description: 'same' } };

    for (let i = 1; i <= 4; i += 1) {
        tracker.record(ok(call.toolName, call.args, `第${i}次输出：完全不同的内容 ${'abc'[i % 3]}`));
    }

    assert.equal(
        tracker.judge(call),
        null,
        '内容真的变了 = 有进展 = 不许误报成循环（归一化只该吃掉耗时，不该吃掉正文）',
    );
});

test('★ 循环检测 · 来回摆 A→B→A→B → 拦', () => {
    const tracker = createInterruptTracker({});

    tracker.record(ok('ops_bash', { command: 'ls -a' }, 'a.txt\n'));
    tracker.record(ok('ops_bash', { command: 'cat b.txt' }, 'bbb\n'));
    tracker.record(ok('ops_bash', { command: 'ls -a' }, 'a.txt\n'));
    tracker.record(ok('ops_bash', { command: 'cat b.txt' }, 'bbb\n'));

    const blocked = tracker.judge({ toolName: 'ops_bash', args: { command: 'ls -a' } });
    assert.ok(blocked, 'A→B→A→B 必须拦');
    assert.equal(blocked.kind, 'loop', '拦的理由必须是「循环」');
});

test('★ 循环检测 · 参数带**每次都变的时间戳**、结果相同 → 拦（归一化后视作同一次调用）', () => {
    const tracker = createInterruptTracker({});

    tracker.record(ok('ops_bash', { ts: 1735689600000 }, 'same'));
    tracker.record(ok('ops_bash', { ts: 1735689600001 }, 'same'));
    tracker.record(ok('ops_bash', { ts: 1735689600002 }, 'same'));

    const blocked = tracker.judge({ toolName: 'ops_bash', args: { ts: 1735689600003 } });
    assert.ok(
        blocked,
        '时间戳被归一化成 <num> → 同一次调用在重试 → 结果还没变 = 没进展 → 必须拦',
    );
    assert.equal(blocked.kind, 'loop', '拦的理由必须是「循环」');
});

test('★ 循环检测 · 参数带时间戳 + 来回摆 → 仍然拦（证明 <num> 归一化生效）', () => {
    const tracker = createInterruptTracker({});

    tracker.record(ok('ops_bash', { command: 'ls', ts: 1735689600000 }, 'a'));
    tracker.record(ok('ops_bash', { command: 'cat b', ts: 1735689600001 }, 'b'));
    tracker.record(ok('ops_bash', { command: 'ls', ts: 1735689600002 }, 'a'));
    tracker.record(ok('ops_bash', { command: 'cat b', ts: 1735689600003 }, 'b'));

    const blocked = tracker.judge({ toolName: 'ops_bash', args: { command: 'ls', ts: 1735689600004 } });
    assert.ok(
        blocked,
        '时间戳被归一化成 <num> 之后，A→B→A→B 还是同一个摆动，必须拦',
    );
    assert.equal(blocked.kind, 'loop');
});

test('★ 循环检测 · 命中之后判一个**别的**调用 → 不拦（不许连坐）', () => {
    const tracker = createInterruptTracker({});
    const call = ok('ops_bash', { command: 'echo a' }, 'a\n');

    tracker.record(call);
    tracker.record(call);
    tracker.record(call);

    assert.ok(tracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }), '同一个动作该拦');
    assert.equal(
        tracker.judge({ toolName: 'ops_bash', args: { command: 'echo b' } }),
        null,
        '换个动作就该放行 —— 模型换路走不许拦',
    );
    assert.equal(tracker.judge({ toolName: 'read', args: { path: 'x' } }), null, '换个工具就该放行');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ reset / 畸形输入 / 配置缺字段
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ reset · 两个检测器都清零', () => {
    // 失败计数清零
    const failTracker = createInterruptTracker({});
    for (let i = 1; i <= 6; i += 1) failTracker.record(fail('ops_bash', i));
    assert.equal(failTracker.judge({ toolName: 'ops_bash', args: {} })?.kind, 'toolFail', 'reset 前该拦');
    failTracker.reset();
    assert.equal(failTracker.judge({ toolName: 'ops_bash', args: {} }), null, 'reset 后失败计数必须清零');

    // 循环历史清零
    const loopTracker = createInterruptTracker({});
    const call = ok('ops_bash', { command: 'echo a' }, 'a\n');
    loopTracker.record(call);
    loopTracker.record(call);
    loopTracker.record(call);
    assert.ok(loopTracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }), 'reset 前该拦');
    loopTracker.reset();
    assert.equal(
        loopTracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }),
        null,
        'reset 后循环历史必须清零',
    );
});

test('★ 畸形输入 · 一律当「无信息」，绝不抛错', () => {
    const tracker = createInterruptTracker({});

    assert.doesNotThrow(() => tracker.record({}), 'record({}) 不许抛错');
    assert.doesNotThrow(() => tracker.record({ args: null, resultText: undefined }), 'record 空字段不许抛错');
    assert.doesNotThrow(() => tracker.record({ toolName: 'x', args: null, resultText: undefined }), 'record 空 args/结果不许抛错');
    assert.doesNotThrow(() => tracker.judge(null), 'judge(null) 不许抛错');
    assert.doesNotThrow(() => tracker.judge(undefined), 'judge(undefined) 不许抛错');
    assert.doesNotThrow(() => tracker.judge({}), 'judge({}) 不许抛错');
    assert.doesNotThrow(() => tracker.reset(), 'reset 不许抛错');

    // 畸形输入不许顺手把别的检测器带崩：此时判一个正常调用仍然照常工作。
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, '畸形输入之后判定仍要正常');
});

test('★ config 缺字段 · 默认 6 / 3', () => {
    const tracker = createInterruptTracker({});

    // 默认 6：失败 5 次不拦，第 6 次拦。
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} }), null, '默认阈值下 5 次失败不该拦');
    tracker.record(fail('ops_bash', 6));
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: {} })?.kind, 'toolFail', '默认阈值下 6 次失败该拦');

    // 默认 3：相同调用连着 2 次不拦，第 3 次拦。
    const loopTracker = createInterruptTracker({});
    const call = ok('ops_bash', { command: 'echo a' }, 'a\n');
    loopTracker.record(call);
    assert.equal(loopTracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }), null, '第 1 次不该拦');
    loopTracker.record(call);
    assert.equal(loopTracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } }), null, '第 2 次不该拦');
    loopTracker.record(call);
    assert.equal(loopTracker.judge({ toolName: 'ops_bash', args: { command: 'echo a' } })?.kind, 'loop', '第 3 次该拦');

    // 连 config 都不给 → 也是 6 / 3。
    const bare = createInterruptTracker();
    for (let i = 1; i <= 6; i += 1) bare.record(fail('ops_bash', i));
    assert.equal(bare.judge({ toolName: 'ops_bash', args: {} })?.kind, 'toolFail', '不给 config 也走默认 6');
});

test('★ 没记录过的工具 → 不拦（没有信息就不下结论）', () => {
    const tracker = createInterruptTracker({});
    tracker.record(ok('ops_bash', { command: 'echo a' }, 'a\n'));

    assert.equal(tracker.judge({ toolName: 'never_seen', args: {} }), null, '没见过的工具不该被拦');
    assert.equal(tracker.judge({ toolName: 'ops_bash', args: { command: 'echo b' } }), null, '没见过的调用不该被拦');
});
