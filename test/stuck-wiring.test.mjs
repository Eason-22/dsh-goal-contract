import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.js';

/**
 * 轮次控制（契约第⑩条）的**端到端**测试。
 *
 * ★ 为什么必须有这一条：纯逻辑（fingerprint / detectStuck / 指令文案）已经各自单测过了，
 *   但「接到回合流程里」这件事只能端到端验 —— 单测证明不了事件接线对不对。
 *
 * ★ 2026-11-06 的教训：我在第⑥条上连续试了 18 轮才去调研，期间一直在「换个参数再试一次」。
 *   这道闸就是为了让那种行为在第 2 轮就被打断。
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

/** 一次 pre-step 的 payload。 */
function prePayload(sessionId, turn) {
    return { agent: { session: { id: sessionId } }, turn, messages: [], step: 1 };
}

/** 一次工具失败的 (execution, result)。 */
function failedTool(sessionId, name, message) {
    return [
        { agent: { session: { id: sessionId } }, name, arguments: {} },
        { isError: true, content: [{ type: 'text', text: message }] },
    ];
}

/** 最简 decision：一条用户消息。 */
function userDecision() {
    return { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] }] };
}

test('★ 端到端：同一问题连续 2 轮失败 → pre-step 强制注入卡住指令并记一条欠账', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-stuck-'));
    try {
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir, stuck: { threshold: 2, action: 'research' } });
        const sessionId = 's-stuck-e2e';
        const pre = handlers.get('agent/pre-step');
        const onResult = handlers.get('tools/result');
        assert.ok(typeof pre === 'function', '★ pre-step 必须注册');
        assert.ok(typeof onResult === 'function', '★ tools/result 必须注册');

        // 第 1 轮：工具失败（路径 A）
        await pre(prePayload(sessionId, 1), async () => userDecision());
        onResult(...failedTool(sessionId, 'write', 'permission denied at C:\\work\\a.cjs:12:5'));

        // 第 2 轮：工具失败（路径 B、行号不同 —— 归一化后必须还是同一个指纹）
        await pre(prePayload(sessionId, 2), async () => userDecision());
        onResult(...failedTool(sessionId, 'write', 'permission denied at D:\\other\\b.cjs:99:1'));

        // 第 3 轮：pre-step 应该发现「连续 2 轮同一问题」并把指令塞进上下文
        const out = await pre(prePayload(sessionId, 3), async () => userDecision());
        assert.equal(out.messages.length, 2, '★ 达到阈值时必须注入一条消息');
        const injected = out.messages[1].content[0].text;
        assert.match(injected, /轮次控制/, '★ 注入的必须是轮次控制的指令');
        assert.match(injected, /连续 2 轮/, '★ 必须给出真实轮数读数');
        assert.match(injected, /写进账本/, '★ research 动作必须要求留痕');

        // 欠账必须记下来（面板上看得见，不清完不许宣布完成）
        const debts = await service.debts.list(sessionId);
        const stuckDebt = debts.filter((debt) => String(debt.content ?? '').includes('轮次控制'));
        assert.equal(stuckDebt.length, 1, '★ 触发必须记一条欠账（不是只喊一句）');
        assert.equal(stuckDebt[0].source, 'auto', '★ 来源必须是 auto（宿主自动发现，不是模型自报）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 回归：同一指纹只触发一次 —— 不许每轮都重复刷同一条提醒', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-stuck-once-'));
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir, stuck: { threshold: 2, action: 'research' } });
        const sessionId = 's-stuck-once';
        const pre = handlers.get('agent/pre-step');
        const onResult = handlers.get('tools/result');

        // ★ 逐轮跑，把每一轮真正注入的文本都收下来。
        //   不能只看第 3 轮那一次 —— 前几轮可能已经注入了别的提醒，
        //   而注入指纹（briefedSessions）是「整体相同就跳过」，会把第 3 轮一并跳过。
        const injectedTexts = [];
        for (let turn = 1; turn <= 5; turn += 1) {
            const out = await pre(prePayload(sessionId, turn), async () => userDecision());
            if (out.messages.length === 2) injectedTexts.push(out.messages[1].content[0].text);
            // 前两轮各失败一次（同一指纹）
            if (turn <= 2) {
                onResult(...failedTool(sessionId, 'write', `permission denied at C:\\work\\a${turn}.cjs:${turn}:1`));
            }
        }

        // ★ 只认**指令**（`【轮次控制】`）—— 欠账简报里也会出现「轮次控制」三个字
        //   （因为触发时记的那条欠账内容就叫「轮次控制触发：……」），
        //   拿裸的三个字去匹配会把「欠账提醒」误算成「又一次触发」。
        const stuckHits = injectedTexts.filter((text) => text.includes('【轮次控制】'));
        assert.equal(
            stuckHits.length,
            1,
            '★ 同一指纹只触发一次 —— 每轮重复刷会让模型把提醒当噪音忽略（实际触发次数：' + stuckHits.length + '）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 不误报：问题换过就不算连续（A 轮、B 轮、A 轮 → 不触发）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-stuck-alt-'));
    try {
        const { ctx, handlers } = makeCtx();
        apply(ctx, { stateDir: dir, stuck: { threshold: 2, action: 'research' } });
        const sessionId = 's-stuck-alt';
        const pre = handlers.get('agent/pre-step');
        const onResult = handlers.get('tools/result');

        // 轮 1：写文件失败
        await pre(prePayload(sessionId, 1), async () => userDecision());
        onResult(...failedTool(sessionId, 'write', 'permission denied'));
        // 轮 2：换成了另一个问题（不同工具、不同错误）
        await pre(prePayload(sessionId, 2), async () => userDecision());
        onResult(...failedTool(sessionId, 'pwsh', 'command not found'));
        // 轮 3：又回到第一个问题 —— 但中间断过，不算连续
        await pre(prePayload(sessionId, 3), async () => userDecision());
        onResult(...failedTool(sessionId, 'write', 'permission denied'));

        const out = await pre(prePayload(sessionId, 4), async () => userDecision());
        const text = out.messages.length === 2 ? out.messages[1].content[0].text : '';
        assert.equal(text.includes('轮次控制'), false, '★ 中间换过问题就不该算「连续没进展」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


// ── t36：堵住「函数测了、接线没测」的那条缝 ─────────────────────────────
/** 把 src/index.js 里 stuck.js 的导入名单 / 真被调用的名字 / stuck.js 的导出名单都抠出来。 */
function stuckWiring() {
    const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const importLine = src.split(/\r?\n/u).find((line) => line.includes("from './stuck.js'")) ?? '';
    const body = importLine.replace(/^.*?\{/u, '').replace(/\}.*$/u, '');
    const imported = body.split(',').map((item) => item.trim()).filter((item) => item !== '');
    const stuckSrc = fs.readFileSync(new URL('../src/stuck.js', import.meta.url), 'utf8');
    const exported = [...stuckSrc.matchAll(/export function ([A-Za-z_$][\w$]*)/gu)].map((m) => m[1]);
    const mustImport = exported.filter((name) => new RegExp('(?<![.\\w$])' + name + '\\s*\\(', 'u').test(src));
    return { src, importLine, imported, exported, mustImport };
}

test('★★ t36 接线完整性：stuck.js 导出的、index.js 真调用到的名字，必须全在导入名单里', async () => {
    const { importLine, imported, mustImport } = stuckWiring();
    assert.notEqual(importLine, '', '★ 必须能找到 stuck.js 的导入行');
    assert.ok(mustImport.length > 0, '★ 至少该真的用到 stuck.js 里的某些函数');
    for (const name of mustImport) {
        assert.equal(imported.includes(name), true,
            '★★ index.js 调用了 stuck.js 导出的 ' + name + ' 却没 import ——'
            + ' 运行时会抛 ReferenceError，再被 catch 吞成「本轮按未触发处理」'
            + '（2026-11-09 真机实锤：detectRepetition is not defined）。导入行：' + importLine.trim());
    }
    assert.equal(imported.includes('detectRepetition'), true, '★★ detectRepetition 必须在导入名单里');
});

/**
 * ★★★ t79：铺「同一 intent 连续 N 轮没进展」的 **round** 账本历史。
 *
 * 原来铺的是 kind=action（工具签名判据）。t79 把主判据换成「声明的 intent 连续未进展」，
 * 所以这里改成 round 条目（真机形状不变：{ "<goalId>": [条目…] }）。
 * 旧判据 detectRepetition 仍保留在 stuck.js，但**不再驱动拦截**。
 */
function seedActions(dir, sessionId, times) {
    const round = (turn) => ({
        goalId: sessionId,
        revision: 0,
        at: Date.now() + turn,
        kind: 'round',
        from: null,
        to: null,
        reason: '第 N 轮没进展',
        by: 'model',
        intent: '修账本并发写',
        outcome: 'no-progress',
        effectiveOutcome: 'no-progress',
        suspicious: false,
    });
    const list = Array.from({ length: times }, (_, i) => round(i + 1));
    fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify({ [sessionId]: list }), 'utf8');
}

test('★★ t79 行为：同一 intent 连续 3 轮没进展 → 提醒级判据真的命中（注入提醒 + 记欠账）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-rep-'));
    try {
        const sessionId = 's-rep-e2e';
        seedActions(dir, sessionId, 3);
        const { ctx, handlers } = makeCtx();
        // ★ t79：提醒阈值 = 3（默认值），3 轮同 intent 未进展 → 只提醒、不拦。
        const service = apply(ctx, { stateDir: dir, stuck: { enabled: true, threshold: 3, action: 'research' } });
        const pre = handlers.get('agent/pre-step');
        const out = await pre(prePayload(sessionId, 4), async () => userDecision());
        const injected = (out.messages ?? []).slice(1).map((m) => String(m?.content?.[0]?.text ?? '')).join('\n');
        assert.ok(injected.includes('【轮次控制】'),
            '★★ 提醒级判据必须真的命中并注入提醒（被 catch 吞掉时这里是空的）。实际注入：' + injected.slice(0, 160));
        const debts = await service.debts.list(sessionId);
        const repDebts = debts.filter((debt) => String(debt.content ?? '').includes('轮次控制'));
        assert.equal(repDebts.length, 1, '★★ 命中时必须记一条「轮次控制」欠账（不是只喊一句）');
        assert.match(String(repDebts[0].content), /修账本并发写/u, '★ 欠账里要点名是哪件事（intent）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ t36 反证：同一动作只有 2 次（不足阈值 3）→ 不命中、不记欠账', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-rep-under-'));
    try {
        const sessionId = 's-rep-under';
        seedActions(dir, sessionId, 2);
        const { ctx, handlers } = makeCtx();
        const service = apply(ctx, { stateDir: dir, stuck: { enabled: true, threshold: 9, action: 'research' } });
        const pre = handlers.get('agent/pre-step');
        const out = await pre(prePayload(sessionId, 3), async () => userDecision());
        const injected = (out.messages ?? []).slice(1).map((m) => String(m?.content?.[0]?.text ?? '')).join('\n');
        assert.equal(injected.includes('【轮次控制】'), false, '★ 不足 3 次不许命中');
        const debts = await service.debts.list(sessionId);
        assert.equal(debts.filter((debt) => String(debt.content ?? '').includes('同一个动作')).length, 0,
            '★ 不足 3 次不许记欠账');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── t39 全仓接线（把 t36 的单模块检查推广到 src 下每个模块）─────────────────
/** 读 src 下全部模块（文件名 → 源码文本）。 */
function readSrcModules() {
    const dir = fileURLToPath(new URL('../src/', import.meta.url));
    const out = new Map();
    for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.js')) continue;
        out.set(name, fs.readFileSync(path.join(dir, name), 'utf8'));
    }
    return out;
}

/**
 * 每个模块导出哪些名字（`export function` / `export const` / `export class` / `export {…}` / `export async function`）。
 *
 * @param {string} text 源码。
 * @returns {string[]} 导出名（去重）。
 */
function exportsOf(text) {
    const names = new Set();
    for (const match of text.matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gu)) {
        names.add(match[1]);
    }
    for (const match of text.matchAll(/export\s*\{([^}]*)\}/gu)) {
        for (const part of String(match[1]).split(',')) {
            const name = part.split(' as ').pop().trim();
            if (name !== '') names.add(name);
        }
    }
    return [...names];
}

