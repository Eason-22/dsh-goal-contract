/**
 * t30 / M14（P3-11）：**采集器四维且抗重启**（contract / debt-lifecycle / phase / capture-sample）。
 *
 * 四条必须同时成立：
 *  ① 四维都能从账本读到（phase 由 M11 落地，这里只确认并入**同一口径**，不重复造）；
 *  ② **抗重启**：条目写进账本后，丢掉内存态、重新读账本，四维照样读得回来；
 *  ③ 每个 kind 都出现在工具输出 schema 的 enum 里（本仓严格 schema，漏了运行时炸）；
 *  ④ 反证：未知 kind 不许进账本；`capture-sample` **不出现在** 未清欠账列表里。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  COLLECTOR_DIMENSIONS,
  COLLECTOR_SOURCES,
  LEDGER_ALL_KINDS,
  collectorCoverage,
  collectLedgerDimensions,
  createLedger,
  memoryLedgerPort,
} from '../src/ledger.js';
import { debtLifecycleTransitions, openDebts, reduceDebts } from '../src/debts.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { apply } from '../src/index.js';
import { buildCaptureSample, captureKindsOf, shouldCaptureSample } from '../src/rules.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GOAL = 's-collect';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '把采集维度补齐，顺便验证能不能扛住重启';

const makeTools = (ledger) => buildGoalToolDefinitions({
    downgradeApproved: async () => true,
  ledger,
  syncNativeGoal: async () => '原生目标已同步',
  approvalLookup: () => null,
  onApprovalMissing: () => {},
  notifyContractChanged: () => {},
});

/** 造一份「四种事件都发生过」的账本（走真实工具 + 一条采样）。 */
const buildFullLedger = async () => {
  const port = memoryLedgerPort();
  const defs = makeTools(createLedger(port));
  const declare = defs.find((def) => def.name === 'goal_declare');
  const amend = defs.find((def) => def.name === 'goal_amend');
  const owe = defs.find((def) => def.name === 'goal_owe');
  const settle = defs.find((def) => def.name === 'goal_settle');
  const complete = defs.find((def) => def.name === 'goal_complete');
  const history = defs.find((def) => def.name === 'goal_history');

  await declare.execute({ objective: '把采集器补齐', acceptance: ['四维都能读'] }, EXEC);
  await amend.execute({ reason: REASON, acceptance: ['四维都能读', '重启后仍在'] }, EXEC);
  const owed = await owe.execute({ type: 'owed', content: '还差一条采样', evidence: 'docs/collect.md' }, EXEC);
  assert.equal(owed.ok, true, `记欠账要成功（实际：${owed.message}）`);
  const debtId = owed.debt?.id ?? (Array.isArray(owed.debts) ? owed.debts[0]?.id : '') ?? '';
  if (debtId !== '') {
    const done = await settle.execute({ id: debtId, how: 'done' }, EXEC);
    assert.equal(done.ok, true, `清账要成功（实际：${done.message}）`);
  }
  await complete.execute({ reason: REASON }, EXEC);

  // 采样：真实入口是宿主侧采样器，这里直接落一条同口径条目（字段与写入端一致）。
  const writer = createLedger(port);
  await writer.append({
    goalId: GOAL,
    revision: await writer.currentRevision(GOAL),
    at: Date.now(),
    kind: 'capture-sample',
    from: '',
    to: '3:1',
    reason: '采样：3 条消息（其中 role=user 1 条）',
    by: 'auto',
  });
  return { port, history };
};

