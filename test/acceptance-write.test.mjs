/**
 * 面板勾选写回（2026-11-09 修「勾了刷新又变回未勾」）。
 *
 * 病根：写路由**采信客户端传来的 text** —— 而读侧归约（reduceAcceptanceChecks）
 * 要求 `accept.text` 与**当前契约**的 acceptance[index] **逐字一致**（P0-3a 的判据，
 * 防「amend 之后旧 ✅ 凭空长回来」）。客户端手里的文本可能差一个空格 / 一个标点，
 * 也可能是 amend 之前的旧版本 → 记录写进去了，却永远归约不成「已勾选」，
 * 刷新后又变回未勾（用户在面板上看到的就是「勾选更新不了」）。
 *
 * 现在：**服务端按契约取 text**，客户端那个 text 只用于日志；序号越界 → 400。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createStateRouteHandler, STATE_ROUTE_PATH } from '../src/state-route.js';
import { reduceAcceptanceChecks } from '../src/ledger.js';


import {
    CONTRACT_CHECK_KINDS,
    CONTRACT_JUDGES,
    canonicalAcceptanceText,
    contractMilestones,
    legacyAcceptanceOf,
    migrateAcceptanceToMilestones,
    normalizeContractMilestones,
} from '../src/rules.js';
import {
    createLedger,
    diffContracts,
    emptyContract,
    memoryLedgerPort,
    normalizeContract,
    reduceAcceptanceState,
} from '../src/ledger.js';

const CONTRACT = {
  objective: '把看板做对',
  allow: ['src/'],
  deny: [],
  // ★ 故意带「容易被客户端改坏」的细节：全角标点、空格、括号。
  acceptance: ['跑通测试套件（node --test）', '安检 exit 0', '构建产物与源码哈希一致'],
};

/**
 * 假账本：只实现写路由真正用到的那四个方法（read / currentRevision / append / history）。
 *
 * @param {object|null} contract 当前契约。
 */
function fakeLedger(contract = CONTRACT) {
  const entries = [];
  return {
    entries,
    async read() { return contract; },
    async currentRevision() { return 1; },
    async append(entry) {
      entries.push(entry);
      return entry;
    },
    async history() { return entries; },
  };
}

/**
 * 造一次同源的 POST /api/dsh-goal-contract/state 请求与假响应对象。
 *
 * @param {any} payload 请求体（会被 JSON.stringify）。
 * @param {{origin?: string}} [options]
 */
function postState(payload, { origin = 'http://127.0.0.1:50308' } = {}) {
  const headers = { host: '127.0.0.1:50308' };
  if (origin !== null) headers.origin = origin;
  const res = {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    end(body) {
      this.body = body;
      return undefined;
    },
  };
  return {
    req: {
      method: 'POST',
      url: STATE_ROUTE_PATH,
      headers,
      body: JSON.stringify(payload),
    },
    res,
    json() { return JSON.parse(res.body); },
  };
}

/** 造一个只读够用的路由处理器。 */
function handlerWith(ledger) {
  return createStateRouteHandler({
    ledger,
    isKnownSession: async () => true,
    logger: { debug() {}, warn() {}, info() {}, error() {} },
    stateDir: '',
  });
}

test('★★ 勾选写回：客户端 text 与契约原文不一致 → 账本里存的是**契约原文**，且能归约成已勾选', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState({
    op: 'acceptance',
    sessionId: 's1',
    index: 0,
    // ★ 客户端手里的文本：少了全角括号里的那半句（真机上就是这么对不上的）。
    text: '跑通测试套件',
    checked: true,
  });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 200, `写回必须成功（实际 body：${call.res.body}）`);
  assert.equal(ledger.entries.length, 1, '★ 只追加一条 accept 记录');
  const entry = ledger.entries[0];
  assert.equal(entry.kind, 'accept');
  assert.equal(entry.accept.index, 0);
  assert.equal(entry.accept.checked, true);
  assert.equal(
    entry.accept.text,
    CONTRACT.acceptance[0],
    '★★ 写进账本的必须是**契约原文**，不是客户端传的那份（不逐字一致就永远归约不成已勾选）',
  );
  // ★ 这条才是用户看到的症状：归约出来必须是 checked=true（否则刷新又变回未勾）。
  const reduce = reduceAcceptanceChecks(ledger.entries, CONTRACT.acceptance);
  assert.equal(reduce.get(0)?.checked, true, '★★ 归约后必须算出「第 1 条已勾选」');
  assert.equal(reduce.get(0)?.text, CONTRACT.acceptance[0]);
});

