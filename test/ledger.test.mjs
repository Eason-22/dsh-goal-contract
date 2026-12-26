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
  LEDGER_SHARD_RETENTION_DAYS,
  REASON_MIN_LENGTH,
  contractIsEmpty,
  createLedger,
  diffContracts,
  domainLedgerPort,
  emptyContract,
  fileLedgerPort,
  legacyAcceptanceOf,
  memoryLedgerPort,
  migrateAcceptanceToMilestones,
  normalizeContract,
  pruneLedgerShards,
  resolveService,
} from '../src/ledger.js';
// ★★ t99：启动接线（账本分片保留策略跑一次 + 节流）与封顶写入口的 flush。
import { applyErrorLogPath, runLedgerRetentionOnce } from '../src/index.js';
import { flushBoundedAppends } from '../src/state-route.js';

import { CLASSIFY_DANGER, DANGER_KIND_DATA, classifyToolCallDetail } from '../src/rules.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/ledger.test.mjs' });

const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/'],
  deny: ['dist/'],
  acceptance: ['测试通过'],
};

test('账本：三种条目类型与理由最短长度是写死的契约', () => {
  // ★ 2026-11-11（goal-route-gate）：新增 'route'（一次目标路由决定的留痕）。
  //   kind 白名单是**严格**的 —— 漏了它，工具的返回值会被宿主判成 invalid output（整个工具报废）。
  assert.deepEqual(
    [...LEDGER_KINDS],
    ['declare', 'amend', 'ack', 'milestone', 'card', 'queue', 'route'],
  );
  assert.equal(REASON_MIN_LENGTH, 8);
});

test('★ resolveService：函数**每次重新解析**（不是一次性快照）；抛错 / 非对象 → null（不抛穿）', () => {
  // ★ 这一条钉的是「服务后来才就绪」：第一次取不到，第二次必须拿到。
  let service = null;
  assert.equal(resolveService(() => service), null, '还没注册 → null');
  service = { get() {} };
  assert.equal(resolveService(() => service), service, '注册之后 → 拿到服务');

  // 解析器抛错 / 返回非对象 → 一律降级成 null，**绝不抛穿**调用方。
  assert.equal(resolveService(() => { throw new Error('reflect exploded'); }), null);
  assert.equal(resolveService(() => 42), null);
  assert.equal(resolveService(() => undefined), null);
  assert.equal(resolveService(null), null);
  assert.equal(resolveService(undefined), null);
  // 服务对象老用法照旧（不破坏既有用例）。
  const direct = { get() {} };
  assert.equal(resolveService(direct), direct);
});

test('★ 里程碑与同意标记：what / userApproved / missingCard 透传；老记录没有这些字段也不炸', async () => {
  const ledger = createLedger(memoryLedgerPort());
  // 老条目（没有 what / userApproved / missingCard）——字段**根本不存在**，不是空串。
  const old = await ledger.append({
    goalId: 'g1',
    revision: 1,
    at: 1000,
    kind: 'declare',
    from: null,
    to: CONTRACT,
    reason: '首次声明目标契约',
    by: 'model',
  });
  assert.equal('what' in old, false, '老条目不该凭空多出 what');
  assert.equal('userApproved' in old, false, '老条目不该凭空多出 userApproved');
  assert.equal('missingCard' in old, false, '老条目不该凭空多出 missingCard');

  const milestone = await ledger.append({
    goalId: 'g1',
    revision: 1,
    at: 2000,
    kind: 'milestone',
    from: CONTRACT,
    to: CONTRACT,
    reason: '面板能显示台账了',
    by: 'model',
    what: '面板能显示台账了',
    plain: '面板出了第一版',
  });
  assert.equal(milestone.kind, 'milestone');
  assert.equal(milestone.what, '面板能显示台账了');
  assert.equal(milestone.plain, '面板出了第一版');
  assert.equal(await ledger.currentRevision('g1'), 1, '里程碑不占修订号');

  const amended = await ledger.append({
    goalId: 'g1',
    revision: 2,
    at: 3000,
    kind: 'amend',
    from: CONTRACT,
    to: { ...CONTRACT, objective: '做目标看板' },
    reason: '用户明确要求换目标',
    by: 'model',
    userApproved: { at: 2500, question: '这次按哪个口径做？' },
  });
  assert.deepEqual(amended.userApproved, { at: 2500, question: '这次按哪个口径做？' });

  const noCard = await ledger.append({
    goalId: 'g1',
    revision: 3,
    at: 4000,
    kind: 'amend',
    from: CONTRACT,
    to: { ...CONTRACT, objective: '做目标看板（再改）' },
    reason: '用户明确要求换目标',
    by: 'model',
    missingCard: true,
  });
  assert.equal(noCard.missingCard, true);
  assert.equal('userApproved' in noCard, false, '没有卡就不该多出 userApproved');

  // 读侧照样认得这些条目（历史不炸）。
  const history = await ledger.history('g1');
  assert.deepEqual(history.map((entry) => entry.kind), ['declare', 'milestone', 'amend', 'amend']);
  assert.equal(await ledger.currentRevision('g1'), 3);
});

test('★ kind 白名单从常量数组派生：陌生 kind 不许写进去，但读侧要能收（历史不炸）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  await assert.rejects(
    () => ledger.append({
      goalId: 'g1',
      revision: 1,
      at: 1000,
      kind: 'unknown-kind',
      from: null,
      to: CONTRACT,
      reason: '没见过的类型',
      by: 'model',
    }),
    /kind/,
    '陌生 kind 不许写进账本',
  );
  // 读侧：端口里存着陌生 kind 时，历史照样读得出来（不当成契约）。
  const port = memoryLedgerPort();
  await port.append('g2', {
    goalId: 'g2',
    revision: 1,
    at: 1000,
    kind: 'future-kind',
    from: null,
    to: CONTRACT,
    reason: '未来版本的条目',
    by: 'model',
  });
  const other = createLedger(port);
  assert.equal((await other.history('g2')).length, 1, '陌生 kind 的条目要能读出来');
  assert.equal(await other.currentRevision('g2'), 0, '陌生 kind 不影响修订号');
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
  assert.deepEqual(await ledger.read('g1'), normalizeContract(CONTRACT),
    '★ t83：读回来的契约是**两层形状**（验收条目 + 里程碑）；旧式字符串被摊平成「没有里程碑的条目」');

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
  assert.deepEqual(await ledger.read('g1'), normalizeContract(CONTRACT), 'ack 不改契约');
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

