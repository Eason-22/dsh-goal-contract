/**
 * ★★★ 2026-12-17 拍板：DSH 系统提示段「Goals and milestones」整段移除 —— 本文件改为**防复活守卫**。
 *
 * 背景：t17（2026-12-15）曾把「什么时候该建目标、完成后及时勾里程碑」挂到宿主 systemPrompt 服务上。
 * 2026-12-17 用户拍板：这段静态系统提示整段去掉，插件不再向宿主 systemPrompt 注册任何段，
 * 也不保留重复静态提示的死常量 / 注册函数 / 挂载调用 / 过期注释。
 * 四条工具的 description 仍保留（不在本次移除范围）。
 *
 * 本文件钉四件事：
 *   ① 导出不存在：src/tools.js 不再导出 GOAL_SYSTEM_PROMPT_SECTION_NAME / _ORDER / _TEXT、
 *      registerGoalSystemPromptSection；
 *   ② 源码零残留：递归扫描 src/**\/*.js 中「Goals and milestones」「goals-and-milestones」
 *      「GOAL_SYSTEM_PROMPT_SECTION」「registerGoalSystemPromptSection」「systemPrompt」命中总数为 0；
 *      同一扫描函数对合成文本必须报命中（正对照，防恒空守卫）；
 *   ③ 行为：真实注册路径 registerGoalTools 不再调用宿主 systemPrompt.section、不再 inject(['systemPrompt'])，
 *      也不因宿主没有 systemPrompt 服务而 warn；四个工具照常注册且描述保留；
 *   ④ 工具 description 不回归：goal_milestone 描述仍以英文确认稿开头并含「没做完别勾」的反例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as tools from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const SILENT = { warn() {}, info() {}, debug() {}, error() {} };

// 被删除的四个导出名（一个都不许复活）。
const REMOVED_EXPORTS = Object.freeze([
    'GOAL_SYSTEM_PROMPT_SECTION_NAME',
    'GOAL_SYSTEM_PROMPT_SECTION_ORDER',
    'GOAL_SYSTEM_PROMPT_SECTION_TEXT',
    'registerGoalSystemPromptSection',
]);

// 源码禁用词：旧系统提示段的文本 / 标识符 / 宿主服务名。
const BANNED_PATTERNS = Object.freeze([
    'Goals and milestones',
    'goals-and-milestones',
    'GOAL_SYSTEM_PROMPT_SECTION',
    'registerGoalSystemPromptSection',
    'systemPrompt',
]);

/**
 * 扫描一批源码文本：返回命中数与命中详情（同一函数既扫真实 src，也扫合成正对照）。
 *
 * @param {{ name: string, text: string }[]} sources
 * @returns {{ scanned: number, hits: { file: string, token: string }[] }}
 */
function scanSources(sources) {
    const hits = [];
    for (const { name, text } of sources) {
        for (const token of BANNED_PATTERNS) {
            let at = text.indexOf(token);
            while (at >= 0) {
                hits.push({ file: name, token });
                at = text.indexOf(token, at + token.length);
            }
        }
    }
    return { scanned: sources.length, hits };
}

/** 递归读 src/ 下所有 .js 源码。 */
function readSrcSources(dir = SRC_DIR) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...readSrcSources(full));
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
            out.push({ name: full.slice(SRC_DIR.length).replace(/\\/gu, '/'), text: readFileSync(full, 'utf8') });
        }
    }
    return out;
}

/**
 * 造一个假 ctx：inject 按依赖名分发、记录每次依赖请求；tools.register 记录注册项；
 * 假 systemPrompt.section 只用于抓「任何注册企图」，正常路径必须 0 次。
 */
function makeCtx() {
    const state = {
        sections: 0,
        injectedDeps: [],
        tools: [],
        warns: [],
    };
    const fakeSystemPrompt = {
        section() {
            state.sections += 1;
            return () => {};
        },
    };
    const ctx = {
        logger: {
            warn: (message) => state.warns.push(String(message)),
            info() {},
            debug() {},
            error() {},
        },
        systemPrompt: fakeSystemPrompt,
        get: (name) => (name === 'systemPrompt' ? fakeSystemPrompt : undefined),
        inject: (deps, cb) => {
            const slots = Array.isArray(deps) ? deps : [deps];
            state.injectedDeps.push(slots);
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
                return;
            }
            if (slots.includes('systemPrompt')) {
                cb({
                    systemPrompt: fakeSystemPrompt,
                    get: (name) => (name === 'systemPrompt' ? fakeSystemPrompt : undefined),
                    effect: (fn) => {
                        const dispose = typeof fn === 'function' ? fn() : undefined;
                        return () => { if (typeof dispose === 'function') dispose(); };
                    },
                });
            }
        },
    };
    return { ctx, state };
}

// ── ① 导出不存在（防复活） ─────────────────────────────────────────────────

test('★ 防复活：src/tools.js 不再导出系统提示段的常量与注册函数', () => {
    for (const name of REMOVED_EXPORTS) {
        assert.equal(Object.hasOwn(tools, name), false, `★ 不许再导出 ${name}（Object.hasOwn）`);
        assert.equal(name in tools, false, `★ 不许再导出 ${name}（in）`);
        assert.equal(tools[name], undefined, `★ ${name} 必须不存在`);
    }
    // 对照：仍在用的注册函数照常导出（防守卫误伤整个模块）。
    assert.equal(typeof tools.registerGoalTools, 'function', 'registerGoalTools 仍导出');
    assert.equal(typeof tools.buildGoalToolDefinitions, 'function', 'buildGoalToolDefinitions 仍导出');
});

