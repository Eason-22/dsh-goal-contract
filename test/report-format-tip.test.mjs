import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply, firstGoalGuideText } from '../src/index.js';

/**
 * 「汇报进度时用表格列出目标与各里程碑」这条规矩**写进插件注入**的用例。
 *
 * ★ 为什么要有这一条（用户口径）：进度该长成什么样，**靠模型自觉不管用** ——
 *   真机上每次汇报的形状都不一样（用户看到的是一段流水账，看不出做到哪一步）。
 *   所以这条规矩必须**出现在给模型的提示里**，而不是写在某个文档里等人去读。
 *
 * ★ 两条注入通道（**两件事，不重复**）：
 *   ① 首句引导（firstGoalGuideText）：**没有契约**时说的第一句话里带这条规矩
 *      —— 那是模型第一次决定「进度怎么报」的时刻。
 *   ② pre-step 汇报格式提醒：**有契约** + **人类回合**时的一行短提示
 *      —— 目标已经在跑的时候，每一轮提醒一次「报成表格」。
 */

/** 造一个只够用的 ctx（注册表 + 最小服务桩）。 */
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

/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const humanMessage = (text, extra = {}) => ({
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
    ...extra,
});

/** 宿主注入的续跑消息（自动续轮；source.kind 不是 user）。 */
const injectedMessage = (text = '<goal_round> Objective: 继续') => ({
    role: 'user',
    source: { kind: 'goal-round' },
    content: [{ type: 'text', text }],
});

/** 一次 pre-step 的 payload。 */
const prePayload = (sessionId, turn = 1) => ({
    agent: { session: { id: sessionId } },
    turn,
    messages: [],
    step: 1,
});

/**
 * pre-step 注入的那**一行**提示（逐字）。
 *
 * ★ 为什么写死在这里而不是从源码里读：这一条要钉住的是「注入的到底是哪一条」——
 *   首句引导里也有一句汇报格式的规矩（措辞不同），断言必须只认 pre-step 这一条，
 *   否则「没有契约时首句引导覆盖」那条用例会误判。
 */
const TIP = '汇报进度时用表格列出目标与各里程碑（✅完成 / ⬜未完成），让用户一眼看到进度。';

/** 把 pre-step 注入的消息文本拼起来（每条注入消息一行）。 */
function injectedText(decision) {
    const messages = Array.isArray(decision?.messages) ? decision.messages : [];
    return messages
        .map((one) => {
            const content = one?.content;
            if (typeof content === 'string') return content;
            if (!Array.isArray(content)) return '';
            return content.map((part) => String(part?.text ?? '')).join('\n');
        })
        .join('\n');
}

/** 注入的消息里，有几条的正文**正好是**那一行提示。 */
function tipCount(decision) {
    const messages = Array.isArray(decision?.messages) ? decision.messages : [];
    return messages.filter((one) => {
        const content = one?.content;
        if (!Array.isArray(content)) return false;
        return content.map((part) => String(part?.text ?? '')).join('\n').trim() === TIP;
    }).length;
}

/**
 * 起一个真插件；**有契约**时往账本里写一条 declare。
 * @param {{sessionId: string, withContract?: boolean}} options
 * @returns {Promise<any>} 测试上下文。
 */