test('账本端口：storage 的 .domain 访问即抛时不炸，退化到 stateDir 下的分片账本', () => {
  // 真机根因（2026-11-04 自诊断实测）：这个 profile 没挂 storage 的 domain 形态，
  // 读 storage.domain 直接抛 StorageError。原来这一句在 try/catch 之外 →
  // 异常一路抛穿 apply → 插件 fiber failed → 四个 goal_* 工具全没注册。
  // ★ 2026-11-15（S2b 账本分片）：退化路径改成「stateDir 下的分片账本」——
  //   ledger/ 目录在就用它；整本 ledger.json 在则先一次性迁移过去。
  // ★ 必须传临时 stateDir：不传就落到 defaultStateDir()（= 真实生产账本
  //   C:/Users/Administrator/.dsh/storages/dsh-goal-contract），
  //   测试会把生产账本整个迁走。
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

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-port-'));
  try {
    let port = null;
    assert.doesNotThrow(() => {
      port = domainLedgerPort(ctx, { stateDir, logger: { warn: (...args) => warns.push(args.join(' ')) } });
    }, '读不到 .domain 也不能抛 —— 抛出去就会把 apply 拖死');

    assert.ok(port, '应该拿到一个账本端口');
    assert.equal(port.kind, 'shard', '退化到 stateDir 下的分片账本（不是 domain 端口，也不是文件账本）');
    assert.ok(
      warns.some((line) => line.includes("storage form 'domain' is not mounted")),
      '要留一行 warn（说明是主动退化，不是静默丢数据）',
    );
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('契约工具函数：空契约判定、规整与差异', () => {
  assert.ok(contractIsEmpty(emptyContract()));
  assert.ok(contractIsEmpty(null));
  assert.ok(!contractIsEmpty(CONTRACT));
  assert.ok(!contractIsEmpty({ ...emptyContract(), allow: ['src/'] }));

  const normalized = normalizeContract({ objective: '做目标面板', allow: ['src/'] });
  // ★ v5（0.5.0）：顶层键从 `acceptance` 换成 `milestones`（里程碑为父、验收条目为子）；
  //   `acceptance` 是**派生**的兼容投影（0.4.0 形状）；执行方案字段已整套移除。
  assert.deepEqual(
    Object.keys(normalized).sort(),
    ['acceptance', 'allow', 'deny', 'milestones', 'objective'],
  );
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ledger-'));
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

// ── 端口枚举与契约快照（启动预热要用） ──────────────────────────────────────

test('账本端口：memory 与 file 都能列出目标 id', async () => {
  const memory = memoryLedgerPort();
  const memoryLedger = createLedger(memory);
  await memoryLedger.append({
    goalId: 'm1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: 'm1 首次声明目标契约', by: 'model',
  });
  await memoryLedger.append({
    goalId: 'm2', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT,
    reason: 'm2 首次声明目标契约', by: 'model',
  });
  assert.deepEqual((await memory.listGoalIds()).sort(), ['m1', 'm2'], '内存端口列的是 store 的键');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ids-'));
  try {
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, JSON.stringify({
      f1: [{ goalId: 'f1', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT, reason: 'f1 首次声明目标契约', by: 'model' }],
      f2: [{ goalId: 'f2', revision: 1, at: 1000, kind: 'declare', from: null, to: CONTRACT, reason: 'f2 首次声明目标契约', by: 'model' }],
    }), 'utf8');
    const port = fileLedgerPort({ file, logger: { warn() {} } });
    assert.deepEqual(
      (await port.listGoalIds()).sort(),
      ['f1', 'f2'],
      '文件端口列的是账本文件顶层的键（两个 goal 的 id 都要在）',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归：contractsSnapshot —— 两个目标各自取最后一条 declare/amend，别人的条目不串，空契约跳过', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-snap-'));
  try {
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, JSON.stringify({
      s1: [
        { goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null, to: { ...CONTRACT, objective: 's1 第一版' }, reason: 's1 首次声明目标契约', by: 'model' },
        { goalId: 's1', revision: 2, at: 2000, kind: 'amend', from: null, to: { ...CONTRACT, objective: 's1 最终版' }, reason: 's1 修订目标契约', by: 'model' },
      ],
      s2: [
        { goalId: 's2', revision: 1, at: 1000, kind: 'declare', from: null, to: { ...CONTRACT, objective: 's2 的目标' }, reason: 's2 首次声明目标契约', by: 'model' },
        // 别的会话的条目混在 s2 的 key 下 → ownedEntries 必须挡住（否则 s2 读到别人的）
        { goalId: 'other', revision: 9, at: 3000, kind: 'amend', from: null, to: { ...CONTRACT, objective: '别人的目标' }, reason: '别的会话修订目标契约', by: 'model' },
      ],
      s3: [
        { goalId: 's3', revision: 1, at: 1000, kind: 'declare', from: null, to: { objective: '', allow: [], deny: [], acceptance: [] }, reason: '空契约', by: 'model' },
      ],
    }), 'utf8');

    const ledger = createLedger(fileLedgerPort({ file, logger: { warn() {} } }));
    const snapshot = await ledger.contractsSnapshot();

    assert.ok(snapshot instanceof Map, '快照是 Map');
    assert.equal(snapshot.size, 2, '两个目标的非空契约都进快照，空契约不进');
    assert.equal(snapshot.get('s1').objective, 's1 最终版', 's1 取最后一条 declare/amend');
    assert.equal(snapshot.get('s2').objective, 's2 的目标', 's2 取自己那一条，别人的条目不串');
    assert.equal(snapshot.has('s3'), false, '空契约不进快照');
    assert.equal(snapshot.has('other'), false, '别人的目标不进快照');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('账本端口：domain-table 形态不可枚举 —— listGoalIds 返回 null，快照返回 null（不可枚举 ≠ 空）且不抛', async (t) => {
  // ★ S2b：这条路径虽然走的是 domain-table（不读盘），但**也必须给一个临时 stateDir** ——
  //   不给的话 stateDir 会落到 DSH home（真机账本就在那儿），S2b 的迁移逻辑会在真账本上跑一遍。
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-port-'));
  t.after(() => { fs.rmSync(stateDir, { recursive: true, force: true }); });
  const ctx = {
    reflect: {
      get(name) {
        if (name !== 'storage') return undefined;
        return {
          domain: {
            get: () => ({
              // 域的表只有 get / put —— 没有「列出所有键」的能力
              table: () => ({
                get: () => null,
                put: async () => {},
              }),
            }),
          },
        };
      },
    },
  };

  const port = domainLedgerPort(ctx, { stateDir, logger: { warn() {} } });
  assert.equal(port.kind, 'domain-table', '应该是 domain-table 形态');

  let ids = 'NOT-CALLED';
  await assert.doesNotReject(async () => { ids = await port.listGoalIds(); });
  assert.equal(ids, null, '不可枚举 → 显式返回 null（不是空数组，也不是抛错）');

  const ledger = createLedger(port);
  let snapshot = 'NOT-CALLED';
  await assert.doesNotReject(async () => { snapshot = await ledger.contractsSnapshot(); });
  // ★★★ t31（F1）：**不可枚举 ≠ 空** —— 以前这里返回**空 Map**，
  //   调用方（目标变更闸）分不出「枚举不了」与「账本里确实没有契约」
  //   ⇒ 把「枚举不了」当成「首次 declare」⇒ 放行了一次本该被拒的重复 declare。
  //   现在按账本已有的约定（listGoalIds / port.snapshotSync 都用 null 表示「不支持枚举」）
  //   返回 **null**；**空 Map 继续表示「枚举到了，确实没有契约」**。
  assert.equal(snapshot, null, '不可枚举 → 显式返回 null（不是空 Map：那是「真的没有契约」）');

  // 同步那条也一样：不可枚举 → null，不抛错。
  let syncSnapshot = 'NOT-CALLED';
  await assert.doesNotReject(async () => { syncSnapshot = ledger.contractsSnapshotSync(); });
  assert.equal(syncSnapshot, null, '同步快照：不可枚举 → null（不是空 Map）');
});

test('★ t31（F1）：**能枚举但真的没有契约** ⇒ 快照是空 Map（不是 null）—— 两者的区别必须分得开', async () => {
  // ★ 这条是 F1 的另一半：改完「不可枚举 → null」之后，
  //   **「账本是空的」必须仍然是空 Map** —— 否则调用方会把「空的」也当成「判不出来」，
  //   于是「首次 declare 免闸」这条正常的路也被堵死（那比原来的洞更糟）。
  const ledger = createLedger(memoryLedgerPort());
  const syncSnapshot = ledger.contractsSnapshotSync();
  assert.ok(syncSnapshot instanceof Map, '能枚举 ⇒ 快照是 Map');
  assert.equal(syncSnapshot.size, 0, '能枚举但账本里没有契约 ⇒ 空 Map');
  const asyncSnapshot = await ledger.contractsSnapshot();
  assert.ok(asyncSnapshot instanceof Map, '异步那条同一个口径：能枚举 ⇒ Map');
  assert.equal(asyncSnapshot.size, 0, '能枚举但账本里没有契约 ⇒ 空 Map');
});

test('★ 回归（缺陷 A）：同步快照与异步快照口径一致（同一份账本、同一套过滤）', async () => {
  const port = memoryLedgerPort();
  const ledger = createLedger(port);
  await ledger.append({ kind: 'declare', revision: 1, to: CONTRACT, reason: '首次声明目标契约', by: 'model', goalId: 's1' });
  await ledger.append({ kind: 'amend', revision: 2, to: { ...CONTRACT, objective: '改过的目标' }, reason: '用户明确要求换目标', by: 'model', goalId: 's1' });
  await ledger.append({ kind: 'declare', revision: 1, to: CONTRACT, reason: '另一个会话的声明', by: 'model', goalId: 's2' });
  // 账本被写串时：s1 的 key 下挂着 s2 的条目 → 归属标记要把它挡住。
  await port.append('s1', {
    goalId: 's2', kind: 'amend', revision: 99,
    to: { ...CONTRACT, objective: '串进来的契约' },
    reason: '串数据', by: 'model', at: 0,
  });

  const asyncSnapshot = await ledger.contractsSnapshot();
  const syncSnapshot = ledger.contractsSnapshotSync();
  assert.equal(syncSnapshot.size, asyncSnapshot.size, '同步与异步快照的条目数必须一致');
  assert.equal(syncSnapshot.size, 2, '两个会话各一份契约');
  assert.equal(syncSnapshot.get('s1').objective, '改过的目标', '取最后一条 declare/amend');
  assert.equal(syncSnapshot.get('s2').objective, '做目标面板', '别的会话有自己的一份');
  assert.notEqual(
    JSON.stringify(syncSnapshot.get('s1')),
    JSON.stringify(syncSnapshot.get('s2')),
    '两个会话的契约不许串',
  );
});

test('★ 回归（缺陷 A）：账本文件坏了 → 同步读容错（空快照 + 一行 warn，不抛穿）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-broken-'));
  const file = path.join(dir, 'ledger.json');
  const warns = [];
  try {
    fs.writeFileSync(file, '{ 这不是合法 JSON', 'utf8');
    const port = fileLedgerPort({ file, logger: { warn: (message) => warns.push(String(message)) } });
    const ledger = createLedger(port);
    let snapshot = null;
    assert.doesNotThrow(() => { snapshot = ledger.contractsSnapshotSync(); });
    assert.ok(snapshot instanceof Map);
    assert.equal(snapshot.size, 0, '读不出来 = 空快照');
    assert.ok(warns.some((message) => /读不出来/.test(message)), '必须有一行 warn（不许静默当空账本）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归（缺陷 A）：文件端口的同步读拿得到已声明的契约（热重载预热用）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-syncfile-'));
  const file = path.join(dir, 'ledger.json');
  try {
    const port = fileLedgerPort({ file, logger: { warn() {} } });
    const ledger = createLedger(port);
    await ledger.append({ kind: 'declare', revision: 1, to: CONTRACT, reason: '首次声明目标契约', by: 'model', goalId: 's1' });
    const snapshot = ledger.contractsSnapshotSync();
    assert.equal(snapshot.size, 1, '同步读要能读出已声明的契约');
    assert.equal(snapshot.get('s1').objective, '做目标面板');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归（2026-11-06 真机「勾了没反应」）：验收勾选必须真的存进账本并能读回来', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const goalId = 's-accept';

  await ledger.append({
    kind: 'accept',
    goalId,
    revision: 1,
    reason: '勾选了一个验收条件',
    by: 'user',
    accept: { index: 0, checked: true, text: '第一条验收' },
  });

  const entries = await ledger.history(goalId);
  const saved = entries.find((entry) => entry.kind === 'accept');
  assert.ok(saved, '账本里必须有一条 accept 记录');

  // ★ 这两条就是真机 bug 的核心：以前 accept 被字段白名单整块丢掉、at 变成 null。
  assert.ok(saved.accept, 'accept 载荷必须落在账本里（以前整块被丢掉）');
  assert.equal(saved.accept.index, 0, '要能读出「勾的是第几条」');
  assert.equal(saved.accept.checked, true, '要能读出「勾还是取消」');
  assert.equal(saved.accept.text, '第一条验收', '文本也要留');
  assert.ok(Number.isFinite(saved.at) && saved.at > 0, 'at 必须是真时间戳（以前是 null）');

  // 再写一条「取消勾选」：两条都在（append-only），最后一条说了算。
  await ledger.append({
    kind: 'accept',
    goalId,
    revision: 1,
    reason: '取消勾选了一个验收条件',
    by: 'user',
    accept: { index: 0, checked: false, text: '第一条验收' },
  });
  const accepts = (await ledger.history(goalId)).filter((entry) => entry.kind === 'accept');
  assert.equal(accepts.length, 2, '两条记录都在（不覆盖历史）');
  assert.equal(accepts[accepts.length - 1].accept.checked, false, '最后一条说了算');

  // 脏数据：index 非法 → 条目照记，但 accept 载荷不许进账本。
  const before = (await ledger.history(goalId)).length;
  await ledger.append({
    kind: 'accept',
    goalId,
    revision: 1,
    reason: '脏数据',
    by: 'user',
    accept: { index: -3, checked: true, text: 'x' },
  });
  const after = await ledger.history(goalId);
  assert.equal(after.length, before + 1, '条目本身照记');
  assert.equal(after[after.length - 1].accept, undefined, '非法 index 的 accept 不许进账本');
});

// ── 2026-11-09：真实文件上的写入链路（原子写 + 锁）走一遍完整来回 ──────────────
//
// ★ 为什么这条放在这里（而不是只在新文件里测）：`fileLedgerPort` 的**退化路径**
//   （宿主机没有 storage-domain 时）是用户真实会遇到的那条 —— 它必须能
//   写进去、读回来、文件是合法 JSON、锁与临时文件一个都不留。
test('★ 账本写入（真实文件）：append → history 读回、文件是合法 JSON、readHealth=ok、锁与临时文件都不留', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-file-'));
  const file = path.join(dir, 'ledger.json');
  const port = fileLedgerPort({ file, logger: { warn() {} } });
  const ledger = createLedger(port);
  await ledger.append({
    goalId: 's1',
    revision: 0,
    at: 1700000000000,
    kind: 'declare',
    from: emptyContract(),
    to: CONTRACT,
    reason: '用例前置：初始声明',
    by: 'model',
  });
  await ledger.append({
    goalId: 's1',
    revision: 0,
    at: 1700000000001,
    kind: 'accept',
    accept: { index: 0, checked: true, text: '跑通测试套件' },
  });
  const entries = await ledger.history('s1');
  assert.equal(entries.length, 2, `两次 append 都要读得回来（实际 ${entries.length} 条）`);
  assert.deepEqual(entries.map((entry) => entry.kind), ['declare', 'accept'], '正序：先声明再勾选');
  assert.equal(entries[1].accept.text, '跑通测试套件', 'accept 载荷要原样还在');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')); // 半截 JSON 会在这里当场炸
  assert.equal(parsed.s1.length, 2, '磁盘上就是这两条');
  assert.equal(await port.readHealth(), 'ok', 'readHealth 要如实说「读得到」');
  assert.equal(fs.existsSync(`${file}.lock`), false, '★ 锁文件必须释放（残留 = 下次谁也拿不到锁）');
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    [],
    '★ 临时文件一个都不许留',
  );
});

// ── 2026-11-14：危险类闸「覆盖写账本」只认账本数据文件，不误伤源码 / 测试 / 产物 ──
//
// ★ 为什么这条放在这里：旧口径只看「基名含 ledger」，把「改插件自己的源码
//   src/ledger.js」也判成「覆盖写账本」直接拒掉 —— 那不是删改数据，是改代码。
test('★ 危险类闸：写插件自己的源码 src/ledger.js 不许判成「覆盖写账本」', () => {
  const detail = classifyToolCallDetail({
    tool: 'write',
    args: { file_path: 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/src/ledger.js' },
  });
  assert.notEqual(detail.class, CLASSIFY_DANGER, '★ 写插件自己的源码不是危险类（那是改代码，不是改历史记录）');
  assert.notEqual(detail.dangerKind, DANGER_KIND_DATA, '★ 写插件自己的源码不许判成「删改数据」');
});

test('★ 危险类闸：写测试 / 产物里的 ledger.* 同样不许判成「覆盖写账本」', () => {
  for (const file of [
    'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/test/ledger.test.mjs',
    'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/dist/ledger.js',
    'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/src/ledger.js',
  ]) {
    const detail = classifyToolCallDetail({ tool: 'write', args: { file_path: file } });
    assert.notEqual(detail.class, CLASSIFY_DANGER, '★ ' + file + ' 不是危险类');
    assert.notEqual(detail.dangerKind, DANGER_KIND_DATA, '★ ' + file + ' 不许判成「删改数据」');
  }
});

test('★ 危险类闸：写真实账本文件仍然直接拒（危险类 · 改历史记录），文案不许变', () => {
  for (const file of [
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json',
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.jsonl',
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json.migrated-20260101-120000',
    'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.backup.json',
  ]) {
    const detail = classifyToolCallDetail({ tool: 'write', args: { file_path: file } });
    assert.equal(detail.class, CLASSIFY_DANGER, '★ 覆盖写账本仍然必须是危险类：' + file);
    assert.equal(detail.dangerKind, DANGER_KIND_DATA, '★ 危险子类必须是「删改数据」：' + file);
    assert.match(detail.reason, /覆盖写账本/, '★ 文案不许改：' + file);
    assert.match(detail.reason, /危险类（改历史记录）：直接拒，不弹卡/, '★ 文案不许改：' + file);
  }
});

test('★ 危险类闸：读账本不算覆盖写（只有会改东西的动作才判）', () => {
  const detail = classifyToolCallDetail({
    tool: 'read',
    args: { file_path: 'C:/Users/Administrator/.dsh/storages/dsh-goal-contract/ledger.json' },
  });
  assert.notEqual(detail.class, CLASSIFY_DANGER, '★ 读账本不是覆盖写账本');
});

// ═══════════════════════════════════════════════════════════════════════════
// t99 / t102：账本分片**保留策略**（用户拍板：只保留最近 **7 天**）
//
// ★ 真机读数：分片目录 3584 个分片 / 119MB，而且**只增不减** ⇒ 必须有清理。
// ★ 这组用例钉住五件事：
//   ① 只删**过期**的 `.jsonl` 分片；非 `.jsonl`、子目录、上层的 `ledger.json` 都不动；
//   ② 保留天数可配置（**生产默认 7 天**，测试可传小值）；
//   ③ 删不掉的**逐个跳过**：其它照删，不抛、不中断；
//   ④ 启动接线跑一次（**有节流**：第二次不再扫目录），诊断写进 apply-error.log；
//   ⑤ ★★ t102：**不传参数**时按的就是 7 天（生产默认值），且诊断行印出的天数是 7
//      —— 上一版这条是假绿：用例自己传了参数，默认值写错成 30 也全绿。
// ═══════════════════════════════════════════════════════════════════════════

test('★ t99：分片保留策略 —— 只删过期分片（非 .jsonl / 子目录 / 上层 ledger.json 都不动）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-'));
  const shardDir = path.join(dir, 'ledger');
  fs.mkdirSync(shardDir, { recursive: true });
  const oldShard = path.join(shardDir, 'old-target.jsonl');
  const freshShard = path.join(shardDir, 'fresh-target.jsonl');
  const noteFile = path.join(shardDir, 'notes.txt');
  const subDir = path.join(shardDir, 'sub');
  fs.writeFileSync(oldShard, '{"entry":1}\n', 'utf8');
  fs.writeFileSync(freshShard, '{"entry":2}\n', 'utf8');
  fs.writeFileSync(noteFile, '不是分片\n', 'utf8');
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'nested.jsonl'), '{"entry":3}\n', 'utf8');
  // ★ 上层的 ledger.json = 迁移前的**冻结快照** —— 它在分片目录外面，更不许动。
  const legacySnapshot = path.join(dir, 'ledger.json');
  fs.writeFileSync(legacySnapshot, '{"legacy":true}\n', 'utf8');
  // ★ mtime：40 天前 / 5 天前 / 更老（默认保留 7 天 ⇒ 只该删 40 天前那个）。
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  fs.utimesSync(oldShard, new Date(now - 40 * day), new Date(now - 40 * day));
  fs.utimesSync(freshShard, new Date(now - 5 * day), new Date(now - 5 * day));
  fs.utimesSync(noteFile, new Date(now - 400 * day), new Date(now - 400 * day));
  fs.utimesSync(path.join(subDir, 'nested.jsonl'), new Date(now - 400 * day), new Date(now - 400 * day));
  fs.utimesSync(legacySnapshot, new Date(now - 400 * day), new Date(now - 400 * day));

  const lines = [];
  const summary = pruneLedgerShards(shardDir, { now, writeDiagnostic: (line) => lines.push(String(line)) });

  assert.equal(fs.existsSync(oldShard), false, '★ 40 天前的分片必须被删掉');
  assert.equal(fs.existsSync(freshShard), true, '★ 5 天前的分片必须留着');
  assert.equal(fs.existsSync(noteFile), true, '★ 非 .jsonl 文件不许动');
  assert.equal(fs.existsSync(subDir), true, '★ 子目录不许动（不递归）');
  assert.equal(fs.existsSync(path.join(subDir, 'nested.jsonl')), true, '★ 子目录里的分片不许动');
  assert.equal(fs.existsSync(legacySnapshot), true, '★ 上层的 ledger.json（冻结快照）不许动');
  assert.equal(summary.removed, 1, '★ 只清理了 1 个');
  assert.equal(summary.kept, 1, '★ 保留 1 个');
  assert.equal(summary.failed, 0, '★ 没有删不掉的');
  assert.equal(lines.length, 1, '★ 清理要有一行诊断（不许静默删）');
  assert.match(lines[0], /清理 1 个/u, '★ 诊断要写清清理了几个');
  assert.match(lines[0], /保留 1 个/u, '★ 诊断要写清保留了几个');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ t99：保留天数可配置（生产默认 7 天；传更小的值时更近的分片也会被清）', () => {
  assert.equal(LEDGER_SHARD_RETENTION_DAYS, 7, '★ 生产默认保留 7 天（用户拍板）');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-days-'));
  const shardDir = path.join(dir, 'ledger');
  fs.mkdirSync(shardDir, { recursive: true });
  const fiveDays = path.join(shardDir, 'five.jsonl');
  const twoDays = path.join(shardDir, 'two.jsonl');
  fs.writeFileSync(fiveDays, '{"entry":1}\n', 'utf8');
  fs.writeFileSync(twoDays, '{"entry":2}\n', 'utf8');
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  fs.utimesSync(fiveDays, new Date(now - 5 * day), new Date(now - 5 * day));
  fs.utimesSync(twoDays, new Date(now - 2 * day), new Date(now - 2 * day));

  // ★ 保留期改成 1 天 ⇒ 5 天前那个也过期了（默认 7 天时它是「保留」的）。
  const lines = [];
  const summary = pruneLedgerShards(shardDir, {
    retentionDays: 1,
    now,
    writeDiagnostic: (line) => lines.push(String(line)),
  });
  // ★ 天数**跟着实际值走**：传 1 就印 1 天（与「不传参印 7 天」对照）。
  console.log('t102 传 retentionDays=1 时的诊断行 =', lines[0] ?? '（没写诊断）');
  assert.match(String(lines[0] ?? ''), /保留策略（1 天）/u, '★ 传 1 天时诊断行必须印 1 天');
  assert.equal(summary.removed, 2, '★ 保留期 1 天 ⇒ 两个都过期');
  assert.equal(summary.retentionDays, 1, '★ 摘要要写清用的保留天数');
  assert.equal(fs.existsSync(fiveDays), false, '★ 5 天前的分片在 1 天保留期下也被清');
  assert.equal(fs.existsSync(twoDays), false, '★ 2 天前的分片在 1 天保留期下也被清');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ★★★ t102 守卫：**不传参数**时按生产默认值（7 天）判 —— 这条专门堵上一版那种假绿。
