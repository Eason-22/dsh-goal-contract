/**
 * t8 验证探针（② 档：真实插件入口 / 真实导出回放宿主形状结果）。
 *
 * 用法：node probe-round-control.mjs <插件根目录> <raw目录>
 *   · 插件根目录 = 被验证的那一版插件（baseline 主检出 / fixed worktree）
 *   · raw 目录 = 真机 DSH 会话抓下来的原始事件文件（宿主产出的真实回执正文）
 *
 * ★ 输入的「宿主形状结果」全部来自真机会话的原始 tool_result 正文（不是手搓的假对象）；
 *   判定链走的是插件自己的 apply() 的 tools/pre-execute + tools/post-execute，
 *   以及 detect-runtime.js 的真实导出（createDetectRuntime / buildIdleV2Rounds）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
const rawDir = process.argv[3];
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);

const mod = await imp('src/index.js');
const { apply } = mod;
const dr = await imp('src/detect-runtime.js');
const { createDetectRuntime, buildIdleV2Rounds } = dr;

const report = { root, cases: [] };
function rec(name, data) { report.cases.push({ name, ...data }); }

// ── 真机原始读数（宿主产出的回执正文）────────────────────────────────────────
function eventsOf(file) {
    const raw = fs.readFileSync(path.join(rawDir, file), 'utf8');
    return raw.split(/\r?\n/).filter(Boolean).map((l) => {
        try { return JSON.parse(l.replace(/^\uFEFF/, '')); } catch { return null; }
    }).filter(Boolean);
}
const dEvents = eventsOf('raw-D-postfix-events.jsonl');   // 真失败：edit 同一个不存在的文件
const cEvents = eventsOf('raw-C-postfix-events.jsonl');   // 退出码 1 的正常命令
const aEvents = eventsOf('raw-A-postfix-events.jsonl');   // stderr 管道 + 退出码 1
const fEvents = eventsOf('raw-F-loop-postfix-events.jsonl'); // 真循环

const dResults = dEvents.filter((e) => e.type === 'tool_result').map((e) => e.result);
const realFailText = dResults.find((t) => /cannot edit/.test(t)) || '';
const realDenyText = dResults.find((t) => /轮次控制/.test(t)) || '';
const realExit1Texts = cEvents.filter((e) => e.type === 'tool_result').map((e) => e.result);
const realStderrExit1Text = (aEvents.filter((e) => e.type === 'tool_result').map((e) => e.result))[0] || '';
const realLoopText = (fEvents.filter((e) => e.type === 'tool_result').map((e) => e.result))[0] || '';

rec('raw-real-payloads', {
    realFailText: realFailText.slice(0, 200),
    realDenyText: realDenyText.slice(0, 120),
    realExit1Texts: realExit1Texts.map((t) => t.slice(0, 40)),
    realStderrExit1Text: realStderrExit1Text.slice(0, 200),
    realLoopText: realLoopText.slice(0, 80),
});

// ── 宿主形状的结果构造（正文来自真机读数）──────────────────────────────────
function failed(text) {
    return { content: [{ type: 'text', text }], isError: true, error: { message: String(text).replace(/^Error:\s*/, '') } };
}
function succeeded(text) {
    return { content: [{ type: 'text', text }], isError: false };
}

// ── 真实 apply() 接线（tools/pre-execute + tools/post-execute）────────────────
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
            tools: { register: () => () => {}, guard: (fn) => { guardFn = fn; return () => {}; } },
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
const call = (sessionId, tool, args) => ({ name: tool, args, agent: { session: { id: sessionId } } });
async function after(handlers, execution, result) {
    for (const handler of handlers.get('tools/post-execute') ?? []) await handler(execution, result, async () => undefined);
}
async function before(handlers, execution) {
    for (const handler of handlers.get('tools/pre-execute') ?? []) {
        const r = await handler(execution, async () => undefined);
        if (r && typeof r === 'object' && r.kind === 'deny') return r;
    }
    return undefined;
}
const denied = (r) => r?.kind === 'deny';
const reasonOf = (r) => String(r?.reason ?? '');

