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
  resolveService,
} from '../src/ledger.js';

import { CLASSIFY_DANGER, DANGER_KIND_DATA, classifyToolCallDetail } from '../src/rules.js';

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

test('账本端口：domain-table 形态不可枚举 —— listGoalIds 返回 null，快照是空 Map 且不抛', async (t) => {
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
  let snapshot = null;
  await assert.doesNotReject(async () => { snapshot = await ledger.contractsSnapshot(); });
  assert.ok(snapshot instanceof Map, '不可枚举 → 快照是空 Map');
  assert.equal(snapshot.size, 0, '空 Map');

  // 同步那条也一样：不可枚举 → 空 Map，不抛错。
  let syncSnapshot = null;
  await assert.doesNotReject(async () => { syncSnapshot = ledger.contractsSnapshotSync(); });
  assert.ok(syncSnapshot instanceof Map);
  assert.equal(syncSnapshot.size, 0, '同步快照也是空 Map');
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
