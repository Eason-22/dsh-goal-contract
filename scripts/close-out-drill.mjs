#!/usr/bin/env node
/**
 * ★★★ t199（机制接线）：**收口机制演练** —— 证明三条机制**真会拦**（不是只写文档）。
 *
 * ★ 为什么要有演练（§15「机制要能自己验证」）：
 *   t197 把三条机制写出来了，但**没人会在正确时机跑它们** —— 更糟的是：
 *   **没人证明它们真会拦**。今天的三次事故（越界 8 次靠人工追认、窗口被破 2 次产生幻红、
 *   基线脏过一次）都是「以为有机制、其实没人跑」的变体。
 *   ⇒ 这个演练在**临时 git 仓**里把三条机制各触发一次「故障」，
 *     用**真实入口**（`scripts/close-out.mjs` 子进程 ⇒ 真实退出码）跑，
 *     断言「**它确实拦住了**」—— 三条都拦不住 ⇒ 演练**自己失败**（非零退出）。
 *
 * ★ 为什么在**临时仓**里跑（不碰真仓库）：
 *   演练要故意把仓搞脏（改文件、越界、脏基线）—— 在真仓里做就是自伤。
 *   ⇒ `fs.mkdtemp` 出一个临时目录 → `git init` → 提交一次 → 在里面演。
 *
 * 用法：
 *     node scripts/close-out-drill.mjs            # 三条都演一遍
 *     node scripts/close-out-drill.mjs --keep     # 演完不删临时仓（排查用）
 *
 * ★ 退出码：0 = 三条机制**都拦住了**（演练通过）；1 = 有一条**没拦住**（机制坏了）；
 *   2 = 演练自己跑不起来（环境问题）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandboxOnce } from '../test/_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({
    kind: 'test',
    owner: 'dsh-goal-contract',
    label: 'scripts/close-out-drill.mjs',
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..');
const ENTRY = path.join(HERE, 'close-out.mjs');
const KEEP = process.argv.includes('--keep');

/**
 * 在临时仓里跑一条只读 git 命令。
 *
 * @param {string} repo 仓根。
 * @param {string[]} args git 参数。
 * @returns {string} stdout。
 */
