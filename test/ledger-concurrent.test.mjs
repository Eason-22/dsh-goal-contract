/**
 * 账本写入的两条「丢记录」路径（2026-11-09 修「里程碑更新不了」）：
 *
 *   ① **单次 rename 在 Windows 上会失败**（目标被杀毒 / 索引器 / 另一个进程占着 →
 *      EPERM / EACCES / EBUSY）。以前一次就放弃、连重试都没有 → 记录静默消失。
 *      现在退避 20 / 50 / 100ms 重试（最多 3 次），仍失败**必须抛错**，
 *      错误里带原始 code / 目标路径 / 尝试次数。
 *   ② **跨进程「读-改-写」交错**：本进程 queue 管不到别的 node 进程。
 *      两个进程各拿一份旧快照 → 后写的覆盖先写的。现在有跨进程文件锁。
 *
 * ★ 为什么这些必须真跑（不是读源码断言）：
 *   ① 用的是**可注入 fs**（`writeJsonAtomic(target, data, {fs, sleep})`）——
 *      确定性地造出「前两次 EPERM、第三次成功」和「一直 EPERM」；
 *   ② 用的是**真的 3 个独立 node 进程**（spawn），不是同进程里的 Promise 并发 ——
 *      同进程并发根本复现不了这个 bug（有 queue 挡着）。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  LOCK_RETRY_DELAYS_MS,
  LOCK_STALE_MS,
  RENAME_RETRY_DELAYS_MS,
  acquireCrossProcessLock,
  createLedger,
  fileLedgerPort,
  writeJsonAtomic,
} from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/ledger-concurrent.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEDGER_URL = pathToFileURL(path.join(HERE, '..', 'src', 'ledger.js')).href;

const tempDir = (label) => mkdtempSync(path.join(os.tmpdir(), `dsh-goal-contract-${label}-`));

const tmpLeftovers = (dir) => readdirSync(dir).filter((name) => name.endsWith('.tmp'));

/** 造一个「rename 前 n 次抛指定 code」的 fs（其余操作走真 fsp）。 */
const fsFailingRename = (times, code) => {
  let calls = 0;
  return {
    fsImpl: {
      ...fsp,
      rename: async (from, to) => {
        calls += 1;
        if (calls <= times) {
          const error = new Error(`${code}: simulated rename failure (${from} -> ${to})`);
          error.code = code;
          throw error;
        }
        return fsp.rename(from, to);
      },
    },
    calls: () => calls,
  };
};

// ── ① 原子写：rename 退避重试 ───────────────────────────────────────────────

test('★ 原子写：rename 前两次 EPERM、第三次成功 → 按基准退避，数据真的落盘', async () => {
  const dir = tempDir('atomic-retry');
  const target = path.join(dir, 'ledger.json');
  const { fsImpl, calls } = fsFailingRename(2, 'EPERM');
  const delays = [];
  await writeJsonAtomic(target, { 'goal-a': [{ kind: 'accept' }] }, {
    fs: fsImpl,
    sleep: async (ms) => { delays.push(ms); },
    // ★★ t58：退避现在带抖动（基准 × [0.5,1.5]）；把随机源固定成 0.5 → 系数 1.0，
    //   实际等待恰好等于基准，断言仍可精确比对。
    random: () => 0.5,
  });
  assert.deepEqual(
    delays,
    [RENAME_RETRY_DELAYS_MS[0], RENAME_RETRY_DELAYS_MS[1]],
    '★ 前两次失败要按基准退避（不是立刻重试、也不是一次就放弃）',
  );
  assert.equal(calls(), 3, '★ 第三次才成功（说明真的重试了两次）');
  const parsed = JSON.parse(readFileSync(target, 'utf8'));
  assert.deepEqual(parsed, { 'goal-a': [{ kind: 'accept' }] }, '★ 重试之后写进去的必须是完整数据');
  assert.deepEqual(tmpLeftovers(dir), [], '★ 临时文件一个都不许留（每次尝试都要清理）');
});

