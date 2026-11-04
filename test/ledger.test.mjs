/**
 * 目标账本的用例：append-only、正序历史、修订号递增、ack 不改修订号。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  LEDGER_KINDS,
  REASON_MIN_LENGTH,
  contractIsEmpty,
  createLedger,
  diffContracts,
  domainLedgerPort,
  emptyContract,
  fileLedgerPort,
  memoryLedgerPort,
  normalizeContract,
} from '../src/ledger.js';

const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/'],
  deny: ['dist/'],
  acceptance: ['测试通过'],
};

test('账本：三种条目类型与理由最短长度是写死的契约', () => {
  assert.deepEqual([...LEDGER_KINDS], ['declare', 'amend', 'ack']);
  assert.equal(REASON_MIN_LENGTH, 8);
});

test('账本：revision 递增（declare → amend），read 返回最新契约', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const first = await ledger.append({
    goalId: 'g1',
    revision: 1,
    at: 1000,
    kind: 'declare',
    from: null,
    to: CONTRACT,
    reason: '首次声明目标契约',
    by: 'model',
  });
  assert.equal(first.revision, 1);
  assert.equal(await ledger.currentRevision('g1'), 1);
  assert.deepEqual(await ledger.read('g1'), CONTRACT);

  const second = await ledger.append({
    goalId: 'g1',
    revision: 2,
    at: 2000,
    kind: 'amend',
    from: CONTRACT,
    to: { ...CONTRACT, allow: ['src/', 'test/'] },
    reason: '用户要求把测试目录也纳入允许范围',
    by: 'model',
  });
  assert.equal(second.revision, 2);
  assert.equal(await ledger.currentRevision('g1'), 2);
  assert.deepEqual((await ledger.read('g1')).allow, ['src/', 'test/']);
});

test('账本：append-only —— 旧条目不被后来的写入改掉', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const first = await ledger.append({
    goalId: 'g1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  const snapshot = JSON.stringify(first);
  await ledger.append({
    goalId: 'g1', revision: 2, at: 2000, kind: 'amend', from: CONTRACT,
    to: { ...CONTRACT, objective: '做目标面板（改）' }, reason: '用户要求换个做法', by: 'model',
  });

  const history = await ledger.history('g1');
  assert.equal(history.length, 2);
  assert.equal(JSON.stringify(history[0]), snapshot, '第一条记录不能被后来的写入改掉');
  assert.ok(Object.isFrozen(history[0]), '记录是冻结的：调用方改不动');
  assert.throws(() => {
    history[0].reason = '偷偷改掉';
  }, TypeError);
});

test('账本：history 按时间正序，limit 只取最近 N 条且仍是正序', async () => {
  const ledger = createLedger(memoryLedgerPort());
  for (const [index, at] of [1000, 2000, 3000].entries()) {
    await ledger.append({
      goalId: 'g1', revision: index + 1, at, kind: index === 0 ? 'declare' : 'amend',
      from: index === 0 ? null : CONTRACT, to: CONTRACT,
      reason: `第 ${index + 1} 次记录`, by: 'model',
    });
  }
  const history = await ledger.history('g1');
  assert.deepEqual(history.map((entry) => entry.at), [1000, 2000, 3000]);
  assert.deepEqual(history.map((entry) => entry.revision), [1, 2, 3]);

  const limited = await ledger.history('g1', 2);
  assert.equal(limited.length, 2);
  assert.deepEqual(limited.map((entry) => entry.revision), [2, 3], 'limit 取最近 N 条，但顺序仍是正序');
});

test('账本：ack 不改 revision，read 仍是当前契约', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 'g1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  await ledger.append({
    goalId: 'g1', revision: 1, at: 2000, kind: 'ack', from: CONTRACT, to: CONTRACT,
    reason: '这次探索在允许范围内', by: 'model',
  });
  assert.equal(await ledger.currentRevision('g1'), 1, 'ack 不递增 revision');
  assert.deepEqual(await ledger.read('g1'), CONTRACT, 'ack 不改契约');
  const history = await ledger.history('g1');
  assert.equal(history.length, 2);
  assert.equal(history[1].kind, 'ack');
});

test('账本：不同目标互不干扰，没有记录的目标 read 返回 null', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 'g1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: '首次声明目标契约', by: 'model',
  });
  assert.equal((await ledger.history('g1')).length, 1);
  assert.equal((await ledger.history('g2')).length, 0);
  assert.equal(await ledger.read('g2'), null);
  assert.equal(await ledger.currentRevision('g2'), 0);
});

test('账本端口：storage 的 .domain 访问即抛时不炸，退化到文件账本', () => {
  // 真机根因（2026-11-04 自诊断实测）：这个 profile 没挂 storage 的 domain 形态，
  // 读 storage.domain 直接抛 StorageError。原来这一句在 try/catch 之外 →
  // 异常一路抛穿 apply → 插件 fiber failed → 四个 goal_* 工具全没注册。
  const warns = [];
  const ctx = {
    reflect: {
      get(name) {
        return name === 'storage'
          ? {
              get domain() {
                throw new Error("storage form 'domain' is not mounted");
              },
            }
          : undefined;
      },
    },
  };

  let port = null;
  assert.doesNotThrow(() => {
    port = domainLedgerPort(ctx, { logger: { warn: (...args) => warns.push(args.join(' ')) } });
  }, '读不到 .domain 也不能抛 —— 抛出去就会把 apply 拖死');

  assert.ok(port, '应该拿到一个账本端口');
  assert.equal(port.kind, 'file', '退化到文件账本（不是 domain 端口）');
  assert.ok(
    warns.some((line) => line.includes("storage form 'domain' is not mounted")),
    '要留一行 warn（说明是主动退化，不是静默丢数据）',
  );
});

test('契约工具函数：空契约判定、规整与差异', () => {
  assert.ok(contractIsEmpty(emptyContract()));
  assert.ok(contractIsEmpty(null));
  assert.ok(!contractIsEmpty(CONTRACT));
  assert.ok(!contractIsEmpty({ ...emptyContract(), allow: ['src/'] }));

  const normalized = normalizeContract({ objective: '做目标面板', allow: ['src/'] });
  assert.deepEqual(Object.keys(normalized).sort(), ['acceptance', 'allow', 'deny', 'objective']);
  assert.deepEqual(normalized.deny, []);
  assert.throws(() => normalizeContract({ allow: 'src/' }), /必须是字符串数组/);

  const diff = diffContracts(CONTRACT, { ...CONTRACT, objective: '换个目标' });
  assert.deepEqual(Object.keys(diff), ['objective']);
  assert.equal(diff.objective.from, '做目标面板');
  assert.equal(diff.objective.to, '换个目标');
});

test('★ 回归：账本按会话隔离 —— 写 s1 与 s2 两份契约，read 各拿各的', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null,
    to: { ...CONTRACT, objective: 's1 的目标' },
    reason: 's1 首次声明目标契约', by: 'model',
  });
  await ledger.append({
    goalId: 's2', revision: 1, at: 1000, kind: 'declare', from: null,
    to: { ...CONTRACT, objective: 's2 的目标' },
    reason: 's2 首次声明目标契约', by: 'model',
  });

  assert.equal((await ledger.read('s1')).objective, 's1 的目标', 'read(s1) 只能拿到 s1 的');
  assert.equal((await ledger.read('s2')).objective, 's2 的目标', 'read(s2) 只能拿到 s2 的');
  assert.equal((await ledger.history('s1')).length, 1);
  assert.equal((await ledger.history('s2')).length, 1);
  assert.equal(await ledger.currentRevision('s1'), 1);
  assert.equal(await ledger.currentRevision('s2'), 1);
});

test('★ 回归：条目带归属标记 —— 别人的条目混进 key 时被挡住', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const entry = await ledger.append({
    goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: 's1 首次声明目标契约', by: 'model',
  });
  assert.equal(entry.goalId, 's1', '条目必须带归属标记（跨会话隔离的底线证据）');

  // 模拟「账本被写串」：端口把两个会话的条目一起交回来（真机踩过的那个坑）。
  const tornPort = {
    kind: 'fake',
    async load() {
      return [
        { goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: { ...CONTRACT, objective: 's1 的目标' }, reason: 's1 声明', by: 'model' },
        { goalId: 's2', revision: 1, at: 1001, kind: 'declare', from: null, to: { ...CONTRACT, objective: 's2 的目标' }, reason: 's2 声明', by: 'model' },
      ];
    },
    async append() {},
  };
  const torn = createLedger(tornPort);
  assert.equal((await torn.read('s1')).objective, 's1 的目标', '串了也只认自己的那一份');
  assert.equal((await torn.read('s2')).objective, 's2 的目标');
  assert.equal((await torn.history('s1')).length, 1, '别人的条目不进 history');
  assert.equal(await torn.currentRevision('s1'), 1);
});

test('★ 回归：文件账本并发写不串（两个会话同时写，文件仍是合法 JSON）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-board-ledger-'));
  const file = path.join(dir, 'ledger.json');
  try {
    const ledger = createLedger(fileLedgerPort({ file, logger: { warn() {} } }));
    await Promise.all([
      ledger.append({
        goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null,
        to: { ...CONTRACT, objective: 's1 的目标' },
        reason: 's1 首次声明目标契约', by: 'model',
      }),
      ledger.append({
        goalId: 's2', revision: 1, at: 1000, kind: 'declare', from: null,
        to: { ...CONTRACT, objective: 's2 的目标' },
        reason: 's2 首次声明目标契约', by: 'model',
      }),
    ]);

    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(parsed.s1 && parsed.s2, '两个会话的 key 都要在');
    assert.equal(parsed.s1[0].to.objective, 's1 的目标');
    assert.equal(parsed.s2[0].to.objective, 's2 的目标');
    assert.equal((await ledger.read('s1')).objective, 's1 的目标');
    assert.equal((await ledger.read('s2')).objective, 's2 的目标');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
