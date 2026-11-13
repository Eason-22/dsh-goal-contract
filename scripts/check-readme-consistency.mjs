#!/usr/bin/env node
/**
 * README 一致性守卫：README 里两处「跟同一份文档的表格 / 面板实际文案」对不上的措辞。
 *
 * ★ 为什么要有这个脚本（2026-11-13）：
 *   这两处以前**记过账、标成 done，但字面没改** —— 账本说做完了，文档里那句话还在原样。
 *   所以「记得改」靠不住，得有一条**能判定成败**的命令：退出码 0 = 两处都对得上。
 *
 * ★ 判定的两处（都不是把一句写死的话抄一遍，而是**从真相那边算出来再比**）：
 *
 *   ① 模型选型第 4 条（README「模型选型」一节的选型条件 4）
 *      真相 = **同一节那张表格**：把「能正常产出 JSON 的候选」（排除 JSON 畸形 / 全部超时）
 *      挑出来，谁准确率最低谁才是「最低」。README 那条必须：
 *        · 点名那个模型（表格变了，README 必须跟着变）；
 *        · 说「准确率最低」时**必须带上限定语**（限定在「能正常产出 JSON 的候选」里）——
 *          不带限定就等于跟表格字面打架（XingChen 29B 25% 比 R1 58% 更低，只是它输出 JSON 畸形）。
 *
 *   ② 面板「验收未完成」文案（README 能力表「验收可勾选（结案）」那一行）
 *      真相 = **`src/client.js` 里面板真的显示的那句话**（`acceptance-pending` 那段模板）。
 *      README 必须**逐字**引用它（数字位统一写成 N）。
 *
 * ★ 口径（**只校验、不写盘**）：
 *   · 退出码 0 = 两处都对得上；1 = 至少一处漂回去了（打印中文原因）。
 *   · 零第三方依赖：只用 node 内置模块（fs / path / url）。
 *   · **不 import 任何仓内模块** —— 它是独立叶子脚本，不进 src/ 的任何调用链。
 *
 * 用法：
 *     node scripts/check-readme-consistency.mjs
 * 退出码：0 = 一致；1 = 不一致（打印中文原因）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const README_PATH = path.join(PLUGIN_ROOT, 'README.md');
const CLIENT_PATH = path.join(PLUGIN_ROOT, 'src', 'client.js');

/** README 里那条要限定范围的结论。 */
const CLAIM = '准确率最低';
/** 面板从来没有过这句（旧措辞），出现在 README 里就是漂回去了。 */
const LEGACY_PENDING = '还差 N 条';
/** 「能正常产出 JSON 的候选」的各种写法 —— 认这些就算带了限定。 */
const SCOPE_PHRASES = [
    '能正常产出 JSON 的候选',
    '能正常输出 JSON 的候选',
    '能产出合法 JSON 的候选',
    '正常产出 JSON 的候选',
];
/** 表格里被排除的行：输出 JSON 畸形 / 全部超时 / 压根没产出 → 不算「能正常产出 JSON 的候选」。 */
const NOT_JSON_CAPABLE = /畸形|超时|解析失败|无法产出|没产出/;

const problems = [];
const passed = [];

function readText(filePath, label) {
    try {
        return fs.readFileSync(filePath, 'utf8');
    } catch (err) {
        problems.push(`${label} 读不到：${filePath}（${err.message}）`);
        return null;
    }
}

const readme = readText(README_PATH, 'README.md');
const client = readText(CLIENT_PATH, 'src/client.js');
const readmeLines = readme === null ? [] : readme.split(/\r?\n/);

/**
 * 取一段源码里的「引号字面量」，按出现顺序返回（模板字符串 `…` 与普通字符串 '…' 都算）。
 * 遇到另一种引号就收尾当前字面量、另开一个 —— 免得把两段代码粘成一个字面量。
 */