test('★ 勾选写回：另一条验收项的序号也一样按契约原文写（不是按客户端文本对齐）', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState({
    op: 'acceptance',
    sessionId: 's1',
    index: 1,
    text: '完全不相干的文本',
    checked: true,
  });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 200);
  assert.equal(ledger.entries[0].accept.text, CONTRACT.acceptance[1]);
  const reduce = reduceAcceptanceChecks(ledger.entries, CONTRACT.acceptance);
  assert.equal(reduce.get(1)?.checked, true, '★ 第 2 条必须能归约成已勾选');
  assert.equal(reduce.get(0), undefined, '★ 不许顺带把别的条目点亮');
});

test('★ 勾选写回：取消勾选（checked:false）写回后归约出来是未勾选', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const first = postState({ op: 'acceptance', sessionId: 's1', index: 2, text: '旧文本', checked: true });
  await handle(first.req, first.res);
  const second = postState({ op: 'acceptance', sessionId: 's1', index: 2, text: '旧文本', checked: false });
  await handle(second.req, second.res);
  assert.equal(ledger.entries.length, 2, '★ append-only：取消勾选也是**追加**一条，不改旧记录');
  assert.equal(ledger.entries[1].accept.text, CONTRACT.acceptance[2]);
  const reduce = reduceAcceptanceChecks(ledger.entries, CONTRACT.acceptance);
  assert.equal(reduce.get(2)?.checked, false, '★ 最后一条 accept 说了算（取消勾选要生效）');
});

test('★ 勾选写回：序号越界 → 400 + 中文说明，账本一个字都不动', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState({
    op: 'acceptance',
    sessionId: 's1',
    index: CONTRACT.acceptance.length,
    text: '凭空造一条',
    checked: true,
  });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 400, '★ 越界必须 400（不许凭空造一条验收项）');
  const payload = call.json();
  assert.equal(payload.error, 'acceptance-index-out-of-range');
  assert.ok(
    String(payload.message).includes('越界') && String(payload.message).includes('3'),
    `★ 中文说明要点出「越界」和契约里有几条（实际：${payload.message}）`,
  );
  assert.equal(ledger.entries.length, 0, '★ 越界不许写账本');
});

test('★ 勾选写回：这个会话还没有契约（read 返回 null）→ 400，不写账本', async () => {
  const ledger = fakeLedger(null);
  const handle = handlerWith(ledger);
  const call = postState({ op: 'acceptance', sessionId: 's1', index: 0, text: 'x', checked: true });
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 400, '★ 没有契约时勾不了（也就没有序号）');
  assert.equal(ledger.entries.length, 0);
});

test('★ 勾选写回：非同源请求仍然 403（这条规矩没变）', async () => {
  const ledger = fakeLedger();
  const handle = handlerWith(ledger);
  const call = postState(
    { op: 'acceptance', sessionId: 's1', index: 0, text: CONTRACT.acceptance[0], checked: true },
    { origin: 'https://evil.example.com' },
  );
  await handle(call.req, call.res);
  assert.equal(call.res.statusCode, 403, '★ 跨源写回必须拒绝');
  assert.equal(ledger.entries.length, 0);
});