/**
 * 一个模块里「从别的模块 import 进来的名字」（只认相对路径 `./x.js`）。
 *
 * @param {string} text 源码。
 * @returns {Set<string>} 导入名集合。
 */
function importedNamesOf(text) {
    const names = new Set();
    for (const match of text.matchAll(/import\s+([^;]+?)\s+from\s+'(\.\/[^']+)'/gu)) {
        const clause = String(match[1]);
        const braced = /\{([^}]*)\}/u.exec(clause);
        if (braced) {
            for (const part of String(braced[1]).split(',')) {
                const name = part.split(' as ')[0].trim();
                if (name !== '') names.add(name);
            }
        }
        const dflt = clause.replace(/\{[^}]*\}/u, '').replace(/,/gu, ' ').trim();
        if (/^[A-Za-z_$][\w$]*$/u.test(dflt)) names.add(dflt);
    }
    return names;
}

/**
 * 本模块里「自己定义」的名字（函数 / 常量 / 类 / 形参 / 导入）：用于排除本地名字。
 *
 * @param {string} text 源码。
 * @returns {Set<string>} 本地名字集合。
 */
function localNamesOf(text) {
    const names = new Set();
    for (const match of text.matchAll(/(?:^|[^\w$.])(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gu)) {
        names.add(match[1]);
    }
    for (const match of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gu)) {
        names.add(match[1]);
    }
    for (const match of text.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}/gu)) {
        for (const part of String(match[1]).split(',')) {
            const name = part.split(':').pop().trim();
            if (name !== '') names.add(name);
        }
    }
    return names;
}