// ── ② 源码零残留 + 正对照 ───────────────────────────────────────────────────

test('★ 防复活：递归扫描 src/**/*.js，系统提示段相关词零命中（并打印扫描文件数）', () => {
    const sources = readSrcSources();
    assert.ok(sources.length >= 10, `要真的扫到源码文件（实际 ${sources.length} 个）`);
    const { scanned, hits } = scanSources(sources);
    assert.equal(scanned, sources.length, '扫描文件数 = 递归读到的 .js 文件数');
    assert.deepEqual(
        hits,
        [],
        `★ src/ 里出现了系统提示段相关残留（${hits.length} 处）：`
        + hits.map((hit) => `\n  - ${hit.file}: ${hit.token}`).join(''),
    );
    // 读数：实际扫了多少份文件、命中多少处（供验收/日志核对，不是恒空）。
    console.log(`[system-prompt-section-removed] 扫描 ${scanned} 份 src/**/*.js；残留命中 ${hits.length} 处`);
});

test('★ 防复活守卫有判别力：同一扫描函数对合成文本必须报命中（每个禁用词各一条）', () => {
    for (const token of BANNED_PATTERNS) {
        const synthetic = [{ name: 'synthetic.js', text: `// ${token}\nconst x = 1;\n` }];
        const { scanned, hits } = scanSources(synthetic);
        assert.equal(scanned, 1, '合成样本扫了 1 份');
        assert.ok(
            hits.some((hit) => hit.token === token),
            `★ 扫描函数必须能抓到禁用词「${token}」（否则守卫恒空）`,
        );
    }
    // 整段旧系统提示的合成样本也必须被同一次扫描抓出来。
    const combined = scanSources([{ name: 'synthetic.js', text: '## Goals and milestones\n\nsystemPrompt.section({ name: "goals-and-milestones" });\n' }]);
    assert.ok(combined.hits.length >= 3, `合成样本应命中 ≥3 处（实际 ${combined.hits.length}）`);
});

// ── ③ 真实注册路径行为：不再注册 / 不再依赖 systemPrompt ────────────────────

test('★ 真实注册路径：registerGoalTools 不调用 systemPrompt.section、不 inject(["systemPrompt"])、无相关 warn，四工具照常注册', () => {
    const { ctx, state } = makeCtx();
    const defs = tools.registerGoalTools(ctx, {
        ledger: createLedger(memoryLedgerPort()),
        logger: ctx.logger,
    });

    assert.equal(state.sections, 0, '★ 不许再调用宿主 systemPrompt.section（0 次）');
    assert.equal(
        state.injectedDeps.some((slots) => slots.includes('systemPrompt')),
        false,
        '★ 不许再 inject(["systemPrompt"])',
    );
    assert.equal(
        state.injectedDeps.some((slots) => slots.includes('tools')),
        true,
        '工具注册仍走 inject(["tools"])',
    );
    assert.equal(state.warns.length, 0, `★ 不应再有相关 warn 噪音（实际：${state.warns.join(' | ')}）`);
    assert.equal(
        state.warns.some((message) => /systemPrompt|Goals and milestones|系统提示段|goals-and-milestones/u.test(message)),
        false,
        '★ 不许再出现系统提示段相关 warn',
    );

    // 四个工具照常注册。
    assert.deepEqual(
        state.tools.map((one) => one.name).sort(),
        ['goal_ask', 'goal_lifecycle', 'goal_milestone', 'goal_note'],
        '四个工具照常注册',
    );
    assert.ok(Array.isArray(defs) && defs.length === 4, `registerGoalTools 仍返回四条定义（实际 ${defs?.length}）`);
    for (const def of state.tools) {
        assert.equal(typeof def.description, 'string', `${def.name} 描述仍在`);
        assert.ok(def.description.length > 0, `${def.name} 描述非空`);
    }
});

// ── ④ 工具 description 不回归（保留的英文确认稿） ──────────────────────────

test('★ 工具描述保留：goal_milestone 仍以英文确认稿开头并含「没做完别勾」的反例，四个工具描述非空', () => {
    const { ctx, state } = makeCtx();
    tools.registerGoalTools(ctx, {
        ledger: createLedger(memoryLedgerPort()),
        logger: SILENT,
    });
    const milestone = state.tools.find((one) => one.name === 'goal_milestone');
    assert.ok(milestone, 'goal_milestone 仍注册');
    const desc = String(milestone.description ?? '');
    assert.ok(desc.startsWith('Manage milestones and acceptance items:'), '★ goal_milestone 描述仍以英文确认稿开头');
    assert.ok(desc.includes('do not check one you have not finished'), '★ 仍含「没做完别勾」反例');
    for (const name of ['goal_lifecycle', 'goal_note', 'goal_ask']) {
        const def = state.tools.find((one) => one.name === name);
        assert.ok(def, `${name} 仍注册`);
        assert.equal(typeof def.description, 'string', `${name} 描述仍在`);
        assert.ok(def.description.length > 0, `${name} 描述非空`);
    }
});