function quotedLiterals(text) {
    const out = [];
    let quote = null;
    let buf = '';
    for (const ch of text) {
        if (quote === null) {
            if (ch === "'" || ch === '"' || ch === '`') {
                quote = ch;
                buf = '';
            }
            continue;
        }
        if (ch === quote) {
            out.push(buf);
            quote = null;
            buf = '';
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            out.push(buf);
            quote = ch;
            buf = '';
            continue;
        }
        buf += ch;
    }
    return out;
}

/**
 * 从面板源码里抠出某个 data-role 那一段的第一句**中文**文案（= 面板真身）。
 * 返回 null = 抠不到（面板结构变了 → 守卫必须报出来，不许悄悄放过）。
 */
function panelTextFor(src, role) {
    const marker = `'data-role': '${role}'`;
    const idx = src.indexOf(marker);
    if (idx === -1) return null;
    const slice = src.slice(idx + marker.length, idx + marker.length + 400);
    const hit = quotedLiterals(slice).find((s) => /[\u4e00-\u9fff]/.test(s));
    return hit === undefined ? null : hit.trim();
}

/** 一行里限定语出现在哪儿（没有则 -1）。 */
function scopeIndex(line) {
    let best = -1;
    for (const phrase of SCOPE_PHRASES) {
        const i = line.indexOf(phrase);
        if (i !== -1 && (best === -1 || i < best)) best = i;
    }
    return best;
}

