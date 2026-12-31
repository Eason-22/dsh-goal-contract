/**
 * Issue #9 回归：idle-v2 临时路径归一化线性化（idleV2NormalizeVolatile）。
 *
 * ★ 背景：原实现用全局正则（非空白 token 内匹配 temp / Temp）做整 token 替换。遇到**没有** temp / Temp
 *   子串的百万字符无空白 token 时，正则引擎会从每个起始位置做 [^\s]* 的贪婪试探再回溯，
 *   总步数 O(n²)，单次归一化就能把事件循环卡死（WSL 托管 Web 测试实例卡死的根因之一）。
 *   修复后按 \S+ 切 token 单趟扫描；本文件钉住三件事：
 *   ① 行为等价：与旧正则实现的输出逐字对照（大小写、Unicode 空白、独立 /tmp/ 规则、
 *      200 字符指纹截断、完整报错签名不截断），并沿 idleV2ResultFingerprint /
 *      idleV2ErrorSignature / stableResultFingerprint / stableErrorSignature / applyToolResult
 *      五条路径逐一核对；
 *   ② 性能回归：100 万字符无空白 token 的五条路径都在**隔离子进程**里跑，父进程设超时 ——
 *      旧实现会在这里超时，新实现毫秒级返回；
 *   ③ 实现守卫：src/idle-v2.js 里不再出现旧的 [Tt]emp 全局正则，确实改成了 \S+ token 扫描。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { idleV2ErrorSignature, idleV2ResultFingerprint } from '../src/idle-v2.js';
import {
    applyToolResult,
    createTurnActivity,
    fingerprintText,
    stableErrorSignature,
    stableResultFingerprint,
} from '../src/activity.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const IDLE_V2_URL = pathToFileURL(path.join(ROOT, 'src', 'idle-v2.js')).href;
const ACTIVITY_URL = pathToFileURL(path.join(ROOT, 'src', 'activity.js')).href;

// ── 旧实现（参照物，只在小输入上用）──────────────────────────────────────
// 与修复前 idleV2NormalizeVolatile 逐字一致的归一化口径：仅作行为对照，不参与大输入。
const LEGACY_TEMP_TOKEN = new RegExp('[^\\s]*[Tt]emp[^\\s]*', 'g');

function legacyNormalizeVolatile(text) {
    let s = String(text ?? '');
    s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, '<time>');
    s = s.replace(/0x[0-9a-fA-F]+/g, '<addr>');
    s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');
    s = s.replace(LEGACY_TEMP_TOKEN, '<tmp>');
    s = s.replace(/\/tmp\/[^\s]*/g, '<tmp>');
    s = s.replace(/\d+/g, '#');
    return s.replace(/\s+/g, ' ').trim();
}

function legacyResultFingerprint(text) {
    return legacyNormalizeVolatile(text).slice(0, 200);
}

function legacyErrorSignature(result) {
    if (result?.isError !== true) return '';
    const text = String(result?.text ?? '').trim();
    if (text === '') return '';
    return legacyNormalizeVolatile(text);
}

function legacyStableResultFingerprint(text) {
    return fingerprintText(legacyResultFingerprint(text), 'r');
}

function legacyStableErrorSignature(text) {
    const raw = String(text ?? '').replace(/^\s*error\s*[:：]\s*/i, '').trim();
    const normalized = legacyNormalizeVolatile(raw);
    if (normalized === '') return '';
    return fingerprintText(normalized, 'e');
}