//
// 上一版的坑：`LEDGER_SHARD_RETENTION_DAYS` 写的是 30（用户拍板的是 7），
// 而所有用例**自己传了 retentionDays** ⇒ 默认值错了也全绿。
// 现在这条用例**一个参数都不传**（只给 now / writeDiagnostic），走的就是真机那条路：
//   src/index.js 的启动接线 `runLedgerRetentionOnce(ledgerStateDir, { logger })` 不传 retentionDays。
test('★★★ t102：不传任何参数 ⇒ 按生产默认 7 天判（诊断行也必须印 7 天，不许印 30）', async () => {
  // ① 常量本身就是 7（生产默认值 = 用户拍板的 7 天）。
  assert.equal(LEDGER_SHARD_RETENTION_DAYS, 7, '★ 生产默认保留期必须是 7 天');

  // ② 纯函数层：**不传 retentionDays**（只传 now 与诊断通道）。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-default-'));
  const shardDir = path.join(dir, 'ledger');
  fs.mkdirSync(shardDir, { recursive: true });
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  // 10 天前 ⇒ 7 天保留期下**过期**（若是旧的 30 天默认值，它会**留着** —— 正好区分两者）。
  const tenDays = path.join(shardDir, 'ten-days.jsonl');
  // 6 天前 / 3 天前 ⇒ 7 天保留期下**都留着**（若误用 1 天等更小值就会被清 —— 也区分得开）。
  const sixDays = path.join(shardDir, 'six-days.jsonl');
  const threeDays = path.join(shardDir, 'three-days.jsonl');
  for (const [file, age] of [[tenDays, 10], [sixDays, 6], [threeDays, 3]]) {
    fs.writeFileSync(file, '{"entry":1}\n', 'utf8');
    fs.utimesSync(file, new Date(now - age * day), new Date(now - age * day));
  }
  const lines = [];
  const summary = pruneLedgerShards(shardDir, { now, writeDiagnostic: (line) => lines.push(String(line)) });
  // ★ 把「删完之后还剩哪些分片」打出来（取证用：一眼看清是 10 天前那个被删、6/3 天前留着）。
  console.log(
    't102 不传参清理后，还剩下的分片 =',
    JSON.stringify(fs.readdirSync(shardDir).filter((name) => name.endsWith('.jsonl')).sort()),
    '｜removed =', summary.removed, '｜kept =', summary.kept, '｜retentionDays =', summary.retentionDays,
  );

  assert.equal(summary.retentionDays, 7, '★ 不传参数 ⇒ 摘要里的保留天数必须是 7');
  assert.equal(fs.existsSync(tenDays), false, '★ 10 天前的分片在默认 7 天下必须被删（30 天默认值下它会留着）');
  assert.equal(fs.existsSync(sixDays), true, '★ 6 天前的分片在默认 7 天下必须留着');
  assert.equal(fs.existsSync(threeDays), true, '★ 3 天前的分片在默认 7 天下必须留着');
  assert.equal(summary.removed, 1, '★ 只删 1 个（就那个 10 天前的）');
  assert.equal(summary.kept, 2, '★ 保留 2 个');
  assert.equal(lines.length, 1, '★ 清理要有一行诊断');
  // ③ 诊断行的天数**跟着实际值走**：必须是 7，不许还是 30。
  assert.match(lines[0], /保留策略（7 天）/u, `★ 诊断行必须印 7 天（实际：${lines[0]}）`);
  assert.doesNotMatch(lines[0], /30 天/u, '★ 诊断行不许再印 30 天（默认值已经改了）');
  fs.rmSync(dir, { recursive: true, force: true });

  // ④ 真机那条路：启动接线 `runLedgerRetentionOnce(ledgerStateDir, { logger })` ——
  //    只给 logger，**不给 retentionDays**，看它是不是也按 7 天。
  const bootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-default-boot-'));
  const bootShardDir = path.join(bootDir, 'ledger');
  fs.mkdirSync(bootShardDir, { recursive: true });
  const bootOld = path.join(bootShardDir, 'ten-days.jsonl');
  const bootFresh = path.join(bootShardDir, 'three-days.jsonl');
  for (const [file, age] of [[bootOld, 10], [bootFresh, 3]]) {
    fs.writeFileSync(file, '{"entry":1}\n', 'utf8');
    fs.utimesSync(file, new Date(Date.now() - age * day), new Date(Date.now() - age * day));
  }
  const bootSummary = runLedgerRetentionOnce(bootDir, { logger: { warn() {}, info() {}, debug() {} } });
  assert.equal(bootSummary?.retentionDays, 7, '★ 启动接线不传参数 ⇒ 也必须按 7 天');
  assert.equal(bootSummary?.removed, 1, '★ 启动接线真的删掉了 10 天前的分片');
  assert.equal(fs.existsSync(bootOld), false, '★ 10 天前的分片被清掉');
  assert.equal(fs.existsSync(bootFresh), true, '★ 3 天前的分片留着');
  await flushBoundedAppends();
  const bootLog = fs.readFileSync(applyErrorLogPath(bootDir), 'utf8');
  const bootLine = bootLog.split('\n').find((line) => line.includes('账本分片保留策略')) ?? '';
  console.log('t102 默认值诊断行 =', bootLine);
  assert.match(bootLine, /保留策略（7 天）/u, `★ 真机那条路的诊断行也要印 7 天（实际：${bootLine}）`);
  fs.rmSync(bootDir, { recursive: true, force: true });
});

