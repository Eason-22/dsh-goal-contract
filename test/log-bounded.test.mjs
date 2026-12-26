/**
 * t62：探针降噪 + 追加型日志封顶轮转（**唯一写入口** `appendBoundedLine`）。
 *
 * 钉住五件事：
 *   ① 投影探针**不再往宿主 stderr 打**（默认一行都没有）；要打得显式开 debug 开关，且**限频**；
 *   ② 探针日志路径**跟着 stateDir 走**（不再写死 `C:/Users/Administrator/...`）；
 *   ③ 单文件封顶（默认 10MB）+ 保留 3 份，超限**轮转**（`.1` / `.2` / `.3`）；
 *   ④ 注入审计（`appendInjectionAudit`）走**同一个** helper ⇒ 同样封顶轮转；
 *   ⑤ 写侧是**非阻塞**的（`appendBoundedLine` 返回 true 只表示「被接受」，落盘要 flush）；
 *      读侧 `readInjectionAuditFile(stateDir, 200)` 的 200 行口径**照旧**。
 *
 * ★ 为什么这些用例必须存在：上限/轮转是「跑久了才炸」的那类问题 ——
 *   没有用例钉住，下一次有人把 `appendFileSync` 加回来也没人发现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    LOG_KEEP_FILES,
    LOG_MAX_BYTES,
    PROJ_PROBE_LOG_NAME,
    appendBoundedLine,
    flushBoundedAppends,
    projProbeLogPath,
    readInjectionAuditFile,
} from '../src/state-route.js';
import {
    configureProjProbe,
    projProbeEmit,
    projProbeLogFilePath,
} from '../src/projection.js';
import { appendInjectionAudit, injectionAuditLogPath } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/log-bounded.test.mjs' });

/** 造一个一次性临时目录（用例结束自己删）。 */
function tempDir(tag) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-gc-t62-${tag}-`));
    return dir;
}

/** 目录里以 `<base>.` 开头的轮转份（按序号排好）。 */
function rotatedFiles(file) {
    const dir = path.dirname(file);
    const base = path.basename(file);
    return fs.readdirSync(dir)
        .filter((one) => one.startsWith(`${base}.`))
        .sort((a, b) => Number(a.slice(base.length + 1)) - Number(b.slice(base.length + 1)))
        .map((one) => path.join(dir, one));
}

// ── ① 探针不再往 stderr 打 ────────────────────────────────────────────────

test('① 探针默认一行都不进 stderr（只写文件）', async () => {
    const dir = tempDir('stderr');
    configureProjProbe({ stateDir: dir, debug: false });
    const written = [];
    const originalWrite = process.stderr.write;
    const originalWarn = console.warn;
    process.stderr.write = (chunk, ...rest) => { written.push(String(chunk)); return true; };
    console.warn = (...args) => { written.push(args.join(' ')); };
    try {
        for (let i = 0; i < 20; i += 1) projProbeEmit({ event: 'register', round: i });
        await flushBoundedAppends();
    } finally {
        process.stderr.write = originalWrite;
        console.warn = originalWarn;
    }
    assert.deepEqual(written, [], '★ 默认配置下探针不许往 stderr 打一个字');
    // 但文件里**必须**有读数（降噪不等于丢读数）。
    const file = projProbeLogPath(dir);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 20, '★ 20 个事件就要有 20 行（探针只换了通道，没丢数据）');
    assert.equal(JSON.parse(lines[0]).event, 'register');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('① 显式开 debug 才打 stderr，且**限频**（20 个事件最多 1 行）', async () => {
    const dir = tempDir('debug');
    configureProjProbe({ stateDir: dir, debug: true });
    const written = [];
    const originalWrite = process.stderr.write;
    process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
    try {
        for (let i = 0; i < 20; i += 1) projProbeEmit({ event: 'register', round: i });
        await flushBoundedAppends();
    } finally {
        process.stderr.write = originalWrite;
        configureProjProbe({ debug: false });
    }
    assert.equal(written.length, 1, '★ 同一瞬间连打 20 次也只许出 1 行（限频在守）');
    assert.match(written[0], /PROJ-PROBE/u);
    fs.rmSync(dir, { recursive: true, force: true });
});

// ── ② 路径来自 stateDir ──────────────────────────────────────────────────

test('② 探针日志路径跟着 stateDir 走，不再写死某个用户的家目录', async () => {
    const dir = tempDir('path');
    configureProjProbe({ stateDir: dir });
    assert.equal(projProbeLogPath(dir), path.join(dir, PROJ_PROBE_LOG_NAME));
    assert.equal(projProbeLogFilePath(), path.join(dir, PROJ_PROBE_LOG_NAME), '★ 生效路径 = stateDir 下');
    assert.ok(
        !projProbeLogFilePath().includes('C:/Users/Administrator'),
        '★ 不许再把某个人的家目录焊进代码',
    );
    projProbeEmit({ event: 'register' });
    await flushBoundedAppends();
    assert.ok(fs.existsSync(path.join(dir, PROJ_PROBE_LOG_NAME)), '★ 读数落在 stateDir 里');
    // 没配置 stateDir ⇒ 不写（不猜目录）。
    configureProjProbe({ stateDir: '' });
    assert.equal(projProbeLogFilePath(), '');
    assert.equal(projProbeEmit({ event: 'register' }), false, '★ 不知道写哪就不写');
    fs.rmSync(dir, { recursive: true, force: true });
});

// ── ③ 封顶 + 轮转 ───────────────────────────────────────────────────────

test('③ 单文件超限 ⇒ 轮转，且最多保留 3 份', async () => {
    const dir = tempDir('rotate');
    const file = path.join(dir, 'probe.log');
    const maxBytes = 200;
    // 每行约 30 字节 ⇒ 40 行一定跨过好几轮。
    for (let i = 0; i < 40; i += 1) {
        assert.equal(appendBoundedLine(file, `line-${i}-${'x'.repeat(20)}`, { maxBytes, keep: 3 }), true);
    }
    await flushBoundedAppends();
    const current = fs.statSync(file).size;
    assert.ok(current <= maxBytes, `★ 当前文件不许超过封顶（实际 ${current} > ${maxBytes}）`);
    const rotated = rotatedFiles(file);
    assert.equal(rotated.length, 3, '★ 保留份数 = 3（多了就是没轮转、少了就是丢太多）');
    for (const one of rotated) {
        assert.ok(fs.statSync(one).size <= maxBytes, `★ 轮转出去的每一份也不许超过封顶：${one}`);
    }
    // ★ 最新一轮的数据在 `.1` 里（轮转是「当前 → .1」），最老的被丢掉。
    assert.match(fs.readFileSync(rotated[0], 'utf8'), /line-3\d/u, '★ .1 应当是最新转出去的那一段');
    fs.rmSync(dir, { recursive: true, force: true });
});

// ── t98：历史遗留的超大文件在第一次轮转时直接丢弃 ────────────────────────────

test('t98：历史遗留的超大文件 ⇒ 第一次轮转就丢掉（不留成 .1 占位），刚写的那行不丢', async () => {
    const dir = tempDir('oversize');
    const file = path.join(dir, 'probe.log');
    const maxBytes = 1000;
    const keep = 3;
    // ★ 造一个**历史遗留的超大文件**（3 倍上限）—— 封顶轮转装上之前攒下来的那种。
    fs.writeFileSync(file, 'z'.repeat(maxBytes * 3), 'utf8');
    // 再造两轮正常的轮转份（证明「超大的那份」不会被当成普通份留下）。
    fs.writeFileSync(`${file}.1`, 'a'.repeat(100), 'utf8');
    fs.writeFileSync(`${file}.2`, 'b'.repeat(100), 'utf8');
    assert.ok(fs.statSync(file).size > maxBytes, '★ 前提：当前文件本身就超过上限');

    // ★ 写一行触发轮转。
    assert.equal(appendBoundedLine(file, 'fresh-line', { maxBytes, keep }), true);
    await flushBoundedAppends();

    // ① 历史超大文件不再存在（当前文件只剩刚写的那一行）。
    const current = fs.statSync(file).size;
    assert.ok(current <= maxBytes, '★ 历史超大文件已被丢掉（当前文件不超过封顶）：' + current);
    // ② 单目标总占用 ≤ 上限 × 保留份数。
    const all = [file, ...rotatedFiles(file)];
    const total = all.reduce((sum, one) => sum + fs.statSync(one).size, 0);
    assert.ok(total <= maxBytes * keep, '★ 单目标总占用不许超过 上限×份数：' + total);
    // ③ 刚写的那一行完整可读（不许为了省空间把新写的丢了）。
    assert.match(fs.readFileSync(file, 'utf8'), /fresh-line/u, '★ 刚写的那一行必须完整可读');
    // ★ 超大的那份**不留成 .1**（.1 这一格是空的 —— 老的 .1/.2 正常往后挪）。
    assert.ok(!fs.existsSync(`${file}.1`), '★ 历史超大文件不许占着 .1 的轮转位');
    assert.ok(fs.existsSync(`${file}.2`) && fs.existsSync(`${file}.3`), '★ 老的轮转份照旧往后挪（保留份数不因省空间而减少）');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('③ 默认封顶/份数是 10MB × 3', async () => {
    assert.equal(LOG_MAX_BYTES, 10 * 1024 * 1024, '★ 单文件封顶 10MB');
    assert.equal(LOG_KEEP_FILES, 3, '★ 保留 3 份');
});

// ── ④ 注入审计同一个 helper ─────────────────────────────────────────────

test('④ 注入审计走同一个 helper：超限轮转 + 路径在 stateDir 下', async () => {
    const dir = tempDir('audit');
    const file = injectionAuditLogPath(dir);
    assert.equal(file, path.join(dir, 'injections.jsonl'), '★ 审计日志落在 stateDir 下');
    // 先塞到接近上限，再追加 ⇒ 必须轮转（直接调 helper 用小封顶模拟，避免真写 10MB）。
    const big = 'y'.repeat(400);
    appendBoundedLine(file, big, { maxBytes: 500, keep: 3 });
    appendBoundedLine(file, big, { maxBytes: 500, keep: 3 });
    await flushBoundedAppends();
    assert.ok(rotatedFiles(file).length >= 1, '★ 注入审计也必须轮转（以前完全没有上限）');
    // 真正走产品入口写一行：返回 true = 被接受（落盘是异步的）。
    assert.equal(appendInjectionAudit(dir, { at: 1, sessionId: 's1', turn: 1, class: 'status', chars: 3, reason: 'x', injected: true }), true);
    await flushBoundedAppends();
    const rows = readInjectionAuditFile(dir, 200);
    assert.ok(rows.length >= 1, '★ 写进去的行读得回来');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('④ 读侧 200 行口径照旧（写侧封顶不替代读侧封顶）', async () => {
    const dir = tempDir('readcap');
    for (let i = 0; i < 260; i += 1) {
        appendInjectionAudit(dir, { at: i, sessionId: 's', turn: i, class: 'status', chars: 1, reason: 'r', injected: true });
    }
    await flushBoundedAppends();
    const rows = readInjectionAuditFile(dir, 200);
    assert.equal(rows.length, 200, '★ 读侧默认 200 行（没被写侧的改动带跑）');
    fs.rmSync(dir, { recursive: true, force: true });
});

// ── ⑤ 写侧非阻塞 ────────────────────────────────────────────────────────

test('⑤ 写侧非阻塞：appendBoundedLine 立刻返回，落盘要 flush', async () => {
    const dir = tempDir('async');
    const file = path.join(dir, 'async.log');
    const accepted = appendBoundedLine(file, 'hello');
    assert.equal(accepted, true, '★ 返回 true = 这一行被接受了');
    // ★ 同步路径上文件**还没写**（这正是「非阻塞」的证据：以前 appendFileSync 会卡住调用方）。
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    assert.equal(before.includes('hello'), false, '★ 返回时还没落盘 ⇒ 证明不是同步写');
    await flushBoundedAppends();
    assert.equal(fs.readFileSync(file, 'utf8').trim(), 'hello', '★ flush 之后一定在');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('⑤ 同一文件的并发追加不丢行（串行链）', async () => {
    const dir = tempDir('serial');
    const file = path.join(dir, 'serial.log');
    for (let i = 0; i < 50; i += 1) appendBoundedLine(file, `row-${i}`);
    await flushBoundedAppends();
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 50, '★ 50 条一条都不许丢');
    assert.deepEqual(lines, Array.from({ length: 50 }, (_, i) => `row-${i}`), '★ 顺序也要对');
    fs.rmSync(dir, { recursive: true, force: true });
});
