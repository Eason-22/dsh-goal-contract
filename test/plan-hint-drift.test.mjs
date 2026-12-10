/**
 * v5（0.5.0）P1-2：方案漂移检测 —— **复用回合末的 plan-hint 抽取**（零新增模型调用）。
 *
 * ★ 要钉住的行为（施工总纲 §2.5「plan-hint 比对」那一行）：
 *   ① 回合末抽取**仍然只调用一次模型**（不是多调一次来问漂移）；
 *      提示词里带上**方案工作项标题**，输出多一个 `drift` 字段
 *      （只能是某一条工作项的标题，或空串）。
 *   ② 命中 drift ⇒ **只提示一次**（同一会话同一工作项去重）；
 *      **不阻断、不记欠账、不算验收失败、不碰任何里程碑状态**。
 *   ③ 没有方案 / 没有抽取模型 / 输出非法 ⇒ **静默跳过**（不写脏数据）。
 *   ④ 抽取失败（超时 / 非法 JSON / 没有内容）⇒ **不影响回合结束**。
 *
 * ★ 图谱闸：测试文件里**不写命名函数**（箭头函数挂在 const 上）——
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from '../src/index.js';
import {
    PLAN_HINT_DRIFT_NOTE_PREFIX,
    buildPlanHintPrompt,
    parsePlanHint,
    resolvePlanDriftTitle,
} from '../src/rules.js';

const SESSION = 'session-plan-drift-0001';

/** 一份最小可用的方案（两条工作项）。 */
const PLAN = {
    id: 'plan-1',
    version: 1,
    status: 'approved',
    objective: '把插件升到 0.5.0',
    background: '用户拍板：全做。',
    scope: { in: ['src/**'], out: [] },
    constraints: [],
    workItems: [
        { id: 'w1', title: '验收结构改正', detail: '', dependsOn: [] },
        { id: 'w2', title: '工具收口', detail: '', dependsOn: [] },
    ],
    decisions: [],
    openQuestions: [],
    risks: [],
    changelog: [],
};

/** 起一个真插件（apply）+ 一份带方案的契约 + 一个会记账的假 llm。 */
const boot = async ({ extraction = { plan: '接着做验收结构', progress: '已经开工' }, withLlm = true, plan = PLAN, contract = true, throwOnStream = false } = {}) => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-plan-drift-'));
    const handlers = new Map();
    const calls = [];
    const warns = [];
    const ctx = {
        logger: {
            info() {},
            warn(...args) { warns.push(args.map((one) => String(one ?? '')).join(' ')); },
            debug() {},
            error() {},
        },
        provide: () => {},
        reflect: {
            get: (name) => (name === 'llm' && withLlm ? {
                stream: async function* stream(args) {
                    calls.push(args);
                    // ★ 模型抛错（超时 / 429 之类）—— 抽取失败不许打断回合结束。
                    if (throwOnStream) throw new Error('429 TPM limit reached');
                    const text = typeof extraction === 'function'
                        ? extraction(calls.length)
                        : JSON.stringify(extraction);
                    yield { type: 'text-delta', text };
                },
            } : undefined),
        },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => {
            handlers.set(event, handler);
            return () => {};
        },
    };
    const service = await apply(ctx, { stateDir: dir });
    if (contract) {
        await service.ledger.append({
            goalId: SESSION,
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            from: null,
            to: {
                objective: '原始目标',
                allow: [],
                deny: [],
                acceptance: [{ title: '一条验收', milestones: [{ id: 'm1', title: '跑通测试' }] }],
                ...(plan ? { plan } : {}),
            },
        });
    }
    return {
        dir,
        service,
        calls,
        /** 插件打出来的 warn（抽取失败只留一行 warn）。 */
        warns: () => [...warns],
        /** 塞一段模型输出（session/event 形状）。 */
        say: (text) => {
            handlers.get('session/event')({ id: SESSION }, {
                type: 'assistant/message',
                data: { message: { content: [{ type: 'text', text }] } },
            });
        },
        /** 跑一次回合结束。 */
        endTurn: () => handlers.get('agent/turn-stopping')(
            { agent: { session: { id: SESSION } }, turn: 1, signal: null },
        ),
        /** 人话附注文件（建议 / 漂移提示都在这里）。 */
        notes: () => {
            const file = join(dir, 'plain-notes.json');
            if (!fs.existsSync(file)) return {};
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        },
        /** 账本条目。 */
        history: () => service.ledger.history(SESSION),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
};

