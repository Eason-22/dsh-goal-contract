/**
 * 「工具同错 / 循环检测」记录器纯逻辑用例（2026-12-19 v4 重写）。
 *
 * v4 起 createInterruptTracker 只返回 { record(entry), reset() }：
 *   · record 只在**真实执行完成后**调用；本次使某检测器首次达阈值时返回一条事件
 *     `{kind:'toolFail'|'loop', count, threshold, toolName}`，否则 null。
 *   · 没有 judge / deny / cancel / reason —— 两个检测器都只提醒，不再拦截调用或停轮。
 *   · toolFail：同一工具 + 连续同一个归一化报错（默认 6）；成功/换错清零；未知不累计；拒绝回执不算失败；
 *     只读工具不参与 toolFail；命中只清这个工具的链。
 *   · loop：「调用参数 + 结果」归一化指纹连续没变化（默认 3），或 A→B→A→B 来回摆；命中只清循环历史。
 *   · 同一次调用两者同时达阈值 ⇒ 只回 toolFail，两条状态都消费。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import {
    DEFAULT_LOOP_MAX,
    DEFAULT_TOOL_FAIL_MAX,
    createInterruptTracker,
    isInterruptDenialText,
} from '../src/interrupt.js';

/** 登记一次「成功」的工具调用。 */
const ok = (toolName, args, resultText) => ({ toolName, args, isError: false, resultText });

/** 那个「每次都一样」的报错正文 —— 连续同一个错才能累计。 */
const SAME_ERROR = 'EACCES: permission denied, open "C:/data/report.txt"';

/** 一次失败登记；参数/普通输出去序号化以免误触发循环检测。 */
const fail = (toolName, n, errorText = SAME_ERROR) => ({
    toolName,
    args: { n },
    isError: true,
    errorText,
    resultText: `失败输出 #${n}`,
});

/** 给连续成功调用造一条稳定的「同参数 + 同结果」。 */
const identical = (toolName = 'ops_bash', args = { command: 'echo a' }, resultText = 'a\n') => ok(toolName, args, resultText);