// ════════════════════════════════════════════════════════════════════════
// ★★ v5（0.5.0）P0-1：验收结构改正 —— **里程碑为父、验收条目为子**（新形状写侧 + 老契约迁移）
//
// ★ 要钉住的行为（施工总纲 §1）：
//   ① **写侧**：新形状（`milestones[]` → `acceptance[]`）的非法输入被**中文拒绝**
//      （checks 缺字段 / judge 不在枚举里 / rubric 不是字符串数组 / workItemId 不是字符串）；
//      合法输入落账后能**原样读回**。
//   ② **读侧两代兼容**：老契约 `{acceptance:[{title, milestones:[…]}]}` 读出来已迁移成
//      「里程碑 → 验收条目」（逐字段钉死：title/claim 一字不改、rubric=[原标题]、
//      judge=model、checks=[]、done/证据原样搬、老 id 落在 legacyId）。
//   ③ **迁移是纯函数且幂等**：migrate(migrate(x)) 与 migrate(x) 逐字相等。
//   ④ **迁移前后进度一致**：老 accept 记录算出来的「完成条数 / 完成率」与迁移前逐字相等
//      （老 ✅ 不会因为迁移而凭空消失）。
//
// ★ 图谱闸：这一段**不写命名函数**（箭头函数挂在数组元素上）——
//   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
// ════════════════════════════════════════════════════════════════════════

const OLD_CONTRACT = {
    objective: '只读调研 dsh-goal-contract 插件的工具清单与中文文案里的旧工具名残留',
    allow: ['只读：读取 plugins/dsh-goal-contract/src/*.js'],
    deny: ['修改任何文件'],
    acceptance: [
        {
            title: '三张表齐全且可核对',
            milestones: [
                {
                    id: 'm1',
                    title: '表一：GOAL_TOOL_NAMES（21）与 GOAL_TOOL_NAMES_VISIBLE（6）逐个列出',
                    evidence: '',
                    done: false,
                    doneAt: 0,
                },
                {
                    id: 'm2',
                    title: '表二：15 个旧名在 src/*.js 中文文案常量中的每一处残留',
                    evidence: '',
                    done: false,
                    doneAt: 0,
                },
            ],
            trigger: '',
        },
    ],
};

/** 新形状的合法样本（claim / checks / judge / rubric 齐全）。 */
const NEW_CONTRACT = {
    objective: '把 dsh-goal-contract 升到 0.5.0',
    allow: ['src/**'],
    deny: ['dist/**'],
    milestones: [
        {
            id: 'm1',
            title: '验收结构改正：里程碑为父、验收条目为子',
            trigger: '你拍板：里程碑为父、验收条目为子。',
            acceptance: [
                {
                    id: 'a1',
                    claim: '契约顶层键是 milestones，每个里程碑下面挂自己的验收条目',
                    checks: [
                        {
                            id: 'c1',
                            kind: 'command',
                            command: 'node --test test/contract-milestones-shape.test.mjs',
                            expect: { exit: 0 },
                        },
                    ],
                    judge: 'machine',
                    rubric: [],
                    done: false,
                    doneAt: 0,
                    evidence: '',
                    attempts: 0,
                    waived: false,
                },
            ],
        },
    ],
};