test('★ 原子写：rename 一直 EPERM → 必须抛错（带 code / 目标路径 / 尝试次数），且不留下半截文件', async () => {
  const dir = tempDir('atomic-fail');
  const target = path.join(dir, 'ledger.json');
  const { fsImpl, calls } = fsFailingRename(99, 'EPERM');
  const delays = [];
  let caught = null;
  try {
    await writeJsonAtomic(target, { a: 1 }, {
      fs: fsImpl,
      sleep: async (ms) => { delays.push(ms); },
      // ★★ t58：随机源固定 0.5 → 抖动系数 1.0（实际等待 = 基准）。
      random: () => 0.5,
    });
  } catch (error) {
    caught = error;
  }
  const expectedAttempts = RENAME_RETRY_DELAYS_MS.length + 1;
  assert.ok(caught, '★ 写失败**必须抛错** —— 任何路径都不许在写失败后返回成功（那就是静默丢记录）');
  assert.equal(caught.code, 'EPERM', '★ 错误对象上要保留原始 code');
  assert.equal(caught.attempts, expectedAttempts, `★ 1 次原始尝试 + ${RENAME_RETRY_DELAYS_MS.length} 次重试`);
  assert.equal(calls(), expectedAttempts, `★ 真实尝试次数必须对上（实际 ${calls()}）`);
  assert.deepEqual(delays, [...RENAME_RETRY_DELAYS_MS], '★ 退避序列必须等于基准序列（t58 起是 30/80/200/500/1200）');
  assert.ok(caught.message.includes('EPERM'), `★ message 里要带原始 code（实际：${caught.message}）`);
  assert.ok(caught.message.includes(target), `★ message 里要带目标路径（实际：${caught.message}）`);
  assert.ok(caught.message.includes(`${expectedAttempts} 次`), `★ message 里要带尝试次数（实际：${caught.message}）`);
  // ★★ t58：报错必须含「累计等待 Xms」——下次真失败时一眼看出是等得不够还是不是占用问题。
  assert.ok(/累计等待 \d+ms/u.test(caught.message), `★ message 里要带累计等待毫秒数（实际：${caught.message}）`);
  assert.equal(caught.waitedMs, delays.reduce((sum, ms) => sum + ms, 0), '★ 报出来的累计等待必须等于真实睡掉的和');
  assert.equal(fs.existsSync(target), false, '★ 失败时目标文件不许出现（宁可没有，也不要半截）');
  assert.deepEqual(tmpLeftovers(dir), [], '★ 临时文件一个都不许留');
});

// ── ② 跨进程互斥：真的起 3 个 node 进程 ─────────────────────────────────────

/**
 * 起一个**独立 node 进程**往同一个账本 append 若干条。
 *
 * ★ 每个进程里先等 60ms 再动手：让三个进程尽量同时进入「读-改-写」窗口 ——
 *   这正是以前丢记录的时刻（同进程 queue 挡不住别的进程）。
 *
 * @param {string} file 账本文件。
 * @param {string} tag 这一批写入的标记（写进条目的 text）。
 * @param {number} count 这个进程 append 几条。
 * @returns {Promise<{code: number, out: string, err: string}>}
 */