// ── ① 枚举与 schema 同步 ───────────────────────────────────────────────────
test('★★ 枚举是唯一真相：四维 kind 都在 LEDGER_ALL_KINDS 与工具输出 schema 的 enum 里', async () => {
  assert.deepEqual([...COLLECTOR_DIMENSIONS],
    ['contract', 'debt-lifecycle', 'phase', 'capture-sample'], '★ 契约原文的四维，顺序固定');
  for (const kind of COLLECTOR_DIMENSIONS) {
    assert.equal(LEDGER_ALL_KINDS.includes(kind), true, `★★ 账本 kind 白名单缺 ${kind}`);
  }
  assert.ok(COLLECTOR_SOURCES.contract.includes('declare'), '★ 契约事件由 declare/amend 承载');
  assert.ok(COLLECTOR_SOURCES['debt-lifecycle'].includes('settle'), '★ 欠账迁移由 owe/settle 承载');

  const defs = makeTools(createLedger(memoryLedgerPort()));
  const history = defs.find((def) => def.name === 'goal_history');
  const kindEnum = history.output.schema.properties.kind.enum;
  for (const kind of COLLECTOR_DIMENSIONS) {
    assert.ok(kindEnum.includes(kind), `★★ schema 的 kind enum 缺 ${kind}（宿主会运行时炸）`);
  }
  assert.ok(history.output.schema.properties.collectors, '★★ schema 必须声明 collectors 字段');
});

// ── ② 四维都能读到 ─────────────────────────────────────────────────────────
test('★★ 四维采集：契约 / 欠账生命周期 / phase / 采样 全都读得到', async () => {
  const { port, history } = await buildFullLedger();
  const entries = await createLedger(port).history(GOAL);
  const dims = collectLedgerDimensions(entries);
  const byDim = (name) => dims.filter((item) => item.dimension === name);

  assert.ok(byDim('contract').length >= 2, `★ 契约维度至少有 declare + amend（实际 ${byDim('contract').length}）`);
  assert.ok(byDim('debt-lifecycle').length >= 2, '★ 欠账维度至少有 owe + settle');
  // ★★ t43：phase 旁注现在会记「目标诞生」那一步，所以这个 fixture 里是两条迁移
  //   （空 → active 的诞生 + active → complete 的收尾）。断言改成**逐条点名迁移**，
  //   比原来数个数更精确：既证明采集器没重复造，也证明它按账本顺序读到了真实的两次变化。
  assert.deepEqual(
    byDim('phase').map((item) => `${item.from}->${item.to}`),
    ['->active', 'active->complete'],
    '★★ phase 维度只由账本里的 phase 记录提供，且顺序与迁移必须逐条对上',
  );
  assert.equal(byDim('capture-sample').length, 1, '★ 采样维度一条');

  // ★★ t43：第一条 phase 是「目标诞生」（from 为空），这里要看的是收尾那次迁移。
  const phase = byDim('phase').at(-1);
  assert.equal(phase.from, 'active');
  assert.equal(phase.to, 'complete');
  assert.ok(phase.reason.length > 0);

  const shown = await history.execute({}, EXEC);
  assert.equal(shown.ok, true, `goal_history 要成功（实际：${shown.message}）`);
  assert.equal(shown.collectors.contract >= 2, true);
  // ★★ t43：这条 fixture 里 phase 有**两次**迁移（诞生 + 收尾），采集器的计数要与账本一致。
  assert.equal(shown.collectors.phase, 2);
  assert.equal(shown.collectors['capture-sample'], 1);
});

test('★ 欠账生命周期：create → done 的迁移能还原出来（纯投影，不额外写条目）', async () => {
  const { port } = await buildFullLedger();
  const entries = await createLedger(port).history(GOAL);
  const moves = debtLifecycleTransitions(entries);
  assert.ok(moves.length >= 2, `至少 owe + settle 两次迁移（实际 ${moves.length}）`);
  assert.equal(moves[0].action, 'create');
  assert.equal(moves[0].to, 'open');
  assert.equal(moves[1].action, 'done');
  assert.equal(moves[1].from, 'open');
  assert.equal(moves[1].to, 'done');
});