/**
 * 把注释与**字符串字面量**抹成空格（保留换行，行号不变）。
 *
 * ★ 为什么必须抹：本仓有两类东西会骗过朴素的文本扫描 ——
 *   ① import 名单里夹着 `// ★★ t30：…` 这种注释（注释被当成名字的一部分，真名字反而认不出）；
 *   ② `src/client.js` 里有**代码模板字符串**（`'      apply(ctx) {'`），
 *      里面那些 `xxx(` 根本不是调用，扫到就是假红。
 *   两条都是我在写这条守卫时实测撞上的假阳性 —— 记在这里，别再加回来。
 *
 * @param {string} text 源码。
 * @returns {string} 抹掉注释与字符串后的源码（等长、行数不变）。
 */
function stripNoise(text) {
    const chars = [...text];
    const blank = (from, to) => {
        for (let i = from; i < to && i < chars.length; i += 1) {
            if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
        }
    };
    let i = 0;
    while (i < chars.length) {
        const ch = chars[i];
        const next = chars[i + 1];
        if (ch === '/' && next === '/') {
            const end = text.indexOf('\n', i);
            blank(i, end < 0 ? chars.length : end);
            i = end < 0 ? chars.length : end;
            continue;
        }
        if (ch === '/' && next === '*') {
            const end = text.indexOf('*/', i + 2);
            blank(i, end < 0 ? chars.length : end + 2);
            i = end < 0 ? chars.length : end + 2;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            let j = i + 1;
            while (j < chars.length) {
                if (chars[j] === '\\') { j += 2; continue; }
                if (chars[j] === ch) break;
                j += 1;
            }
            blank(i + 1, j);
            i = j + 1;
            continue;
        }
        i += 1;
    }
    return chars.join('');
}