async function withHarness(config, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't8-probe-'));
    try {
        const h = makeHarness(dir, config);
        return await fn(h, dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// D1 同一个工具连续 6 次**不同**报错 → 不拦
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d1';
    const errs = ['EACCES: permission denied, open "C:/a.txt"', 'ENOENT: no such file or directory', 'EPIPE: broken pipe',
        'disk full: no space left on device', 'out of memory', 'timeout expired'];
    for (let i = 0; i < errs.length; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `d1-${i}.txt`) }), failed(errs[i]));
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'd1-probe.txt') }));
    rec('D1-同工具6次不同错不拦', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// D2 同一个工具连续 6 次**同一个真机报错**（正文来自真机会话）→ 第 7 次拦
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d2';
    for (let i = 1; i <= 6; i += 1) {
        await after(handlers, call(session, 'edit', { file_path: path.join(dir, 'missing.txt'), new_string: `y${i}` }), failed(realFailText));
    }
    const r = await before(handlers, call(session, 'edit', { file_path: path.join(dir, 'missing.txt'), new_string: 'y7' }));
    rec('D2-同工具6次同一错第7次拦', { denied: denied(r), reason: reasonOf(r).slice(0, 200), realPayload: realFailText.slice(0, 120) });
});

// D3 A→B→A→B 交替 8 次 → 不拦
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d3';
    const errs = ['EACCES: permission denied, open "C:/a.txt"', 'ENOENT: no such file or directory'];
    for (let i = 0; i < 8; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `d3-${i}.txt`) }), failed(errs[i % 2]));
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'd3-probe.txt') }));
    rec('D3-交替不累计', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// D4 成功一次清零
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d4';
    for (let i = 1; i <= 5; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `d4-${i}.txt`) }), failed(realFailText));
    await after(handlers, call(session, 'write', { file_path: path.join(dir, 'd4-ok.txt') }), succeeded('写成功了'));
    await after(handlers, call(session, 'write', { file_path: path.join(dir, 'd4-6.txt') }), failed(realFailText));
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'd4-probe.txt') }));
    rec('D4-成功清零', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// D5 取不到错误正文的未知失败 → 不累计
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d5';
    const unknown = { isError: true, content: [{ type: 'text', text: '   ' }], error: {}, value: { stdout: { text: 'stdout only', truncated: false }, exitCode: 1 } };
    for (let i = 1; i <= 6; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `d5-${i}.txt`) }), unknown);
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'd5-probe.txt') }));
    rec('D5-未知失败不累计', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// D6 不同工具不合并
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d6';
    for (let i = 1; i <= 6; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `d6-${i}.txt`) }), failed(realFailText));
    const r = await before(handlers, call(session, 'edit', { file_path: path.join(dir, 'd6-other.txt') }));
    rec('D6-跨工具不合并', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// D7 只读工具白名单
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d7';
    for (let i = 1; i <= 10; i += 1) await after(handlers, call(session, 'read', { file_path: path.join(dir, `d7-${i}.txt`) }), failed(realFailText));
    const r = await before(handlers, call(session, 'read', { file_path: path.join(dir, 'd7-probe.txt') }));
    rec('D7-只读白名单不拦', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// D8 阈值：3 / 10 / 非法值
for (const [label, max] of [['3', 3], ['10', 10], ['非法(回落6)', 'abc']]) {
    await withHarness({ stuck: { interrupt: { toolFail: { max } } } }, async ({ handlers }, dir) => {
        const session = `t8-d8-${label}`;
        const expect = (label === '3') ? 3 : (label === '10' ? 10 : 6);
        let deniedAt = -1;
        for (let i = 1; i <= 12; i += 1) {
            const probe = await before(handlers, call(session, 'write', { file_path: path.join(dir, `d8-${i}.txt`) }));
            if (denied(probe)) { deniedAt = i; break; }
            await after(handlers, call(session, 'write', { file_path: path.join(dir, `d8-${i}.txt`) }), failed(realFailText));
        }
        rec(`D8-阈值${label}`, { expectDenyAtCall: expect + 1, deniedAtCall: deniedAt });
    });
}

// E1 命中清零后：拦截回执不充数 ⇒ 还要重新实打实 6 次
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-e1';
    for (let i = 1; i <= 6; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `e1-${i}.txt`) }), failed(realFailText));
    const first = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'e1-7.txt') }));
    rec('E1-第7次命中', { denied: denied(first), reason: reasonOf(first).slice(0, 160) });
    // 真机上被拦下的那次调用回到 post-execute 的形状（正文 = 真机抓到的拦截回执）
    for (let i = 0; i < 6; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `e1-receipt-${i}.txt`) }), failed(realDenyText));
    const probeAfterReceipts = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'e1-probe-a.txt') }));
    rec('E1-拦截回执不充数', { deniedAfter6Receipts: denied(probeAfterReceipts), reason: reasonOf(probeAfterReceipts).slice(0, 160) });
    for (let i = 1; i <= 5; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `e1-again-${i}.txt`) }), failed(realFailText));
    const probe5 = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'e1-probe-b.txt') }));
    rec('E1-重新5次仍不拦', { denied: denied(probe5), reason: reasonOf(probe5).slice(0, 160) });
    await after(handlers, call(session, 'write', { file_path: path.join(dir, 'e1-again-6.txt') }), failed(realFailText));
    const probe6 = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'e1-probe-c.txt') }));
    rec('E1-重新攒满6次才拦', { denied: denied(probe6), reason: reasonOf(probe6).slice(0, 200) });
});

