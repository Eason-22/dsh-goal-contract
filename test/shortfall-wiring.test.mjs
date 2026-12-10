/**
 * 轮次控制 · 软提示**接线**的用例（2026-11-26）。
 *
 * ★ 上一张单（shortfall.test.mjs）测的是**内核零件**（判定函数 + 计数 + 文案），
 *   那一单的文件头写着「本文件测的五个能力在插件里**还没有调用点**」。
 *   这一单测的是**接上线以后**对不对 —— 真的跑一次 `agent/pre-step`，
 *   看真的往会话里注入了什么、真的记了几次。
 *
 * ★ 三条验收（对应任务书）：
 *   ① 喂含「自我验收未通过」的 assistant → 注入文案含「提醒」、**不含「拦截」**；
 *   ② 喂用户原话「不对」→ 计数涨；
 *   ③ 对照组：喂「这行不行」→ **不计数**（排除表生效）。
 *
 * ★ 另外钉住四条「不许回退」的底线：
 *   · 只注入不拦截（软提示这一段里没有 deny / cancel turn）；
 *   · 同一轮最多注入一条；
 *   · 同一句用户原话只判一次（键 = 原话 trim 串）；
 *   · 阈值从配置读、字段不存在也回落 3。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    apply,
    createShortfallWiring,
    resolveShortfallThreshold,
    lastAssistantMessageOf,
    shortfallWiringOf,
    DEFAULT_SHORTFALL_THRESHOLD,
} from '../src/index.js';
import { SELF_ACCEPT_FAIL_MARKER } from '../src/shortfall.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 造一个最小 ctx（照 test/reminder.test.mjs 的同款 —— pre-step 真的注册得上）。
 *
 * @returns {{ctx: object, handlers: Map<string, Function>}}
 */
function makeCtx() {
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
    return { ctx, handlers };
}

/**
 * pre-step 的 payload（照 reminder.test.mjs 的同款形状）。
 *
 * @param {string} sessionId 会话 id。
 * @param {number} turn 轮次号。
 * @returns {object}
 */
function prePayload(sessionId, turn) {
    return { agent: { session: { id: sessionId } }, turn, messages: [], step: 1 };
}

/**
 * 造一条 assistant 消息。
 *
 * @param {string} id 消息 id（宿主给的消息有稳定 id）。
 * @param {string} text 正文。
 * @returns {object}
 */
function assistantMessage(id, text) {
    return { id, role: 'assistant', content: [{ type: 'text', text }] };
}

/**
 * 造一条**真人**用户消息（source.kind='user' 才算真人，宿主注入的不算）。
 *
 * @param {string} id 消息 id。
 * @param {string} text 原话。
 * @returns {object}
 */
function userMessage(id, text) {
    return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

/**
 * 这一轮 decision.messages 里**插件注入**的那些文本（source.kind === 'system'）。
 *
 * @param {any} out pre-step 返回的 decision。
 * @returns {string[]}
 */
function injectedTexts(out) {
    const list = Array.isArray(out?.messages) ? out.messages : [];
    return list
        .filter((message) => String(message?.source?.kind ?? '') === 'system')
        .map((message) => (Array.isArray(message?.content) ? message.content : [])
            .map((part) => String(part?.text ?? '')).join(''));
}

// ── ① 主代理自己承认没干好 ────────────────────────────────────────────────────

test('① 喂含「自我验收未通过」的 assistant → pre-step 注入提醒（含「提醒」、不含「拦截」）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-shortfall-'));
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir });
        const pre = handlers.get('agent/pre-step');
        assert.ok(typeof pre === 'function', 'pre-step 必须注册');

        const out = await pre(prePayload('s-self-accept', 1), async () => ({
            messages: [assistantMessage('a1', `我改完了，${SELF_ACCEPT_FAIL_MARKER} —— 少了一条边界处理`)],
        }));

        const texts = injectedTexts(out);
        const reminder = texts.find((text) => text.includes('轮次控制'));
        assert.ok(
            reminder !== undefined,
            `这一轮必须注入软提示提醒，实际注入的是：${JSON.stringify(texts)}`,
        );
        assert.ok(reminder.includes('提醒'), '注入文案必须写明这是「提醒」');
        assert.ok(
            !reminder.includes('拦截'),
            `注入文案不许出现「拦截」两个字（那是另一条路）：${reminder}`,
        );
        assert.ok(
            reminder.includes(SELF_ACCEPT_FAIL_MARKER),
            '注入文案里点名的那句必须是协议标记词（不许手打中文，措辞漂了整条链路静默失效）',
        );
        // 计数也涨了（模型自认 = 记一次）。
        assert.equal(shortfallWiringOf().countOf('s-self-accept'), 1, '模型自认必须记一次');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ② 用户明确驳回 ────────────────────────────────────────────────────────────