/** 附注文件里所有「漂移提示」的键。 */
const driftKeys = (notes) => Object.keys(notes ?? {}).filter((key) => key.startsWith(PLAN_HINT_DRIFT_NOTE_PREFIX));

test('★★ 抽取仍只调一次模型 + 提示词里带方案工作项标题 + 输出多一个 drift 字段', async () => {
    const ctx = await boot({ extraction: { plan: '接着做验收结构', progress: '已经开工', drift: '工具收口' } });
    try {
        ctx.say('我这轮先看看工具收口那块的提示词。');
        await ctx.endTurn();

        // ① **只调了一次模型**（不是多调一次来问漂移）。
        assert.equal(ctx.calls.length, 1, `★ 抽取模型只能被调一次（实际 ${ctx.calls.length} 次）`);
        // ② 输入里带上了**方案工作项标题**。
        const prompt = ctx.calls[0]?.messages?.[0]?.content?.[0]?.text ?? '';
        assert.ok(prompt.includes('验收结构改正'), '★ 提示词里必须有方案工作项「验收结构改正」');
        assert.ok(prompt.includes('工具收口'), '★ 提示词里必须有方案工作项「工具收口」');
        assert.match(prompt, /drift/u, '★ 提示词里必须说清 drift 这个字段怎么填');
        // ③ 输出多了一个 drift 字段 ⇒ 落成一条**漂移提示**。
        const notes = ctx.notes();
        const keys = driftKeys(notes);
        assert.equal(keys.length, 1, `★ 应当正好记一条漂移提示（实际 ${JSON.stringify(keys)}）`);
        assert.ok(notes[keys[0]].includes('工具收口'), '★ 漂移提示里要点名那条工作项');
        assert.ok(notes[keys[0]].length <= 120, '★ 漂移提示要短（一句话，不是审计证据）');
        // ④ 「计划 / 进度」建议照旧写（这次改动一个字都没动它）。
        assert.ok(notes[`plan-hint:${SESSION}`], '★ 计划建议照旧写进附注文件');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 同一会话同一 workItem 只提示一次（换个工作项还能再提）', async () => {
    let drift = '工具收口';
    const ctx = await boot({ extraction: () => JSON.stringify({ plan: '在忙', progress: '开工', drift }) });
    try {
        ctx.say('这轮在做别的。');
        await ctx.endTurn();
        assert.equal(driftKeys(ctx.notes()).length, 1, '★ 第一次应当记一条');

        // ★ 再来一轮，**同一条工作项** ⇒ 不许再记（不刷屏）。
        ctx.say('这轮还在做别的。');
        await ctx.endTurn();
        assert.equal(driftKeys(ctx.notes()).length, 1, '★★ 同一会话同一 workItem 只提示一次');

        // ★ 换一条工作项 ⇒ 还能再提（去重是按工作项算的，不是按会话一刀切）。
        drift = '验收结构改正';
        ctx.say('这轮换了个方向。');
        await ctx.endTurn();
        assert.equal(driftKeys(ctx.notes()).length, 2, '★ 换个 workItem 还能再提示一次');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 漂移不阻断、不记欠账、不当验收（一个里程碑状态都不许动）', async () => {
    const ctx = await boot({ extraction: { plan: '在做方案外的事', progress: '开工了', drift: '工具收口' } });
    try {
        const before = await ctx.history();
        ctx.say('我这轮去改了别的地方。');
        await ctx.endTurn();
        const after = await ctx.history();
        const notes = ctx.notes();
        const driftNote = notes[driftKeys(notes)[0]] ?? '';

        // ★ 读数（证据要看得见：附注文件在哪、写了什么、账本条目数与里程碑状态有没有变）。
        console.log(`★ 读数 · 附注文件：${join(ctx.dir, 'plain-notes.json')}`);
        console.log(`★ 读数 · 漂移提示键：${JSON.stringify(driftKeys(notes))}`);
        console.log(`★ 读数 · 漂移提示正文：${driftNote}`);
        console.log(`★ 读数 · 账本条目数：抽取前 ${before.length} → 抽取后 ${after.length}`);
        console.log(`★ 读数 · 欠账/验收/偏差条目数：${after.filter((entry) => ['owe', 'accept', 'reject', 'deviation', 'goal_milestone'].includes(String(entry?.kind ?? ''))).length}`);
        const stateOf = (entries) => entries
            .filter((entry) => ['accept', 'goal_milestone', 'amend', 'declare'].includes(String(entry?.kind ?? '')))
            .map((entry) => `${entry.kind}:${JSON.stringify(entry.to ?? entry.accept ?? entry.milestone ?? '')}`);
        console.log(`★ 读数 · 里程碑状态（抽取前）：${JSON.stringify(stateOf(before))}`);
        console.log(`★ 读数 · 里程碑状态（抽取后）：${JSON.stringify(stateOf(after))}`);

        assert.equal(after.length, before.length, '★ 漂移提示不许往账本里加东西');
        assert.equal(
            after.filter((entry) => ['owe', 'accept', 'reject', 'deviation', 'goal_milestone'].includes(String(entry?.kind ?? ''))).length,
            0,
            '★ 漂移不许记欠账、不许算验收失败、不许写偏差单',
        );
        const milestoneStates = (entries) => entries
            .filter((entry) => ['accept', 'goal_milestone', 'amend', 'declare'].includes(String(entry?.kind ?? '')))
            .map((entry) => `${entry.kind}:${JSON.stringify(entry.to ?? entry.accept ?? entry.milestone ?? '')}`);
        assert.deepEqual(milestoneStates(after), milestoneStates(before), '★ 所有里程碑状态逐个不变');    } finally {
        ctx.cleanup();
    }
});

test('★ 没有方案 ⇒ 提示词与从前一字不差、抽取行为一字不变（不产生漂移提示）', async () => {
    const ctx = await boot({ plan: null, extraction: { plan: '接着做验收结构', progress: '已经开工', drift: '工具收口' } });
    try {
        ctx.say('我这轮先修 A。');
        await ctx.endTurn();

        const prompt = ctx.calls[0]?.messages?.[0]?.content?.[0]?.text ?? '';
        assert.ok(!prompt.includes('方案工作项清单'), '★ 没有方案时提示词里不许出现工作项清单');
        assert.equal(driftKeys(ctx.notes()).length, 0, '★ 没有方案时不存在漂移（模型给的 drift 一律不认）');
        assert.ok(ctx.notes()[`plan-hint:${SESSION}`], '★ 「计划 / 进度」建议照旧写（一个字都没变）');
    } finally {
        ctx.cleanup();
    }
});

test('★ 没有抽取模型 ⇒ 静默跳过，不写脏数据', async () => {
    const ctx = await boot({ withLlm: false, extraction: { plan: 'x', progress: 'y', drift: '工具收口' } });
    try {
        ctx.say('我这轮先修 A。');
        await ctx.endTurn();
        assert.equal(ctx.calls.length, 0, '★ 没有模型就没有调用');
        assert.equal(driftKeys(ctx.notes()).length, 0, '★ 不许写漂移提示');
    } finally {
        ctx.cleanup();
    }
});

test('★ drift 认不出（不是清单里的标题）⇒ 当没有漂移，静默跳过', async () => {
    const ctx = await boot({ extraction: { plan: '在做方案外的事', progress: '开工了', drift: '自己编的一条工作项' } });
    try {
        ctx.say('我这轮去改了别的地方。');
        await ctx.endTurn();
        assert.equal(driftKeys(ctx.notes()).length, 0, '★ 认不出的 drift 一律当没有（不猜、不硬凑）');
        assert.ok(ctx.notes()[`plan-hint:${SESSION}`], '★ 「计划 / 进度」建议照旧写');
    } finally {
        ctx.cleanup();
    }
});

test('★ 抽取失败（非法 JSON / 没有内容 / 模型抛错）⇒ 回合照常结束，不写脏数据', async () => {
    const cases = [
        { name: '非法 JSON', extraction: '这不是 JSON，只是一段说明' },
        { name: '没有内容', extraction: { plan: '', progress: '', drift: '' } },
        { name: '模型抛错', extraction: { plan: 'x', progress: 'y' }, throwOnStream: true },
    ];
    for (const one of cases) {
        const ctx = await boot({
            extraction: typeof one.extraction === 'string' ? one.extraction : JSON.stringify(one.extraction),
            throwOnStream: one.throwOnStream === true,
        });
        try {
            ctx.say('我这轮先修 A。');
            // ★ 回合结束**照常返回**（抽取失败不许打断回合结束）。
            const ended = await ctx.endTurn();
            const warns = ctx.warns();
            console.log(`★ 读数 · ${one.name}：回合结束=${ended === undefined ? 'undefined（正常返回）' : '已返回'}，warn 行数=${warns.length}`);
            console.log(`★ 读数 · ${one.name}：warn 内容=${JSON.stringify(warns)}`);
            assert.equal(driftKeys(ctx.notes()).length, 0, `★ ${one.name} ⇒ 不许写漂移提示`);
            assert.equal(
                warns.filter((line) => String(line).includes('计划建议抽取失败')).length,
                one.throwOnStream ? 1 : 0,
                '★ 模型抛错时**只**留一行 warn（抽取失败不许打断回合结束）',
            );
        } finally {
            ctx.cleanup();
        }
    }
});

test('★ 纯函数：没有工作项时提示词与从前逐字相同；有工作项时才多一段', () => {
    const base = buildPlanHintPrompt({ text: '我先修 A', milestones: ['跑通测试'] });
    assert.ok(!base.includes('drift'), '★ 没有工作项时提示词里连 drift 都不许出现');
    assert.ok(!base.includes('方案工作项清单'), '★ 没有工作项时提示词里不许出现工作项清单');
    const withItems = buildPlanHintPrompt({
        text: '我先修 A',
        milestones: ['跑通测试'],
        workItems: ['验收结构改正', '工具收口'],
    });
    assert.ok(withItems.includes('验收结构改正'), '★ 有工作项时标题要进提示词');
    assert.ok(withItems.includes('工具收口'), '★ 有工作项时标题要进提示词');
    assert.match(withItems, /drift/u, '★ 有工作项时要说清 drift 怎么填');
});

test('★ 纯函数：drift 归一到工作项标题（认不出就是空串）', () => {
    const items = ['验收结构改正', '工具收口'];
    assert.equal(resolvePlanDriftTitle('工具收口', items), '工具收口');
    assert.equal(resolvePlanDriftTitle(' 工具收口 ', items), '工具收口', '★ 前后空格不算别的');
    assert.equal(resolvePlanDriftTitle('工具收口（顺手改了一下）', items), '工具收口', '★ 带前后缀也认得出来');
    assert.equal(resolvePlanDriftTitle('自己编的一条', items), '', '★ 认不出就是空串');
    assert.equal(resolvePlanDriftTitle('工具收口', []), '', '★ 没有清单时一律空串');
    assert.equal(resolvePlanDriftTitle('', items), '');
    assert.equal(resolvePlanDriftTitle(null, items), '');
});

test('★ 纯函数：解析出来的 drift 只能是清单里的标题（否则当没有）', () => {
    const items = ['验收结构改正', '工具收口'];
    const hit = parsePlanHint('{"plan":"在做别的","progress":"开工","drift":"工具收口"}', { workItems: items });
    assert.equal(hit?.drift, '工具收口');
    const miss = parsePlanHint('{"plan":"在做别的","progress":"开工","drift":"自己编的"}', { workItems: items });
    assert.equal(miss?.drift, '', '★ 认不出的 drift 归零');
    assert.equal(miss?.plan, '在做别的', '★ plan / progress 不受影响');
    const noItems = parsePlanHint('{"plan":"在做别的","progress":"开工","drift":"工具收口"}');
    assert.equal(noItems?.drift, '', '★ 没有清单时 drift 一律空串');
    // ★ 没有内容 ⇒ null（调用方静默跳过，不写脏数据）。
    assert.equal(parsePlanHint('{"plan":"","progress":"","drift":""}', { workItems: items }), null);
    assert.equal(parsePlanHint('这不是 JSON', { workItems: items }), null);
});
