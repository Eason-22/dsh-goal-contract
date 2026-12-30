/**
 * 2026-12-19 v4 行为级端到端守卫（t6）—— 走真实 apply() 接线，补齐实现者测试没覆盖的路径：
 *
 *   A. toolFail / loop 阈值沿用 v2 配置（6 / 5）：阈值前不提醒；达阈值后下一模型步只有 v4 软句，
 *      没有 deny / agent.cancel / 异常红条；两条检测器互不连坐、消费一次即止。
 *   B. 空转经真实 turn-stopping → 下一 pre-step 注入：同一连续 idle 段只注入一次；恢复（用户新话 +
 *      模型正文 + 成功工具）后新一段再提醒一次；单独空转（无待答问题/无等待用户信号）不误 disarm、
 *      不 cancel、不写 idle/tool-fail/loop 异常红条；等待用户时的暂停/恢复见 goal-ask-followup-wiring；
 *      soft.idle.enabled=false 时整段不注入。
 *   C. 文本重复：提前句（软提醒）→ 下一 pre-step 注入；硬截断仍是唯一停轮；截断后下一 pre-step 注入
 *      截断后句；soft.textRepeat.enabled=false ⇒ 不注入但硬截断照常；hard.textRepeat.enabled=false ⇒ 不截断。
 *   D. 设置页两组与六事件类已由 injection-v4-settings / injection-v4-index 覆盖（本文件只锚定其白名单来源）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    apply,
    writeStuckOverride,
    ROUND_CONTROL_DEFAULT_CONFIG,
} from '../src/index.js';
import {
    toolFailSoftText,
    loopSoftText,
    idleSoftText,
    textRepeatWarningSoftText,
    textRepeatBrokenSoftText,
} from '../src/round-control-soft.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/injection-v4-behavior.test.mjs' });

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const makeTempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** 起一个真插件（假 ctx 只给最小面；可注入 agents / goals 观测口）。 */
const boot = (stateDir, { agents = null, goals = null } = {}) => {
    const handlers = new Map();
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: (name) => (name === 'agents' ? agents : name === 'goals' ? goals : undefined) },
        get: (name) => (name === 'agents' ? agents : name === 'goals' ? goals : null),
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
            return () => {};
        },
    };
    const service = apply(ctx, { stateDir });
    return { handlers, service };
};

const fire = async (handlers, event, ...args) => {
    const out = [];
    for (const handler of handlers.get(event) ?? []) out.push(await handler(...args));
    return out;
};

const userMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const systemTextsOf = (decision) => (Array.isArray(decision?.messages) ? decision.messages : [])
    .filter((message) => message?.source?.kind === 'system')
    .map((message) => (Array.isArray(message?.content)
        ? message.content.map((part) => String(part?.text ?? '')).join('')
        : String(message?.content ?? '')));
const preStep = async (handlers, sessionId, turn, messages = [], agent = null) => {
    const list = handlers.get('agent/pre-step') ?? [];
    assert.ok(list.length > 0, 'agent/pre-step handler must be registered');
    const payload = { agent: agent ?? { id: sessionId, session: { id: sessionId } }, turn, messages: [], step: 1 };
    return list[0](payload, async () => ({ messages }));
};
const hasExact = (texts, expected) => texts.includes(expected);
const hasAnyStartsWith = (texts, prefix) => texts.some((text) => text.startsWith(prefix));

// ═══════════════════════════════════════════════════════════════════════════
// A. toolFail / loop：阈值沿用 + 只提醒 + 无 deny/cancel/红条
// ═══════════════════════════════════════════════════════════════════════════