test('② 用户明确驳回「不对」→ 计数涨 1（高置信快速路径）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-shortfall-'));
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir });
        const pre = handlers.get('agent/pre-step');
        assert.ok(typeof pre === 'function', 'pre-step 必须注册');

        await pre(prePayload('s-explicit', 1), async () => ({
            messages: [userMessage('u1', '不对')],
        }));

        assert.equal(shortfallWiringOf().countOf('s-explicit'), 1, '「不对」必须记一次');
        // ★ 明确否认走的是**快速路径**（省一次抽取模型调用）→ 不再入待判队列。
        const queued = shortfallWiringOf().peekPending('s-explicit')
            .filter((item) => item.text === '不对');
        assert.equal(queued.length, 0, 'explicit 走快速路径，不该再入待判队列（否则判两遍）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ③ 对照组：排除表生效 ─────────────────────────────────────────────────────

test('③ 对照组：「这行不行」→ 不计数（排除表生效），但仍入待判队列', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-shortfall-'));
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir });
        const pre = handlers.get('agent/pre-step');
        assert.ok(typeof pre === 'function', 'pre-step 必须注册');

        await pre(prePayload('s-excluded', 1), async () => ({
            messages: [userMessage('u1', '这行不行')],
        }));

        assert.equal(
            shortfallWiringOf().countOf('s-excluded'),
            0,
            '「这行不行」是问代码那一行，不是驳回交付 —— 不许直接记一次',
        );
        // ★ 但它**要**进待判队列：排除表只挡「直接计数」，
        //   不许挡「交给模型判」—— 用户换个说法抱怨（「白做了」），词表看不见。
        const queued = shortfallWiringOf().peekPending('s-excluded')
            .filter((item) => item.text === '这行不行');
        assert.equal(queued.length, 1, '排除掉的那句也要交给模型判（词表没命中 ≠ 不判）');
        assert.equal(queued[0].prescreen, 'none', '排除表命中 → 词表预筛结果是 none');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ④ 达阈值 → 注入内核那段提醒 + 归零 ───────────────────────────────────────

test('④ 达阈值 → 注入内核的阈值提醒（写明是提醒），然后计数归零', () => {
    const wiring = createShortfallWiring({ threshold: 1 });
    const result = wiring.step('s-threshold', {
        messages: [assistantMessage('a1', `${SELF_ACCEPT_FAIL_MARKER} —— 少了一处`)],
        userQuote: '',
    });
    assert.ok(result.inject.includes('软提示'), '达阈值必须注入内核那段提醒');
    assert.ok(result.inject.includes('提醒'), '阈值提醒必须写明是提醒');
    assert.ok(result.inject.includes('不是拦截'), '内核那段提醒必须写明「不是拦截」（内核自己的口径）');
    assert.equal(wiring.countOf('s-threshold'), 0, '达阈值提醒之后计数必须归零（重新开始数）');
});

// ── ⑤ 同一轮最多一条 + 同一条自认只记一次 ───────────────────────────────────

test('⑤ 防重复：同一条 assistant 自认在多个模型步里只记一次、只提醒一次', () => {
    const wiring = createShortfallWiring();
    const messages = [assistantMessage('a1', `${SELF_ACCEPT_FAIL_MARKER} —— 少了一处`)];
    const first = wiring.step('s-dup', { messages, userQuote: '' });
    const second = wiring.step('s-dup', { messages, userQuote: '' });
    const third = wiring.step('s-dup', { messages, userQuote: '' });
    assert.equal(first.counted, 1, '第一次必须记一次');
    assert.equal(second.counted, 0, '同一条自认不许在第二个模型步再记一次');
    assert.equal(third.counted, 0, '同一条自认不许在第三个模型步再记一次');
    assert.equal(wiring.countOf('s-dup'), 1, '累计只能是一次');
    assert.ok(first.inject !== '', '第一次必须提醒一句');
    assert.equal(second.inject, '', '同一条不许重复注入（刷屏 = 模型直接当噪音）');
    assert.equal(third.inject, '', '同一条不许重复注入');
});

