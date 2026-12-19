/**
 * 工具连续失败（唯一计数器）的用例。
 *
 * ★ 历史：这里原来测的是已删除的独立失败计数器 `createFailCounter`（任意 isError 失败 6 次就拦、
 *   按会话 + 工具计数、TTL / 兜底桶 / clearSession）。2026-12-19 扩大修复后旧计数器整套退场，
 *   本文件按仓库规则迁移到**唯一还活着的计数器** —— 轮次控制的 toolFail 检测器
 *   （src/interrupt.js 的 createInterruptTracker，由 tools/pre-execute 统一判定与拦截）。
 *
 * 这里钉住：
 *   ① 旧计数器的导出 / 名称 / 调用点在 src 中零残留（不再存在第二套「任意失败累计」通道）；
 *   ② 只读工具白名单内容不变（goal_* 写账本工具不许进白名单）；
 *   ③ 默认阈值 6（DEFAULT_TOOL_FAIL_MAX），配置为 3 / 10 时按配置值生效，非法值回落默认；
 *   ④ 计数器按「会话实例 + 工具」隔离：两个会话实例、两个工具互不污染；
 *   ⑤ resetHitInterruptCounters 只清命中的那一个实例、其他实例与未知 kind 不动；
 *   ⑥ fail 链只用同工具同一个归一化报错累计（不同错断链从 1 起算）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    READONLY_TOOL_NAMES,
    resetHitInterruptCounters,
} from '../src/index.js';
import {
    DEFAULT_LOOP_MAX,
    DEFAULT_TOOL_FAIL_MAX,
    createInterruptTracker,
} from '../src/interrupt.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (name) => fs.readFileSync(path.join(HERE, '..', 'src', name), 'utf8');

const SAME_ERROR = 'EACCES: permission denied, open "C:/data/report.txt"';

/** 一次失败登记（参数每次不同 ⇒ 不喂循环检测）。 */
const failedCall = (toolName, n, errorText = SAME_ERROR) => ({
    toolName,
    args: { n },
    isError: true,
    errorText,
    resultText: `失败输出 #${n}`,
});

test('① 旧计数器整套退场：src 里旧导出 / 旧实现名字零残留', () => {
    const sources = ['index.js', 'interrupt.js', 'activity.js', 'idle-v2.js'].map((name) => [name, readSrc(name)]);
    const forbidden = [
        'createFailCounter',
        'FAIL_INTERRUPT_THRESHOLD',
        'FAIL_COUNTER_SESSION_TTL_MS',
        'FAIL_COUNTER_FALLBACK_SESSION',
        'formatFailInterruptDenial',
        'failCounter',
        'failInterruptDenial',
        'resultExitCodeOf',
        'resultValueIsCommand',
        'resultTextExitCodeOf',
    ];
    for (const [name, source] of sources) {
        for (const token of forbidden) {
            assert.equal(
                source.includes(token),
                false,
                `旧计数器 / 旧退出码猜失败的名字「${token}」不许再出现在 src/${name}（AGENTS.md §14：删机制连名字一起删）`,
            );
        }
    }
    // 旧拦截文案：旧计数器在漂移守卫里返回的旧标题不许再被生产（只允许作为「识别旧拒绝回执」的匹配模式留在 interrupt.js）。
    assert.equal(readSrc('index.js').includes('【连续失败拦截】'), false, 'src/index.js 不许再产生旧「【连续失败拦截】」文案');
    const interruptSource = readSrc('interrupt.js');
    const oldCopyLines = interruptSource.split(/\r?\n/).filter((line) => line.includes('【连续失败拦截】'));
    assert.equal(oldCopyLines.length, 1, '旧文案只能在 interrupt.js 的拒绝回执识别名单里出现一次（用于识别历史回执）');
    assert.match(oldCopyLines[0], /^\s*\/\^【连续失败拦截】\/,?\s*$/, '它必须只是 DENIAL_RECEIPT_PATTERNS 的匹配模式，不是产出文案');
});

