/**
 * 「强制打断」检测器的**纯逻辑**用例（工具连续失败 / 循环检测）。
 *
 * ★ 判据口径（2026-12-19 扩大修复方案，以最终实现为准）：
 *   ① 工具连续失败（toolFail）：**同一个工具 + 连续同一个归一化报错**累计到阈值（默认 6）
 *      → 再调它就拦。中间成功一次清零；换一个错旧链断掉、新错从 1 起算；
 *      取不到报错正文的未知失败不延续不累计；被拒绝 / 拦下的回执不算失败也不动已有链；
 *      不同工具各自独立。报错里的时间 / 临时路径 / 耗时 / UUID / 编号等易变内容归一化后
 *      仍算同一个错（复用 activity.js 的 stableErrorSignature）。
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
    isInterruptDenialText,
} from '../src/interrupt.js';

/** 登记一次「成功」的工具调用。 */
function ok(toolName, args, resultText) {
    return { toolName, args, isError: false, resultText };
}

/** 那个「每次都一样」的报错正文 —— 连续同一个错才能累计。 */
const SAME_ERROR = 'EACCES: permission denied, open "C:/data/report.txt"';

/**
 * 登记一次「失败」的工具调用。
 * ★ 参数与结果每次都不同（隔离循环检测器）；报错正文默认是**同一个**错。
 * @param {string} toolName 工具名。
 * @param {number} n 序号（只用来区分参数 / 普通结果，不参与报错正文）。
 * @param {string} errorText 这次失败的报错正文；默认同一个错。
 */
function fail(toolName, n, errorText = SAME_ERROR) {
    return { toolName, args: { n }, isError: true, errorText, resultText: `失败输出 #${n}` };
}

/** 判一次调用（参数每次不同，避免循环检测器跟着一起响）。 */
function judgeCall(tracker, toolName, n = 9000) {
    return tracker.judge({ toolName, args: { n } });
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
    assert.ok(blocked.reason.includes('已连续 6 次报同一个错'), '理由要说清是「同一个错连续 6 次」：' + blocked.reason);
    assert.ok(blocked.reason.includes('阈值 6'), '理由里要带真实阈值 6');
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

test('★ 工具连续失败（新口径）· 同一工具连续 6 次不同错 → 不拦（不同错断链、新错从 1 起算）', () => {
    const tracker = createInterruptTracker({});
    const errors = [
        'EACCES: permission denied, open "C:/secret.txt"',
        'ENOENT: no such file or directory',
        'EPIPE: broken pipe',
        'disk full: no space left on device',
        'out of memory',
        'timeout expired',
    ];
    assert.equal(new Set(errors).size, errors.length, '前提：六个错确实互不相同');
    for (let i = 0; i < errors.length; i += 1) {
        tracker.record(fail('write', i + 1, errors[i]));
        assert.equal(
            judgeCall(tracker, 'write', 100 + i),
            null,
            `第 ${i + 1} 次换了不同的错 ⇒ 旧链断掉、新错只算 1 次，不该拦`,
        );
    }
});

test('★ 工具连续失败（新口径）· A→B→A→B 交替 8 次 → 不由「同错连续」这条拦', () => {
    const tracker = createInterruptTracker({});
    const errors = [
        'EACCES: permission denied, open "C:/secret.txt"',
        'ENOENT: no such file or directory',
    ];
    for (let i = 0; i < 8; i += 1) {
        tracker.record(fail('write', i + 1, errors[i % 2]));
        assert.equal(
            judgeCall(tracker, 'write', 200 + i),
            null,
            `交替错第 ${i + 1} 次：每次都与上一次不同 ⇒ 连续计数一直是 1，不该拦`,
        );
    }
});

test('★★★ 工具连续失败（新口径）· 报错里的时间/临时路径/耗时/编号不同，仍是同一个错 → 连续 6 次拦', () => {
    const tracker = createInterruptTracker({});
    const variants = [
        'Error: write failed at 2026-12-19T01:02:03.456Z: disk full (attempt 123, took 45ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpA1B2\\x.txt',
        'Error: write failed at 2026-12-19T02:15:59.999Z: disk full (attempt 456, took 987ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpC3D4\\x.txt',
        'Error: write failed at 2026-12-19T03:44:10.001Z: disk full (attempt 7, took 3ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpE5F6\\x.txt',
    ];
    assert.equal(new Set(variants).size, 3, '前提：三条报错原文确实不同');
    for (let i = 1; i <= 5; i += 1) {
        tracker.record(fail('write', i, variants[(i - 1) % variants.length]));
        assert.equal(judgeCall(tracker, 'write', 300 + i), null, `第 ${i} 次还没到阈值 6，不该拦`);
    }
    tracker.record(fail('write', 6, variants[2]));
    const blocked = judgeCall(tracker, 'write', 306);
    assert.equal(blocked?.kind, 'toolFail', '易变信息不同但归一化后是同一个错，第 6 次之后必须拦');
    assert.equal(blocked?.count, 6, '次数是真实的 6');
    assert.match(blocked?.reason ?? '', /write.*已连续 6 次报同一个错/);
});

test('★ 工具连续失败（新口径）· 中间成功一次清零，要重新攒满 6 次才拦', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('write', i));
    tracker.record(ok('write', { n: 50 }, '写成功了'));
    assert.equal(judgeCall(tracker, 'write', 351), null, '成功后清零');
    for (let i = 1; i <= 5; i += 1) {
        tracker.record(fail('write', 60 + i));
        assert.equal(judgeCall(tracker, 'write', 360 + i), null, `清零后再失败 ${i} 次还没到 6，不该拦`);
    }
    tracker.record(fail('write', 66));
    const blocked = judgeCall(tracker, 'write', 366);
    assert.equal(blocked?.kind, 'toolFail', '清零后重新攒满 6 次仍要拦（闸没被废掉）');
    assert.equal(blocked?.count, 6, '重新起算到 6，不带上清零前的 5 次');
});

