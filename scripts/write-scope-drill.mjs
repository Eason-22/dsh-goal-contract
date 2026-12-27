#!/usr/bin/env node
/**
 * ★★★ t210 **自证演练**：写区核对**按单归属**真的能消除并行误报。
 *
 * ★★★ t219 再追加两个场景：**写者锁 ↔ 验证窗口的连线**（今天真实造成一次整窗作废）——
 *   ⑬ A 开着验证窗口 ⇒ B 拿写者锁**被拒并点名 A**；A 自己拿**允许**（自己的窗口，避免自锁死）；
 *      A unlock 后 B 才能拿。⑭ B 带 `--force` ⇒ 能拿，但必须打印「**你正在覆盖别人的验证窗口**」。
 *
 * ★★★ t214 再追加三个场景：**写者锁的 TTL** ——
 *   ⑩ TTL 内正常（status 不标失效）；⑪ 超 TTL ⇒ 标「**可能失效**」但**仍拒别人拿锁**
 *      （不许悄悄放：悄悄放会让两个人同时写）；⑫ 人工 `--force` 放掉后别人才能拿。
 *   ★ 超时怎么模拟：把锁文件里的 `at` 改成 5 小时前 —— 一个「老锁」在磁盘上就是这个样子，
 *     不需要给机制加测试专用开关。
 *
 * ★★★ t213 再追加两个场景：**写者锁** ——
 *   ⑧ A 占着写者锁时 B 想 acquire ⇒ **被拒并点名 A**；B 越权 release ⇒ 也被拒；
 *      A release 后 B 才能 acquire。**两单同时收口**（check / scope）⇒ 拒绝并说明。
 *   ★ 只读不受限：writer --status 随时可跑（审查/验证不需要锁），演练里断言它恒为 0。
 *
 * ★★★ t212 追加两个场景：**「开工一步到位」真的成立** ——
 *   ⑥ `close-out.mjs lock --task <单号>` 一个动作**锁窗口 + 拍起点**，收口时能按单归属；
 *   ⑦ `lock` **不带 --task** ⇒ 明确提示「没拍起点」，收口退回头比较并**打印警告**。
 *   ★ 为什么这也要演练：t210 的教训是「协议写了两步，人只记得第一步」——
 *     合并成一个动作之后**必须证明它真的一次做了两件事**，否则又回到靠记性。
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
import { createSandboxOnce } from '../test/_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({
    kind: 'test',
    owner: 'dsh-goal-contract',
    label: 'scripts/write-scope-drill.mjs',
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'write-scope-check.mjs');
const CLOSE_OUT = path.join(HERE, 'close-out.mjs');

/** 跑一次收口入口（lock / unlock / scope），返回 {code, out}。 */
function runCloseOut(repo, args) {
    try {
        const out = execFileSync(process.execPath, [CLOSE_OUT, ...args], {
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

    /* ── 场景⑥：开工一步到位 —— lock --task 顺手拍起点，收口能按单归属 ── */
    // 把工作区恢复干净（②③④⑤ 弄脏的东西全撤掉），再模拟「B 单先改 y（未提交）」。
    git(repo, ['checkout', '--', '.']);
    fs.rmSync(path.join(repo, 'z.txt'), { force: true });
    fs.rmSync(path.join(repo, '.work'), { recursive: true, force: true });
    fs.writeFileSync(path.join(repo, 'y.txt'), 'y 被 B 单改了（场景⑥）\n', 'utf8');
    const lockWith = runCloseOut(repo, ['lock', '--session', 'sess-A', '--task', 'A', '--repo', repo]);
    if (lockWith.code !== 0) failures.push(`场景⑥：lock --task 失败（退出码 ${lockWith.code}）：\n${lockWith.out}`);
    // ★ 两件事都要**在输出里点名**：窗口锁了 + 起点拍了（不许只做一件还说做了两件）。
    if (!lockWith.out.includes('验证窗口已锁')) failures.push(`场景⑥：输出里没点名「验证窗口已锁」：\n${lockWith.out}`);
    if (!lockWith.out.includes('本单起点已拍')) failures.push(`场景⑥：输出里没点名「本单起点已拍」：\n${lockWith.out}`);
    if (/这次只锁窗口、没拍单起点/u.test(lockWith.out)) failures.push(`场景⑥：带了 --task 却说「没拍单起点」：\n${lockWith.out}`);
    const snapFile = path.join(repo, '.work', 'task-base.json');
    if (!fs.existsSync(snapFile)) failures.push('场景⑥：带 --task 的 lock 必须真的写出 .work/task-base.json');
    else {
        const manifest = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
        if (manifest.taskId !== 'A') failures.push(`场景⑥：快照里的单号应是 A（实际 ${manifest.taskId}）`);
        if (!Array.isArray(manifest.dirty) || !manifest.dirty.some((one) => one.file === 'y.txt')) {
            failures.push(`场景⑥：快照必须记下 B 单已脏的 y.txt（实际 ${JSON.stringify(manifest.dirty)}）`);
        }
    }
    fs.writeFileSync(path.join(repo, 'x.txt'), 'x 被 A 单改了（场景⑥）\n', 'utf8');
    const s6 = runCli(repo, ['--scope', 'x.txt', '--base', '.work/task-base.json']);
    if (s6.code !== 0) failures.push(`场景⑥：lock 拍过起点后收口应通过（实际 ${s6.code}）：\n${s6.out}`);
    if (!/本单改动 1 个/u.test(s6.out)) failures.push(`场景⑥：收口应只算本单 1 个改动：\n${s6.out}`);
    runCloseOut(repo, ['unlock', '--repo', repo]);

    /* ── 场景⑦：lock 不带 --task ⇒ 明确提示「没拍起点」，收口退回 HEAD 比较并警告 ── */
    fs.rmSync(snapFile, { force: true });
    const lockWithout = runCloseOut(repo, ['lock', '--topic', '只看窗口', '--repo', repo]);
    if (lockWithout.code !== 0) failures.push(`场景⑦：lock（不带 --task）失败（${lockWithout.code}）：\n${lockWithout.out}`);
    if (!/这次只锁窗口、没拍单起点；收口时无法按单归属/u.test(lockWithout.out)) {
        failures.push(`场景⑦：不给 --task 必须明确提示「只锁窗口、没拍单起点；收口时无法按单归属」：\n${lockWithout.out}`);
    }
    if (fs.existsSync(snapFile)) failures.push('场景⑦：没给 --task 时**不该**写起点快照（否则「提示」就是假话）');
    const s7 = runCli(repo, ['--scope', 'x.txt']);
    if (!s7.out.includes('无法按单归属') || !s7.out.includes('改用 HEAD 比较')) {
        failures.push(`场景⑦：没有起点时收口必须警告「无法按单归属 / 改用 HEAD 比较」：\n${s7.out}`);
    }
    if (!/没追认：y.txt/u.test(s7.out)) {
        failures.push(`场景⑦：没有起点 ⇒ 回退到 HEAD 比较，y.txt 确实会被算越界（这是要证明的旧行为）：\n${s7.out}`);
    }
    runCloseOut(repo, ['unlock', '--repo', repo]);

    /* ── 场景⑧：写者锁 —— A 持有 ⇒ B 被拒并点名 A；越权 release 被拒；A 放后 B 可拿 ── */
    const wStatus0 = runCloseOut(repo, ['writer', '--status', '--repo', repo]);
    if (wStatus0.code !== 0) failures.push(`场景⑧：writer --status 必须恒为 0（只读不受限），实际 ${wStatus0.code}：\n${wStatus0.out}`);
    if (!wStatus0.out.includes('空')) failures.push(`场景⑧：开局写者锁应为空：\n${wStatus0.out}`);

    const wA = runCloseOut(repo, ['writer', '--task', 'A', '--acquire', '--session', 'sess-A', '--repo', repo]);
    if (wA.code !== 0) failures.push(`场景⑧：A acquire 应成功（实际 ${wA.code}）：\n${wA.out}`);
    if (!wA.out.includes('写者锁已拿到')) failures.push(`场景⑧：A acquire 输出未点名「写者锁已拿到」：\n${wA.out}`);

    const wB = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--repo', repo]);
    if (wB.code === 0) failures.push(`场景⑧：A 还占着，B acquire **必须**非零退出（实际 ${wB.code}）：\n${wB.out}`);
    if (!/写者锁被 \*\*A\*\*/u.test(wB.out)) failures.push(`场景⑧：B 被拒时必须**点名占用人 A**：\n${wB.out}`);

    const wBRelease = runCloseOut(repo, ['writer', '--task', 'B', '--release', '--repo', repo]);
    if (wBRelease.code === 0) failures.push(`场景⑧：B **不许**替 A 释放写者锁（实际 ${wBRelease.code}）：\n${wBRelease.out}`);
    if (!/不能替别人释放/u.test(wBRelease.out)) failures.push(`场景⑧：越权释放要说清「不能替别人释放」：\n${wBRelease.out}`);

    const wARelease = runCloseOut(repo, ['writer', '--task', 'A', '--release', '--repo', repo]);
    if (wARelease.code !== 0) failures.push(`场景⑧：A 自己 release 应成功（实际 ${wARelease.code}）：\n${wARelease.out}`);
    const wB2 = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--repo', repo]);
    if (wB2.code !== 0) failures.push(`场景⑧：A release 后 B **必须**能 acquire（实际 ${wB2.code}）：\n${wB2.out}`);
    runCloseOut(repo, ['writer', '--task', 'B', '--release', '--repo', repo]);

    /* ── 场景⑨：两单同时收口 ⇒ check / scope 都拒绝并说明 ── */
    runCloseOut(repo, ['writer', '--task', 'A', '--acquire', '--repo', repo]);
    const c9 = runCloseOut(repo, ['check', '--task', 'B', '--repo', repo]);
    if (c9.code === 0) failures.push(`场景⑨：A 占着写者锁时 B 跑 check **必须**非零退出（实际 ${c9.code}）：\n${c9.out}`);
    if (!/拒绝给结论/u.test(c9.out) || !/A/u.test(c9.out)) {
        failures.push(`场景⑨：check 拒绝时要说清「拒绝给结论」并点名 A：\n${c9.out}`);
    }
    const s9 = runCloseOut(repo, ['scope', '--scope', 'x.txt', '--task', 'B', '--repo', repo]);
    if (s9.code === 0) failures.push(`场景⑨：A 占着写者锁时 B 跑 scope **必须**非零退出（实际 ${s9.code}）：\n${s9.out}`);
    if (!/拒绝收口/u.test(s9.out)) failures.push(`场景⑨：scope 拒绝时要说清「拒绝收口」：\n${s9.out}`);
    // ★ 占用人自己收口不受影响（锁是「谁在写」，不是「谁不能收口」）。
    const self9 = runCloseOut(repo, ['scope', '--scope', 'x.txt', '--task', 'A', '--repo', repo]);
    if (/拒绝收口/u.test(self9.out)) failures.push(`场景⑨：占用人自己收口不该被写者锁拦：\n${self9.out}`);
    runCloseOut(repo, ['writer', '--task', 'A', '--release', '--repo', repo]);

    /* ── 场景⑩：TTL 内正常 —— status 不标「可能失效」，别人照样被拒 ── */
    const lockFile = path.join(repo, '.work', 'writer-lock.json');
    const wFresh = runCloseOut(repo, ['writer', '--task', 'A', '--acquire', '--repo', repo]);
    if (wFresh.code !== 0) failures.push(`场景⑩：A acquire 应成功（实际 ${wFresh.code}）：\n${wFresh.out}`);
    const sFresh = runCloseOut(repo, ['writer', '--status', '--repo', repo]);
    if (sFresh.code !== 0) failures.push(`场景⑩：status 必须恒为 0（只读），实际 ${sFresh.code}`);
    if (/可能失效/u.test(sFresh.out)) failures.push(`场景⑩：TTL 内的锁**不该**被标「可能失效」：\n${sFresh.out}`);
    if (!/已占 0 小时/u.test(sFresh.out)) failures.push(`场景⑩：status 要报「已占 N 小时」（刚拿应是 0）：\n${sFresh.out}`);

    /* ── 场景⑪：超 TTL ⇒ 标「可能失效」，但**仍拒别人拿锁**（不许悄悄放） ── */
    if (!fs.existsSync(lockFile)) failures.push('场景⑪：拿锁后锁文件应存在，否则无从模拟「老锁」');
    else {
        const old = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        old.at = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
        fs.writeFileSync(lockFile, `${JSON.stringify(old, null, 2)}\n`, 'utf8');
    }
    const sStale = runCloseOut(repo, ['writer', '--status', '--repo', repo]);
    if (!/可能失效/u.test(sStale.out)) failures.push(`场景⑪：超 TTL 的锁必须标「可能失效」：\n${sStale.out}`);
    if (!/已超 5 小时/u.test(sStale.out)) failures.push(`场景⑪：必须报「已超 N 小时」的真实读数：\n${sStale.out}`);
    if (!/占用人 A/u.test(sStale.out)) failures.push(`场景⑪：必须点名占用人：\n${sStale.out}`);
    if (!/--force/u.test(sStale.out)) failures.push(`场景⑪：必须提示人工 --force：\n${sStale.out}`);
    // ★ 核心断言：**标了失效也不许放**（悄悄放 = 两个人同时写）。
    const wStaleOthers = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--repo', repo]);
    if (wStaleOthers.code === 0) {
        failures.push(`场景⑪：超 TTL **不等于**可以拿 —— 别人 acquire 必须仍被拒（实际 ${wStaleOthers.code}）：\n${wStaleOthers.out}`);
    }
    if (!/写者锁被 \*\*A\*\*/u.test(wStaleOthers.out)) failures.push(`场景⑪：被拒时要点名占用人 A：\n${wStaleOthers.out}`);
    if (!fs.existsSync(lockFile)) failures.push('场景⑪：别人 acquire 被拒后，锁文件必须**还在**（没有被悄悄删掉）');
    const cStale = runCloseOut(repo, ['check', '--task', 'B', '--repo', repo]);
    if (cStale.code === 0) failures.push(`场景⑪：超 TTL 时 check 仍必须拒绝给结论（实际 ${cStale.code}）：\n${cStale.out}`);
    if (!/可能失效/u.test(cStale.out)) failures.push(`场景⑪：check 也要标「可能失效」：\n${cStale.out}`);

    /* ── 场景⑫：人工 --force 放掉后，别人才能拿 ── */
    const forced = runCloseOut(repo, ['writer', '--task', 'A', '--release', '--force', '--repo', repo]);
    if (forced.code !== 0) failures.push(`场景⑫：--force 放锁应成功（实际 ${forced.code}）：\n${forced.out}`);
    const wAfterForce = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--repo', repo]);
    if (wAfterForce.code !== 0) failures.push(`场景⑫：--force 放掉后 B **必须**能拿到（实际 ${wAfterForce.code}）：\n${wAfterForce.out}`);
    runCloseOut(repo, ['writer', '--task', 'B', '--release', '--repo', repo]);

    /* ── 场景⑬：写者锁必须检查验证窗口（别人在验 ⇒ 不许改；自己在验 ⇒ 允许） ── */
    const winA = runCloseOut(repo, ['lock', '--task', 'A', '--topic', 'A 在验', '--repo', repo]);
    if (winA.code !== 0) failures.push(`场景⑬：A 开验证窗口失败（${winA.code}）：\n${winA.out}`);
    const bBlocked = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--repo', repo]);
    if (bBlocked.code === 0) {
        failures.push(`场景⑬：A 在验证时 B 拿写者锁**必须**被拒（实际 ${bBlocked.code}）—— 这正是 t217 改 7 个文件的那条路：\n${bBlocked.out}`);
    }
    if (!/\*\*A\*\* 正开着验证窗口/u.test(bBlocked.out)) failures.push(`场景⑬：被拒时要**点名验证者 A**：\n${bBlocked.out}`);
    if (!/整窗作废/u.test(bBlocked.out)) failures.push(`场景⑬：要说清后果（改了 ⇒ 整窗作废）：\n${bBlocked.out}`);
    // ★ 验证者自己：先 lock 再 acquire 必须允许（否则自锁死）。
    const aSelf = runCloseOut(repo, ['writer', '--task', 'A', '--acquire', '--repo', repo]);
    if (aSelf.code !== 0) failures.push(`场景⑬：窗口主人 A **必须**能拿到写者锁（实际 ${aSelf.code}）：\n${aSelf.out}`);
    runCloseOut(repo, ['writer', '--task', 'A', '--release', '--repo', repo]);
    // A 关窗后 B 才能拿。
    runCloseOut(repo, ['unlock', '--repo', repo]);
    const bAfterUnlock = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--repo', repo]);
    if (bAfterUnlock.code !== 0) failures.push(`场景⑬：A unlock 后 B **必须**能拿（实际 ${bAfterUnlock.code}）：\n${bAfterUnlock.out}`);
    runCloseOut(repo, ['writer', '--task', 'B', '--release', '--repo', repo]);

    /* ── 场景⑭：--force 能越过，但必须**明确打印「你正在覆盖别人的验证窗口」** ── */
    runCloseOut(repo, ['lock', '--task', 'A', '--topic', 'A 又在验', '--repo', repo]);
    const bForced = runCloseOut(repo, ['writer', '--task', 'B', '--acquire', '--force', '--repo', repo]);
    if (bForced.code !== 0) failures.push(`场景⑭：带 --force 应能拿到写者锁（实际 ${bForced.code}）：\n${bForced.out}`);
    if (!/你正在覆盖别人的验证窗口/u.test(bForced.out)) {
        failures.push(`场景⑭：--force 越过验证窗口时必须**打印「你正在覆盖别人的验证窗口」**：\n${bForced.out}`);
    }
    runCloseOut(repo, ['writer', '--task', 'B', '--release', '--repo', repo]);
    runCloseOut(repo, ['unlock', '--repo', repo]);

    console.log(`场景① A 单按起点收口 ⇒ 退出码 ${a.code}，只算 x，y 记成「不计入本单」`);
    console.log(`场景② A 单越界改 z ⇒ 退出码 ${b.code}，只点名 z`);
    console.log(`场景③ 不给起点 ⇒ 退出码 ${c.code}，明确提示「无法按单归属」并退回旧行为（y 被算越界）`);
    console.log(`场景④ 只给 commit 起点（B 已提交）⇒ 退出码 ${d.code}，只扫到 x`);
    console.log(`场景⑤ --claim 显式认领 ⇒ 退出码 ${e2.code}，认领的文件算本单`);
    console.log(`场景⑥ lock --task ⇒ 一次做两件事（窗口已锁 + 起点已拍），收口只算本单 1 个改动`);
    console.log(`场景⑦ lock 不带 --task ⇒ 明确提示「没拍起点」，收口退回 HEAD 比较并警告（y 被算越界）`);
    console.log(`场景⑧ 写者锁：A 持有 ⇒ B 被拒并点名 A（${wB.code}）；B 越权 release 被拒；A 放后 B 可拿（${wB2.code}）`);
    console.log(`场景⑨ 两单同时收口 ⇒ check/scope 都拒绝并点名 A（${c9.code}/${s9.code}）；占用人自己收口不受影响`);
    console.log(`场景⑩ TTL 内 ⇒ status 不标失效（已占 0 小时）`);
    console.log(`场景⑪ 超 TTL（5 小时）⇒ 标「可能失效」+ 提示 --force，但 B acquire 仍被拒（${wStaleOthers.code}）、锁文件还在`);
    console.log(`场景⑫ 人工 --force 放掉 ⇒ B 才能拿到（${wAfterForce.code}）`);
    console.log(`场景⑬ A 开着验证窗口 ⇒ B 拿写者锁被拒并点名 A（${bBlocked.code}）；A 自己允许（${aSelf.code}）；A unlock 后 B 能拿（${bAfterUnlock.code}）`);
    console.log(`场景⑭ A 又开窗、B 带 --force ⇒ 拿到（${bForced.code}）且打印「你正在覆盖别人的验证窗口」`);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
    console.error('演练失败：');
    for (const one of failures) console.error(`  · ${one}`);
    process.exit(1);
}
console.log('演练通过：按单归属只统计本单改动；没有起点时明确提示并退回旧行为；--claim 显式认领可用；'
    + 'lock --task 一个动作做两件事（锁窗口 + 拍起点），不带 --task 时明确提示没拍；'
    + '写者锁：同一 worktree 同时只有一个写者，别人 acquire 被拒并点名，两单同时收口被拒；'
    + 'TTL 超时只标「可能失效」不自动放，必须人工 --force；'
    + '验证窗口开着时写者锁也要拒（点名验证者），窗口主人自己允许，--force 会打印覆盖警告。');
process.exit(0);
