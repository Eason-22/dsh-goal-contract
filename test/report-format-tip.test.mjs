import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply, firstGoalGuideText, objectiveOverLimitText } from '../src/index.js';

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
 * ★ 2026-11-15：文案扩成**两件事**（表格 / 做完用 goal_accept 勾里程碑），
 *   后来又扩成**三件事**（加上「用户提新要求时先判并入现有目标还是排队」），
 *   所以这条字面量跟着变 —— 钉住的仍然是「注入的到底是哪一条」。
 *   ★ 「目标压到 100 字」**不在**这一条里：那条只在建目标时讲一次（firstGoalGuideText），
 *   已经建好、只是超过 100 字时，才由 objectiveOverLimitText 在后面补一句（用户 2026-11-15 定稿口径）。
 */
const TIP = '汇报进度时用表格列出目标与各里程碑（✅完成 / ⬜未完成）；做完一条里程碑就用 goal_accept 勾上，用户在面板上才看得见进度；用户提新要求时，先判并入现有目标（goal_amend 加里程碑）还是排队（goal_route），别开工把要求丢了。';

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
    // ★ 2026-11-24 用户定稿：收益表述换成「不建的话用户看不到你的实时进度」，
    //   「面板上看得见」换成「极简的任务不用建」—— 断言跟着定稿改，不放宽。
    assert.match(text, /实时进度/, '★ 「建了用户看得见实时进度」仍在');
    assert.match(text, /极简的任务/, '★ 「什么情况不用建」仍在');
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

// ── ⑤ 这一行提示现在讲三件事：表格 / 做完用 goal_accept 勾里程碑 / 新要求先判并入还是排队 ──
// ★ 「目标压到 100 字」**不在**这一条里：那条只在建目标时讲一次（firstGoalGuideText），
//   已经建好、只是超过 100 字时，才由 objectiveOverLimitText 在后面补一句（用户 2026-11-15 定稿口径）。

test('★★ pre-step 提示：讲清三件事（表格 / goal_accept / 新要求先判并入还是排队），不再每轮念「压目标」，单行、≤ 130 字、不用威胁句式', async () => {
    const sessionId = 's-report-format-two-things';
    const ctx = await boot({ sessionId, withContract: true });
    try {
        const decision = await ctx.pre(
            prePayload(sessionId, 1),
            async () => ({ messages: [humanMessage('汇报一下进度', { id: 'm-1' })] }),
        );
        // ★ 取注入的那一条**系统消息**的正文 —— 它就是 reportFormatTip() 的返回值
        //   （injectedSessionMessage 把 text 原样放进 content，不做任何改写）。
        const tips = (decision?.messages ?? [])
            .filter((one) => one?.source?.kind === 'system')
            .map((one) => (Array.isArray(one?.content) ? one.content : [])
                .map((part) => String(part?.text ?? '')).join('\n'))
            .filter((text) => text.includes('汇报进度'));
        assert.equal(tips.length, 1, '★ 只应注入一条「汇报进度」提示');
        const tip = tips[0];
        // ★ 打印出来，方便人直接看这一行长什么样
        console.log('── reportFormatTip() 正文 ──');
        console.log(tip);
        console.log(`── 码点数 ${Array.from(tip).length} ──`);
        // ① 三件事都在
        assert.match(tip, /表格/, '★ 要说清「用表格汇报」');
        assert.match(tip, /goal_accept/, '★ 要说清「做完一条里程碑就用 goal_accept 勾上」');
        assert.match(tip, /goal_amend/, '★ 第三件事：并入现有目标 → goal_amend');
        assert.match(tip, /goal_route/, '★ 第三件事：排队（先别直接开工）→ goal_route');
        assert.match(tip, /并入|排队|进队列/, '★ 第三件事：要给出判据（并入 / 排队）');
        // ★ 措辞护栏：正文里不许出现「队列」二字 —— 另一处用例（test/turn-end-tip.test.mjs:33）
        //   用 /队列|新想法/ 按**正文形状**挑「回合末提醒」，这句每回合都念的提示一旦带
        //   「队列」就会被误数（详见 src/index.js 里 reportFormatTip 的 JSDoc）。
        assert.doesNotMatch(tip, /队列/, '★ 这句每回合提示不许出现「队列」二字（会干扰回合末提醒用例的计数）');
        // ② 「目标压到 100 字」不在每轮提示里 —— 每轮念就成了噪音
        assert.doesNotMatch(tip, /100 字/, '★ 每轮提示不再念「目标压到 100 字」');
        // ③ 还是单行、还在 130 字以内
        assert.ok(!tip.includes('\n'), '★ 提示必须仍是单行（不许出现换行符）');
        assert.ok(
            Array.from(tip).length <= 130,
            `★ 提示不超过 130 字（实际 ${Array.from(tip).length} 字）`,
        );
        // ④ 不许威胁句式
        assert.doesNotMatch(tip, /必须|否则拒绝|不建就|会被拦/, '★ 不许用威胁句式');
    } finally {
        ctx.cleanup();
    }
});