test('② 只读工具白名单不变：只读工具在名单里，会写账本的 goal_* 工具不在名单里', () => {
    const required = [
        'read',
        'grep',
        'glob',
        'ops_grep',
        'ops_inspect_local_file',
        'ops_glob',
        'list_agents',
        'list_windows',
        'list_apps',
    ];
    for (const name of required) {
        assert.ok(READONLY_TOOL_NAMES.includes(name), `只读工具白名单里必须有 ${name}`);
    }
    for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask', 'write', 'edit', 'pwsh', 'ops_bash']) {
        assert.equal(
            READONLY_TOOL_NAMES.includes(name),
            false,
            `${name} 会改状态 / 不是只读工具，不许进只读白名单`,
        );
    }
    assert.equal(Object.isFrozen(READONLY_TOOL_NAMES), true, '白名单是冻结常量，运行时不许被改写');
});

test('③ 阈值：默认 toolFail=6 / loop=3；配置 3 或 10 按配置值生效；非法值回落默认', () => {
    assert.equal(DEFAULT_TOOL_FAIL_MAX, 6, '默认阈值必须是 6');
    assert.equal(DEFAULT_LOOP_MAX, 3, '循环默认阈值必须是 3');

    const low = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 3 } });
    for (let i = 1; i <= 3; i += 1) low.record(failedCall('write', i));
    const lowBlocked = low.judge({ toolName: 'write', args: { n: 90 } });
    assert.equal(lowBlocked?.kind, 'toolFail');
    assert.equal(lowBlocked?.count, 3, '配置 3 ⇒ 3 次同一个错之后拦，次数报 3');

    const high = createInterruptTracker({ toolFail: { max: 10 } });
    for (let i = 1; i <= 10; i += 1) high.record(failedCall('write', i));
    const highBlocked = high.judge({ toolName: 'write', args: { n: 91 } });
    assert.equal(highBlocked?.kind, 'toolFail');
    assert.equal(highBlocked?.count, 10, '配置 10 ⇒ 10 次同一个错之后拦，次数报 10');

    // 非法值（0 / 负数 / 非数字）回落默认 6，不拦在 5 次、也不永久不拦。
    for (const bad of [0, -2, 'abc', null]) {
        const fallback = createInterruptTracker({ toolFail: { max: bad } });
        for (let i = 1; i <= 5; i += 1) fallback.record(failedCall('write', i));
        assert.equal(fallback.judge({ toolName: 'write', args: { n: 1 } }), null, `max=${JSON.stringify(bad)} 回落默认 6：5 次不该拦`);
        fallback.record(failedCall('write', 6));
        assert.equal(fallback.judge({ toolName: 'write', args: { n: 2 } })?.kind, 'toolFail', `max=${JSON.stringify(bad)} 回落默认 6：第 6 次之后拦`);
    }
});

test('④ 会话隔离：两个会话各一份 tracker，同一工具同一个错分别累计、互不带走', () => {
    const sessionA = createInterruptTracker({});
    const sessionB = createInterruptTracker({});
    for (let i = 1; i <= 6; i += 1) sessionA.record(failedCall('pwsh', i));
    for (let i = 1; i <= 3; i += 1) sessionB.record(failedCall('pwsh', i));

    assert.equal(sessionA.judge({ toolName: 'pwsh', args: { n: 100 } })?.kind, 'toolFail', 'A 会话自己连续 6 次同一个错 ⇒ 拦 A');
    assert.equal(sessionA.judge({ toolName: 'pwsh', args: { n: 100 } })?.count, 6, 'A 的次数是真实的 6');
    assert.equal(sessionB.judge({ toolName: 'pwsh', args: { n: 100 } }), null, 'B 会话只有自己的 3 次 ⇒ 不被 A 的失败带上');
    // B 自己再失败 3 次 → 到 6 才拦 B；A 仍是 6。
    for (let i = 4; i <= 6; i += 1) sessionB.record(failedCall('pwsh', i));
    assert.equal(sessionB.judge({ toolName: 'pwsh', args: { n: 101 } })?.count, 6, 'B 会话自己攒到 6 次才拦');
    assert.equal(sessionA.judge({ toolName: 'pwsh', args: { n: 101 } })?.count, 6, 'B 的失败不改变 A 的计数');
});