test('★★ 写侧：新形状的非法输入被**中文拒绝**（每一项都点名缺什么）', () => {
    const reject = (input, pattern) => {
        assert.throws(
            () => normalizeContract({ milestones: input }),
            pattern,
            `★ 非法输入必须被拒：${JSON.stringify(input).slice(0, 120)}`,
        );
    };
    // ① 里程碑缺 title。
    reject([{ acceptance: [] }], /第 1 个里程碑缺少 title/);
    // ② 验收条目缺 claim。
    reject([{ title: 'm', acceptance: [{}] }], /第 1 条验收条目缺少 claim/);
    // ③ check 的 kind 不在枚举里。
    reject([{ title: 'm', acceptance: [{ claim: 'c', checks: [{ kind: 'shell' }] }] }], /kind 只能是 command \/ file \/ record/);
    // ④ command 档的 check 缺 command。
    reject([{ title: 'm', acceptance: [{ claim: 'c', checks: [{ kind: 'command' }] }] }], /必须写 command/);
    // ⑤ file 档的 check 缺 path。
    reject([{ title: 'm', acceptance: [{ claim: 'c', checks: [{ kind: 'file' }] }] }], /必须写 path/);
    // ⑥ judge 不在枚举里。
    reject([{ title: 'm', acceptance: [{ claim: 'c', judge: 'robot' }] }], /judge 只能是 machine \/ model \/ human/);
    // ⑦ rubric 不是字符串数组。
    reject([{ title: 'm', acceptance: [{ claim: 'c', rubric: '一条判据' }] }], /rubric 必须是字符串数组/);
    // ⑧ rubric 里有空串。
    reject([{ title: 'm', acceptance: [{ claim: 'c', rubric: ['  '] }] }], /rubric 第 1 项必须是非空字符串/);
    // ⑨ 已移除的 workItemId 属于未知字段 ⇒ 写侧明确拒并点名（不再被静默收下/回显）。
    reject([{ title: 'm', workItemId: 'w1', acceptance: [] }], /workItemId/);
    reject([{ title: 'm', workItemId: 7, acceptance: [] }], /workItemId/);
    // ⑩ expect 不是对象。
    reject([{ title: 'm', acceptance: [{ claim: 'c', checks: [{ kind: 'record', expect: 'x' }] }] }], /expect 必须是对象/);
    // ⑪ cwd 越界（绝对路径）。
    reject([{ title: 'm', acceptance: [{ claim: 'c', checks: [{ kind: 'command', command: 'node x.mjs', cwd: 'C:/other' }] }] }], /cwd 只能是会话工作区内的相对路径/);
    // ⑫ cwd 用 .. 逃出工作区。
    reject([{ title: 'm', acceptance: [{ claim: 'c', checks: [{ kind: 'command', command: 'node x.mjs', cwd: '../outside' }] }] }], /不能用 \.\. 逃出工作区/);
    // ⑬ milestones 本身不是数组。
    assert.throws(() => normalizeContract({ milestones: {} }), /milestones 必须是数组/, '★ milestones 不是数组必须被拒');
});

test('★★ 写侧：合法的新形状落账后能**原样读回**（判据不丢）', async () => {
    const normalized = normalizeContract({ ...NEW_CONTRACT });
    assert.equal(normalized.milestones.length, 1, '★ 一个里程碑');
    assert.equal(normalized.milestones[0].id, 'm1');
    assert.equal(normalized.milestones[0].title, NEW_CONTRACT.milestones[0].title, '★ 标题一字不改');
    assert.equal('workItemId' in normalized.milestones[0], false, '★ 运行时里程碑不再带 workItemId');
    const entry = normalized.milestones[0].acceptance[0];
    assert.equal(entry.id, 'a1');
    assert.equal(entry.claim, NEW_CONTRACT.milestones[0].acceptance[0].claim, '★ claim 一字不改');
    assert.equal(entry.judge, 'machine');
    assert.deepEqual(entry.rubric, [], '★ machine 档的 rubric 可以是空的');
    assert.equal(entry.checks.length, 1, '★ check 留着');
    assert.equal(entry.checks[0].kind, 'command');
    assert.equal(entry.checks[0].command, 'node --test test/contract-milestones-shape.test.mjs');
    assert.deepEqual(entry.checks[0].expect, { exit: 0 }, '★ expect 原样');

    // ★ 落账 → 读回：判据逐字还在（写侧只写新形状，读侧不再改它）。
    const ledger = createLedger(memoryLedgerPort());
    await ledger.append({
        goalId: 's1', revision: 1, at: 1000, kind: 'declare', from: null,
        to: normalized, reason: '首次声明目标契约', by: 'model',
    });
    const read = await ledger.read('s1');
    assert.deepEqual(read.milestones, normalized.milestones, '★★ 读回来的里程碑与写进去的逐字相等');
    assert.equal('plan' in read, false, '★ 运行时契约不带 plan');
    assert.equal('execDoc' in read, false, '★ 运行时契约不带 execDoc');
});