/** 表格里的模型名 → 可以接受的各种写法（允许 README 用简称，如 R1）。 */
function modelAliases(name) {
    const cleaned = name.replace(/[*`_]/g, '').split(/[（(]/)[0].trim();
    const tokens = cleaned.split('-').map((t) => t.trim()).filter((t) => t.length > 0);
    const aliases = new Set();
    for (let i = 0; i < tokens.length; i++) {
        for (let j = i; j < tokens.length; j++) {
            const seg = tokens.slice(i, j + 1).join('-');
            if (!/\d/.test(seg)) continue;       // 必须带数字（参数量 / 版本）
            if (!/[A-Za-z]/.test(seg)) continue;  // 必须带字母，纯数字不算
            aliases.add(seg);
        }
    }
    return [...aliases];
}

/** 解析 README「模型选型」那节的实测数据表。 */
function parseModelTable(text) {
    const lines = text.split(/\r?\n/);
    const headerIdx = lines.findIndex((l) => /^\s*\|\s*模型\s*\|\s*准确率/.test(l));
    if (headerIdx === -1) return null;
    const rows = [];
    for (let i = headerIdx + 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line.startsWith('|')) break;   // 表到头了
        const cells = line.split('|').slice(1, -1).map((c) => c.trim());
        if (cells.length < 4) continue;
        const pct = cells[1].match(/(\d+(?:\.\d+)?)\s*%/);
        rows.push({
            name: cells[0],
            accuracy: pct === null ? null : Number(pct[1]),
            latency: cells[2],
            note: cells[3],
        });
    }
    return rows;
}

/** —— ① 模型选型第 4 条：跟同页表格对得上吗 —— */
function checkModelSelection() {
    if (readme === null) return;
    const before = problems.length;
    const rows = parseModelTable(readme);
    if (rows === null) {
        problems.push('README 里找不到「模型选型」那节的实测数据表（表头 `| 模型 | 准确率 | …`）');
        return;
    }
    const capable = rows.filter((r) => r.accuracy !== null
        && !NOT_JSON_CAPABLE.test(`${r.note} ${r.latency}`));
    if (capable.length === 0) {
        problems.push('README 的模型表里挑不出「能正常产出 JSON 的候选」（全被排除或全无准确率）—— 无法判定第 4 条');
        return;
    }
    const lowest = capable.slice().sort((a, b) => a.accuracy - b.accuracy)[0];
    const aliases = modelAliases(lowest.name);

    // (1) 第 4 条必须点名表格里「能正常产出 JSON 的候选」中准确率最低的那个模型。
    const condLine = readmeLines.find((l) => /^\s*4\.\s+\*\*不用推理模型\*\*/.test(l));
    if (condLine === undefined) {
        problems.push('README 里找不到模型选型的第 4 条选型条件（`4. **不用推理模型**`）');
    } else if (!aliases.some((a) => condLine.includes(a))) {
        problems.push(
            `README 第 4 条选型条件没有点名表格里准确率最低的候选：${lowest.name}（${lowest.accuracy}%）`
            + `—— 表格里「能正常产出 JSON 的候选」中它最低（可接受的说法：${aliases.join(' / ')}）`,
        );
    }

    // (2) 「准确率最低」这个说法 wherever 出现，都必须带限定语（限定在「能正常产出 JSON 的候选」里）。
    readmeLines.forEach((line, i) => {
        const claimIdx = line.indexOf(CLAIM);
        if (claimIdx === -1) return;
        const scopeIdx = scopeIndex(line);
        if (scopeIdx === -1) {
            problems.push(
                `README 第 ${i + 1} 行的「${CLAIM}」没有限定范围 —— 与同页表格字面冲突`
                + '（表里 XingChen 29B 是 25%、Qwen3.5-4B 全部超时、R1 是 58%），'
                + '必须限定在「能正常产出 JSON 的候选」里',
            );
        } else if (scopeIdx > claimIdx) {
            problems.push(
                `README 第 ${i + 1} 行的「${CLAIM}」限定语写在了结论后面 —— 读起来仍然是无条件断言`,
            );
        }
    });

    if (problems.length === before) {
        passed.push(
            `① 模型选型第 4 条：点名了表格里「能正常产出 JSON 的候选」中准确率最低的 `
            + `${lowest.name}（${lowest.accuracy}%），「${CLAIM}」已限定在「能正常产出 JSON 的候选」里`,
        );
    }
}

/** —— ② 面板未完成态文案：README 逐字引用了吗 —— */
function checkPanelQuote() {
    if (readme === null || client === null) return;
    const pendingRaw = panelTextFor(client, 'acceptance-pending');
    const doneRaw = panelTextFor(client, 'acceptance-done');
    if (pendingRaw === null) {
        problems.push('在 src/client.js 里抠不到面板「验收未完成」的文案（data-role: acceptance-pending）—— README 无从逐字核对');
        return;
    }
    // 数字位统一写成 N：README 与面板都写 N，人才对得上。
    const pending = pendingRaw.replace(/\$\{[^}]*\}/g, 'N');

    const row = readmeLines.find((l) => l.includes('验收可勾选') && l.includes('结案'));
    if (row === undefined) {
        problems.push('README 里找不到能力表「验收可勾选（结案）」那一行 —— 无法核对面板文案');
        return;
    }
    if (!row.includes(pending)) {
        problems.push(
            `README「验收可勾选（结案）」那一行没有逐字引用面板原文「${pending}」`
            + '（面板真身：src/client.js）',
        );
    }
    if (row.includes(LEGACY_PENDING)) {
        problems.push(
            `README「验收可勾选（结案）」那一行还留着旧措辞「${LEGACY_PENDING}」—— 面板没有这句话`,
        );
    }
    if (doneRaw !== null && !row.includes(doneRaw)) {
        problems.push(
            `README「验收可勾选（结案）」那一行没有逐字引用面板原文「${doneRaw}」`
            + '（面板真身：src/client.js）',
        );
    }
    if (row.includes(pending) && !row.includes(LEGACY_PENDING)) {
        passed.push(`② 能力表「验收可勾选（结案）」逐字引用了面板原文「${pending}」`);
    }
}

checkModelSelection();
checkPanelQuote();

if (problems.length > 0) {
    process.stderr.write(`[dsh-goal-contract] README 一致性检查未通过（${problems.length} 处）：\n`);
    for (const p of problems) process.stderr.write(`  ✗ ${p}\n`);
    process.exit(1);
}

for (const p of passed) process.stdout.write(`[dsh-goal-contract] ✓ ${p}\n`);
process.stdout.write('[dsh-goal-contract] README 两处措辞与同页表格 / 面板文案一致。\n');
process.exit(0);