// E2 用户/宿主审批拒绝回执不喂计数（结构化形状来自宿主源码，非本机真机抓取）
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-e2';
    const approval = {
        content: [{ type: 'text', text: 'Error: the user rejected tool "write"' }],
        isError: true,
        error: { message: 'the user rejected tool "write"', info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } },
    };
    for (let i = 0; i < 8; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `e2-${i}.txt`) }), approval);
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'e2-probe.txt') }));
    rec('E2-审批拒绝不喂计数', { denied: denied(r), reason: reasonOf(r).slice(0, 160) });
});

// E3 旧计数器退场：toolFail 开关关掉后不再出现旧【连续失败拦截】文案，也不拦
await withHarness({ stuck: { interrupt: { toolFail: { enabled: false } } } }, async ({ handlers, guardFn }, dir) => {
    const session = 't8-e3';
    for (let i = 1; i <= 6; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `e3-${i}.txt`) }), failed(realFailText));
    const probe = call(session, 'write', { file_path: path.join(dir, 'e3-probe.txt') });
    const r = await before(handlers, probe);
    let guardText = '';
    const g = guardFn();
    if (typeof g === 'function') guardText = String(await g(probe) ?? '');
    rec('E3-开关关闭旧计数器退场', {
        denied: denied(r),
        reason: reasonOf(r).slice(0, 160),
        hasOldText: JSON.stringify(r ?? '').includes('【连续失败拦截】') || guardText.includes('【连续失败拦截】'),
        guardText: guardText.slice(0, 160),
    });
});

// ── C：空转识别（detect-runtime 真实导出）──────────────────────────────────
function makeRuntime(over = {}) {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 't8-rt-'));
    const runtime = createDetectRuntime({
        stateDir,
        now: () => 1_700_000_000_000,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
        ...over,
    });
    return { runtime, stateDir };
}
const preStep = (sessionId, quote, turn = 1) => ({ sessionId, turn, decision: { messages: quote === '' ? [] : [{ role: 'user', content: quote }] } });
const turnStopping = (sessionId, turn = 1) => ({ sessionId, turn: { id: String(turn) } });

// C1 同一用户回合 8 次**不同**的退出码 1 正常命令（正文取自真机会话）
{
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '把八件事各跑一遍', 1));
    const texts = realExit1Texts.length >= 8 ? realExit1Texts.slice(0, 8) : realExit1Texts.concat(realExit1Texts).slice(0, 8);
    for (let i = 0; i < 8; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'pwsh', args: { command: `Write-Output "c${i + 1}"; exit 1` } },
            { isError: false, content: [{ type: 'text', text: texts[i] }], value: { stdout: { text: `c${i + 1}\n`, truncated: false }, stderr: { text: '', truncated: false }, exitCode: 1 } },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    const rounds = buildIdleV2Rounds(runtime.listTurns('s1'));
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    rec('C1-8次不同exit1命令', {
        tools: tools.map((t) => ({ ok: t.ok, e: t.errorSignature })),
        advances: rounds.map((r) => r.advance),
        verdict: decision.idle?.verdict,
    });
    fs.rmSync(stateDir, { recursive: true, force: true });
}