test('⑥ 防重复：同一句用户原话只入队一次（键 = 原话 trim 串）', () => {
    const wiring = createShortfallWiring();
    const first = wiring.step('s-seen', { messages: [], userQuote: '  这样行吗  ' });
    const second = wiring.step('s-seen', { messages: [], userQuote: '这样行吗' });
    assert.equal(first.queued, 1, '第一次必须入队');
    assert.equal(second.queued, 0, '同一句不许重复入队（trim 之后是同一个键）');
    assert.equal(wiring.pendingCount(), 1, '队列里只能有一条');
    assert.equal(first.counted, 0, '含糊的话不计数（证据不足，交给模型判）');
    assert.equal(first.prescreen, 'vague', '词表预筛的结果是 vague');
});

// ── ⑦ 阈值从配置读 + 默认回落 ───────────────────────────────────────────────

test('⑦ 阈值从配置读；字段不存在 / 类型不对 / 值非法都回落 3（不许崩）', () => {
    assert.equal(resolveShortfallThreshold({ shortfall: { threshold: 5 } }), 5, '配置里有就照用');
    assert.equal(resolveShortfallThreshold({}), DEFAULT_SHORTFALL_THRESHOLD, '字段不存在 → 回落');
    assert.equal(resolveShortfallThreshold(undefined), DEFAULT_SHORTFALL_THRESHOLD, '整个配置都没有 → 回落');
    assert.equal(resolveShortfallThreshold(null), DEFAULT_SHORTFALL_THRESHOLD, 'null → 回落');
    assert.equal(resolveShortfallThreshold({ shortfall: {} }), DEFAULT_SHORTFALL_THRESHOLD, '空对象 → 回落');
    assert.equal(resolveShortfallThreshold({ shortfall: { threshold: 0 } }), DEFAULT_SHORTFALL_THRESHOLD, '0 → 回落（照用等于一上来就达阈值）');
    assert.equal(resolveShortfallThreshold({ shortfall: { threshold: -2 } }), DEFAULT_SHORTFALL_THRESHOLD, '负数 → 回落');
    assert.equal(resolveShortfallThreshold({ shortfall: { threshold: 'abc' } }), DEFAULT_SHORTFALL_THRESHOLD, '非数字 → 回落');
    assert.equal(resolveShortfallThreshold({ shortfall: { threshold: 2.5 } }), DEFAULT_SHORTFALL_THRESHOLD, '非整数 → 回落');
    assert.equal(createShortfallWiring({ threshold: 0 }).threshold, DEFAULT_SHORTFALL_THRESHOLD, '接线层同样回落');
});

// ── ⑧ 给下一单接模型的接口 ─────────────────────────────────────────────────

test('⑧ 给下一单接模型的接口：takePending 取走即清空；hit() 记一次并在达阈值时给出提醒', () => {
    const wiring = createShortfallWiring({ threshold: 2 });
    wiring.step('s-next', { messages: [], userQuote: '白做了' });
    const pending = wiring.takePending('s-next');
    assert.equal(pending.length, 1, '队列里应该有一条（用户那句话）');
    assert.equal(pending[0].text, '白做了');
    assert.equal(pending[0].speaker, 'user');
    assert.equal(pending[0].prescreen, 'none', '词表没命中 → prescreen=none（**不是**判据，只是预筛结果）');
    assert.equal(wiring.takePending('s-next').length, 0, '取走 = 清空（模型判过的不该再判一遍）');

    // 模型判「没达到预期」→ 记一次（计数在这一层里做，两套计数会对不上）。
    const one = wiring.hit('s-next', '模型判定');
    assert.equal(one.count, 1, '第一次记一次');
    assert.equal(one.inject, '', '没到阈值不该注入');
    const two = wiring.hit('s-next', '模型判定');
    assert.equal(two.count, 2, '第二次记一次，累计 2');
    assert.ok(two.inject.includes('提醒'), '到阈值必须给出提醒');
    assert.equal(wiring.countOf('s-next'), 0, '到阈值提醒之后归零');
});