function git(repo, args) {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * 跑一次收口入口（**真实子进程** ⇒ 真实退出码）。
 *
 * @param {string} repo 仓根。
 * @param {string[]} args 入口参数。
 * @returns {{code: number, out: string}} 退出码 + 合并输出。
 */
function runEntry(repo, args) {
    try {
        const out = execFileSync(process.execPath, [ENTRY, ...args, '--repo', repo], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { code: 0, out: String(out) };
    } catch (error) {
        return {
            code: Number(error?.status ?? 1),
            out: `${error?.stdout ?? ''}${error?.stderr ?? ''}`,
        };
    }
}

/**
 * 演一个场景：跑入口、断言它**拦住了**。
 *
 * @param {object} one 场景。
 * @param {string} one.name 场景名。
 * @param {string[]} one.args 入口参数。
 * @param {string} one.expect 输出里必须出现的字样。
 * @param {boolean} one.expectBlocked 期望「被拦」（退出码非 0）。
 * @returns {{name: string, ok: boolean, code: number, tail: string}} 读数。
 */
function drillOne(one) {
    const result = runEntry(one.repo, one.args);
    const tail = result.out.trim().split('\n').slice(-1)[0] ?? '';
    const blocked = result.code !== 0;
    const said = result.out.includes(one.expect);
    const ok = (blocked === one.expectBlocked) && said;
    return { name: one.name, ok, code: result.code, tail };
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-closeout-drill-'));
const results = [];
try {
    git(root, ['init', '-q']);
    git(root, ['config', 'user.email', 'drill@example.invalid']);
    git(root, ['config', 'user.name', 'drill']);
    // ★ 照抄真仓的 `.gitignore`（`.work/` 是本机干活的临时目录，真仓里它**已被忽略**）。
    //   不照抄的话：演练自己写下的锁文件会被 `git status` 看成「未跟踪文件」⇒
    //   基线检查永远说「工作区不干净」⇒ 演练的对照组会假红（不是机制坏了，是演练不像真仓）。
    fs.writeFileSync(path.join(root, '.gitignore'), '.work/\n', 'utf8');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n', 'utf8');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b\n', 'utf8');
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'drill base']);

    /* ── 场景 ①：写区越界且没有追认 ⇒ 收口必须失败并点名那个文件 ─────────── */
    fs.writeFileSync(path.join(root, 'b.txt'), 'b changed\n', 'utf8');
    results.push(drillOne({
        name: '越界且没追认 ⇒ 收口失败',
        repo: root,
        args: ['scope', '--scope', 'a.txt'],
        expect: 'b.txt',
        expectBlocked: true,
    }));
    git(root, ['checkout', '--', 'b.txt']);

    /* ── 场景 ②：验证窗口内改了仓 ⇒ 结论字节失效（锁核对必须非零退出）──────── */
    const lock = runEntry(root, ['lock', '--topic', '演练窗口']);
    if (lock.code !== 0) {
        results.push({ name: '派验证前写锁', ok: false, code: lock.code, tail: lock.out.trim().split('\n').slice(-1)[0] });
    } else {
        // ★ 把「锁记下了哪三样」印出来（HEAD + 指纹 + 主题）—— 收口的人要看得见锁的是哪份字节。
        console.log(`  ✔ 锁记下的三样：${lock.out.trim().split('\n').slice(0, 2).join(' ｜ ')}`);
        fs.writeFileSync(path.join(root, 'a.txt'), 'a changed in window\n', 'utf8');
        results.push(drillOne({
            name: '窗口内改仓 ⇒ 结论字节失效',
            repo: root,
            args: ['check'],
            expect: '字节失效',
            expectBlocked: true,
        }));
        git(root, ['checkout', '--', 'a.txt']);
        runEntry(root, ['unlock']);
    }

    /* ── 场景 ③：脏基线（工作区不干净）⇒ 拒绝收口 ────────────────────────── */
    fs.writeFileSync(path.join(root, 'a.txt'), 'a dirty\n', 'utf8');
    results.push(drillOne({
        name: '脏基线 ⇒ 拒绝收口',
        repo: root,
        args: ['baseline'],
        expect: '拒绝收口',
        expectBlocked: true,
    }));
    git(root, ['checkout', '--', 'a.txt']);

    /* ── 对照组：仓干净、锁没开、没越界 ⇒ 三条都**放行**（机制不能见谁都拦）── */
    results.push(drillOne({
        name: '对照：干净的仓 ⇒ 放行',
        repo: root,
        args: ['baseline'],
        expect: '可作证据',
        expectBlocked: false,
    }));

    /* ── 三条 npm 命令的**实跑退出码**（证明 package.json 那三条真的接上了）── */
    // ★ Windows 上 npm 是 .cmd 垫片 ⇒ 直接 execFileSync('npm.cmd') 拿不到输出；
    //   走 cmd.exe /c 才跑得起来（否则读数全是 npm 自己的失败码，不是脚本的）。
    const npmRun = (name, extra) => {
        const bin = process.platform === 'win32' ? 'cmd.exe' : 'npm';
        const args = process.platform === 'win32'
            ? ['/c', 'npm', 'run', '--silent', name, '--', ...extra, '--repo', root]
            : ['run', '--silent', name, '--', ...extra, '--repo', root];
        try {
            const out = execFileSync(bin, args, {
                cwd: PLUGIN_ROOT,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return { code: 0, out: String(out) };
        } catch (error) {
            return {
                code: Number(error?.status ?? 1),
                out: `${error?.stdout ?? ''}${error?.stderr ?? ''}`,
            };
        }
    };
    const npmRuns = [
        ['check:lock', [], 0],
        ['check:baseline', [], 1],
        ['check:scope', ['--scope', 'a.txt'], 1],
    ];
    for (const [name, extra, want] of npmRuns) {
        // ★ 先把仓弄成「脏 + 越界」，好让三条命令分别演示「放行 / 拦」两种结局。
        fs.writeFileSync(path.join(root, 'b.txt'), 'b dirty\n', 'utf8');
        const run = npmRun(name, extra);
        const tail = run.out.trim().split('\n').slice(-1)[0] ?? '';
        const ok = run.code === want;
        results.push({ name: `npm run ${name}（预期退出码 ${want}）`, ok, code: run.code, tail });
        git(root, ['checkout', '--', 'b.txt']);
    }
} catch (error) {
    console.error(`演练自己跑不起来（环境问题，不是机制坏了）：${error?.message ?? error}`);
    if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
    process.exit(2);
}

console.log(`演练仓：${root}`);
for (const one of results) {
    console.log(`  ${one.ok ? '✔' : '✘'} ${one.name}（退出码 ${one.code}）${one.tail}`);
}
const failed = results.filter((one) => !one.ok);
if (!KEEP) fs.rmSync(root, { recursive: true, force: true });
console.log(failed.length === 0
    ? `演练结论：三条机制**都真会拦**（${results.length} 个场景全过）。`
    : `演练结论：**${failed.length} 条机制没拦住**（${failed.map((one) => one.name).join('、')}）—— 机制坏了。`);
process.exit(failed.length === 0 ? 0 : 1);