function appendInChildProcess(file, tag, count) {
  const script = `
import { fileLedgerPort } from ${JSON.stringify(LEDGER_URL)};
const port = fileLedgerPort({ file: ${JSON.stringify(file)}, logger: { warn() {} } });
await new Promise((resolve) => setTimeout(resolve, 60));
for (let i = 0; i < ${count}; i += 1) {
    await port.append('goal-concurrent', {
        goalId: 'goal-concurrent',
        kind: 'accept',
        revision: 1,
        at: Date.now(),
        accept: { index: 0, checked: true, text: '${tag}-' + i },
    });
}
process.stdout.write('done');
`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += String(chunk); });
    child.stderr.on('data', (chunk) => { err += String(chunk); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

test('★ 跨进程并发：3 个独立 node 进程同时各 append 1 条 → 合法 JSON，3 条都在', async () => {
  const dir = tempDir('cross-process');
  const file = path.join(dir, 'ledger.json');
  const results = await Promise.all([
    appendInChildProcess(file, 'p1', 1),
    appendInChildProcess(file, 'p2', 1),
    appendInChildProcess(file, 'p3', 1),
  ]);
  for (const [index, result] of results.entries()) {
    assert.equal(result.code, 0, `★ 第 ${index + 1} 个进程必须成功退出（stderr：${result.err}）`);
  }
  const parsed = JSON.parse(readFileSync(file, 'utf8')); // 解析失败 = 「半截 JSON」又出现了
  const entries = parsed['goal-concurrent'];
  assert.ok(Array.isArray(entries), '★ 账本里必须有 goal-concurrent 这个 key');
  assert.equal(entries.length, 3, `★ 3 个进程各写 1 条，最终必须 3 条都在（实际 ${entries.length} 条）`);
  const texts = entries.map((entry) => entry?.accept?.text).sort();
  assert.deepEqual(texts, ['p1-0', 'p2-0', 'p3-0'], '★ 三个进程的那条都要在（不许被后写的覆盖）');
  assert.deepEqual(tmpLeftovers(dir), [], '★ 临时文件一个都不许留');
  assert.equal(fs.existsSync(`${file}.lock`), false, '★ 锁文件必须释放（残留 = 下次谁也拿不到锁）');
});

test('★ 跨进程并发：3 个进程各 append 3 条 → 9 条一条不少（锁真的串起来了）', async () => {
  const dir = tempDir('cross-process-many');
  const file = path.join(dir, 'ledger.json');
  const results = await Promise.all([
    appendInChildProcess(file, 'a', 3),
    appendInChildProcess(file, 'b', 3),
    appendInChildProcess(file, 'c', 3),
  ]);
  for (const result of results) {
    assert.equal(result.code, 0, `子进程必须成功（stderr：${result.err}）`);
  }
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const entries = parsed['goal-concurrent'];
  assert.equal(entries.length, 9, `★ 3×3 必须 9 条都在（实际 ${entries.length} 条）`);
  const texts = entries.map((entry) => entry?.accept?.text).sort();
  assert.deepEqual(
    texts,
    ['a-0', 'a-1', 'a-2', 'b-0', 'b-1', 'b-2', 'c-0', 'c-1', 'c-2'],
    '★ 每一条都要能对上（丢一条就是一次静默丢记录）',
  );
});

// ── ③ 锁本身：陈旧锁可抢占；拿不到锁不许无锁写 ──────────────────────────────

test('★ 跨进程锁：陈旧锁（mtime 超过 30s）视为持有者已崩 → 抢占后继续写', async () => {
  const dir = tempDir('stale-lock');
  const file = path.join(dir, 'ledger.json');
  const lockPath = `${file}.lock`;
  writeFileSync(lockPath, '999999\n', 'utf8');
  const old = new Date(Date.now() - LOCK_STALE_MS - 5000);
  utimesSync(lockPath, old, old);
  const port = fileLedgerPort({ file, logger: { warn() {} } });
  const ledger = createLedger(port);
  await ledger.append({
    goalId: 's1',
    revision: 1,
    at: Date.now(),
    kind: 'accept',
    accept: { index: 0, checked: true, text: '陈旧锁之后照样能写' },
  });
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(parsed.s1.length, 1, '★ 陈旧锁必须被抢占，写入必须成功');
  assert.equal(fs.existsSync(lockPath), false, '★ 用完锁要释放');
});

test('★ 跨进程锁：别人一直拿着新鲜锁 → 等约 2s 后抛错（绝不降级成无锁写）', async () => {
  const dir = tempDir('busy-lock');
  const file = path.join(dir, 'ledger.json');
  const lockPath = `${file}.lock`;
  writeFileSync(lockPath, '123456\n', 'utf8'); // 新鲜锁，mtime 是现在
  const port = fileLedgerPort({ file, logger: { warn() {} } });
  const startedAt = Date.now();
  let caught = null;
  try {
    await port.append('s1', { goalId: 's1', kind: 'accept', at: Date.now(), revision: 1 });
  } catch (error) {
    caught = error;
  }
  const waited = Date.now() - startedAt;
  assert.ok(caught, '★ 拿不到锁必须抛错（降级成无锁写 = 把闸自己拆了）');
  assert.ok(
    caught.message.includes('拿不到账本跨进程锁'),
    `★ 要能一眼看出是锁的问题（实际：${caught.message}）`,
  );
  assert.ok(
    waited >= 1500,
    `★ 要真的按退避等过（合计约 ${LOCK_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0)}ms，实际 ${waited}ms）`,
  );
  assert.equal(fs.existsSync(file), false, '★ 没拿到锁就不许动账本文件');
  fs.rmSync(lockPath, { force: true });
});

test('★ 跨进程锁：旧锁文件已被别人删掉（stat 读不到）→ 按可抢占处理，不卡死', async () => {
  const dir = tempDir('gone-lock');
  const lockPath = path.join(dir, 'ledger.json.lock');
  const first = await acquireCrossProcessLock(lockPath);
  const second = await acquireCrossProcessLock(lockPath, { sleep: async () => {} }).catch(() => null);
  assert.equal(second, null, '★ 同一把新鲜锁不许被第二个调用者拿到');
  await first();
  assert.equal(fs.existsSync(lockPath), false, '★ 释放后锁文件必须消失');
  const third = await acquireCrossProcessLock(lockPath);
  assert.equal(typeof third, 'function', '★ 释放之后必须能重新拿到');
  await third();
});

// ── ③.5 锁状态判定：「读不到」≠「不在了」——查锁失败绝不当陈旧锁 ─────────────

/**
 * 造一个「`stat` 第 1 次抛指定 code、其余操作转发真 fsp」的 fs，并数 `rm` 调用次数。
 *
 * ★ 为什么注入 stat 失败：Windows 上杀毒软件 / 索引器会短暂占住锁文件 →
 *   `stat` 抛 EPERM / EACCES / EBUSY。**「读不到」不等于「锁文件不在了」**。
 *   以前任何 stat 失败都被当成「陈旧锁」→ 直接 `rm` 掉**别人正持有的活锁**
 *   → 第二个进程立刻拿到锁 → 两个进程同时进临界区 → 读-改-写互相覆盖
 *   → **静默丢账本记录**（全程零报错，只在条数上露馅）。
 */
const fsFailingStatOnce = (code) => {
  const calls = { stat: 0, rm: 0 };
  const events = [];
  return {
    fsImpl: {
      ...fsp,
      async open(target, flags) {
        events.push('open');
        return fsp.open(target, flags);
      },
      async stat(target) {
        calls.stat += 1;
        events.push('stat');
        if (calls.stat === 1) {
          const error = new Error(`${code}: simulated transient stat failure (${target})`);
          error.code = code;
          throw error;
        }
        return fsp.stat(target);
      },
      async rm(target, options) {
        calls.rm += 1;
        events.push('rm');
        return fsp.rm(target, options);
      },
    },
    calls,
    events,
  };
};

test('★ 跨进程锁：查锁状态失败（stat 抛 EPERM）→ 绝不当成陈旧锁、绝不删活锁', async () => {
  const dir = tempDir('stat-fail-lock');
  const lockPath = path.join(dir, 'ledger.json.lock');
  // 「持有者」：真的把锁建出来、句柄一直开着（模拟别的进程正持着这把活锁）。
  const holder = await fsp.open(lockPath, 'wx');
  await holder.writeFile('holder\n', 'utf8');
  const { fsImpl, calls, events } = fsFailingStatOnce('EPERM');
  const sleep = async () => { events.push('sleep'); };
  let caught = null;
  let acquired = null;
  try {
    try {
      acquired = await acquireCrossProcessLock(lockPath, { fs: fsImpl, sleep });
    } catch (error) {
      caught = error;
    }
    // ① 等待方必须**没拿到锁**（拿到 = 两个进程同时进写区 = 静默丢记录）
    assert.ok(caught, '★ 查不到锁状态时绝不许抢锁（抢到 = 两个进程同时进写区 = 静默丢记录）');
    assert.ok(
      caught.message.includes('拿不到账本跨进程锁'),
      `★ 抛的必须是「拿不到账本跨进程锁」（实际：${caught.message}）`,
    );
    // ② 别人的活锁文件必须还在（查锁失败 ≠ 锁没了）
    assert.equal(fs.existsSync(lockPath), true, '★ 别人的活锁文件必须还在（查锁失败不等于锁没了）');
    // ③ 全程一次都不许删锁文件
    assert.equal(calls.rm, 0, `★ 全程一次都不许删锁文件（实际 rm 调用 ${calls.rm} 次）`);
    // ④ 查锁失败必须**当 fresh 处理 → 退避等待**（不许直接走抢占分支）。
    //   这一条钉的是「stat 失败 = 读不到 ≠ 不在了」：读不到时只能等，绝不能去抢。
    const firstStatAt = events.indexOf('stat');
    assert.ok(firstStatAt >= 0, '★ 必须真的查过锁状态');
    assert.equal(
      events[firstStatAt + 1],
      'sleep',
      `★ 查锁失败后的下一步必须是退避等待（当 fresh 处理 → 绝不抢锁）；实际动作序列：${events.slice(0, 6).join(' → ')}`,
    );
  } finally {
    if (acquired) { try { await acquired(); } catch { /* 收尾而已 */ } }
    try { await holder.close(); } catch { /* 收尾而已 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 跨进程锁：真陈旧锁（mtime 超过 30s）仍然必须能被抢占（别修过头）', async () => {
  const dir = tempDir('stale-preempt');
  const lockPath = path.join(dir, 'ledger.json.lock');
  writeFileSync(lockPath, '999999\n', 'utf8'); // 持有者崩了，锁文件留下
  const old = new Date(Date.now() - LOCK_STALE_MS - 5000);
  utimesSync(lockPath, old, old);
  const calls = { stat: 0, rm: 0 };
  const fsImpl = {
    ...fsp,
    async stat(target) { calls.stat += 1; return fsp.stat(target); },
    async rm(target, options) { calls.rm += 1; return fsp.rm(target, options); },
  };
  let release = null;
  try {
    release = await acquireCrossProcessLock(lockPath, { fs: fsImpl, sleep: async () => {} });
    assert.equal(typeof release, 'function', '★ 真陈旧锁必须能被抢占（修过头 = 崩掉的进程把账本永久锁死）');
    assert.ok(
      calls.stat >= 2,
      `★ 删锁之前必须再 stat 一次确认还是同一个陈旧文件（实际 stat 调用 ${calls.stat} 次）`,
    );
    assert.ok(calls.rm >= 1, `★ 陈旧锁必须真的被删掉（实际 rm 调用 ${calls.rm} 次）`);
    await release();
    release = null;
    assert.equal(fs.existsSync(lockPath), false, '★ 用完锁要释放');
  } finally {
    if (release) { try { await release(); } catch { /* 收尾而已 */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── ④ 写失败必须往上传（不许在 append 里吞掉）─────────────────────────────

test('★ append：端口写失败必须抛出（没有任何路径在写失败后返回成功）', async () => {
  const dir = tempDir('append-fail');
  // 让账本的「父目录」是一个**文件** → mkdir 必然 ENOTDIR：这是真实的写失败。
  const blocker = path.join(dir, 'blocker');
  writeFileSync(blocker, 'x', 'utf8');
  const file = path.join(blocker, 'ledger.json');
  const port = fileLedgerPort({ file, logger: { warn() {} } });
  const ledger = createLedger(port);
  let caught = null;
  try {
    await ledger.append({ goalId: 's1', revision: 1, at: Date.now(), kind: 'accept' });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, '★ 写失败必须抛给调用方（静默吞掉 = 用户以为记上了，其实丢了）');
  assert.ok(
    ['ENOTDIR', 'EEXIST', 'EACCES', 'EPERM'].includes(caught.code),
    `★ 抛出来的要是真实的文件系统错误（实际 code=${caught.code}）`,
  );
});
