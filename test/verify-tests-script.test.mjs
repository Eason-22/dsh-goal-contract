/**
 * 证据脚本 `scripts/verify-tests.mjs` 的**回归用例**（t101）。
 *
 * ★ 为什么必须有这条（t97 的教训）：
 *   那个脚本曾经恒 exit 1 —— 它的自洽式只认 `tests == pass + fail`，
 *   而仓里长期有 1 条 skipped ⇒ 差 1 ⇒ 永远「不自洽」⇒ 永远红。
 *   后果：谁拿它当验收证据，都会把「全绿」误判成「有失败」⇒ 污染所有人的证据链。
 *
 *   而这类「**证据脚本被改坏了**」的缺陷，最需要的就是一条用例钉住：
 *   下次谁动它（哪怕只是改个阈值、改个读数格式），坏了当场变红，
 *   而不是等到收口验收时才发现「读数不可信」。
 *
 * ★ 三条行为（各有用例）：
 *   ① 有失败 ⇒ exit 1（不许被改成永远绿）
 *   ② 全过且条数达标 ⇒ exit 0（也不许永远红）
 *   ③ 1 通过 + 1 skipped ⇒ exit 0，且读数里看得到 `SKIPPED 1`
 *      （skip 不算失败、也不被吞掉）
 *
 * ★ 夹具是**微型**的（每个夹具 1~2 条 test，跑一遍约 0.2 秒 ⇒ 整条用例约 1 秒）：
 *   **不许拿真仓全量当夹具**（40 秒级，而且会让本用例跟着仓里别的用例数量漂）。
 *   跑一次夹具超过 30 秒就当场判红（这条断言就是防「有人偷偷换成真仓全量」）。
 *
 * ★ 下限常量（657）在夹具里被**改成小值**（只改这一个常量，其余逻辑逐字照抄），
 *   所以本用例**不依赖仓里其它用例的数量** —— 以后加用例也不会让它误红。
 *   补丁没打上（生产脚本改了写法）时夹具会**当场报错**，不会默默跑成别的样子。
 *
 * ★ 不许用 sleep 等时序：这里全靠**退出码 + 输出读数**判定，夹具跑完就出结果。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/verify-tests-script.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.dirname(HERE);
const SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'verify-tests.mjs');

/** 生产脚本里「通过数下限」那行的写法（夹具要把它改成小值）。 */
const MIN_PASS_LINE = 'const MIN_PASS = 657;';
/** 夹具用的下限（微型夹具只有 1~2 条用例，够用即可）。 */
const FIXTURE_MIN_PASS = 1;
/** 跑一个夹具的时限（超过就判红：防「有人把夹具换成真仓全量」）。 */
const FIXTURE_TIMEOUT_MS = 30000;

/**
 * 造一个**微型夹具**：把生产脚本逐字复制到临时目录（只把下限常量改成小值），
 * 并给它一份只含 1~2 条 test 的 runner。
 *
 * ★ 复制而不是改生产脚本：生产脚本的「只跑常量命令、不接受外部输入」这条规矩
 *   不许为了测试而开口子（那会给「传个参数就换一条命令」留后门）。
 *   夹具里那份是**逐字照抄 + 只改下限常量**的副本 ⇒ 测的仍是生产逻辑。
 *
 * @param {string} runner 夹具 runner（test/index.js）的内容。
 * @returns {{dir: string, run: () => {code: number, output: string, elapsedMs: number}, cleanup: () => void}}
 */