test('★★★ 工具连续失败（新口径）· 取不到错误正文的未知失败不延续也不累计，且会断掉旧链', () => {
    const unknownOnly = createInterruptTracker({});
    for (let i = 1; i <= 8; i += 1) {
        // 空正文 / 纯空白 / 根本没给 errorText 且 resultText 也是空 → 都是未知。
        const entry = i % 3 === 0
            ? { toolName: 'write', args: { i }, isError: true }
            : { toolName: 'write', args: { i }, isError: true, errorText: i % 3 === 1 ? '' : '   ', resultText: i % 3 === 2 ? '   ' : '' };
        unknownOnly.record(entry);
        assert.equal(judgeCall(unknownOnly, 'write', 450 + i), null, `未知失败第 ${i} 次：不累计，永不据此拦`);
    }

    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('write', i));
    // 一次取不到错误正文的未知失败：不延续旧链，也不自己加 1。
    tracker.record({ toolName: 'write', args: { u: 1 }, isError: true, errorText: '   ', resultText: '工具输出了点东西但取不到报错正文' });
    assert.equal(judgeCall(tracker, 'write', 501), null, '未知失败之后旧链已断 ⇒ 不该拦');
    tracker.record(fail('write', 502));
    assert.equal(judgeCall(tracker, 'write', 503), null, '未知失败之后同一个错从 1 重新起算（不是接着旧链凑成第 6 次）');
    for (let i = 3; i <= 6; i += 1) tracker.record(fail('write', 500 + i));
    assert.equal(judgeCall(tracker, 'write', 560), null, '重新起算后只有 5 次，仍不该拦');
    tracker.record(fail('write', 507));
    assert.equal(judgeCall(tracker, 'write', 561)?.kind, 'toolFail', '重新攒满 6 次才拦');
});

test('★★★ 工具连续失败（新口径）· 被拒绝/拦下的回执不算失败，也不清零已有链；命中清零后拒绝回执不能暗中充数', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('write', i));
    // 用户拒绝审批 / 被闸拦下：工具体没执行 → 既不加 1，也不清掉已有的 5。
    tracker.record({ toolName: 'write', args: { n: 50 }, isError: true, rejected: true, errorText: SAME_ERROR });
    assert.equal(judgeCall(tracker, 'write', 570), null, '拒绝回执不应把 5 变成 6');
    tracker.record(fail('write', 51));
    const blocked = judgeCall(tracker, 'write', 571);
    assert.equal(blocked?.kind, 'toolFail', '拒绝回执冻结/保留了已有链：真正的第 6 个同错到了就该拦');
    assert.equal(blocked?.count, 6, '计数是真实失败次数 6，不把拒绝回执算进去');

    // 命中之后清零；随后连续来 8 条拒绝回执 → 绝不能再凑出计数。
    tracker.reset();
    for (let i = 0; i < 8; i += 1) {
        tracker.record({ toolName: 'write', args: { r: i }, isError: true, rejected: true, errorText: SAME_ERROR });
        assert.equal(judgeCall(tracker, 'write', 580 + i), null, `清零后第 ${i + 1} 条拒绝回执不能重建计数`);
    }
    // 拒绝回执之后真正的失败只有 1 次 → 离阈值还差 5 次。
    tracker.record(fail('write', 90));
    assert.equal(judgeCall(tracker, 'write', 590), null, '拒绝回执不暗中充数：真实失败只算 1 次');
    for (let i = 2; i <= 5; i += 1) tracker.record(fail('write', 90 + i));
    assert.equal(judgeCall(tracker, 'write', 595), null, '再补到 5 次仍然不该拦');
    tracker.record(fail('write', 96));
    assert.equal(judgeCall(tracker, 'write', 596)?.count, 6, '必须实打实重新攒满 6 次真实失败才拦');
});

