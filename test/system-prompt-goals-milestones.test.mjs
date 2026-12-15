/**
 * ★★★ 2026-12-15（t17）：DSH 系统提示段「Goals and milestones」的验收用例。
 *
 * 从这一版起，「什么时候该建目标、完成后及时勾里程碑」不再只藏在工具 description 里
 *   —— 它挂在宿主的 systemPrompt 服务上（每轮 assemble 都在场，不参与对话压缩）。
 *
 * 这里钉四件事：
 *   ① 文案逐字 = 用户确认稿（含 ## 标题 + 空行 + 两段），且含用户点名那句
 *      「The user relies on your milestone checkmarks to perceive progress」；
 *   ② 注册：通过宿主 systemPrompt.section 注册，name 唯一、order 有限数字、interpolate:false；
 *   ③ 可清理：section() 返回的 disposer 交给宿主 fiber 的 effect ⇒ 卸载/重载时移除、不留第二份；
 *   ④ fail-safe：宿主没有 systemPrompt 服务 / section 抛错 / 没有 inject ⇒ 不抛错、不连累其余工具注册。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOAL_SYSTEM_PROMPT_SECTION_NAME,
    GOAL_SYSTEM_PROMPT_SECTION_ORDER,
    GOAL_SYSTEM_PROMPT_SECTION_TEXT,
    registerGoalSystemPromptSection,
    registerGoalTools,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

// 用户逐字确认的英文稿（独立写一份，不用源码里的常量代查 —— 改一个字就红）。
const CONFIRMED_SECTION_TEXT = `## Goals and milestones

Once the plan is settled and before you start the work, create the goal and its milestones with the goal plugin's tools (goal_lifecycle with action="declare"). When your reply lays out a plan, an order of work, or a next-steps list, define the matching milestones at the same time. Whenever a milestone is complete, mark it with goal_milestone action="accept" right away; do not check one you have not finished. The user relies on your milestone checkmarks to perceive progress; without a goal or without updates, the user cannot tell what progress you have actually made. If you truly cannot define any milestone yet, say why in one sentence in your reply.

Use this only for work that delivers something (multi-step, with an output, to be verified). Do not create a goal for plain questions, lookups, a quick glance at a file, or small talk. Adding a milestone needs no approval; changing scope, changing acceptance, or waiving acceptance does need the user's consent.

Closing a goal needs the user's confirmation too: a goal_lifecycle action="complete" call only requests closure. The goal stays in progress, is marked as waiting for your confirmation, and automatic continuation pauses until the user answers. Post the confirmation with goal_ask action="ask", then call complete again once they reply: the goal closes for real when they confirm, and stays in progress when they say it is not done yet. Restarting a goal that was already closed needs no approval: use goal_lifecycle action="restart"; it keeps every milestone already checked.`;

const SILENT = { warn() {}, info() {}, debug() {}, error() {} };

/**
 * 造一个假 ctx：inject 按依赖名分发，假 systemPrompt 记录所有 section 注册。
 *
 * @param {{ withSystemPrompt?: boolean, sectionThrows?: boolean, withEffect?: boolean, injectThrows?: boolean }} [opts]
 */
function makeCtx(opts = {}) {
    const {
        withSystemPrompt = true,
        sectionThrows = false,
        withEffect = true,
        injectThrows = false,
    } = opts;
    const state = {
        sections: [],
        tools: [],
        removed: 0,
        injectedDeps: [],
        cleanup: null,
        effectLabels: [],
    };
    const fakeSystemPrompt = {
        section(spec) {
            if (sectionThrows) throw new Error('section boom');
            state.sections.push(spec);
            return () => {
                state.removed += 1;
                const at = state.sections.indexOf(spec);
                if (at >= 0) state.sections.splice(at, 1);
            };
        },
    };
    const ctx = {
        logger: SILENT,
        provide: () => {},
        inject: (deps, cb) => {
            const slots = Array.isArray(deps) ? deps : [deps];
            state.injectedDeps.push(slots);
            if (slots.includes('systemPrompt')) {
                if (injectThrows) throw new Error('inject boom');
                if (!withSystemPrompt) return;
                const sctx = {
                    systemPrompt: fakeSystemPrompt,
                    get: (name) => (name === 'systemPrompt' ? fakeSystemPrompt : undefined),
                };
                if (withEffect) {
                    sctx.effect = (fn, label) => {
                        state.effectLabels.push(label);
                        const dispose = fn();
                        state.cleanup = dispose;
                        return () => { if (typeof dispose === 'function') dispose(); };
                    };
                }
                cb(sctx);
                return;
            }
            if (slots.includes('tools')) {
                cb({
                    tools: {
                        register(definition) {
                            state.tools.push(definition);
                            return () => {};
                        },
                        guard: () => () => {},
                    },
                    effect: () => {},
                });
            }
        },
    };
    return { ctx, state };
}