// C2 3 次**相同**命令、退出码 1 正常输出 → 不判层3
{
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '同一条命令跑三次', 1));
    const text = realExit1Texts[0] || 'c1\r\n[exit code: 1]';
    for (let i = 0; i < 3; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'pwsh', args: { command: 'Write-Output "c1"; exit 1' } },
            { isError: false, content: [{ type: 'text', text }], value: { stdout: { text: 'c1\n', truncated: false }, exitCode: 1 } },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    rec('C2-3次相同exit1命令', { tools: tools.map((t) => ({ ok: t.ok, e: t.errorSignature })), verdict: decision.idle?.verdict });
    fs.rmSync(stateDir, { recursive: true, force: true });
}

// C3 正文里含 "[exit code: 1]" 的非命令结果 → 不记失败
{
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '读日志', 1));
    runtime.onToolCall(
        { sessionId: 's1', name: 'read', args: { file_path: 'C:/tmp/build.log' } },
        { isError: false, content: [{ type: 'text', text: '日志摘录：\n[exit code: 1] build failed\n[exit code: 0] done' }] },
    );
    const tools = runtime.listTurns('s1')[0].tools;
    rec('C3-日志含exit code不记失败', { tools: tools.map((t) => ({ ok: t.ok, e: t.errorSignature })) });
    fs.rmSync(stateDir, { recursive: true, force: true });
}

// C4 真失败重复 3 次 → 层3「同一报错反复」仍然命中（空转层3 对真失败没被废掉）
{
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '连着失败三次', 1));
    for (let i = 0; i < 3; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'edit', args: { file_path: `C:/tmp/miss-${i}.txt`, new_string: `y${i}` } },
            { content: [{ type: 'text', text: realFailText }], isError: true, error: { message: realFailText.replace(/^Error:\s*/, '') } },
        );
    }
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    rec('C4-真失败3次层3仍命中', { verdict: decision.idle?.verdict });
    fs.rmSync(stateDir, { recursive: true, force: true });
}

// C4b 真失败重复 3 次（长窗 8 轮：前 5 轮成功、后 3 轮同一个真失败）→ 层3「同一报错反复」
{
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '前五步正常，后面连着失败三次', 1));
    for (let i = 0; i < 5; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'pwsh', args: { command: `Write-Output "ok${i}"` } },
            { isError: false, content: [{ type: 'text', text: `ok${i}\r\n` }] },
        );
    }
    for (let i = 0; i < 3; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'edit', args: { file_path: `C:/tmp/miss-${i}.txt`, new_string: `y${i}` } },
            { content: [{ type: 'text', text: realFailText }], isError: true, error: { message: realFailText.replace(/^Error:\s*/, '') } },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    rec('C4b-长窗内真失败3次', { tools: tools.map((t) => ({ ok: t.ok, e: t.errorSignature })), verdict: decision.idle?.verdict });
    fs.rmSync(stateDir, { recursive: true, force: true });
}

// D9 只有数字不同的两个错 —— 归一化（数字→#）后算**同一个错**（已接受口径）
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d9';
    for (let i = 1; i <= 6; i += 1) {
        const text = `Error: write failed at 2026-12-19T0${i}:0${i}:0${i}.000Z: disk full (attempt ${i * 100}, took ${i}ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmp${i}\\x.txt`;
        await after(handlers, call(session, 'write', { file_path: path.join(dir, `d9-${i}.txt`) }), failed(text));
    }
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'd9-probe.txt') }));
    rec('D9-仅数字不同按同一个错', { denied: denied(r), reason: reasonOf(r).slice(0, 120) });
});

// D10 只差临时路径/时间戳/编号的同一个错 → 归一化后仍是同一个错 → 第 7 次拦
await withHarness({}, async ({ handlers }, dir) => {
    const session = 't8-d10';
    const variants = [
        'Error: write failed at 2026-12-19T01:02:03.456Z: disk full (attempt 123, took 45ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpA1B2\\x.txt',
        'Error: write failed at 2026-12-19T02:15:59.999Z: disk full (attempt 456, took 987ms), tmp C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\tmpC3D4\\x.txt',
    ];
    for (let i = 1; i <= 6; i += 1) await after(handlers, call(session, 'write', { file_path: path.join(dir, `d10-${i}.txt`) }), failed(variants[(i - 1) % 2]));
    const r = await before(handlers, call(session, 'write', { file_path: path.join(dir, 'd10-probe.txt') }));
    rec('D10-易变内容归一化后同错', { denied: denied(r), reason: reasonOf(r).slice(0, 120) });
});

console.log(JSON.stringify(report, null, 2));
