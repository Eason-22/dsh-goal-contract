#!/usr/bin/env node
/**
 * ★★★ t210 **自证演练**：写区核对**按单归属**真的能消除并行误报。
 *
 * ★ 要证明的三件事（对应验收条目）：
 *   ① 临时仓里造**两个并发改动**（A 单 base 之后改了 x，B 单改了 y）：
 *      A 单收口**只报 x、不报 y**（y 记成「不计入本单」）。
 *   ② 去掉起点（不给 --base / --base-manifest）⇒ **回到旧行为**（x、y 都算改动）
 *      并且打印「**无法按单归属**」+「改用 HEAD 比较」——不许静默误报。
 *   ③ 只给 `--base <commit>`（B 单的 y 已提交）⇒ 也只报 x（commit 口径同样可用）。
 *
 * ★ 为什么用**真实子进程**跑 CLI：测的是「人真会跑的那条命令」，
 *   不是我自己在内存里拼一个调用（那种测试永远绿，因为跳过了所有实参解析）。
 *
 * 用法：node scripts/write-scope-drill.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'write-scope-check.mjs');

/** 在临时仓里跑一条 git 命令。 */
function git(repo, args) {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** 跑一次写区核对 CLI，返回 {code, out}。 */
function runCli(repo, args) {
    try {
        const out = execFileSync(process.execPath, [CLI, ...args], {
            cwd: repo,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { code: 0, out };
    } catch (error) {
        return {
            code: typeof error?.status === 'number' ? error.status : 1,
            out: `${String(error?.stdout ?? '')}${String(error?.stderr ?? '')}`,
        };
    }
}

const failures = [];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scope-drill-'));
try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'drill@example.com']);
    git(repo, ['config', 'user.name', 'drill']);
    // ★ 照抄真仓的忽略规则：机制自己的快照放 .work/，不算改动
    //   （不照抄的话快照文件自己就是「未跟踪改动」⇒ 场景①永远多报一个）。
    fs.writeFileSync(path.join(repo, '.gitignore'), '.work/\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'x.txt'), 'x 的原始内容\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'y.txt'), 'y 的原始内容\n', 'utf8');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-q', '-m', 'c0']);

    /* ── 场景①：并行两个单 —— B 先改 y（未提交），A 随后拍起点再改 x ── */
    fs.writeFileSync(path.join(repo, 'y.txt'), 'y 被 B 单改了\n', 'utf8');   // B 单的在飞改动
    const snap = runCli(repo, ['--snapshot-base', '--task', 'A']);
    if (snap.code !== 0) failures.push(`场景①：拍起点快照失败（退出码 ${snap.code}）：\n${snap.out}`);
    if (!snap.out.includes('当时已脏的文件 1 个') || !snap.out.includes('y.txt')) {
        failures.push(`场景①：起点快照没记下 B 单已脏的 y.txt：\n${snap.out}`);
    }
    fs.writeFileSync(path.join(repo, 'x.txt'), 'x 被 A 单改了\n', 'utf8');   // A 单的改动

    const a = runCli(repo, ['--scope', 'x.txt', '--base', '.work/task-base.json']);
    if (a.code !== 0) failures.push(`场景①：A 单只改了写区内的 x，却非零退出（${a.code}）：\n${a.out}`);
    if (!a.out.includes('扫了 2 个实际改动的文件')) {
        failures.push(`场景①：应扫到 x、y 两个改动文件（真实数量要报出来）：\n${a.out}`);
    }
    if (!/不计入本单 1 个[^\n]*y\.txt/u.test(a.out)) {
        failures.push(`场景①：y.txt 必须记成「不计入本单（别的单的在飞改动）」：\n${a.out}`);
    }
    if (!/本单改动 1 个/u.test(a.out)) {
        failures.push(`场景①：本单改动必须只有 1 个（x）：\n${a.out}`);
    }
    if (/越界[^\n]*y\.txt/u.test(a.out)) {
        failures.push(`场景①：y.txt **不许**被算成本单越界（这就是 t206 那个误报）：\n${a.out}`);
    }

    /* ── 场景②：A 单越界（改了写区外的 z）⇒ 必须拦，且只点名 z ── */
    fs.writeFileSync(path.join(repo, 'z.txt'), 'z 是 A 单越界改的\n', 'utf8');
    const b = runCli(repo, ['--scope', 'x.txt', '--base', '.work/task-base.json']);
    if (b.code !== 1) failures.push(`场景②：A 单越界改 z.txt 必须非零退出（实际 ${b.code}）：\n${b.out}`);
    if (!/没有追认记录的越界文件 1 个/u.test(b.out) || !b.out.includes('z.txt')) {
        failures.push(`场景②：越界必须只点名 z.txt（不许把 y.txt 也算进去）：\n${b.out}`);
    }
    if (/没追认：y\.txt/u.test(b.out)) failures.push(`场景②：y.txt 又被误报了：\n${b.out}`);

    /* ── 场景③：不给起点 ⇒ 回到旧行为 + 明确提示 ── */
    const c = runCli(repo, ['--scope', 'x.txt']);
    if (c.code !== 1) failures.push(`场景③：没有起点时（旧行为）越界应非零退出（实际 ${c.code}）：\n${c.out}`);
    if (!c.out.includes('无法按单归属') || !c.out.includes('改用 HEAD 比较')) {
        failures.push(`场景③：没给起点必须明确提示「无法按单归属，改用 HEAD 比较」：\n${c.out}`);
    }
    if (!/没追认：y\.txt/u.test(c.out)) {
        failures.push(`场景③：旧行为下 y.txt 本来就会被算成越界（这条是要证明「旧口径确实会误报」）：\n${c.out}`);
    }

    /* ── 场景④：只给 commit（B 的 y 已提交）⇒ 也只报 x ── */
    // 先把 B 的 y 提交掉（模拟「别的单已经合并/提交」），再让 A 只改 x。
    git(repo, ['checkout', '--', 'x.txt']);
    fs.rmSync(path.join(repo, 'z.txt'), { force: true });
    git(repo, ['add', 'y.txt']);
    git(repo, ['commit', '-q', '-m', 'B 单：改 y']);
    const baseCommit = git(repo, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'x.txt'), 'x 又被 A 单改了\n', 'utf8');
    const d = runCli(repo, ['--scope', 'x.txt', '--base', baseCommit]);
    if (d.code !== 0) failures.push(`场景④：只给 commit 起点时应通过（实际 ${d.code}）：\n${d.out}`);
    if (!/扫了 1 个实际改动的文件/u.test(d.out)) {
        failures.push(`场景④：commit 起点口径下应只扫到 1 个改动（x）：\n${d.out}`);
    }

    /* ── 场景⑤：显式认领 —— 起点时就脏、但确实是本单改的文件 ── */
    fs.writeFileSync(path.join(repo, 'y.txt'), 'y 又被 A 单改了（认领）\n', 'utf8');
    const e1 = runCli(repo, ['--scope', 'x.txt', '--base', '.work/task-base.json']);
    if (/没追认：y\.txt/u.test(e1.out)) failures.push(`场景⑤：未认领时 y.txt 仍不该算本单越界：\n${e1.out}`);
    const e2 = runCli(repo, ['--scope', 'x.txt', '--base', '.work/task-base.json', '--claim', 'y.txt']);
    if (e2.code !== 1 || !/没追认：y\.txt/u.test(e2.out)) {
        failures.push(`场景⑤：--claim 认领后 y.txt 必须算本单改动（写区外 ⇒ 越界）：\n${e2.out}`);
    }

    console.log(`场景① A 单按起点收口 ⇒ 退出码 ${a.code}，只算 x，y 记成「不计入本单」`);
    console.log(`场景② A 单越界改 z ⇒ 退出码 ${b.code}，只点名 z`);
    console.log(`场景③ 不给起点 ⇒ 退出码 ${c.code}，明确提示「无法按单归属」并退回旧行为（y 被算越界）`);
    console.log(`场景④ 只给 commit 起点（B 已提交）⇒ 退出码 ${d.code}，只扫到 x`);
    console.log(`场景⑤ --claim 显式认领 ⇒ 退出码 ${e2.code}，认领的文件算本单`);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
    console.error('演练失败：');
    for (const one of failures) console.error(`  · ${one}`);
    process.exit(1);
}
console.log('演练通过：按单归属只统计本单改动；没有起点时明确提示并退回旧行为；--claim 显式认领可用。');
process.exit(0);
