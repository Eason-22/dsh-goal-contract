/**
 * 临时落点统一收口（方案 A / AGENTS §15）的机制守卫 —— t4。
 *
 * 一、为什么要这组测试（已修问题家族的根因，全部先在隔离观测目录里复现过）
 *   ┌──────────────────────────┬──────────┬──────────────────────────────────────────────────────────────┐
 *   │ 家族                      │ 复现残留 │ 根因（可核对）                                                │
 *   ├──────────────────────────┼──────────┼──────────────────────────────────────────────────────────────┤
 *   │ test/lane-capture-persist │    7     │ tempDir() 只 mkdtempSync，整个文件没有任何删除；9 个用例里 7 个建目录 │
 *   │ test/sentinel-replay      │   21     │ tempDir(tag) 被 21 个用例各调一次，没有一处 rm                │
 *   │ test/publish-diagnostic   │    7     │ tempStateDir() 被 7 个用例各调一次，从不删除                  │
 *   │ test/sentinel-message-state│   17     │ 用例 rmSync 了，但 store 的追加写是挂起的异步 append：rm 之后   │
 *   │                           │          │ 落盘又把目录/ jsonl 建回来（残留目录里正是 s1.jsonl 等）      │
 *   │ test/state-route          │   21     │ tempStateDir()（goal-board-plain-*）从不删；另 4 个用例虽在    │
 *   │                           │          │ finally 里 rmSync，异步投影器又把 <dir>/proj-probe.log 建回来 │
 *   └──────────────────────────┴──────────┴──────────────────────────────────────────────────────────────┘
 *   （读数来自本轮在全新空目录作 TEMP/TMP/TMPDIR 的原代码复跑；state-route 本次实测 21，任务描述里记过 22，属同一族。）
 *   同类还包括：模块顶层就 mkdtemp 的 TMP_HOME/STATE_DIR/TEST_HOME/TMP_ROOT（goal-ask-void-settle、smoke、schema-guard…），
 *   以及把一次性 workDir 建到真实用户主目录的 debts / v5-note（改成建在本轮运行根下、与 os-temp 同级，不再写 ~）。
 *   验证入口 scripts/ 的 6 个脚本（evidence-0.5.0、accept-accuracy、close-out-drill、env-parity-drill、
 *   verify-report-drill、write-scope-drill）在模块顶层接入自己的沙箱：直接运行也落专用根。
 *
 *   修法统一为「先接入 dsh-test-sandbox → 整根回收」：测试文件与 scripts/ 入口都经 ./_dsh-sandbox.mjs（薄包装）
 *   复用本进程唯一的运行根（node --test test/ 会把所有测试文件加载进同一进程，逐文件 createSandbox 会把进程
 *   TEMP 改成最后一个根，模块加载期记下的 os.tmpdir() 就会与运行时不一致；包装器内部仍只调 vendored 副本）。
 *   断言失败、未捕获异常、正常退出、自计时终止信号都由共享守卫的 exit/signal 处理器回收；
 *   回收失败写 stderr 的 cleanup-failed / cleanup-record。用例里原有的手工 rmSync 保留（提前释放），不再承担兜底。
 *
 * 二、这组测试钉什么（全部机器断言，不靠人工数目录）
 *   1. 静态守卫（t25/F1 起是**可执行语义**）：先用 toExecutableCode() 把注释/字符串/模板/正则内容抹成空白，
 *      只在可执行代码上判定：首次 mkdtemp / tmpdir() / process.env.TEMP|TMP|TMPDIR 的使用行必须**晚于**顶层真实的
 *      createSandbox()/createSandboxOnce() 初始化调用行；必须 import 本仓 vendored 副本或包装器；只出现在注释/字符串/
 *      函数声明里的 `createSandboxOnce(...)` 不算调用。任何 dsh-test-sandbox import 必须解析到本仓
 *      test/support/dsh-test-sandbox/，不许指向仓外。scanner 吃同一入口的 6 个合成夹具自证：
 *      无沙箱、顺序倒置、仅注释调用、仅字符串调用必须被点名判违规；正例与纯注释诱饵不得误报。
 *      同时输出本次真实扫描的文件数/命中数（不写死）。
 *   2. 每个已修问题家族的代表入口：以子进程真跑（TEMP/TMP/TMPDIR 先指向全新空观测目录）→ 退出码 0、功能用例真通过；
 *      运行后观测目录为空、本轮运行根不存在（assertRunRootGone）、进程进入时的系统 Temp 顶层无新增
 *      （assertNoNewSystemTempEntries）。全部复用共享沙箱导出的断言原语，不另写比较器。
 *   3. 故意漏清负例：fixture 在沙箱 os-temp 里 mkdtemp 后从不删除（正常 / 断言失败 / 自计时 SIGTERM 三种结束），
 *      父进程核对它确实写在沙箱 os-temp 内，且退出后根与泄漏目录都不存在。同一用例里回归 t25/F2：旧全局变量与
 *      未配对的私有 runId 环境变量被忽略且代表测试照常通过、唯一根自动回收；配对私有通道撞到已占用根时，
 *      包装器把底层 already exists 转成点名 label/通道变量/下一步的可判读诊断（不静默、不删已有根）。
 *   4. 回收失败可见：用 --import 预加载让根目录的 rmdirSync 持续 EBUSY → 退出码仍为 0，但 stderr 必须出现
 *      cleanup-failed 与 cleanup-record（attempts=4），根真实残留（失败不是静默的）；随后由父进程清掉这个故意留下的根。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    createSandboxOnce,
    guardForcedRunId,
    guardChildChannelEnv,
    GUARD_TOKEN_ENV,
    GUARD_RUN_ID_ENV,
    GUARD_TOKEN_VALUE,
} from './_dsh-sandbox.mjs';
import {
    SCRATCH_ROOT,
    assertNoNewSystemTempEntries,
    assertRunRootGone,
    snapshotSystemTempTopLevel,
} from './support/dsh-test-sandbox/index.mjs';

const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/temp-sandbox-guard.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OWNER = 'dsh-goal-contract';
const VENDOR_DIR = path.resolve(HERE, 'support', 'dsh-test-sandbox');
const WRAPPER = path.resolve(HERE, '_dsh-sandbox.mjs');
const CLEANUP_FAIL_PRELOAD = path.join(HERE, 'fixtures', 'temp-cleanup-fail-preload.mjs');
const LEAK_FIXTURE = path.join(HERE, 'fixtures', 'temp-leak-negative-child.mjs');

/** 递归列出目录下的普通文件（不跟软链；vendor 目录由同步器单独校验，不在此扫描）。 */
function walkFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else if (entry.isFile()) out.push(full);
    }
    return out;
}