test('★ t99：有一个分片删不掉 ⇒ 跳过它、其它照删（不抛、不中断）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-locked-'));
  const shardDir = path.join(dir, 'ledger');
  fs.mkdirSync(shardDir, { recursive: true });
  const locked = path.join(shardDir, 'locked.jsonl');
  const deletable = path.join(shardDir, 'deletable.jsonl');
  fs.writeFileSync(locked, '{"entry":1}\n', 'utf8');
  fs.writeFileSync(deletable, '{"entry":2}\n', 'utf8');
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  fs.utimesSync(locked, new Date(now - 40 * day), new Date(now - 40 * day));
  fs.utimesSync(deletable, new Date(now - 40 * day), new Date(now - 40 * day));

  const warns = [];
  const summary = pruneLedgerShards(shardDir, {
    now,
    // ★ 模拟「被占用 / 权限不足」：这一个删不掉。
    removeFile: (file) => {
      if (file === locked) throw new Error('EBUSY: resource busy or locked');
      fs.rmSync(file, { force: true });
    },
    logger: { warn: (m) => warns.push(String(m)) },
  });

  assert.equal(fs.existsSync(locked), true, '★ 删不掉的那个必须还在');
  assert.equal(fs.existsSync(deletable), false, '★ 其它过期分片照删（不许被一个失败打断）');
  assert.equal(summary.removed, 1, '★ 删成了 1 个');
  assert.equal(summary.failed, 1, '★ 跳过 1 个');
  assert.equal(warns.length, 1, '★ 删不掉要 warn 一句（跳过，不是静默）');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ t99：升级场景 —— 装新版前就存在的超期分片，第一次启动就被清掉（不依赖任何新写入）', async () => {
  // ★★ 用户亲自点出来的硬要求：
  //   「为什么刚刚你手动删了？不应该用机制来删吗？不然别的用户装了我们的插件，他们那些历史的多余的不就删不了了吗」
  //   ⇒ 清理**不依赖任何新写入**：升级前就在那儿的老分片，第一次启动就要被清掉。
  //   ⇒ 这里**不写任何账本记录**，直接把分片摆好（mtime 改老），只跑一次启动清理。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-upgrade-'));
  const shardDir = path.join(dir, 'ledger');
  fs.mkdirSync(shardDir, { recursive: true });
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const aged = [];
  for (const [name, age] of [['old-a.jsonl', 10], ['old-b.jsonl', 10], ['old-c.jsonl', 9]]) {
    const file = path.join(shardDir, name);
    fs.writeFileSync(file, '{"entry":1}\n', 'utf8');
    fs.utimesSync(file, new Date(now - age * day), new Date(now - age * day));
    aged.push(file);
  }
  const kept = [];
  // ★ 边界别踩在「正好 7 天」上（mtime 与 cutoff 比的是毫秒）—— 取 6/3/0 天，
  //   都是「保留期内」的分片。
  for (const [name, age] of [['fresh-a.jsonl', 6], ['fresh-b.jsonl', 3], ['fresh-c.jsonl', 0]]) {
    const file = path.join(shardDir, name);
    fs.writeFileSync(file, '{"entry":2}\n', 'utf8');
    fs.utimesSync(file, new Date(now - age * day), new Date(now - age * day));
    kept.push(file);
  }

  // ★ 保留期 7 天（可配置）⇒ 10 天前 / 9 天前的超期，7 天内的一条不少。
  const summary = runLedgerRetentionOnce(dir, {
    logger: { warn() {}, info() {}, debug() {} },
    retentionDays: 7,
  });
  assert.equal(summary?.removed, 3, '★ 升级前就在的超期分片，第一次启动就要被清掉（不依赖新写入）');
  for (const file of aged) {
    assert.equal(fs.existsSync(file), false, `★ 超期分片必须被删：${path.basename(file)}`);
  }
  for (const file of kept) {
    assert.equal(fs.existsSync(file), true, `★ 保留期内的分片一条都不许少：${path.basename(file)}`);
  }
  assert.equal(summary?.kept, 3, '★ 保留 3 个');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ t99：启动接线 —— 跑一次就有节流（第二次不再扫目录），诊断写进 apply-error.log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-retention-boot-'));
  const shardDir = path.join(dir, 'ledger');
  fs.mkdirSync(shardDir, { recursive: true });
  const oldShard = path.join(shardDir, 'old-target.jsonl');
  fs.writeFileSync(oldShard, '{"entry":1}\n', 'utf8');
  const day = 24 * 60 * 60 * 1000;
  fs.utimesSync(oldShard, new Date(Date.now() - 40 * day), new Date(Date.now() - 40 * day));

  // ★ 第一次：启动时清一次（走的是插件接线那条路：目录 = <stateDir>/ledger）。
  const first = runLedgerRetentionOnce(dir, { logger: { warn() {}, info() {}, debug() {} } });
  assert.equal(first?.removed, 1, '★ 启动时必须清掉过期分片');
  assert.equal(fs.existsSync(oldShard), false, '★ 过期分片被删了');

  // ★ 诊断写进 apply-error.log（走封顶写入口 ⇒ 异步 ⇒ 读之前先 flush）。
  await flushBoundedAppends();
  const log = fs.readFileSync(applyErrorLogPath(dir), 'utf8');
  const logLine = log.split('\n').find((line) => line.includes('账本分片保留策略')) ?? '';
  // ★ 把**日志里那一行的原文**打出来（取证用：跑一次就能看到用户/运维看到的那行字）。
  console.log('清理诊断行 =', logLine);
  assert.match(log, /账本分片保留策略/u, '★ 清理要有一行诊断（不是静默删）');
  assert.match(log, /清理 1 个/u, '★ 诊断要写清清理了几个');

  // ★ 第二次：**节流** —— 同一个进程里不再扫目录（apply() 可能被反复调用）。
  const second = runLedgerRetentionOnce(dir, { logger: { warn() {}, info() {}, debug() {} } });
  assert.equal(second, null, '★ 第二次必须被节流掉（不许每次面板刷新都扫目录）');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── t127：读侧不许被「修写入」的动作搞坏（历史老契约照常读）────────────────────