function makeFixture(runner) {
    const source = fs.readFileSync(SCRIPT, 'utf8');
    assert.ok(
        source.includes(MIN_PASS_LINE),
        `★ 生产脚本的下限常量写法变了（找不到「${MIN_PASS_LINE}」）`
        + ' ⇒ 本用例的夹具要跟着改（否则夹具会拿真仓的 657 当下限）',
    );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-verify-tests-'));
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
    fs.writeFileSync(
        path.join(dir, 'scripts', 'verify-tests.mjs'),
        source.replace(MIN_PASS_LINE, `const MIN_PASS = ${FIXTURE_MIN_PASS};`),
        'utf8',
    );
    fs.writeFileSync(path.join(dir, 'test', 'index.js'), runner, 'utf8');
    return {
        dir,
        run() {
            const startedAt = Date.now();
            // ★ 关键：`node --test` 会给测试进程设 `NODE_TEST_CONTEXT=child-v8`，
            //   子进程继承它就会改走「测试子进程」协议（**不打印 ℹ 汇总行**）
            //   ⇒ 脚本读不到 tests/pass/fail 读数。夹具必须把它摘掉，
            //   让夹具像平常在命令行里那样跑（生产脚本在真实命令行里就是那样）。
            const env = { ...process.env };
            delete env.NODE_TEST_CONTEXT;
            const result = spawnSync(
                process.execPath,
                [path.join(dir, 'scripts', 'verify-tests.mjs')],
                { encoding: 'utf8', cwd: PLUGIN_ROOT, env },
            );
            const elapsedMs = Date.now() - startedAt;
            assert.ok(
                elapsedMs < FIXTURE_TIMEOUT_MS,
                `★ 夹具跑了 ${elapsedMs}ms（上限 ${FIXTURE_TIMEOUT_MS}ms）`
                + ' ⇒ 夹具不许拿真仓全量当输入（那是 40 秒级）',
            );
            return { code: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}`, elapsedMs };
        },
        cleanup() {
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}

/** 一份「全过」的夹具 runner（两条 test）。 */
const ALL_PASS_RUNNER = [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "test('通过的那条', () => { assert.equal(1, 1); });",
    "test('也通过的那条', () => { assert.equal('a', 'a'); });",
].join('\n');

test('★ 证据脚本：有失败 ⇒ exit 1（不许被改成永远绿）', () => {
    const fixture = makeFixture([
        "const { test } = require('node:test');",
        "const assert = require('node:assert/strict');",
        "test('通过的那条', () => { assert.equal(1, 1); });",
        "test('故意弄红的那条', () => { assert.equal(1, 2, '故意失败'); });",
    ].join('\n'));
    try {
        const { code, output } = fixture.run();
        assert.equal(code, 1, `★ 有失败必须 exit 1（实际 ${code}）\n${output}`);
        assert.match(output, /有 1 条失败/u, '★ 结论行必须点名失败条数');
        assert.match(output, /FAIL 1/u, '★ 读数里必须看得到失败数');
    } finally {
        fixture.cleanup();
    }
});

test('★ 证据脚本：全过且条数达标 ⇒ exit 0（也不许永远红）', () => {
    const fixture = makeFixture(ALL_PASS_RUNNER);
    try {
        const { code, output } = fixture.run();
        assert.equal(code, 0, `★ 全过必须 exit 0（实际 ${code}）\n${output}`);
        assert.match(output, /结论：通过/u, '★ 结论行要说清「通过」');
        assert.match(output, /FAIL 0/u, '★ 读数里必须看得到失败数是 0');
    } finally {
        fixture.cleanup();
    }
});

test('★ 证据脚本：1 通过 + 1 skipped ⇒ exit 0，且读数里看得到 SKIPPED 1（skip 不算失败、也不被吞掉）', () => {
    const fixture = makeFixture([
        "const { test } = require('node:test');",
        "const assert = require('node:assert/strict');",
        "test('通过的那条', () => { assert.equal(1, 1); });",
        "test.skip('被跳过的那条（模拟仓里长期那 1 条 skipped）', () => { assert.equal(1, 2); });",
    ].join('\n'));
    try {
        const { code, output } = fixture.run();
        assert.equal(code, 0, `★ skip 不算失败 ⇒ 必须 exit 0（实际 ${code}）\n${output}`);
        assert.match(output, /SKIPPED 1/u, '★ skipped 必须出现在读数里（不许被吞掉）');
        assert.match(output, /FAIL 0/u, '★ skipped 不许被算成失败');
        assert.match(output, /结论：通过/u, '★ 只有 skip 时结论仍应是「通过」');
    } finally {
        fixture.cleanup();
    }
});

test('★ 证据脚本：输出契约没坏（前半是「CMD 原文 + TESTS/PASS/FAIL/SKIPPED 读数」）', () => {
    const fixture = makeFixture(ALL_PASS_RUNNER);
    try {
        const { output } = fixture.run();
        const lines = output.trim().split('\n');
        assert.match(lines[0] ?? '', /^CMD: /u, '★ 首行必须是命令原文');
        assert.match(
            lines[1] ?? '',
            /^TESTS \d+ \/ PASS \d+ \/ FAIL \d+ \/ SKIPPED \d+$/u,
            '★ 第二行必须是四项读数（TESTS / PASS / FAIL / SKIPPED）',
        );
    } finally {
        fixture.cleanup();
    }
});