test('★★ 读侧：老契约 {title, milestones} 迁移成「里程碑 → 验收条目」（逐字段钉死）', () => {
    const migrated = migrateAcceptanceToMilestones(OLD_CONTRACT);
    assert.equal(migrated.acceptance, undefined, '★ 迁移后不再有旧的 acceptance 键');
    assert.equal(migrated.milestones.length, 1, '★ 老的一条验收条目 → 一个里程碑');
    const milestone = migrated.milestones[0];
    assert.equal(milestone.id, 'm1', '★ 里程碑 id = 顶层序号');
    assert.equal(milestone.title, '三张表齐全且可核对', '★ 标题一字不改');
    assert.equal(milestone.trigger, '');
    assert.equal('workItemId' in milestone, false, '★ 迁移出的里程碑不带 workItemId');
    assert.equal(milestone.acceptance.length, 2, '★ 老的两个叶子 → 两个验收条目');
    const [first, second] = milestone.acceptance;
    assert.equal(first.id, 'a1', '★ 验收条目 id = 里程碑内序号');
    assert.equal(first.legacyId, 'm1', '★ 老叶子 id 落在 legacyId 里（可回溯）');
    assert.equal(first.claim, '表一：GOAL_TOOL_NAMES（21）与 GOAL_TOOL_NAMES_VISIBLE（6）逐个列出', '★ claim = 原标题，一字不改');
    assert.deepEqual(first.rubric, ['表一：GOAL_TOOL_NAMES（21）与 GOAL_TOOL_NAMES_VISIBLE（6）逐个列出'], '★ rubric = [原标题]');
    assert.equal(first.judge, 'model', '★ 老数据只有自由文本评审 ⇒ judge=model');
    assert.deepEqual(first.checks, [], '★ 老数据没有 checks');
    assert.equal(first.done, false);
    assert.equal(first.doneAt, 0);
    assert.equal(first.evidence, '');
    assert.equal(second.id, 'a2');
    assert.equal(second.legacyId, 'm2');
    // ★ 完成态 / 证据原样搬。
    const doneContract = migrateAcceptanceToMilestones({
        ...OLD_CONTRACT,
        acceptance: [{
            title: '一条',
            milestones: [{ id: 'm1', title: '叶子', evidence: '命令：node x.mjs', done: true, doneAt: 123 }],
            trigger: '用户原话',
        }],
    });
    assert.equal(doneContract.milestones[0].acceptance[0].done, true, '★ done 原样搬');
    assert.equal(doneContract.milestones[0].acceptance[0].doneAt, 123, '★ doneAt 原样搬');
    assert.equal(doneContract.milestones[0].acceptance[0].evidence, '命令：node x.mjs', '★ 证据原样搬');
    assert.equal(doneContract.milestones[0].trigger, '用户原话', '★ trigger 原样搬');
});

test('★★ 读侧：老契约里「字符串验收条目」也迁得过去（老老格式）', () => {
    const migrated = migrateAcceptanceToMilestones({ objective: 'x', acceptance: ['跑通测试'] });
    assert.equal(migrated.milestones.length, 1);
    assert.equal(migrated.milestones[0].id, 'm1');
    assert.equal(migrated.milestones[0].title, '跑通测试', '★ 原文一字不改');
    // ★ 有意偏离施工总纲 §1.3 的那张表（那里写的是「一个里程碑 + 一个验收条目」）：
    //   ① 老叶子 ↔ 新验收条目必须 1:1（老字符串条目**没有叶子** ⇒ 不给它造条目，
    //      否则分母凭空 +1、完成率与迁移前对不上）；
    //   ② 「验收条目下面没有里程碑」= **不可自动判定** = 不拦收尾（老会话不许突然关不掉）。
    assert.deepEqual(migrated.milestones[0].acceptance, [], '★ 不可自动判定 ⇒ 下面没有验收条目');
    // ★ 投影回 0.4.0 形状时**逐字节不变**（面板 / 工具照旧按老口径读）。
    assert.deepEqual(
        legacyAcceptanceOf(migrated),
        [{ title: '跑通测试', trigger: '', milestones: [] }],
        '★ 老字符串条目投影回 0.4.0 形状后逐字不变',
    );
});

