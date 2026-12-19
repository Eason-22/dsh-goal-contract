/**
 * 工具连续失败（唯一通道）的**真实接线**行为用例 —— 2026-12-19 扩大修复后按新契约重写。
 *
 * ★ 历史：这里原来测的是已删除的第二套失败计数器接线（tools/result 计数 + 漂移守卫
 *   用旧「【连续失败拦截】」文案拦截）。旧通道已整体删除；现在唯一的通道是
 *   `tools/post-execute` 记录 → `tools/pre-execute` 的轮次控制检测器判定 → deny + 真停轮，
 *   受 `stuck.interrupt.toolFail.enabled` 开关管理。本文件不再 import 任何已删导出。
 *
 * 走**真的 apply()**（假 ctx 只给最小面：tools.register/guard、事件表），从真实钩子读写读数：
 *   ① 同工具连续 6 次同一个错 → pre-execute 真 deny（新文案、真实次数 6）；被拦后自身清零、下一次放行；
 *   ② 5 次失败 + 1 次成功 + 1 次失败 → 不拦；清零后再攒满 6 次仍拦；
 *   ③ 同一个工具连续 6 次不同错 → 不拦；A→B→A→B 交替 8 次 → 不拦；
 *   ④ 报错里时间/临时路径/耗时/编号不同 → 归一化后仍是同一个错，连续 6 次仍拦；
 *   ⑤ 被拒绝 / 被拦下的回执**不喂失败计数**（既不累计也不清零已有链）；命中清零后拒绝回执不能再充数，
 *      下一次仍要实打实重新攒满 6 次真实失败；
 *   ⑥ 退出码非 0 且有正常输出的命令（isError:false）连续 6 次不触发 toolFail；普通工具正文带
 *      `[exit code: 1]` 也不算失败；真正宿主失败（isError:true）仍会被拦截；
 *   ⑦ 只读工具 read 连续失败 10 次 → toolFail 不拦（白名单生效）；
 *   ⑧ 旧计数器退场：toolFail 开关关掉后连续 6 次真实失败不再出现旧「【连续失败拦截】」文案，也不被它拦。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    READONLY_TOOL_NAMES,
    apply,
    interruptDenyText,
} from '../src/index.js';

/**
 * 造一个能挂 handler 的假 ctx（与 interrupt-wiring 同一套写法）。
 * @param {string} stateDir 插件状态目录。
 * @param {object} config 追加的插件配置。
 */
function makeHarness(stateDir, config = {}) {
    const handlers = new Map();
    let guardFn = null;
    const stuck = { ...(config.stuck ?? {}) };
    const interrupt = {
        toolFail: { enabled: true },
        loop: { enabled: true },
        textRepeat: { enabled: false },
        ...(stuck.interrupt ?? {}),
    };
    const merged = { ...config, stuck: { ...stuck, interrupt } };
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: () => null,
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: {
                register: () => () => {},
                guard: (fn) => { guardFn = fn; return () => {}; },
            },
            webServer: { register: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
            return () => {};
        },
    }, { stateDir, ...merged });
    return { handlers, guardFn: () => guardFn };
}

/** 一次工具执行的宿主形状（会话 id 走 agent.session.id）。 */
function call(sessionId, tool, args) {
    return { name: tool, args, agent: { session: { id: sessionId } } };
}

/**
 * 跑一次 post-execute（工具刚跑完）。
 * @param {Map<string, Function[]>} handlers 收集到的 handler。
 * @param {object} execution 这次调用。
 * @param {object} result 这次调用的结果。
 */
async function after(handlers, execution, result) {
    const list = handlers.get('tools/post-execute') ?? [];
    assert.ok(list.length > 0, 'tools/post-execute 必须挂上了（没挂 = 根本记不到调用）');
    for (const handler of list) await handler(execution, result, async () => undefined);
}

/**
 * 跑一次 pre-execute（工具还没跑）；按瀑布语义取第一个明确的 deny。
 * @param {Map<string, Function[]>} handlers 收集到的 handler。
 * @param {object} execution 这次调用。
 */
async function before(handlers, execution) {
    const list = handlers.get('tools/pre-execute') ?? [];
    assert.ok(list.length > 0, 'tools/pre-execute 必须挂上了（没挂 = 拦不住）');
    for (const handler of list) {
        const result = await handler(execution, async () => undefined);
        if (result && typeof result === 'object' && result.kind === 'deny') return result;
    }
    return undefined;
}

/** 跑一次 tools/result（成功/失败记录钩子），返回各 handler 的返回值。 */
async function onToolResult(handlers, execution, result) {
    const list = handlers.get('tools/result') ?? [];
    const out = [];
    for (const handler of list) out.push(await handler(execution, result));
    return out;
}

