#!/usr/bin/env node
/**
 * 紧凑读数脚本：跑一遍 `test/index.js`，**首行**就给出可核对的三个数字。
 *
 * ★ 为什么需要它（2026-11-09 真机缺陷 A6）：
 *   `node test/index.js` 绿的时候会打印 600+ 行 `✔`，汇总在**最后**。
 *   验收员（二审）看到一大片输出、又不读末尾，就会判「证据不够」——
 *   于是明明全绿的证据被退回来补证，白烧两轮（补证 2 次就升级给用户）。
 *   这个脚本把结论压成一行放在**最前面**：`TESTS n / PASS n / FAIL n`。
 *
 * 规矩：
 *   - 只跑**常量命令**（`process.execPath` + `test/index.js`），不接受任何外部输入
 *     （没有 argv 解析、没有 shell 拼接 —— 不给「传个参数就换一条命令」留口子）。
 *   - `fail > 0`、`pass < 下限`、或**解析不到**这三个数字 —— 一律 exit 1
 *     （宁可红，也不要给一个「看着像通过」的假读数）。
 *   - 上限 657 是**下限不是目标**：新增用例只会让它更大，不会被这个脚本当成失败。
 *
 * 用法：
 *     node scripts/verify-tests.mjs
 * 退出码：0 = 全绿且条数达标；1 = 有失败 / 条数不足 / 读数解析不到。
 */

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** 测试条数下限（2026-11-09 基线 657；只许更大，不许更小）。 */
const MIN_PASS = 657;

const PLUGIN_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RUNNER = path.join(PLUGIN_ROOT, 'test', 'index.js');
const TIMEOUT_MS = 5 * 60 * 1000;
const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * 从测试输出里抠出 `tests` / `pass` / `fail` 三个数字（node:test 的汇总区）。
 *
 * ★ 只认**最后一段**汇总：某些用例会自己再起一个子测试进程，它的汇总行也会出现在
 *   同一份输出里；取最后一次出现的那组才是本次真实读数（取第一组会把子运行的
 *   数字误当结论 —— 这是实测抓到的坑）。
 *
 * @param {string} text 子进程的合并输出。
 * @returns {{tests: number, pass: number, fail: number}|null} 解析不到返回 null。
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
    return { tests, pass, fail };
}

/**
 * 跑一遍测试入口并给出一行读数 + 退出码。
 *
 * @returns {Promise<number>} 进程退出码。
 */
function main() {
    return new Promise((resolve) => {
        execFile(
            process.execPath,
            [RUNNER],
            // ★ 不指定 cwd：**继承调用者的工作目录**（就是验收命令 `node test/index.js`
            //   跑的那个目录 —— 工作区根）。实测踩过：把 cwd 设成插件根会让 4 条
            //   「按工作区根算相对路径」的用例失败，读数变成 662/4，与真机不符。
            { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true },
            (error, stdout, stderr) => {
                const output = `${stdout ?? ''}${stderr ?? ''}`;
                const counts = readCounts(output);
                if (counts === null) {
                    // ★ 解析不到就不许「看着像通过」：首行明说没读到读数，exit 1。
                    process.stdout.write('TESTS ? / PASS ? / FAIL ?\n');
                    process.stdout.write(`读数解析失败：没在输出里找到 tests / pass / fail 汇总（退出码 ${error?.code ?? 0}）。\n`);
                    process.stdout.write(`下限：TESTS ${MIN_PASS} / PASS ${MIN_PASS} / FAIL 0\n`);
                    resolve(1);
                    return;
                }
                process.stdout.write(
                    `TESTS ${counts.tests} / PASS ${counts.pass} / FAIL ${counts.fail}\n`,
                );
                // ★ 自洽性：tests 必须等于 pass + fail。不自洽 = 输出里混了别的汇总，
                //   这时给出的任何结论都不可信 —— 直接判失败，不许「看着像通过」。
                if (counts.tests !== counts.pass + counts.fail) {
                    process.stdout.write(
                        `读数不自洽：tests=${counts.tests} ≠ pass+fail=${counts.pass + counts.fail}\n`,
                    );
                    process.stdout.write(`下限：TESTS ${MIN_PASS} / PASS ${MIN_PASS} / FAIL 0\n`);
                    resolve(1);
                    return;
                }
                // ★ 第二行写「下限」：验收员既能看到本次真实读数，也能看到达标线没被放宽。
                process.stdout.write(`下限：TESTS ${MIN_PASS} / PASS ${MIN_PASS} / FAIL 0\n`);
                const childCode = typeof error?.code === 'number' ? error.code : 0;
                const problems = [];
                if (counts.fail > 0) problems.push(`有 ${counts.fail} 条失败`);
                if (counts.pass < MIN_PASS) problems.push(`通过数 ${counts.pass} 低于下限 ${MIN_PASS}`);
                if (childCode !== 0) problems.push(`测试进程退出码 ${childCode}`);
                if (problems.length > 0) {
                    process.stdout.write(`结论：未通过 —— ${problems.join('；')}\n`);
                    resolve(1);
                    return;
                }
                process.stdout.write('结论：通过（全绿且条数达标）\n');
                resolve(0);
            },
        );
    });
}

main().then((code) => {
    process.exitCode = code;
});