/**
 * 「只看可执行代码」视图（t25/F1）：把注释、单双引号字符串、模板字面量、正则字面量的内容全部替换为空格，
 * 保留换行与字符偏移。之后的所有判定只在这份视图上做——注释或字符串里写 `createSandboxOnce(...)` /
 * `mkdtempSync(...)` 都不算可执行代码，也不能骗过守卫。
 * 只做静态判定，不执行、不改变源码。
 * @param {string} source
 * @returns {string}
 */
function toExecutableCode(source) {
    const text = String(source ?? '');
    const out = new Array(text.length);
    const blank = (ch) => (ch === '\n' || ch === '\r' ? ch : ' ');
    let i = 0;
    const n = text.length;
    let lastSig = '';
    let lastWord = '';
    const regexAllowedAfterKeyword = new Set([
        'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'else', 'do', 'yield', 'await',
    ]);
    const consumeQuoted = (quote) => {
        out[i] = blank(text[i]);
        i += 1;
        while (i < n) {
            const ch = text[i];
            if (ch === '\\') {
                out[i] = blank(ch);
                i += 1;
                if (i < n) { out[i] = blank(text[i]); i += 1; }
                continue;
            }
            if (ch === quote) { out[i] = blank(ch); i += 1; return; }
            if (ch === '\n' || ch === '\r') return;
            out[i] = blank(ch);
            i += 1;
        }
    };
    const consumeTemplate = () => {
        out[i] = blank(text[i]);
        i += 1;
        while (i < n) {
            const ch = text[i];
            if (ch === '\\') {
                out[i] = blank(ch);
                i += 1;
                if (i < n) { out[i] = blank(text[i]); i += 1; }
                continue;
            }
            if (ch === '`') { out[i] = blank(ch); i += 1; return; }
            out[i] = blank(ch);
            i += 1;
        }
    };
    const consumeRegex = () => {
        out[i] = blank(text[i]);
        i += 1;
        let inClass = false;
        while (i < n) {
            const ch = text[i];
            if (ch === '\\') {
                out[i] = blank(ch);
                i += 1;
                if (i < n) { out[i] = blank(text[i]); i += 1; }
                continue;
            }
            if (ch === '\n' || ch === '\r') return;
            if (ch === '[') inClass = true;
            else if (ch === ']') inClass = false;
            else if (ch === '/' && !inClass) {
                out[i] = blank(ch);
                i += 1;
                while (i < n && /[a-z]/iu.test(text[i])) { out[i] = blank(text[i]); i += 1; }
                return;
            }
            out[i] = blank(ch);
            i += 1;
        }
    };
    while (i < n) {
        const ch = text[i];
        const next = text[i + 1];
        if (ch === '/' && next === '/') {
            while (i < n && text[i] !== '\n' && text[i] !== '\r') { out[i] = ' '; i += 1; }
            continue;
        }
        if (ch === '/' && next === '*') {
            out[i] = ' '; out[i + 1] = ' ';
            i += 2;
            while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { out[i] = blank(text[i]); i += 1; }
            if (i < n) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
            continue;
        }
        if (ch === "'" || ch === '"') { consumeQuoted(ch); lastSig = ch; lastWord = ''; continue; }
        if (ch === '`') { consumeTemplate(); lastSig = '`'; lastWord = ''; continue; }
        if (ch === '/') {
            const regexAllowed = lastSig === '' || '([{:;,=!&|?+-*%^~<>'.includes(lastSig) || regexAllowedAfterKeyword.has(lastWord);
            if (regexAllowed) { consumeRegex(); lastSig = '/'; lastWord = ''; continue; }
        }
        out[i] = ch;
        if (/[A-Za-z0-9_$]/u.test(ch)) lastWord += ch;
        else if (!/\s/u.test(ch)) lastWord = '';
        if (!/\s/u.test(ch)) lastSig = ch;
        i += 1;
    }
    return out.join('');
}

/** @param {string} text @param {number} index @returns {number} 1-based line */
function lineAt(text, index) {
    let line = 1;
    for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1;
    return line;
}