/** 「被轮次控制的强制打断拦下了吗」——只认这一条闸。 */
function interruptedBy(result) {
    return result?.kind === 'deny' && String(result?.reason ?? '').includes('轮次控制 · 已拦截这一步');
}

/** 断言这次 pre-execute 没有命中轮次控制强制打断（返回 undefined 或别的闸都不算命中它）。 */
function assertNotInterrupted(result, label) {
    assert.equal(interruptedBy(result), false, `${label}（实际返回：${JSON.stringify(result)}）`);
}

/** 同一个错：默认报错正文（易变内容测试另给 variants）。 */
const SAME_FAILURE = 'EACCES: permission denied, open "C:/data/out.txt"';

/** 失败结果（宿主形状：{content, isError, error}）。默认是同一个错。 */
function failed(message = SAME_FAILURE) {
    return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
        error: { message },
    };
}

/** 成功结果（宿主形状：{content, isError}）。 */
function succeeded(text = 'ok') {
    return { content: [{ type: 'text', text }], isError: false };
}

/** 宿主命令结果真实形状：退出码非 0 但 isError:false（只报告、不抛错）。 */
function commandResult(exitCode) {
    const stdout = exitCode === 0 ? 'all good\n' : 'boom\n';
    return {
        isError: false,
        content: [{ type: 'text', text: `${stdout}[exit code: ${exitCode}]\n` }],
        value: {
            status: exitCode === 0 ? 'completed' : 'failed',
            stdout: { text: stdout, truncated: false },
            stderr: { text: '', truncated: false },
            exitCode,
        },
        meta: { opsShell: { exitCode } },
    };
}

/** 本插件自己的拦截拒绝回执（重放：命中后被拦下的调用回到 post-execute 的形状）。 */
function pluginRejection(kind = 'toolFail') {
    const message = interruptDenyText({ kind, count: kind === 'toolFail' ? 6 : 3 });
    return { content: [{ type: 'text', text: message }], isError: true, error: { message } };
}

/** 宿主审批不通过的结构化拒绝回执。 */
function approvalRejection() {
    const message = 'the user rejected tool call write';
    return {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
        error: { message, info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } },
    };
}

/** 不同非命令写工具的参数（每次都不同，隔离循环检测）。 */
const uniqueWrite = (dir, tag) => ({ file_path: path.join(dir, `f-${tag}.txt`) });