// ── 语义对照样本 ───────────────────────────────────────────────────────────
// 每条都夹带一类容易改漂的口径：大小写、Unicode 空白、独立 /tmp/、数字、截断边界。
const SEMANTIC_CASES = [
    ['普通文本原样', 'hello world'],
    ['小写 temp：整个 token 换成 <tmp>', 'open /var/folders/x/temp/out.log now'],
    ['首字母大写 Temp：整个 token 换成 <tmp>', 'see C:/Users/me/AppData/Local/Temp/report.txt done'],
    ['全大写 TEMP 不命中（原口径只认 temp / Temp）', 'warn TEMP dir /var/TMP/file STAYS'],
    ['混合大小写 teMP / tEmp 不命中', 'keep teMP and tEmp tokens'],
    ['token 内任意位置含 temp / Temp 都整 token 替换', 'x-temp-y aTempB ttemp headTempTail'],
    ['替换结果 <tmp> 与已有字面量互不干扰', 'a tempfile b <tmp> c <TEMP>'],
    ['Unicode 空白（NBSP / 全角空格 / 行分隔 / 窄 NBSP）分段', 'a\u00a0tempfile\u3000b\u2028Temp-x\u202fend'],
    ['Unicode 空白不进 token：全角空格两侧各自判断', '前缀\u3000temp后缀\u00a0无临时路径'],
    ['独立 /tmp/ 规则：token 内从 /tmp/ 起到 token 尾替换', 'path=/tmp/a/b.txt tail pre/tmp/c/d /tmp/'],
    ['/tmp 不带尾斜杠、/tmpfoo、大写 /TMP/ 都不命中', '/tmp /tmpfoo /TMP/x y/tmp/z'],
    ['数字→# 与临时路径优先级（temp token 先整体替换）', 'temp123 /tmp/file-456 789'],
    ['时间 / 地址 / UUID / 数字组合', 'at 2026-12-19T01:02:03.456Z addr 0xDEADbeef id 123e4567-e89b-12d3-a456-426614174000 n=42'],
    ['/tmp/ 下带 Temp 的路径：temp 规则先命中', '/tmp/Temp/abc/def'],
    ['首尾空白 + 各类空白折叠', '  a \t\n tempX \r\n b  '],
    ['200 字符截断边界：临时路径落在截断前', 'x'.repeat(150) + ' tempfile ' + 'y'.repeat(100) + ' tail'],
    ['超过 200 字符的长无空白 token（小输入）', 'z'.repeat(260)],
    ['空白之后接长 token 再截断', ' '.repeat(30) + 'z'.repeat(240)],
    ['只有空白', ' \t\r\n\u3000 '],
    ['空串', ''],
];

// ── 隔离运行 helper ────────────────────────────────────────────────────────

function runIsolated(label, lines) {
    const script = [
        "import assert from 'node:assert/strict';",
        `import { idleV2ErrorSignature, idleV2ResultFingerprint } from ${JSON.stringify(IDLE_V2_URL)};`,
        `import { applyToolResult, createTurnActivity, fingerprintText, stableErrorSignature, stableResultFingerprint } from ${JSON.stringify(ACTIVITY_URL)};`,
        ...lines,
        "process.stdout.write('ISOLATED_OK');",
    ].join('\n');
    const startedAt = Date.now();
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 20_000,
        maxBuffer: 4 * 1024 * 1024,
    });
    const elapsedMs = Date.now() - startedAt;
    const detail = [
        `isolation child failed: ${label} (elapsedMs=${elapsedMs})`,
        `status=${res.status} signal=${res.signal}`,
        res.error ? `error=${res.error.code || res.error.message}` : '',
        res.stderr ? `stderr=${res.stderr}` : '',
        res.stdout ? `stdout=${res.stdout.slice(0, 500)}` : '',
    ].filter(Boolean).join('\n');
    assert.equal(res.error ?? null, null, detail);
    assert.equal(res.status, 0, detail);
    assert.match(res.stdout ?? '', /ISOLATED_OK/, detail);
    return { elapsedMs };
}

// ── ① 实现守卫 ────────────────────────────────────────────────────────────

