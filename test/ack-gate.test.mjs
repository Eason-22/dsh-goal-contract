/**
 * M1 契约对账硬闸（2026-11-09）——**已安全降级：只提示、绝不拦截。**
 *
 * ★ 为什么降级（真机事实）：这道闸连续三轮修复都没能可靠区分「真人发话」与
 *   宿主注入的 `<goal_round>` 续跑消息，导致 goal 会话每个模型步都要重新对账、
 *   任何写操作都做不了。它的价值（提醒对账）远小于风险（锁死用户会话）。
 *   现在：`judgeAckGate` 恒返回 null（不拦），`ackGateWouldRemind` 只用来写账本留痕 + 打日志，
 *   并在 pre-step 把真实消息结构采样到 `<stateDir>/ackgate-samples.jsonl`，供以后正确实现用。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ★★★ t64：白名单里的每个工具都要能在**真实注册表**里找到（防幽灵工具再混进来）。
import { GOAL_TOOL_NAMES } from '../src/tools.js';

import {
  ACK_GATE_PASS_TOOLS,
  ACK_GATE_READONLY_TOOLS,
  HARNESS_INJECTED_MARKERS,
  ackGateNextStep,
  ackGateReminderFor,
  ackGateWouldRemind,
  isHarnessInjectedMessage,
  isHumanUserMessage,
  judgeAckGate,
  messageTextOf,
} from '../src/rules.js';
import {
  ACK_GATE_KINDS,
  LEDGER_ALL_KINDS,
  ackGateBlockedThisTurn,
  ackGateTimesFrom,
  createLedger,
  memoryLedgerPort,
} from '../src/ledger.js';
import { apply, userTurnMark } from '../src/index.js';
// ★★★ t143（同 t141 的根因）：ackgate 采样走**异步**封顶写入口（`appendDiagnosticLine`
//   → `appendBoundedLine`：只承诺「被接受」，**不承诺已落盘**）⇒ 写完就读会偶发读到空文件。
//   读前必须 `await flushBoundedAppends()`（见 t143WaitFileContains）。
import { flushBoundedAppends } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/ack-gate.test.mjs' });

/**
 * ★★★ t143：读诊断文件前**先等异步写盘落盘**（原来写完就 `readFileSync`，偶发读早一步）。
 *
 * ★ 做法（与 t141 同一套，不 sleep）：**每轮先 flush 再读**，读到 marker 就返回；
 *   写盘链排在更晚的微任务时用 `setImmediate` 让一拍再 flush（有界 50 轮）。
 *   轮询用尽返回**最后读到的真实内容** —— 由调用方的原断言去判，真回归照样红。
 *
 * @param {string} file 目标文件（绝对路径）。
 * @param {string} marker 等它出现的那段原文。
 * @returns {Promise<string>} 文件全文（没等到就返回最后一次读到的内容）。
 */
async function t143WaitFileContains(file, marker) {
  const readOnce = () => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      // 文件还没建出来 = 还没落盘，继续等（真没写的话调用方的断言会红）。
      return '';
    }
  };
  for (let round = 0; round < 50; round += 1) {
    await flushBoundedAppends();
    const text = readOnce();
    if (text.includes(marker)) return text;
    await new Promise((resolve) => setImmediate(resolve));
  }
  await flushBoundedAppends();
  return readOnce();
}
import * as toolsModule from '../src/tools.js';const WORK_TOOL = 'pwsh'; // 典型的「会改状态 / 推进工作」的调用

// ★★ M1-FIX3（2026-11-09 真机证据）：判「真人发话」只看 `source.kind === 'user'`。
//   真机采样里触发误判的那条 `role` 也是 `user`，但它是子代理完成通知 —— 唯一能区分的是 source。
/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const humanMessage = (text, extra = {}) => ({
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
  ...extra,
});
/** 非真人（子代理通知 / 目标轮续跑 / 续接通知）——role 同样是 user。 */
const notHumanMessage = (text, kind, extra = {}) => ({
  role: 'user',
  source: { kind },
  content: [{ type: 'text', text }],
  ...extra,
});

// ── ① 首调被拦：文案必须能照着做 ────────────────────────────────────────

test('★★ t2：首调**不再被拦** —— 用户发话后没对账也照常干活（对账闸已移除）', () => {
  const decision = judgeAckGate({ tool: WORK_TOOL, spokeThisTurn: true, acked: false });
  assert.equal(decision, null, '★★ 没对账也不再被拦（对账闸已移除）');
  // 「本来会提醒」这件事与拦截保持一致：都不做。
  assert.equal(
    ackGateWouldRemind({ tool: WORK_TOOL, spokeThisTurn: true, acked: false }),
    false,
    '★ 不拦 = 也不提醒',
  );
});