/**
 * 在「可执行代码视图」里找顶层（花括号深度 0）的真实 createSandbox/createSandboxOnce 调用。
 * 函数/类声明名、属性访问（obj.createSandbox）、注释/字符串里的字样都不算。
 * @param {string} code toExecutableCode() 的输出
 * @returns {Array<{name:string,index:number,line:number}>}
 */
function findTopLevelSandboxCalls(code) {
    const hits = [];
    const re = /\bcreateSandbox(?:Once)?\s*\(/gu;
    let depth = 0;
    let scannedTo = 0;
    for (const match of code.matchAll(re)) {
        for (let i = scannedTo; i < match.index; i += 1) {
            if (code[i] === '{') depth += 1;
            else if (code[i] === '}') depth = Math.max(0, depth - 1);
        }
        scannedTo = match.index;
        const prefix = code.slice(0, match.index).trimEnd();
        const prev = prefix.slice(-1);
        const isDeclarationName = /\bfunction\s*$/u.test(prefix) || /\bclass\s*$/u.test(prefix);
        const isPropertyAccess = prev === '.' || prev === '?';
        if (depth === 0 && !isDeclarationName && !isPropertyAccess) {
            hits.push({ name: match[0].replace(/\s*\($/u, ''), index: match.index, line: lineAt(code, match.index) });
        }
    }
    return hits;
}

/**
 * 可执行语义分析（真仓与合成夹具共用同一入口，便于『故意改坏 ⇒ 必红』自测）。
 * 判定只基于 toExecutableCode()：
 *   · 临时落点 API = 可执行代码里的 mkdtemp/mkdtempSync 调用、os.tmpdir()/tmpdir() 调用、process.env.TEMP|TMP|TMPDIR；
 *   · 沙箱初始化 = 可执行代码顶层深度 0 的真实 createSandbox/createSandboxOnce 调用；
 *   · 必须 import 本仓 vendored 副本或包装器；必须存在真实调用；首次临时 API 使用行必须**晚于**初始化调用行。
 * @param {Array<{file:string,label?:string,source:string}>} entries
 * @returns {{scanned:number,tempFiles:Array<{file:string,reasons:string[],via:string,firstTempLine:number|null,sandboxCallLine:number|null}>,violations:Array<{file:string,code:string,message:string}>,outsideSandboxImports:string[]}}
 */
function analyzeTempSources(entries) {
    const tempSignals = [
        ['mkdtemp', /\bmkdtemp(?:Sync)?\s*\(/gu],
        ['tmpdir', /\b(?:os\.)?tmpdir\s*\(/gu],
        ['env-temp', /\bprocess\.env\.(?:TEMP|TMP|TMPDIR)\b/gu],
    ];
    const tempFiles = [];
    const violations = [];
    const outsideSandboxImports = [];
    for (const entry of entries) {
        const { file, source } = entry;
        const rel = entry.label ?? path.relative(ROOT, file).replaceAll('\\', '/');
        const code = toExecutableCode(source);
        const reasons = [];
        let firstTempIndex = Infinity;
        for (const [name, pattern] of tempSignals) {
            for (const match of code.matchAll(pattern)) {
                reasons.push(name);
                if (match.index < firstTempIndex) firstTempIndex = match.index;
            }
        }
        if (reasons.length === 0) continue;
        const firstTempLine = Number.isFinite(firstTempIndex) ? lineAt(code, firstTempIndex) : null;
        const dir = path.dirname(file);
        // import 说明符必须写在引号里，从原源码解析；解析结果必须落在本仓 vendored 目录或包装器。
        const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/gu)].map((m) => m[1]);
        let via = '';
        for (const spec of specifiers.filter((s) => s.includes('dsh-test-sandbox'))) {
            if (!spec.startsWith('.')) { outsideSandboxImports.push(`${rel} -> ${spec}`); continue; }
            const resolved = path.resolve(dir, spec);
            if (resolved === VENDOR_DIR || resolved.startsWith(VENDOR_DIR + path.sep)) via = 'vendor';
            else outsideSandboxImports.push(`${rel} -> ${spec}`);
        }
        if (specifiers.some((s) => s.startsWith('.') && path.resolve(dir, s) === WRAPPER)) {
            via = via === 'vendor' ? 'vendor+wrapper' : 'wrapper';
        }
        const sandboxCalls = findTopLevelSandboxCalls(code);
        const firstCall = sandboxCalls[0] ?? null;
        const sandboxCallLine = firstCall ? firstCall.line : null;
        if (!via) {
            violations.push({ file: rel, code: 'missing-sandbox-import', message: `${rel}: 命中临时落点 API（${[...new Set(reasons)].join('/')}）但没有 import 本仓 vendored 副本或 _dsh-sandbox.mjs 包装器` });
        }
        if (!firstCall) {
            violations.push({ file: rel, code: 'missing-sandbox-call', message: `${rel}: 可执行代码顶层没有真实的 createSandbox()/createSandboxOnce() 调用（仅出现在注释、字符串或函数声明里的字样不算；首次临时 API 在第 ${firstTempLine} 行）` });
        } else if (firstTempLine !== null && !(firstTempLine > sandboxCallLine)) {
            violations.push({ file: rel, code: 'sandbox-order', message: `${rel}: 顺序倒置——首次临时落点 API 在第 ${firstTempLine} 行，必须晚于沙箱初始化调用（${firstCall.name} 在第 ${sandboxCallLine} 行）` });
        }
        tempFiles.push({ file: rel, reasons: [...new Set(reasons)], via, firstTempLine, sandboxCallLine });
    }
    return { scanned: entries.length, tempFiles, violations, outsideSandboxImports };
}

/** 静态扫描真实仓：test/（vendor 除外）与 scripts/ 下所有 .mjs/.js/.cjs。 */
function scanTempEntryPoints() {
    const files = [
        ...walkFiles(HERE).filter((f) => !f.startsWith(VENDOR_DIR + path.sep)),
        ...walkFiles(path.join(ROOT, 'scripts')),
    ].filter((f) => /\.(?:mjs|cjs|js)$/u.test(f));
    const entries = files.map((file) => ({ file, source: fs.readFileSync(file, 'utf8') }));
    return analyzeTempSources(entries);
}

/**
 * scanner 自测合成夹具（只在内存里喂给 analyzeTempSources，不执行、不落盘、不碰真实 Temp）。
 * 每类「故意改坏」必须被点名判违规；正例证明注释/字符串里的临时 API 字样不会造成误报。
 */
const SYNTHETIC_CASES = Object.freeze([
    {
        name: 'no-sandbox.test.mjs',
        expectedCode: 'missing-sandbox-import',
        source: [
            "import fs from 'node:fs';",
            "import os from 'node:os';",
            "import path from 'node:path';",
            "const leaked = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-no-sandbox-'));",
        ].join('\n'),
    },
    {
        name: 'order-reversed.test.mjs',
        expectedCode: 'sandbox-order',
        source: [
            "import fs from 'node:fs';",
            "import os from 'node:os';",
            "import path from 'node:path';",
            "import { createSandboxOnce } from '../_dsh-sandbox.mjs';",
            "const leakedEarly = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-early-'));",
            "const late = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'mut-early' });",
        ].join('\n'),
    },
    {
        name: 'comment-only-call.test.mjs',
        expectedCode: 'missing-sandbox-call',
        source: [
            "import fs from 'node:fs';",
            "import os from 'node:os';",
            "import path from 'node:path';",
            "import { createSandboxOnce } from '../_dsh-sandbox.mjs';",
            "// createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'mut-comment' });",
            "/* createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'mut-comment' }); */",
            "const leaked = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-comment-'));",
        ].join('\n'),
    },
    {
        name: 'string-only-call.test.mjs',
        expectedCode: 'missing-sandbox-call',
        source: [
            "import fs from 'node:fs';",
            "import os from 'node:os';",
            "import path from 'node:path';",
            "import { createSandboxOnce } from '../_dsh-sandbox.mjs';",
            "const decoy = \"createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract' })\";",
            "const leaked = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-string-'));",
        ].join('\n'),
    },
    {
        name: 'valid-order.test.mjs',
        expectedCode: null,
        expectTempFiles: 1,
        source: [
            "import fs from 'node:fs';",
            "import os from 'node:os';",
            "import path from 'node:path';",
            "import { createSandboxOnce } from '../_dsh-sandbox.mjs';",
            "const sb = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'synthetic-valid' });",
            "const ok = fs.mkdtempSync(path.join(os.tmpdir(), 'synthetic-ok-'));",
        ].join('\n'),
    },
    {
        name: 'comments-only-decoys.test.mjs',
        expectedCode: null,
        expectTempFiles: 0,
        source: [
            "import { createSandboxOnce } from '../_dsh-sandbox.mjs';",
            "// fs.mkdtempSync(path.join(os.tmpdir(), 'comment-decoy-')); process.env.TEMP = '/tmp/comment';",
            "/* os.tmpdir(); mkdtempSync(); process.env.TMPDIR = '/tmp/block-comment'; */",
            "const decoy = \"fs.mkdtempSync(path.join(os.tmpdir(), 'string-decoy-'))\";",
            "const sb = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'synthetic-comment-decoys' });",
        ].join('\n'),
    },
]);

/**
 * 把一个孩子进程放进「全新空观测目录」里跑：子进程入口的 TEMP/TMP/TMPDIR 都先指到这里，
 * 由子进程自己接入共享沙箱后改指本轮专用根；若某入口没接入，文件会直接落在观测目录里被抓到。
 */
let runSeq = 0;
function runObserved(tag, args, options = {}) {
    const obs = fs.mkdtempSync(path.join(os.tmpdir(), `obs-${tag}-`));
    runSeq += 1;
    const runId = `t4guard-${tag}-${process.pid}-${Date.now()}-${runSeq}`;
    const expectedRoot = path.join(SCRATCH_ROOT, 'test-runs', OWNER, runId);
    const env = {
        ...process.env,
        TEMP: obs,
        TMP: obs,
        TMPDIR: obs,
    };
    // 父进程本身跑在 node:test 里：子进程必须是独立的一次测试运行，不能继承父 runner 的上下文标记，
    // 否则子 `node --test` 会报 "run() is being called recursively within a test file" 并跳过执行。
    // 同时清掉旧全局强制变量与私有通道配对，防止外部预置值污染隔离子进程。
    for (const key of [
        'DSH_SANDBOX_ROOT', 'DSH_SANDBOX_KIND', 'DSH_SANDBOX_OWNER', 'DSH_SANDBOX_RUN_ID', 'NODE_TEST_CONTEXT',
        'DSH_GOAL_CONTRACT_TEST_RUN_ID', GUARD_TOKEN_ENV, GUARD_RUN_ID_ENV,
    ]) delete env[key];
    Object.assign(env, options.extraEnv ?? {});
    // 只有守卫自己的隔离子进程才拿到配对的私有通道（token + 该子进程专属 runId）。
    if (!options.noGuardChannel) Object.assign(env, guardChildChannelEnv(runId));
    const before = snapshotSystemTempTopLevel();
    const spawnArgs = options.preload
        ? ['--import', pathToFileURL(options.preload).href, ...args]
        : args;
    const result = spawnSync(process.execPath, spawnArgs, {
        cwd: ROOT,
        env,
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
    });
    return { tag, obs, runId, expectedRoot, before, result };
}

/** 统一断言：进程正常结束、观测目录空、本轮 DSH 根已回收、进程进入时的系统 Temp 无新增。 */
function assertReclaimed(run, label) {
    const { result, obs, expectedRoot } = run;
    assert.equal(result.error, undefined, `${label}: 子进程启动/等待失败：${result.error?.message ?? ''}`);
    assert.equal(result.status, 0, `${label}: 子进程必须正常退出（实际 status=${result.status}）\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.deepEqual(fs.readdirSync(obs), [], `${label}: 全新观测目录里不许出现任何临时残留`);
    assertRunRootGone(expectedRoot);
    const noNew = assertNoNewSystemTempEntries(run.before);
    assert.deepEqual(noNew.added, []);
    assert.equal(result.stderr.includes('[dsh-sandbox] cleanup-failed'), false, `${label}: 不允许把回收失败带到正常路径\n${result.stderr}`);
}

function parseFixtureLine(result) {
    const first = String(result.stdout ?? '').split(/\r?\n/u)[0];
    return JSON.parse(first);
}

/** 当前 owner 作用域下的运行根名（只读列目录，不删任何东西）。 */
function listOwnerRoots() {
    const scope = path.join(SCRATCH_ROOT, 'test-runs', OWNER);
    return fs.existsSync(scope) ? fs.readdirSync(scope).sort() : [];
}

// ════════════════════════════════════════════════════════════════════════════
// 1. 静态守卫
// ════════════════════════════════════════════════════════════════════════════

test('静态守卫：test/ 与 scripts/ 的每个临时落点入口都接本仓 vendored 沙箱，无仓外 import', (t) => {
    const scan = scanTempEntryPoints();
    t.diagnostic(`[temp-sandbox scan] 扫描 .mjs/.js/.cjs ${scan.scanned} 个；命中临时落点 API 的入口 ${scan.tempFiles.length} 个；经 vendor=${scan.tempFiles.filter((x) => x.via === 'vendor' || x.via === 'vendor+wrapper').length}，经 wrapper=${scan.tempFiles.filter((x) => x.via === 'wrapper' || x.via === 'vendor+wrapper').length}`);
    assert.ok(scan.scanned > 0 && scan.tempFiles.length >= 100,
        `★ 扫描不能空转：实际扫描 ${scan.scanned} 个文件，命中 ${scan.tempFiles.length} 个（基线 100+ 个迁移入口）`);
    assert.deepEqual(scan.outsideSandboxImports, [], `★★ 这些 dsh-test-sandbox import 指向仓外或非本仓副本（独立仓必须自带 vendored 副本）：\n${scan.outsideSandboxImports.join('\n')}`);
    assert.deepEqual(scan.violations, [], `★★ 这些文件直接碰临时落点却没有接上本仓沙箱，或首次临时 API 早于沙箱初始化（会重新漏到共享 Temp）：\n${scan.violations.map((v) => v.message).join('\n')}`);
    for (const required of [
        'test/lane-capture-persist.test.mjs',
        'test/sentinel-replay.test.mjs',
        'test/publish-diagnostic.test.mjs',
        'test/sentinel-message-state.test.mjs',
        'test/state-route.test.mjs',
        'scripts/evidence-0.5.0.mjs',
        'test/fixtures/temp-leak-negative-child.mjs',
    ]) {
        assert.ok(scan.tempFiles.some((x) => x.file === required), `★ 扫描结果必须包含代表入口 ${required}`);
    }
    // ── scanner 自测：故意改坏的合成夹具必须被点名判违规（不落盘、不执行、不碰真实 Temp）──────
    const syntheticDir = path.join(HERE, '__synthetic_guard_fixtures__');
    const syntheticResults = SYNTHETIC_CASES.map((one) => ({
        one,
        result: analyzeTempSources([{ file: path.join(syntheticDir, one.name), label: `synthetic/${one.name}`, source: one.source }]),
    }));
    t.diagnostic(`[temp-sandbox scanner self-test] 合成夹具 ${syntheticResults.length} 个：${syntheticResults.map(({ one, result }) => `${one.name}→${result.violations.length ? result.violations.map((v) => v.code).join('+') : (one.expectTempFiles === 0 ? 'ignored-decoys' : 'pass')}`).join('；')}`);
    for (const { one, result } of syntheticResults) {
        if (one.expectedCode) {
            const hit = result.violations.find((v) => v.code === one.expectedCode);
            assert.ok(hit,
                `★★ 合成违例 ${one.name} 必须被判违规且点名 ${one.expectedCode}（实际：${JSON.stringify(result.violations)}）`);
            assert.ok(hit.message.includes(`synthetic/${one.name}`), `★ 违规点名必须带文件：${hit.message}`);
            if (one.expectedCode === 'sandbox-order') {
                assert.match(hit.message, /顺序倒置.*第 5 行.*晚于.*第 6 行/u,
                    `★ 顺序违规必须给出「首次临时 API 行号 / 沙箱初始化行号」：${hit.message}`);
            }
        } else {
            assert.deepEqual(result.violations, [], `★★ 合成正例 ${one.name} 不应违规：${JSON.stringify(result.violations)}`);
            assert.equal(result.tempFiles.length, one.expectTempFiles,
                `★ 合成正例 ${one.name} 命中临时入口数应为 ${one.expectTempFiles}（注释/字符串里的 API 字样不算可执行代码）：${JSON.stringify(result.tempFiles)}`);
        }
    }
});

// ════════════════════════════════════════════════════════════════════════════
// 2. 已修问题家族：子进程真跑 + 根不存在断言
// ════════════════════════════════════════════════════════════════════════════

const FAMILIES = [
    { tag: 'lane', file: 'test/lane-capture-persist.test.mjs', minPass: 9, why: 'tempDir() 从不删除（7 个/轮）' },
    { tag: 'replay', file: 'test/sentinel-replay.test.mjs', minPass: 35, why: 'tempDir(tag) 从不删除（21 个/轮）' },
    { tag: 'publish', file: 'test/publish-diagnostic.test.mjs', minPass: 12, why: 'tempStateDir() 从不删除（7 个/轮）' },
    { tag: 'msgstate', file: 'test/sentinel-message-state.test.mjs', minPass: 33, why: 'rmSync 后挂起异步追加写重建目录（17 个/轮）' },
    { tag: 'stateroute', file: 'test/state-route.test.mjs', minPass: 89, why: 'helper 不删 + finally rmSync 后被异步投影日志重建（21 个/轮）' },
    { tag: 'voidsettle', file: 'test/goal-ask-void-settle.test.mjs', minPass: 7, why: '模块顶层 mkdtemp 出 TMP_HOME/STATE_DIR 并改 DSH_HOME' },
    { tag: 'schema', file: 'test/schema-guard.test.mjs', minPass: 12, why: '模块顶层直接 mkdtemp 出 TMP_ROOT' },
    { tag: 'debts', file: 'test/debts.test.mjs', minPass: 60, why: '一次性 workDir 曾建在真实用户主目录（现改到运行根下、os-temp 同级）' },
    { tag: 'v5note', file: 'test/v5-note.test.mjs', minPass: 21, why: '一次性工作区验证目录曾建在真实用户主目录（现改到运行根下）' },
];

for (const family of FAMILIES) {
    test(`代表族 ${family.file}：退出码 0 且本轮运行根/观测目录/系统 Temp 均无新增（${family.why}）`, () => {
        const run = runObserved(family.tag, ['--test', family.file]);
        const { result } = run;
        const passMatch = /ℹ pass (\d+)/u.exec(result.stdout);
        const failMatch = /ℹ fail (\d+)/u.exec(result.stdout);
        assert.ok(passMatch, `★ 必须真的跑了功能用例并打印 pass 读数\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
        assert.ok(Number(passMatch[1]) >= family.minPass,
            `★ 功能用例通过数不得少于基线 ${family.minPass}（实际 ${passMatch[1]}）\nstdout:\n${result.stdout}`);
        assert.equal(Number(failMatch?.[1] ?? NaN), 0, `★ 功能用例必须 0 失败\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
        assertReclaimed(run, family.file);
    });
}

test('代表入口 scripts/evidence-0.5.0.mjs：独立验证脚本自建本轮根，16 条读数通过且根已回收', () => {
    const run = runObserved('script', ['scripts/evidence-0.5.0.mjs'], { timeoutMs: 180_000 });
    const { result } = run;
    assert.match(result.stdout, /合计 16 条：16 通过 \/ 0 未通过/u, `★ 验证脚本必须真的跑完 16 条读数\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assertReclaimed(run, 'scripts/evidence-0.5.0.mjs');
});

// ════════════════════════════════════════════════════════════════════════════
// 3. 故意漏清负例：正常 / 断言失败 / 超时信号 三种结束都由统一守卫接住
// ════════════════════════════════════════════════════════════════════════════

test('负例·正常退出：孩子故意不删 os.tmpdir() 夹具，统一守卫仍整根回收', () => {
    const run = runObserved('negok', [LEAK_FIXTURE, 'ok']);
    const { result, expectedRoot, obs } = run;
    assertReclaimed(run, '负例 normal');
    const info = parseFixtureLine(result);
    assert.equal(path.resolve(info.root), path.resolve(expectedRoot), '★ 孩子报告的根必须就是本轮指定 runId 的专用根');
    assert.equal(path.resolve(info.tempDir), path.join(expectedRoot, 'os-temp'), '★ os.tmpdir() 必须已重定向到本轮根内 os-temp');
    assert.ok(path.resolve(info.leakedDir).startsWith(path.join(expectedRoot, 'os-temp') + path.sep), '★ 故意漏清的夹具必须真的建在沙箱 os-temp 里（否则负例不成立）');
    assert.equal(fs.existsSync(info.leakedDir), false, '★ 孩子没删的泄漏目录必须已被统一守卫清掉');
    assert.equal(fs.existsSync(expectedRoot), false);

    // ── F2 回归（仍是本用例的一部分，不增测试条数）：外部预置旧变量/只预置新 runId 都必须被忽略 ──
    const envKeys = ['DSH_GOAL_CONTRACT_TEST_RUN_ID', GUARD_RUN_ID_ENV, GUARD_TOKEN_ENV];
    const savedEnv = new Map(envKeys.map((key) => [key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined]));
    const restoreEnv = () => {
        for (const [key, value] of savedEnv) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    };
    try {
        delete process.env[GUARD_TOKEN_ENV];
        delete process.env[GUARD_RUN_ID_ENV];
        process.env.DSH_GOAL_CONTRACT_TEST_RUN_ID = 'external-prefilled-legacy-same';
        assert.equal(guardForcedRunId(process.env), undefined, '★ 旧全局变量 DSH_GOAL_CONTRACT_TEST_RUN_ID 不再被包装器读取');
        process.env[GUARD_RUN_ID_ENV] = 'external-prefilled-private-without-token';
        assert.equal(guardForcedRunId(process.env), undefined, '★ 只有新 runId 没有配对 guard token 时必须忽略');
        process.env[GUARD_TOKEN_ENV] = 'wrong-token-from-outside';
        assert.equal(guardForcedRunId(process.env), undefined, '★ token 不匹配时必须忽略');
        assert.deepEqual(guardChildChannelEnv('probe-run-id'), { [GUARD_TOKEN_ENV]: GUARD_TOKEN_VALUE, [GUARD_RUN_ID_ENV]: 'probe-run-id' });
        Object.assign(process.env, guardChildChannelEnv('probe-paired-run-id'));
        assert.equal(guardForcedRunId(process.env), 'probe-paired-run-id', '★ 只有守卫自己配对的 token+runId 才生效');
    } finally {
        restoreEnv();
    }

    // 真正以「环境里预置同名变量」的子进程跑一个代表测试：忽略它们、各自自动生成唯一根、照常通过并回收。
    const rootsBefore = listOwnerRoots();
    const ignored = runObserved('ignoreenv', ['--test', 'test/lane-capture-persist.test.mjs'], {
        noGuardChannel: true,
        extraEnv: {
            DSH_GOAL_CONTRACT_TEST_RUN_ID: 'external-prefilled-legacy-same',
            [GUARD_RUN_ID_ENV]: 'external-prefilled-private-without-token',
        },
    });
    assert.equal(ignored.result.error, undefined, `★ 预置变量回归子进程启动失败：${ignored.result.error?.message ?? ''}`);
    assert.equal(ignored.result.status, 0, `★★ 预置旧变量/未配对私有 runId 时代表测试必须照常通过\nstdout:\n${ignored.result.stdout}\nstderr:\n${ignored.result.stderr}`);
    assert.match(ignored.result.stdout, /ℹ pass 9/u, `★ 9 条功能用例必须真的通过\n${ignored.result.stdout}`);
    assert.match(ignored.result.stdout, /ℹ fail 0/u, `★ 不允许出现 run root already exists 之类的失败\n${ignored.result.stdout}`);
    assert.deepEqual(fs.readdirSync(ignored.obs), [], '★ 忽略预置变量后仍须落进自己的沙箱根，不许漏到观测目录');
    assert.deepEqual(listOwnerRoots().filter((name) => !rootsBefore.includes(name)), [], '★ 子进程自动生成的唯一根必须已回收，不留新根');
    assertNoNewSystemTempEntries(ignored.before);

    // 冲突诊断回归：真的让隔离孩子拿到「已被占用」的配对 runId（父进程自己的根），底层裸抛必须被包装成可判读错误。
    const conflictEnv = { ...process.env, ...guardChildChannelEnv(__dshSandbox.runId) };
    delete conflictEnv.NODE_TEST_CONTEXT;
    const conflict = spawnSync(process.execPath, [
        '--input-type=module', '--eval',
        "import { createSandboxOnce } from './test/_dsh-sandbox.mjs'; createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'forced-conflict-probe' });",
    ], { cwd: ROOT, env: conflictEnv, encoding: 'utf8', timeout: 30_000, windowsHide: true });
    const conflictText = `${conflict.stdout ?? ''}\n${conflict.stderr ?? ''}`;
    assert.notEqual(conflict.status, 0, `★★ runId 冲突必须失败退出而不是静默/莫名通过\n${conflictText}`);
    assert.match(conflictText, /forced runId conflict \(run root already exists\)/u, `★★ 必须把它说明成强制 runId 冲突，而不是只裸抛 already exists\n${conflictText}`);
    assert.ok(conflictText.includes('forced-conflict-probe'), `★ 诊断必须点名出事的 label\n${conflictText}`);
    assert.ok(conflictText.includes(GUARD_TOKEN_ENV) && conflictText.includes(GUARD_RUN_ID_ENV), `★ 诊断必须点名私有通道变量\n${conflictText}`);
    assert.match(conflictText, /underlying error: .*run root already exists/u, `★ 必须保留底层原始错误\n${conflictText}`);
    assert.match(conflictText, /expected next step: .*do not export/iu, `★ 必须告诉调用方下一步怎么办\n${conflictText}`);
    assert.ok(fs.existsSync(__dshSandbox.root), '★ 冲突失败不得删除/复用父进程已有的根');
    assertRunRootGone(expectedRoot);
    assert.deepEqual(fs.readdirSync(obs), []);
    assertNoNewSystemTempEntries(run.before);
});

test('负例·断言失败：孩子断言失败后退出，统一守卫照样整根回收', () => {
    const run = runObserved('negfail', [LEAK_FIXTURE, 'fail']);
    const { result, obs, expectedRoot } = run;
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0, '★ 断言失败必须非 0 退出（负例本身不能假绿）');
    assert.match(`${result.stdout}\n${result.stderr}`, /deliberate assertion failure after leaking/u, '★ 必须真跑到断言失败那一步');
    const info = parseFixtureLine(result);
    assert.equal(path.resolve(info.root), path.resolve(expectedRoot));
    assert.ok(path.resolve(info.leakedDir).startsWith(path.join(expectedRoot, 'os-temp') + path.sep));
    assert.deepEqual(fs.readdirSync(obs), [], '★ 断言失败也不许把残留落到观测目录');
    assertRunRootGone(expectedRoot);
    assertNoNewSystemTempEntries(run.before);
    assert.equal(fs.existsSync(info.leakedDir), false);
});

test('负例·超时/终止信号：自计时到点投递 SIGTERM，统一守卫在退出前回收', () => {
    const run = runObserved('negsignal', [LEAK_FIXTURE, 'signal']);
    const { result, obs, expectedRoot } = run;
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null, '★ 应由孩子自己的 SIGTERM 处理器主动退出（不是被外部强杀）');
    assert.equal(result.status, 128 + os.constants.signals.SIGTERM, `★ 终止信号退出码应为 128+SIGTERM（实际 ${result.status}）\nstderr:\n${result.stderr}`);
    const info = parseFixtureLine(result);
    assert.equal(path.resolve(info.root), path.resolve(expectedRoot));
    assert.ok(path.resolve(info.leakedDir).startsWith(path.join(expectedRoot, 'os-temp') + path.sep));
    assert.deepEqual(fs.readdirSync(obs), []);
    assertRunRootGone(expectedRoot);
    assertNoNewSystemTempEntries(run.before);
    assert.equal(fs.existsSync(info.leakedDir), false);
});

// ════════════════════════════════════════════════════════════════════════════
// 4. 回收失败必须报出（不静默吞错）
// ════════════════════════════════════════════════════════════════════════════

test('回收失败可见：根目录 rmdir 持续 EBUSY → stderr 必有 cleanup-failed / cleanup-record，根真实残留后由父进程清掉', () => {
    const run = runObserved('cleanupfail', [LEAK_FIXTURE, 'ok'], { preload: CLEANUP_FAIL_PRELOAD });
    const { result, obs, expectedRoot } = run;
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, '★ 回收失败不改被测命令退出码（仍为 0），失败要靠 stderr 读数看见');
    const info = parseFixtureLine(result);
    assert.equal(path.resolve(info.root), path.resolve(expectedRoot));
    assert.deepEqual(fs.readdirSync(obs), [], '★ 沙箱 os-temp 在根回收失败前已被清空，观测目录仍应为空');
    try {
        assert.ok(result.stderr.includes(`[dsh-sandbox] cleanup-failed: ${expectedRoot}`),
            `★★ 回收失败必须在 stderr 点名报出 cleanup-failed\nstderr:\n${result.stderr}`);
        const recordLine = result.stderr.split(/\r?\n/u).find((line) => line.startsWith('[dsh-sandbox] cleanup-record '));
        assert.ok(recordLine, `★★ 必须有结构化 cleanup-record\nstderr:\n${result.stderr}`);
        const record = JSON.parse(recordLine.slice('[dsh-sandbox] cleanup-record '.length));
        assert.equal(record.event, 'cleanup-failed');
        assert.equal(path.resolve(record.root), path.resolve(expectedRoot));
        assert.equal(record.attempts, 4, '★ 首次 + 3 次重试 = 4 次尝试后如实放弃');
        assert.ok(Array.isArray(record.errors) && record.errors.length === 4 && record.errors.every((one) => /EBUSY/u.test(one)),
            `★ 每次失败原因都要留痕：${JSON.stringify(record.errors)}`);
        assert.equal(fs.existsSync(expectedRoot), true, '★ 模拟持续占用时根应真实残留（证明失败不是假报）');
        assert.equal(fs.existsSync(info.leakedDir), false, '★ 根内文件已被删掉，只剩根目录本身删不掉');
        // vendored 规范源（t19/b13cdc9）语义：清理失败时 owner.json 必须保留/恢复在残留根里，sweep 才能按自有标记接管。
        const marker = path.join(expectedRoot, 'owner.json');
        assert.equal(fs.existsSync(marker), true, '★★ 回收失败留下的根必须保留 owner.json（否则 sweep 判 not-owned 无法接管）');
        const keptMarker = JSON.parse(fs.readFileSync(marker, 'utf8'));
        assert.equal(keptMarker.tool, 'dsh-test-sandbox');
        assert.equal(keptMarker.runId, run.runId);
        assert.equal(keptMarker.pid, result.pid);
        assert.equal(keptMarker.owner, OWNER);
    } finally {
        // 这是测试自己制造的「回收失败」现场：断言完由父进程负责清掉，不让负例本身变成残留。
        fs.rmSync(expectedRoot, { recursive: true, force: true });
    }
    assert.equal(fs.existsSync(expectedRoot), false, '★ 父进程清理后这个故意残留的根必须消失');
    assertNoNewSystemTempEntries(run.before);
});
