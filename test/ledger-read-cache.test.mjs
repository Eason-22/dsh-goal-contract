/**
 * 分片账本的**读缓存**与**可见水位**（T1）。
 *
 * ★ 为什么要有这一份：
 *   T0 基线读数：一次状态构建把同一个分片**读盘 + 解析四遍**
 *   （ledger.read / ledger.history / ledger.currentRevision / ledger.debts 各自
 *   `port.load` 一次）—— 真机 5.4MB 分片、127ms 解析时间。
 *   ⇒ 这份用例把两件事钉死：
 *     ① **缓存命中时只 stat、不重解析**（第二次 load 必须拿到**同一个数组引用** ——
 *        重新解析一定会造出一个新数组 ⇒ 引用相同就是「没重解析」的证据）；
 *     ② **写后 / 外部改动后缓存必须失效**（读到的必须是最新内容，不许读到旧账）。
 *
 * ★ 可见水位：`createLedger(...).lastVisibleAt(goalId)` —— 同步只读、只看内存，
 *   写进一条**可见**条目（declare / amend / …）就往前推；
 *   写进**记账类**留痕（action / route / capture-sample）**不动**。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
    BOOKKEEPING_LEDGER_KINDS,
    PANEL_ENTRY_LIMIT,
    createLedger,
    encodeGoalId,
    isVisibleLedgerKind,
    shardLedgerPort,
} from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/ledger-read-cache.test.mjs' });

/** 造一个临时目录（每个用例自己一个，测完删）。 */
function tempDir() {
    return mkdtempSync(path.join(tmpdir(), 'dsh-goal-ledger-cache-'));
}

/** 一个**只记账**的假端口（用来验「可见水位只看内存、不做额外读盘」）。 */
function fakePort() {
    const store = new Map();
    let loadCalls = 0;
    let appendCalls = 0;
    return {
        port: {
            async load(goalId) {
                loadCalls += 1;
                return [...(store.get(goalId) ?? [])];
            },
            async append(goalId, entry) {
                appendCalls += 1;
                const list = store.get(goalId) ?? [];
                list.push(entry);
                store.set(goalId, list);
            },
        },
        loadCalls: () => loadCalls,
        appendCalls: () => appendCalls,
        size: (goalId) => (store.get(goalId) ?? []).length,
    };
}

// ── 导出口径 ────────────────────────────────────────────────────────────────

test('★ T1 导出口径：PANEL_ENTRY_LIMIT = 200；记账类 = action / route / capture-sample', () => {
    assert.strictEqual(PANEL_ENTRY_LIMIT, 200, '★ 面板回包只发最近 200 条（唯一一份口径）');
    assert.deepEqual(
        [...BOOKKEEPING_LEDGER_KINDS],
        ['action', 'route', 'capture-sample'],
        '★ 记账类（不算可见变更）就这三个',
    );
    for (const kind of ['action', 'route', 'capture-sample']) {
        assert.strictEqual(isVisibleLedgerKind(kind), false, `★ ${kind} 是记账留痕 ⇒ 不算可见变更`);
    }
    for (const kind of ['declare', 'amend', 'accept', 'milestone', 'owe', 'note', 'complete']) {
        assert.strictEqual(isVisibleLedgerKind(kind), true, `★ ${kind} 算可见变更`);
    }
});

// ── ① 缓存命中：只 stat、不重解析 ───────────────────────────────────────────