//
// ★ t127 在**写侧**加了一道形状守卫（老键 `acceptance` 上放着 0.5.0 的形状 ⇒ 当场拒，
//   绝不静默落成一条空验收）。读侧的口径与写侧**相反**：读侧要的是「**不丢字**」——
//   磁盘上已经有的老契约必须照常读得出来，派生投影必须正确。

test('★★★ t127：读侧 —— 磁盘上的 0.4.0 老契约照常读，派生投影逐字正确', () => {
  const OLD = {
    objective: '只读调研插件',
    allow: ['只读：读 src/*.js'],
    deny: ['修改任何文件'],
    acceptance: [{
      title: '三张表齐全且可核对',
      milestones: [
        { id: 'm1', title: '表一：逐个列出', evidence: '', done: false, doneAt: 0 },
        { id: 'm2', title: '表二：残留清零', evidence: '命令：node x.mjs', done: true, doneAt: 123 },
      ],
      trigger: '用户原话：三张表都要',
    }],
  };
  const migrated = migrateAcceptanceToMilestones(OLD);
  assert.equal(migrated.acceptance, undefined, '★ 迁移后不再有老的 acceptance 键');
  assert.equal(migrated.milestones.length, 1, '★ 老的一条验收条 → 一个里程碑');
  assert.equal(migrated.milestones[0].title, '三张表齐全且可核对', '★ 标题一字不改');
  assert.equal(migrated.milestones[0].trigger, '用户原话：三张表都要', '★ trigger 原样搬');
  assert.equal(migrated.milestones[0].acceptance.length, 2, '★ 老的两个叶子 → 两个验收条目');
  assert.equal(migrated.milestones[0].acceptance[0].claim, '表一：逐个列出', '★ claim = 原标题，一字不改');
  assert.equal(migrated.milestones[0].acceptance[0].legacyId, 'm1', '★ 老叶子 id 落在 legacyId 里');
  assert.equal(migrated.milestones[0].acceptance[1].done, true, '★ done 原样搬');
  assert.equal(migrated.milestones[0].acceptance[1].doneAt, 123, '★ doneAt 原样搬');
  assert.equal(migrated.milestones[0].acceptance[1].evidence, '命令：node x.mjs', '★ 证据原样搬');
  // ★ 派生投影回 0.4.0 形状必须**逐字不变**（面板 / 工具照旧按老口径读）。
  assert.deepEqual(legacyAcceptanceOf(migrated), OLD.acceptance, '★ 投影逐字不变（老契约照旧读得懂）');
});