test('★★ M1 提示文案里仍给出**可照抄**的下一步', () => {
  const reminder = ackGateReminderFor(WORK_TOOL);
  // ★★★ t181：原来这里钉的是**已下线的短工具名** `goal` —— 0.5.0 的注册名是 `goal_lifecycle`。
  //   现在钉注册名（更严：`goal` 那个不存在的入口不再能蒙混过关）。
  assert.match(reminder.text, /goal_lifecycle/u, '★ 必须点名 goal_lifecycle（它才是真机注册的对外入口）');
  assert.match(reminder.text, /goal_lifecycle\(\{ action:/u, '★★ 要给出可直接照抄的调用形状（含参数名）');
  const hint = ackGateNextStep();
  assert.match(hint, /goal_lifecycle\(\{ action: "/u);
  assert.match(hint, /不会再被拦/u, '★ 要讲清「对完账就放行」，否则模型会以为永远过不去');
});

// ── ② 对账之后同一轮放行 ────────────────────────────────────────────────

test('★★ M1 对账完成后，同一轮不再拦', () => {
  assert.equal(judgeAckGate({ tool: WORK_TOOL, spokeThisTurn: true, acked: true }), null);
});

test('★ M1 对账类工具本身永不拦（否则模型没法自救）', () => {
  for (const tool of ACK_GATE_PASS_TOOLS) {
    assert.equal(
      judgeAckGate({ tool, spokeThisTurn: true, acked: false }),
      null,
      `★ ${tool} 是对账动作，不能拦`,
    );
  }
  assert.deepEqual(
    [...ACK_GATE_PASS_TOOLS].sort(),
    // ★★★ t64：删掉幽灵 `goal_get`（tools.js 从未注册过它），补上**合并闸的出口**
    //   `goal_contract_claim` 与无契约闸的出口 `goal_lifecycle` —— 否则「照抄这一句就够」是假的：
    //   模型按提示去调 goal_contract_claim，它自己先被对账闸拦。
    // ★★★ task-A-1：再补上**合并后的对外入口** `goal_claim` —— 闸将来开开时它也必须能通行，
    //   否则 goal_claim 会被自己的闸拦住 ⇒ 死锁。数量仍**精确匹配**（个数以下面的 deepEqual 为准，别在注释里写死数字）。
    // ★★★ task-A-3：再补上**合并后的对外待办入口** `goal_todo` —— 同一条理由：
    //   闸将来开开时它也必须能通行，否则 goal_todo 会被自己的闸拦住 ⇒ 死锁。
    // ★★★ v5（0.5.0）/ P2-1：未完结事项入口 goal_note 同样必须能通行（否则闸开开时它会把自己拦住）。
    ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note'],
    '★ 对账类名单 = 4 个对外工具（goal / milestone / note / ask）—— 老名字一个都不许留',
  );
  // ★★★ t64：白名单里**每一个**工具都必须在真实工具注册表里存在（防幽灵工具再混进来）。
  for (const tool of ACK_GATE_PASS_TOOLS) {
    assert.equal(
      GOAL_TOOL_NAMES.includes(tool),
      true,
      `★ ${tool} 不在真实注册表 GOAL_TOOL_NAMES 里 —— 白名单不许写不存在的工具`,
    );
  }
});

// ── ③ 只读类永不拦 ──────────────────────────────────────────────────────

test('★★ M1 只读类工具永不拦（看状态是合法自救）', () => {
  for (const tool of ['read', 'glob', 'grep', 'goal_lifecycle', 'web_search', 'session_search']) {
    assert.equal(
      judgeAckGate({ tool, spokeThisTurn: true, acked: false }),
      null,
      `★ ${tool} 是只读的，不该拦`,
    );
  }
  assert.ok(ACK_GATE_READONLY_TOOLS.includes('read'));
  // ★ 协作类按「形状」放行（后缀 send_message / claim_task / update_task / status），
  //   不写死某家插件的全名（上架要求：认形状不认名字）。
  for (const tool of ['x_team_claim_task', 'y_group_update_task', 'z_squad_status']) {
    assert.equal(
      judgeAckGate({ tool, spokeThisTurn: true, acked: false }),
      null,
      `★ ${tool} 是按形状识别的协作类工具，不该拦`,
    );
  }
});

// ── ④ 自动轮不拦 ────────────────────────────────────────────────────────

test('★★ M1 自动轮（agentDriven）不拦：授权来自任务，不来自「人说话」', () => {
  assert.equal(
    judgeAckGate({ tool: WORK_TOOL, spokeThisTurn: true, acked: false, agentDriven: true }),
    null,
    '★★ 自动轮第一句就被自己锁死 = 死锁（M8 要修的正是同类问题）',
  );
});

// ── ⑤ 不该管的事不管 ────────────────────────────────────────────────────

test('★ M1 用户这一轮没发话 → 不是本闸的事（不拦）', () => {
  assert.equal(judgeAckGate({ tool: WORK_TOOL, spokeThisTurn: false, acked: false }), null);
  assert.equal(judgeAckGate({ tool: WORK_TOOL }), null, '★ 缺参数默认不拦（宁可漏一次，不死锁）');
  assert.equal(judgeAckGate({ tool: '', spokeThisTurn: true, acked: false }), null, '★ 认不出工具不拦');
  assert.equal(judgeAckGate(), null);
});

// ── ⑥ 留痕：账本里的新 kind ──────────────────────────────────────────────

test('★★ M1 拦截留痕：三个新 kind 都进了账本白名单', () => {
  for (const kind of ['ack-gate-armed', 'ack-gate-acked', 'ack-gate-blocked']) {
    assert.ok(ACK_GATE_KINDS.includes(kind), `${kind} 必须在 ACK_GATE_KINDS 里`);
    assert.ok(LEDGER_ALL_KINDS.includes(kind), `${kind} 必须进 LEDGER_ALL_KINDS（否则 append 会被拒）`);
  }
});

test('★★ M1 被拦这件事真的能写进账本，并带 sessionId / 工具名 / 时间', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const sessionId = 'sess-ack-gate';
  const at = 1_700_000_000_000;
  // ★ 口径：createLedger 的 append 是 append(entry)（goalId 写在条目里），
  //   history(goalId) 才是「全部条目」；read(goalId) 返回的是「当前契约」。
  // ★ freezeEntry 只保留白名单字段 —— 所以「被拦的是哪个工具」写 `from`、
  //   会话 id 写 `goalId`，大白话写 `reason`（白名单外的字段会被丢掉，这是故意的）。
  await ledger.append({
    kind: 'ack-gate-blocked',
    at,
    goalId: sessionId,
    from: WORK_TOOL,
    by: 'gate',
    reason: `用户发话后未对账，拦下了 ${WORK_TOOL}`,
  });
  const entries = await ledger.history(sessionId);
  const hit = entries.find((entry) => entry?.kind === 'ack-gate-blocked');
  assert.ok(hit, '★★ 账本里必须有这一条（留痕是这道闸的一半功能）');
  assert.equal(hit.from, WORK_TOOL, '★ 被拦的是哪个工具要写清楚');
  assert.equal(hit.goalId, sessionId, '★ 会话 id 要能对上（不然不知道是谁被拦的）');
  assert.equal(hit.at, at, '★ 时间要记下来');
  assert.match(hit.reason, /对账/u, '★ 人话说明里要能看出为什么被拦');
  // 陌生 kind 不许进账本（严格 schema 派生源：白名单外一律拒收）。
  await assert.rejects(
    () => ledger.append({ kind: 'not-a-real-kind', at, goalId: sessionId }),
    /kind/u,
    '★ 白名单之外的新类型必须被拒，不许悄悄流进来',
  );
});

// ── ⑦ 抗重启：状态从账本重建 ────────────────────────────────────────────

test('★★ M1 抗重启：重启后从账本重建「待对账 / 已对账 / 拦过一次」', () => {
  // ★ 条目形状与真账本一致：会话 id 在 goalId，工具名在 from（freezeEntry 的白名单字段）。
  // ★★★ v5（0.5.0）/ P3-1：今天写这条留痕的是 **goal** 的 declare / amend
  //   （老对账入口 goal_ack 已下线）⇒ 夹具用今天的名字。
  const entries = [
    { kind: 'ack-gate-armed', at: 100, goalId: 's' },
    { kind: 'ack-gate-blocked', at: 110, goalId: 's', from: WORK_TOOL },
    { kind: 'ack-gate-armed', at: 200, goalId: 's' },
    { kind: 'ack-gate-acked', at: 210, goalId: 's', from: 'goal_lifecycle' },
  ];
  const times = ackGateTimesFrom(entries);
  assert.equal(times.armedAt, 200, '★ 取**最近一次**用户发话');
  assert.equal(times.ackedAt, 210);
  assert.equal(times.ackedTool, 'goal_lifecycle');
  assert.equal(times.blockedAt, 110);
  assert.equal(times.blockedTool, WORK_TOOL);
  // ★★ 历史账本（0.4.0 遗留）里 from 可能是老名字 goal_ack —— **读侧不挑名字，照样读得出来**；
  //   今天已经没有工具会再写这种条目了（见「注册表里查不到」那组用例）。
  const legacy = ackGateTimesFrom([
    { kind: 'ack-gate-armed', at: 100, goalId: 's' },
    { kind: 'ack-gate-acked', at: 210, goalId: 's', from: 'goal_ack' },
  ]);
  assert.equal(legacy.ackedAt, 210, '★ 历史条目的时间照旧读得出来');
  assert.equal(legacy.ackedTool, 'goal_ack', '★ 历史条目里的老名字照旧原样报出来（读侧不改写历史）');
  // 用重建出来的时间线喂判定：这一轮已对账 → 不拦；对账发生在发话之前 → 仍然拦。
  assert.equal(
    ackGateWouldRemind({ tool: WORK_TOOL, spokeThisTurn: times.armedAt > 0, acked: times.ackedAt >= times.armedAt }),
    false,
    '★ 对账在发话之后 → 不提醒',
  );
  // ★★ t2：闸已移除 —— 无论对账发生在发话之前还是之后，都不再提醒、不再拦。
  assert.equal(
    ackGateWouldRemind({ tool: WORK_TOOL, spokeThisTurn: true, acked: 190 >= 200 }),
    false,
    '★★ t2：对账闸已移除，不再提醒',
  );
  assert.equal(
    judgeAckGate({ tool: WORK_TOOL, spokeThisTurn: true, acked: false }),
    null,
    '★★ t2：未对账也不再被拦（重启后同样不再拦）',
  );
});

test('★★ M1 历史账本里有陌生 kind / 坏数据也不许炸', () => {
  const times = ackGateTimesFrom([
    { kind: 'future-kind-from-later-version', at: 999 },
    { kind: 'ack-gate-armed', at: 5 },
    null,
    42,
    { kind: 'ack-gate-blocked' }, // 缺 at / tool
  ]);
  assert.equal(times.armedAt, 5);
  assert.equal(times.blockedAt, 0, '★ 缺 at 的阻断记录不该被当成真的时间');
  assert.equal(times.blockedTool, '');
  assert.deepEqual(ackGateTimesFrom(), { armedAt: 0, ackedAt: 0, blockedAt: 0, blockedTool: '', ackedTool: '' });
  assert.deepEqual(ackGateTimesFrom(null), { armedAt: 0, ackedAt: 0, blockedAt: 0, blockedTool: '', ackedTool: '' });
});

// ── ⑧ 单一来源：工具层与闸层读同一份名单 ─────────────────────────────────

test('★★ M1 放行清单只有一份：tools.js 再导出的就是 rules.js 那一份', () => {
  assert.equal(toolsModule.ACK_GATE_PASS_TOOLS, ACK_GATE_PASS_TOOLS, '★★ 不许两处各写一套清单');
  assert.equal(toolsModule.judgeAckGate, judgeAckGate);
  assert.equal(toolsModule.ackGateNextStep, ackGateNextStep);
});

// ── ⑨ 真机死锁回归（2026-11-09 14:29，会话 session-4054790d）────────────────
//
// 真机现象：① 调 goal_ack（成功，账本里有一条 ack-gate-acked）→ ② 下一步调 pwsh
//   **被判「用户这一轮刚发过话，还没有对账」并拒绝** → ③ 之后每一步都一样，
//   任何写操作都做不了（只能调对账类 / 只读类 / 协作类）。
// 根因：`hasUserMessage` 判的是「上下文里**出现过** user 消息」，而 pre-step **每个模型步都跑**，
//   于是每步都 ackGateArm(Date.now()) 刷新 armedAt，判定 acked >= armedAt 永远不成立。
// 修法只有两条，缺一不可：
//   ① arm 只在「用户真的发新话」时推进（userTurnMark 去重）；
//   ② judgeAckGate 兜底：同一轮最多拦一次（拦过就放行），arm 再出偏差也不会钉死。

test('★★ M1 死锁回归①：userTurnMark 同一弧次稳定，用户再发话才变', () => {
  const step1 = [humanMessage('帮我修一下')];
  const step2 = [humanMessage('帮我修一下'), { role: 'assistant', content: '好' }];
  assert.equal(userTurnMark(step1), 'count:1', '★ 没有 id/时间字段 → 退回「user 消息条数」');
  assert.equal(userTurnMark(step1), userTurnMark(step2), '★★ 同一回合内多跑几步 pre-step，标识必须不变（否则每步都会 arm）');
  const nextTurn = [
    humanMessage('帮我修一下'),
    { role: 'assistant', content: '好' },
    humanMessage('顺便跑个测试'),
  ];
  assert.notEqual(userTurnMark(nextTurn), userTurnMark(step2), '★★ 用户真的再发话 → 标识必须变（不然不再 arm，闸就形同虚设）');
  assert.equal(userTurnMark([humanMessage('x', { id: 'm-1' })]), 'id:m-1', '★ 有 id 就优先用 id');
  assert.equal(userTurnMark([{ role: 'assistant', content: 'x' }]), '', '★ 没有 user 消息 → 空串（调用方据此不 arm）');
  assert.equal(userTurnMark(null), '');
});

test('★★ M1 死锁回归②：arm(T1) → 对账(T2，今天由 goal 承担) → 同轮再 pre-step（不再 arm）→ 写工具(T3) 必须放行', () => {
  const T1 = 1_700_000_001_000;
  const T2 = 1_700_000_002_000;
  const T3 = 1_700_000_003_000;
  // 真机账本里重建出来的时间线（ackGateTimesFrom 的返回形状）。
  // ★★★ v5（0.5.0）/ P3-1：对账语义归位到 goal 的 declare / amend（老 goal_ack 已下线）⇒ from 用今天的名字。
  const state = ackGateTimesFrom([
    { kind: 'ack-gate-armed', at: T1, goalId: 's' },
    { kind: 'ack-gate-acked', at: T2, goalId: 's', from: 'goal_lifecycle' },
  ]);
  // ★ 关键：同一弧次再跑 pre-step **不再 arm**，所以 armedAt 仍是 T1（不会被刷新成 T3）。
  const spokeAt = state.armedAt;
  assert.equal(spokeAt, T1, '★ armedAt 不许被后面的 pre-step 推进');
  assert.equal(
    judgeAckGate({ tool: 'pwsh', spokeThisTurn: spokeAt > 0, acked: state.ackedAt >= spokeAt, blockedThisTurn: ackGateBlockedThisTurn(state) }),
    null,
    '★★ 真机 14:29 这里被拒 —— 现在必须放行（对账在发话之后）',
  );
});

test('★★ M1 死锁回归③：arm(T1) → 被拦(T2) → 同轮再调(T3) 必须放行（每轮最多拦一次）', () => {
  const T1 = 1_700_000_001_000;
  const T2 = 1_700_000_002_000;
  const state = ackGateTimesFrom([
    { kind: 'ack-gate-armed', at: T1, goalId: 's' },
    { kind: 'ack-gate-blocked', at: T2, goalId: 's', from: 'pwsh' },
  ]);
  assert.equal(ackGateBlockedThisTurn(state), true, '★ 本轮已经拦过一次');
  assert.equal(
    judgeAckGate({ tool: 'pwsh', spokeThisTurn: true, acked: false, blockedThisTurn: ackGateBlockedThisTurn(state) }),
    null,
    '★★ 拦过一次就放行 —— 绝不允许「只能调对账类工具」的死锁',
  );
  // 反证：**没拦过**的那一轮 → 会提醒，而且**会拦**（闸是真闸）。
  const fresh = ackGateTimesFrom([{ kind: 'ack-gate-armed', at: T1, goalId: 's' }]);
  assert.equal(ackGateBlockedThisTurn(fresh), false);
  assert.equal(
    ackGateWouldRemind({ tool: 'pwsh', spokeThisTurn: true, acked: false, blockedThisTurn: ackGateBlockedThisTurn(fresh) }),
    false,
    '★ t2：不再提醒',
  );
  assert.equal(
    judgeAckGate({ tool: 'pwsh', spokeThisTurn: true, acked: false, blockedThisTurn: false }),
    null,
    '★★ t2：不再拦',
  );
  // 反证：上一轮拦过、这一轮没拦 → 不算「本轮拦过」。
  const lastTurnOnly = ackGateTimesFrom([
    { kind: 'ack-gate-blocked', at: T1 - 5_000, goalId: 's' },
    { kind: 'ack-gate-armed', at: T1, goalId: 's' },
  ]);
  assert.equal(ackGateBlockedThisTurn(lastTurnOnly), false, '★ blockedAt 早于 armedAt → 属于上一轮');
});

// ── ⑩ M1-FIX2：宿主注入的续跑消息**不算**「用户发话」（2026-11-09 15:0x 真机）────
//
// 真机证据（session-4054790d，账本原文顺序）：ack → ack-gate-acked（goal_debts）
//   → ack-gate-armed（「用户发话，本轮待对账」，**其实是宿主注入的 goal 续跑**）
//   → ack-gate-blocked（拦下 pwsh）→ 下一轮 **又** arm → …
// 结论：goal 会话每轮注入的 `<goal_round> Objective: …` 也被当成「用户发话」，
//   于是每个模型步都要重新对账，等于完全不能用。修法：只认真人发话。

test('★★ M1-FIX2 三层判定：宿主注入的续跑消息被认出来（不是真人发话）', () => {
  // ③ 标记层：文本以尖括号标签开头（真人不这么打字）。
  const goalRound = { role: 'user', text: '<goal_round> Objective: 修 A4 的勾选 bug' };
  assert.equal(isHarnessInjectedMessage(goalRound), true, '★ <goal_round> 是宿主注入');
  assert.equal(isHumanUserMessage(goalRound), false);
  // parts / content 数组形状同样要认。
  const byParts = { role: 'user', content: [{ type: 'text', text: '<continuum_resume>' }] };
  assert.equal(isHarnessInjectedMessage(byParts), true, '★ content 数组里的文本也要看');
  assert.equal(messageTextOf(byParts), '<continuum_resume>');
  // ① 结构层：来源标记（不赌字段名，source / origin / meta 都看）。
  assert.equal(isHarnessInjectedMessage({ role: 'user', source: { kind: 'goal-round' } }), true);
  assert.equal(isHarnessInjectedMessage({ role: 'user', origin: 'harness' }), true);
  assert.equal(isHarnessInjectedMessage({ role: 'user', meta: { plugin: 'dsh-goal-contract' } }), true);
  // ② 布尔层：显式标记。
  assert.equal(isHarnessInjectedMessage({ role: 'user', injected: true }), true);
  assert.equal(isHarnessInjectedMessage({ role: 'user', synthetic: true }), true);
  // 非 user 消息一律不算「真人发话」，但也不是「注入」。
  assert.equal(isHarnessInjectedMessage({ role: 'assistant', text: '<goal_round>' }), false);
  assert.equal(isHumanUserMessage({ role: 'assistant', text: '好的' }), false);
  assert.ok(HARNESS_INJECTED_MARKERS.includes('<goal'), '★ 标记表里要有真机见到的那个前缀（<goal 已覆盖 <goal_round）');
});

test('★★ M1-FIX2 反证：真人打的话仍然算人发（闸不能被修没）', () => {
  const human = humanMessage('帮我修一下勾选丢的问题');
  assert.equal(isHarnessInjectedMessage(human), false);
  assert.equal(isHumanUserMessage(human), true, '★ source.kind === \'user\' → 真人');
  // 换 author 字段的版本也要认（source 仍然要在）。
  assert.equal(isHumanUserMessage({ author: 'user', source: { kind: 'user' }, text: '跑个测试' }), true);
});

test('★★★ M1-FIX3 真机回归：子代理完成通知（role=user 但 source 非 user）**不算真人发话**', () => {
  // 真机样本（2026-11-09 15:15，ackgate-samples.jsonl 第 1 行）：
  //   fields ["content","source","role","id"], role "user",
  //   text "Background subagent 86eb370e-… fin…"  ← 子代理完成通知，被当成用户发话 → 每轮 arm → 锁死
  const subagentNotice = notHumanMessage(
    'Background subagent 86eb370e-50f6-4b1a-b01a-f346e29190ee finished',
    'subagent',
    { id: 'm-sub' },
  );
  assert.equal(isHumanUserMessage(subagentNotice), false, '★★ role=user 但 source.kind=subagent → 不算真人');
  assert.equal(userTurnMark([subagentNotice]), '', '★★ 算不出标识 ⇒ 不 arm（本次真机 bug 的回归）');
  // 其它非真人来源：目标轮续跑 / 续接 / 系统提示 / 工具。
  for (const kind of ['goal-round', 'continuum-resume', 'model', 'tool', 'system-prompt', 'anything-else']) {
    const message = notHumanMessage('任意文本', kind);
    assert.equal(isHumanUserMessage(message), false, `★ source.kind=${kind} 不算真人`);
  }
  assert.equal(userTurnMark([notHumanMessage('目标轮续跑', 'goal-round')]), '');
  // ② 组织者：**没有 source 字段的老形态**也不当真人（缺证据 ≠ 真人）。
  assert.equal(isHumanUserMessage({ role: 'user', text: '老格式消息' }), false, '★ 缺 source 不默认当真人');
  assert.equal(isHumanUserMessage({ role: 'user', source: {} }), false, '★ source 没有 kind 也不当真人');
  // ③ 真人 + 注入标记（第二道保险仍然生效）。
  assert.equal(isHumanUserMessage({ role: 'user', source: { kind: 'user' }, injected: true }), false);
});

test('★★ M1-FIX2：goal 轮**不 arm**（注入消息算不出弧次标识）', () => {
  const step1 = [
    { role: 'user', text: '<goal_round> Objective: 修 A4' },
  ];
  const step2 = [
    { role: 'user', text: '<goal_round> Objective: 修 A4' },
    { role: 'assistant', text: '好' },
  ];
  assert.equal(userTurnMark(step1), '', '★★ goal 轮不算真人发话 → 标识为空 → 不 arm（真机 15:0x 就是这里 arm 的）');
  assert.equal(userTurnMark(step2), '');
  // 同一轮多步仍然只有一条 arm（标识为空 ⇒ 一次都不 arm）。
  const mixedStep3 = [
    { role: 'user', text: '<goal_round> Objective: 修 A4' },
    { role: 'assistant', text: '好' },
    { role: 'user', text: '<goal_round> Objective: 修 A4（第 2 轮）' },
  ];
  assert.equal(userTurnMark(mixedStep3), '', '★ 多轮续跑也不该 arm');
});

test('★★ M1-FIX2/FIX3 反证（t2）：真人发话 → 算得出标识（会 arm）→ 首调**不再被拒**', () => {
  const humanTurn = [humanMessage('顺便把安检也跑一下')];
  const mark = userTurnMark(humanTurn);
  assert.equal(mark, 'count:1', '★★ 真人发话必须算得出标识（否则闸永远不会触发）');
  const T1 = 1_700_000_001_000;
  const state = ackGateTimesFrom([{ kind: 'ack-gate-armed', at: T1, goalId: 's' }]);
  const reminder = ackGateWouldRemind({
    tool: 'pwsh',
    spokeThisTurn: state.armedAt > 0,
    acked: state.ackedAt >= state.armedAt,
    blockedThisTurn: ackGateBlockedThisTurn(state),
  });
  assert.equal(reminder, false, '★★ t2：真人发话后第一个写工具也不再提醒');
  const denied = judgeAckGate({
    tool: 'pwsh',
    spokeThisTurn: state.armedAt > 0,
    acked: state.ackedAt >= state.armedAt,
    blockedThisTurn: ackGateBlockedThisTurn(state),
  });
  assert.equal(denied, null, '★★ t2：真人发话后第一个写工具**不再被拒** —— 对账闸已移除');
});

test('★★★ M1-FIX3 反证：非真人消息（source.kind≠user）→ 不 arm、写工具**放行**', () => {
  // 真机 bug 的形态：role=user 的子代理完成通知曾被当成发话 → arm → 拦。
  const turn = [notHumanMessage('Background subagent 86eb370e finished', 'subagent')];
  assert.equal(userTurnMark(turn), '', '★★ 不算真人 → 没标识 → 不 arm');
  // 没 arm 时账本里没有 armedAt，判定链路根本不该触发。
  const state = ackGateTimesFrom([]);
  assert.equal(state.armedAt, 0);
  assert.equal(
    ackGateWouldRemind({ tool: 'pwsh', spokeThisTurn: state.armedAt > 0, acked: true, blockedThisTurn: false }),
    false,
    '★ 没发话 → 不提醒',
  );
  assert.equal(
    judgeAckGate({ tool: 'pwsh', spokeThisTurn: state.armedAt > 0, acked: true, blockedThisTurn: false }),
    null,
    '★★ 没发话 → 放行（子代理通知不许再锁死会话）',
  );
});

// ── ⑫ 白名单口径（用户硬要求）：「认得出才算」= 默认拒绝 ────────────────────
//
// 用户原话：「必须是只有真人，任何插件或者目标自动触发的都不算」。
// 判定只有一条：`message.source` 是对象 **且** `source.kind === 'user'` 才是真人；
// 其它一切（其它官方 kind、陌生 kind、没有 source、source 不是对象）**默认不认**。
// 宁可少提醒一次，也不许因为一条陌生来源的通知把会话锁死。

test('★★★ 白名单口径 6 条（正反成对，逐条点名）', () => {
  // ① 真人：source 是对象且 kind === 'user'。
  assert.equal(isHumanUserMessage({ role: 'user', source: { kind: 'user' } }), true, '① source.kind=user → 真人');
  // ② 真机 bug 原型：子代理完成通知（role=user，source 非 user）。
  const subagentNotice = {
    role: 'user',
    source: { kind: 'subagent' },
    content: [{
      type: 'text',
      text: 'Background subagent 86eb370e-50f6-4b1a-b01a-f346e29190ee finished and will do no further work',
    }],
  };
  assert.equal(isHumanUserMessage(subagentNotice), false, '② 子代理完成通知 → 不是真人（本次 bug 的原型）');
  // ③ 目标轮续跑（即便文本不像 <goal_round>，只要 source 不是 user 就不算）。
  assert.equal(isHumanUserMessage({ role: 'user', source: { kind: 'goal-round' } }), false, '③ goal-round → 不是真人');
  // ④ 完全没有 source → 默认拒绝。
  assert.equal(isHumanUserMessage({ role: 'user' }), false, '④ 没有 source → 不是真人（默认拒绝）');
  // ⑤ source 是字符串不是对象 → 默认拒绝。
  assert.equal(isHumanUserMessage({ role: 'user', source: 'user' }), false, '⑤ source 是字符串 → 不是真人');
  // 官方 MessageSourceMap 其余三种 + 未来陌生值 + 空对象，一律不算。
  for (const kind of ['model', 'tool', 'system-prompt', 'brand-new-source', '']) {
    assert.equal(isHumanUserMessage({ role: 'user', source: { kind } }), false, `⑥ source.kind=${JSON.stringify(kind)} → 不是真人`);
  }
  assert.equal(isHumanUserMessage({ role: 'user', source: {} }), false, '⑥ source 没有 kind → 不是真人');
  assert.equal(isHumanUserMessage({ role: 'assistant', source: { kind: 'user' } }), false, '⑥ 非 user 角色一律不算');
});

test('★★★ 白名单口径：真机原型消息在 userTurnMark 上也得「不 arm」', () => {
  const subagentNotice = notHumanMessage(
    'Background subagent 86eb370e-50f6-4b1a-b01a-f346e29190ee finished and will do no further work',
    'subagent',
  );
  assert.equal(userTurnMark([subagentNotice]), '', '② 子代理通知 → 标识为空 → 不 arm');
  assert.equal(userTurnMark([{ role: 'user' }]), '', '④ 没有 source → 不 arm（默认拒绝）');
  assert.equal(userTurnMark([{ role: 'user', source: 'user' }]), '', '⑤ source 是字符串 → 不 arm');
  assert.equal(userTurnMark([humanMessage('真人发话')]), 'count:1', '① 真人才算得出标识（会 arm）');
});
//
// ★ 这条是本轮降级的**验收核心**：走 `apply()` 的真实 pre-step / pre-execute，
//   确认「未对账调写工具 → 放行」且「账本仍多一条 ack-gate-blocked」，
//   同时 `<stateDir>/ackgate-samples.jsonl` 落了一行真实消息结构。

test('★★ t2（真实链路）：未对账调写工具 → 放行，无拦截留痕，采样仍落盘', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ackgate-'));
  try {
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      inject: (_deps, cb) => cb({
        tools: { register: () => () => {}, guard: () => () => {} },
        effect: () => {},
      }),
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    assert.ok(handlers.has('agent/pre-step'), '★ 要能挂上 pre-step');
    assert.ok(handlers.has('tools/pre-execute'), '★ 要能挂上 pre-execute');

    // ① 真人发话（真实 pre-step：签名是 (ctx, next) → next() 给出 decision）→ arm + 采样。
    const decision = { messages: [humanMessage('帮我改一下勾选的问题', { id: 'm-1' })] };
    await handlers.get('agent/pre-step')(
      { agent: { session: { id: 's-ackgate' } } },
      async () => decision,
    );
    const sampleFile = path.join(dir, 'ackgate-samples.jsonl');
    // ★★★ t143：采样是**异步**写的 —— 读前先等它真落盘（不再「写完马上读」）。
    const samplesRaw = await t143WaitFileContains(sampleFile, 's-ackgate');
    assert.ok(fs.existsSync(sampleFile), '★★ 采样文件要落盘（诊断证据来源）');
    const samples = samplesRaw.trim().split(/\r?\n/);
    assert.equal(samples.length, 1, '★ 每轮最多一条采样');
    const sample = JSON.parse(samples[0]);
    assert.equal(sample.sessionId, 's-ackgate');
    assert.equal(sample.messages[0].role, 'user');
    assert.ok(sample.messages[0].fields.includes('role'), '★ 字段名清单要落下来（不知道宿主字段时靠它）');
    assert.equal(sample.messages[0].text, '帮我改一下勾选的问题');
    // ★★ M1-FIX3：source 的实际值也要落盘（kind + 键名清单）。
    assert.equal(sample.messages[0].sourceKind, 'user', '★★ 采样要记下 source.kind 实际值');
    assert.deepEqual(sample.messages[0].sourceKeys, ['kind'], '★ 采样要记下 source 的键名清单');

    // ② 没对账就调写工具 → **放行**（t2：对账闸已移除），账本里也不再有拦截留痕。
    const denyResult = await handlers.get('tools/pre-execute')(
      {
        name: 'write',
        args: { file_path: path.join(dir, 'x.txt') },
        agent: { session: { id: 's-ackgate' } },
      },
      async () => undefined,
    );
    assert.equal(denyResult, undefined, '★★ t2：未对账也放行（对账闸已移除）');

    // ③ 没有拦截 → 账本里也不再有 ack-gate-blocked 留痕。
    const entries = await service.ledger.history('s-ackgate');
    const blocked = entries.filter((entry) => entry.kind === 'ack-gate-blocked');
    assert.equal(blocked.length, 0, '★★ t2：不再有拦截留痕');

    // ④ 子代理完成通知（role=user + source.kind=subagent）→ **不 arm、不拦**（本次真机 bug 的回归）。
    const subagentSession = 's-ackgate-subagent';
    await handlers.get('agent/pre-step')(
      { agent: { session: { id: subagentSession } } },
      async () => ({ messages: [notHumanMessage('Background subagent 86eb370e finished', 'subagent')] }),
    );
    const allowed = await handlers.get('tools/pre-execute')(
      { name: 'write', args: { file_path: path.join(dir, 'y.txt') }, agent: { session: { id: subagentSession } } },
      async () => undefined,
    );
    assert.equal(allowed, undefined, '★★ 子代理通知不算发话 → 写工具必须放行（不许再锁死会话）');
    const subagentEntries = await service.ledger.history(subagentSession);
    assert.equal(
      subagentEntries.filter((entry) => entry.kind === 'ack-gate-armed').length,
      0,
      '★★ 子代理通知绝不能产生 ack-gate-armed（真机 15:15 就是这里 arm 的）',
    );
    // 采样里也要能看到它的 source.kind（以后继续取证用）。
    const allSamples = fs.readFileSync(sampleFile, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.ok(
      allSamples.some((row) => row.messages[0]?.sourceKind === 'subagent'),
      '★ 采样要留下子代理来源的证据',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ───────────────────────────────────────────────────────────────────────────
// ★★ t78：ack 现在带 contractFingerprint / roundIntent —— 这两个字段不许把「对账」搞坏
//
// 对账闸判定的是「有没有一条 ack 记录」，而 t78 往 ack 条目里加了字段。
// 这里钉住三件事：① 契约没有被 ack 冲掉；② 新字段读得回来；③ 修订号不倒退。
// ───────────────────────────────────────────────────────────────────────────
import * as ackLedgerNS from '../src/ledger.js';

test('★★ t78 带指纹的 ack：契约不被冲掉、新字段读得回、修订号不倒退', async () => {
    const ledger = ackLedgerNS.createLedger(ackLedgerNS.memoryLedgerPort());
    const goalId = 's78-ack-gate';
    await ledger.append({
        kind: 'declare', goalId, revision: 1, at: Date.now(), reason: '立契约',
        to: { objective: '目标X', acceptance: ['验收1'], allow: [], deny: [] },
    });
    const contract = await ledger.read(goalId);
    assert.ok(contract, '契约要能读到');
    const fingerprint = ackLedgerNS.contractFingerprint(contract);

    const revisionBefore = await ledger.currentRevision(goalId);
    await ledger.append({
        kind: 'ack', goalId, revision: revisionBefore, at: Date.now(),
        from: contract, to: contract, reason: '本轮做的是验收第 1 条',
        by: 'model', contractFingerprint: fingerprint, roundIntent: '先修账本并发写',
    });

    // ① ack 之后契约还在（ack 不许把契约写成空）。
    const after = await ledger.read(goalId);
    assert.equal(after?.objective, '目标X', '★ ack 不许冲掉契约');
    // ② 新字段读得回来。
    const ack = (await ledger.history(goalId, 10)).filter((item) => item.kind === 'ack').pop();
    assert.equal(ack.contractFingerprint, fingerprint, '★ 指纹要落盘');
    assert.equal(ack.roundIntent, '先修账本并发写', '★ round intent 要落盘');
    // ③ 修订号不倒退。
    assert.equal(await ledger.currentRevision(goalId), revisionBefore, '★ ack 不占修订号');
});