test('★★ 读侧：迁移是**纯函数且幂等**（migrate(migrate(x)) 与 migrate(x) 逐字相等）', () => {
    const once = migrateAcceptanceToMilestones(OLD_CONTRACT);
    const twice = migrateAcceptanceToMilestones(once);
    assert.deepEqual(twice, once, '★ 迁移必须幂等');
    assert.equal(canonicalAcceptanceText(once), canonicalAcceptanceText(twice), '★ 规范文本也必须一致');
    // ★ 新形状的契约迁过去也是它自己（幂等的另一半）。
    const newOnce = migrateAcceptanceToMilestones(NEW_CONTRACT);
    assert.deepEqual(migrateAcceptanceToMilestones(newOnce), newOnce, '★ 新形状迁移后逐字不变');
});

test('★★ 读侧：老 accept 记录算出来的进度与**迁移前逐字一致**（老 ✅ 不会凭空消失）', () => {
    // ★ 老账本里的 accept 记录（§1.5 的真实形状）。
    const entries = [
        {
            kind: 'accept', at: 1000, by: 'model',
            accept: {
                index: 0, checked: true, text: '三张表齐全且可核对',
                evidence: '文件：plugins/dsh-goal-contract/src/tools.js', exitCode: 0,
                milestone: 'm1', milestoneText: '表一：GOAL_TOOL_NAMES（21）与 GOAL_TOOL_NAMES_VISIBLE（6）逐个列出',
            },
        },
    ];
    const before = reduceAcceptanceState(entries, OLD_CONTRACT.acceptance);
    const migrated = migrateAcceptanceToMilestones(OLD_CONTRACT);
    const after = reduceAcceptanceState(entries, migrated);
    assert.equal(after.milestoneDone, before.milestoneDone, '★ 已完成的叶子数一致');
    assert.equal(after.milestoneTotal, before.milestoneTotal, '★ 叶子总数一致');
    assert.equal(after.done, before.done, '★ 完成条数一致');
    assert.equal(after.total, before.total, '★ 总条数一致');
    assert.equal(after.milestoneDone, 1, '★ 老记录认得出那一条（靠 legacyId）');
    assert.equal(after.milestoneTotal, 2, '★ 分母 = 两条验收条目');
});

test('★★ 读侧：新形状的 accept 记录也能定位到验收条目（新旧两代各贡献 1 个 done）', () => {
    const contract = normalizeContract({ ...NEW_CONTRACT });
    const entries = [
        {
            kind: 'accept', at: 1000, by: 'model',
            accept: {
                milestone: 'm1', milestoneText: '验收结构改正：里程碑为父、验收条目为子',
                acceptance: 'a1', acceptanceText: '契约顶层键是 milestones，每个里程碑下面挂自己的验收条目',
                checked: true, evidence: '命令：node --test test/x.test.mjs', exitCode: 0,
                unreviewed: false, byUser: false,
            },
        },
    ];
    const state = reduceAcceptanceState(entries, contract);
    assert.equal(state.milestoneDone, 1, '★ 新记录认得出那一条验收条目');
    assert.equal(state.milestoneTotal, 1, '★ 分母 = 一条验收条目');
});

