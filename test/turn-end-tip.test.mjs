import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';

/**
 * 「上一轮真的结算了一条新想法 → 下一轮提醒一句」的用例。
 *
 * ★ 为什么要有这一条（用户口径）：回合末把用户那句新想法按 queue 收进队列时，
 *   **模型自己并不知道**这件事发生了 —— 它下一轮照旧汇报，用户以为那句话被丢了。
 *   所以要在**下一轮**补一句提醒：那条新想法已**记入未完结事项**，
 *   主目标完成后**逐项裁决**（能并入里程碑的并入，不能的再建新目标）。
 *
 * ★ 三条硬约束（缺一条就退回）：
 *   ① 只在**真的结算了**的时候才说话 —— 没有路由就不许注入（否则变成每轮噪音）；
 *   ② 注入必须走 `injectedSessionMessage(...)` —— 手写 `{ role: 'user', content }`
 *      没有稳定 id，整段会话会被判 corrupt；
 *   ③ 一次一条、同轮不重复 —— 靠会话态 Map 去重（照 reportFormatMarks 的写法）。
 *
 * ★ 文案口径：≤40 码点、单行、不带「必须 / 否则拒绝 / 不建就」这类威胁词
 *   —— 威胁句式只会让模型敷衍地摆个空句应付。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src', 'index.js');

/** 威胁词（任务单口径）：文案里出现就退回。 */
const THREAT = /必须|否则拒绝|不建就/;
/** 「回合末提醒」的形状：正文里提到「新想法」或「未完结事项」。 */
const TIPISH = /队列|新想法|未完结事项/;
/**
 * ★★ #85：轮末提醒的**新语义**（任务单原话，一字不改）。
 *   不再是「下次汇报时跟用户提一句」的小事 —— 它已经**记入未完结事项**，
 *   主目标完成后**逐项裁决**：能并入里程碑的并入，不能的再建新目标。
 */
const EXPECTED_TIP = '上一轮的新想法已记入未完结事项；主目标完成后逐项裁决——能并入里程碑的并入，不能的再建新目标。';

/** 取一条消息的正文。 */
const messageText = (message) => String(message?.content?.[0]?.text ?? '');

/** 挑出「回合末提醒」那种消息（只认正文形状，不认位置）。 */
const tipMessages = (decision) => (decision?.messages ?? []).filter((one) => TIPISH.test(messageText(one)));

/** 真人说的话。 */
const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
/** 宿主注入的消息（不是真人说话 → 不会触发「首句引导 / 汇报格式」那两条注入）。 */
const injectedMessage = (text) => ({ role: 'user', source: { kind: 'goal-round' }, content: [{ type: 'text', text }] });

/** 会话句柄（插件从 payload.agent.session.id 取会话）。 */
const sessionOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/**
 * 假宿主：带 llm 桩（arm 路由要用模型抽取）+ 工具定义收集。
 * ★ 照 collectors.test.mjs 里那条**已验证**的端到端配方抄的，别自己另发明。
 */
