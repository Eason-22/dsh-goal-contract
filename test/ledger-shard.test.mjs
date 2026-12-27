/**
 * 分片账本后端（`shardLedgerPort`）的用例。
 *
 * ★ 为什么要有这个后端：现在账本是**一本**大 JSON（约 17.9 MB / 1149 个目标），
 *   `fileLedgerPort.append` 每追加一条都要读整本 → 改 → 重新序列化整本 → 原子写回，
 *   宿主 CPU 被拉满。分片账本一个目标一个 `.jsonl`，append 只追加一行（O(1)）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数也会被
 *   算成未授权的 fn_added）——一律用内联表达式与常量。
 *
 * ⚠ 本文件**只用临时目录**（`os.tmpdir()` 下的 mkdtemp），绝不碰真实账本目录
 *   `C:/Users/Administrator/.dsh/storages/dsh-goal-contract/`。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fileLedgerPort, shardLedgerPort, encodeGoalId, decodeGoalId } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/ledger-shard.test.mjs' });

test('分片账本：与文件账本六个键一一对应，kind 是 shard，异步形态一致', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-'));
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        const file = fileLedgerPort({ file: path.join(dir, 'ledger.json'), logger: { warn() {} } });

        // ★ 六个键，**不多不少**：多一个键调用方就可能误用，少一个键就换不了实现。
        assert.deepEqual(
            Object.keys(shard).sort(),
            ['append', 'kind', 'listGoalIds', 'load', 'readHealth', 'snapshotSync'],
        );
        assert.deepEqual(Object.keys(shard).sort(), Object.keys(file).sort());
        assert.equal(shard.kind, 'shard');
        assert.equal(file.kind, 'file');

        // ★ 形态对齐：四个异步方法、一个同步方法。
        assert.equal(typeof shard.readHealth, typeof file.readHealth);
        assert.equal(typeof shard.load, typeof file.load);
        assert.equal(typeof shard.append, typeof file.append);
        assert.equal(typeof shard.listGoalIds, typeof file.listGoalIds);
        assert.equal(typeof shard.snapshotSync, typeof file.snapshotSync);
        assert.ok(shard.readHealth() instanceof Promise, 'readHealth 必须是异步');
        assert.ok(shard.load('g') instanceof Promise, 'load 必须是异步');
        const appendPromise = shard.append('g', { a: 1 });
        assert.ok(appendPromise instanceof Promise, 'append 必须是异步');
        await appendPromise;
        assert.ok(shard.listGoalIds() instanceof Promise, 'listGoalIds 必须是异步');
        assert.equal(typeof shard.snapshotSync(), 'object', 'snapshotSync 必须是同步并返回对象');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('分片账本：append 是 O(1) 的纯追加 —— 只加一行，不读整本、不重写别人的记录', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-'));
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        const file = path.join(dir, `${encodeGoalId('g1')}.jsonl`);

        // ★ 空目录里写第一条：文件只该有一行，而且很小（没有「整本 JSON」的壳）。
        await shard.append('g1', { kind: 'a', n: 1 });
        assert.ok(fs.existsSync(file), '分片文件必须落在目录里');
        assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 1);
        assert.ok(fs.statSync(file).size < 1024, '写完第一条后分片文件必须小于 1KB');
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8').trim()), { kind: 'a', n: 1 });

        // ★ 再写 100 条：总数 101 行。
        for (let i = 0; i < 100; i += 1) {
            await shard.append('g1', { kind: 'b', n: i });
        }
        assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 101);

        // ★ 再写一条：纯追加 —— 旧内容一个字都不能被改写（这正是「不重写别人」的证据）。
        const before = fs.readFileSync(file, 'utf8');
        await shard.append('g1', { kind: 'c', n: 101 });
        const after = fs.readFileSync(file, 'utf8');
        assert.equal(after.split('\n').filter(Boolean).length, 102);
        assert.ok(after.startsWith(before), 'append 必须是纯追加：旧内容不许被改写');
        assert.equal(
            after.length,
            before.length + JSON.stringify({ kind: 'c', n: 101 }).length + 1,
            '追加只该多出最后那一行',
        );
        assert.deepEqual(JSON.parse(after.trim().split('\n')[0]), { kind: 'a', n: 1 }, '第一条必须原样还在');
        assert.deepEqual(JSON.parse(after.trim().split('\n')[100]), { kind: 'b', n: 99 }, '第 101 条必须原样还在');

        // ★ 源码级断言：append 的实现里不许出现「读文件 / 读整本」的调用。
        const SRC = fs.readFileSync(new URL('../src/ledger.js', import.meta.url), 'utf8');
        const fnStart = SRC.indexOf('export function shardLedgerPort(');
        assert.ok(fnStart > 0, 'src/ledger.js 里必须存在 shardLedgerPort');
        // ★ 参数列表里有解构 `{ dir, logger = console }`，所以**不能**拿第一个大括号当函数体 ——
        //   先配平圆括号找到参数表结尾，再从那儿往后找函数体的大括号。
        let parenDepth = 0;
        let parenEnd = -1;
        for (let i = SRC.indexOf('(', fnStart); i < SRC.length; i += 1) {
            if (SRC[i] === '(') parenDepth += 1;
            else if (SRC[i] === ')') {
                parenDepth -= 1;
                if (parenDepth === 0) { parenEnd = i; break; }
            }
        }
        assert.ok(parenEnd > 0, 'shardLedgerPort 的参数列表必须能配平圆括号');
        let depth = 0;
        let fnEnd = -1;
        for (let i = SRC.indexOf('{', parenEnd); i < SRC.length; i += 1) {
            if (SRC[i] === '{') depth += 1;
            else if (SRC[i] === '}') {
                depth -= 1;
                if (depth === 0) { fnEnd = i; break; }
            }
        }
        assert.ok(fnEnd > 0, 'shardLedgerPort 的函数体必须能配平大括号');
        const fnBody = SRC.slice(fnStart, fnEnd + 1);

        const appendStart = fnBody.indexOf('async append(goalId, entry)');
        assert.ok(appendStart > 0, 'shardLedgerPort 里必须有 append 方法');
        depth = 0;
        let appendEnd = -1;
        for (let i = fnBody.indexOf('{', appendStart); i < fnBody.length; i += 1) {
            if (fnBody[i] === '{') depth += 1;
            else if (fnBody[i] === '}') {
                depth -= 1;
                if (depth === 0) { appendEnd = i; break; }
            }
        }
        assert.ok(appendEnd > 0, 'append 的方法体必须能配平大括号');
        const appendBody = fnBody.slice(appendStart, appendEnd + 1);

        assert.ok(!/readFile|readAll/.test(appendBody), 'append 的实现里不许有 readFile / readAll');
        assert.ok(/appendFile/.test(appendBody), 'append 必须用 appendFile 追加');
        assert.ok(/JSON\.stringify\(entry\)/.test(appendBody), 'append 必须逐条序列化 entry');
        assert.ok(!/readAll/.test(fnBody), '分片端口里不许有「读整本账本」的 readAll');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('分片账本：两个目标互不串台；目录不存在时一律空账本且什么都不抛', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-'));
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });

        await shard.append('goal-A', { v: 1 });
        await shard.append('goal-A', { v: 2 });
        await shard.append('goal-B', { v: 10 });
        await shard.append('goal-B', { v: 20 });
        // ★ 目标 id 里带斜杠 / 空格 / 加号也不能逃出目录。
        await shard.append('goal/with space+plus', { v: 99 });

        const a = await shard.load('goal-A');
        const b = await shard.load('goal-B');
        assert.equal(a.length, 2, 'goal-A 必须只有自己那两条');
        assert.equal(b.length, 2, 'goal-B 必须只有自己那两条');
        assert.deepEqual(a.map((e) => e.v), [1, 2]);
        assert.deepEqual(b.map((e) => e.v), [10, 20]);
        assert.deepEqual((await shard.load('goal/with space+plus')).map((e) => e.v), [99]);
        assert.deepEqual(await shard.load('never-written'), [], '没写过的目标读出来是空数组');

        const ids = (await shard.listGoalIds()).sort();
        assert.equal(ids.length, 3, '列目标必须列全');
        assert.deepEqual(ids, ['goal-A', 'goal-B', 'goal/with space+plus'], '列出来的 id 必须与写进去的逐字节相同');
        assert.equal(decodeGoalId(encodeGoalId('goal/with space+plus')), 'goal/with space+plus', '编码必须能原样解回来');
        assert.ok(
            fs.existsSync(path.join(dir, `${encodeGoalId('goal/with space+plus')}.jsonl`)),
            '带斜杠的目标必须落在目录里（不能变成子目录）',
        );

        // ★ 目录不存在 = 空账本：什么都不抛。
        const missing = path.join(dir, 'not-created-yet');
        const shard2 = shardLedgerPort({ dir: missing, logger: { warn() {} } });
        assert.deepEqual(await shard2.load('g'), [], '目录不存在 → load 返回空数组');
        assert.deepEqual(await shard2.listGoalIds(), [], '目录不存在 → listGoalIds 返回空数组');
        assert.equal(await shard2.readHealth(), 'missing', '目录不存在 → readHealth 是 missing');
        assert.deepEqual(shard2.snapshotSync(), {}, '目录不存在 → snapshotSync 返回空对象');
        assert.equal(fs.existsSync(missing), false, '只读目录不存在时不许顺手把目录建出来');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('分片账本：分片内容坏了 → **跳过坏行、其余照常读出**，并**点名**坏行（行号/原因），不静默丢数据', async () => {
    // ★★★ t246：这条口径**换过一次**（2026-12-12 审计确认旧口径是缺陷）：
    //   旧口径是「一行坏 ⇒ 整份按读不出来处理（空数组）」——
    //   而坏行只可能是**一次写崩了留下的半截行**，为它丢掉另外几千行不划算。
    //   现在：**坏行跳过、其余照常读出**，坏行在日志里**点名**（行号 + 原因）。
    //   ★ 「不许静默」这一半**没变**：坏行仍然必须 warn 一次（且必须点名行号与原因）。
    //   详细读数与「改坏必红」见 test/t246-ledger-bad-line.test.mjs。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-'));
    try {
        const warnings = [];
        const shard = shardLedgerPort({ dir, logger: { warn: (m) => warnings.push(String(m)) } });

        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${encodeGoalId('g-bad')}.jsonl`), '{"ok":1}\n这不是 JSON\n');

        assert.deepEqual(
            (await shard.load('g-bad')).map((e) => e.ok),
            [1],
            '坏行 → 跳过它，其余记录照常读出（不许整份作废）',
        );
        assert.equal(warnings.length, 1, '坏行必须 warn 一次（不多不少）');
        assert.match(warnings[0], /第 2 行/u, 'warn 必须点名行号（不许静默丢数据）');

        // ★ 别的目标不受牵连。
        await shard.append('g-ok', { v: 7 });
        assert.deepEqual((await shard.load('g-ok')).map((e) => e.v), [7]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