// ── ③ 抗重启 ───────────────────────────────────────────────────────────────
test('★★ 抗重启：丢掉内存态、重新读账本，四维依旧读得到（只写内存不算过）', async () => {
  const { port } = await buildFullLedger();
  // 「重启」= 全新 ledger 实例 + 全新一遍归约（内存里什么都不带过来）
  const rebooted = createLedger(port);
  const entries = await rebooted.history(GOAL);
  const coverage = collectorCoverage(entries);
  for (const dimension of COLLECTOR_DIMENSIONS) {
    assert.ok(coverage[dimension] > 0, `★★ 重启后 ${dimension} 维度必须仍然读得到（实际 ${coverage[dimension]}）`);
  }
  assert.deepEqual(collectorCoverage(await createLedger(port).history(GOAL)), coverage,
    '★ 同一份账本 → 采集结果完全一致（纯投影，不持有状态）');
});

// ── ④ 反证 ─────────────────────────────────────────────────────────────────
test('★★ 反证：未知 kind 进不了账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let threw = false;
  try {
    await ledger.append({
      goalId: GOAL, revision: 0, at: Date.now(), kind: 'made-up-kind', from: '', to: '', reason: 'x', by: 'model',
    });
  } catch {
    threw = true;
  }
  assert.equal(threw, true, '★★ 白名单外的 kind 必须被拒（写入处拒绝）');
  assert.deepEqual(await ledger.history(GOAL), [], '★ 被拒的条目一个字都不许落账');
});

test('★★ 反证：capture-sample 不出现在未清欠账（M12 的「欠账不因干活增长」没被加回去）', async () => {
  const { port } = await buildFullLedger();
  const entries = await createLedger(port).history(GOAL);
  assert.equal(entries.some((entry) => entry.kind === 'capture-sample'), true, '★ 采样确实在账本里');
  const open = openDebts(reduceDebts(entries));
  assert.equal(open.some((debt) => String(debt.content).includes('采样')), false,
    '★★ 采样不是欠账，不许进未清列表');
  assert.equal(open.some((debt) => String(debt.content).includes('把采集器补齐')), false,
    '★ 契约事件同理，不会被当成欠账');
});


// ── ⑤ capture-sample 的**真实写入点**（t35：不再是空壳维度）─────────────────
/** 把 stateDir 下所有 jsonl 读成条目（账本文件名不重要，按内容找）。 */
const entriesUnder = (dir) => {
    const out = [];
    const walk = (current) => {
        for (const name of fs.readdirSync(current)) {
            const full = path.join(current, name);
            const stat = fs.statSync(full);
            if (stat.isDirectory()) { walk(full); continue; }
            if (!name.endsWith('.jsonl') && !name.endsWith('.json')) continue;
            const text = fs.readFileSync(full, 'utf8').trim();
            if (text === '') continue;
            if (name.endsWith('.json')) {
                try {
                    const value = JSON.parse(text);
                    // ★ 账本退化文件是 `{ "<goalId>": [条目...] }`（真机形状，2026-11-09 实测）；
                    //   也可能是裸数组或 { entries: [...] } —— 三种都认，别只认一种。
                    const push = (item) => { if (item && typeof item === 'object') out.push(item); };
                    if (Array.isArray(value)) {
                        for (const item of value) push(item);
                    } else if (value && typeof value === 'object') {
                        for (const item of Array.isArray(value.entries) ? value.entries : []) push(item);
                        for (const [key, item] of Object.entries(value)) {
                            if (key === 'entries') continue;
                            if (Array.isArray(item)) for (const child of item) push(child);
                        }
                    }
                } catch { /* 不是账本 */ }
                continue;
            }
            for (const line of text.split(/\r?\n/u)) {
                if (line.trim() === '') continue;
                try {
                    const item = JSON.parse(line);
                    if (item && typeof item === "object") out.push(item);
                } catch { /* 跳过坏行 */ }
            }
        }
    };
    walk(dir);
    return out;
};

/** 起一个真插件（真 pre-step），拿 apply() 的 handlers。 */
const bootPlugin = (dir) => {
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({ tools: { register: () => () => {}, guard: () => () => {} }, effect: () => {} }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    apply(ctx, { stateDir: dir });
    return handlers;
};

const humanMessage = (text, id = 'm-1') => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }], id });

