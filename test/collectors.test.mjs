/**
 * t30 / M14（P3-11）：**采集器四维且抗重启**（contract / debt-lifecycle / phase / capture-sample）。
 *
 * 四条必须同时成立：
 *  ① 四维都能从账本读到（phase 由 M11 落地，这里只确认并入**同一口径**，不重复造）；
 *  ② **抗重启**：条目写进账本后，丢掉内存态、重新读账本，四维照样读得回来；
 *  ③ 每个 kind 都出现在工具输出 schema 的 enum 里（本仓严格 schema，漏了运行时炸）；
 *  ④ 反证：未知 kind 不许进账本；`capture-sample` **不出现在** 未清欠账列表里。
 */

import { seedLegacyDebt, settleLegacyDebt } from './_legacy-debt.mjs';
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
  reduceGoalCard,
  reduceGoalQueue,
} from '../src/ledger.js';
import {
  CARD_ACCEPTANCE_HEADING,
  CARD_SYSTEM_PROMPT,
  acceptanceTitles,
  buildCardInput,
  buildGoalCard,
  collectStream,
  describePreviousCard,
  findNearItem,
  isQuoteGrounded,
  normalizeText,
  parseCardExtraction,
  routeExtraction,
  validateExtraction,
} from '../src/goal-card.js';
import { makeQueueId, normalizeQueueEntry } from '../src/queue.js';
import { debtLifecycleTransitions, openDebts, reduceDebts } from '../src/debts.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { apply } from '../src/index.js';
import { buildCaptureSample, captureKindsOf, shouldCaptureSample } from '../src/rules.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/collectors.test.mjs' });

/** 插件的 src 目录（t84：用来 grep「有没有给 contract.objective 赋值的路径」）。 */
const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

const GOAL = 's-collect';
const EXEC = { agent: { session: { id: GOAL } } };
const REASON = '把采集维度补齐，顺便验证能不能扛住重启';

const makeTools = (ledger) => {
  // ★★★ t32（高-1）：没接确认通道时 complete 只申请完成 ⇒ 给一条「先申请、用户点头后才完成」的通道。
  let __confirmN = 0;
  return buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    // ★ 2026-12-19（§4.5）：收尾闸也看独立里程碑 —— 本 fixture 走真实 accept，证据命令给恒成功执行器。
    runEvidence: async () => ({ exitCode: 0, output: 'ok' }),
    syncNativeGoal: async () => '原生目标已同步',
    approvalLookup: () => null,
    onApprovalMissing: () => {},
    notifyContractChanged: () => {},
    confirmCompletion: async () => {
      __confirmN += 1;
      return __confirmN === 1
        ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
        : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
    },
  });
};