// ── ⑥ 目标超长时才补那一句（没超长一个字都不提） ──────────────────────────────

test('★★ objectiveOverLimitText：50 字不提 / 恰好 100 字不提 / 101 字才提并说清怎么压', () => {
    const fifty = objectiveOverLimitText({ objective: '目'.repeat(50) });
    assert.equal(fifty, '', '★ 50 字 → 不提（目标不长就别打扰用户）');
    const hundred = objectiveOverLimitText({ objective: '目'.repeat(100) });
    assert.equal(hundred, '', '★ 恰好 100 字 → 不提（边界：不超就不提示）');
    const over = objectiveOverLimitText({ objective: '目'.repeat(101) });
    assert.notEqual(over, '', '★ 101 字 → 要补一句');
    assert.match(over, /101 字/, '★ 要说清当前多少字');
    assert.match(over, /goal_route/, '★ 要给出能直接用的下一步（goal_route 压短）');
    assert.doesNotMatch(over, /必须|否则拒绝|不建就|会被拦/, '★ 不许用威胁句式');
    console.log('── objectiveOverLimitText(101 字) 正文 ──');
    console.log(over);
    console.log(`── 码点数 ${Array.from(over).length} ──`);
});

// ── ⑦ 首句引导：仍是 3 行，第 3 行末尾说清「目标 100 字以内」；已有契约时返回空串 ──

test('★★ 首句引导：仍是 ≤ 3 行且第 3 行带「极简的任务不用建」；已有契约时返回空串', () => {
    const text = firstGoalGuideText(null);
    const lines = text.split('\n');
    assert.equal(lines.length, 3, `★ 引导仍是 3 行（实际 ${lines.length} 行）`);
    // ★ 2026-11-24 用户定稿：第 3 行末尾那句「目标一句话说清，100 字以内。」**撤掉了**
    //   （定稿逐字落盘，不许增删内容）；100 字那条口径改由 objectiveOverLimitText 继续管。
    assert.match(lines[2], /极简的任务/, '★ 第 3 行逐字说清「极简的任务（问一句话就答完 / 改一处就完事）不用建」');
    assert.match(lines[2], /汇报进度用表格列目标与里程碑/, '★ 第 3 行仍带「汇报进度用表格列目标与里程碑」');
    assert.equal(firstGoalGuideText({ objective: '把汇报格式写进插件' }), '', '★ 已有契约 → 返回空串');
});

// ── ⑧ 第三条规矩只挂在「每回合都出现」的那一句上，不许塞进一次性的首句引导 ──────────
// ★ 2026-11-15 bug：用户针对**现有目标**提了 4 条修补要求，模型一条里程碑都没加，
//   直接开工改代码，把要求丢了 —— 因为插件对模型说的四句引导里没有任何一句讲
//   「用户提新要求时先判并入现有目标还是排队」。
//   修法：把它挂到 reportFormatTip（**有契约时每个用户回合都会出现**的那一条）上，
//   而不是 firstGoalGuideText（只在没有契约时注入一次）—— 挂在一次性的引导上，
//   模型早就忘了，这条规矩等于没挂。