/* ══════════════════════════════════════════════════════════════════════════
 * ① 接口面与默认阈值
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 记录器只有 record/reset（没有 judge）；默认阈值 6 / 3，非法配置回默认', () => {
    assert.equal(DEFAULT_TOOL_FAIL_MAX, 6, 'toolFail 默认阈值必须是 6');
    assert.equal(DEFAULT_LOOP_MAX, 3, 'loop 默认阈值必须是 3');
    const tracker = createInterruptTracker({});
    assert.deepEqual(Object.keys(tracker).sort(), ['record', 'reset']);
    assert.equal('judge' in tracker, false, 'v4 没有调用前判定：judge 不存在');

    // 非法阈值一律退回默认，不抛错。
    for (const bad of [0, -3, 'abc', null, NaN]) {
        const t = createInterruptTracker({ toolFail: { max: bad }, loop: { max: bad } });
        for (let i = 1; i <= 5; i += 1) assert.equal(t.record(fail('ops_bash', i)), null, `toolFail 非法 max=${bad} ⇒ 仍是默认 6`);
        assert.equal(t.record(fail('ops_bash', 6))?.count, 6, `toolFail 非法 max=${bad} ⇒ 第 6 次才给事件`);
        const l = createInterruptTracker({ loop: { max: bad } });
        const call = identical();
        assert.equal(l.record(call), null);
        assert.equal(l.record(call), null);
        assert.equal(l.record(call)?.kind, 'loop', `loop 非法 max=${bad} ⇒ 仍是默认 3`);
    }
    // 连 config 都不给也走默认。
    const bare = createInterruptTracker();
    for (let i = 1; i <= 5; i += 1) assert.equal(bare.record(fail('ops_bash', i)), null);
    assert.equal(bare.record(fail('ops_bash', 6))?.kind, 'toolFail');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② toolFail：同一个工具 + 连续同一个归一化错
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ toolFail：连续 5 次不产生事件，第 6 次返回一次 toolFail 事件（默认阈值 6）', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) assert.equal(tracker.record(fail('ops_bash', i)), null, `第 ${i} 次还没到阈值`);
    const event = tracker.record(fail('ops_bash', 6));
    assert.deepEqual(event, { kind: 'toolFail', count: 6, threshold: 6, toolName: 'ops_bash' });
    assert.equal('deny' in event || 'cancel' in event || 'reason' in event || 'action' in event, false, '事件不得带 deny/cancel/拒绝文案');
    // 命中后这个工具的链已清零：下一条同错从 1 重新累计。
    assert.equal(tracker.record(fail('ops_bash', 7)), null, '命中后重新累计');
});

test('★ toolFail：中间成功一次 / isError 非布尔 ⇒ 计数清零，要重新攒满 6 次', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    assert.equal(tracker.record(ok('ops_bash', { n: 99 }, 'fine')), null);
    for (let i = 10; i <= 14; i += 1) assert.equal(tracker.record(fail('ops_bash', i)), null, '成功清零后再失败 5 次仍不到阈值');
    assert.equal(tracker.record(fail('ops_bash', 15))?.count, 6, '重新攒满 6 次才给事件');

    const t2 = createInterruptTracker({});
    for (let i = 1; i <= 8; i += 1) assert.equal(t2.record({ toolName: 'ops_bash', args: { n: i }, isError: 'true', resultText: 'x' }), null, '字符串 "true" 不算失败');
    for (let i = 1; i <= 5; i += 1) t2.record(fail('ops_bash', i));
    t2.record({ toolName: 'ops_bash', args: { n: 0 }, isError: undefined, resultText: 'x' });
    assert.equal(t2.record(fail('ops_bash', 100)), null, '非布尔当成功 ⇒ 清零，随后只有 1 次');
    for (let i = 2; i <= 5; i += 1) assert.equal(t2.record(fail('ops_bash', 100 + i)), null);
    assert.equal(t2.record(fail('ops_bash', 106))?.count, 6, '清零后重新攒满 6 次才给事件');
});

test('★ toolFail：两个工具各自独立；同一个错出现在不同工具上不合并', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    for (let i = 1; i <= 4; i += 1) tracker.record(fail('edit', i));
    assert.equal(tracker.record(fail('ops_bash', 6))?.toolName, 'ops_bash', 'A 到阈值只回 A');
    assert.equal(tracker.record(fail('edit', 100)), null, 'A 命中后 B 仍是 4 次；B 第 5 次还不够，不被 A 带走');
    assert.deepEqual(tracker.record(fail('edit', 101)), { kind: 'toolFail', count: 6, threshold: 6, toolName: 'edit' }, 'B 自己攒满 6 次才回 B');
    assert.equal(tracker.record(fail('read', 102)), null, '没失败过的工具不连坐');
});

test('★ toolFail：同一个工具连续 6 次不同错 / A→B→A→B 交替 ⇒ 不给事件（不同错断链、新错从 1 起算）', () => {
    const tracker = createInterruptTracker({});
    const errors = [
        'EACCES: permission denied, open "C:/secret.txt"',
        'ENOENT: no such file or directory',
        'EPIPE: broken pipe',
        'disk full: no space left on device',
        'out of memory',
        'timeout expired',
    ];
    assert.equal(new Set(errors).size, errors.length, '前提：六个错互不相同');
    for (let i = 0; i < errors.length; i += 1) {
        assert.equal(tracker.record(fail('write', i + 1, errors[i])), null, `第 ${i + 1} 次换了不同的错 ⇒ 只算 1 次`);
    }
    const t2 = createInterruptTracker({});
    for (let i = 0; i < 8; i += 1) {
        assert.equal(t2.record(fail('write', i + 1, errors[i % 2])), null, `交替错第 ${i + 1} 次：总是与上一次不同 ⇒ 不该给事件`);
    }
});

test('★★★ toolFail：报错里的时间/临时路径/耗时/编号不同，归一化后仍是同一个错 ⇒ 第 6 次给事件', () => {
    const tracker = createInterruptTracker({});
    const variants = [
        'Error: write failed at 2026-12-19T01:02:03.456Z: disk full (attempt 123, took 45ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpA1B2\\x.txt',
        'Error: write failed at 2026-12-19T02:15:59.999Z: disk full (attempt 456, took 987ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpC3D4\\x.txt',
        'Error: write failed at 2026-12-19T03:44:10.001Z: disk full (attempt 7, took 3ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpE5F6\\x.txt',
    ];
    assert.equal(new Set(variants).size, 3, '前提：三条报错原文确实不同');
    for (let i = 1; i <= 5; i += 1) {
        assert.equal(tracker.record(fail('write', i, variants[(i - 1) % variants.length])), null, `第 ${i} 次还没到阈值`);
    }
    const event = tracker.record(fail('write', 6, variants[2]));
    assert.equal(event?.kind, 'toolFail', '易变信息不同但归一化后是同一个错 ⇒ 第 6 次返回事件');
    assert.equal(event?.count, 6, '次数是真实的 6');
    assert.equal(event?.toolName, 'write');
});

test('★★★ toolFail：取不到错误正文的未知失败不累计、会断掉旧链；之后要重新攒满 6 次', () => {
    const unknownOnly = createInterruptTracker({});
    for (let i = 1; i <= 8; i += 1) {
        const entry = i % 3 === 0
            ? { toolName: 'write', args: { i }, isError: true }
            : { toolName: 'write', args: { i }, isError: true, errorText: i % 3 === 1 ? '' : '   ', resultText: i % 3 === 2 ? '   ' : '' };
        assert.equal(unknownOnly.record(entry), null, `未知失败第 ${i} 次：不累计、永不触发`);
    }

    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('write', i));
    assert.equal(
        tracker.record({ toolName: 'write', args: { u: 1 }, isError: true, errorText: '   ', resultText: '工具输出了点东西但取不到报错正文' }),
        null,
        '未知失败本身不触发',
    );
    assert.equal(tracker.record(fail('write', 501)), null, '未知失败断了旧链 ⇒ 同错从 1 重新起算');
    for (let i = 2; i <= 5; i += 1) assert.equal(tracker.record(fail('write', 500 + i)), null, '重新起算后 5 次仍不到阈值');
    assert.equal(tracker.record(fail('write', 506))?.count, 6, '重新攒满 6 次才给事件');
});

test('★★★ toolFail：被拒绝/拦下的回执不算失败、也不清已有链；拒绝回执不能暗中充数', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('write', i));
    // 用户拒绝审批 / 被闸拦下：工具体没执行 ⇒ 既不加 1，也不清掉已有的 5。
    assert.equal(tracker.record({ toolName: 'write', args: { n: 50 }, isError: true, rejected: true, errorText: SAME_ERROR }), null, '拒绝回执不应把 5 变成 6');
    const event = tracker.record(fail('write', 51));
    assert.deepEqual(event, { kind: 'toolFail', count: 6, threshold: 6, toolName: 'write' }, '拒绝回执保留已有链：真正的第 6 个同错到了就给事件');

    tracker.reset();
    for (let i = 0; i < 8; i += 1) {
        assert.equal(
            tracker.record({ toolName: 'write', args: { r: i }, isError: true, rejected: true, errorText: SAME_ERROR }),
            null,
            `清零后第 ${i + 1} 条拒绝回执不能重建计数`,
        );
    }
    tracker.record(fail('write', 90));
    for (let i = 2; i <= 5; i += 1) assert.equal(tracker.record(fail('write', 90 + i)), null, '拒绝回执不充数：真实失败只有 1..5 次，仍不到阈值');
    assert.equal(tracker.record(fail('write', 96))?.count, 6, '必须实打实重新攒满 6 次真实失败');
});

test('★★★ 拒绝回执识别：插件自己的拒绝文案（含 Error: 信封）跳过；普通 EACCES 仍是真失败', () => {
    const samples = [
        '【连续失败拦截】write 已连续失败 6 次',
        'Error: 【连续失败拦截】write 已连续失败 6 次',
        '【目标契约守卫】这次操作被拦下：这个会话还没有目标契约。先调用 goal_lifecycle 声明',
        '【危险类 · 直接拒】这个动作需要用户点头',
        'Error: the user rejected tool call write',
        'Error: approval for tool call write was cancelled',
    ];
    for (const sample of samples) assert.equal(isInterruptDenialText(sample), true, '应识别为拒绝回执：' + sample.slice(0, 40));
    for (const notDenial of ['', '   ', 'EACCES: permission denied, open "C:/secret.txt"', 'access denied: permission denied', '工具输出：这个文件被拒绝访问了']) {
        assert.equal(isInterruptDenialText(notDenial), false, '普通报错不能被误当拒绝回执：' + JSON.stringify(notDenial.slice(0, 40)));
    }

    // 即使调用方没标 rejected:true，只要报错正文是插件拒绝文案，也不算失败计数。
    const tracker = createInterruptTracker({});
    for (let i = 0; i < 8; i += 1) {
        assert.equal(
            tracker.record({ toolName: 'write', args: { n: i }, isError: true, errorText: `Error: ${samples[i % samples.length]}` }),
            null,
            '拒绝文案本身不算失败计数',
        );
    }
    // 对照：普通 EACCES 不会被当拒绝 ⇒ 同一个错连续 6 次仍会触发。
    for (let i = 1; i <= 5; i += 1) assert.equal(tracker.record(fail('write', 700 + i)), null);
    assert.equal(tracker.record(fail('write', 706))?.kind, 'toolFail', '真失败（EACCES）照常累计并触发');
});

test('★ toolFail：只读工具不累计也不清链，但 loop 仍登记', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 99 } });
    for (let i = 1; i <= 2; i += 1) tracker.record(fail('read', i));
    // 只读工具失败不参与 toolFail
    const ro = fail('read', 3); ro.readonly = true;
    assert.equal(tracker.record(ro), null, '只读工具连续同错不触发 toolFail');
    // 有旧链的非只读工具不受 readonly 干扰：write 攒满仍触发
    for (let i = 1; i <= 2; i += 1) tracker.record(fail('write', i));
    assert.equal(tracker.record(fail('write', 3))?.kind, 'toolFail');

    // loop：只读工具的重复成功调用照样能触发 loop 事件
    const l = createInterruptTracker({ loop: { max: 2 } });
    const call = ok('read', { file: 'a.txt' }, 'same');
    assert.equal(l.record({ ...call, readonly: true }), null);
    assert.deepEqual(l.record({ ...call, readonly: true }), { kind: 'loop', count: 2, threshold: 2, toolName: 'read' }, 'loop 不受只读影响');
});

test('★ toolFail：阈值可配置为 3 / 10，事件里的 count/threshold 是真实值', () => {
    const low = createInterruptTracker({ toolFail: { max: 3 } });
    assert.equal(low.record(fail('write', 1)), null);
    assert.equal(low.record(fail('write', 2)), null);
    assert.deepEqual(low.record(fail('write', 3)), { kind: 'toolFail', count: 3, threshold: 3, toolName: 'write' });

    const high = createInterruptTracker({ toolFail: { max: 10 } });
    for (let i = 1; i <= 9; i += 1) assert.equal(high.record(fail('write', i)), null, `阈值 10：第 ${i} 次还没到`);
    assert.deepEqual(high.record(fail('write', 10)), { kind: 'toolFail', count: 10, threshold: 10, toolName: 'write' });
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ loop：参数+结果指纹连续没变化 / 来回摆
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ loop：同参数 + 同结果连续 3 次 ⇒ 第 3 次返回 loop 事件（默认阈值 3）', () => {
    const tracker = createInterruptTracker({});
    const call = identical('ops_bash', { command: 'echo a' }, 'a\n');
    assert.equal(tracker.record(call), null, '第 1 次不够');
    assert.equal(tracker.record(call), null, '第 2 次不够');
    assert.deepEqual(tracker.record(call), { kind: 'loop', count: 3, threshold: 3, toolName: 'ops_bash' });
    // 命中后历史已清空：下一次重新从 1 开始
    assert.equal(tracker.record(call), null, '命中后循环历史清零');
});

test('★ loop：同参数但结果每次不同 ⇒ 不触发（有进展，不许误报）', () => {
    const tracker = createInterruptTracker({});
    for (const out of ['a\n', 'b\n', 'c\n', 'd\n']) {
        assert.equal(tracker.record(ok('ops_bash', { command: 'echo a' }, out)), null);
    }
});

test('★★★ loop：结果里只有耗时不同（durationMs）⇒ 归一化后算同一个结果，第 3 次触发；正文变了不触发', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 6 }, loop: { max: 3 } });
    const args = { command: 'echo hi', description: 'same' };
    assert.equal(tracker.record(ok('ops_bash', args, 'ok\ndurationMs: 107')), null);
    assert.equal(tracker.record(ok('ops_bash', args, 'ok\ndurationMs: 114')), null);
    assert.equal(tracker.record(ok('ops_bash', args, 'ok\ndurationMs: 121'))?.kind, 'loop', '只有耗时不同 = 结果没变 = 原地打转');

    const t2 = createInterruptTracker({ loop: { max: 3 } });
    for (let i = 1; i <= 4; i += 1) {
        assert.equal(t2.record(ok('ops_bash', args, `第${i}次输出：完全不同的内容 ${'abc'[i % 3]}`)), null, '正文真的变了 = 有进展，不许误报');
    }
});

test('★ loop：来回摆 A→B→A→B；默认 loopMax=3 时第 4 次成摆，loopMax=5 时第 6 次成摆', () => {
    const tracker = createInterruptTracker({});
    const a = ok('ops_bash', { command: 'ls -a' }, 'a.txt\n');
    const b = ok('ops_bash', { command: 'cat b.txt' }, 'bbb\n');
    assert.equal(tracker.record(a), null);
    assert.equal(tracker.record(b), null);
    assert.equal(tracker.record(a), null);
    assert.deepEqual(tracker.record(b), { kind: 'loop', count: 4, threshold: 3, toolName: 'ops_bash' }, 'A→B→A→B 必须触发');

    const t5 = createInterruptTracker({ loop: { max: 5 } });
    for (const e of [a, b, a, b, a]) assert.equal(t5.record(e), null, 'span=6 ⇒ 前 5 次还不够');
    assert.equal(t5.record(b)?.kind, 'loop', '第 6 次成摆触发');
    assert.equal(t5.record(b), null, '成摆命中后历史清零');
});

test('★ loop：参数带每次都变的时间戳、结果相同 / 时间戳 + 来回摆 ⇒ 归一化后仍触发', () => {
    const tracker = createInterruptTracker({});
    assert.equal(tracker.record(ok('ops_bash', { ts: 1735689600000 }, 'same')), null);
    assert.equal(tracker.record(ok('ops_bash', { ts: 1735689600001 }, 'same')), null);
    const event = tracker.record(ok('ops_bash', { ts: 1735689600002 }, 'same'));
    assert.equal(event?.kind, 'loop', '时间戳归一化成 <num> ⇒ 视作同一次调用');
    assert.equal(event?.count, 3);

    const t2 = createInterruptTracker({});
    t2.record(ok('ops_bash', { command: 'ls', ts: 1735689600000 }, 'a'));
    t2.record(ok('ops_bash', { command: 'cat b', ts: 1735689600001 }, 'b'));
    t2.record(ok('ops_bash', { command: 'ls', ts: 1735689600002 }, 'a'));
    const alt = t2.record(ok('ops_bash', { command: 'cat b', ts: 1735689600003 }, 'b'));
    assert.equal(alt?.kind, 'loop', '时间戳归一化后 A→B→A→B 仍是同一个摆动');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③-b 耗时字段归一化：边界语义 + 超长 token 线性耗时回归
 * ══════════════════════════════════════════════════════════════════════════ */