// ── ① 文案逐字 ─────────────────────────────────────────────────────────────

test('★ 系统提示段文案逐字等于用户确认稿（## 标题 + 空行 + 三段），含用户点名那句', () => {
    assert.equal(GOAL_SYSTEM_PROMPT_SECTION_TEXT, CONFIRMED_SECTION_TEXT, '段文本必须逐字等于用户确认稿');
    // 含用户点名那句（原稿「用户看不到你的过程…」的确认改稿）
    assert.ok(
        GOAL_SYSTEM_PROMPT_SECTION_TEXT.includes('The user relies on your milestone checkmarks to perceive progress'),
        '必须含用户点名那句 The user relies on your milestone checkmarks to perceive progress',
    );
    // 结构：## 标题 + 空行 + 第一段 + 空行 + 第二段（+ 0.5.3 起第三段）
    assert.ok(GOAL_SYSTEM_PROMPT_SECTION_TEXT.startsWith('## Goals and milestones\n\n'), '必须以「## Goals and milestones」+ 空行开头');
    const blocks = GOAL_SYSTEM_PROMPT_SECTION_TEXT.split('\n\n');
    assert.equal(blocks.length, 4, '段文本 = 标题 + 第一段 + 第二段 + 第三段（四块，之间空行）');
    assert.equal(blocks[0], '## Goals and milestones', '第一块是标题');
    // 关键句：什么时候建目标 / 完成后及时勾 / 不该用（问一句、查资料、看一眼、闲聊）
    assert.ok(blocks[1].includes('Once the plan is settled and before you start the work, create the goal and its milestones with the goal plugin\'s tools (goal_lifecycle with action="declare").'), '第一段要有「计划定了、开工前就 declare」');
    assert.ok(blocks[1].includes('Whenever a milestone is complete, mark it with goal_milestone action="accept" right away; do not check one you have not finished.'), '第一段要有「完成即 accept、没做完别勾」');
    assert.ok(blocks[2].includes('Do not create a goal for plain questions, lookups, a quick glance at a file, or small talk.'), '第二段要有「纯提问/查资料/看一眼文件/闲聊不建目标」');
    assert.ok(blocks[2].includes('Adding a milestone needs no approval; changing scope, changing acceptance, or waiving acceptance does need the user\'s consent.'), '第二段要有「新增里程碑不用批准；改范围/验收、豁免验收要用户同意」');
    // ★★★ 0.5.3（第二块）：第三段 —— **收尾要用户确认 / 恢复免确认**（每轮在场，模型照着做）。
    assert.ok(blocks[3].includes('a goal_lifecycle action="complete" call only requests closure'), '第三段要有「complete 只是申请收尾」');
    assert.ok(blocks[3].includes('automatic continuation pauses until the user answers'), '第三段要有「等确认期间自动续跑暂停」');
    assert.ok(blocks[3].includes('use goal_lifecycle action="restart"; it keeps every milestone already checked'), '第三段要有「恢复走 restart、已打的勾一条不丢」');
});

// ── ② 注册 + ③ 清理 ─────────────────────────────────────────────────────────

test('★ 注册：经宿主 systemPrompt.section 注册，name 唯一、order 有限数字、interpolate:false，文本逐字', () => {
    const { ctx, state } = makeCtx();
    registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });

    assert.equal(state.sections.length, 1, '恰好注册了一段');
    const section = state.sections[0];
    assert.equal(section.name, GOAL_SYSTEM_PROMPT_SECTION_NAME, 'name = dsh-goal-contract:goals-and-milestones');
    assert.equal(section.name, 'dsh-goal-contract:goals-and-milestones', 'name 逐字');
    assert.equal(Number.isFinite(section.order), true, 'order 必须是有限数字');
    assert.equal(section.order, GOAL_SYSTEM_PROMPT_SECTION_ORDER, 'order = 121');
    assert.equal(section.order, 121, 'order 逐字 = 121');
    assert.equal(section.interpolate, false, 'interpolate:false（纯文本）');
    assert.equal(section.text, CONFIRMED_SECTION_TEXT, 'text 与确认稿逐字一致');
    assert.equal(typeof section.text, 'string', 'text 是字符串（宿主每步 assemble 都拼进去）');
    // 唯一性：name 只注册一次
    assert.equal(state.sections.filter((one) => one.name === section.name).length, 1, 'name 唯一（只注册一次）');
    // 其余功能不受影响：四个工具照常注册
    assert.deepEqual(
        state.tools.map((one) => one.name).sort(),
        ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note'],
        '四个工具照常注册',
    );
});