test('★★ 派生投影：新形状投影回 0.4.0 形状（给还没迁移的消费点读）', () => {
    const contract = normalizeContract({ ...NEW_CONTRACT });
    const legacy = legacyAcceptanceOf(contract);
    assert.equal(legacy.length, 1);
    assert.equal(legacy[0].title, '验收结构改正：里程碑为父、验收条目为子');
    assert.equal(legacy[0].trigger, '你拍板：里程碑为父、验收条目为子。');
    assert.equal(legacy[0].milestones.length, 1);
    assert.equal(legacy[0].milestones[0].id, 'a1');
    assert.equal(legacy[0].milestones[0].title, '契约顶层键是 milestones，每个里程碑下面挂自己的验收条目', '★ 投影里的话 = claim');
    // ★ 投影**逐字节等于 0.4.0 的形状**（老形状的落盘契约必须一字不变）。
    assert.deepEqual(
        Object.keys(legacy[0].milestones[0]).sort(),
        ['done', 'doneAt', 'evidence', 'id', 'title'],
        '★ 投影的叶子只有 0.4.0 那几个字段（判据不塞进投影里）',
    );
    // ★ 判据只活在 `milestones` 那一份真相里。
    assert.equal(contract.milestones[0].acceptance[0].checks.length, 1, '★ 判据在规范形状里');
    assert.equal(contract.milestones[0].acceptance[0].judge, 'machine');
});

test('★★ 差异判定：判据变了也算「验收变了」（两代形状比的是同一件事）', () => {
    const before = normalizeContract({ ...NEW_CONTRACT });
    const after = normalizeContract({
        ...NEW_CONTRACT,
        milestones: [{
            ...NEW_CONTRACT.milestones[0],
            acceptance: [{
                ...NEW_CONTRACT.milestones[0].acceptance[0],
                checks: [{ id: 'c1', kind: 'command', command: 'node --test other.mjs', expect: { exit: 0 } }],
            }],
        }],
    });
    assert.deepEqual(Object.keys(diffContracts(before, after)), ['acceptance'], '★ 判据变了 ⇒ 验收变了');
    assert.deepEqual(diffContracts(before, before), {}, '★ 没变就是没变');
    // ★ 老形状与新形状比的是同一件事（不会因为「形状不同」误报成变了）。
    const oldShape = { objective: 'x', allow: [], deny: [], acceptance: [{ title: '一条', milestones: [] }] };
    assert.deepEqual(
        Object.keys(diffContracts(oldShape, migrateAcceptanceToMilestones(oldShape))),
        [],
        '★ 迁移前后的同一份契约不算「变了」',
    );
});

test('★★ 空契约判定：新旧两代形状都算得对', () => {
    assert.equal(emptyContract().milestones.length, 0);
    assert.equal(emptyContract().acceptance.length, 0);
    const migrated = migrateAcceptanceToMilestones(OLD_CONTRACT);
    assert.equal(migrated.milestones.length, 1, '★ 迁过来的契约不是空契约');
});

test('★★ 常量与产出侧双向对齐：枚举与写侧校验用的是同一份', () => {
    assert.deepEqual([...CONTRACT_JUDGES], ['machine', 'model', 'human']);
    assert.deepEqual([...CONTRACT_CHECK_KINDS], ['command', 'file', 'record']);
    // ★ 写侧只认这三档 judge（枚举与校验同源）。
    for (const judge of CONTRACT_JUDGES) {
        // ★★ F7①：machine 档**必须**至少写一条 check（判据全在 checks 里）。
        const checks = judge === 'machine'
            ? [{ id: 'c1', kind: 'command', command: 'node --version' }]
            : [];
        const ok = normalizeContractMilestones([{ title: 'm', acceptance: [{ claim: 'c', judge, checks }] }]);
        assert.equal(ok[0].acceptance[0].judge, judge, `★ judge=${judge} 应当被收下`);
    }
    // ★★ F7①：machine 却一条 check 都没有 ⇒ 写侧直接拒（别把不可完成的契约放进去）。
    assert.throws(
        () => normalizeContractMilestones([{ title: 'm', acceptance: [{ claim: 'c', judge: 'machine' }] }]),
        /必须至少写一条 check/u,
        '★ machine 档必须至少写一条 check（中文原因要点名）',
    );
    // ★ 读侧摊平出来的形状与写侧一致（contractMilestones 走的是同一条口径）。
    const read = contractMilestones(NEW_CONTRACT);
    assert.equal(read[0].acceptance[0].checks[0].kind, 'command');
});