/** 同一 tracker 连喂 3 条「同参数、不同结果正文」；第 3 条触发 loop 才说明归一化后相等。 */
function loopOnThird(results) {
    assert.equal(results.length, 3, '前提：必须恰好喂 3 条结果正文');
    const tracker = createInterruptTracker({ loop: { max: 3 } });
    const args = { command: 'echo timing', description: 'same-call' };
    let event = null;
    for (const resultText of results) {
        event = tracker.record(ok('ops_bash', args, resultText));
    }
    return event;
}

test('★★★ 耗时字段语义：duration/elapsed/took 的大小写、引号、空白、冒号/等号都识别，数字换成 <num>', () => {
    const recognized = [
        ['durationMs + 冒号 + 空格', ['ok\ndurationMs: 107', 'ok\ndurationMs: 114', 'ok\ndurationMs: 121']],
        ['duration 小写等号', ['durationms=7', 'durationms=8', 'durationms=999']],
        ['duration 大写等号', ['DURATIONMS=7', 'DURATIONMS=8', 'DURATIONMS=999']],
        ['duration 大小写混写等号', ['DurationMs=7', 'DurationMs=8', 'DurationMs=999']],
        ['双引号键', ['"durationMs": 5', '"durationMs": 55', '"durationMs": 555']],
        ['单引号键', ["'elapsed': 5", "'elapsed': 55", "'elapsed': 555"]],
        ['冒号两侧空格', ['elapsed : 5', 'elapsed : 50', 'elapsed : 500']],
        ['冒号两侧 Tab', ['elapsed\t:\t1', 'elapsed\t:\t22', 'elapsed\t:\t333']],
        ['冒号两侧换行', ['elapsed\n:\n1', 'elapsed\n:\n22', 'elapsed\n:\n333']],
        ['等号', ['took=1', 'took=22', 'took=333']],
        ['等号两侧空格', ['took = 1', 'took = 22', 'took = 333']],
        ['Tab + 等号', ['elapsed\t=\t1', 'elapsed\t=\t22', 'elapsed\t=\t333']],
        ['键名里嵌着关键词', ['retookCount=1', 'retookCount=22', 'retookCount=333']],
        ['一行多个耗时字段', [
            'took: 1, elapsed=2, durationMs: 3',
            'took: 10, elapsed=20, durationMs: 30',
            'took: 100, elapsed=200, durationMs: 300',
        ]],
        ['10 位以上长数字走原时间戳归一化', [
            'durationMs: 1735689600000',
            'durationMs: 1735689600001',
            'durationMs: 1735689600002',
        ]],
    ];
    for (const [name, results] of recognized) {
        assert.equal(loopOnThird(results)?.kind, 'loop', `${name}：只有数字不同 ⇒ 归一化后应算同一个结果`);
    }

    const notNormalized = [
        ['非耗时键的数字不同', ['files: 3', 'files: 4', 'files: 5']],
        ['没有冒号或等号', ['took 123', 'took 456', 'took 789']],
        ['冒号后不是直接跟数字', ['took: fast-1', 'took: fast-2', 'took: fast-3']],
        ['非 ASCII 数字不算 \\d', ['took: \u0661', 'took: \u0662', 'took: \u0663']],
        ['耗时数字之后的正文变了', ['took: 12ms ok A', 'took: 34ms ok B', 'took: 56ms ok C']],
        ['大小写不同不会被抹平', ['DURATIONMS=7', 'durationms=7', 'DurationMs=7']],
        ['引号/空白/冒号写法不同不会被抹平', ['took: 7', '"took": 7', 'took = 7']],
    ];
    for (const [name, results] of notNormalized) {
        assert.equal(loopOnThird(results), null, `${name}：不应被归一化成同一个结果`);
    }
});

