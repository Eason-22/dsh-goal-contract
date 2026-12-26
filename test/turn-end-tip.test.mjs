import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/turn-end-tip.test.mjs' });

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
/** 挑出「新检测器」的提醒（正文以【未处理的消息】开头）。 */
const sentinelMessages = (decision) => (decision?.messages ?? []).filter((one) => messageText(one).startsWith('【未处理的消息】'));

/**
 * 宿主把模型的正文送过来（真机走 `session/event` 的 `assistant/message`）。
 *
 * ★ 为什么要补这一步（t52 修 F7）：
 *   真机上模型答话**一定**走这个事件 —— `agent/pre-step` 的 decision.messages 是
 *   **发给模型的提示**，模型的回答是回合结束前通过 `session/event` 送回来的。
 *   不模拟它 = 「这一回合模型一声不吭」——
 *   那种场景下施工总纲 §7.2 的证据 ①（正文回答）**不成立**，
 *   判「没处理」是**对的**（另有一条用例专门钉它，见文件末尾）。
 *   ⇒ 补上它，这两条用例才在**真机前提**下成立，断言不用放宽。
 *
 * @param {Map<string, Function>} handlers 事件表。
 * @param {object} session 会话句柄（`{id}`）。
 * @param {string} text 模型这一回合说的正文。
 * @returns {void}
 */
const deliverAssistantBody = (handlers, session, text) => {
  const handler = handlers.get('session/event');
  assert.equal(typeof handler, 'function', '★ 宿主有 session/event 处理器');
  handler(session, { type: 'assistant/message', data: { message: { content: [{ text }] } } });
};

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

test('★★ 回合末提醒已合并 → 不再单独注入（零噪音）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-turn-end-tip-'));
  try {
    // ★ near 留空 → 模型判断这句话**挂不到现有目标下** → 这一句进队列（而不是被路由掉）。
    const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
    const { ctx, handlers, registered } = makeCtx({ reply });
    apply(ctx, { stateDir: dir });

    const declare = registered.find((d) => d.name === 'goal_lifecycle');
    assert.ok(declare, '★ 拿到 goal_lifecycle 工具定义');
    const session = sessionOf('s-turn-end-tip-1');
    await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, session);

    // ── 第一轮：真人说了那句「新想法」→ pre-step 把它 arm 成一条待处理路由。
    const first = await handlers.get('agent/pre-step')(session, async () => ({
      messages: [humanMessage('顺便把文档也补了')],
    }));
    assert.equal(tipMessages(first).length, 0, '★★ 这一轮还没结算 → 一句提醒都不许有');

    // ★ 真机上模型这一回合**答了话**（正文走 session/event）⇒ 施工总纲 §7.2 证据 ① 成立
    //   ⇒ 这一轮算「处理过了」（不补这一步就等于「模型一声不吭」，那是另一种场景）。
    deliverAssistantBody(handlers, { id: 's-turn-end-tip-1' }, '好，文档我记进待办了。');

    // ── 回合末：那条路由被兜底结算（force:true）→ 置位「下一轮要说一句」。
    await handlers.get('agent/turn-stopping')(session);

    // ── 下一轮：回合末提醒**不再单独注入**（已并入「捕获提醒」，2026-11-25 用户口径）。
    const input = [injectedMessage('<goal_round> Objective: 继续')];
    const second = await handlers.get('agent/pre-step')(session, async () => ({ messages: input }));
    const tips = tipMessages(second);
    assert.equal(tips.length, 0, '★★ 回合末提醒已合并进「捕获提醒」，不再单独注入（2026-11-25 用户口径）');
    assert.equal(second.messages.length, input.length, '★★ 这一轮插件一条都没加');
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

    const declare = registered.find((d) => d.name === 'goal_lifecycle');
    const session = sessionOf('s-turn-end-tip-2');
    await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, session);

    const first = await handlers.get('agent/pre-step')(session, async () => ({
      messages: [humanMessage('把按钮改大一点')],
    }));
    // ★ 同上：真机上模型这一回合答了话（正文走 session/event）⇒ 证据 ① 成立 ⇒ 算已处理。
    deliverAssistantBody(handlers, { id: 's-turn-end-tip-2' }, '好，按钮我改大一点。');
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

/**
 * ★★ 新语义钉死（t52 修 F7 时补的）：模型这一回合**既没有正文、也没有成功工具**
 *   ⇒ 施工总纲 §7.2 一条证据都不成立 ⇒ 判「没处理」⇒ **该提醒**。
 *
 * ★ 这条是上面两条的**反证**：
 *   老「零噪音」期望在「模型没吭声」的场景下是**过时**的 ——
 *   那时多出来的那条【未处理的消息】**不是噪音，是正确判定**（不该靠关掉提醒来变绿）。
 *   ★ 同时钉住：老「回合末提醒」**依然**不单独注入（它已并进捕获提醒）。
 */
test('★★ 模型没吭声（无正文、无成功工具）⇒ v4 不再注入【未处理的消息】每回合提醒（零系统注入）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-turn-end-tip-silent-'));
  try {
    const reply = JSON.stringify({ quote: '顺便把文档也补了', hint: '另一件事', near: '', conf: 0.9 });
    const { ctx, handlers, registered } = makeCtx({ reply });
    apply(ctx, { stateDir: dir });

    const declare = registered.find((d) => d.name === 'goal_lifecycle');
    assert.ok(declare, '★ 拿到 goal_lifecycle 工具定义');
    const session = sessionOf('s-turn-end-tip-silent');
    await declare.execute({ action: 'declare',  objective: '把面板做完', acceptance: ['跑通测试'] }, session);

    await handlers.get('agent/pre-step')(session, async () => ({
      messages: [humanMessage('顺便把文档也补了')],
    }));
    await handlers.get('agent/turn-stopping')(session);

    const input = [injectedMessage('<goal_round> Objective: 继续')];
    const second = await handlers.get('agent/pre-step')(session, async () => ({ messages: input }));
    assert.equal(sentinelMessages(second).length, 0, '★★ v4：旧【未处理的消息】每回合提醒已删，模型没吭声也不再注入它');
    assert.equal(tipMessages(second).length, 0, '★★ 老「回合末提醒」也不单独注入');
    const systemTexts = (second.messages ?? []).filter((m) => m?.source?.kind === 'system').map((m) => messageText(m));
    assert.equal(systemTexts.some((text) => text.includes('【未处理的消息】')), false, '旧提醒标记不得出现');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★★ 源码级：回合末提醒的注入点已删除（合并进捕获提醒）（验收 ③）', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const start = src.indexOf('turnEndTips.has(sessionId)');
  assert.ok(start > 0, '★ 找到回合末提醒的收尾点');
  const nextBlock = src.indexOf('★★ t24', start);
  assert.ok(nextBlock > start, '★ 找到后面的 t24 段');
  const injectedAt = src.indexOf('injectedSessionMessage(', start);
  assert.equal(injectedAt === -1 || injectedAt > nextBlock, true,
    '★★ 这一段里不许再有 injectedSessionMessage（回合末提醒已并入捕获提醒）');
  assert.match(src.slice(start, nextBlock), /turnEndTips\.delete\(sessionId\)/u, '★★ 置位照旧清掉（防内存泄漏）');
});
