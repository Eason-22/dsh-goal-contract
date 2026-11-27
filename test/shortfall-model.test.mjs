/**
 * 轮次控制 · 软提示接上「抽取模型」的**语义判断**（2026-11-26）。
 *
 * ★ 上一张单（shortfall-wiring.test.mjs）把软提示的**词表**那一侧接进了 pre-step，
 *   并且留好了「给下一单接抽取模型」的接口：待判队列（takePending / peekPending）
 *   与记一次的入口（hit）。这一张单把那半边**接上**：
 *   待判项 → **一次**请求交给抽取模型 → 要一个严格 JSON 数组 →
 *   结果存内存 → **下一轮**开头取回来，逐条 hit()（达阈值才注入提醒）。
 *
 * ★ 四条验收（全部用**假 llm 桩**，绝不发真请求）：
 *   ① 假 llm 判 true  → 下一轮计数涨 1；
 *   ② 假 llm 判 false → 不计数；
 *   ③ 假 llm 抛错    → 不抛上层、这一轮照常返回；
 *   ④ 队列超上限     → 只留最近 N 条。
 *
 * ★ 三条硬口径（用例里逐条钉住）：
 *   · **只注入不拦截**：这一层只影响「记不记一次」，不许 deny、不许取消这一轮；
 *   · **模型调不动就静默降级**：取不到 llm / 配置缺失 / 返回非 JSON 一律按 false；
 *   · **拿不准判 false**：漏判只是少提醒一句，误判是冤枉模型 —— 偏向 false。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    apply,
    createShortfallWiring,
    judgeShortfallBatch,
    scheduleShortfallModelJudge,
    consumeShortfallModelVerdicts,
    shortfallWiringOf,
    SHORTFALL_PENDING_CAP,
    SHORTFALL_MODEL_BATCH,
} from '../src/index.js';

/** 静默 logger（用例只看结果，不看日志）。 */
const quiet = { info() {}, warn() {}, debug() {}, error() {} };

/**
 * 假 llm 桩：按给定的原文回一段流式文本（**不发真请求**）。
 *
 * @param {string} text 模型「返回」的原文。
 * @returns {{stream: Function, calls: Array<object>}} 桩本身（calls 记录每次请求的参数）。
 */
function fakeLlm(text) {
    const calls = [];
    return {
        calls,
        stream: (params) => {
            calls.push(params);
            return (async function* gen() {
                yield { type: 'text-delta', text };
                yield { type: 'finish' };
            })();
        },
    };
}

/**
 * 假 llm 桩：一调用就抛错（模拟「模型调不动」）。
 *
 * @returns {{stream: Function}}
 */
function throwingLlm() {
    return {
        stream: () => {
            throw new Error('假模型：服务不可用');
        },
    };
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
 * pre-step 的 payload（照 shortfall-wiring.test.mjs 的同款形状）。
 *
 * @param {string} sessionId 会话 id。
 * @param {number} turn 轮次号。
 * @returns {object}
 */
function prePayload(sessionId, turn) {
    return { agent: { session: { id: sessionId } }, turn, messages: [], step: 1 };
}

/**
 * 造一个最小 ctx（照 shortfall-wiring.test.mjs 的同款），
 * **额外**给 reflect.get('llm') 塞一个假 llm 桩（serviceOf 走的就是它）。
 *
 * @param {any} [llm] 假 llm（不给 = 宿主没有 llm 服务）。
 * @returns {{ctx: object, handlers: Map<string, Function>}}
 */
function makeCtx(llm) {
    const handlers = new Map();
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        reflect: {
            get: (serviceName) => (serviceName === 'llm' ? llm : undefined),
        },
    };
    return { ctx, handlers };
}

/**
 * 让事件循环把已经就绪的微任务跑完（假 llm 是同步可解的 promise，一轮就够）。
 *
 * @returns {Promise<void>}
 */
async function flush() {
    for (let i = 0; i < 5; i += 1) {
        await new Promise((resolve) => { setImmediate(resolve); });
    }
}

// ── ① 模型判 true → 下一轮计数涨 1 ────────────────────────────────────────────