test('★ Issue #9 守卫：src/idle-v2.js 不再含可回溯的 temp 全局正则，临时路径改为 \\S+ token 线性扫描', () => {
    const src = readFileSync(path.join(ROOT, 'src', 'idle-v2.js'), 'utf8');
    assert.equal(src.includes('[Tt]emp'), false, '旧的 [Tt]emp 全局正则必须已从 src/idle-v2.js 移除（含注释）');
    assert.equal(src.includes('[^\\s]*[Tt]emp'), false, '不能残留任何可回溯的临时路径 token 正则');
    assert.ok(src.includes('/\\S+/g'), '临时路径归一化必须按 \\S+ 切 token 做线性扫描');
    assert.ok(
        src.includes("token.includes('temp') || token.includes('Temp') ? '<tmp>' : token"),
        'token 规则保持大小写口径：只认 temp 与首字母大写的 Temp',
    );
});

// ── ② 语义对照：内核两个导出 ───────────────────────────────────────────────

test('★ 语义对照：idleV2ResultFingerprint / idleV2ErrorSignature 与旧实现逐字一致（含 200 截断与完整签名）', () => {
    for (const [name, sample] of SEMANTIC_CASES) {
        assert.equal(
            idleV2ResultFingerprint(sample),
            legacyResultFingerprint(sample),
            `idleV2ResultFingerprint 输出漂移：${name}`,
        );
        assert.equal(
            idleV2ErrorSignature({ text: sample, isError: true }),
            legacyErrorSignature({ text: sample, isError: true }),
            `idleV2ErrorSignature 输出漂移：${name}`,
        );
        // 非失败 / 空正文仍不产生签名（口径不变）。
        assert.equal(idleV2ErrorSignature({ text: sample, isError: false }), '', `isError:false 必须返回空串：${name}`);
        assert.equal(idleV2ErrorSignature({ text: sample }), '', `isError 缺失必须返回空串：${name}`);
    }
    assert.equal(idleV2ErrorSignature({ text: ' \t\n ', isError: true }), '', '只有空白的报错正文 ⇒ 空串');
    assert.equal(idleV2ErrorSignature(null), '', 'null ⇒ 空串');
    assert.equal(idleV2ErrorSignature(undefined), '', 'undefined ⇒ 空串');
});

test('★ 语义对照：大小写口径逐项钉死（temp / Temp 命中，TEMP / teMP / tEmp / Temp? 不额外放宽）', () => {
    const cases = [
        ['temp', '<tmp>'],
        ['Temp', '<tmp>'],
        ['TEMP', 'TEMP'],
        ['teMP', 'teMP'],
        ['tEmp', 'tEmp'],
        ['TemP', 'TemP'],
        ['pre temp post', 'pre <tmp> post'],
        ['pre Temp post', 'pre <tmp> post'],
        ['pre TEMP post', 'pre TEMP post'],
        ['temp\u00a0Temp\u3000TEMP', '<tmp> <tmp> TEMP'],
    ];
    for (const [input, expected] of cases) {
        assert.equal(idleV2ResultFingerprint(input), expected, `大小写口径漂移：${JSON.stringify(input)}`);
        assert.equal(idleV2ResultFingerprint(input), legacyNormalizeVolatile(input).slice(0, 200), `对照旧实现不一致：${JSON.stringify(input)}`);
    }
});