test('⑤ resetHitInterruptCounters 只清命中的那一个实例：清 fail 不动 loop，清 loop 不动 fail，未知 kind / null 不清任何东西', () => {
    const config = { toolFail: { max: 6 }, loop: { max: 3 } };
    const fail = createInterruptTracker(config);
    const loop = createInterruptTracker(config);
    const recordBoth = (entry) => { fail.record(entry); loop.record(entry); };

    // 两个实例都喂出会命中的状态：toolFail 同一个错 6 次；loop 同一动作同结果 3 次。
    for (let i = 1; i <= 6; i += 1) recordBoth(failedCall('write', i));
    for (let i = 0; i < 3; i += 1) recordBoth({ toolName: 'read', args: { file_path: 'same.txt' }, isError: false, resultText: '同样的内容' });
    assert.equal(fail.judge({ toolName: 'write', args: { n: 999 } })?.kind, 'toolFail', '前提：fail 实例确实到阈值了');
    assert.equal(loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } })?.kind, 'loop', '前提：loop 实例确实到阈值了');

    // 未知 kind / 空参数：一个都不清。
    assert.equal(resetHitInterruptCounters({ fail, loop }, 'other'), '', '未知 kind 返回空串');
    assert.equal(resetHitInterruptCounters({ fail, loop }, ''), '', '空 kind 返回空串');
    assert.equal(resetHitInterruptCounters(null, 'toolFail'), '', 'null trackers 不抛错、返回空串');
    assert.equal(fail.judge({ toolName: 'write', args: { n: 999 } })?.kind, 'toolFail', '未知 kind 之后 fail 的累计仍在');
    assert.equal(loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } })?.kind, 'loop', '未知 kind 之后 loop 的窗口仍在');

    // 清 fail：只清 fail 的链，loop 的窗口原封不动。
    assert.equal(resetHitInterruptCounters({ fail, loop }, 'toolFail'), 'toolFail');
    assert.equal(fail.judge({ toolName: 'write', args: { n: 999 } }), null, 'fail 自己的链必须真的被清掉');
    assert.equal(loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } })?.kind, 'loop', '清 fail 不许把 loop 的窗口也清掉');

    // 清 loop：只清 loop，fail 不受影响（此时 fail 已被上面清过，重新喂满再看）。
    for (let i = 1; i <= 6; i += 1) fail.record(failedCall('write', 500 + i));
    assert.equal(resetHitInterruptCounters({ fail, loop }, 'loop'), 'loop');
    assert.equal(loop.judge({ toolName: 'read', args: { file_path: 'same.txt' } }), null, 'loop 自己的窗口必须真的被清掉');
    assert.equal(fail.judge({ toolName: 'write', args: { n: 999 } })?.kind, 'toolFail', '清 loop 不许把 fail 的累计也清掉');
});

test('⑥ 唯一计数口径：同工具同一个归一化报错累计；不同错断链从 1 起算', () => {
    const tracker = createInterruptTracker({});
    const errorA = 'EACCES: permission denied, open "C:/data/a.txt"';
    const errorB = 'ENOENT: no such file or directory, open "C:/data/b.txt"';
    // 5 次 A → 差一次；换成 B ⇒ A 的链断，B 只算 1。
    for (let i = 1; i <= 5; i += 1) tracker.record(failedCall('write', i, errorA));
    assert.equal(tracker.judge({ toolName: 'write', args: { n: 1000 } }), null, 'A 只有 5 次，不该拦');
    tracker.record(failedCall('write', 6, errorB));
    assert.equal(tracker.judge({ toolName: 'write', args: { n: 1001 } }), null, '换错之后旧链断掉、新错只有 1 次，不该拦');
    // 再连续 5 次 B（共 6 个 B）→ 才拦。
    for (let i = 2; i <= 6; i += 1) tracker.record(failedCall('write', 6 + i, errorB));
    const blocked = tracker.judge({ toolName: 'write', args: { n: 1002 } });
    assert.equal(blocked?.kind, 'toolFail', '同一个错 B 连续攒到 6 次才拦');
    assert.equal(blocked?.count, 6, '次数只算当前连续的 B，不把前面的 A 算进来');
});