// ── ⑨ 脏输入不许把这一轮搞崩 ───────────────────────────────────────────────

test('⑨ 脏输入不许抛错（判定层永远 fail-open：漏记一次只是少提醒一句）', () => {
    const wiring = createShortfallWiring();
    const inputs = [
        undefined,
        null,
        {},
        { messages: null, userQuote: null },
        { messages: [null, 42, {}], userQuote: 123 },
        { messages: 'not-an-array', userQuote: {} },
    ];
    for (const input of inputs) {
        const result = wiring.step('s-junk', input);
        assert.equal(typeof result.inject, 'string', '任何脏输入都要返回字符串，不许抛');
        assert.equal(typeof result.counted, 'number');
    }
    // 没有会话 id → 什么都不做（也不许崩）。
    const noSession = wiring.step('', { messages: [], userQuote: '不对' });
    assert.equal(noSession.inject, '');
    assert.equal(noSession.counted, 0);
});

// ── ⑩ 只取最后一条 assistant ───────────────────────────────────────────────

test('⑩ 只查最后一条 assistant（历史里讨论协议时提到标记词不许白记）', () => {
    const wiring = createShortfallWiring();
    const messages = [
        // 历史里讨论这个协议 —— 提到标记词，但不是这一轮的自认。
        assistantMessage('a-old', `你只要输出「${SELF_ACCEPT_FAIL_MARKER}」我就记一次`),
        // 这一轮模型说的是别的事 —— 不该命中。
        assistantMessage('a-new', '我按刚才的方案改完了，测试也跑过了。'),
    ];
    const result = wiring.step('s-last-only', { messages, userQuote: '' });
    assert.equal(result.counted, 0, '最后一条 assistant 没带标记词 → 不许记一次');
    assert.equal(result.inject, '', '也不该注入提醒');
    assert.equal(lastAssistantMessageOf(messages).id, 'a-new', '取的必须是最后一条');
    assert.equal(lastAssistantMessageOf([]), null, '没有 assistant 消息 → null');
    assert.equal(lastAssistantMessageOf('not-an-array'), null, '脏输入 → null，不许崩');
});

// ── ⑪ 源码守卫：只注入不拦截 + 整块 try/catch ───────────────────────────────

test('⑪ 源码守卫：软提示这一段只注入不拦截（没有 deny、没有 cancel turn），且整块包在 try/catch 里', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
    const start = src.indexOf('轮次控制 · 软提示的**接线层**');
    assert.ok(start > 0, '必须能找到软提示接线层');
    const end = src.indexOf('// ── 注入体量的硬预算', start);
    assert.ok(end > start, '接线层的结束位置找不到了');
    const section = src.slice(start, end);

    assert.ok(!section.includes("kind: 'deny'"), '软提示这一段不许出现 deny（软提示=只提醒）');
    assert.ok(!/cancelTurn|\.cancel\(/.test(section), '软提示这一段不许 cancel turn');

    // ★ 整块 try/catch：判错不许把这一轮搞崩。
    assert.ok(
        src.includes('轮次控制 · 软提示处理失败（不影响这一轮）'),
        'pre-step 里软提示那一块必须包在 try/catch 里（catch 只记日志，不许把这一轮搞崩）',
    );
    // ★ 注入通道统一走 injectedSessionMessage（消息体带稳定 id，缺 id 会让会话被判 corrupt）。
    assert.ok(
        src.includes('injectedSessionMessage(step.inject)'),
        '软提示注入必须走 injectedSessionMessage（每条注入都要有稳定 id）',
    );
    // ★ 注入的**实现**放在模块级（injectShortfallReminder）：pre-step 那几段有源码级守卫盯着，
    //   在那儿再加一处注入调用会把守卫顶红（捕获提醒只许有一处注入调用）。
    // ★★ v5（0.5.0）/ t41：调用点多了一个参数（注入上下文：开关 + 审计）⇒
    //   断言**不再写死右括号**（守的还是同一件事：pre-step 里只许有一行调用）。
    assert.ok(
        src.includes('injectShortfallReminder(decision, sessionId, shortfallWiring, logger'),
        'pre-step 里只许有一行调用（实现放模块级）',
    );
});