/**
 * 只抹**注释**（字符串原样保留）—— 用来读 import 路径、导出名。
 *
 * ★ 为什么不能连字符串一起抹：`from './ledger.js'` 里的路径**就是字符串**，
 *   抹掉之后 import 一条都读不出来，整条守卫会变成「所有名字都缺导入」的假红（实测撞过）。
 *
 * @param {string} text 源码。
 * @returns {string} 去掉注释的源码（等长、行数不变）。
 */
function stripComments(text) {
    const chars = [...text];
    const blank = (from, to) => {
        for (let i = from; i < to && i < chars.length; i += 1) {
            if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
        }
    };
    let i = 0;
    while (i < chars.length) {
        const ch = chars[i];
        const next = chars[i + 1];
        if (ch === '/' && next === '/') {
            const end = text.indexOf('\n', i);
            blank(i, end < 0 ? chars.length : end);
            i = end < 0 ? chars.length : end;
            continue;
        }
        if (ch === '/' && next === '*') {
            const end = text.indexOf('*/', i + 2);
            blank(i, end < 0 ? chars.length : end + 2);
            i = end < 0 ? chars.length : end + 2;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            let j = i + 1;
            while (j < chars.length) {
                if (chars[j] === '\\') { j += 2; continue; }
                if (chars[j] === ch) break;
                j += 1;
            }
            i = j + 1;   // ★ 字符串**跳过不抹**
            continue;
        }
        i += 1;
    }
    return chars.join('');
}