test('★ 语义对照：Unicode 空白按 JS \\s 口径分段（与旧实现一致，不被误粘成一个大 token）', () => {
    const ws = ['\u00a0', '\u1680', '\u2000', '\u2009', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff'];
    for (const w of ws) {
        const sample = `left${w}tempfile${w}right`;
        assert.equal(idleV2ResultFingerprint(sample), 'left <tmp> right', `Unicode 空白 U+${w.codePointAt(0).toString(16)} 必须作为 token 分隔`);
        assert.equal(idleV2ResultFingerprint(sample), legacyNormalizeVolatile(sample).slice(0, 200));
        const notSplit = `left${w}tempfile`;
        assert.equal(idleV2ResultFingerprint(notSplit), 'left <tmp>', '分隔后 tempfile 仍是独立 token');
    }
});

test('★ 语义对照：独立 /tmp/ 规则仍在（只在 token 内从 /tmp/ 起到 token 尾替换）', () => {
    const cases = [
        ['/tmp/abc/def.txt', '<tmp>'],
        ['prefix /tmp/abc tail', 'prefix <tmp> tail'],
        ['x/tmp/y/z', 'x<tmp>'],
        ['/tmp/', '<tmp>'],
        ['/tmp', '/tmp'],
        ['/tmpfoo/bar', '/tmpfoo/bar'],
        ['/TMP/abc', '/TMP/abc'],
        ['a /tmp/b /tmp/c d', 'a <tmp> <tmp> d'],
        ['/tmp/a\u3000/tmp/b', '<tmp> <tmp>'],
    ];
    for (const [input, expected] of cases) {
        assert.equal(idleV2ResultFingerprint(input), expected, `/tmp/ 规则漂移：${JSON.stringify(input)}`);
        assert.equal(idleV2ResultFingerprint(input), legacyNormalizeVolatile(input).slice(0, 200));
    }
});

test('★ 语义对照：200 字符截断只作用于结果指纹；完整报错签名不截断（前 300 字符相同、尾部不同 ⇒ 不同签名）', () => {
    const long = 'E'.repeat(300);
    const a = `${long} alpha /tmp/x/1`;
    const b = `${long} beta /tmp/x/2`;
    const fpA = idleV2ResultFingerprint(a);
    const fpB = idleV2ResultFingerprint(b);
    assert.equal(fpA.length, 200, '结果指纹必须截到 200 字符');
    assert.equal(fpA, fpB, '前 200 字符相同 ⇒ 结果指纹相同（原口径）');
    assert.equal(fpA, legacyResultFingerprint(a));

    const sigA = idleV2ErrorSignature({ text: a, isError: true });
    const sigB = idleV2ErrorSignature({ text: b, isError: true });
    assert.equal(sigA, legacyErrorSignature({ text: a, isError: true }), '完整报错签名必须与旧实现一致');
    assert.equal(sigB, legacyErrorSignature({ text: b, isError: true }));
    assert.ok(sigA.length > 200, '报错签名不得被截到 200 字符：' + sigA.length);
    assert.notEqual(sigA, sigB, '前 300 字符相同、尾部不同的两个错必须得到不同签名');
    assert.ok(sigA.startsWith('E'.repeat(300)), '报错签名必须整条保留（不截断）');
    assert.ok(sigA.endsWith(' alpha <tmp>'), '报错签名里临时路径同样归一化：' + sigA.slice(-30));

    const stableA = stableErrorSignature(a);
    const stableB = stableErrorSignature(b);
    assert.equal(stableA, legacyStableErrorSignature(a));
    assert.equal(stableB, legacyStableErrorSignature(b));
    assert.notEqual(stableA, stableB, '稳定报错签名同样不得截断丢尾');
});

// ── ③ 语义对照：采集层两个稳定指纹与 applyToolResult 路径 ───────────────────

test('★ 语义对照：stableResultFingerprint / stableErrorSignature 与旧实现一致', () => {
    for (const [name, sample] of SEMANTIC_CASES) {
        assert.equal(
            stableResultFingerprint(sample),
            legacyStableResultFingerprint(sample),
            `stableResultFingerprint 输出漂移：${name}`,
        );
        assert.equal(
            stableErrorSignature(sample),
            legacyStableErrorSignature(sample),
            `stableErrorSignature 输出漂移：${name}`,
        );
    }
    assert.equal(stableErrorSignature(' \t\n '), '', '空白报错正文 ⇒ 空串');
    assert.equal(stableErrorSignature('Error: '), '', '只有信封 ⇒ 空串');
    assert.equal(stableErrorSignature('  error: tempfile  '), fingerprintText('<tmp>', 'e'), '信封 + 临时路径归一化后再哈希');
});

test('★ 语义对照：applyToolResult（成功 / 失败）走同一把尺，归一化口径与旧实现一致', () => {
    for (const [i, [name, sample]] of SEMANTIC_CASES.entries()) {
        const okTurn = createTurnActivity({ sessionId: 'semantic-ok', turnId: 'ok' + i, at: 1 });
        applyToolResult(okTurn, {
            tool: 'ops_bash',
            args: { command: 'echo ' + i },
            isError: false,
            result: { content: sample },
            at: 2,
        });
        assert.equal(okTurn.tools[0].ok, true, `成功调用 ok=true：${name}`);
        assert.equal(
            okTurn.tools[0].resultFingerprint,
            legacyStableResultFingerprint(sample),
            `applyToolResult 成功结果指纹漂移：${name}`,
        );
        assert.equal(okTurn.tools[0].errorSignature, '', `成功调用不产生报错签名：${name}`);

        const failTurn = createTurnActivity({ sessionId: 'semantic-fail', turnId: 'fail' + i, at: 1 });
        applyToolResult(failTurn, {
            tool: 'ops_bash',
            args: { command: 'boom ' + i },
            isError: true,
            result: { content: sample, isError: true },
            at: 2,
        });
        assert.equal(failTurn.tools[0].ok, false, `失败调用 ok=false：${name}`);
        const expectedError = legacyStableErrorSignature(sample);
        // 失败但取不到报错正文（空白 / 空串）⇒ 结果指纹与报错签名一起置空（既有口径）。
        assert.equal(
            failTurn.tools[0].resultFingerprint,
            expectedError === '' ? '' : legacyStableResultFingerprint(sample),
            `applyToolResult 失败结果指纹漂移：${name}`,
        );
        assert.equal(
            failTurn.tools[0].errorSignature,
            expectedError,
            `applyToolResult 报错签名漂移：${name}`,
        );
    }

    // Error: 信封会被剥掉再签名；空正文失败 ⇒ 两个指纹都置空（口径不变）。
    const envelopeTurn = createTurnActivity({ sessionId: 'semantic-env', turnId: 'env', at: 1 });
    applyToolResult(envelopeTurn, {
        tool: 'write',
        args: { file_path: 'x.txt' },
        isError: true,
        result: { content: 'Error: write failed at 2026-12-19T01:02:03Z, tmp /tmp/tmpA1B2/x.txt', isError: true },
        at: 2,
    });
    assert.equal(envelopeTurn.tools[0].errorSignature, legacyStableErrorSignature('Error: write failed at 2026-12-19T01:02:03Z, tmp /tmp/tmpA1B2/x.txt'));

    const emptyTurn = createTurnActivity({ sessionId: 'semantic-empty', turnId: 'empty', at: 1 });
    applyToolResult(emptyTurn, {
        tool: 'write',
        args: { file_path: 'x.txt' },
        isError: true,
        result: { content: '', isError: true },
        at: 2,
    });
    assert.equal(emptyTurn.tools[0].ok, false);
    assert.equal(emptyTurn.tools[0].errorSignature, '');
    assert.equal(emptyTurn.tools[0].resultFingerprint, '', '失败且取不到报错正文 ⇒ 结果指纹也置空');
});

// ── ④ 100 万字符无空白 token：隔离子进程（旧实现会在这里超时）───────────────

const BIG_TOKEN_LINE = "const BIG = 'a'.repeat(1_000_000);";

test('★ 性能回归（隔离子进程）：100 万字符无空白 token 的 idleV2ResultFingerprint 毫秒级返回且截断为 200 字符', () => {
    const { elapsedMs } = runIsolated('idleV2ResultFingerprint', [
        BIG_TOKEN_LINE,
        "const fp = idleV2ResultFingerprint(BIG);",
        "assert.equal(fp.length, 200, '结果指纹必须截到 200 字符');",
        "assert.equal(fp, 'a'.repeat(200), '无易变内容的 100 万字符 token 前 200 字符原样保留');",
        "assert.equal(idleV2ResultFingerprint('a'.repeat(999_996) + 'temp'), '<tmp>', '末尾带 temp 的百万 token 整 token 换成 <tmp>');",
        "assert.equal(idleV2ResultFingerprint('b'.repeat(999_997) + 'Temp'), '<tmp>', '末尾带 Temp 的百万 token 整 token 换成 <tmp>');",
        "assert.equal(idleV2ResultFingerprint('a'.repeat(999_996) + 'TEMP'), 'a'.repeat(200), '全大写 TEMP 不命中 ⇒ 原样保留');",
        "assert.equal(idleV2ResultFingerprint('a'.repeat(500_000) + '/tmp/' + 'b'.repeat(500_000)), 'a'.repeat(200), '/tmp/ 规则不回溯、截断前不受影响');",
    ]);
    assert.ok(elapsedMs < 20_000, 'idleV2ResultFingerprint 子进程耗时异常：' + elapsedMs + 'ms');
});

test('★ 性能回归（隔离子进程）：100 万字符无空白 token 的 idleV2ErrorSignature 整条返回不截断', () => {
    runIsolated('idleV2ErrorSignature', [
        BIG_TOKEN_LINE,
        "const sig = idleV2ErrorSignature({ text: BIG, isError: true });",
        "assert.equal(sig.length, 1_000_000, '报错签名不做固定截断');",
        "assert.equal(sig, BIG, '无易变内容的 100 万字符 token 归一化后原样返回');",
        "assert.equal(idleV2ErrorSignature({ text: BIG, isError: false }), '', 'isError:false 即使超长也必须立即返回空串');",
        "assert.equal(idleV2ErrorSignature({ text: BIG }), '', 'isError 缺失即使超长也必须立即返回空串');",
        "assert.equal(idleV2ErrorSignature({ text: 'a'.repeat(999_996) + 'temp', isError: true }), '<tmp>');",
        "assert.equal(idleV2ErrorSignature({ text: BIG + ' tail /tmp/x/1', isError: true }), BIG + ' tail <tmp>');",
    ]);
});

test('★ 性能回归（隔离子进程）：100 万字符无空白 token 的 stableResultFingerprint 归一化后再哈希（200 字符预算）', () => {
    runIsolated('stableResultFingerprint', [
        BIG_TOKEN_LINE,
        "const fp = stableResultFingerprint(BIG);",
        "assert.equal(fp, fingerprintText('a'.repeat(200), 'r'), '稳定结果指纹 = 对归一化后 200 字符做 FNV-1a');",
        "assert.ok(fp.startsWith('r-') && fp.endsWith('-200'), '形如 r-<hash>-200：' + fp);",
        "assert.equal(fp.length, 'r-'.length + fp.split('-')[1].length + '-200'.length, '指纹里不夹带原文');",
        "assert.equal(stableResultFingerprint('a'.repeat(999_996) + 'temp'), fingerprintText('<tmp>', 'r'));",
        "assert.equal(stableResultFingerprint(BIG), stableResultFingerprint('a'.repeat(1_000_000)), '同输入同输出（确定性）');",
        "assert.notEqual(stableResultFingerprint(BIG), stableResultFingerprint('b'.repeat(1_000_000)), '不同内容仍得到不同指纹（没有把什么都归一成一样）');",
    ]);
});

test('★ 性能回归（隔离子进程）：100 万字符无空白 token 的 stableErrorSignature 整条参与哈希（长度后缀 1000000）', () => {
    runIsolated('stableErrorSignature', [
        BIG_TOKEN_LINE,
        "const sig = stableErrorSignature(BIG);",
        "assert.equal(sig, fingerprintText(BIG, 'e'), '稳定报错签名 = 对整条归一化正文做 FNV-1a');",
        "assert.ok(sig.startsWith('e-') && sig.endsWith('-1000000'), '形如 e-<hash>-1000000（整条不截断）：' + sig);",
        "assert.equal(stableErrorSignature('Error: ' + BIG), sig, '剥掉 Error: 信封后同一条错误得到同一签名');",
        "assert.equal(stableErrorSignature('a'.repeat(999_996) + 'temp'), fingerprintText('<tmp>', 'e'));",
        "assert.notEqual(sig, fingerprintText(BIG.slice(0, 200), 'e'), '不得退化成只哈希前 200 字符');",
        "assert.equal(stableErrorSignature(' \t'), '');",
    ]);
});

test('★ 性能回归（隔离子进程）：100 万字符无空白 token 的 applyToolResult 路径（成功 / 失败）', () => {
    runIsolated('applyToolResult', [
        BIG_TOKEN_LINE,
        "const expectedResult = fingerprintText('a'.repeat(200), 'r');",
        "const expectedError = fingerprintText(BIG, 'e');",
        // 失败路径：结果指纹只看归一化后的前 200 字符；报错签名整条；原文不落进活动对象。
        "const failed = createTurnActivity({ sessionId: 'big-fail', turnId: 'f1', at: 1 });",
        "applyToolResult(failed, { tool: 'ops_bash', args: { command: 'x' }, isError: true, result: { content: BIG, isError: true }, at: 2 });",
        "assert.equal(failed.tools.length, 1);",
        "assert.equal(failed.tools[0].ok, false);",
        "assert.equal(failed.tools[0].resultFingerprint, expectedResult, '失败路径结果指纹与 stableResultFingerprint 同尺');",
        "assert.equal(failed.tools[0].errorSignature, expectedError, '失败路径报错签名与 stableErrorSignature 同尺');",
        "assert.ok(JSON.stringify(failed).length < 4096, '活动对象只留指纹，不落 100 万字符原文');",
        // 成功路径：只算结果指纹，报错签名为空。
        "const ok = createTurnActivity({ sessionId: 'big-ok', turnId: 'f2', at: 1 });",
        "applyToolResult(ok, { tool: 'ops_bash', args: { command: 'x' }, isError: false, result: { content: BIG }, at: 2 });",
        "assert.equal(ok.tools[0].ok, true);",
        "assert.equal(ok.tools[0].resultFingerprint, expectedResult);",
        "assert.equal(ok.tools[0].errorSignature, '');",
        // 带 temp 的百万 token：两条路径都走线性替换后的归一化结果。
        "const withTemp = createTurnActivity({ sessionId: 'big-temp', turnId: 'f3', at: 1 });",
        "applyToolResult(withTemp, { tool: 'ops_bash', args: { command: 'x' }, isError: true, result: { content: 'a'.repeat(999_996) + 'temp', isError: true }, at: 2 });",
        "assert.equal(withTemp.tools[0].resultFingerprint, fingerprintText('<tmp>', 'r'));",
        "assert.equal(withTemp.tools[0].errorSignature, fingerprintText('<tmp>', 'e'));",
        // 对照：同一失败命令的常规大小输出仍稳定归一（耗时 / 临时路径 / 时间戳不同 ⇒ 同一组指纹）。
        "const runs = ['12ms /tmp/a1/out.txt 2026-12-19T01:02:03Z', '987ms /tmp/b2/out.txt 2026-12-19T09:55:10Z'].map((content, i) => {",
        "  const turn = createTurnActivity({ sessionId: 'small-' + i, turnId: 's' + i, at: 1 });",
        "  applyToolResult(turn, { tool: 'ops_bash', args: { command: 'boom' }, isError: true, result: { content, isError: true }, at: 2 });",
        "  return turn.tools[0];",
        "});",
        "assert.equal(runs[0].resultFingerprint, runs[1].resultFingerprint);",
        "assert.equal(runs[0].errorSignature, runs[1].errorSignature);",
    ]);
});
