/**
 * 守卫：**测试里不许用「只有测试才会传」的开关把不可达场景变成可达**。
 *
 * ★ 为什么需要它（t115 → t121 的真实事故）：
 *   t115 为了让「消息提醒 + 空转提示同回合」这条用例能跑，给运行时传了
 *   `idleOptions: { requireFullWindow: false }` —— 把空转提示硬提前到第 1/2 轮。
 *   那个选项在生产里默认就是 `true`（`src/idle-v2.js:115`），没人会关它；
 *   关掉之后**测的是一个生产不会发生的时序**，而用例里一个字没写这件事。
 *   后果：那条用例永远绿，但它证明的东西在生产里根本不存在。
 *
 *   这次是靠人眼在复审里发现的。下次不一定有人看见 ⇒ 加这道静态守卫，
 *   让这类写法**当场变红**，而不是等下一次复审。
 *
 * ── 口径（很重要，别改错）────────────────────────────────────────────────
 *   ① 只扫 `test/*.mjs`；**注释行不算**（事故说明、历史留痕都要能写下来）。
 *   ② 规则是**逐条点名的精确标识符匹配**，不是模糊匹配：`FORBIDDEN_SWITCHES`
 *      里每个名字都写明「为什么它只有测试才会传」。
 *   ③ 两类处置：
 *      · `mode: 'forbidden'` —— 任何文件都不许用（连白名单都没有）；
 *      · `mode: 'allowlist'` —— 只有列进白名单的文件能用，且必须写明
 *        「为什么生产里自然触发不了」+ 这条注入**只允许用来构造失败**。
 *   ④ 白名单是**双向**的（同 schema-guard 的口径）：
 *      · 用了开关的文件必须在白名单里；
 *      · 白名单里的文件必须**仍然**在用那个开关（防陈旧条目悄悄放行一整类）。
 *   ⑤ `kind: 'failure'` 的白名单条目还要额外过一道：**同一条 test(...) 块里
 *      必须有构造失败的语句**（`Promise.reject(` / `throw new Error`）。
 *      没有 ⇒ 红。这条防的是「拿失败注入的开关去构造**成功**场景」。
 *   ⑥ `kind: 'observer'` 是**观察口**（把诊断行收集起来给人看），不是开关；
 *      它改不了行为，所以不要求构造失败，但同样要进白名单并写明理由。
 *
 * ★ 本文件**不改任何既有用例**，只做扫描与判定。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 本守卫自己（它必须把开关名字写成字符串，扫自己会永远红）。 */
const SELF = path.basename(fileURLToPath(import.meta.url));

/**
 * 这一行是不是注释（行注释 / 块注释续行 / 块开头）。
 *
 * ★ 与 `test/no-legacy-tool-names.test.mjs` 的 `isCommentLine` 同一口径：
 *   注释里提到开关名字是**允许**的 —— 事故说明与「为什么禁」都要写下来。
 *
 * @param {string} line 一行源码。
 * @returns {boolean} 是注释返回 true。
 */
function isCommentLine(line) {
    const t = line.trim();
    return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/**
 * 逐行扫一个文件，找出**活代码里**出现某个标识符的位置（注释不算）。
 *
 * @param {string} source 文件内容。
 * @param {string} name 标识符（精确匹配：前后不能紧贴 `[A-Za-z0-9_$]`）。
 * @returns {{line: number, text: string}[]} 命中位置（1 基行号 + 原文）。
 */
function findIdentifier(source, name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // ★ 精确标识符：`requireFullWindow` 不会命中 `requireFullWindowX`。
    const pattern = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'u');
    const hits = [];
    source.split('\n').forEach((line, index) => {
        if (isCommentLine(line)) return;
        if (!pattern.test(line)) return;
        hits.push({ line: index + 1, text: line.trim() });
    });
    return hits;
}

/**
 * 取一条命中所在的 **test(...) 块**（从它上面最近的一个 `test(` 行到下一个 test 行之前）。
 *
 * ★ 为什么按 test 块切：白名单里的失败注入必须**在同一个用例里**构造失败，
 *   而不是「这个文件别处有个 throw」就算数。
 *
 * @param {string} source 文件内容。
 * @param {number} line 1 基行号。
 * @returns {string} 该行所属 test 块的源码（找不到返回空串）。
 */