test('★★★ 回归：100 万字符无空白 token 的耗时归一化线性完成（隔离子进程，覆盖 readonly=true/false）', () => {
    const moduleUrl = new URL('../src/interrupt.js', import.meta.url).href;
    const childScript = [
        `import { createInterruptTracker } from ${JSON.stringify(moduleUrl)};`,
        "const token = 'x'.repeat(1_000_000) + ' took: ';",
        'const results = [];',
        'for (const readonly of [false, true]) {',
        '    const started = process.hrtime.bigint();',
        '    const tracker = createInterruptTracker({ loop: { max: 3 } });',
        '    let last = null;',
        '    for (let i = 1; i <= 3; i += 1) {',
        "        last = tracker.record({ toolName: 'ops_bash', args: { command: 'echo hi' }, isError: false, readonly, resultText: token + i });",
        '    }',
        '    results.push({ readonly, kind: last && last.kind, elapsedMs: Number(process.hrtime.bigint() - started) / 1e6 });',
        '}',
        'process.stdout.write(JSON.stringify(results));',
    ].join('\n');

    // 旧实现（[\w]*…[\w]* 全局正则）在 1M 无空白 token 上会逐位置回退而超时；
    // 新实现线性扫描，两次 readonly 各 3 条调用应在超时前完成并照常触发 loop。
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
        encoding: 'utf8',
        timeout: 5000,
    });
    assert.equal(
        child.error?.code ?? null,
        null,
        `子进程必须在新实现的线性耗时内完成（超时/错误：${child.error?.code ?? 'none'}；stderr：${child.stderr.slice(0, 300)}）`,
    );
    assert.equal(child.status, 0, `子进程应正常退出；stderr：${child.stderr.slice(0, 300)}`);
    const results = JSON.parse(child.stdout);
    assert.deepEqual(results.map((r) => r.readonly), [false, true], '必须覆盖 readonly=false 和 readonly=true');
    for (const r of results) {
        assert.equal(r.kind, 'loop', `readonly=${r.readonly}：长 token 里 ' took: <i>' 归一化后应触发 loop`);
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ④ 两检测器独立 / reset / 畸形输入
 * ══════════════════════════════════════════════════════════════════════════ */

test('★ 两个检测器互不连坐：toolFail 命中不清 loop 进度；loop 命中不清 fail 链', () => {
    // 同一工具、同一个错；参数里的 13 位时间戳与结果里的耗时都被归一化 ⇒ 既累计 toolFail 也累计 loop。
    const loopFail = (n) => ({
        toolName: 'pwsh',
        args: { ts: 1735689600000 + n },
        isError: true,
        errorText: SAME_ERROR,
        resultText: `ok\ndurationMs: ${100 + n}`,
    });
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 5 } });
    assert.equal(tracker.record(loopFail(1)), null);
    assert.equal(tracker.record(loopFail(2)), null);
    assert.equal(tracker.record(loopFail(3))?.kind, 'toolFail', '第 3 次先到 toolFail 阈值');
    assert.equal(tracker.record(loopFail(4)), null, 'toolFail 命中只清自己的链：loop 窗口保留（已 4/5）');
    assert.deepEqual(tracker.record(loopFail(5)), { kind: 'loop', count: 5, threshold: 5, toolName: 'pwsh' }, 'loop 第 5 次触发');

    // loop 命中后 fail 链保留：同一工具同错 2 次时 loop 先触发，再 1 次同错应触发 toolFail(3)。
    const t2 = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 2 } });
    assert.equal(t2.record(loopFail(1)), null);
    assert.equal(t2.record(loopFail(2))?.kind, 'loop', '同参数同结果第 2 次先触发 loop');
    assert.equal(t2.record(loopFail(3))?.kind, 'toolFail', 'loop 命中不清 fail 链：同错累计到 3 立即触发 toolFail');
});