test('★ T1 分片读缓存：第二次 load 命中缓存 ⇒ 拿到**同一个数组引用**（没重解析）', async () => {
    const dir = tempDir();
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        await shard.append('g1', { kind: 'declare', at: 1, to: { objective: '目标一' } });

        const first = await shard.load('g1');
        assert.strictEqual(first.length, 1, '★ 第一次 load 读出那一条');
        const second = await shard.load('g1');
        // ★★★ 关键断言：**引用相同** —— 重新解析一定会造出新数组。
        assert.strictEqual(second, first, '★★ 第二次 load 必须命中缓存（不许重新解析）');
        assert.deepEqual(second.map((one) => one.kind), ['declare'], '★ 内容一样');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★ T1 分片读缓存：四个读口（read/history/currentRevision/debts）只解析一遍', async () => {
    const dir = tempDir();
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        const ledger = createLedger(shard, { logger: { warn() {}, debug() {} } });
        await shard.append('g1', { kind: 'declare', at: 1, to: { objective: '目标一' } });

        const before = await shard.load('g1');
        await ledger.read('g1');
        await ledger.history('g1');
        await ledger.currentRevision('g1');
        await ledger.debts('g1');
        const after = await shard.load('g1');
        // ★ 四次读口跑完，缓存**还是同一份** ⇒ 中间没有重新解析。
        assert.strictEqual(after, before, '★★ 四个读口之后仍应是同一份缓存（只解析了一遍）');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── ② 写后失效：读 → 写 → 再读，必须读到刚写进去的那条 ──────────────────────

test('★ T1 分片读缓存：append 之后这一格的缓存**失效**（读后写一致）', async () => {
    const dir = tempDir();
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        await shard.append('g1', { kind: 'declare', at: 1, to: { objective: '目标一' } });
        const first = await shard.load('g1');
        assert.strictEqual(first.length, 1, '★ 先读出一条');

        await shard.append('g1', { kind: 'amend', at: 2, to: { objective: '目标二' } });
        const second = await shard.load('g1');
        assert.notStrictEqual(second, first, '★ append 之后缓存必须失效（不能是同一份）');
        assert.strictEqual(second.length, 2, '★★ append 之后必须读到刚写进去的那条');
        assert.deepEqual(second.map((one) => one.kind), ['declare', 'amend'], '★ 两条都在');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── ③ 外部改动：mtime / size 变了 ⇒ 自动失效 ───────────────────────────────

test('★ T1 分片读缓存：**外部改动**（别的进程追加）⇒ 自动失效，读到新内容', async () => {
    const dir = tempDir();
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        await shard.append('g1', { kind: 'declare', at: 1, to: { objective: '目标一' } });
        const first = await shard.load('g1');
        assert.strictEqual(first.length, 1, '★ 先读出一条');

        // 模拟「别的进程往同一个分片追加了一行」（绕开本进程的端口）。
        const file = path.join(dir, `${encodeGoalId('g1')}.jsonl`);
        appendFileSync(file, JSON.stringify({ kind: 'milestone', at: 3 }) + '\n', 'utf8');

        const second = await shard.load('g1');
        assert.notStrictEqual(second, first, '★ 外部改动之后缓存必须失效');
        assert.strictEqual(second.length, 2, '★★ 必须读到外部追加的那条');
        assert.deepEqual(second.map((one) => one.kind), ['declare', 'milestone'], '★ 新旧都在');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('★ T1 分片读缓存：分片文件不存在 ⇒ 空数组（降级口径不变）', async () => {
    const dir = tempDir();
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        const entries = await shard.load('never-written');
        assert.deepEqual(entries, [], '★ 分片不存在 ⇒ 空数组');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── ④ 可见水位（createLedger.lastVisibleAt） ───────────────────────────────

test('★ T1 可见水位：没有可见条目 ⇒ 0；写进一条可见条目 ⇒ 变成那条的 at', async () => {
    const fake = fakePort();
    const ledger = createLedger(fake.port, { logger: { warn() {}, debug() {} } });

    assert.strictEqual(ledger.lastVisibleAt('g1'), 0, '★ 还没有任何条目 ⇒ 水位是 0');

    await ledger.append({ kind: 'declare', goalId: 'g1', at: 1000, to: { objective: '目标一' } });
    assert.strictEqual(ledger.lastVisibleAt('g1'), 1000, '★★ 可见条目写成功后 ⇒ 水位 = 那条的 at');

    await ledger.append({ kind: 'amend', goalId: 'g1', at: 2000, to: { objective: '目标二' } });
    assert.strictEqual(ledger.lastVisibleAt('g1'), 2000, '★★ 再写一条可见条目 ⇒ 水位往前推');

    assert.strictEqual(ledger.lastVisibleAt('别的会话'), 0, '★ 别的会话没有可见条目 ⇒ 0');
});

test('★ T1 可见水位：记账类留痕（action / route / capture-sample）**不动**水位', async () => {
    const fake = fakePort();
    const ledger = createLedger(fake.port, { logger: { warn() {}, debug() {} } });

    await ledger.append({ kind: 'declare', goalId: 'g1', at: 1000, to: { objective: '目标一' } });
    assert.strictEqual(ledger.lastVisibleAt('g1'), 1000, '★ 先有一条可见条目');

    await ledger.append({ kind: 'action', goalId: 'g1', at: 1100, tools: ['goal_note'] });
    await ledger.append({ kind: 'route', goalId: 'g1', at: 1200, decision: 'append' });
    await ledger.append({ kind: 'capture-sample', goalId: 'g1', at: 1300 });
    assert.strictEqual(
        ledger.lastVisibleAt('g1'),
        1000,
        '★★ 记账留痕不改变面板上看得见的东西 ⇒ 水位不许动',
    );

    await ledger.append({ kind: 'milestone', goalId: 'g1', at: 1400, what: '干完了' });
    assert.strictEqual(ledger.lastVisibleAt('g1'), 1400, '★ 可见条目一写 ⇒ 水位立刻往前推');
});

test('★ T1 可见水位：条目没带时刻 ⇒ 用现在（Date.now()），水位不许是 0', async () => {
    const fake = fakePort();
    const ledger = createLedger(fake.port, { logger: { warn() {}, debug() {} } });
    const before = Date.now();
    await ledger.append({ kind: 'declare', goalId: 'g1', to: { objective: '目标一' } });
    const at = ledger.lastVisibleAt('g1');
    assert.ok(at >= before, `★ 水位必须是「现在」附近的时刻（读到 ${at}）`);
    assert.ok(at <= Date.now() + 1000, '★ 水位不许是未来');
});

test('★ T1 可见水位：**只看内存**（读一次水位不许读盘）', async () => {
    const fake = fakePort();
    const ledger = createLedger(fake.port, { logger: { warn() {}, debug() {} } });
    await ledger.append({ kind: 'declare', goalId: 'g1', at: 1000, to: { objective: '目标一' } });
    const loadsAfterAppend = fake.loadCalls();
    const appendsAfterAppend = fake.appendCalls();

    assert.strictEqual(ledger.lastVisibleAt('g1'), 1000, '★ 读得到水位');
    assert.strictEqual(fake.loadCalls(), loadsAfterAppend, '★★ 读水位**不许**读盘');
    assert.strictEqual(fake.appendCalls(), appendsAfterAppend, '★★ 读水位**不许**写盘');
});
