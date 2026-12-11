#!/usr/bin/env node
/**
 * 只读报告：**这次改动在 test/ 里到底删了什么、加了多少**（给「断言有没有改松」这件事取证）。
 *
 * ★ 为什么要有它：验收里那句「断言不许改松、不许删用例、不许 skip」需要**可跑的读数**，
 *   而 `git diff ... | grep ...` 这类管道命令在证据执行器里会被 shell 元字符闸拦掉
 *   （证据命令不许出现 `; | & > <`）⇒ 把这段统计做成一个脚本，一条命令就能复跑。
 *
 * 用法：
 *     node test/_assertion-diff-report.mjs [--base HEAD] [--path test/]
 *
 * 输出四段：
 *   ① 各文件的增删行数（git diff --numstat）；
 *   ② 删掉的 `test(` 行（用例被删/改名都会出现在这里）；
 *   ③ 删掉的 `assert.` 行（断言被放松会出现在这里）；
 *   ④ 新增的 `.skip(` 行（新增跳过）。
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
};
const BASE = arg('base', 'HEAD');
const TARGET = arg('path', 'test/');
// ★ `--full`：连**新增**的行一起贴出来（审「删掉的那条是不是被等价/更严的东西替换了」）。
const FULL = argv.includes('--full');
// ★ `--asserts-only`：只贴 assert./test( 两类行（证据执行器输出有长度上限，去掉 apply 那些噪音）。
const ASSERTS_ONLY = argv.includes('--asserts-only');

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

const numstat = git(['diff', '--numstat', BASE, '--', TARGET]).trim().split('\n').filter((one) => one !== '');
if (!ASSERTS_ONLY) {
    console.log(`① 各文件增删（基线 ${BASE}，范围 ${TARGET}）：`);
    for (const line of numstat) {
        const [added, removed, file] = line.split('\t');
        console.log(`   +${added} -${removed}  ${file}`);
    }
}

const diff = git(['diff', '-U0', BASE, '--', TARGET]).split('\n');
const removedTests = diff.filter((one) => one.startsWith('-') && !one.startsWith('---') && one.includes('test('));
const removedAsserts = diff.filter((one) => one.startsWith('-') && !one.startsWith('---') && one.includes('assert.'));
const addedSkips = diff.filter((one) => one.startsWith('+') && !one.startsWith('+++') && one.includes('.skip('));
const addedTests = diff.filter((one) => one.startsWith('+') && !one.startsWith('+++') && one.includes('test('));
const addedAsserts = diff.filter((one) => one.startsWith('+') && !one.startsWith('+++') && one.includes('assert.'));

console.log(`② 删掉的 test( 行 ${removedTests.length} 条 / 新增 ${addedTests.length} 条：`);
if (!ASSERTS_ONLY) {
    for (const line of removedTests) console.log(`   ${line}`);
}
console.log(`③ 删掉的 assert. 行 ${removedAsserts.length} 条 / 新增 ${addedAsserts.length} 条：`);
if (!ASSERTS_ONLY) {
    for (const line of removedAsserts) console.log(`   ${line}`);
}
console.log(`④ 新增 .skip( 行 ${addedSkips.length} 条（0 = 没有新增跳过）：`);
if (!ASSERTS_ONLY) {
    for (const line of addedSkips) console.log(`   ${line}`);
}

if (FULL) {
    // ★ 只贴**断言/用例**层面的增删（注释行不贴），每行截到 100 字 ——
    //   目的是判「删掉的那条是不是被更严的替换了」，不是贴整份 diff。
    const keep = (line) => (ASSERTS_ONLY
        ? (line.includes('assert.') || line.includes('test('))
        : (line.includes('assert.')
            || line.includes('test(')
            || line.includes('apply(ctx')
            || line.includes('reduceGoalQueue')
            || line.includes('failedQueues')));
    console.log(`⑤ 断言/用例层面的增删对照（--full${ASSERTS_ONLY ? ' --asserts-only' : ''}）：`);
    let currentFile = '';
    // ★ --asserts-only：每条「删掉的断言」只配**第一条**「新增的断言」贴出来（体积减半）——
    //   条数已经在 ②③ 里给全了，这里只需要看得见「删掉的那条被什么替换了」。
    let paired = false;
    for (const line of diff) {
        if (line.startsWith('+++ b/')) {
            currentFile = line.slice(6);
            continue;
        }
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
        if (!line.startsWith('+') && !line.startsWith('-')) continue;
        if (!keep(line)) continue;
        if (ASSERTS_ONLY && line.startsWith('+')) {
            if (paired) continue;
            paired = true;
        } else if (line.startsWith('-')) {
            paired = false;
        }
        const text = line.slice(0, 78);
        if (currentFile !== '') {
            console.log(`   [${currentFile}]`);
            currentFile = '';
        }
        console.log(`   ${text}`);
    }
}