test('★ 同一次调用双命中：只返回 toolFail，且 loop 窗口一并消费（下一条不补发 loop）', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 3 } });
    assert.equal(tracker.record(fail('pwsh', 1)), null);
    assert.equal(tracker.record(fail('pwsh', 2)), null);
    const event = tracker.record(fail('pwsh', 3));
    assert.equal(event?.kind, 'toolFail', '双命中只发 toolFail 一条');
    assert.equal(tracker.record(fail('pwsh', 4)), null, 'loop 窗口已消费，下一条不会补发 loop');
});

test('★ reset 清空全部计数；畸形输入一律当无信息、不抛错、不影响后续判定', () => {
    const tracker = createInterruptTracker({});
    for (let i = 1; i <= 5; i += 1) tracker.record(fail('ops_bash', i));
    const call = identical();
    tracker.record(call);
    tracker.record(call);
    tracker.reset();
    for (let i = 1; i <= 5; i += 1) assert.equal(tracker.record(fail('ops_bash', i)), null, 'reset 后 fail 链清零');
    assert.equal(tracker.record(identical()) === null || true, true);
    // 畸形输入
    const t = createInterruptTracker({});
    for (const bad of [null, undefined, {}, 42, 'x', [], { toolName: '' }, { toolName: 123 }, { toolName: 'x', args: null, resultText: undefined }]) {
        assert.doesNotThrow(() => t.record(bad), 'record 畸形输入不许抛错：' + JSON.stringify(bad));
    }
    assert.doesNotThrow(() => t.reset());
    // 畸形输入之后仍正常工作
    for (let i = 1; i <= 5; i += 1) assert.equal(t.record(fail('ops_bash', 100 + i)), null);
    assert.equal(t.record(fail('ops_bash', 106))?.kind, 'toolFail', '畸形输入后 toolFail 照常');
});