test('A1 toolFail（阈值 6）：前 5 次不提醒，第 6 次后下一 pre-step 只给 v4 软句；无 deny/cancel/红条；消费一次', async () => {
    const dir = makeTempDir('dsh-v4-beh-toolfail-');
    try {
        assert.equal(writeStuckOverride(dir, {
            soft: { toolFail: { enabled: true, max: 6 }, loop: { enabled: false } },
        }), true);
        // 旧按类开关残值 round-control:false / repeat-soft:false 不得压住 v4 软提醒。
        fs.writeFileSync(path.join(dir, 'injection-toggles.json'), JSON.stringify({ 'round-control': false, 'repeat-soft': false }), 'utf8');
        const { handlers, service } = boot(dir);
        const sid = 's-beh-toolfail';
        let cancelled = 0;
        const exec = {
            name: 'write',
            args: { file_path: 'C:/tmp/a.txt' },
            agent: { id: sid, session: { id: sid }, cancel: () => { cancelled += 1; } },
        };
        const fail = (n) => ({ content: [{ type: 'text', text: `Error: EACCES: permission denied, open "C:/tmp/a${n}.txt"` }], isError: true });
        // 前 5 次：同一个错（路径归一化后同一个签名）；参数每次不同，不喂 loop（loop 也关着）。
        for (let i = 0; i < 5; i += 1) {
            await fire(handlers, 'tools/post-execute', { ...exec, args: { file_path: `C:/tmp/a${i}.txt` } }, fail(i), async () => undefined);
        }
        const early = await preStep(handlers, sid, 1);
        assert.equal(hasAnyStartsWith(systemTextsOf(early), '【轮次控制 · 软提示】'), false, '第 5 次后还不该有软提醒');

        await fire(handlers, 'tools/post-execute', exec, fail(5), async () => undefined);
        // 第 6 次失败后：pre-execute 不得 deny 轮次控制，agent.cancel 一次都不调。
        const pre = await fire(handlers, 'tools/pre-execute', exec, async () => undefined);
        for (const result of pre) assert.equal(result?.kind === 'deny', false, 'v4 不再有 deny（只提醒）');
        assert.equal(cancelled, 0, 'v4 不再 cancel 回合');

        const out = await preStep(handlers, sid, 2);
        assert.deepEqual(systemTextsOf(out), [toolFailSoftText({ toolName: 'write', count: 6 })], '下一模型步只输出 v4 toolFail 软句');
        assert.match(systemTextsOf(out)[0], /^【轮次控制 · 软提示】/);
        assert.equal(/已拦截|强制打断/.test(systemTextsOf(out)[0]), false, '软句不许说成已拦截');

        const out2 = await preStep(handlers, sid, 3);
        assert.equal(hasAnyStartsWith(systemTextsOf(out2), '【轮次控制 · 软提示】'), false, '软提醒消费一次即止');
        // 没有 tool-fail-interrupted / loop-interrupted / idle-interrupted 红条记录。
        const debts = await service.debts.list(sid);
        for (const gone of ['tool-fail-interrupted', 'loop-interrupted', 'idle-interrupted']) {
            assert.equal(debts.some((one) => String(one?.check ?? '') === gone), false, '不写旧红条：' + gone);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('A2 loop（阈值 5）：4 次相同调用不提醒，第 5 次后下一 pre-step 只给 v4 循环软句；无 cancel/deny；消费一次', async () => {
    const dir = makeTempDir('dsh-v4-beh-loop-');
    try {
        assert.equal(writeStuckOverride(dir, {
            soft: { toolFail: { enabled: false }, loop: { enabled: true, max: 5 } },
        }), true);
        const { handlers } = boot(dir);
        const sid = 's-beh-loop';
        let cancelled = 0;
        const exec = { name: 'read', args: { file_path: 'C:/tmp/same.txt' }, agent: { id: sid, session: { id: sid }, cancel: () => { cancelled += 1; } } };
        const okResult = { content: [{ type: 'text', text: 'same output every time' }], isError: false };
        for (let i = 0; i < 4; i += 1) await fire(handlers, 'tools/post-execute', exec, okResult, async () => undefined);
        const early = await preStep(handlers, sid, 1);
        assert.equal(hasAnyStartsWith(systemTextsOf(early), '【轮次控制 · 软提示】'), false, '4 次相同调用还不够（阈值 5）');

        await fire(handlers, 'tools/post-execute', exec, okResult, async () => undefined);
        const out = await preStep(handlers, sid, 2);
        assert.deepEqual(systemTextsOf(out), [loopSoftText({ toolName: 'read', count: 5 })], '第 5 次后下一模型步只输出 v4 循环软句');
        assert.equal(cancelled, 0, 'loop 只提醒、不取消');
        const pre = await fire(handlers, 'tools/pre-execute', exec, async () => undefined);
        for (const result of pre) assert.equal(result?.kind === 'deny', false, 'loop 不再 deny');
        const out2 = await preStep(handlers, sid, 3);
        assert.equal(hasAnyStartsWith(systemTextsOf(out2), '【轮次控制 · 软提示】'), false, '循环软提醒消费一次即止');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('A3 cua_run_code 内部子调用（宿主真实形状：name=cua + method=scroll；及旧形状 cua.scroll）0 提醒/0 拦截；外层顶层调用重复达阈值只一句 loop 软提醒', async () => {
    const dir = makeTempDir('dsh-v4-beh-cua-');
    try {
        assert.equal(writeStuckOverride(dir, {
            soft: { toolFail: { enabled: true, max: 3 }, loop: { enabled: true, max: 3 } },
        }), true);
        const { handlers } = boot(dir);

        // 场景 1：cua（method=scroll）与旧形状 cua.scroll 的内部子调用同参同果失败 12 次 ⇒ 既不算 toolFail 也不算 loop，一条软提醒都没有。
        const sidInner = 's-beh-cua-inner';
        let innerCancelled = 0;
        const innerAgent = { id: sidInner, session: { id: sidInner }, cancel: () => { innerCancelled += 1; } };
        // ★ 2026-12-19 真机 Web 复现：宿主给 PTC 子调用的工具名是纯 `cua`
        //   （方法名在 arguments.method：scroll / getState / scroll），不是 `cua.scroll`；
        //   两种形状都必须过滤（纯 cua 是实测形状，cua.scroll 是旧兼容形状）。
        const innerExec = { name: 'cua', args: { method: 'scroll', params: { deltaLinesY: -10 } }, agent: innerAgent };
        const innerDottedExec = { name: 'cua.scroll', args: { deltaY: 100 }, agent: innerAgent };
        const innerFail = { content: [{ type: 'text', text: 'Error: inner scroll failed at scroll step' }], isError: true };
        for (let i = 0; i < 12; i += 1) {
            await fire(handlers, 'tools/post-execute', innerExec, innerFail, async () => undefined);
            await fire(handlers, 'tools/post-execute', innerDottedExec, innerFail, async () => undefined);
        }
        assert.equal(
            hasAnyStartsWith(systemTextsOf(await preStep(handlers, sidInner, 1)), '【轮次控制 · 软提示】'),
            false,
            'cua.scroll 内部子调用失败 12 次不得产任何 toolFail/loop 软提醒',
        );
        const innerPre = await fire(handlers, 'tools/pre-execute', innerExec, async () => undefined);
        for (const result of innerPre) assert.equal(result?.kind === 'deny', false, 'cua.scroll 内部子调用不被 deny');
        assert.equal(innerCancelled, 0, 'cua.scroll 内部子调用不 cancel');

        // 场景 2：外层 cua_run_code 同参同果成功 3 次（中间夹着 5 次同参同果 cua.scroll 成功子调用）⇒
        //         只有外层计入 loop；第 3 次外层到达阈值，下一 pre-step 恰好一句 loop 软提醒。
        const sidOuter = 's-beh-cua-outer';
        let outerCancelled = 0;
        const outerAgent = { id: sidOuter, session: { id: sidOuter }, cancel: () => { outerCancelled += 1; } };
        const outerExec = { name: 'cua_run_code', args: { code: 'await cua.scroll({deltaY:100})' }, agent: outerAgent };
        const outerOk = { content: [{ type: 'text', text: 'scrolled ok' }], isError: false };
        const innerOkExec = { name: 'cua', args: { method: 'scroll', params: { deltaLinesY: -10 } }, agent: outerAgent };
        const innerOk = { content: [{ type: 'text', text: 'inner ok' }], isError: false };
        for (let outer = 1; outer <= 3; outer += 1) {
            await fire(handlers, 'tools/post-execute', outerExec, outerOk, async () => undefined);
            for (let k = 0; k < 5; k += 1) {
                await fire(handlers, 'tools/post-execute', innerOkExec, innerOk, async () => undefined);
            }
        }
        const outerPre = await fire(handlers, 'tools/pre-execute', outerExec, async () => undefined);
        for (const result of outerPre) assert.equal(result?.kind === 'deny', false, '外层 cua_run_code 达阈值也不 deny（只提醒）');
        assert.equal(outerCancelled, 0, '外层 cua_run_code 达阈值也不 cancel');
        const decision = await preStep(handlers, sidOuter, 1);
        const softTexts = systemTextsOf(decision).filter((text) => text.startsWith('【轮次控制 · 软提示】'));
        assert.deepEqual(softTexts, [loopSoftText({ toolName: 'cua_run_code', count: 3 })], '外层顶层调用重复达阈值恰好一句 loop 软提醒（子调用不喂 tracker）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// B. 空转：真实接线：一段一次、恢复重置、无等待用户信号时不误停、开关可关
// ═══════════════════════════════════════════════════════════════════════════

test('B1 空转经真实 turn-stopping → 下一 pre-step：一段只提醒一次；恢复后新段再提醒；无待答问题不误停、不 cancel/红条', async () => {
    const dir = makeTempDir('dsh-v4-beh-idle-');
    try {
        let cancelled = 0;
        let disarmed = 0;
        const sid = 's-beh-idle';
        const agent = { id: sid, session: { id: sid }, cancel: () => { cancelled += 1; } };
        const goals = { disarm: () => { disarmed += 1; } };
        const { handlers, service } = boot(dir, { goals });
        const toolResult = async (turn, ok = false) => {
            await fire(handlers, 'tools/result',
                { name: 'ops_grep', args: { pattern: `x${turn}` }, agent },
                { content: ok ? `完成结果 ${turn}` : '同样的报错', isError: !ok });
        };
        const stopping = async (turn) => {
            await fire(handlers, 'agent/turn-stopping', { agent, turn: { id: String(turn) }, messages: [] });
        };
        const assistantEvent = (text, turn) => ({
            type: 'assistant/message',
            data: { turn, message: { content: [{ text }] } },
        });

        // turn 1：用户说话（不是空转）。
        await preStep(handlers, sid, 1, [userMessage('帮我把周报发给张三')], agent);
        for (let i = 0; i < 4; i += 1) await toolResult(1);
        await stopping(1);

        // turns 2..6：每回合无推进（失败工具），在每回合 pre-step 收集系统注入。
        const firstSegment = [];
        for (let turn = 2; turn <= 6; turn += 1) {
            const decision = await preStep(handlers, sid, turn, [], agent);
            for (const text of systemTextsOf(decision)) {
                if (text.startsWith('【轮次控制 · 软提示】')) firstSegment.push({ turn, text });
            }
            for (let i = 0; i < 4; i += 1) await toolResult(turn);
            await stopping(turn);
        }
        assert.equal(firstSegment.length, 1, '同一连续 idle 段只注入一次软提醒：' + JSON.stringify(firstSegment));
        assert.equal(firstSegment[0].text, idleSoftText(), '注入的是 v4 空转软提示原文');

        // 恢复：用户新话 + 模型正文 + 成功工具 ⇒ 不是空转，复位。
        await preStep(handlers, sid, 7, [userMessage('换个新任务：统计文件数')], agent);
        await fire(handlers, 'session/event', { id: sid }, assistantEvent('好的，我来统计。', 7));
        await toolResult(7, true);
        await stopping(7);

        // turns 8..14：新的一段连续无推进 ⇒ 再提醒一次（且只一次）。
        const secondSegment = [];
        for (let turn = 8; turn <= 14; turn += 1) {
            const decision = await preStep(handlers, sid, turn, [], agent);
            for (const text of systemTextsOf(decision)) {
                if (text.startsWith('【轮次控制 · 软提示】')) secondSegment.push({ turn, text });
            }
            for (let i = 0; i < 4; i += 1) await toolResult(turn);
            await stopping(turn);
        }
        assert.equal(secondSegment.length, 1, '恢复 non-idle 后新一段重新只提醒一次：' + JSON.stringify(secondSegment));
        assert.equal(secondSegment[0].text, idleSoftText(), '第二段仍是 v4 空转软提示原文');

        assert.equal(cancelled, 0, '空转不 cancel 回合（只提醒）');
        assert.equal(disarmed, 0, '只有空转、没有待答问题或其他等待用户信号 ⇒ 不误停原生目标（留给模型换思路）');
        const debts = await service.debts.list(sid);
        for (const gone of ['idle-interrupted', 'tool-fail-interrupted', 'loop-interrupted']) {
            assert.equal(debts.some((one) => String(one?.check ?? '') === gone), false, '空转不写红条记录：' + gone);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('B2 空转开关 soft.idle.enabled=false：同一段不注入任何空转软提示，也不影响其它机制', async () => {
    const dir = makeTempDir('dsh-v4-beh-idle-off-');
    try {
        assert.equal(writeStuckOverride(dir, { soft: { idle: { enabled: false } } }), true);
        const sid = 's-beh-idle-off';
        const agent = { id: sid, session: { id: sid } };
        const { handlers, service } = boot(dir);
        const toolResult = async (turn) => {
            await fire(handlers, 'tools/result',
                { name: 'ops_grep', args: { pattern: `x${turn}` }, agent },
                { content: '同样的报错', isError: true });
        };
        const stopping = async (turn) => {
            await fire(handlers, 'agent/turn-stopping', { agent, turn: { id: String(turn) }, messages: [] });
        };
        await preStep(handlers, sid, 1, [userMessage('帮我把周报发给张三')], agent);
        for (let i = 0; i < 4; i += 1) await toolResult(1);
        await stopping(1);
        const texts = [];
        for (let turn = 2; turn <= 10; turn += 1) {
            const decision = await preStep(handlers, sid, turn, [], agent);
            for (const text of systemTextsOf(decision)) {
                if (text.startsWith('【轮次控制 · 软提示】')) texts.push(text);
            }
            for (let i = 0; i < 4; i += 1) await toolResult(turn);
            await stopping(turn);
        }
        assert.deepEqual(texts, [], 'soft.idle.enabled=false ⇒ 空转软提示一条都不注入');
        const debts = await service.debts.list(sid);
        assert.equal(debts.some((one) => String(one?.check ?? '') === 'idle-interrupted'), false, '旧 idle-interrupted 红条不复活');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// C. 文本重复：提前句 / 截断后句 / 硬截断仍在 / 两个开关分开
// ═══════════════════════════════════════════════════════════════════════════

const makeStreamHarness = (stateDir, sid) => {
    const agent = { id: sid, session: { id: sid }, cancel() {}, steer() {} };
    const agents = { get: (id) => (id === sid ? agent : undefined) };
    const booted = boot(stateDir, { agents });
    const streamOf = (chunks) => () => (async function* gen() { for (const chunk of chunks) yield chunk; })();
    const runStream = async (n) => {
        const chunks = [{ type: 'block-start', index: 0, blockType: 'text' }];
        for (let i = 0; i < n; i += 1) chunks.push({ type: 'text-delta', index: 0, text: '重复。' });
        const onStream = booted.handlers.get('llm/stream')?.[0];
        assert.equal(typeof onStream, 'function', 'llm/stream 必须挂上（文本重复硬截断靠它）');
        const out = [];
        for await (const chunk of onStream({ sessionId: sid }, streamOf(chunks))) out.push(chunk);
        return out;
    };
    return { ...booted, agent, runStream };
};

test('C1 文本重复提前提醒：max=10 时重复 5 次只产软提醒（不截断），下一 pre-step 注入 v4 提前句', async () => {
    const dir = makeTempDir('dsh-v4-beh-tr-warn-');
    try {
        assert.equal(writeStuckOverride(dir, { hard: { textRepeat: { enabled: true, max: 10 } } }), true);
        const sid = 's-beh-tr-warn';
        const h = makeStreamHarness(dir, sid);
        const out = await h.runStream(5);
        assert.equal(out.filter((chunk) => chunk.type === 'finish').length, 0, '提前提醒不截断、不吐 finish');
        const decision = await preStep(h.handlers, sid, 1, [], h.agent);
        const texts = systemTextsOf(decision);
        assert.ok(hasExact(texts, textRepeatWarningSoftText({ count: 5, limit: 10 })), '下一 pre-step 注入 v4 文本重复提前句：' + JSON.stringify(texts));
        assert.match(texts.find((text) => text.includes('刚才那段输出已连续重复 5 次')), /^【轮次控制 · 软提示】/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('C2 文本重复硬截断：max=10 时重复 10 次 → finish/stop 仍在；下一 pre-step 有 v4 截断后句；无 steer', async () => {
    const dir = makeTempDir('dsh-v4-beh-tr-break-');
    try {
        assert.equal(writeStuckOverride(dir, { hard: { textRepeat: { enabled: true, max: 10 } } }), true);
        const sid = 's-beh-tr-break';
        const h = makeStreamHarness(dir, sid);
        const steerCalls = [];
        h.agent.steer = (...args) => steerCalls.push(args);
        const out = await h.runStream(10);
        const finishes = out.filter((chunk) => chunk.type === 'finish');
        assert.equal(finishes.length, 1, '到上限必须截断（唯一硬拦截仍在）');
        assert.equal(finishes[0].reason.kind, 'stop', 'finish 原因仍必须是 stop');
        assert.equal(steerCalls.length, 0, '截断后不许 steer 叫醒驱动');
        const decision = await preStep(h.handlers, sid, 1, [], h.agent);
        const texts = systemTextsOf(decision);
        assert.ok(texts.includes(textRepeatBrokenSoftText({ count: 10 })), '下一 pre-step 注入 v4 截断后句：' + JSON.stringify(texts));
        const broken = texts.find((text) => text.includes('已被截断'));
        assert.match(broken, /^【轮次控制 · 软提示】/);
        assert.equal(broken.includes('重复。'), false, '截断后句不得把重复片段又贴回来');
        const decision2 = await preStep(h.handlers, sid, 2, [], h.agent);
        assert.equal(systemTextsOf(decision2).some((text) => text.includes('已被截断')), false, '截断后句只注入一次');

        // 异常红条：硬截断必须留下 text-repeat-interrupted 记录（异步写账本，等一拍再读）。
        await new Promise((resolve) => setTimeout(resolve, 80));
        let anomalySeen = false;
        const debts = await h.service.debts.list(sid);
        anomalySeen = debts.some((one) => String(one?.check ?? '') === 'text-repeat-interrupted');
        if (!anomalySeen) {
            const history = await h.service.ledger.history(sid);
            anomalySeen = history.some((entry) => String(entry?.debt?.check ?? '') === 'text-repeat-interrupted');
        }
        assert.equal(anomalySeen, true, '文本重复是唯一硬打断：到上限截断后必须有 text-repeat-interrupted 异常红条记录');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('C3 soft.textRepeat.enabled=false：提前句/截断后句都不注入，但 hard 硬截断照常发生', async () => {
    const dir = makeTempDir('dsh-v4-beh-tr-softoff-');
    try {
        assert.equal(writeStuckOverride(dir, {
            soft: { textRepeat: { enabled: false } },
            hard: { textRepeat: { enabled: true, max: 10 } },
        }), true);
        // 前半段：5 次重复不截断、不注入提前句。
        const sid1 = 's-beh-tr-softoff-warn';
        const h1 = makeStreamHarness(dir, sid1);
        const outWarn = await h1.runStream(5);
        assert.equal(outWarn.filter((chunk) => chunk.type === 'finish').length, 0);
        const d1 = await preStep(h1.handlers, sid1, 1, [], h1.agent);
        assert.equal(systemTextsOf(d1).some((text) => text.includes('刚才那段输出')), false, 'soft 关闭 ⇒ 不注入提前句');

        // 后半段：10 次重复仍然硬截断；截断后句也不注入（soft 关闭）。
        const sid2 = 's-beh-tr-softoff-break';
        const h2 = makeStreamHarness(dir, sid2);
        const outBreak = await h2.runStream(10);
        const finishes = outBreak.filter((chunk) => chunk.type === 'finish');
        assert.equal(finishes.length, 1, 'soft 关闭不影响 hard 截断');
        assert.equal(finishes[0].reason.kind, 'stop');
        const d2 = await preStep(h2.handlers, sid2, 1, [], h2.agent);
        assert.equal(systemTextsOf(d2).some((text) => text.includes('刚才那段输出')), false, 'soft 关闭 ⇒ 截断后句也不注入');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('C4 hard.textRepeat.enabled=false：再重复也不截断、不注入文本重复提醒', async () => {
    const dir = makeTempDir('dsh-v4-beh-tr-hardoff-');
    try {
        assert.equal(writeStuckOverride(dir, {
            hard: { textRepeat: { enabled: false, max: 30 } },
        }), true);
        const sid = 's-beh-tr-hardoff';
        const h = makeStreamHarness(dir, sid);
        const out = await h.runStream(35);
        assert.equal(out.filter((chunk) => chunk.type === 'finish').length, 0, 'hard 关闭 ⇒ 不截断（无 finish）');
        assert.equal(out.filter((chunk) => chunk.type === 'text-delta').length, 35, '35 个 delta 原样透传');
        const decision = await preStep(h.handlers, sid, 1, [], h.agent);
        assert.equal(systemTextsOf(decision).some((text) => text.includes('刚才那段输出')), false, 'hard 关闭 ⇒ 不注入文本重复提醒');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// D. 默认配置仍是四类软 + 唯一硬；round-control 内部类不查旧开关
// ═══════════════════════════════════════════════════════════════════════════

test('D1 默认配置：soft 四类（toolFail/loop/textRepeat/idle）无 shortfall；hard 只有 textRepeat', () => {
    assert.deepEqual(Object.keys(ROUND_CONTROL_DEFAULT_CONFIG.soft).sort(), ['idle', 'loop', 'textRepeat', 'toolFail']);
    assert.deepEqual(Object.keys(ROUND_CONTROL_DEFAULT_CONFIG.hard), ['textRepeat']);
    for (const one of Object.values(ROUND_CONTROL_DEFAULT_CONFIG.soft)) assert.equal(one.enabled, true, '默认开启全部只提醒项');
    assert.equal(ROUND_CONTROL_DEFAULT_CONFIG.hard.textRepeat.enabled, true, '默认开启唯一硬截断');
});
