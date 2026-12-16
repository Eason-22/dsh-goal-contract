/**
 * task-175：服务端那半的三件事。
 *
 *   ① 空转拦截（stop）⇒ 账本里多一条 `check='idle-interrupted'` 的异常提醒记录
 *      （前端 `collectInterruptRecords` 读得到 ⇒ 那条常驻红条读得到）；
 *      **提示阶段（hint / escalate）不写**（那是给模型的提醒，不是给用户看的拦截）。
 *   ② 子代理被强制打断 ⇒ 留一条「待主代理处理」的记录，主代理下一轮 pre-step 收到一句注入；
 *      主代理自己被打断 ⇒ **收不到**（那条是给用户看红条的）；拿不到父子关系 ⇒ 不猜、只记 warn。
 *   ③ onboarding 两处偏差：读失败 ⇒ `shouldShow=false`；写失败 ⇒ 载荷里的 `shouldShow=false`；
 *      真·首次安装（文件不存在）⇒ 仍然该弹。
 *
 * ★ 本文件**不写命名辅助函数**（本仓约定：测试里的辅助函数也会被图谱闸算成未授权的 fn_added）
 *   —— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  IDLE_INTERRUPT_CHECK_ID,
  SUBAGENT_INTERRUPT_REASONS,
  buildIdleInterruptedRecord,
  buildSubagentInterruptNoticeText,
  recordSubagentInterrupt,
  resolveRootNotifyTarget,
  shouldShowOnboarding,
  subagentInterruptReasonText,
  takeSubagentInterruptNotice,
  writeIdleInterruptAnomaly,
} from '../src/index.js';
import {
  ONBOARDING_ROUTE_PATH,
  createStateRouteHandler,
  readOnboardingStateDetailed,
} from '../src/state-route.js';
import { createDebtService } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { collectInterruptRecords } from '../src/client.js';

// ── ① 空转拦截 ⇒ 账本里多一条 idle-interrupted ─────────────────────────────

test('★ 空转拦截的记录：check id 固定 idle-interrupted，内容写清「为什么被判空转 + 已经停下来了」', () => {
  assert.equal(IDLE_INTERRUPT_CHECK_ID, 'idle-interrupted', '★ check id 与客户端那张单约定一致');
  const record = buildIdleInterruptedRecord({
    why: 'debug:window-too-few-rounds',
    reason: '连续 3 轮没有新产出',
    confirmation: 'structural',
    evidence: ['same-action', 'same-result'],
  });
  assert.equal(record.check, 'idle-interrupted', '★ check 就是 idle-interrupted');
  assert.equal(record.type, 'anomaly', '★ 类型是异常提醒（不是欠账）');
  assert.equal(record.content.includes('空转被拦截'), true, '★ 内容写清「被拦截了」');
  assert.equal(record.content.includes('debug:window-too-few-rounds'), true, '★ 内容写清判据');
  assert.equal(record.content.includes('已经停下来了'), true, '★ 内容写清「已经停下来了」');
  assert.equal(record.evidence.includes('空转哨兵'), true, '★ 证据写清判据来源');
  assert.equal(record.evidence.includes('structural'), true, '★ 证据写清判定被谁确认');
  assert.equal(record.evidence.includes('same-action'), true, '★ 证据写清代码层证据');
});

test('★ 空转拦截的记录：字段缺失也容错（不许抛错 —— 抛错会连累拦截）', () => {
  const record = buildIdleInterruptedRecord({});
  assert.equal(record.check, 'idle-interrupted');
  assert.equal(record.content.includes('(判据没写出来)'), true, '★ 没有判据也要有话可说');
  assert.equal(typeof record.evidence, 'string');
  assert.equal(record.evidence.length > 0, true, '★ 证据不许是空串（证据必填）');
});

test('★ 空转拦截：stop 时账本里多一条 idle-interrupted，前端 collectInterruptRecords 读得到', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const logger = { info() {}, warn() {}, debug() {}, error() {} };
  const debts = createDebtService({ ledger, logger });
  const detail = {
    why: 'debug:window-too-few-rounds',
    reason: '连续 3 轮没有新产出',
    confirmation: 'structural',
    evidence: ['same-action'],
  };
  const wrote = await writeIdleInterruptAnomaly({ ledger, debts, logger, sessionId: 'sess-1', detail });
  assert.equal(wrote, true, '★ 写上了');

  const entries = await ledger.history('sess-1');
  const hits = entries.filter((one) => String(one?.debt?.check ?? '') === 'idle-interrupted');
  assert.equal(hits.length, 1, '★ 账本里多了一条 check=idle-interrupted 的记录');
  assert.equal(String(hits[0].debt.content).includes('空转被拦截'), true, '★ 记录内容写清原因');

  // ★ 前端那条常驻红条是从账本条目里捞的 —— 这里直接验「捞得到」。
  const records = collectInterruptRecords({ entries });
  assert.equal(
    records.some((one) => one.check === 'idle-interrupted'),
    true,
    '★ collectInterruptRecords 能从账本条目里捞到 idle-interrupted',
  );

  // ★ 同一条不重复记（免得刷屏）。
  const again = await writeIdleInterruptAnomaly({ ledger, debts, logger, sessionId: 'sess-1', detail });
  assert.equal(again, false, '★ 同一条不重复写');
  const entries2 = await ledger.history('sess-1');
  assert.equal(
    entries2.filter((one) => String(one?.debt?.check ?? '') === 'idle-interrupted').length,
    1,
    '★ 账本里还是只有一条',
  );
});

test('★ 空转拦截：**只有 stop 才写记录**，提示阶段（hint / escalate）不写', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  // ★★★ t34：老判定（legacy）已下架 ⇒ 老路径那段「提示 / 拦截」整块没了；
  //   现在写这条记录的**唯一**地方是新判定的 stop 动作（handleSentinelIdleStop）。
  const stopAt = src.indexOf('const handleSentinelIdleStop = async (payload, sessionId, decision) => {');
  assert.ok(stopAt > 0, '★ 找到拦截动作那一段');
  const stopBlock = src.slice(stopAt, stopAt + 2400);
  assert.equal(stopBlock.includes('writeIdleInterruptAnomaly'), true, '★★ 拦截阶段要写记录');
  assert.equal(stopBlock.includes('IDLE_INTERRUPT_CHECK_ID'), true, '★ check id 固定');
  // ★ 提示阶段只产文案（在运行层），**不许**写这条记录（那是给用户看的拦截）。
  assert.equal(
    src.slice(0, stopAt).includes('void writeIdleInterruptAnomaly({'),
    false,
    '★★ 提示阶段不许写记录（那是给模型的提醒，不是给用户看的拦截）',
  );
  // ★ 全文件只许有一处「写这条记录」的调用点。
  assert.equal(
    src.split('void writeIdleInterruptAnomaly({').length - 1,
    1,
    '★★ 写「空转拦截记录」的地方只许有拦截那一个',
  );
});

// ── ② 子代理被打断 ⇒ 通知主代理（不弹前端） ───────────────────────────────

test('★ 四种强制打断的中文原因（工具连续失败 / 原地打转 / 输出重复 / 空转）', () => {
  assert.equal(subagentInterruptReasonText('tool-fail-interrupted'), '工具连续失败');
  assert.equal(subagentInterruptReasonText('loop-interrupted'), '原地打转');
  assert.equal(subagentInterruptReasonText('text-repeat-interrupted'), '输出重复');
  assert.equal(subagentInterruptReasonText('idle-interrupted'), '空转');
  assert.equal(subagentInterruptReasonText('不认识'), '被强制打断', '★ 不认识的 check 也有话可说');
  assert.deepEqual(
    Object.keys(SUBAGENT_INTERRUPT_REASONS).sort(),
    ['idle-interrupted', 'loop-interrupted', 'text-repeat-interrupted', 'tool-fail-interrupted'],
    '★ 四种打断各有一个中文原因',
  );
});

test('★ 子代理被打断 ⇒ 主代理下一轮 pre-step 收到那句提示；子代理自己收不到', () => {
  const pending = new Map();
  const target = resolveRootNotifyTarget({ role: 'member', parentId: 'root-1' });
  assert.equal(target.notify, true, '★ 子代理 ⇒ 通知主代理');
  assert.equal(target.rootSessionId, 'root-1', '★ 通知对象是主代理会话');
  recordSubagentInterrupt(pending, {
    rootSessionId: target.rootSessionId,
    sessionId: 'sub-1',
    label: 'impl-server2',
    check: 'idle-interrupted',
    reason: '空转',
    content: '空转被拦截：debug:window-too-few-rounds',
    at: 1,
  });
  assert.equal(takeSubagentInterruptNotice(pending, 'sub-1'), '', '★ 子代理自己的 pre-step 取不到');
  const notice = takeSubagentInterruptNotice(pending, 'root-1');
  assert.equal(typeof notice, 'string');
  assert.notEqual(notice, '', '★ 主代理下一轮 pre-step 收到那句提示');
  assert.equal(notice.includes('impl-server2'), true, '★ 写清是哪个子代理（标签）');
  assert.equal(notice.includes('sub-1'), true, '★ 写清是哪个子代理（会话 id）');
  assert.equal(notice.includes('空转'), true, '★ 写清因为什么被打断');
  assert.equal(notice.includes('空转被拦截：debug:window-too-few-rounds'), true, '★ 写清原文摘要');
  assert.equal(takeSubagentInterruptNotice(pending, 'root-1'), '', '★ 取一次就删（免得每轮念一遍）');
});

test('★ 主代理自己被打断 ⇒ 收不到这条；拿不到父子关系 ⇒ 不猜、不通知', () => {
  const root = resolveRootNotifyTarget({ role: 'root', parentId: '' });
  assert.equal(root.notify, false, '★★ 主代理自己被打断 ⇒ 不给自己注入');
  assert.equal(root.rootSessionId, '');
  assert.equal(root.why.includes('给用户看红条'), true, '★ 说清为什么不给自己注入');

  const unknown = resolveRootNotifyTarget({ role: 'unknown' });
  assert.equal(unknown.notify, false, '★★ 拿不到角色 ⇒ 不猜、不通知');
  assert.equal(unknown.rootSessionId, '');
  assert.equal(unknown.why.includes('不猜'), true, '★ 说清是「不猜」');

  const noParent = resolveRootNotifyTarget({ role: 'member', parentId: '' });
  assert.equal(noParent.notify, false, '★★ 子代理拿不到主代理会话 id ⇒ 不猜、不通知');
  assert.equal(noParent.rootSessionId, '');

  // ★ 空记录 ⇒ 一句都不念。
  assert.equal(buildSubagentInterruptNoticeText([]), '', '★ 没有记录 ⇒ 不注入');
  assert.equal(buildSubagentInterruptNoticeText(null), '', '★ 形状不对 ⇒ 不注入');
});

test('★ 三种强制打断 + 空转，四处都要给主代理留通知；注入点在 pre-step', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.equal(
    src.includes('noteInterruptToRoot(sid, { check: record.check, content })'),
    true,
    '★ 工具连续失败 / 循环检测那两种要通知主代理',
  );
  assert.equal(
    src.includes('noteInterruptToRoot(sid, { check: TEXT_REPEAT_ANOMALY_CHECK_ID, content })'),
    true,
    '★ 文本重复那一种要通知主代理',
  );
  assert.equal(
    src.includes('check: IDLE_INTERRUPT_CHECK_ID,'),
    true,
    '★ 空转那一种要通知主代理',
  );
  assert.equal(
    src.includes('takeSubagentInterruptNotice(rootInterruptNotices, sessionId)'),
    true,
    '★ pre-step（模型动手之前）要取待通知',
  );
  assert.equal(
    src.includes('if (info.role === \'root\') return false;'),
    true,
    '★★ 主代理自己被打断 ⇒ 一句都不记',
  );
  assert.equal(
    src.includes('子代理被打断但没法通知主代理'),
    true,
    '★ 拿不到父子关系 ⇒ 只记一条 warn（不抛错）',
  );
});

// ── ③ onboarding 两处偏差 ────────────────────────────────────────────────

test('★ onboarding：读失败（路径被文件占住）⇒ 明确标记 readFailed ⇒ shouldShow=false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-175-'));
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, '我是个文件，不是目录', 'utf8');
  const warns = [];
  const state = readOnboardingStateDetailed(blocker, { logger: { warn: (m) => warns.push(String(m)) } });
  assert.equal(state.readFailed, true, '★★ 读失败必须明确标出来（以前与「文件不存在」分不开）');
  assert.equal(
    shouldShowOnboarding({ seen: state.seen, routeExtractConfigured: false, readFailed: state.readFailed }),
    false,
    '★★ 读失败 ⇒ 不弹',
  );
  assert.ok(warns.length >= 1, '★★ Windows 上读失败也必须记一条 warn（以前完全静默）');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：真·首次安装（文件不存在）⇒ 不算读失败 ⇒ 仍然该弹', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-175-'));
  const warns = [];
  const state = readOnboardingStateDetailed(dir, { logger: { warn: (m) => warns.push(String(m)) } });
  assert.equal(state.readFailed, false, '★ 文件不存在不是读失败');
  assert.equal(
    shouldShowOnboarding({ seen: state.seen, routeExtractConfigured: false, readFailed: state.readFailed }),
    true,
    '★ 首次安装该弹引导',
  );
  assert.deepEqual(warns, [], '★ 文件不存在是正常起步 ⇒ 不该 warn');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('★ onboarding：写失败 ⇒ 之后载荷里的 onboarding.shouldShow 必须是 false', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-onb-175-'));
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, '我是个文件，不是目录', 'utf8');
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    stateDir: blocker,
    // ★ 回调说「该弹」—— 写失败过之后，载荷里也必须被压成 false。
    onboardingState: () => ({ shouldShow: true, seen: false, seenAt: 0 }),
  });
  const headers = { host: '127.0.0.1:56740', origin: 'http://127.0.0.1:56740' };

  let body = '';
  let res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'POST', url: ONBOARDING_ROUTE_PATH, headers }, res);
  assert.equal(res.statusCode, 500, '★ 写不进去 ⇒ 500（不假装成功）');

  body = '';
  res = { statusCode: 0, end(payload) { body = payload; return this; } };
  await handler({ method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=s1', headers: {} }, res);
  assert.equal(res.statusCode, 200, '★ 状态路由还活着');
  const parsed = JSON.parse(body);
  assert.equal(
    parsed.onboarding.shouldShow,
    false,
    '★★ 写失败 ⇒ 载荷里的 shouldShow 必须是 false（否则客户端一直弹、永远标不掉）',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