test('① 假 llm 判 [{index:0,shortfall:true}] → 下一轮开头计数涨 1', async () => {
    const wiring = createShortfallWiring({ threshold: 3 });
    // 词表看不见「白做了」这一句（这是词表**为什么只是预筛**的原因）。
    wiring.step('s-model-true', { messages: [], userQuote: '白做了' });
    assert.equal(wiring.pendingCount(), 1, '这一句必须进了待判队列');

    const llm = fakeLlm(JSON.stringify([{ index: 0, shortfall: true, why: '用户说白做了' }]));
    const started = scheduleShortfallModelJudge('s-model-true', wiring, {
        llm,
        routeConfig: { provider: 'fake-provider', model: 'fake-model' },
    }, quiet);
    assert.equal(started.started, true, '必须真的发起了判定');
    assert.equal(started.items, 1, '这一批只有一条');
    assert.equal(llm.calls.length, 1, '**一次请求问完一批**（不许一条一次调用）');
    assert.equal(llm.calls[0].provider, 'fake-provider', '必须用「抽取模型」那一栏的 provider');
    assert.equal(llm.calls[0].model, 'fake-model', '必须用「抽取模型」那一栏的 model');

    // ★ 真机上这一轮**不 await**（模型调用绝不许挡在 pre-step 的返回路径上）；
    //   这里等它只是为了验结果。
    await started.done;

    const consumed = consumeShortfallModelVerdicts('s-model-true', wiring, quiet);
    assert.equal(consumed.count, 1, '模型判 true → 必须记一次');
    assert.equal(wiring.countOf('s-model-true'), 1, '计数必须涨 1');
    assert.equal(consumed.inject, '', '没到阈值不许注入提醒');
});

// ── ② 模型判 false → 不计数 ──────────────────────────────────────────────────

test('② 假 llm 判 [{index:0,shortfall:false}] → 不计数', async () => {
    const wiring = createShortfallWiring({ threshold: 3 });
    wiring.step('s-model-false', { messages: [], userQuote: '跟你说的不一样' });

    const llm = fakeLlm(JSON.stringify([{ index: 0, shortfall: false, why: '' }]));
    const started = scheduleShortfallModelJudge('s-model-false', wiring, {
        llm,
        routeConfig: { provider: 'fake-provider', model: 'fake-model' },
    }, quiet);
    await started.done;

    const consumed = consumeShortfallModelVerdicts('s-model-false', wiring, quiet);
    assert.equal(consumed.count, 0, '模型判 false → 不许记一次');
    assert.equal(wiring.countOf('s-model-false'), 0, '计数不许涨');
});

// ── ③ 模型抛错 → 不抛上层、这一轮照常返回 ────────────────────────────────────

test('③ 假 llm 抛错 → 不抛上层、这一轮照常返回（静默降级成词表模式）', async () => {
    const wiring = createShortfallWiring({ threshold: 3 });
    // ★ 用一句**词表看不见**的话（「这回真不行」里的「不行」在明确词表里，
    //   会走快速路径直接记一次，根本不进待判队列 —— 那样测的就不是模型这一层了）。
    wiring.step('s-model-boom', { messages: [], userQuote: '白做了' });
    assert.equal(wiring.pendingCount(), 1, '这一句必须进了待判队列');
    assert.equal(wiring.countOf('s-model-boom'), 0, '进队列时**不许**先记一次');

    const started = scheduleShortfallModelJudge('s-model-boom', wiring, {
        llm: throwingLlm(),
        routeConfig: { provider: 'fake-provider', model: 'fake-model' },
    }, quiet);
    assert.equal(started.started, true, '必须真的发起了判定');
    // ★ 判定过程不许 reject（reject 会变成 unhandled rejection 打断宿主）。
    await assert.doesNotReject(() => started.done);

    const consumed = consumeShortfallModelVerdicts('s-model-boom', wiring, quiet);
    assert.equal(consumed.count, 0, '模型调不动 → 按没判到处理，不许记一次');
    assert.equal(consumed.inject, '', '模型调不动 → 不许注入任何东西');
});

test('③b 取不到 llm / 返回非 JSON → 一律按 false（不抛、不影响这一轮）', async () => {
    const wiring = createShortfallWiring({ threshold: 3 });
    const items = [{ sessionId: 's-degrade', speaker: 'user', text: '随便一句', prescreen: 'none', mark: 'm', at: 1 }];

    const noLlm = await judgeShortfallBatch({ llm: null, routeConfig: {}, items, logger: quiet });
    assert.equal(noLlm.length, 1, '必须逐条给出结果');
    assert.equal(noLlm[0].shortfall, false, '取不到 llm → 按没判到处理');

    const noConfig = await judgeShortfallBatch({
        llm: fakeLlm('[{"index":0,"shortfall":true}]'),
        routeConfig: { provider: '', model: '' },
        items,
        logger: quiet,
    });
    assert.equal(noConfig[0].shortfall, false, '配置缺失 → 按没判到处理');

    const notJson = await judgeShortfallBatch({
        llm: fakeLlm('模型返回了一句人话，不是 JSON'),
        routeConfig: { provider: 'p', model: 'm' },
        items,
        logger: quiet,
    });
    assert.equal(notJson[0].shortfall, false, '返回非 JSON → 全部按 false');
});