test('★★★ t127：读侧 —— 老键上放着新形状时，那句话**看得见**（读侧不许丢字）', () => {
  // ① 老键上放着 0.5.0 的**验收条目**（只有 claim、没有 title）。
  const entry = migrateAcceptanceToMilestones({
    objective: 'x',
    acceptance: [{ id: 'a1', claim: '跑通测试并全绿' }],
  });
  assert.equal(entry.milestones.length, 1, '★ 读得出来（不许整条丢掉）');
  assert.equal(entry.milestones[0].title, '跑通测试并全绿', '★ 那句话看得见（不许静默变空）');
  // ② 老键上放着 0.5.0 的**里程碑**（{title, acceptance:[…]}）。
  const milestone = migrateAcceptanceToMilestones({
    objective: 'x',
    acceptance: [{ title: '里程碑一', acceptance: [{ id: 'a1', claim: '跑通测试并全绿' }] }],
  });
  assert.equal(milestone.milestones.length, 1, '★ 读得出来');
  assert.equal(milestone.milestones[0].title, '里程碑一', '★ 标题一字不改');
  assert.equal(milestone.milestones[0].acceptance.length, 1, '★ 它下面的验收条目一条都不许丢');
  assert.equal(milestone.milestones[0].acceptance[0].claim, '跑通测试并全绿', '★ claim 一字不改');
});