/** 造一份「四种事件都发生过」的账本（走真实工具 + 一条采样）。 */
const buildFullLedger = async () => {
  const port = memoryLedgerPort();
  const ledger = createLedger(port);
  const defs = makeTools(ledger);
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const amend = defs.find((def) => def.name === 'goal_lifecycle');
  const owe = defs.find((def) => def.name === 'goal_note');
  const settle = defs.find((def) => def.name === 'goal_note');
  const complete = defs.find((def) => def.name === 'goal_lifecycle');
  const history = defs.find((def) => def.name === 'goal_lifecycle');

  await declare.execute({ action: 'declare', objective: '把采集器补齐', acceptance: ['四维都能读'] }, EXEC);
  await amend.execute({ action: 'amend', reason: REASON, acceptance: ['四维都能读', '重启后仍在'] }, EXEC);
  // ★ 2026-12-19（§4.5）：收尾闸也看独立里程碑 —— 先把这两条验收勾完（真实 accept 路径）。
  const milestone = defs.find((def) => def.name === 'goal_milestone');
  await milestone.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  await milestone.execute({ action: 'accept', index: 2, evidence: 'node --version' }, EXEC);
  const owed = await seedLegacyDebt(ledger, GOAL, { type: 'owed', content: '还差一条采样', evidence: 'docs/collect.md' });
  const debtId = String(owed.id ?? '');
  if (debtId !== '') {
    // ★★★ v5（0.5.0）/ P3-1：老欠账的销账入口只剩**面板** ⇒ 夹具直接写那条事实条目。
    await settleLegacyDebt(ledger, GOAL, debtId, { action: 'done', reason: '已经补完了' });
  }
  await complete.execute({ action: 'complete', reason: REASON }, EXEC);   // 申请完成
  await complete.execute({ action: 'complete', reason: REASON }, EXEC);   // 用户确认后 ⇒ 真正完成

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
  const history = defs.find((def) => def.name === 'goal_lifecycle');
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

  const shown = await history.execute({ action: 'status' }, EXEC);
  assert.equal(shown.ok, true, `goal_query 要成功（实际：${shown.message}）`);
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
            // ★ 文件可能**刚好被换掉**（账本原子写：先写 .tmp 再 rename）——
            //   扫到一半文件没了是**正常**的，不许因此把整个用例炸掉。
            let stat = null;
            let text = '';
            try {
                stat = fs.statSync(full);
                if (!stat.isDirectory() && (name.endsWith('.jsonl') || name.endsWith('.json'))) {
                    text = fs.readFileSync(full, 'utf8').trim();
                }
            } catch {
                continue;
            }
            if (stat.isDirectory()) { walk(full); continue; }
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
                        for (const item of Array.isArray(value.history) ? value.history : []) push(item);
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

// ── ★★★ t84：自动目标卡 + 新想法队列（**模型只抽取，代码做路由**）──────────────

test('★★★ t84：模型只认四个字段 —— 多余字段丢掉、缺一个就判失败', () => {
    const parsed = parseCardExtraction('{"quote":"原话","hint":"意思","near":"跑通测试","conf":0.8,"objective":"模型想偷偷改的目标"}');
    assert.deepEqual(parsed, { quote: '原话', hint: '意思', near: '跑通测试', conf: 0.8 });
    assert.equal('objective' in parsed, false, '★★ 模型多返回的字段一律丢掉（不给「改目标」留口子）');
    assert.equal(parseCardExtraction('{"quote":"a","hint":"b","near":"c"}'), null, '★ 缺 conf → 判失败');
    assert.equal(parseCardExtraction('{"quote":"a","hint":"b","conf":0.5}'), null, '★ 缺 near → 判失败');
    assert.equal(parseCardExtraction('{"quote":"a","near":"c","conf":0.5}'), null, '★ 缺 hint → 判失败');
    assert.equal(parseCardExtraction('这不是 JSON'), null, '★ 不是 JSON → 判失败');
    assert.equal(parseCardExtraction(''), null, '★ 空回复 → 判失败');
});

test('★★★ t84：路由是代码定的 —— 命中某条挂 note，其余（unclear / 低置信）进队列', () => {
    const items = [{ index: 1, title: '跑通测试' }, { index: 2, title: '写文档' }];
    const byTitle = routeExtraction({ extraction: { near: '跑通测试', conf: 0.9 }, items });
    assert.equal(byTitle.route, 'note', '★★ 命中某条 → 挂 note');
    assert.equal(byTitle.kind, 'detail_tweak');
    assert.equal(byTitle.matched.title, '跑通测试');
    const byOrdinal = routeExtraction({ extraction: { near: '第 2 条', conf: 0.9 }, items });
    assert.equal(byOrdinal.route, 'note');
    assert.equal(byOrdinal.matched.title, '写文档', '★ 「第 N 条」也算命中');
    const unclear = routeExtraction({ extraction: { near: '', conf: 0.9 }, items });
    assert.equal(unclear.route, 'queue', '★★ 说不清 → 进队列');
    assert.equal(unclear.kind, 'unclear');
    const lowConf = routeExtraction({ extraction: { near: '跑通测试', conf: 0.2 }, items });
    assert.equal(lowConf.route, 'queue', '★★ 低置信 → 进队列（哪怕 near 命中了）');
    assert.equal(lowConf.kind, 'low_conf');
    const unmatched = routeExtraction({ extraction: { near: '不存在的验收', conf: 0.9 }, items });
    assert.equal(unmatched.route, 'queue', '★★ near 没命中 → 进队列');
    assert.equal(unmatched.kind, 'unmatched');
});

test('★★★ t84：卡片的 objective 只从契约取 —— 模型给的 objective 进不来', () => {
    const card = buildGoalCard({
        contract: { objective: '契约里的目标' },
        acceptanceState: {
            items: [
                { index: 1, title: '跑通测试', checked: true, milestones: [] },
                { index: 2, title: '写文档', checked: false, milestones: [{ id: 'm1', title: '起草', checked: false }] },
            ],
        },
        extraction: { quote: '原话', hint: '意思', near: '写文档', conf: 0.7, objective: '模型想改的目标' },
        at: 1000,
    });
    assert.equal(card.objective, '契约里的目标', '★★ objective 只能来自契约');
    assert.deepEqual(card.done, ['跑通测试']);
    assert.deepEqual(card.doing, ['起草'], '★ doing 显示的是还没做完的里程碑');
    assert.equal(card.next, '起草', '★ next 就是下一件该做的事');
    assert.equal(card.quote, '原话');
    assert.equal(card.conf, 0.7);
});

// ── 2026-11-11 真机修：done 口径与客户端 isAcceptanceDone 对齐 ──────────────────
// 真机实证：标了验收第 7 条的 m1（该条里程碑全做完）→ 面板 API 返回 done: []，
// 而同一条又以**整条标题**出现在 doing 里（自相矛盾：明明做完了却挂在 doing）。
// 根因：客户端 isAcceptanceDone 认两种（整条勾了 **或** 里程碑全做完），
//       卡片 buildGoalCard 只认一种（整条勾了）—— 两处口径不一致。
// 下面三条把三种形态钉死（断言的是**具体内容**，不是长度）。

test('★★ done 口径：整条勾完 → 进 done，且不进 doing', () => {
    const card = buildGoalCard({
        contract: { objective: '契约里的目标' },
        acceptanceState: {
            items: [
                { index: 1, title: '跑通测试', checked: true, milestones: [{ id: 'm1', title: '单测全绿', checked: true }] },
                { index: 2, title: '写文档', checked: false, milestones: [] },
            ],
        },
        extraction: { quote: '原话', hint: '意思', near: '写文档', conf: 0.7 },
        at: 1000,
    });
    assert.deepEqual(card.done, ['跑通测试'], '★★ 整条勾完 → 进 done');
    assert.deepEqual(card.doing, ['写文档'], '★★ 整条勾完的条目不许出现在 doing');
    assert.equal(card.next, '写文档', '★ next 指向还没做完的那条');
});

test('★★ done 口径：里程碑全勾完 → 也进 done（与客户端 isAcceptanceDone 一致），且不进 doing', () => {
    const card = buildGoalCard({
        contract: { objective: '契约里的目标' },
        acceptanceState: {
            items: [
                {
                    index: 7,
                    title: '验收第 7 条',
                    checked: false,
                    milestones: [{ id: 'm1', title: '里程碑一', checked: true }],
                },
            ],
        },
        extraction: { quote: '原话', hint: '意思', near: '验收第 7 条', conf: 0.7 },
        at: 1000,
    });
    assert.deepEqual(card.done, ['验收第 7 条'], '★★ 里程碑全做完 = 整条完成 → 进 done（修之前这里是空数组）');
    assert.deepEqual(card.doing, [], '★★ 里程碑全做完的条目不许再出现在 doing（不许在两栏里重复出现）');
    assert.equal(card.next, '', '★ 没有活干了 → next 为空');
});

test('★★ done 口径：里程碑部分完成 → 未完成的里程碑标题进 doing（不是整条标题）', () => {
    const card = buildGoalCard({
        contract: { objective: '契约里的目标' },
        acceptanceState: {
            items: [
                {
                    index: 1,
                    title: '跑通测试',
                    checked: false,
                    milestones: [
                        { id: 'm1', title: '单测全绿', checked: true },
                        { id: 'm2', title: '真机跑一遍', checked: false },
                    ],
                },
            ],
        },
        extraction: { quote: '原话', hint: '意思', near: '跑通测试', conf: 0.7 },
        at: 1000,
    });
    assert.deepEqual(card.done, [], '★★ 里程碑没全做完 → 不进 done');
    assert.deepEqual(card.doing, ['真机跑一遍'], '★★ doing 显示的是**还没做完的里程碑**');
    assert.equal(card.doing.includes('跑通测试'), false, '★★ 整条标题不许混进 doing');
    assert.equal(card.next, '真机跑一遍', '★ next 就是下一件该做的事');
});

test('★★★ t84：objective 永不自动改写 —— 全仓没有给 contract.objective 赋值的路径', () => {
    const source = ['goal-card.js', 'index.js', 'tools.js', 'ledger.js', 'state-route.js', 'queue.js']
        .map((name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8'))
        .join('\n');
    assert.equal(/contract\s*\.\s*objective\s*=/.test(source), false,
        '★★ 全仓不许出现「给 contract.objective 赋值」的代码');
    assert.equal(/\bobjective\s*:\s*(extraction|model)\b/.test(source), false,
        '★★ 不许把模型输出直接当 objective');
});

test('★★★ t84：用户发话与轮末各生成一张卡；命中则挂 note，未命中则进队列', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-'));
    try {
        const handlers = new Map();
        const registered = [];
        const replies = [
            JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节调整', near: '跑通测试', conf: 0.9 }),
            JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 }),
        ];
        let call = 0;
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: {
                    register: (definition) => { registered.push(definition); return () => {}; },
                    guard: () => () => {},
                },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: () => ({
                        async *[Symbol.asyncIterator]() {
                            const text = replies[Math.min(call, replies.length - 1)];
                            call += 1;
                            yield { type: 'text-delta', text };
                            yield { type: 'finish' };
                        },
                    }),
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
        assert.ok(declare, '★ 目标工具应该注册上了');
        const exec = { agent: { session: { id: 's1' } } };
        const declared = await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
        assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);

        // ① 用户发话 → 生成一张卡；② 一轮结束 → 再生成一张卡。
        await handlers.get('agent/pre-step')(exec, async () => ({
            // ★ 真人发话的口径：`source.kind === 'user'`（插件只认这一种，见 rules.js 的 isHumanUserMessage）。
            // ★ 2026-11-11（t84 接地修复）：这一轮用户说了**两件事** ——
            //   两个触发点各抽一句，而「原话接地」这道门要求 quote 必须是
            //   **本轮用户消息的子串**（模型说了不算）→ 两句都得在用户嘴里。
            //   （旧版这里只写「把按钮改大一点」，第二轮抽的「顺便把文档也补了」不在用户嘴里 → 被门挡住。）
            messages: [{
                role: 'user',
                source: { kind: 'user' },
                content: [{ type: 'text', text: '把按钮改大一点，顺便把文档也补了' }],
            }],
        }));
        for (let i = 0; i < 600; i += 1) {
            if (entriesUnder(dir).filter((entry) => entry.kind === 'card').length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        await handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 600; i += 1) {
            // ★ 等两张卡**和**队列条目都落盘（队列条目在卡片之后写，要等齐）。
            const now = entriesUnder(dir);
            if (now.filter((entry) => entry.kind === 'card').length >= 2
                && now.filter((entry) => entry.kind === 'queue').length >= 1) break;
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }

        const entries = entriesUnder(dir);
        const cards = entries.filter((entry) => entry.kind === 'card');
        assert.equal(cards.length, 2, '★★ 用户发话与轮末各触发一次卡片生成');
        assert.equal(cards[0].card.objective, '把面板做完', '★★ 卡片 objective 来自契约');
        assert.deepEqual(cards[0].card.doing, ['跑通测试'], '★ doing 来自契约的验收条目');
        assert.equal(cards[0].card.next, '跑通测试');
        assert.equal(cards[0].card.quote, '把按钮改大一点');
        assert.equal(cards[0].card.notes.length, 1, '★★ 命中某条 → 挂 note');
        assert.equal(cards[0].card.notes[0].title, '跑通测试');
        assert.equal(cards[1].card.notes.length, 1, '★★ 卡片锚定上一版：上一张挂的 note 不会丢');
        assert.equal(cards[1].card.notes[0].title, '跑通测试', '★ 锚定的是上一版那条 note');
        assert.equal(cards[1].card.quote, '顺便把文档也补了', '★ 第二张卡是第二次抽取的结果');
        const queue = entries.filter((entry) => entry.kind === 'queue');
        assert.equal(queue.length, 1, '★★ 其余新想法进队列（命中那条只挂 note，不进队列）');
        assert.equal(queue[0].queue.source, 'unclear', '★ 队列条目带着路由标签');
        assert.equal(queue[0].queue.text, '顺便把文档也补了', '★ t84 review：text 优先取用户原话');
        assert.equal(queue[0].queue.quote, '顺便把文档也补了', '★ 队列条目留住用户原话');
        assert.equal(queue[0].queue.hint, '另一件事', '★ 模型的解释也留着');
        assert.equal(reduceGoalCard(entries).quote, '顺便把文档也补了', '★ 当前卡片取最后一张');
        assert.equal(reduceGoalQueue(entries).length, 1, '★ 当前队列');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t84 + t202：宿主没有 llm 服务 → 不写卡，但**原话必须进队列**（保留旧值）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-fail-'));
    try {
        const handlers = new Map();
        const registered = [];
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: {
                    register: (definition) => { registered.push(definition); return () => {}; },
                    guard: () => () => {},
                },
                effect: () => {},
            }),
            // ★ 没有 llm 服务（宿主没注册）→ 卡片生成必须降级而不是抛错。
            reflect: { get: () => undefined },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's1' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
        const before = entriesUnder(dir).length;

        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{
                role: 'user',
                source: { kind: 'user' },
                content: [{ type: 'text', text: '说句话' }],
            }],
        }));
        await handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 200; i += 1) {
            await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        const entries = entriesUnder(dir);
        assert.equal(entries.filter((entry) => entry.kind === 'card').length, 0, '★★ 没有 llm → 不写卡（保留旧值）');
        // ★★★ t202 硬门翻转（用户拍板）：抽取失败**也必须落点**。
        //   以前这里断言「也不写队列条目」—— 真机 6 次里 5 次「抽取不可用」时，
        //   用户的这句话**既没卡也没队列**，等于**没有落点**（话丢了）。
        //   现在：原话就是我们手里这条用户消息 ⇒ 必须落成一条 queue。
        //   ★ 按 **id 归约后**数（pre-step 与轮末各写一次同 id 的记录，读侧只算一条 ——
        //     与「同一想法跨触发点只进一条」同一个口径）。
        const failedQueue = reduceGoalQueue(entries);
        assert.equal(failedQueue.length, 1, '★★ 抽取失败必须落成**一条** queue（原话不许丢）');
        assert.equal(failedQueue[0].source, 'extract_unavailable', '★ 失败落点的来源标签（可追溯是哪一类失败）');
        assert.equal(failedQueue[0].text, '说句话', '★★ 队列里留的是**用户原话**（不是模型的转述）');
        assert.equal(reduceGoalCard(entries), null, '★ 当前没有卡（面板显示「还没生成」）');
        assert.ok(entries.length >= before, '★ 轮末自己的自动检查记录照旧写（与卡片无关）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t84：队列条目形状固定（id/text/quote/hint/near/conf/status/source/at），不合格就丢', () => {
    const entry = normalizeQueueEntry({
        id: 'q-1', text: '把按钮改大一点', quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试',
        conf: 0.9, status: 'open', source: 'unclear', at: 1000,
    });
    assert.deepEqual(Object.keys(entry).sort(), ['at', 'conf', 'hint', 'id', 'near', 'quote', 'source', 'status', 'text']);
    assert.equal(entry.conf, 0.9);
    assert.equal(normalizeQueueEntry({ id: '', text: 'x' }), null, '★ 没有 id → 丢');
    assert.equal(normalizeQueueEntry({ id: 'q-1', text: '' }), null, '★ 没有正文 → 丢');
    assert.equal(normalizeQueueEntry(null), null, '★ 形状不对 → 丢');
});

// ── ★★★ t84 review（repair round 2）：t5 复核提的五条，逐条落地 ───────────────

test('★★★ t84 review：队列条目留住用户原话（text 优先取 quote）', () => {
    const entry = normalizeQueueEntry({
        id: 'q-1', text: '模型给的转述', quote: '把按钮改大一点', hint: '界面细节',
        near: '', conf: 0.5, status: 'open', source: 'unclear', at: 1000,
    });
    assert.equal(entry.quote, '把按钮改大一点', '★★ 队列条目必须留住用户原话');
    assert.equal(entry.text, '把按钮改大一点', '★ text 优先取 quote（quote || hint）');
    assert.equal(entry.hint, '界面细节', '★ hint 仍保留模型的解释');
    assert.deepEqual(Object.keys(entry).sort(), ['at', 'conf', 'hint', 'id', 'near', 'quote', 'source', 'status', 'text'],
        '★ 形状固定（白名单内的九个字段）');
    assert.equal(normalizeQueueEntry({ id: 'q-2', text: '', hint: '只有解释', conf: 0.5, at: 1 }).text, '只有解释',
        '★ 没有原话时 text 取 hint');
});

test('★★★ t84 review：队列 id 只由想法文本决定 —— 同一想法跨触发点只进一条', () => {
    assert.equal(makeQueueId('把按钮改大一点'), makeQueueId('把按钮改大一点'),
        '★★ 同一段文字 → 同一个 id（不带时刻）');
    assert.notEqual(makeQueueId('想法甲'), makeQueueId('想法乙'), '★ 不同想法 → 不同 id');
    const entries = [
        { kind: 'queue', queue: { id: 'q-x', text: '同一件事', hint: '解释', conf: 0.5, status: 'open', source: 'unclear', at: 1 } },
        { kind: 'queue', queue: { id: 'q-x', text: '同一件事', hint: '解释', conf: 0.5, status: 'open', source: 'unclear', at: 2 } },
    ];
    assert.equal(reduceGoalQueue(entries).length, 1, '★★ 同一个 id 的两条 → 队列里只剩一条');
});

test('★★★ t84 review：卡片输入带着上一版卡片；提示词要求「仍然准确就原样返回」', () => {
    const input = buildCardInput({
        userMessage: '继续',
        // ★ 2026-11-11（t84 接地修复）：输入现在**必须**带验收条目清单 ——
        //   没有清单就没有可挂的验收条 → 不生成卡片（输入是空串）。
        acceptanceItems: [{ title: '跑通测试' }],
        previous: {
            objective: '把面板做完',
            doing: ['跑通测试'],
            next: '跑通测试',
            notes: [{ title: '跑通测试', text: '按钮改大点' }],
        },
    });
    assert.match(input, /上一版目标卡/u, '★★ 输入里要带上一版卡片');
    assert.match(input, /把面板做完/u, '★ 上一版的目标在输入里');
    assert.match(input, /跑通测试/u, '★ 上一版在做的事在输入里');
    assert.match(input, /按钮改大点/u, '★ 上一版挂的 note 在输入里');
    assert.match(CARD_SYSTEM_PROMPT, /上一版仍然准确就原样返回/u, '★★ 提示词要写明「仍然准确就原样返回」');
    assert.match(CARD_SYSTEM_PROMPT, /不许在这一轮编造新内容/u, '★★ 提示词要禁止在这一轮编新内容');
    assert.equal(describePreviousCard(null), '', '★ 没有上一版 → 空串（输入里不留空块）');
    assert.equal(buildCardInput({ userMessage: '继续', acceptanceItems: [{ title: '跑通测试' }] }).includes('上一版目标卡'), false,
        '★ 没有上一版时输入里不该出现那一段');
});

test('★★★ t84 review：模型流不结束 → 到点判超时（并 abort），不抛错', async () => {
    const endless = {
        async *[Symbol.asyncIterator]() {
            // ★ 永远不 yield：模拟「模型挂住 / 半截 / 断线」。
            await new Promise(() => {});
        },
    };
    let aborted = false;
    const started = Date.now();
    const collected = await collectStream(endless, {
        timeoutMs: 60,
        onTimeout: () => { aborted = true; },
    });
    assert.match(collected.error, /超时/u, '★★ 到点判超时');
    assert.equal(collected.text, '', '★ 超时不算拿到了内容');
    assert.equal(aborted, true, '★ 到点要 abort');
    assert.ok(Date.now() - started < 5000, '★ 到点就返回（不能一直等）');
});

test('★★★ t84 review：端到端 —— 同一想法在 pre-step 与 turn-stopping 各触发一次 → 队列只进一条', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-same-'));
    try {
        const handlers = new Map();
        const registered = [];
        const logs = [];
        // ★ 两个触发点抽到**同一句**原话（near 空 → 进队列）。
        const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
        const ctx = {
            logger: { info() {}, warn(m) { logs.push(String(m)); }, debug(m) { logs.push(String(m)); }, error(m) { logs.push(String(m)); } },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: () => ({
                        async *[Symbol.asyncIterator]() {
                            yield { type: 'text-delta', text: reply };
                            yield { type: 'finish' };
                        },
                    }),
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((d) => d.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's1' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '顺便把文档也补了' }] }],
        }));
        await handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 600; i += 1) {
            if (entriesUnder(dir).filter((e) => e.kind === 'queue').length >= 1) break;
            await new Promise((r) => { setTimeout(r, 10); });
        }
        for (let i = 0; i < 200; i += 1) {
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const entries = entriesUnder(dir);
        const queue = reduceGoalQueue(entries);
        assert.equal(queue.length, 1, '★★ 同一想法跨两个触发点 → 队列里只剩一条');
        assert.equal(queue[0].quote, '顺便把文档也补了', '★ 队列条目留住用户原话');
        assert.equal(queue[0].text, '顺便把文档也补了', '★ text 优先取 quote');
        assert.equal(logs.some((m) => m.includes('保留上一版')), false, '★ 这一轮没有降级（两次都成功）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t84 review：端到端 —— 模型返回非法 JSON → 不写卡、不写队列、面板仍显示上一张卡', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-badjson-'));
    try {
        const handlers = new Map();
        const registered = [];
        const logs = [];
        let call = 0;
        const replies = [
            JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试', conf: 0.9 }),
            '这不是 JSON',
        ];
        const ctx = {
            logger: { info() {}, warn(m) { logs.push(String(m)); }, debug(m) { logs.push(String(m)); }, error(m) { logs.push(String(m)); } },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: () => ({
                        async *[Symbol.asyncIterator]() {
                            const text = replies[Math.min(call, replies.length - 1)];
                            call += 1;
                            yield { type: 'text-delta', text };
                            yield { type: 'finish' };
                        },
                    }),
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((d) => d.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's1' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
        }));
        for (let i = 0; i < 600; i += 1) {
            if (entriesUnder(dir).filter((e) => e.kind === 'card').length >= 1) break;
            await new Promise((r) => { setTimeout(r, 10); });
        }
        await handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 300; i += 1) {
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const entries = entriesUnder(dir);
        assert.equal(entries.filter((e) => e.kind === 'card').length, 1, '★★ 不写新的 card 条目');
        // ★★★ t202 硬门：抽取失败（非法 JSON / 字段缺失）⇒ 原话必须落点（一条 queue）。
        const failedQueues = entries.filter((e) => e.kind === 'queue');
        assert.equal(failedQueues.length, 1, '★★ 抽取失败 ⇒ 写一条 queue（原话不许丢）');
        assert.equal(failedQueues[0].queue.source, 'extract_unavailable', '★ 来源标签');
        assert.equal(failedQueues[0].queue.text, '把按钮改大一点', '★★ 队列里是用户原话');
        assert.equal(reduceGoalCard(entries).quote, '把按钮改大一点', '★★ 面板仍显示上一张卡');
        assert.equal(logs.some((m) => m.includes('保留上一版')), true, '★ 走的是降级路径（不是炸了）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t84 review：端到端 —— 模型少返回字段 → 不写卡、不写队列、面板仍显示上一张卡', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-missing-'));
    try {
        const handlers = new Map();
        const registered = [];
        const logs = [];
        let call = 0;
        const replies = [
            JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试', conf: 0.9 }),
            // ★ 少了 conf → 四字段不齐 → 判失败。
            JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试' }),
        ];
        const ctx = {
            logger: { info() {}, warn(m) { logs.push(String(m)); }, debug(m) { logs.push(String(m)); }, error(m) { logs.push(String(m)); } },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: () => ({
                        async *[Symbol.asyncIterator]() {
                            const text = replies[Math.min(call, replies.length - 1)];
                            call += 1;
                            yield { type: 'text-delta', text };
                            yield { type: 'finish' };
                        },
                    }),
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((d) => d.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's1' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
        }));
        for (let i = 0; i < 600; i += 1) {
            if (entriesUnder(dir).filter((e) => e.kind === 'card').length >= 1) break;
            await new Promise((r) => { setTimeout(r, 10); });
        }
        await handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 300; i += 1) {
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const entries = entriesUnder(dir);
        assert.equal(entries.filter((e) => e.kind === 'card').length, 1, '★★ 不写新的 card 条目');
        // ★★★ t202 硬门：抽取失败（非法 JSON / 字段缺失）⇒ 原话必须落点（一条 queue）。
        const failedQueues = entries.filter((e) => e.kind === 'queue');
        assert.equal(failedQueues.length, 1, '★★ 抽取失败 ⇒ 写一条 queue（原话不许丢）');
        assert.equal(failedQueues[0].queue.source, 'extract_unavailable', '★ 来源标签');
        assert.equal(failedQueues[0].queue.text, '把按钮改大一点', '★★ 队列里是用户原话');
        assert.equal(reduceGoalCard(entries).quote, '把按钮改大一点', '★★ 面板仍显示上一张卡');
        assert.equal(logs.some((m) => m.includes('保留上一版')), true, '★ 走的是降级路径（不是炸了）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t84 review：端到端 —— 模型流不结束即超时 → 不写卡、不写队列、面板仍显示上一张卡', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-card-hang-'));
    try {
        const handlers = new Map();
        const registered = [];
        const logs = [];
        let call = 0;
        const ctx = {
            logger: { info() {}, warn(m) { logs.push(String(m)); }, debug(m) { logs.push(String(m)); }, error(m) { logs.push(String(m)); } },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: () => ({
                        async *[Symbol.asyncIterator]() {
                            call += 1;
                            if (call === 1) {
                                yield { type: 'text-delta', text: JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试', conf: 0.9 }) };
                                yield { type: 'finish' };
                                return;
                            }
                            // ★ 第二轮：流**永远不结束**（挂住 / 半截 / 断线）。
                            await new Promise(() => {});
                        },
                    }),
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这条钉的是**模型版**（对照组）的超时路径 ⇒ 必须显式切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model', timeoutMs: 120 } });
        const declare = registered.find((d) => d.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's1' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
        }));
        for (let i = 0; i < 600; i += 1) {
            if (entriesUnder(dir).filter((e) => e.kind === 'card').length >= 1) break;
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const before = entriesUnder(dir).filter((e) => e.kind === 'card').length;
        await handlers.get('agent/turn-stopping')(exec);
        for (let i = 0; i < 300; i += 1) {
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const entries = entriesUnder(dir);
        assert.equal(entries.filter((e) => e.kind === 'card').length, before, '★★ 超时不写新的 card 条目');
        // ★★★ t202 硬门：超时也是「抽取失败」⇒ 原话必须落点（一条 queue）。
        const timeoutQueues = entries.filter((e) => e.kind === 'queue');
        assert.equal(timeoutQueues.length, 1, '★★ 超时 ⇒ 写一条 queue（原话不许丢）');
        assert.equal(timeoutQueues[0].queue.source, 'extract_unavailable', '★ 来源标签');
        assert.equal(timeoutQueues[0].queue.text, '把按钮改大一点', '★★ 队列里是用户原话');
        assert.equal(reduceGoalCard(entries).quote, '把按钮改大一点', '★★ 面板仍显示上一张卡');
        assert.equal(logs.some((m) => m.includes('保留上一版')), true, '★ 走的是降级路径（不是炸了）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ★★★ t84 接地修复（2026-11-11）：验收清单进输入 + 原话接地与 near 逐字校验 ──────
//
// ★ 真机实测暴露的两个病根，都在这一节钉死：
//   ① 8 张卡的 notes 全空 —— 提示词要模型「照抄那条验收的标题」，可组装输入时
//      **压根没把条目清单给模型**（模型看不到可抄的东西 → 只能留空）；
//   ② 队列里 8 条有 5 条是占位词「没看到」 —— 模型的占位词被当成用户原话收进了账本。
// ★ 修法（业界 support-quote 校验实践）：清单喂给模型，模型逐字复制一条；
//   代码只做**确定性校验** —— **唯一硬门是原话接地**（quote 归一化后必须是用户消息的
//   子串；找不到 → 不写 card、不写 queue）；near 不命中 / 置信度低 / near 留空 →
//   **不挂 note，但一律进队列**（unmatched / low_conf / unclear）—— 用户的原话不许丢。
// ★ 下面的端到端用例都**自起一个真插件**（假 llm + 真 pre-step），
//   不新增具名辅助函数（每个用例自带一份假宿主，形状与本文件既有用例一致）。

test('★★★ t84 接地：模型输入里带「验收条目清单」（带序号与标题）；清单为空 → 不生成卡片', () => {
    const input = buildCardInput({
        userMessage: '把按钮改大一点',
        acceptanceItems: [{ index: 1, title: '跑通测试' }, { index: 2, title: '写文档' }],
    });
    assert.ok(input.includes(CARD_ACCEPTANCE_HEADING), '★★ 输入里必须有验收条目清单（这是根因）');
    assert.match(input, /1\. 跑通测试/u, '★ 清单要带序号与标题');
    assert.match(input, /2\. 写文档/u, '★ 第二条也要在');
    assert.match(CARD_SYSTEM_PROMPT, /逐字复制/u, '★★ 提示词要写明「逐字复制」');
    // ★ 清单为空 = 没有可挂的验收条 → 不生成卡片（输入是空串，调用方直接跳过这一轮）。
    assert.equal(buildCardInput({ userMessage: '把按钮改大一点', acceptanceItems: [] }), '', '★★ 清单为空 → 输入为空');
    assert.equal(buildCardInput({ userMessage: '把按钮改大一点' }), '', '★ 不给清单 = 没有可挂的验收条');
    assert.deepEqual(acceptanceTitles([{ title: '跑通测试' }, { title: '  ' }, '写文档']), ['跑通测试', '写文档'],
        '★ 清单只取标题，空的丢掉');
});

test('★★★ t84 接地：原话接地（唯一硬门）+ near 逐字门（findNearItem 是唯一裁决点）', () => {
    // 归一化：去首尾空白 + 连续空白压成一个 + 忽略大小写。
    assert.equal(normalizeText('  把按钮   改大一点  '), '把按钮 改大一点');
    assert.equal(normalizeText('ABC  Def'), 'abc def');
    // 原话接地：必须是本轮用户消息的子串（模型说了不算）。
    assert.equal(isQuoteGrounded('把按钮改大一点', '把按钮改大一点，顺便写文档'), true);
    assert.equal(isQuoteGrounded('把按钮改大一点', '把按钮改成大一点'), false, '★★ 改写一个字就不算原话');
    assert.equal(isQuoteGrounded('没看到', '把按钮改大一点'), false, '★★ 占位词「没看到」不是原话');
    assert.equal(isQuoteGrounded('', '把按钮改大一点'), false, '★ 空引用不算原话');
    assert.equal(isQuoteGrounded('把按钮改大一点', ''), false, '★ 用户这一轮没说话 → 无从接地');
    // near 逐字门：归一化后**完全相等**（不是模糊匹配、不算相似度）。
    const items = [{ index: 1, title: '跑通测试' }, { index: 2, title: '写文档' }];
    assert.equal(findNearItem('跑通测试', items)?.title, '跑通测试', '★ 逐字命中');
    assert.equal(findNearItem('  跑通测试 ', items)?.title, '跑通测试', '★ 归一化后相等就算命中');
    assert.equal(findNearItem('跑通测试。', items), null, '★★ 改写不算命中');
    assert.equal(findNearItem('把按钮调大', items), null, '★★ 编造不算命中');
    assert.equal(findNearItem('', items), null, '★ 留空 = 说不清（不是命中，也不是编造）');
    assert.equal(findNearItem('1. 跑通测试', items), null, '★★ 带了序号的 near 不命中（模型照抄清单行就落这里）');
    assert.equal(findNearItem('跑通测试（第 1 条）', items), null, '★★ 序号必须整串就是「第 N 条」（夹带别的字算改写）');
    // ★ F3 豁免：整串「第 N 条」/纯数字 N 也算**确定性引用**（越界即拒）。
    assert.equal(findNearItem('第 2 条', items)?.title, '写文档', '★ 「第 N 条」也算确定性引用');
    assert.equal(findNearItem('第 9 条', items), null, '★ 越界的序号一律拒');
    assert.equal(routeExtraction({ extraction: { near: '跑通测试（第 1 条）', conf: 0.9 }, items }).route, 'queue',
        '★★ near 不命中 → 进队列（不挂 note），绝不丢弃');
});

test('★★★ t84 接地：硬门只有一道 —— 只有原话不接地才判失败；其余放行进队列', () => {
    const userMessage = '把按钮改大一点';
    const passed = validateExtraction({
        extraction: { quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试', conf: 0.9 },
        userMessage,
    });
    assert.equal(passed.ok, true, '★★ 原话接地 → 放行');
    const badQuote = validateExtraction({
        extraction: { quote: '没看到', hint: '界面细节', near: '跑通测试', conf: 0.9 },
        userMessage,
    });
    assert.equal(badQuote.ok, false, '★★ 原话不接地 → 判失败（什么都不写）');
    assert.equal(badQuote.kind, 'ungrounded_quote');
    // ★ near 不命中 / 置信度低 / near 留空 —— **都不是硬门**：
    //   它们只决定「不挂 note」，一律由路由进队列（用户的原话不许消失）。
    const badNear = validateExtraction({
        extraction: { quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试。', conf: 0.9 },
        userMessage,
    });
    assert.equal(badNear.ok, true, '★★ near 不命中 → 放行（进队列，不挂 note）');
    const lowConf = validateExtraction({
        extraction: { quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试', conf: 0.2 },
        userMessage,
    });
    assert.equal(lowConf.ok, true, '★★ 置信度低 → 放行（进队列，不挂 note）');
    const unclear = validateExtraction({
        extraction: { quote: '把按钮改大一点', hint: '界面细节', near: '', conf: 0.9 },
        userMessage,
    });
    assert.equal(unclear.ok, true, '★★ near 留空 → 放行（说不清 ≠ 编造）');
});

test('★★★ t84 接地：端到端 —— 真调用时模型收到的输入里真的有验收条目清单（根因修好）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-ground-'));
    try {
        const handlers = new Map();
        const registered = [];
        const requests = [];
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: {
                    register: (definition) => { registered.push(definition); return () => {}; },
                    guard: () => () => {},
                },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: (request) => {
                        requests.push(request);
                        return ({
                            async *[Symbol.asyncIterator]() {
                                yield { type: 'text-delta', text: JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节调整', near: '跑通测试', conf: 0.9 }) };
                                yield { type: 'finish' };
                            },
                        });
                    },
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's-ground' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试', '写文档'] }, exec);
        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
        }));
        for (let i = 0; i < 600; i += 1) {
            if (entriesUnder(dir).some((entry) => entry.kind === 'card')) break;
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const entries = entriesUnder(dir);
        assert.ok(requests.length >= 1, '★ 模型被调用了');
        const sent = String(requests[0]?.messages?.[0]?.content?.[0]?.text ?? '');
        assert.ok(sent.includes(CARD_ACCEPTANCE_HEADING), '★★ 模型收到的输入里必须有验收条目清单');
        assert.ok(sent.includes('1. 跑通测试'), '★ 清单第一条在输入里');
        assert.ok(sent.includes('2. 写文档'), '★ 清单第二条在输入里');
        // ★ 清单在输入里 → near 能逐字命中 → 挂 note（这条路现在真的通了）。
        const cards = entries.filter((entry) => entry.kind === 'card');
        assert.equal(cards.length, 1, '★★ 写了一张卡');
        assert.equal(cards[0].card.notes.length, 1, '★★ 命中某条 → 挂 note（真机 8 张卡 notes 全空的老病）');
        assert.equal(cards[0].card.notes[0].title, '跑通测试', '★ note 挂在清单里那一条上');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t84 接地：两种硬拒 —— 占位词原话 / 模型改写原话，账本零新增（旧卡原样保留）', async () => {
    const cases = [
        {
            name: '占位词原话（模型没抽到东西，回了「没看到」）',
            reply: { quote: '没看到', hint: '材料里没有', near: '跑通测试', conf: 0.9 },
        },
        {
            name: '模型改写原话（用户说「把按钮改大一点」，模型写成「把按钮改成大一点」）',
            reply: { quote: '把按钮改成大一点', hint: '界面细节调整', near: '跑通测试', conf: 0.9 },
        },
    ];
    for (const one of cases) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-ground-'));
        try {
            const handlers = new Map();
            const registered = [];
            const logs = [];
            const reply = JSON.stringify(one.reply);
            const ctx = {
                logger: { info() {}, warn(m) { logs.push(String(m)); }, debug(m) { logs.push(String(m)); }, error(m) { logs.push(String(m)); } },
                provide: () => {},
                inject: (_deps, cb) => cb({
                    tools: {
                        register: (definition) => { registered.push(definition); return () => {}; },
                        guard: () => () => {},
                    },
                    effect: () => {},
                }),
                reflect: {
                    get: (name) => (name === 'llm' ? {
                        stream: () => ({
                            async *[Symbol.asyncIterator]() {
                                yield { type: 'text-delta', text: reply };
                                yield { type: 'finish' };
                            },
                        }),
                    } : undefined),
                },
                on: (event, handler) => { handlers.set(event, handler); return () => {}; },
            };
            // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
            const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
            const exec = { agent: { session: { id: 's-ground' } } };
            await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
            await handlers.get('agent/pre-step')(exec, async () => ({
                messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
            }));
            // ★ 卡片生成是 fire-and-forget → 等降级日志出现（硬拒 = 什么都不写）。
            for (let i = 0; i < 600; i += 1) {
                if (logs.some((m) => m.includes('保留上一版'))) break;
                await new Promise((r) => { setTimeout(r, 10); });
            }
            await new Promise((r) => { setTimeout(r, 200); });
            const entries = entriesUnder(dir);
            assert.equal(entries.filter((entry) => entry.kind === 'card').length, 0, `★★ ${one.name} → 不写 card`);
            assert.equal(entries.filter((entry) => entry.kind === 'queue').length, 0, `★★ ${one.name} → 不写 queue`);
            assert.equal(reduceGoalCard(entries), null, `★ ${one.name} → 面板没有卡`);
            assert.ok(logs.some((m) => m.includes('保留上一版')), `★ ${one.name} → 走的是降级路径（不是炸了）`);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

test('★★★ t84 接地：四种进队列 —— near 编造 / near 改写 / 低置信 / near 带序号：写 1 条 queue，用户原话不丢', async () => {
    const cases = [
        { name: 'near 编造（清单里没有这一条）', source: 'unmatched', reply: { quote: '把按钮改大一点', hint: '界面细节调整', near: '把按钮调大', conf: 0.9 } },
        { name: 'near 改写（清单里那条被改写了）', source: 'unmatched', reply: { quote: '把按钮改大一点', hint: '界面细节调整', near: '跑通测试。', conf: 0.9 } },
        { name: '置信度低于门槛', source: 'low_conf', reply: { quote: '把按钮改大一点', hint: '界面细节调整', near: '跑通测试', conf: 0.4 } },
        { name: 'near 带了清单行的序号（模型照抄了「1. 跑通测试」）', source: 'unmatched', reply: { quote: '把按钮改大一点', hint: '界面细节调整', near: '1. 跑通测试', conf: 0.9 } },
    ];
    for (const one of cases) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-ground-'));
        try {
            const handlers = new Map();
            const registered = [];
            const logs = [];
            const reply = JSON.stringify(one.reply);
            const ctx = {
                logger: { info() {}, warn(m) { logs.push(String(m)); }, debug(m) { logs.push(String(m)); }, error(m) { logs.push(String(m)); } },
                provide: () => {},
                inject: (_deps, cb) => cb({
                    tools: {
                        register: (definition) => { registered.push(definition); return () => {}; },
                        guard: () => () => {},
                    },
                    effect: () => {},
                }),
                reflect: {
                    get: (name) => (name === 'llm' ? {
                        stream: () => ({
                            async *[Symbol.asyncIterator]() {
                                yield { type: 'text-delta', text: reply };
                                yield { type: 'finish' };
                            },
                        }),
                    } : undefined),
                },
                on: (event, handler) => { handlers.set(event, handler); return () => {}; },
            };
            // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
            const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
            const exec = { agent: { session: { id: 's-ground' } } };
            await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, exec);
            await handlers.get('agent/pre-step')(exec, async () => ({
                messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
            }));
            // 卡片生成是 fire-and-forget → 等队列条目落盘。
            for (let i = 0; i < 600; i += 1) {
                if (entriesUnder(dir).some((entry) => entry.kind === 'queue')) break;
                await new Promise((r) => { setTimeout(r, 10); });
            }
            await new Promise((r) => { setTimeout(r, 200); });
            const entries = entriesUnder(dir);
            const cards = entries.filter((entry) => entry.kind === 'card');
            const queues = entries.filter((entry) => entry.kind === 'queue');
            // ★ 挂不上 / 没把握 → 只影响**去哪**，不影响**写不写**。
            assert.equal(cards.length, 1, `★★ ${one.name} → 卡片照写（不挂 note）`);
            assert.equal(cards[0].card.notes.length, 0, `★★ ${one.name} → 不挂 note`);
            assert.equal(queues.length, 1, `★★ ${one.name} → 写 1 条 queue（不丢用户原话）`);
            assert.equal(queues[0].queue.source, one.source, `★★ ${one.name} → 路由标签`);
            assert.equal(queues[0].queue.quote, '把按钮改大一点', `★★ ${one.name} → 队列里留着用户原话`);
            assert.equal(queues[0].queue.text, '把按钮改大一点', `★ ${one.name} → text 优先取用户原话`);
            assert.equal(reduceGoalCard(entries).quote, '把按钮改大一点', `★ ${one.name} → 卡片上也是用户原话`);
            assert.equal(logs.some((m) => m.includes('保留上一版')), false, `★ ${one.name} → 不是硬拒（没走降级路径）`);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

test('★★★ t84 接地：验收清单为空 → 不调模型、不生成卡片（没有可挂的验收条）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-ground-'));
    try {
        const handlers = new Map();
        const registered = [];
        const requests = [];
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: {
                    register: (definition) => { registered.push(definition); return () => {}; },
                    guard: () => () => {},
                },
                effect: () => {},
            }),
            reflect: {
                get: (name) => (name === 'llm' ? {
                    stream: (request) => {
                        requests.push(request);
                        return ({
                            async *[Symbol.asyncIterator]() {
                                yield { type: 'text-delta', text: JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节调整', near: '', conf: 0.9 }) };
                                yield { type: 'finish' };
                            },
                        });
                    },
                } : undefined),
            },
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        // ★★★ t202：这些端到端用例钉的是**模型版**（对照组）那条路 ——
        //   默认档位已改成 `rule`（不调模型），所以这里必须**显式**切到 model。
        apply(ctx, { stateDir: dir, card: { mode: 'model' } });
        const declare = registered.find((definition) => definition.name === 'goal_lifecycle');
        const exec = { agent: { session: { id: 's-ground' } } };
        await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: [] }, exec);
        await handlers.get('agent/pre-step')(exec, async () => ({
            messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '把按钮改大一点' }] }],
        }));
        for (let i = 0; i < 200; i += 1) {
            await new Promise((r) => { setTimeout(r, 10); });
        }
        const entries = entriesUnder(dir);
        assert.equal(requests.length, 0, '★★ 没有验收条 → 根本不调模型');
        assert.equal(entries.filter((entry) => entry.kind === 'card').length, 0, '★★ 不写 card');
        assert.equal(entries.filter((entry) => entry.kind === 'queue').length, 0, '★★ 不写 queue');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});