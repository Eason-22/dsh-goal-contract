/**
 * 2026-12-19 失败判定扩大修复 · 补充正反契约用例。
 *
 * 覆盖前几份文件没单独钉住的几块：
 *   ① 报错正文按**确定性位置**取（result.error → 可见 content → meta，不读 value JSON、不按关键词猜行）；
 *   ② stableErrorSignature / idleV2ErrorSignature：整条归一化不截断；stdout / 时间 / 路径 / UUID / 耗时不同
 *      仍是同一个错；前 100 字符相同、后面不同的两个错必须不同；空 / 只有信封 ⇒ 空签名（不再 e-0-0）；
 *   ③ applyToolResult 空正文失败：ok=false，但 errorSignature 与 resultFingerprint 都为空（未知不参与同错比较）；
 *   ④ 拒绝 / 拦截回执识别：宿主结构化身份（ApprovalError / APPROVAL_* / ABORTED*）与插件拒绝文案；
 *      普通 EACCES permission denied 仍是真失败；isError:false 的结果一律不是拒绝回执也不是失败；
 *   ⑤ idleV2WriteLanded 只认 isError:true；退出码 / 正文关键词不再单独判没落盘（已确认的已知代价）；
 *   ⑥ 用户可见文案与设置行 / 横幅 / dist 产物：同一个错的语义，旧「工具连续失败」「原地报错」不残留。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    applyToolResult,
    createTurnActivity,
    isErrorResult,
    stableErrorSignature,
    toolErrorTextOf,
} from '../src/activity.js';
import {
    idleV2ErrorSignature,
    idleV2WriteLanded,
} from '../src/idle-v2.js';
import {
    buildToolFailInterruptRecord,
    interruptDenyText,
    interruptResultErrorText,
    interruptResultIsError,
    interruptResultIsRejection,
} from '../src/index.js';
import {
    INTERRUPT_TITLES,
    STUCK_INTERRUPT_KINDS,
} from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readRepo = (...parts) => fs.readFileSync(path.join(HERE, '..', ...parts), 'utf8');

/* ══════════════════════════════════════════════════════════════════════════
 * ① 报错正文：确定性位置口径
 * ══════════════════════════════════════════════════════════════════════════ */

test('① toolErrorTextOf：结构化 error 载荷优先（去 Error: 信封），不读 value.stdout / exitCode', () => {
    const result = {
        isError: true,
        content: [{ type: 'text', text: 'stdout line that differs every run\nError: EACCES: permission denied' }],
        error: { message: 'Error: EACCES: permission denied, open "C:/secret.txt"' },
        value: { stdout: { text: 'IGNORED-VALUE-STDOUT' }, exitCode: 1 },
        meta: { opsShell: { exitCode: 1 } },
    };
    assert.equal(toolErrorTextOf(result), 'EACCES: permission denied, open "C:/secret.txt"', '优先 error.message，并剥掉一层 Error: 信封');
    assert.ok(!toolErrorTextOf(result).includes('IGNORED-VALUE-STDOUT'), '不拼 value 里的 stdout JSON');

    const contentOnly = {
        isError: true,
        content: [{ type: 'text', text: 'Error: disk full: no space left on device' }],
        value: { stdout: { text: 'IGNORED-VALUE-STDOUT' } },
    };
    assert.equal(toolErrorTextOf(contentOnly), 'disk full: no space left on device', '没有 error 载荷时取可见 content');

    const contentObject = {
        isError: true,
        content: { message: '对象里的错误消息' },
    };
    assert.equal(toolErrorTextOf(contentObject), '对象里的错误消息', 'content 是对象时按固定字段顺序取 message');

    const metaOnly = {
        isError: true,
        content: [],
        meta: { message: 'Error: meta 里的失败原因' },
    };
    assert.equal(toolErrorTextOf(metaOnly), 'meta 里的失败原因', 'content 取不到再取 meta，同样去信封');
});

