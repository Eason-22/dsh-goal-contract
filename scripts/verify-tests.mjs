#!/usr/bin/env node
/**
 * 紧凑读数脚本：跑一遍 `test/index.js`，**首行**就给出可核对的读数。
 *
 * ★ 为什么需要它（2026-11-09 真机缺陷 A6）：
 *   `node test/index.js` 绿的时候会打印 600+ 行 `✔`，汇总在**最后**。
 *   验收员（二审）看到一大片输出、又不读末尾，就会判「证据不够」——
 *   于是明明全绿的证据被退回来补证，白烧两轮（补证 2 次就升级给用户）。
 *   这个脚本把结论压成几行放在**最前面**：`CMD` 原文 + `TESTS / PASS / FAIL / SKIPPED`。
 *
 * ★★ 2026-12-10（t97）修掉的**恒红**：
 *   原来的自洽式判「tests == pass + fail」，而仓里**长期有 1 条 skipped**
 *   （一条不适用于本机的用例）⇒ tests 永远比 pass + fail 多 1
 *   ⇒ 读数永远「不自洽」⇒ **这个脚本恒定 exit 1**。
 *   后果：谁拿它当验收证据都会把「全绿」误判成「有失败」—— 污染所有人的证据链。
 *   修法：自洽式改成 `tests == pass + fail + skipped + cancelled + todo`
 *   （这四项在 node:test 里是**互斥**的终态；suites 单独统计，不进 tests）。
 *   ★ skipped **不算失败**，但**单独报出来**（不吞掉）：读数行里永远带 SKIPPED。
 *
 * 规矩：
 *   - 只跑**常量命令**（`process.execPath` + `test/index.js`），不接受任何外部输入
 *     （没有 argv 解析、没有 shell 拼接 —— 不给「传个参数就换一条命令」留口子）。
 *   - `fail > 0`、`pass < 下限`、读数**不自洽**、或**解析不到** ⇒ 一律 exit 1
 *     （宁可红，也不要给一个「看着像通过」的假读数）。
 *   - 下限 657 是**下限不是目标**：新增用例只会让它更大，不会被这个脚本当成失败。
 *   - ★ 它**不是永远绿**：有真失败时照样 exit 1（t97 的真机反证：把同一份脚本
 *     连同一份含真失败的 runner 放到临时目录里跑，它必须 exit 1 并点名失败条数）。
 *
 * 用法：
 *     node scripts/verify-tests.mjs
 * 退出码：0 = 全绿且条数达标；1 = 有失败 / 条数不足 / 读数不自洽 / 读数解析不到。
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
 * 从测试输出里抠出 `tests` / `pass` / `fail` / `skipped` / `cancelled` / `todo` 六个数字。
 *
 * ★ 只认**最后一段**汇总：某些用例会自己再起一个子测试进程，它的汇总行也会出现在
 *   同一份输出里；取最后一次出现的那组才是本次真实读数（取第一组会把子运行的
 *   数字误当结论 —— 这是实测抓到的坑）。
 *
 * @param {string} text 子进程的合并输出。
 * @returns {{tests: number, pass: number, fail: number, skipped: number,
 *            cancelled: number, todo: number}|null} 解析不到返回 null。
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
    // ★ skipped / cancelled / todo 允许「没这一行」（老版本 node 的汇总没这几项）⇒ 缺就当 0。
    return {
        tests,
        pass,
        fail,
        skipped: pick('skipped') ?? 0,
        cancelled: pick('cancelled') ?? 0,
        todo: pick('todo') ?? 0,
    };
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
                // ★ 首行打**这条命令的原文**：读数必须能对上命令（不许只给一个数字）。
                process.stdout.write('CMD: node test/index.js\n');
                if (counts === null) {
                    // ★ 解析不到就不许「看着像通过」：首行明说没读到读数，exit 1。
                    process.stdout.write('TESTS ? / PASS ? / FAIL ? / SKIPPED ?\n');
                    process.stdout.write(`读数解析失败：没在输出里找到 tests / pass / fail 汇总（退出码 ${error?.code ?? 0}）。\n`);
                    process.stdout.write(`下限：TESTS ${MIN_PASS} / PASS ${MIN_PASS} / FAIL 0\n`);
                    resolve(1);
                    return;
                }
                process.stdout.write(
                    `TESTS ${counts.tests} / PASS ${counts.pass} / FAIL ${counts.fail} / SKIPPED ${counts.skipped}\n`,
                );
                // ★ 自洽性：tests 必须等于 pass + fail + skipped + cancelled + todo
                //   （这四项在 node:test 里是**互斥**的终态；suites 单独统计，不进 tests）。
                //   不自洽 = 输出里混了别的汇总 ⇒ 这时给出的任何结论都不可信 —— 直接判失败。
                const sum = counts.pass + counts.fail + counts.skipped + counts.cancelled + counts.todo;
                if (counts.tests !== sum) {
                    process.stdout.write(
                        `读数不自洽：tests=${counts.tests} ≠ pass+fail+skipped+cancelled+todo=${sum}\n`,
                    );
                    process.stdout.write(`下限：TESTS ${MIN_PASS} / PASS ${MIN_PASS} / FAIL 0\n`);
                    resolve(1);
                    return;
                }
                // ★ skipped / cancelled / todo **不算失败**，但**单独报出来**（不许吞掉）：
                //   「有 1 条被跳过」是一条要让人看见的事实，不该消失在 pass 里。
                if (counts.skipped > 0 || counts.cancelled > 0 || counts.todo > 0) {
                    process.stdout.write(
                        `注意：skipped ${counts.skipped} 条 / cancelled ${counts.cancelled} 条`
                        + ` / todo ${counts.todo} 条（不算失败，但单独报出来，不吞掉）\n`,
                    );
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