// ── ④ 队列超上限 → 只留最近 N 条 ─────────────────────────────────────────────

test('④ 待判队列超上限 → 只留最近 20 条（丢最旧的）', () => {
    const wiring = createShortfallWiring({});
    for (let i = 1; i <= 30; i += 1) {
        wiring.step('s-cap', { messages: [], userQuote: `第 ${i} 句闲聊` });
    }
    assert.equal(wiring.pendingCap, SHORTFALL_PENDING_CAP, '上限必须是 20 条');
    assert.equal(wiring.pendingCount(), SHORTFALL_PENDING_CAP, `队列最多 ${SHORTFALL_PENDING_CAP} 条（不许无限增长）`);
    const kept = wiring.peekPending('s-cap');
    assert.equal(kept.length, SHORTFALL_PENDING_CAP, '留下的条数 = 上限');
    assert.equal(kept[0].text, '第 11 句闲聊', '留下的必须是**最近**的那些（第 11~30 句）');
    assert.equal(kept[kept.length - 1].text, '第 30 句闲聊', '最后一条必须是最新那句');
});

// ── ⑤ 批量上限：一批最多 10 条，剩下的留下一轮 ────────────────────────────────

test('⑤ 一次最多喂 10 条；剩下的留在队列里给下一轮', async () => {
    const wiring = createShortfallWiring({});
    for (let i = 1; i <= 15; i += 1) {
        wiring.step('s-batch', { messages: [], userQuote: `第 ${i} 句闲聊` });
    }
    const llm = fakeLlm(JSON.stringify(
        Array.from({ length: SHORTFALL_MODEL_BATCH }, (_v, index) => ({ index, shortfall: false })),
    ));
    const started = scheduleShortfallModelJudge('s-batch', wiring, {
        llm,
        routeConfig: { provider: 'p', model: 'm' },
    }, quiet);
    assert.equal(started.items, SHORTFALL_MODEL_BATCH, `一批最多 ${SHORTFALL_MODEL_BATCH} 条`);
    assert.equal(wiring.pendingCount(), 5, '剩下的 5 条必须留在队列里（不许被清掉）');
    await started.done;
});

// ── ⑥ 端到端：真跑 pre-step（假 llm 判 true → 下一轮 pre-step 计数涨 1）────────

test('⑥ 端到端：假 llm 判 true → 下一轮 pre-step 真的记一次', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-shortfall-model-'));
    try {
        const llm = fakeLlm(JSON.stringify([{ index: 0, shortfall: true, why: '用户说白做了' }]));
        const { ctx, handlers } = makeCtx(llm);
        apply(ctx, { stateDir: dir });
        const pre = handlers.get('agent/pre-step');
        assert.ok(typeof pre === 'function', 'pre-step 必须注册');
        const wiring = shortfallWiringOf();
        assert.ok(wiring, '软提示接线必须挂上');

        // 第一轮：用户说了「白做了」→ 进待判队列 → 这一轮照常返回。
        const first = await pre(prePayload('s-e2e', 1), async () => ({
            messages: [userMessage('u1', '白做了')],
        }));
        assert.ok(Array.isArray(first.messages), '这一轮必须照常返回（不许被判定搞崩）');
        assert.equal(wiring.countOf('s-e2e'), 0, '第一轮**不计数**（模型还没判完）');
        assert.equal(llm.calls.length, 0, '第一轮**不调模型**（队列是这一轮才攒下的，下一轮才交出去）');

        // 第二轮：开头把上一轮攒下的待判项交给模型（fire-and-forget，这一轮不等）。
        const second = await pre(prePayload('s-e2e', 2), async () => ({
            messages: [userMessage('u1', '白做了')],
        }));
        assert.ok(Array.isArray(second.messages), '第二轮必须照常返回');
        assert.equal(llm.calls.length, 1, '第二轮必须把上一轮攒下的那一条交给模型（**一次请求问完一批**）');
        assert.equal(wiring.countOf('s-e2e'), 0, '第二轮**还不计数**（模型这一轮才刚被问）');

        // 等模型判完（真机上这段时间是空转的，模型这一轮照常跑）。
        await flush();

        // 第三轮：开头消费上一轮的结果 → 记一次。
        const third = await pre(prePayload('s-e2e', 3), async () => ({
            messages: [userMessage('u1', '白做了')],
        }));
        assert.ok(Array.isArray(third.messages), '第三轮必须照常返回');
        assert.equal(wiring.countOf('s-e2e'), 1, '第三轮开头必须消费上一轮的判定并记一次');
        assert.equal(llm.calls.length, 1, '**只发一次请求**（待判队列已空，不许重复发）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