test('★★★ 拒绝回执识别 · 插件自己的拒绝文案（含 Error: 信封）整格跳过；普通 EACCES 仍算真失败', () => {
    const samples = [
        '【轮次控制 · 已拦截这一步】\n原因：同一工具连续 6 次报同一个错',
        'Error: 【轮次控制 · 已拦截这一步】\n原因：同一个工具连续 6 次报同一个错',
        'Error: 【连续失败拦截】write 已连续失败 6 次',
        '【目标契约守卫】这次操作被拦下：这个会话还没有目标契约。先调用 goal_lifecycle 声明',
        'Error: the user rejected tool call write',
    ];
    for (const sample of samples) {
        assert.equal(isInterruptDenialText(sample), true, '应识别为拒绝回执：' + sample.slice(0, 40));
    }
    for (const notDenial of [
        '',
        '   ',
        'EACCES: permission denied, open "C:/secret.txt"',
        'access denied: permission denied',
        '工具输出：这个文件被拒绝访问了',
    ]) {
        assert.equal(isInterruptDenialText(notDenial), false, '普通报错不能被误当拒绝回执：' + JSON.stringify(notDenial.slice(0, 40)));
    }

    // 即使调用方没显式标 rejected:true，报错正文是插件拒绝文案也不算失败。
    const tracker = createInterruptTracker({});
    for (let i = 0; i < 8; i += 1) {
        tracker.record({
            toolName: 'write',
            args: { n: i },
            isError: true,
            errorText: `Error: ${samples[i % samples.length]}`,
        });
        assert.equal(judgeCall(tracker, 'write', 600 + i), null, '拒绝文案本身不算失败计数');
    }
    // 对照：普通 EACCES 不会被当拒绝 → 同一个错连续 6 次仍会拦。
    for (let i = 1; i <= 6; i += 1) tracker.record(fail('write', 700 + i));
    assert.equal(judgeCall(tracker, 'write', 707)?.kind, 'toolFail', '真失败（EACCES）照常累计并被拦');
});

test('★★★ 工具连续失败（新口径）· 不同工具上的同一个错不合并（各数各的）', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('write', i, SAME_ERROR));
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('edit', i, SAME_ERROR));
    tracker.record(fail('write', 6, SAME_ERROR));
    assert.equal(judgeCall(tracker, 'write', 801)?.kind, 'toolFail', 'write 自己攒够 6 次 ⇒ 拦 write');
    assert.equal(judgeCall(tracker, 'edit', 802), null, 'edit 只有 5 次，不能被 write 的第 6 次带上');
    tracker.record(fail('edit', 6, SAME_ERROR));
    assert.equal(judgeCall(tracker, 'edit', 803)?.count, 6, 'edit 自己攒够 6 次才拦');
});

test('★ 工具连续失败（新口径）· 阈值可配置为 3 / 10（默认 6 已在别处钉住）', () => {
    const low = createInterruptTracker({ toolFail: { max: 3 } });
    for (let i = 1; i <= 2; i += 1) low.record(fail('write', i));
    assert.equal(judgeCall(low, 'write', 1), null, '阈值 3：2 次还不该拦');
    low.record(fail('write', 3));
    const lowBlocked = judgeCall(low, 'write', 2);
    assert.equal(lowBlocked?.kind, 'toolFail');
    assert.equal(lowBlocked?.count, 3, '阈值 3：第 3 次之后拦，次数 3');
    assert.match(lowBlocked?.reason ?? '', /阈值 3/);

    const high = createInterruptTracker({ toolFail: { max: 10 } });
    for (let i = 1; i <= 9; i += 1) {
        high.record(fail('write', i));
        assert.equal(judgeCall(high, 'write', 900 + i), null, `阈值 10：第 ${i} 次还不该拦`);
    }
    high.record(fail('write', 10));
    const highBlocked = judgeCall(high, 'write', 910);
    assert.equal(highBlocked?.kind, 'toolFail');
    assert.equal(highBlocked?.count, 10, '阈值 10：第 10 次之后拦，次数 10');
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