const makeCtx = ({ reply }) => {
  const handlers = new Map();
  const registered = [];
  const logs = [];
  const ctx = {
    logger: {
      info() {},
      warn(m) { logs.push(String(m)); },
      debug(m) { logs.push(String(m)); },
      error(m) { logs.push(String(m)); },
    },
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
  return { ctx, handlers, registered, logs };
};

test('★★ 回合末真结算了新想法 → 下一轮注入**恰好一条**提醒（验收 ①）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-turn-end-tip-'));
  try {
    // ★ near 留空 → 模型判断这句话**挂不到现有目标下** → 这一句进队列（而不是被路由掉）。
    const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
    const { ctx, handlers, registered } = makeCtx({ reply });
    apply(ctx, { stateDir: dir });

    const declare = registered.find((d) => d.name === 'goal_declare');
    assert.ok(declare, '★ 拿到 goal_declare 工具定义');
    const session = sessionOf('s-turn-end-tip-1');
    await declare.execute({ objective: '把面板做完', acceptance: ['跑通测试'] }, session);

    // ── 第一轮：真人说了那句「新想法」→ pre-step 把它 arm 成一条待处理路由。
    const first = await handlers.get('agent/pre-step')(session, async () => ({
      messages: [humanMessage('顺便把文档也补了')],
    }));
    assert.equal(tipMessages(first).length, 0, '★★ 这一轮还没结算 → 一句提醒都不许有');

    // ── 回合末：那条路由被兜底结算（force:true）→ 置位「下一轮要说一句」。
    await handlers.get('agent/turn-stopping')(session);

    // ── 下一轮：模型请求里应当多出**恰好一条**提醒。
    const input = [injectedMessage('<goal_round> Objective: 继续')];
    const second = await handlers.get('agent/pre-step')(session, async () => ({ messages: input }));
    const tips = tipMessages(second);
    assert.equal(tips.length, 1, '★★ 恰好一条提醒（多一条就是噪音，少一条就是没生效）');
    assert.equal(second.messages.length, input.length + 1, '★★ 这一轮只多出那一条');

    const tip = tips[0];
    assert.equal(tip.source?.kind, 'system', '★★ 走 injectedSessionMessage → source.kind=system');
    assert.equal(typeof tip.id, 'string', '★★ 注入消息带稳定 id');
    assert.ok(String(tip.id).length > 0, '★★ id 不许是空串（空了整段会话会被判 corrupt）');

    const text = messageText(tip);
    // ★★ #85：正文必须是**新语义**那一句（逐字相等）——
    //   「记入未完结事项」+「逐项裁决」缺一不可（少了就是回到旧口径）。
    assert.equal(text, EXPECTED_TIP, `★★ 轮末提醒逐字等于新语义文案：${text}`);
    assert.ok([...text].length <= 60, `★ 文案 ≤60 码点（实际 ${[...text].length}）：${text}`);
    assert.equal(text.includes('\n'), false, '★ 单行');
    assert.equal(THREAT.test(text), false, `★ 不带威胁词：${text}`);
    assert.match(text, TIPISH, '★ 正文要提到「新想法」或「未完结事项」');
    // ★★ #85 新语义的三条硬判据（任缺一条就退回旧口径）：
    assert.match(text, /记入未完结事项/u, '★★ 要说清「已记入未完结事项」');
    assert.match(text, /逐项裁决/u, '★★ 要说清「主目标完成后逐项裁决」');
    assert.doesNotMatch(text, /汇报时|提一句/u, '★★ 不许再说「下次汇报时提一句」');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★★ 没有待处理路由 → 下一轮一条都不加（零噪音）（验收 ②）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-turn-end-tip-none-'));
  try {
    // ★ near 命中现有验收条 → 这句话挂得到目标下 → 不会进队列，回合末也没有路由可结算。
    const reply = JSON.stringify({ quote: '把按钮改大一点', hint: '界面细节', near: '跑通测试', conf: 0.9 });
    const { ctx, handlers, registered } = makeCtx({ reply });
    apply(ctx, { stateDir: dir });

    const declare = registered.find((d) => d.name === 'goal_declare');
    const session = sessionOf('s-turn-end-tip-2');
    await declare.execute({ objective: '把面板做完', acceptance: ['跑通测试'] }, session);

    const first = await handlers.get('agent/pre-step')(session, async () => ({
      messages: [humanMessage('把按钮改大一点')],
    }));
    await handlers.get('agent/turn-stopping')(session);

    const input = [injectedMessage('<goal_round> Objective: 继续')];
    const second = await handlers.get('agent/pre-step')(session, async () => ({ messages: input }));
    assert.equal(tipMessages(second).length, 0, '★★ 没有结算 → 零提醒');
    assert.equal(second.messages.length, input.length, '★★ 插件一条都没加（不产生每轮噪音）');
    assert.equal(
      second.messages.length,
      first.messages.length - (first.messages.length - input.length),
      '★ 两轮之间不因为回合末多出任何一条',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★★ 源码级：注入点走 injectedSessionMessage(...)，不手写 role: \'user\'（验收 ③）', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const start = src.indexOf('turnEndTips.has(sessionId)');
  assert.ok(start > 0, '★ 找到回合末提醒的注入点');
  const injectedAt = src.indexOf('injectedSessionMessage(', start);
  assert.ok(injectedAt > start, '★ 注入点里就有 injectedSessionMessage');
  // ★ 切到这段注入块结束（injectedSessionMessage 之后的第一个 }）——不许靠固定字数截断，
  //   那样源码一改格式，断言就会因为「截短了」而误报失败。
  const end = src.indexOf('}', injectedAt);
  assert.ok(end > injectedAt, '★ 找到注入块的结束');
  const snippet = src.slice(start, end + 1);
  assert.match(snippet, /injectedSessionMessage\(/u, '★★ 注入走 injectedSessionMessage（带稳定 id）');
  assert.equal(/role:\s*'user'/u.test(snippet), false, '★★ 不许手写 role: \'user\'（少了 id 会 corrupt 会话）');
  assert.match(snippet, /turnEndTips\.delete\(sessionId\)/u, '★★ 注入即清位（一次一条、同轮不重复）');
});