test('★★ 清理：disposer 交给宿主 fiber 的 effect ⇒ 卸载时移除这一段；重载后不留第二份', () => {
    const { ctx, state } = makeCtx();
    const defs = registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    assert.ok(defs.length >= 4, '注册仍返回工具定义');
    assert.equal(state.sections.length, 1, '第一次挂上：1 段');
    assert.equal(typeof state.cleanup, 'function', 'section() 返回的 disposer 已交给 effect（可清理）');
    assert.ok(state.effectLabels.some((label) => String(label).includes('dsh-goal-contract')), 'effect 带本插件的标签');

    // 卸载（fiber dispose）⇒ 调用 disposer ⇒ 段被移除
    state.cleanup();
    assert.equal(state.sections.length, 0, '卸载后系统提示段被移除');
    assert.equal(state.removed, 1, 'disposer 被调用了一次');

    // 重载：重新拿一份 ctx 再挂一次 ⇒ 仍然只有 1 段（不留第二份）
    const reloaded = makeCtx();
    registerGoalTools(reloaded.ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    assert.equal(reloaded.state.sections.length, 1, '重载后只有 1 段（不留第二份）');
    assert.equal(reloaded.state.sections[0].name, 'dsh-goal-contract:goals-and-milestones', '还是同一段');

    // 重复挂两次再卸载一份：第一份的 disposer 只移除它自己（不会误删别的）
    const twice = makeCtx();
    registerGoalTools(twice.ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    const firstDisposer = twice.state.cleanup;
    registerGoalTools(twice.ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    assert.equal(twice.state.sections.length, 2, '前置：同 ctx 挂两次会有 2 段');
    firstDisposer();
    assert.equal(twice.state.sections.length, 1, '第一份 disposer 只移除它自己');
});

// ── ④ fail-safe：缺 systemPrompt 服务 / 异常 不抛错、不连累其余功能 ─────────

test('★ fail-safe：宿主没有 systemPrompt 服务 ⇒ 不抛错、工具照常注册（只是没有系统提示段）', () => {
    const { ctx, state } = makeCtx({ withSystemPrompt: false });
    assert.doesNotThrow(() => {
        registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    }, '没有 systemPrompt 服务时 registerGoalTools 不许抛错');
    assert.equal(state.sections.length, 0, '没有服务 ⇒ 没有段');
    assert.equal(state.tools.length, 4, '四个工具照常注册（其余功能不受连累）');

    // 直接调用注册器：返回 false（没有 inject），不抛
    assert.doesNotThrow(() => {
        assert.equal(registerGoalSystemPromptSection({}, { logger: SILENT }), false, '没有 inject ⇒ 返回 false、不抛');
    });
});

test('★ fail-safe：没有 inject / inject 抛错 / sctx 没有 systemPrompt / section 抛错 ⇒ 都不抛错，工具照常注册', () => {
    // ① 没有 inject
    assert.doesNotThrow(() => {
        registerGoalTools({ logger: SILENT }, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
    }, '没有 ctx.inject 时不许抛错');

    // ② inject 抛错
    {
        const { ctx, state } = makeCtx({ injectThrows: true });
        assert.doesNotThrow(() => {
            registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
        }, 'ctx.inject 抛错时不许连累插件');
        assert.equal(state.sections.length, 0, '没有段');
    }

    // ③ sctx 里没有 systemPrompt（/ 没有 section 方法）
    {
        const tools = [];
        const ctx = {
            logger: SILENT,
            inject: (deps, cb) => {
                const slots = Array.isArray(deps) ? deps : [deps];
                if (slots.includes('systemPrompt')) {
                    cb({});   // 没有 systemPrompt
                    return;
                }
                cb({ tools: { register: (d) => { tools.push(d); return () => {}; } }, effect: () => {} });
            },
        };
        assert.doesNotThrow(() => {
            registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
        }, 'sctx 没 systemPrompt 时不许抛错');
        assert.equal(tools.length, 4, '工具照常注册');
    }

    // ④ systemPrompt.section 抛错
    {
        const { ctx, state } = makeCtx({ sectionThrows: true });
        assert.doesNotThrow(() => {
            registerGoalTools(ctx, { ledger: createLedger(memoryLedgerPort()), logger: SILENT });
        }, 'section() 抛错时不许连累插件');
        assert.equal(state.tools.length, 4, '工具照常注册');
        assert.equal(state.sections.length, 0, '没有段');
    }

    // ⑤ 直接调用：systemPrompt.section 抛错 ⇒ 返回 true（尝试过注入）但不抛
    {
        const ctx = {
            inject: (_deps, cb) => cb({
                systemPrompt: { section() { throw new Error('boom'); } },
                effect: (fn) => { fn(); return () => {}; },
            }),
        };
        assert.doesNotThrow(() => {
            registerGoalSystemPromptSection(ctx, { logger: SILENT });
        }, 'section 抛错时注册器不许抛');
    }
});