test('★★★ 接线 ①：同一工具连续 6 次同一个错 → pre-execute 真返回 deny（新文案、真实次数 6）；被拦后清零放行', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-6-'));
    try {
        const { handlers } = makeHarness(dir);
        const session = 'wire-toolfail-6';
        // ★ 参数每次不同（隔离循环检测）；报错正文是同一个错（才能累计）。
        for (let i = 1; i <= 5; i += 1) {
            await after(handlers, call(session, 'write', uniqueWrite(dir, `six-${i}`)), failed());
            assertNotInterrupted(await before(handlers, call(session, 'write', uniqueWrite(dir, `probe-${i}`))), `第 ${i} 次失败还没到阈值`);
        }
        await after(handlers, call(session, 'write', uniqueWrite(dir, 'six-6')), failed());
        const result = await before(handlers, call(session, 'write', uniqueWrite(dir, 'six-7')));
        assert.equal(result?.kind, 'deny', '同一个错连续 6 次之后必须被拦');
        assert.ok(interruptedBy(result), '拒绝理由必须带「轮次控制 · 已拦截这一步」');
        assert.ok(String(result.reason).includes('同一工具连续 6 次报同一个错'), '理由必须是新口径文案：' + result.reason);
        assert.ok(!String(result.reason).includes('同一工具连续失败 6 次'), '旧「连续失败 6 次」措辞不许再出现');
        assert.ok(!JSON.stringify(result).includes('【连续失败拦截】'), '不许再出现旧计数器文案');

        // 被拦后只清命中的 fail 那一个 → 下一次调用放行（不会永久锁死）。
        assertNotInterrupted(await before(handlers, call(session, 'write', uniqueWrite(dir, 'after-deny'))), '被拦后计数已清零，下一次应放行');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ②：5 次失败 + 成功 1 次 + 失败 1 次（全走真实入口）→ 不拦；清零后再攒满 6 次仍会拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-reset-'));
    try {
        const { handlers } = makeHarness(dir);
        const session = 'wire-toolfail-reset';
        for (let i = 1; i <= 5; i += 1) await after(handlers, call(session, 'write', uniqueWrite(dir, `r-${i}`)), failed());
        assertNotInterrupted(await before(handlers, call(session, 'write', uniqueWrite(dir, 'r-probe1'))), '5 次失败还没到阈值');

        await after(handlers, call(session, 'write', uniqueWrite(dir, 'r-ok')), succeeded('写成功了'));
        await after(handlers, call(session, 'write', uniqueWrite(dir, 'r-6')), failed());
        assertNotInterrupted(await before(handlers, call(session, 'write', uniqueWrite(dir, 'r-probe2'))), '5 失败 + 1 成功 + 1 失败 ⇒ 成功清零后只算 1 次，不拦');

        for (let i = 7; i <= 11; i += 1) await after(handlers, call(session, 'write', uniqueWrite(dir, `r-${i}`)), failed());
        const denial = await before(handlers, call(session, 'write', uniqueWrite(dir, 'r-probe3')));
        assert.equal(denial?.kind, 'deny', '清零后再攒到 6 次仍要拦（闸没被废掉）');
        assert.ok(interruptedBy(denial));
        assert.ok(String(denial.reason).includes('同一工具连续 6 次报同一个错'), '真实次数 6：' + denial.reason);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ③：同一工具连续 6 次不同错 → 不拦；A→B→A→B 交替 8 次 → 不拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-diff-'));
    try {
        const { handlers } = makeHarness(dir);
        const errors = [
            'EACCES: permission denied, open "C:/secret.txt"',
            'ENOENT: no such file or directory',
            'EPIPE: broken pipe',
            'disk full: no space left on device',
            'out of memory',
            'timeout expired',
        ];
        const session = 'wire-toolfail-diff';
        for (let i = 0; i < errors.length; i += 1) {
            await after(handlers, call(session, 'write', uniqueWrite(dir, `diff-${i}`)), failed(errors[i]));
        }
        assertNotInterrupted(await before(handlers, call(session, 'write', uniqueWrite(dir, 'diff-probe'))), '6 次不同错断链、每次都从 1 起算 ⇒ 不应被同错连续这条拦');

        const altSession = 'wire-toolfail-alt';
        for (let i = 0; i < 8; i += 1) {
            await after(handlers, call(altSession, 'write', uniqueWrite(dir, `alt-${i}`)), failed(errors[i % 2]));
        }
        assertNotInterrupted(await before(handlers, call(altSession, 'write', uniqueWrite(dir, 'alt-probe'))), 'A→B→A→B 交替 8 次不由同错连续这条拦');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ④：报错里时间 / 临时路径 / 耗时 / 编号不同 → 仍是同一个错，连续 6 次仍拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-norm-'));
    try {
        const { handlers } = makeHarness(dir);
        const session = 'wire-toolfail-norm';
        const variants = [
            'Error: write failed at 2026-12-19T01:02:03.456Z: disk full (attempt 123, took 45ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpA1B2\\x.txt',
            'Error: write failed at 2026-12-19T02:15:59.999Z: disk full (attempt 456, took 987ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpC3D4\\x.txt',
            'Error: write failed at 2026-12-19T03:44:10.001Z: disk full (attempt 7, took 3ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpE5F6\\x.txt',
        ];
        for (let i = 1; i <= 6; i += 1) {
            await after(handlers, call(session, 'write', uniqueWrite(dir, `norm-${i}`)), failed(variants[(i - 1) % variants.length]));
        }
        const result = await before(handlers, call(session, 'write', uniqueWrite(dir, 'norm-probe')));
        assert.equal(result?.kind, 'deny', '易变信息归一化后仍是同一个错，第 6 次之后必须拦');
        assert.ok(String(result.reason).includes('同一工具连续 6 次报同一个错'), '真实次数 6：' + result.reason);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ⑤：拒绝 / 拦截回执不喂失败计数、不打断已有链；命中清零后拒绝回执不能充数', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-reject-'));
    try {
        const { handlers } = makeHarness(dir);

        // A) 只有拒绝回执：本插件拦截回执 + 宿主审批拒绝，各 6 条，共 12 条 → 不该累计。
        const rejectOnly = 'wire-toolfail-reject-only';
        for (let i = 0; i < 6; i += 1) {
            await after(handlers, call(rejectOnly, 'write', uniqueWrite(dir, `ro-plugin-${i}`)), pluginRejection());
        }
        for (let i = 0; i < 6; i += 1) {
            await after(handlers, call(rejectOnly, 'write', uniqueWrite(dir, `ro-approval-${i}`)), approvalRejection());
        }
        assertNotInterrupted(await before(handlers, call(rejectOnly, 'write', uniqueWrite(dir, 'ro-probe'))), '12 条拒绝回执都不该喂失败计数');

        // B) 5 次真失败 + 1 条拒绝回执（不清链、不加数）+ 第 6 次真失败 → 才拦。
        const chainSession = 'wire-toolfail-reject-chain';
        for (let i = 1; i <= 5; i += 1) await after(handlers, call(chainSession, 'write', uniqueWrite(dir, `chain-${i}`)), failed());
        await after(handlers, call(chainSession, 'write', uniqueWrite(dir, 'chain-reject')), pluginRejection());
        assertNotInterrupted(await before(handlers, call(chainSession, 'write', uniqueWrite(dir, 'chain-probe1'))), '拒绝回执不应把 5 次真失败顶到 6 次');
        await after(handlers, call(chainSession, 'write', uniqueWrite(dir, 'chain-6')), failed());
        const chainDeny = await before(handlers, call(chainSession, 'write', uniqueWrite(dir, 'chain-probe2')));
        assert.equal(chainDeny?.kind, 'deny', '拒绝回执不打断已有链：第 6 次真失败到了就该拦');
        assert.ok(String(chainDeny.reason).includes('同一工具连续 6 次报同一个错'), '计数是真实失败 6 次（不含拒绝回执）：' + chainDeny.reason);

        // C) 命中清零后再来一批拒绝回执 → 不能暗中加 1；之后必须重新实打实攒满 6 次真失败。
        //    （上面 chainDeny 已经命中并清零了这个会话的 fail 链。）
        for (let i = 0; i < 6; i += 1) {
            const kind = i % 2 === 0 ? 'toolFail' : 'loop';
            await after(handlers, call(chainSession, 'write', uniqueWrite(dir, `post-reset-reject-${i}`)), i % 2 === 0 ? pluginRejection(kind) : approvalRejection());
            assertNotInterrupted(await before(handlers, call(chainSession, 'write', uniqueWrite(dir, `post-reset-probe-${i}`))), `命中清零后第 ${i + 1} 条拒绝回执不能重建计数`);
        }
        for (let i = 1; i <= 5; i += 1) {
            await after(handlers, call(chainSession, 'write', uniqueWrite(dir, `reload-${i}`)), failed());
        }
        assertNotInterrupted(await before(handlers, call(chainSession, 'write', uniqueWrite(dir, 'reload-probe5'))), '拒绝回执没有暗中充数：重新真实失败 5 次仍不该拦');
        await after(handlers, call(chainSession, 'write', uniqueWrite(dir, 'reload-6')), failed());
        const reloadDeny = await before(handlers, call(chainSession, 'write', uniqueWrite(dir, 'reload-probe6')));
        assert.equal(reloadDeny?.kind, 'deny', '必须重新实打实攒满 6 次真实失败才拦');
        assert.ok(String(reloadDeny.reason).includes('同一工具连续 6 次报同一个错'), '计数是重新攒出的真实 6 次：' + reloadDeny.reason);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ⑤b：取不到错误正文的未知失败（空白结构化 content 块、只有 value.stdout）连续 6 次 → 不累计不拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-unknown-'));
    try {
        const { handlers } = makeHarness(dir);
        const session = 'wire-toolfail-unknown';
        // 宿主报 isError:true，但可见 content 是空白文本块、error 为空、stdout 只在 value 里 —— 取不到报错正文。
        const unknownResult = {
            isError: true,
            content: [{ type: 'text', text: '   ' }],
            error: {},
            value: { stdout: { text: 'stdout belongs to value, not the error body', truncated: false }, exitCode: 1 },
        };
        for (let i = 1; i <= 6; i += 1) {
            await after(handlers, call(session, 'write', uniqueWrite(dir, `unknown-${i}`)), unknownResult);
        }
        assertNotInterrupted(
            await before(handlers, call(session, 'write', uniqueWrite(dir, 'unknown-probe'))),
            '★ 未知失败（取不到报错正文）不延续不累计：6 次空白正文失败也不该触发 toolFail',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ⑥：退出码非 0 但 isError:false 的正常命令连续 6 次不触发 toolFail；真正宿主失败仍被拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-exit-'));
    try {
        const { handlers } = makeHarness(dir);
        const session = 'wire-toolfail-exit';
        const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
        for (let i = 0; i < 6; i += 1) {
            await after(handlers, call(session, 'pwsh', { command: `Write-Output "${words[i]}"` }), commandResult(1));
        }
        assertNotInterrupted(await before(handlers, call(session, 'pwsh', { command: 'Write-Output "after-six"' })), '★ 6 次退出码 1 且有正常输出的命令不触发 toolFail');
        // 对照：同样 pwsh，真正 isError:true 的同一个错连续 6 次仍会被拦。
        for (let i = 0; i < 6; i += 1) {
            await after(handlers, call(session, 'pwsh', { command: `Write-Output "${words[i]}" --real-fail` }), failed());
        }
        const realDeny = await before(handlers, call(session, 'pwsh', { command: 'Write-Output "real-fail-probe"' }));
        assert.equal(realDeny?.kind, 'deny', '真正宿主失败（isError:true）同一个错连续 6 次仍会被拦');
        assert.ok(String(realDeny.reason).includes('同一工具连续 6 次报同一个错'), '新文案 + 真实次数：' + realDeny.reason);

        // 普通非命令工具：isError:false 但正文有 `[exit code: 1]` 行（如读到日志）→ 不算失败。
        const logSession = 'wire-toolfail-logtext';
        const logResult = {
            isError: false,
            content: [{ type: 'text', text: '日志摘录：\n[exit code: 1] build failed\n[exit code: 0] done' }],
        };
        for (let i = 0; i < 6; i += 1) {
            await after(handlers, call(logSession, 'write', uniqueWrite(dir, `log-${i}`)), logResult);
            const outputs = await onToolResult(handlers, call(logSession, 'write', uniqueWrite(dir, `log2-${i}`)), logResult);
            assert.ok(Array.isArray(outputs), 'tools/result 钩子可调用');
        }
        assertNotInterrupted(await before(handlers, call(logSession, 'write', uniqueWrite(dir, 'log-probe'))), '正文里的 [exit code: 1] 不算失败，6 次也不触发 toolFail');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ⑦：只读工具 read 连续 10 次同一个错 → toolFail 不拦（白名单生效）；对照写工具仍拦', async () => {
    assert.ok(READONLY_TOOL_NAMES.includes('read'), 'read 在只读白名单里');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-ro-'));
    try {
        const { handlers } = makeHarness(dir);
        const session = 'wire-toolfail-ro';
        const names = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
        for (let i = 0; i < 10; i += 1) {
            // ★ 每次参数都不同（隔离循环检测）；同一个错 10 次仍不被 toolFail 拦。
            await after(handlers, call(session, 'read', { file_path: path.join(dir, `missing-${names[i]}.txt`) }), failed('ENOENT: no such file or directory'));
        }
        assertNotInterrupted(await before(handlers, call(session, 'read', { file_path: path.join(dir, 'missing-kilo.txt') })), '只读工具 read 失败 10 次也不被 toolFail 拦');

        // 对照组：同一会话的写工具同一个错 6 次会被拦（证明闸确实在工作，不是恒放行）。
        for (let i = 0; i < 6; i += 1) {
            await after(handlers, call(session, 'write', uniqueWrite(dir, `ctrl-${names[i]}`)), failed());
        }
        const control = await before(handlers, call(session, 'write', uniqueWrite(dir, 'ctrl-probe')));
        assert.equal(control?.kind, 'deny', '对照组：写工具同一个错连续 6 次仍要被拦');
        assert.ok(String(control.reason).includes('同一工具连续 6 次报同一个错'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 接线 ⑧：旧计数器退场 —— toolFail 开关关掉后连续 6 次真实失败不出现旧「【连续失败拦截】」文案，也不被它拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-round-fail-off-'));
    try {
        const { handlers, guardFn } = makeHarness(dir, { stuck: { interrupt: { toolFail: { enabled: false } } } });
        const session = 'wire-toolfail-off';
        for (let i = 1; i <= 6; i += 1) {
            await after(handlers, call(session, 'write', uniqueWrite(dir, `off-${i}`)), failed());
        }
        const probe = call(session, 'write', uniqueWrite(dir, 'off-probe'));
        const result = await before(handlers, probe);
        assertNotInterrupted(result, 'toolFail 开关关掉后连续 6 次真实失败不该被轮次控制拦');
        assert.ok(!JSON.stringify(result ?? '').includes('【连续失败拦截】'), '不许出现旧计数器文案');

        // 漂移守卫里也不再挂第二套失败拦截（旧通道已删）。
        const guard = guardFn();
        if (typeof guard === 'function') {
            const guardResult = await guard(probe);
            assert.ok(!String(guardResult ?? '').includes('【连续失败拦截】'), 'guard 不许再返回旧失败计数器文案：' + JSON.stringify(guardResult));
            assert.notEqual(guardResult, interruptDenyText({ kind: 'toolFail', count: 6 }), 'guard 不许冒充轮次控制拒绝文案');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
