/**
 * task-175 / v4：服务端那半的三件事。
 *
 *   ① 子代理被强制打断 ⇒ 留一条「待主代理处理」的记录，主代理下一轮 pre-step 收到一句注入；
 *      现在唯一会真正打断的只有**文本重复硬截断**（`text-repeat-interrupted`）——
 *      工具连续失败 / 原地打转 / 空转只提醒、不停轮，旧原因枚举不得复活。
 *   ② 主代理自己被打断 ⇒ **收不到**（那条是给用户看红条的）；拿不到父子关系 ⇒ 不猜、只记 warn。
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
  SUBAGENT_INTERRUPT_REASONS,
  buildSubagentInterruptNoticeText,
  recordSubagentInterrupt,
  resolveRootNotifyTarget,
  shouldShowOnboarding,
  subagentInterruptReasonText,
  takeSubagentInterruptNotice,
} from '../src/index.js';
import {
  ONBOARDING_ROUTE_PATH,
  createStateRouteHandler,
  readOnboardingStateDetailed,
} from '../src/state-route.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/interrupt-notify-onboarding.test.mjs' });

// ── ② 子代理被打断 ⇒ 通知主代理（不弹前端） ───────────────────────────────

test('★ 子代理打断原因只剩文本重复硬截断；旧 toolFail/loop/idle 原因枚举已清理', () => {
  assert.equal(subagentInterruptReasonText('text-repeat-interrupted'), '输出重复');
  assert.equal(subagentInterruptReasonText('tool-fail-interrupted'), '被强制打断', '★ 旧的工具连续失败不再是子代理打断原因');
  assert.equal(subagentInterruptReasonText('loop-interrupted'), '被强制打断', '★ 旧的原地打转不再是子代理打断原因');
  assert.equal(subagentInterruptReasonText('idle-interrupted'), '被强制打断', '★ 旧的空转不再是子代理打断原因');
  assert.equal(subagentInterruptReasonText('不认识'), '被强制打断', '★ 不认识的 check 也有话可说');
  assert.deepEqual(
    Object.keys(SUBAGENT_INTERRUPT_REASONS),
    ['text-repeat-interrupted'],
    '★ 实际会发生的子代理打断只剩文本重复这一条',
  );
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  for (const gone of ['tool-fail-interrupted', 'loop-interrupted', 'idle-interrupted']) {
    assert.equal(src.includes(gone), false, '★ index.js 不得再保留旧原因键：' + gone);
  }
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
    check: 'text-repeat-interrupted',
    reason: '输出重复',
    content: '输出连续重复，已被硬截断',
    at: 1,
  });
  assert.equal(takeSubagentInterruptNotice(pending, 'sub-1'), '', '★ 子代理自己的 pre-step 取不到');
  const notice = takeSubagentInterruptNotice(pending, 'root-1');
  assert.equal(typeof notice, 'string');
  assert.notEqual(notice, '', '★ 主代理下一轮 pre-step 收到那句提示');
  assert.equal(notice.includes('impl-server2'), true, '★ 写清是哪个子代理（标签）');
  assert.equal(notice.includes('sub-1'), true, '★ 写清是哪个子代理（会话 id）');
  assert.equal(notice.includes('输出重复'), true, '★ 写清因为什么被打断');
  assert.equal(notice.includes('输出连续重复，已被硬截断'), true, '★ 写清原文摘要');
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

test('★ v4 子代理打断通知：唯一硬打断（文本重复）给主代理留通知；旧 toolFail/loop/空转路径已删；注入点在 pre-step', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.equal(
    src.includes('noteInterruptToRoot(sid, { check: TEXT_REPEAT_ANOMALY_CHECK_ID, content })'),
    true,
    '★ 唯一硬打断（文本重复截断）要给主代理留通知',
  );
  assert.equal(
    src.includes('noteInterruptToRoot(sid, { check: record.check, content })'),
    false,
    '★ 旧 toolFail / loop 强制打断的留通知调用已随 deny 路径删除',
  );
  assert.equal(
    src.includes('check: IDLE_INTERRUPT_CHECK_ID,'),
    false,
    '★ 空转不再打断、不写 idle-interrupted 异常提醒',
  );
  assert.equal(src.includes('handleSentinelIdleStop'), false, '★ 空转 stop 路径已删');
  assert.equal(src.includes('writeIdleInterruptAnomaly'), false, '★ 空转拦截异常写入已删');
  assert.equal(
    src.includes('takeSubagentInterruptNotice(rootInterruptNotices, sessionId)'),
    true,
    '★ pre-step（模型动手之前）要取待通知',
  );
  assert.equal(
    src.includes("if (info.role === 'root') return false;"),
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