function testBlockOf(source, line) {
    const lines = source.split('\n');
    let start = -1;
    for (let i = line - 1; i >= 0; i -= 1) {
        if (/^test\(/u.test(lines[i])) { start = i; break; }
    }
    if (start < 0) return '';
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
        if (/^test\(/u.test(lines[i])) { end = i; break; }
    }
    return lines.slice(start, end).join('\n');
}

/**
 * 被禁止 / 需白名单的开关表（**逐条写明理由**，不做模糊匹配）。
 *
 * `mode: 'forbidden'` = 任何文件都不许用。
 * `mode: 'allowlist'` = 只有 `allowlist` 里点名的文件能用。
 */
const FORBIDDEN_SWITCHES = Object.freeze([
    {
        name: 'requireFullWindow',
        mode: 'forbidden',
        why: '生产默认就是 true（src/idle-v2.js:115）。把它改成 false = 把空转提示提前到'
            + '「生产不会发生」的早期时序 ⇒ 测出来的东西生产里不存在（t115 事故就是这么来的）。',
    },
    {
        name: 'idleOptions',
        mode: 'forbidden',
        why: '运行层的空转判定选项，生产从不设置（createDetectRuntime 的默认值就是生产口径）。'
            + '测试里传它 = 换一套判定参数去跑，测的不是生产行为。'
            + '真需要不同节奏就用真实的 rhythm 档位（那是用户在设置页能选的）。',
    },
    {
        name: 'logModuleLoader',
        mode: 'allowlist',
        why: '写入口模块的加载器注入。生产里就是真的 import，加载不到才算失败。'
            + '测试里注入它只能用来构造「模块不可用」这个失败面，不许用来构造成功路径。',
    },
    {
        name: 'loadModule',
        mode: 'allowlist',
        why: '同 logModuleLoader：加载器注入，只允许构造失败面。',
    },
    {
        name: 'removeFile',
        mode: 'allowlist',
        why: '删文件动作的注入。生产里就是 fs.rmSync，删不掉只有「被占用 / 权限不足」两种。'
            + '测试里注入它只能用来构造「删不掉」这个失败面。',
    },
    {
        name: 'writeDiagnostic',
        mode: 'allowlist',
        why: '诊断输出口（把诊断行交给调用方）。它是观察口不是开关：改不了任何判定。',
    },
]);

/**
 * 白名单（逐条写明「为什么生产里自然触发不了」+「只许构造失败」）。
 *
 * ★ 每条都要有 `kind`：
 *   · `failure`  —— 失败注入，必须与 `Promise.reject(` / `throw new Error` 出现在同一条 test 块；
 *   · `observer` —— 观察口，改不了行为。
 */
const ALLOWLIST = Object.freeze([
    {
        file: 'idle-guard.test.mjs',
        name: 'logModuleLoader',
        kind: 'failure',
        why: '生产里写入口模块加载不到 = 装了坏包 / 文件被删；本机跑不出来，只能注入。'
            + '该注入只用来构造「写入口不可用」这个失败面（同块里有 Promise.reject）。',
    },
    {
        file: 'sentinel-message-state.test.mjs',
        name: 'logModuleLoader',
        kind: 'failure',
        why: '同上：生产里「消息状态写入口加载失败」自然触发不了。'
            + '只用来构造失败面（同块里有 Promise.reject）。',
    },
    {
        file: 'idle-anomaly-registration.test.mjs',
        name: 'logModuleLoader',
        kind: 'failure',
        why: '同上：生产里写入口模块加载失败自然触发不了。只用来构造失败面（同块里有 Promise.reject）。',
    },
    {
        file: 'ledger.test.mjs',
        name: 'removeFile',
        kind: 'failure',
        why: '生产里「分片文件删不掉」要真碰上文件被占用 / 权限不足才会发生，本机造不稳定。'
            + '该注入只用来构造「删不掉」这个失败面（同块里有 throw new Error）。',
    },
    {
        file: 'ledger.test.mjs',
        name: 'writeDiagnostic',
        kind: 'observer',
        why: '观察口：把清理诊断行收集到数组里给断言看。它不改变清理行为（生产里这些行进日志）。',
    },
]);

/** 扫 test/ 下全部 *.test.mjs（跳过本守卫自己）。 */
function testFiles() {
    return fs.readdirSync(HERE)
        .filter((name) => name.endsWith('.test.mjs') && name !== SELF)
        .sort();
}

test('★★ 守卫：测试里不许用「只有测试才会传」的开关把不可达场景变成可达', () => {
    const violations = [];
    for (const file of testFiles()) {
        const source = fs.readFileSync(path.join(HERE, file), 'utf8');
        for (const rule of FORBIDDEN_SWITCHES) {
            const hits = findIdentifier(source, rule.name);
            if (hits.length === 0) continue;
            const allowed = rule.mode === 'allowlist'
                ? ALLOWLIST.some((one) => one.file === file && one.name === rule.name)
                : false;
            if (allowed) continue;
            for (const hit of hits) {
                violations.push(
                    `${file}:${hit.line}  「${rule.name}」 —— ${hit.text}\n`
                    + `    为什么禁：${rule.why}`,
                );
            }
        }
    }
    assert.deepEqual(
        violations,
        [],
        '★ 测试里出现了「只有测试才会传」的开关（会把不可达场景伪造成可达）：\n'
        + violations.join('\n')
        + '\n  怎么办：① 换成生产里真实存在的配置（例如真实的 rhythm 档位）；'
        + '② 或确实只能靠注入构造失败面 ⇒ 在 ALLOWLIST 里加一条并写明理由。',
    );
});

test('★★ 守卫：白名单是双向的 —— 每条都还真的在被用（防陈旧条目悄悄放行）', () => {
    const stale = [];
    for (const entry of ALLOWLIST) {
        const target = path.join(HERE, entry.file);
        assert.ok(fs.existsSync(target), `★ 白名单指向的文件不存在了：${entry.file}（条目要删掉）`);
        const source = fs.readFileSync(target, 'utf8');
        if (findIdentifier(source, entry.name).length === 0) {
            stale.push(`${entry.file} 已经不再用「${entry.name}」了 —— 白名单条目要删掉`);
        }
    }
    assert.deepEqual(stale, [], `★ 白名单里有陈旧条目：\n${stale.join('\n')}`);
});

test('★★ 守卫：白名单每条都要写明理由（不许留空或写一句话糊弄）', () => {
    const thin = [];
    for (const entry of ALLOWLIST) {
        const why = String(entry.why ?? '').trim();
        if (why.length < 20) thin.push(`${entry.file} / ${entry.name}：理由太短（${why}）`);
        if (!['failure', 'observer'].includes(entry.kind)) {
            thin.push(`${entry.file} / ${entry.name}：kind 必须是 failure 或 observer（实际 ${entry.kind}）`);
        }
    }
    assert.deepEqual(thin, [], `★ 白名单条目不合格：\n${thin.join('\n')}`);
});

test('★★ 守卫：`failure` 类白名单必须与「构造失败」出现在同一条 test 块（防拿去构造成功场景）', () => {
    const bad = [];
    for (const entry of ALLOWLIST) {
        if (entry.kind !== 'failure') continue;
        const source = fs.readFileSync(path.join(HERE, entry.file), 'utf8');
        for (const hit of findIdentifier(source, entry.name)) {
            const block = testBlockOf(source, hit.line);
            if (block === '') {
                bad.push(`${entry.file}:${hit.line}「${entry.name}」不在任何 test(...) 块里`);
                continue;
            }
            if (!/Promise\.reject\(|throw new Error/u.test(block)) {
                bad.push(
                    `${entry.file}:${hit.line}「${entry.name}」所在的 test 块里没有构造失败`
                    + '（既没有 Promise.reject( 也没有 throw new Error）—— 失败注入只许用来构造失败面',
                );
            }
        }
    }
    assert.deepEqual(bad, [], `★ 失败注入被拿去构造非失败场景了：\n${bad.join('\n')}`);
});

test('★★ 反证：这道守卫真的能抓到违规（不是摆设）', () => {
    // ★ 喂三种「应该被抓到」的写法。
    const cases = [
        ['idleOptions', 'const rt = makeRuntime({ idleEnabled: true, idleOptions: { requireFullWindow: false } });'],
        ['logModuleLoader', 'readIdleWindowRounds(sid, { logModuleLoader: () => import("../src/state-route.js") });'],
        ['removeFile', 'pruneLedgerShards(dir, { removeFile: (f) => fs.rmSync(f) });'],
    ];
    for (const [name, line] of cases) {
        const source = `test('x', () => {\n${line}\n});\n`;
        assert.equal(findIdentifier(source, name).length, 1, `★ 扫描器必须抓到这一行：${line}`);
    }
    // ★ 注释里提到它**不算**违规（事故说明要能写下来）。
    const commented = '// 旧做法：idleOptions: { requireFullWindow: false } —— 那是伪造时序\n';
    assert.equal(findIdentifier(commented, 'requireFullWindow').length, 0, '★ 注释里出现不算违规');
    // ★ 精确匹配：不命中更长的标识符。
    assert.equal(findIdentifier('requireFullWindowX = 1;', 'requireFullWindow').length, 0, '★ 必须是精确标识符');
});