test("★★ t35 真实写入点：走 apply() 的真采样路径，账本里真的出现 capture-sample", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-cap-'));
    try {
        const handlers = bootPlugin(dir);
        assert.ok(handlers.has('agent/pre-step'), '★ 要挂得上 pre-step');
        const decision = { messages: [humanMessage("帮我改一下勾选的问题")] };
        await handlers.get('agent/pre-step')({ agent: { session: { id: 's-cap' } }, turn: 1 }, async () => decision);

        const entries = entriesUnder(dir);
        const samples = entries.filter((entry) => entry.kind === 'capture-sample');
        assert.equal(samples.length, 1, '★★ 采样必须真的写进账本（不是只挂白名单）：实际 ' + samples.length + ' 条');
        const sample = samples[0];
        assert.equal(sample.capture.turn, 1, '★ 摘要要带轮次');
        assert.equal(sample.capture.messageCount, 1, '★ 摘要要带消息条数');
        assert.equal(sample.capture.userCount, 1, '★ 摘要要带 user 条数');
        assert.deepEqual([...sample.capture.kinds], ['user'], '★ 摘要要带来源种类');
        assert.equal(sample.reason.includes('帮我改一下'), false, '★★ 账本不许落用户原文');
        assert.match(sample.reason, /采样/u, '★ 人读摘要要写清是采样');

        // 同轮重复采样 → 不许无限追加（按轮限一条）
        await handlers.get('agent/pre-step')({ agent: { session: { id: 's-cap' } }, turn: 1 }, async () => ({ messages: [humanMessage('第二句话'), humanMessage('第三句话', 'm-2')] }));
        const after = entriesUnder(dir).filter((entry) => entry.kind === 'capture-sample');
        assert.equal(after.length, 1, '★★ 同一会话同一轮只许一条采样（否则账本会被刷爆）：实际 ' + after.length + ' 条');

        // 换一轮 → 允许再写一条（去重是按轮，不是「一辈子一条」）
        await handlers.get('agent/pre-step')({ agent: { session: { id: 's-cap' } }, turn: 2 }, async () => ({ messages: [humanMessage('第四句话')] }));
        const third = entriesUnder(dir).filter((entry) => entry.kind === 'capture-sample');
        assert.equal(third.length, 2, '★ 换一轮应当再留一条（按轮去重，不是永久闭嘴）');

        // ★ 不进欠账：reduceDebts / openDebts 里没有它
        const debts = reduceDebts(entriesUnder(dir));
        const open = openDebts(debts);
        assert.equal(open.length, 0, '★★ 采样不产生欠账（未清列表必须为空）：实际 ' + open.length + ' 条');
        assert.equal(entriesUnder(dir).some((entry) => entry.kind === 'capture-sample' && entry.debt), false,
            '★ 采样条目不许带 debt 载荷');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("★ t35 纯函数：摘要只含种类/条数/轮次，且按轮去重判得准", async () => {
    const sample = buildCaptureSample({ messageCount: 3, userCount: 1, turn: 7, mark: '3:1', kinds: ['user', 'user', 'subagent', ''] });
    assert.equal(sample.turn, 7);
    assert.equal(sample.messageCount, 3);
    assert.equal(sample.userCount, 1);
    assert.deepEqual(sample.kinds, ['user', 'subagent'], '★ 种类去重且丢空串');
    assert.equal(Object.values(sample).some((value) => typeof value === 'string' && value.includes('正文')), false);

    assert.deepEqual(captureKindsOf([{ source: { kind: 'user' } }, { source: { kind: 'user' } }, { role: 'user' }]), ['user'],
        '★ 种类去重；没有 source.kind 的直接跳过（不猜）');

    const entries = [{ kind: 'capture-sample', capture: { turn: 7 } }];
    assert.equal(shouldCaptureSample(entries, { turn: 7 }), false, '★ 同轮已写过 → 不再写');
    assert.equal(shouldCaptureSample(entries, { turn: 8 }), true, '★ 换一轮 → 可以写');
    assert.equal(shouldCaptureSample([], { turn: 7 }), true, '★ 空账本 → 可以写');
});