/**
 * ★★ t39：**全仓接线完整性**检查（纯函数，源码文本进、违规列表出）。
 *
 * 判据：某个名字**是别的模块导出的**，本模块**真的调用了它**（`name(`），
 *   可本模块既没 import 它、也没自己定义它 → 运行时会抛 `ReferenceError`。
 *
 * ★ 为什么要有这一条：2026-11-09 `detectRepetition` 就是这样死的 ——
 *   `stuck.js` 好好导出着，`index.js` 也在调，只是**导入语句里漏了它**，
 *   而异常又被 catch 吞成「本轮按未触发处理」。**纯函数单测全绿，功能是死的。**
 *
 * @param {Map<string, string>} modules 文件名 → 源码。
 * @returns {{file: string, line: number, name: string, owner: string}[]} 违规清单。
 */
function checkRepoWiring(modules) {
    const noiseFree = new Map();      // 注释 + 字符串都抹掉 → 用来找**调用点**
    const commentFree = new Map();    // 只抹注释、**保留字符串** → 用来读 import 路径与导出名
    for (const [file, text] of modules) {
        noiseFree.set(file, stripNoise(text));
        commentFree.set(file, stripComments(text));
    }

    const owners = new Map();   // 导出名 → 提供它的文件（可能多个）
    for (const [file, text] of commentFree) {
        for (const name of exportsOf(text)) {
            const list = owners.get(name) ?? [];
            list.push(file);
            owners.set(name, list);
        }
    }

    const violations = [];
    for (const [file, text] of noiseFree) {
        const imported = importedNamesOf(commentFree.get(file) ?? '');
        const local = localNamesOf(commentFree.get(file) ?? '');
        const lines = text.split(/\r?\n/u);
        lines.forEach((line, index) => {
            for (const match of line.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/gu)) {
                const name = match[1];
                if (!owners.has(name)) continue;                      // 不是别处导出的
                if (owners.get(name).includes(file)) continue;        // 本模块自己导出的（自用合法）
                if (imported.has(name) || local.has(name)) continue;  // 已导入 / 本地定义
                violations.push({ file, line: index + 1, name, owner: owners.get(name).join(', ') });
            }
        });
    }
    return violations;
}

test('★★ t39 全仓接线：调用了别的模块导出的名字，就必须真的 import 进来', async () => {
    const modules = readSrcModules();
    assert.ok(modules.size >= 10, `★ 至少要扫到 10 个模块，实际 ${modules.size}`);
    const violations = checkRepoWiring(modules);
    const text = violations.map((v) => `${v.file}:${v.line} 调用了 ${v.name}（由 ${v.owner} 导出）但没导入`);
    assert.deepEqual(text, [],
        `★★ 接线断裂 ${text.length} 处（运行时会 ReferenceError，再被 catch 吞掉）：\n` + text.join('\n'));
});

test('★★ t39 全仓接线复现：把 detectRepetition 从 index.js 的导入里删掉 → 必须红并点名', async () => {
    const modules = readSrcModules();
    const indexSrc = modules.get('index.js');
    assert.ok(indexSrc, '★ 必须能读到 src/index.js');
    assert.ok(/import\s*\{[^}]*detectRepetition/u.test(indexSrc), '★ 前提：它本来是在导入名单里的');

    // ★ 只改**内存里的文本**，一个字节都不写盘（本单不改任何 src 文件）。
    const broken = indexSrc.replace(/(import\s*\{[^}]*?)\bdetectRepetition\s*,\s*/u, '$1');
    assert.notEqual(broken, indexSrc, '★ 反证必须真的改动到导入语句');
    const mutated = new Map(modules);
    mutated.set('index.js', broken);

    const violations = checkRepoWiring(mutated);
    const hit = violations.filter((item) => item.file === 'index.js' && item.name === 'detectRepetition');
    assert.ok(hit.length >= 1, '★★ 删掉导入后必须报出 detectRepetition 的接线断裂（这就是 2026-11-09 那个 bug）');
    assert.ok(hit[0].line > 0, '★ 必须点名行号');
    assert.ok(hit[0].owner.includes('stuck.js'), '★ 必须点名是谁导出的');

    // ★ 恢复原文 → 违规必须消失（证明报的是这次的改动，不是永远在报）
    const restored = checkRepoWiring(modules);
    assert.equal(restored.filter((item) => item.name === 'detectRepetition').length, 0, '★ 恢复后必须干净');
});