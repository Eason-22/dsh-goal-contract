/**
 * 「待答问题的答案写回」这条链的用例（t5）。
 *
 * ★ 覆盖三段：
 *   ① buildAnswerMessage 的**形状**：id 非空 / role / source.kind / 正文里
 *      **原问题原文逐字出现** + 用户的回答出现 + 结尾那句「没答的别再问」。
 *   ② deliverAnswer 的**三条失败路径**：agent 取不到 / 那条不在待答清单 / steer 抛错
 *      —— 都要回**中文**错误，且**绝不把异常抛穿**。
 *   ③ 状态路由那个 op 的**校验**：缺 sessionId / 缺 callId / answers 不是数组 /
 *      某条缺 id → 400 + 中文原因，**回调一次都不许被调**（不许偷偷 steer）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANSWER_ERROR_NO_SESSION,
  ANSWER_ERROR_NOT_PENDING,
  ANSWER_ERROR_SEND_FAILED,
  ANSWER_SOURCE_KIND,
  buildAnswerMessage,
  deliverAnswer,
} from '../src/answer-steer.js';
import {
  ANSWER_CHANNEL_MISSING_ERROR,
  GOAL_ASK_ANSWER_OP,
  STATE_ROUTE_PATH,
  createStateRouteHandler,
} from '../src/state-route.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { registerStateRoute } from '../src/state-route.js';

const QUESTIONS = [
  { id: 'q1', question: '发布用哪个 dist-tag？', detail: '发布前必须定下来' },
  { id: 'q2', question: '要不要加一个附录？' },
];

// ── ① buildAnswerMessage 的形状 ─────────────────────────────────────────────

test('★ buildAnswerMessage：形状对（id 非空 / role / source 三件套）', () => {
  const message = buildAnswerMessage({
    callId: 'call-1',
    questions: QUESTIONS,
    answers: [{ id: 'q1', selected: ['beta'], custom: '先小范围试' }],
  });
  assert.ok(typeof message.id === 'string' && message.id.trim() !== '', '★ id 必须是非空字符串（缺 id 会让会话被判 corrupt）');
  assert.equal(message.role, 'user', '★ 必须是 user 角色的消息');
  assert.equal(message.source.kind, 'goal-question-reply', '★ 来源标记是本插件自己那一份（官方用 user-question-reply）');
  assert.equal(message.source.kind, ANSWER_SOURCE_KIND, '★ 常量与实际值必须一致');
  assert.equal(message.source.callId, 'call-1', '★ callId 要回写进 source（投影靠它把那条标成「已答」）');
  assert.equal(message.source.outcome, 'answered', '★ outcome 必须是 answered');
  assert.equal(Array.isArray(message.content), true, '★ content 必须是数组');
  assert.equal(message.content[0].type, 'text', '★ 第一块必须是 text');
  assert.equal(typeof message.content[0].text, 'string', '★ 正文必须是字符串');
});

test('★★ buildAnswerMessage：正文里**原问题原文逐字出现**，用户的回答也出现', () => {
  const message = buildAnswerMessage({
    callId: 'call-1',
    questions: QUESTIONS,
    answers: [{ id: 'q1', selected: ['beta'], custom: '先小范围试' }],
  });
  const text = message.content[0].text;
  assert.ok(text.includes('发布用哪个 dist-tag？'), '★ 原问题原文必须逐字出现');
  assert.ok(text.includes('要不要加一个附录？'), '★ 没答的那条原问题也要在（模型要能对上号）');
  assert.ok(text.includes('发布前必须定下来'), '★ 说明（detail）也要带上');
  assert.ok(text.includes('beta'), '★ 用户选的选项必须出现');
  assert.ok(text.includes('先小范围试'), '★ 用户自己写的那段必须出现');
  assert.match(text, /之前那个提问/, '★ 要说清这是「对之前那个提问的回答」（不然模型会当成新问题）');
  assert.match(text, /不要再问/, '★ 结尾要说明没答的题不要再问');
});

test('★★ buildAnswerMessage：没答的题**明说没答**（不许编一个答案出来）', () => {
  const message = buildAnswerMessage({
    callId: 'call-1',
    questions: QUESTIONS,
    answers: [{ id: 'q1', selected: ['beta'] }],
  });
  const text = message.content[0].text;
  assert.ok(text.includes('发布用哪个 dist-tag？'), '★ 答过的那条要有');
  assert.match(text, /用户没有回答/, '★ 没答的那条要明说没回答');
});

test('★ buildAnswerMessage：脏输入不崩（缺 questions / 缺 answers）', () => {
  const message = buildAnswerMessage({ callId: 'call-1' });
  assert.ok(typeof message.id === 'string' && message.id.trim() !== '', '★ id 仍然要有');
  assert.equal(typeof message.content[0].text, 'string', '★ 正文仍然是字符串');
  assert.equal(message.source.callId, 'call-1', '★ callId 照样回写');
  const empty = buildAnswerMessage();
  assert.ok(typeof empty.id === 'string' && empty.id.trim() !== '', '★ 全空也不能没有 id');
});

// ── ② deliverAnswer 的三条失败路径 ─────────────────────────────────────────

test('★★ deliverAnswer：agent 取不到 → 回中文错误，**不抛**', () => {
  const outcome = deliverAnswer({
    agent: null,
    pending: [{ callId: 'call-1', status: 'pending', questions: QUESTIONS }],
    callId: 'call-1',
    answers: [{ id: 'q1', selected: ['beta'] }],
  });
  assert.equal(outcome.ok, false, '★ 取不到 agent 就不许成功');
  assert.equal(outcome.error, ANSWER_ERROR_NO_SESSION, '★ 必须是那句中文');
  assert.match(String(outcome.error), /会话/, '★ 错误要能让人看懂');
});

test('★★ deliverAnswer：agent 没有 steer → 回中文错误，**不抛**', () => {
  const outcome = deliverAnswer({
    agent: {},
    pending: [{ callId: 'call-1', status: 'pending', questions: QUESTIONS }],
    callId: 'call-1',
    answers: [{ id: 'q1', selected: ['beta'] }],
  });
  assert.equal(outcome.ok, false, '★ 没有 steer 就不许成功');
  assert.equal(outcome.error, ANSWER_ERROR_NO_SESSION, '★ 必须是那句中文');
});

test('★★ deliverAnswer：那条不在待答清单里 → 回中文错误（404），**不 steer**', () => {
  let steered = 0;
  const outcome = deliverAnswer({
    agent: { steer() { steered += 1; } },
    pending: [{ callId: 'call-2', status: 'pending', questions: QUESTIONS }],
    callId: 'call-1',
    answers: [{ id: 'q1', selected: ['beta'] }],
  });
  assert.equal(outcome.ok, false, '★ 对不上就不许成功');
  assert.equal(outcome.error, ANSWER_ERROR_NOT_PENDING, '★ 必须是那句中文');
  assert.equal(outcome.status, 404, '★ 这条是 404（那条问题已经不在清单里）');
  assert.equal(steered, 0, '★★ 一次都不许 steer');
});

test('★★ deliverAnswer：已经答过（status=answered）的那条 → 不许再送一次', () => {
  let steered = 0;
  const outcome = deliverAnswer({
    agent: { steer() { steered += 1; } },
    pending: [{ callId: 'call-1', status: 'answered', questions: QUESTIONS }],
    callId: 'call-1',
    answers: [{ id: 'q1', selected: ['beta'] }],
  });
  assert.equal(outcome.ok, false, '★ 已答的不许再送');
  assert.equal(steered, 0, '★★ 一次都不许 steer');
});

test('★★ deliverAnswer：steer 抛错 → 回中文错误，**异常不许穿出来**', () => {
  const outcome = deliverAnswer({
    agent: { steer() { throw new Error('宿主说不行'); } },
    pending: [{ callId: 'call-1', status: 'pending', questions: QUESTIONS }],
    callId: 'call-1',
    answers: [{ id: 'q1', selected: ['beta'] }],
  });
  assert.equal(outcome.ok, false, '★ 送失败就不许算成功');
  assert.ok(String(outcome.error).startsWith(ANSWER_ERROR_SEND_FAILED), '★ 错误要带那句前缀');
  assert.ok(String(outcome.error).includes('宿主说不行'), '★ 原因要带进去（不然用户不知道出了什么事）');
});

test('★★ deliverAnswer：一切正常 → 真的 steer 了，消息形状对', () => {
  const sent = [];
  const outcome = deliverAnswer({
    agent: { steer(message) { sent.push(message); } },
    pending: [{ callId: 'call-1', status: 'pending', questions: QUESTIONS }],
    callId: 'call-1',
    answers: [{ id: 'q1', selected: ['beta'], custom: '先小范围试' }],
  });
  assert.equal(outcome.ok, true, '★ 正常路径必须成功');
  assert.equal(sent.length, 1, '★ steer 恰好被调一次');
  assert.ok(typeof sent[0].id === 'string' && sent[0].id.trim() !== '', '★ 送出去的消息必须带非空 id');
  assert.equal(sent[0].role, 'user', '★ 送出去的是 user 消息');
  assert.equal(sent[0].source.kind, 'goal-question-reply', '★ 来源标记要能让投影认出这是答复');
  assert.equal(sent[0].source.callId, 'call-1', '★ callId 要带上');
  assert.ok(sent[0].content[0].text.includes('发布用哪个 dist-tag？'), '★ 原问题要在正文里');
});

// ── ③ 状态路由那个 op 的校验 ───────────────────────────────────────────────

test('★★ 路由：op 名与常量一致（面板与服务端必须逐字相同）', () => {
  assert.equal(GOAL_ASK_ANSWER_OP, 'goal-ask-answer', '★ op 名就是 goal-ask-answer');
});

test('★★ 路由：答案写回 → 200 {ok:true}，回调收到(sessionId, callId, answers)', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const calls = [];
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    answerGoalQuestion: async (...args) => {
      calls.push(args);
      return { ok: true };
    },
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: GOAL_ASK_ANSWER_OP,
      sessionId: 's1',
      callId: 'call-1',
      answers: [{ id: 'q1', selected: ['beta'] }],
    }),
  }, res);
  assert.equal(res.statusCode, 200, `必须成功（实际 body：${text}）`);
  assert.equal(JSON.parse(text).ok, true, '★ 回 ok:true');
  assert.equal(calls.length, 1, '★ 回调恰好被调一次');
  assert.equal(calls[0][0], 's1', '★ 第一个参数是会话 id');
  assert.equal(calls[0][1], 'call-1', '★ 第二个参数是那条提问的 id');
  assert.deepEqual(calls[0][2], [{ id: 'q1', selected: ['beta'] }], '★ 第三个参数是答案');
});

test('★★ 路由：校验不过 → 400 + 中文原因，**回调一次都不许被调**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let called = 0;
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    answerGoalQuestion: async () => {
      called += 1;
      return { ok: true };
    },
  });
  const bad = [
    { label: '缺 sessionId', body: { op: GOAL_ASK_ANSWER_OP, callId: 'call-1', answers: [] } },
    { label: '缺 callId', body: { op: GOAL_ASK_ANSWER_OP, sessionId: 's1', answers: [] } },
    { label: 'answers 不是数组', body: { op: GOAL_ASK_ANSWER_OP, sessionId: 's1', callId: 'call-1', answers: 'nope' } },
    { label: 'answers 缺字段', body: { op: GOAL_ASK_ANSWER_OP, sessionId: 's1', callId: 'call-1' } },
    { label: '某条答案缺 id', body: { op: GOAL_ASK_ANSWER_OP, sessionId: 's1', callId: 'call-1', answers: [{ selected: ['beta'] }] } },
  ];
  for (const one of bad) {
    let text = '';
    const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
    await handler({
      method: 'POST',
      url: STATE_ROUTE_PATH,
      headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
      body: JSON.stringify(one.body),
    }, res);
    assert.equal(res.statusCode, 400, `★ ${one.label} 必须被 400 拒`);
    const parsed = JSON.parse(text);
    assert.equal(parsed.ok, false, `★ ${one.label} 必须回 ok:false`);
    assert.ok(typeof parsed.error === 'string' && parsed.error.trim() !== '', `★ ${one.label} 必须给一句中文原因`);
    assert.equal(called, 0, `★★ ${one.label} 时回调一次都不许被调（不许偷偷 steer）`);
  }
});

test('★★ 路由：回调没接上 → 400 + 「答案通道没接上」（**不许静默成功**）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: GOAL_ASK_ANSWER_OP,
      sessionId: 's1',
      callId: 'call-1',
      answers: [{ id: 'q1', selected: ['beta'] }],
    }),
  }, res);
  assert.equal(res.statusCode, 400, '★ 没接上必须被拒');
  const parsed = JSON.parse(text);
  assert.equal(parsed.ok, false, '★ 不许静默成功');
  assert.equal(parsed.error, ANSWER_CHANNEL_MISSING_ERROR, '★ 要明说「答案通道没接上」');
});

test('★★ 路由：回调回「不在待答清单里」→ 404 + 那句中文', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    answerGoalQuestion: async () => ({ ok: false, error: ANSWER_ERROR_NOT_PENDING, status: 404 }),
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: GOAL_ASK_ANSWER_OP,
      sessionId: 's1',
      callId: 'call-1',
      answers: [{ id: 'q1', selected: ['beta'] }],
    }),
  }, res);
  assert.equal(res.statusCode, 404, '★ 这条是 404');
  assert.equal(JSON.parse(text).error, ANSWER_ERROR_NOT_PENDING, '★ 要带那句中文');
});

test('★★ 路由：回调抛错 → 400 + 中文，**异常不许打穿路由**', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const handler = createStateRouteHandler({
    ledger,
    isKnownSession: () => true,
    answerGoalQuestion: async () => { throw new Error('炸了'); },
  });
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await handler({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: GOAL_ASK_ANSWER_OP,
      sessionId: 's1',
      callId: 'call-1',
      answers: [{ id: 'q1', selected: ['beta'] }],
    }),
  }, res);
  assert.equal(res.statusCode, 400, '★ 抛错必须被接住');
  const parsed = JSON.parse(text);
  assert.equal(parsed.ok, false, '★ 不许算成功');
  assert.ok(String(parsed.error).includes('炸了'), '★ 原因要带进去');
});

test('★★ registerStateRoute 真的把答案回调**转发**下去了（不转发 = 面板点了没反应）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  let captured = null;
  // 假宿主：inject(['webServer']) 时把注册进来的 handler 截下来。
  const ctx = {
    inject(deps, callback) {
      callback({
        webServer: {
          register(def) {
            captured = def.handler;
            return () => {};
          },
        },
      });
    },
  };
  const calls = [];
  registerStateRoute(ctx, {
    ledger,
    isKnownSession: () => true,
    answerGoalQuestion: async (...args) => {
      calls.push(args);
      return { ok: true };
    },
  });
  assert.ok(typeof captured === 'function', '★ 路由 handler 必须被注册上去');
  // ★ 走**注册上去的那个** handler（不是另建一个）——
  //   这样测的才是「registerStateRoute 有没有把回调转发给 createStateRouteHandler」。
  let text = '';
  const res = { statusCode: 0, setHeader() {}, end(value) { text = value; return this; } };
  await captured({
    method: 'POST',
    url: STATE_ROUTE_PATH,
    headers: { host: '127.0.0.1:50308', origin: 'http://127.0.0.1:50308' },
    body: JSON.stringify({
      op: GOAL_ASK_ANSWER_OP,
      sessionId: 's1',
      callId: 'call-1',
      answers: [{ id: 'q1', selected: ['beta'] }],
    }),
  }, res);
  assert.equal(res.statusCode, 200, `必须成功（实际 body：${text}）`);
  assert.equal(JSON.parse(text).ok, true, '★ 回 ok:true');
  assert.equal(calls.length, 1, '★★ 回调必须被调到一次（转发断了就是 0 次）');
  assert.equal(calls[0][0], 's1', '★ 回调收到会话 id');
  assert.equal(calls[0][1], 'call-1', '★ 回调收到那条提问的 id');
});