test('① toolErrorTextOf：空正文 / 只有信封 / 空结果 ⇒ 空串（绝不产生 e-0-0 共用签名）', () => {
    const empties = [
        null,
        undefined,
        'not-an-object',
        {},
        { isError: true },
        { isError: true, content: [], error: null },
        { isError: true, content: [{ type: 'text', text: '   ' }] },
        { isError: true, content: [{ type: 'text', text: 'Error:   ' }] },
        { isError: true, content: [], error: '', value: { stdout: { text: 'value 里只有 stdout，不能当报错正文' } } },
        { isError: true, error: { message: '   ' }, meta: {} },
    ];
    for (const result of empties) {
        assert.equal(toolErrorTextOf(result), '', `取不到报错正文：${JSON.stringify(result)}`);
    }
    assert.equal(stableErrorSignature(''), '', '空正文 ⇒ 空签名（不是 e-0-0）');
    assert.equal(stableErrorSignature('   '), '', '纯空白 ⇒ 空签名');
    assert.equal(stableErrorSignature('Error:   '), '', '只有 Error: 信封 ⇒ 空签名');
});

test('① 两个层取同一份真实宿主形状的报错正文：interruptResultErrorText 与 toolErrorTextOf 一致', () => {
    const result = {
        isError: true,
        content: [{ type: 'text', text: 'Error: EACCES: permission denied, open "C:/secret.txt"' }],
        error: { message: 'EACCES: permission denied, open "C:/secret.txt"' },
    };
    assert.equal(interruptResultErrorText(result), toolErrorTextOf(result), '同一个真实宿主失败形状在轮次控制与活动采集取到同一份报错正文');
});