test('★★ 第三条规矩在每回合提示里；首句引导（一次性）里没有它，且有契约时仍返回空串', async () => {
    const sessionId = 's-report-format-third-rule';
    const ctx = await boot({ sessionId, withContract: true });
    try {
        const decision = await ctx.pre(
            prePayload(sessionId, 1),
            async () => ({ messages: [humanMessage('用户提了新要求', { id: 'm-1' })] }),
        );
        const tip = (decision?.messages ?? [])
            .filter((one) => one?.source?.kind === 'system')
            .map((one) => (Array.isArray(one?.content) ? one.content : [])
                .map((part) => String(part?.text ?? '')).join('\n'))
            .filter((text) => text.includes('汇报进度'))
            .join('\n');
        assert.ok(tip.length > 0, '★ 有契约时应注入「汇报进度」提示');
        // ① 第三件事真在正文里：两个工具名 + 判据词
        assert.match(tip, /goal_amend/, '★ 正文要出现 goal_amend（并入现有目标 → 加里程碑）');
        assert.match(tip, /goal_route/, '★ 正文要出现 goal_route（排队）');
        assert.match(tip, /并入|排队|进队列/, '★ 正文要给出判据词（并入 / 排队）');
        // ② 反向断言：新规矩**没有**被塞进一次性的首句引导
        assert.equal(
            firstGoalGuideText({ objective: '把汇报格式写进插件' }),
            '',
            '★ 已有契约 → 首句引导仍返回空串（一个字都不注入）',
        );
        const once = firstGoalGuideText(null);
        assert.doesNotMatch(once, /goal_amend/, '★ 首句引导（无契约时那一次）不许带新规矩');
        assert.doesNotMatch(once, /goal_route/, '★ 首句引导（无契约时那一次）不许带新规矩');
    } finally {
        ctx.cleanup();
    }
});

// ── ⑨ 首句引导：用户定稿的三个要点都在，且「通用退出许可」彻底消失 ──────────────
//
// ★ 2026-11-24 用户定稿（**逐字落盘，不许增删内容**）。这一条把定稿钉死：
//   ① 标题从「【建目标有好处】」改成「【干活前先定目标】」—— 从「讲好处」变成「给动作」；
//   ② 「不建的话用户看不到你的实时进度，只能干等着你」—— 讲的是**对用户的影响**；
//   ③ 「极简的任务（问一句话就答完 / 改一处就完事）」—— 括号里的解释是**边界钉子**。
// ★ 同时挡住旧口径回潮：旧文案第 3 行写着「不建也不拦你，照常干活」——
//   那是一条**通用退出许可**（给判据 = 0，给退出 = ∞），模型 100% 选退出，
//   于是 934 个会话里只有 112 个有契约（12%）。

test('★★ 首句引导：用户定稿三要素都在，「不建也不拦你」这类通用退出许可不许回来', () => {
    const text = firstGoalGuideText(null);
    // ① 标题：从「讲好处」变成「给动作」
    assert.match(text, /干活前先定目标/, '★ 标题必须是「【干活前先定目标】」（给动作，不是讲好处）');
    // ② 真实后果：对用户的影响（不是系统惩罚）
    assert.match(text, /用户看不到你的实时进度/, '★ 必须说清「用户看不到你的实时进度」');
    // ③ 明确例外 + 边界钉子（钉死「极简」，不让模型自己扩大解释）
    assert.match(text, /极简的任务/, '★ 必须说清「极简的任务」不用建');
    assert.match(text, /问一句话就答完/, '★ 极简的边界要钉死（问一句话就答完）');
    // ④ 旧口径不许回来：通用退出许可
    assert.doesNotMatch(text, /不建也不拦你/, '★ 不许再有「不建也不拦你」这种通用退出许可');
    assert.doesNotMatch(text, /照常干活/, '★ 不许再有「照常干活」这种通用退出许可');
    // ⑤ 仍然是 ≤ 3 行，仍然没有威胁句式
    const lines = text.split('\n');
    assert.ok(lines.length <= 3, `★ 引导不超过 3 行（实际 ${lines.length} 行）`);
    assert.doesNotMatch(text, /必须|否则拒绝|不建就/, '★ 不许用威胁句式');
});