async function boot({ sessionId, withContract = true }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-report-format-'));
    const { ctx, handlers } = makeCtx();
    const service = apply(ctx, { stateDir: dir });
    if (withContract) {
        await service.ledger.append({
            goalId: sessionId,
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: { objective: '把汇报格式写进插件', allow: [], deny: [], acceptance: ['跑通测试'] },
        });
    }
    return {
        dir,
        service,
        handlers,
        pre: handlers.get('agent/pre-step'),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

// ── ① 首句引导的文案里带「汇报格式」规矩 ──────────────────────────────────

test('★★ 首句引导：文案里带「汇报格式」规矩（表格 + 里程碑），且不是威胁句式', () => {
    const text = firstGoalGuideText(null);
    assert.ok(text !== '', '★ 没有契约 → 必须给一条引导');
    // ① 汇报格式的规矩在 —— 说清「进度报成什么形状」
    assert.match(text, /表格/, '★ 必须说清「用表格汇报」');
    assert.match(text, /里程碑/, '★ 必须说清「表格里列里程碑」');
    // ② 规矩不许用威胁句式（威胁句只会让模型敷衍地摆个空表格）
    assert.doesNotMatch(text, /必须|否则拒绝|不建就/, '★ 不许用威胁句式');
    // ③ 既有口径不许被这次改动顶坏：仍然是 ≤ 3 行、仍然说清收益与下一步
    const lines = text.split('\n');
    assert.ok(lines.length <= 3, `★ 引导不超过 3 行（实际 ${lines.length} 行）`);
    assert.match(text, /先问你|不会直接拒/, '★ 收益表述仍在');
    assert.match(text, /面板/, '★ 面板可见仍在');
    assert.match(text, /goal_declare/, '★ 可操作的下一步仍在');
});

// ── ② 有契约 + 人类回合 → 注入一条「汇报格式」提示 ────────────────────────

test('★★ 有契约 + 人类回合 → pre-step 注入一条「汇报进度用表格」的提示（同一轮只注入一次）', async () => {
    const sessionId = 's-report-format-has';
    const ctx = await boot({ sessionId, withContract: true });
    try {
        const decision = await ctx.pre(
            prePayload(sessionId, 1),
            async () => ({ messages: [humanMessage('汇报一下进度', { id: 'm-1' })] }),
        );
        const injected = injectedText(decision);
        // ★ 真的注入了一条（不是靠「有没有注入」这种含糊判据）
        assert.match(injected, /汇报/, '★ 注入的必须谈「汇报」');
        assert.match(injected, /表格/, '★ 注入的必须谈「表格」');
        assert.match(injected, /里程碑/, '★ 注入的必须谈「里程碑」');
        // ★ 注入的必须是**系统消息**（source.kind='system'），不是冒充用户说的话
        const injectedMessages = (decision?.messages ?? []).filter((one) => one?.source?.kind === 'system');
        assert.ok(injectedMessages.length >= 1, '★ 注入的必须是 source.kind=system 的消息');
        // ★ 不许写威胁句式
        assert.doesNotMatch(injected, /必须|否则拒绝/, '★ 注入文案不许用威胁句式');
        // ★ 同一轮再跑一次 pre-step（每个模型步都会跑）→ 不重复刷屏
        const again = await ctx.pre(
            prePayload(sessionId, 1),
            async () => ({ messages: [humanMessage('汇报一下进度', { id: 'm-1' })] }),
        );
        assert.equal(tipCount(again), 0, '★ 同一轮只注入一次（每个模型步都跑 pre-step，不去重就是刷屏）');
    } finally {
        ctx.cleanup();
    }
});

// ── ③ 没有契约 → 不注入这条提示（首句引导已经覆盖） ────────────────────────

test('★★ 没有契约 → 不注入「汇报格式」提示（那一轮走首句引导，引导里已经带了这条规矩）', async () => {
    const sessionId = 's-report-format-none';
    const ctx = await boot({ sessionId, withContract: false });
    try {
        const decision = await ctx.pre(
            prePayload(sessionId, 1),
            async () => ({ messages: [humanMessage('汇报一下进度', { id: 'm-1' })] }),
        );
        assert.equal(
            tipCount(decision),
            0,
            '★ 没有契约 → 不注入这条提示（首句引导已经覆盖，避免两条提示叠加）',
        );
    } finally {
        ctx.cleanup();
    }
});

// ── ④ 非人类回合（自动续轮）→ 不注入 ───────────────────────────────────────

test('★★ 非人类回合（宿主注入的自动续轮）→ 不注入「汇报格式」提示', async () => {
    const sessionId = 's-report-format-auto';
    const ctx = await boot({ sessionId, withContract: true });
    try {
        const decision = await ctx.pre(
            prePayload(sessionId, 1),
            async () => ({ messages: [humanMessage('汇报一下进度', { id: 'm-1' }), injectedMessage()] }),
        );
        assert.equal(
            tipCount(decision),
            0,
            '★ 自动续轮不是「人发话」，不注入（模型自己续跑时不用被提醒）',
        );
    } finally {
        ctx.cleanup();
    }
});