test('① 两层统一取值顺序：error 载荷 → content → meta；content 与 error 同时存在且文字不同时两层取到同一份、签名一致', () => {
    const divergent = {
        isError: true,
        content: [{ type: 'text', text: 'outer context line (stdout-like)' }],
        error: { message: 'inner message: EACCES permission denied' },
        meta: { message: 'meta fallback' },
    };
    assert.equal(toolErrorTextOf(divergent), 'inner message: EACCES permission denied', '活动采集层：结构化 error 载荷优先');
    assert.equal(interruptResultErrorText(divergent), 'inner message: EACCES permission denied', '轮次控制层：同一顺序，error 载荷优先（不再取 content）');
    assert.equal(
        stableErrorSignature(toolErrorTextOf(divergent)),
        stableErrorSignature(interruptResultErrorText(divergent)),
        '同一次失败在两层得到同一个归一化报错签名（不会层层各签各的）',
    );

    const visibleOnly = {
        isError: true,
        content: [{ type: 'text', text: 'Error: visible content failure' }],
        meta: { message: 'meta fallback' },
    };
    assert.equal(toolErrorTextOf(visibleOnly), 'visible content failure', '没有 error 载荷时 content 优先于 meta');
    assert.equal(interruptResultErrorText(visibleOnly), 'visible content failure', '轮次控制层同样 content 优先于 meta');

    const metaOnly = {
        isError: true,
        content: [{ type: 'text', text: '   ' }],
        error: {},
        meta: { message: 'Error: meta failure only' },
    };
    assert.equal(toolErrorTextOf(metaOnly), 'meta failure only', '空白 content 块跳过，落到 meta 可见文本');
    assert.equal(interruptResultErrorText(metaOnly), 'meta failure only', '轮次控制层同样跳过空白 content 块取 meta');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ② 报错签名：整条归一化、不截断、空正文不产签名
 * ══════════════════════════════════════════════════════════════════════════ */

test('② stableErrorSignature：同一个错在两次运行里 stdout / 时间 / 路径 / UUID / 耗时不同 ⇒ 签名相同', () => {
    const sigA = stableErrorSignature('EACCES: permission denied, open "C:/Temp/run-A/out.txt" at 2026-12-19T01:02:03.456Z uuid 123e4567-e89b-12d3-a456-426614174000 after 45ms attempt 123');
    const sigB = stableErrorSignature('EACCES: permission denied, open "C:/Temp/run-B/out.txt" at 2026-12-19T09:55:10.001Z uuid 987e6543-e21b-34d5-b678-426614174999 after 987ms attempt 456');
    assert.ok(sigA.startsWith('e-'), '签名形如 e-…');
    assert.equal(sigA, sigB, '易变内容全被归一化 ⇒ 同一个错同一个签名');

    // 通过 applyToolResult 走真实入口：结构化 error.message 相同、content stdout 不同 ⇒ 报错签名相同。
    const make = (stdout) => {
        const turn = createTurnActivity({ sessionId: 's1', turnId: 't', at: 1 });
        applyToolResult(turn, {
            tool: 'write',
            args: { file_path: 'out.txt' },
            isError: true,
            result: {
                isError: true,
                content: [{ type: 'text', text: `${stdout}\nError: EACCES: permission denied, open "C:/Temp/run-z/out.txt"` }],
                error: { message: 'EACCES: permission denied, open "C:/Temp/run-z/out.txt"' },
                value: { stdout: { text: stdout }, exitCode: 1 },
            },
            at: 2,
        });
        return turn.tools[0];
    };
    const first = make('stdout run one: 111 lines');
    const second = make('stdout run two: completely different output');
    assert.equal(first.ok, false, '真实失败仍 ok=false');
    assert.equal(first.errorSignature, second.errorSignature, 'stdout / value 不同不影响报错正文的签名');
    assert.ok(first.errorSignature.startsWith('e-'), '失败有归一化报错签名');
});

test('② stableErrorSignature / idleV2ErrorSignature：前 100 字符相同、后面不同的两个错必须得到不同签名（不截断）', () => {
    const prefix = 'Error: upstream rejected the request because the payload validation failed for field alpha beta gamma delta epsilon zeta eta theta ';
    const longA = `${prefix}${'x'.repeat(80)} -> first cause: duplicate sequence id 11111`;
    const longB = `${prefix}${'x'.repeat(80)} -> second cause: missing required header 22222`;
    assert.ok(prefix.length > 100, '前提：公共前缀已经超过旧的 100 字符截断线');
    const sigA = stableErrorSignature(longA);
    const sigB = stableErrorSignature(longB);
    assert.ok(sigA.startsWith('e-') && sigB.startsWith('e-'));
    assert.notEqual(sigA, sigB, '归一化后整条哈希：后面不同就是不同的错，不许撞成同一个签名');

    const idleA = idleV2ErrorSignature({ text: longA, isError: true });
    const idleB = idleV2ErrorSignature({ text: longB, isError: true });
    assert.ok(idleA.length > 100, '报错签名不再固定截断到 100 字符');
    assert.notEqual(idleA, idleB, 'idleV2ErrorSignature 同样整条归一化、不截断');
});

test('② idleV2ErrorSignature：只认 isError === true；空正文返回空串；时间/数字归一化后同错相同', () => {
    const looksLikeError = 'Error: [exit code: 1] 失败 拒绝 denied not allowed unknown tool 未知工具';
    assert.equal(idleV2ErrorSignature({ text: looksLikeError, isError: false }), '', 'isError:false ⇒ 正文再像报错也返回空串');
    assert.equal(idleV2ErrorSignature({ text: looksLikeError }), '', '缺 isError ⇒ 空串');
    assert.equal(idleV2ErrorSignature({ text: 'anything', isError: 'true' }), '', '非布尔 true ⇒ 空串');
    assert.equal(idleV2ErrorSignature({ text: '', isError: true }), '', '空正文 ⇒ 空串');
    assert.equal(idleV2ErrorSignature({ text: '   \n\t ', isError: true }), '', '纯空白 ⇒ 空串');

    const a = idleV2ErrorSignature({ text: 'ETIMEDOUT after 30000 ms connecting to 10.0.0.1 at 2026-12-19T01:02:03Z', isError: true });
    const b = idleV2ErrorSignature({ text: 'ETIMEDOUT after 45000 ms connecting to 10.0.0.2 at 2026-12-19T09:55:10Z', isError: true });
    assert.notEqual(a, '');
    assert.equal(a, b, '时间 / 数字 / 地址归一化后仍是同一个错');
    assert.notEqual(
        idleV2ErrorSignature({ text: 'EPIPE: broken pipe', isError: true }),
        idleV2ErrorSignature({ text: 'ENOENT: no such file or directory', isError: true }),
        '不同的错 ⇒ 不同的归一化签名',
    );
});

/* ══════════════════════════════════════════════════════════════════════════
 * ③ applyToolResult：空正文失败是「未知」—— ok=false 但不产生签名 / 结果指纹
 * ══════════════════════════════════════════════════════════════════════════ */

test('③ 空正文的宿主失败：ok=false、errorSignature 与 resultFingerprint 都为空（层3/轮次控制按未知兜底）', () => {
    const shapes = [
        { isError: true, content: [], value: { stdout: { text: 'only stdout in value' }, exitCode: 1 } },
        { isError: true, content: [{ type: 'text', text: '   ' }] },
        { isError: true, content: [{ type: 'text', text: 'Error:   ' }] },
        { isError: true, error: {}, meta: {} },
    ];
    for (const result of shapes) {
        assert.equal(isErrorResult(result), true, '前提：宿主明确报告失败');
        const turn = createTurnActivity({ sessionId: 's1', turnId: 'empty', at: 1 });
        applyToolResult(turn, {
            tool: 'write',
            args: { file_path: 'x.txt' },
            isError: true,
            result,
            at: 2,
        });
        const entry = turn.tools[0];
        assert.equal(entry.ok, false, '仍是失败（ok=false）');
        assert.equal(entry.errorSignature, '', '取不到报错正文 ⇒ 不产生签名（不共用 e-0-0）');
        assert.equal(entry.resultFingerprint, '', '失败且无报错正文时结果指纹也置空（防接线层兜底成报错 token）');
    }
});

test('③ 对照：有报错正文的宿主失败仍有非空报错签名与结果指纹；成功结果没有报错签名', () => {
    const failed = createTurnActivity({ sessionId: 's1', turnId: 'f', at: 1 });
    applyToolResult(failed, {
        tool: 'write',
        args: { file_path: 'x.txt' },
        isError: true,
        result: { isError: true, content: [{ type: 'text', text: 'Error: disk full' }] },
        at: 2,
    });
    assert.equal(failed.tools[0].ok, false);
    assert.ok(failed.tools[0].errorSignature.startsWith('e-'));
    assert.ok(failed.tools[0].resultFingerprint.startsWith('r-'));

    const succeeded = createTurnActivity({ sessionId: 's1', turnId: 's', at: 1 });
    applyToolResult(succeeded, {
        tool: 'pwsh',
        args: { command: 'exit 1 but wrote output' },
        isError: false,
        result: { isError: false, content: [{ type: 'text', text: 'all good\n[exit code: 1]\n' }], meta: { opsShell: { exitCode: 1 } } },
        at: 2,
    });
    assert.equal(succeeded.tools[0].ok, true);
    assert.equal(succeeded.tools[0].errorSignature, '');
    assert.ok(succeeded.tools[0].resultFingerprint.startsWith('r-'));
});

/* ══════════════════════════════════════════════════════════════════════════
 * ④ 拒绝回执的结构化身份
 * ══════════════════════════════════════════════════════════════════════════ */

test('④ interruptResultIsRejection：宿主结构化身份（ApprovalError / APPROVAL_* / ABORTED*）与插件拒绝文案都算拒绝', () => {
    const structured = [
        ['ApprovalError name', { name: 'ApprovalError' }],
        ['APPROVAL_REJECTED', { name: 'ToolError', code: 'APPROVAL_REJECTED' }],
        ['APPROVAL_CANCELLED', { name: 'ToolError', code: 'APPROVAL_CANCELLED' }],
        ['APPROVAL_UNAVAILABLE', { name: 'ToolError', code: 'APPROVAL_UNAVAILABLE' }],
        ['ABORTED', { name: 'ToolError', code: 'ABORTED' }],
        ['ABORTED_BEFORE_DISPATCH', { name: 'ToolError', code: 'ABORTED_BEFORE_DISPATCH' }],
    ];
    for (const [label, info] of structured) {
        const result = { isError: true, content: [{ type: 'text', text: 'Error: generic failure text' }], error: { message: 'generic failure text', info } };
        assert.equal(interruptResultIsError(result), true, `${label}：宿主报 isError:true`);
        assert.equal(interruptResultIsRejection(result), true, `${label}：识别为拒绝 / 被拦下的回执`);
    }

    const textReceipts = [
        interruptDenyText({ kind: 'toolFail', count: 6 }),
        `Error: ${interruptDenyText({ kind: 'loop', count: 3 })}`,
        '【连续失败拦截】write 已连续失败 6 次（旧计数器回执，仍按拒绝识别）',
        '【目标契约守卫】这次操作被拦下：这个会话还没有目标契约。',
        'Error: the user rejected tool call write',
    ];
    for (const text of textReceipts) {
        const result = { isError: true, content: [{ type: 'text', text }], error: { message: text } };
        assert.equal(interruptResultIsRejection(result), true, '文本拒绝回执：' + text.slice(0, 40));
    }
});

test('④ 反证：普通真实失败不被误判为拒绝回执；isError:false 的结果一律不是失败 / 拒绝', () => {
    const realFailures = [
        'EACCES: permission denied, open "C:/secret.txt"',
        'EPERM: operation not permitted',
        'write failed: disk full',
        'Error: 拒绝访问：EACCES permission denied', // 泛词「拒绝」不在已知拒绝标题名单内 → 按普通真失败（残留边界，不拿泛词猜）
    ];
    for (const message of realFailures) {
        const result = { isError: true, content: [{ type: 'text', text: `Error: ${message}` }], error: { message } };
        assert.equal(interruptResultIsError(result), true, '是真失败：' + message);
        assert.equal(interruptResultIsRejection(result), false, '不是能明确辨认的拒绝回执：' + message);
    }

    for (const result of [
        { isError: false, content: [{ type: 'text', text: interruptDenyText({ kind: 'toolFail', count: 6 }) }] },
        { isError: false, error: { message: 'the user rejected tool call write', info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } } },
        { content: [{ type: 'text', text: '【目标契约守卫】被拦下' }] },
    ]) {
        assert.equal(interruptResultIsError(result) && interruptResultIsRejection(result), false, 'isError 不是 true ⇒ 既不失败也不是拒绝回执');
    }
});

/* ══════════════════════════════════════════════════════════════════════════
 * ⑤ idleV2WriteLanded：只认 isError === true
 * ══════════════════════════════════════════════════════════════════════════ */

test('⑤ idleV2WriteLanded：只认 isError===true；退出码 / 拒绝字样 / denied 等正文不再单独判「没落盘」', () => {
    const write = { callId: 'c1' };
    const landed = (text) => idleV2WriteLanded(write, [{ callId: 'c1', isError: false, text }]);
    assert.equal(landed('[exit code: 1]\ncommand printed this but host reported success'), true, '退出码非 0 但 isError:false ⇒ 算落盘');
    assert.equal(landed('ok'), true);
    assert.equal(landed('拒绝 被拦 not allowed denied 未获准 守卫'), true, '正文关键词不再影响落地判定（只认宿主 isError）');
    assert.equal(idleV2WriteLanded(write, [{ callId: 'c1', isError: true, text: 'ok' }]), false, 'isError:true ⇒ 没落盘');
    assert.equal(idleV2WriteLanded(write, []), true, '找不到对应结果 ⇒ 沿用原口径（不据此判没落盘）');
    assert.equal(idleV2WriteLanded(write, [{ callId: 'other', isError: true, text: 'boom' }]), true, '别的 callId 的失败不算这次写入没落盘');
});

/* ══════════════════════════════════════════════════════════════════════════
 * ⑥ 用户可见文案 / 设置行 / 横幅 / dist 产物
 * ══════════════════════════════════════════════════════════════════════════ */

test('⑥ 设置行 / 拦截横幅：同一个错的语义、真实计数、阈值范围与键名不变；旧标题清零', () => {
    const toolFail = STUCK_INTERRUPT_KINDS.find((one) => one.kind === 'toolFail');
    assert.ok(toolFail, 'STUCK_INTERRUPT_KINDS 里必须有 toolFail');
    assert.equal(toolFail.label, '工具连续报同一个错', '设置项标题与最终行为同口径');
    assert.equal(toolFail.desc, '同一个工具连续报同一个错，出现这么多次', '设置项说明说明是同一个错');
    assert.equal(toolFail.kind, 'toolFail', '键名不变');
    assert.deepEqual([toolFail.min, toolFail.limit, toolFail.max], [3, 10, 6], '可选范围与默认值不变（最小 3 / 最大 10 / 默认 6）');
    assert.equal(toolFail.options, undefined, 'toolFail 仍走连续区间，不改成离散档位');

    assert.equal(INTERRUPT_TITLES['tool-fail-interrupted'], '⚠️ 已强制打断：同一个工具连续报同一个错');
    assert.equal(INTERRUPT_TITLES['loop-interrupted'], '⚠️ 已强制打断：原地打转');
    assert.equal(INTERRUPT_TITLES['text-repeat-interrupted'], '⚠️ 已强制打断：输出连续重复');

    // 轮次控制拒绝文案：真实计数 + 同一个错语义；loop 行未改。
    const deny6 = interruptDenyText({ kind: 'toolFail', count: 6 });
    assert.ok(deny6.startsWith('【轮次控制 · 已拦截这一步】\n原因：同一工具连续 6 次报同一个错\n'), 'toolFail 原因行用真实计数 6：' + deny6.slice(0, 80));
    const deny3 = interruptDenyText({ kind: 'toolFail', count: 3 });
    assert.ok(deny3.includes('原因：同一工具连续 3 次报同一个错'), '次数来自判定结果而非写死 6');
    assert.ok(!deny6.includes('同一工具连续失败'), '不再用容易误导为任意失败累计的旧措辞');
    const loop3 = interruptDenyText({ kind: 'loop', count: 3 });
    assert.ok(loop3.includes('原因：同一动作连续 3 次没有新输出'), 'loop 文案逐字未改');

    const record = buildToolFailInterruptRecord({ toolName: 'write', count: 6 });
    assert.ok(record.content.startsWith('同一个工具连续报同一个错被拦截：连续 6 次（工具「write」）。'), '异常提醒写真实次数与工具名：' + record.content);
    assert.ok(record.evidence.includes('同一个工具连续 6 次报同一个错（配置阈值），工具「write」'), '证据说明写同一个错与阈值');
    assert.ok(!JSON.stringify(record).includes('【连续失败拦截】'), '不再产出旧计数器文案');
});

test('⑥ client 源码与 dist 产物同步：新标题 / 新说明都在，旧「工具连续失败」「原地报错」清零', () => {
    const clientSrc = readRepo('src', 'client.js');
    const distSrc = readRepo('dist', 'client.js');
    for (const [label, text] of [['src/client.js', clientSrc], ['dist/client.js', distSrc]]) {
        assert.ok(text.includes("label: '工具连续报同一个错'"), `${label} 的设置行标题是新口径`);
        assert.ok(text.includes('同一个工具连续报同一个错，出现这么多次'), `${label} 的设置行说明是新口径`);
        assert.ok(text.includes('⚠️ 已强制打断：同一个工具连续报同一个错'), `${label} 的拦截横幅是新口径`);
        assert.equal(text.includes('工具连续失败'), false, `${label} 里不许再有旧设置行 / 旧横幅措辞「工具连续失败」`);
        assert.equal(text.includes('同一个工具原地报错'), false, `${label} 里不许再有旧说明「同一个工具原地报错」`);
        assert.equal(text.includes('同一个工具连续失败'), false, `${label} 里不许再有旧横幅「同一个工具连续失败」`);
    }
});
