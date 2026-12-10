#!/usr/bin/env node
/**
 * 紧凑读数脚本：逐个跑**指定的测试文件**，把「命令 + tests/pass/fail 读数」放在**最前面**。
 *
 * ★ 为什么需要它（2026-12-10 t85 验收员退证据逼出来的）：
 *   `node --test test/xxx.test.mjs` 绿的时候，汇总行（tests / pass / fail）在**最末尾**；
 *   而验收员（二审）拿到的证据输出常常**中段被截断** ⇒ 末尾的汇总行看不见 ⇒
 *   明明全绿的证据被判「证据不够」，白烧一轮补证。
 *   这个脚本把结论压成**几行放在最前面**，口径与 scripts/verify-tests.mjs 一致。
 *
 * ★ 每份文件**单独跑一次** `node --test`（不是一个进程跑多份）——
 *   这样每一行的读数都对应**那一条命令**，逐条可核对。
 *
 * 规矩（与 scripts/verify-tests.mjs 同口径，刻意保持一致）：
 *   - 只跑**常量命令**（process.execPath + 命令行给的测试文件），不做 shell 拼接、
 *     不接受任何外部输入 ⇒ 不给「传个参数就能换一条命令」留口子；
 *   - fail > 0、或**解析不到**这三个数字 ⇒ 一律 exit 1
 *     （宁可红，也不要给一个「看着像通过」的假读数）；
 *   - 自洽性：tests 必须等于 pass + fail + skipped（**skipped 也要算进去** ——
 *     仓里长期有 1 条 skipped，不算进去就会把一次全绿误判成「读数不自洽」）。
 *
 * 用法：
 *     node scripts/verify-summary.mjs test/acceptance-reviewer.test.mjs
 *     node scripts/verify-summary.mjs test/a.test.mjs test/b.test.mjs
 * 退出码：0 = 全绿且读数自洽；1 = 有失败 / 读数解析不到 / 自相矛盾。
 */

import { execFile } from 'node:child_process';

const TIMEOUT_MS = 5 * 60 * 1000;
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * 从测试输出里抠出 `tests` / `pass` / `fail` / `skipped` 四个数字（node:test 的汇总区）。
 *
 * ★ 只认**最后一段**汇总：某些用例会自己再起一个子测试进程，它的汇总行也会出现在
 *   同一份输出里；取最后一次出现的那组才是本次真实读数（取第一组会把子运行的
 *   数字误当结论 —— 这是 scripts/verify-tests.mjs 实测踩到的坑）。
 *
 * @param {string} text 子进程的合并输出。
 * @returns {{tests: number, pass: number, fail: number, skipped: number}|null} 解析不到返回 null。
 */
function readCounts(text) {
    const pick = (label) => {
        const pattern = new RegExp(`^\\u2139 ${label} (\\d+)\\r?$`, 'gm');
        const values = [];
        for (const match of text.matchAll(pattern)) values.push(Number(match[1]));
        return values.length === 0 ? null : values[values.length - 1];
    };
    const tests = pick('tests');
    const pass = pick('pass');
    const fail = pick('fail');
    if (tests === null || pass === null || fail === null) return null;
    return { tests, pass, fail, skipped: pick('skipped') ?? 0 };
}

/**
 * 跑一份测试文件，返回读数。
 *
 * @param {string} file 测试文件路径（相对调用者的工作目录）。
 * @returns {Promise<{counts: object|null, code: number}>}
 */
function runOne(file) {
    return new Promise((resolve) => {
        execFile(
            process.execPath,
            ['--test', file],
            // ★ 不指定 cwd：**继承调用者的工作目录**（验收命令跑的那个目录）。
            { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true },
            (error, stdout, stderr) => {
                const output = `${stdout ?? ''}${stderr ?? ''}`;
                const code = typeof error?.code === 'number' ? error.code : 0;
                resolve({ counts: readCounts(output), code });
            },
        );
    });
}

/**
 * 跑完给定的测试文件，给出逐条读数 + 总退出码。
 *
 * @param {string[]} files 测试文件路径（相对调用者的工作目录）。
 * @returns {Promise<number>} 进程退出码。
 */
async function main() {
    const files = process.argv.slice(2);
    if (files.length === 0) {
        process.stdout.write('用法：node scripts/verify-summary.mjs <测试文件…>\n');
        return 1;
    }
    const problems = [];
    for (const file of files) {
        // ★ 把**这条命令原文**打出来：读数必须能对上命令（不许只给一个数字）。
        process.stdout.write(`CMD: node --test ${file}\n`);
        const { counts, code } = await runOne(file);
        if (counts === null) {
            process.stdout.write('TESTS ? / PASS ? / FAIL ?\n');
            process.stdout.write(`读数解析失败：没在输出里找到 tests / pass / fail 汇总（退出码 ${code}）。\n`);
            problems.push(`${file}：读数解析不到`);
            continue;
        }
        process.stdout.write(
            `TESTS ${counts.tests} / PASS ${counts.pass} / FAIL ${counts.fail} / SKIPPED ${counts.skipped}\n`,
        );
        // ★ 自洽性：tests = pass + fail + skipped（skipped 也算一条跑过的用例）。
        const sum = counts.pass + counts.fail + counts.skipped;
        if (counts.tests !== sum) {
            process.stdout.write(`读数不自洽：tests=${counts.tests} ≠ pass+fail+skipped=${sum}\n`);
            problems.push(`${file}：读数不自洽`);
            continue;
        }
        if (counts.fail > 0) problems.push(`${file}：有 ${counts.fail} 条失败`);
        if (code !== 0) problems.push(`${file}：测试进程退出码 ${code}`);
    }
    if (problems.length > 0) {
        process.stdout.write(`结论：未通过 —— ${problems.join('；')}\n`);
        return 1;
    }
    process.stdout.write(`结论：通过（${files.length} 条命令全绿）\n`);
    return 0;
}

main().then((code) => {
    process.exitCode = code;
});
