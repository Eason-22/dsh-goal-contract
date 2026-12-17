/**
 * ★★★ t194（机制一 / 机制二 / 机制三 + 第十二轮审查 F1/F2/F3）——
 *   **模型可见文案单源 + 示例可照抄可跑通 + 写侧未知字段一律拒**。
 *
 * ★ 这三条是**机制**，不是一个个补丁：
 *   ① **文案单源**：模型看得见的那句话，源码里只允许有一份（手抄两份 ⇒ 两份一起过期 ⇒
 *      「两份一字不差」那道守卫照样绿，而模型照着过期那份写出来的调用**当场被拒**）。
 *   ② **示例可照抄可跑通**：示例不是伪代码，是**真的工具参数** ⇒ 用例直接把它调给工具跑一遍；
 *      少一个字段、或者字段被静默丢掉，当场红。
 *   ③ **写侧未知字段一律拒**：静默丢字段是「说明与实现不符 / 示例照抄跑不通」的**总根源**
 *      （第十二轮审查 F1：判据挂在里程碑层 ⇒ declare 报 ok、契约里 acceptance:[]）。
 *
 * ★ 本轮三条发现都**做成机制的用例**（不单独打补丁）：
 *   F1 里程碑层带 judge/checks 的示例 ⇒ 必须被「示例可照抄」用例抓出来；
 *   F2 守卫的扫描范围必须**递归**并**报告扫了几个文件**（写死 32 这种会被机制当场发现）；
 *   F3 占位符识别只认**单一常量**的形态（不许用「尖括号带中文」那种启发式）。
 *
 * ★ t209（补 t205 的洞）：机制一原来只扫「工具说明 + 顶层参数说明」48 段、按 `[。；！？\n]` 切句，
 *   而本仓文案是「★ 子句 + ★ 子句」链式拼接 ⇒ 39% 的句子一个来源都指不回去（手抄进 src 也不红）。
 *   现在：扫描面 = **整棵参数树**（递归取全部 description，189 条）、切句认 **★ / • / 编号** 子句起点、
 *   载体认 **`+` 拼接与 `${…}` / `+ 常量` 插值**；判据是「失明句子数 = 0」（读数现算，见下面的用例）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGoalToolDefinitions, evidencePlaceholderReasonOf } from '../src/tools.js';
import * as toolsModule from '../src/tools.js';
// ★★★ t217（F1）：面板与欠账模块也是「同一件事只有一种说法」的一部分 —— 它们的
//   对象形态文案表（`DEBT_ERROR_TEXT`）与 handler 内联长句以前完全不在扫描面上。
import * as clientModule from '../src/client.js';
import * as debtsModule from '../src/debts.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
    EVIDENCE_SLOT,
    EVIDENCE_SLOT_TOKENS,
    MODEL_TEXT,
    NEXT_STEPS,
    copyableExampleText,
} from '../src/accept-precheck.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 递归列出 src 下的全部 .js（**必须递归** —— 第十二轮审查 F2：非递归 ⇒ src/upstream 扫不到）。 */
function listSrcFiles(dir = path.join(ROOT, 'src'), out = []) {
    for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        if (fs.statSync(full).isDirectory()) listSrcFiles(full, out);
        else if (name.endsWith('.js')) out.push(full);
    }
    return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// t209 机制一的扫描器：**整棵参数树** + **链式子句** + **认得出「拼接/插值」的载体**
//
// ★ 为什么要换（t205 审查的两条实测，都在本文件里有反证）：
//   ① 旧扫描面只取「工具 description + 顶层参数 description」= 48 段；参数树里有 189 段
//      description，其中 141 段不在面上（checks / judge / rubric / claim 这些模型真会读的说明）。
//   ② 旧切句按 `[。；！？\n]` 切，而本仓文案是「★ 子句 + ★ 子句」链式拼接、子句之间没有终止符
//      ⇒ 相邻子句被粘成一句 ⇒ 这句在任何单份字面量里都不存在 ⇒ **永不判重**
//      （实测 252 句里 99 句 = 39% 一个来源都指不回去）。
// ★ 现在的口径（三条，全部由算法现算，读数写进断言消息，不许写死）：
//   ① 可见面 = 工具 description + **递归取到的全部 description** + 文案表/回落表里的每一条字符串；
//   ② 子句 = 在终止符（。；！？换行）**和**子句起点（★ / • / ① / （1） / 1.）处切开；
//   ③ 载体 = 源码里的一条字符串字面量：把 `${…}` 与 `+ 常量` 都当成「运行时才会定的洞」，
//      并把 `'A' + 'B'` 这种**连续拼接**合成一份 ⇒ 「A。B」不再因为被拼起来而失明。
//   ④ 判据：可见子句里「一个载体都指不回去」的句子数 = 0（失明 = 守卫看不见 = 手抄也不报）。
// ═══════════════════════════════════════════════════════════════════════════

/** 插件自己的工具定义（4 个注册名；每次现建，避免用例之间串状态）。 */
function buildGoalDefinitions() {
    return buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    });
}

/**
 * 递归取参数树里的**全部** description（t209：旧实现只取顶层 ⇒ 141 段看不见）。
 *
 * @param {unknown} node 参数 schema 的任意一层。
 * @param {{path: string, text: string}[]} out 收集结果（带属性路径，便于断言「深层也扫到了」）。
 * @param {string} [pathStr] 当前路径。
 */
function collectDescriptions(node, out, pathStr = 'parameters') {
    if (node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        node.forEach((value, index) => collectDescriptions(value, out, `${pathStr}[${index}]`));
        return;
    }
    for (const [key, value] of Object.entries(node)) {
        if (key === 'description' && typeof value === 'string') {
            out.push({ path: `${pathStr}.description`, text: value });
            continue;
        }
        collectDescriptions(value, out, `${pathStr}.${key}`);
    }
}

/** 递归取一个值里的**全部字符串**（文案表 / 回落表：不再 JSON.stringify ⇒ 不会被转义粘成一句）。 */
function collectStrings(node, out) {
    if (typeof node === 'string') { out.push(node); return; }
    if (node == null || typeof node !== 'object') return;
    for (const value of Array.isArray(node) ? node : Object.values(node)) collectStrings(value, out);
}

/**
 * ★★★ t217（F1）：递归取一个**导出值**里的全部字符串，并带上「属性路径」。
 *
 * ★ 为什么要带路径：红了要能一眼看出「是哪张表的哪一项与另一处重复」，
 *   只给一句文本，人还得自己去仓里搜。
 *
 * @param {unknown} node 导出值（可能是字符串 / 数组 / 对象 / 冻结对象）。
 * @param {string} pathStr 当前属性路径（`DEBT_ERROR_TEXT.evidence-required`）。
 * @param {{where: string, text: string}[]} out 收集结果。
 */
function collectNamedStrings(node, pathStr, out) {
    if (typeof node === 'string') {
        // ★ 只收**给中文用户看的话**：标识符（`text-repeat-interrupted`）、
        //   路由（`/api/…/locate`）、英文错误码跨文件各有一份是**正常的**
        //   （同一套常量名/路由本来就是同一个东西），把它们判成「手抄」只会制造噪音。
        if (!/[\u4e00-\u9fff]/u.test(node)) return;
        out.push({ where: `PANEL:${pathStr}`, text: node });
        return;
    }
    if (node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        node.forEach((value, index) => collectNamedStrings(value, `${pathStr}[${index}]`, out));
        return;
    }
    for (const [key, value] of Object.entries(node)) collectNamedStrings(value, `${pathStr}.${key}`, out);
}

/**
 * 模型看得见的**整面**（t209）。
 *
 * @returns {{segments: {where: string, text: string}[], readings: object}} 可见面 + 读数。
 */
function modelVisibleSurface() {
    const defs = buildGoalDefinitions();
    const segments = [];
    let toolDescriptions = 0;
    let paramDescriptions = 0;
    let legacyTopLevelParams = 0;
    for (const tool of defs) {
        segments.push({ where: `${tool.name}.description`, text: String(tool.description ?? '') });
        toolDescriptions += 1;
        // ★ 旧口径只数这一层（顶层参数）—— 保留这个读数，用来证明「扩面的倍数」不是写死的。
        legacyTopLevelParams += Object.keys(tool.parameters?.properties ?? {}).length;
        const nested = [];
        collectDescriptions(tool.parameters, nested);
        for (const entry of nested) {
            segments.push({ where: `${tool.name}.${entry.path}`, text: entry.text });
            paramDescriptions += 1;
        }
    }
    const textTable = [];
    collectStrings(MODEL_TEXT, textTable);
    collectStrings(NEXT_STEPS, textTable);
    textTable.forEach((text, index) => segments.push({ where: `MODEL_TEXT/NEXT_STEPS#${index}`, text }));
    // ★ t212：**运行期才会出现的渲染 / 拒绝 / 错误文案**也是模型可见面 ——
    //   从 tools.js 导出的文案常量里收（字符串 / 字符串数组；短枚举会被 MIN_UNIT 过滤掉）。
    const exportedTexts = [];
    for (const [name, value] of Object.entries(toolsModule)) {
        if (typeof value === 'string') exportedTexts.push({ where: `EXPORTED:${name}`, text: value });
        else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
            value.forEach((text, index) => exportedTexts.push({ where: `EXPORTED:${name}#${index}`, text }));
        }
    }
    segments.push(...exportedTexts);
    // ★★★ t217（F1）：**面板与欠账错误文案**也是「同一件事只有一种说法」的一部分 ——
    //   以前它们完全不在面上：对象形态的文案表（`DEBT_ERROR_TEXT`）与 handler 里的内联长句
    //   都扫不到 ⇒ 两处手抄也看不见（审查点名的 2 处就是这么漏掉的）。
    //   现在两个面都收：
    //   ① **导出值递归**：对象 / 数组里的每个字符串（`DEBT_ERROR_TEXT` 这种文案表就是对象）；
    //   ② **源码内联字面量**：面板与欠账模块里 ≥ {@link MIN_UNIT} 码点、含中文的内联串
    //      （handler 里直接写死的那种）。
    const panelExports = [];
    for (const moduleExports of [clientModule, debtsModule]) {
        for (const [name, value] of Object.entries(moduleExports)) {
            collectNamedStrings(value, `${name}`, panelExports);
        }
    }
    // ★ `strict: false` —— 面板/内联文案这两类**只判「跨文件」**重复（见 {@link sourceFilesOf}）：
    //   同一份文件里同一个 UI 串出现两次是正常写法（改的时候跳不出这个文件），
    //   而它们在模型可见面之外（用户看得到），拿模型面的**逐份去重**尺子会制造大量噪音。
    segments.push(...panelExports.map((one) => ({ ...one, strict: false })));
    const inlineTexts = [];
    for (const file of ['client.js', 'debts.js']) {
        for (const raw of literalsOf(fs.readFileSync(path.join(ROOT, 'src', file), 'utf8'))) {
            const text = String(raw ?? '');
            if (!/[\u4e00-\u9fff]/u.test(text)) continue;
            if (Array.from(text).length < MIN_UNIT) continue;
            // ★ 只要**句子**：必须带中文句末/分句标点（。；！？）。
            //   不这么滤的话，日志前缀（`[dsh-goal-contract] 面板渲染出错:`）、
            //   标识符（`text-repeat-interrupted`）、API 路径（`/api/…/locate`）
            //   都会进来 —— 它们跨文件重复是**正常的**（同一套常量名/路由），
            //   把它们也判「手抄」会让守卫被噪音淹没，最后被人关掉。
            if (!/[。；！？]/u.test(text)) continue;
            inlineTexts.push({ where: `INLINE:${file}`, text, strict: false });
        }
    }
    segments.push(...inlineTexts);
    return {
        segments,
        readings: {
            tools: defs.length,
            toolDescriptions,
            paramDescriptions,
            legacyTopLevelParams,
            textTableStrings: textTable.length,
            exportedTexts: exportedTexts.length,
            panelExports: panelExports.length,
            inlineTexts: inlineTexts.length,
            surfaceSegments: segments.length,
        },
    };
}

// ── 切句口径 ─────────────────────────────────────────────────────────────
/** 一句话至少这么长才算「模型真会读的长句」（与旧用例一致：≥20 码点）。 */
const MIN_UNIT = 20;

/**
 * t209 的切句口径：终止符 + **子句起点**（★ / • / ① / （1） / 1.）。
 *
 * ★ 为什么不再只用 `[。；！？\n]`：本仓文案是「★ 子句 + ★ 子句」链式拼接，子句之间没有终止符
 *   ⇒ 粘出来的那「一句」在任何单份字面量里都不存在 ⇒ 永不判重（t205 的 39% 失明）。
 */
const CLAUSE_SPLIT = /[。；！？\n]+|(?=[★•▪◦●⓪①-⑳])|(?=[（(]\d+[)）])|(?=\d+[.、)）]\s)/u;

/**
 * 重复判据的**两种切句口径**（t212：判据扩到整棵树之后，两种都要过）。
 *
 * ★ 为什么两种都要：本仓文案既有「句号 / 分号」分句，也有「★ 子句」链式拼接 ——
 *   · 含分号那档能抓「两个说明共用一个前半句」（如 rubric 说明的公共前缀）；
 *   · 不含分号那档能抓「整句说明被手抄两份」（如验收条目 id 说明、证据命令说明）。
 *   只判一种都会漏掉另一类（t212 清掉的 3 处存量重复正好横跨这两档）。
 */
const DUPLICATE_SPLITS = [
    { name: '含分号（t194 原口径）', re: /[。；！？\n]+/u },
    { name: '不含分号（按句号 / 子句起点）', re: /[。！？\n]+|(?=[★•▪◦●⓪①-⑳])|(?=[（(]\d+[)）])|(?=\d+[.、)）]\s)/u },
];

/**
 * 把一个面切成句子。
 *
 * @param {string} text 可见文本。
 * @param {RegExp} split 切分口径。
 * @returns {string[]} ≥ {@link MIN_UNIT} 码点的句子（trim 过）。
 */
function splitUnits(text, split) {
    const out = [];
    for (const piece of String(text).split(split)) {
        const unit = piece.trim();
        if (Array.from(unit).length >= MIN_UNIT) out.push(unit);
    }
    return out;
}

// ── 源码字面量 → 「载体」 ────────────────────────────────────────────────
/** 把源码里的**注释**抹掉（只留活代码；行数不变）。 */
function codeWithoutComments(src) {
    let out = '';
    let i = 0;
    const n = src.length;
    while (i < n) {
        const ch = src[i];
        const next = src[i + 1];
        if (ch === '/' && next === '/') {
            while (i < n && src[i] !== '\n') { out += ' '; i += 1; }
            continue;
        }
        if (ch === '/' && next === '*') {
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
                out += src[i] === '\n' ? '\n' : ' ';
                i += 1;
            }
            out += '  ';
            i += 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const quote = ch;
            out += ch;
            i += 1;
            while (i < n) {
                if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
                out += src[i];
                if (src[i] === quote) { i += 1; break; }
                i += 1;
            }
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}

/** 源码里的**字符串字面量**（活代码里；t194 的原样实现，给「旧守卫」当对照组）。 */
function literalsOf(src) {
    const out = [];
    const text = codeWithoutComments(src);
    let i = 0;
    const n = text.length;
    while (i < n) {
        const ch = text[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            const quote = ch;
            let j = i + 1;
            let buf = '';
            while (j < n) {
                if (text[j] === '\\') { buf += text[j] + (text[j + 1] ?? ''); j += 2; continue; }
                if (text[j] === quote) break;
                buf += text[j];
                j += 1;
            }
            out.push(buf);
            i = j + 1;
            continue;
        }
        i += 1;
    }
    return out;
}

/** 收集一棵源码树里的**全部**旧口径字面量（给「旧守卫」当对照组）。 */
function legacyLiterals(srcRoot) {
    const out = [];
    for (const file of listSrcFiles(path.join(srcRoot, 'src'))) out.push(...literalsOf(fs.readFileSync(file, 'utf8')));
    return out;
}

/** 旧守卫的判据：一句可见的话，被**几份字面量**原样包含（不认拼接 / 插值）。 */
function legacyCarrierCount(sentence, literals) {
    return literals.filter((literal) => literal.includes(sentence)).length;
}

// ★ 模板串里的「洞」：`${…}` 与 `+ 常量` 在运行时会变成别的东西 ⇒ 比较时只认**固定文字**。
const TEMPLATE_HOLE = '\u0001';

/**
 * 解掉 JS 字符串字面量里的转义（`\n` / `\uXXXX` / `\\` …），但**保留 `${…}` 原样**（后面当洞）。
 */
function decodeEscapes(raw) {
    let out = '';
    let i = 0;
    while (i < raw.length) {
        const ch = raw[i];
        if (ch !== '\\') { out += ch; i += 1; continue; }
        const next = raw[i + 1];
        if (next === undefined) { out += '\\'; i += 1; continue; }
        if (next === 'n') { out += '\n'; i += 2; continue; }
        if (next === 't') { out += '\t'; i += 2; continue; }
        if (next === 'r') { out += '\r'; i += 2; continue; }
        if (next === 'u' && raw[i + 2] === '{') {
            const end = raw.indexOf('}', i + 3);
            out += String.fromCodePoint(parseInt(raw.slice(i + 3, end), 16));
            i = end + 1;
            continue;
        }
        if (next === 'u') { out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16)); i += 6; continue; }
        if (next === 'x') { out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 4), 16)); i += 4; continue; }
        out += next;
        i += 2;
    }
    return out;
}

/**
 * 一条字面量的**值**（模板串里的 `${…}` 换成 {@link TEMPLATE_HOLE}）。
 */
function literalValue(record) {
    const body = decodeEscapes(record.raw);
    if (record.quote !== '`') return body;
    let out = '';
    let i = 0;
    while (i < body.length) {
        if (body[i] === '$' && body[i + 1] === '{') {
            out += TEMPLATE_HOLE;
            i += 2;
            let depth = 1;
            while (i < body.length && depth > 0) {
                const ch = body[i];
                if (ch === '"' || ch === "'" || ch === '`') {
                    const quote = ch;
                    i += 1;
                    while (i < body.length) {
                        if (body[i] === '\\') { i += 2; continue; }
                        if (body[i] === quote) { i += 1; break; }
                        i += 1;
                    }
                    continue;
                }
                if (ch === '{') depth += 1;
                else if (ch === '}') depth -= 1;
                i += 1;
            }
            continue;
        }
        out += body[i];
        i += 1;
    }
    return out;
}

/**
 * 逐字符扫源码，只记**字符串字面量**（注释跳过、正则字面量跳过）。
 *
 * ★ 必须认正则：`/['"]/` 里面的引号不是字符串开始 —— 不认就会从那里开始一路错位
 *   （t209 实测：错位之后 rules.js 里的字面量全丢 ⇒ 一批句子假失明）。
 *
 * @param {string} src 源码。
 * @returns {{start: number, end: number, quote: string, raw: string}[]} 字面量位置与原文。
 */
function tokenizeSource(src) {
    const records = [];
    const n = src.length;
    let i = 0;
    let prevSig = '';
    const regexAllowedAfter = (ch) => ch === '' || '(,=:[!&|?{};+-*%~^<>'.includes(ch);
    while (i < n) {
        const ch = src[i];
        const next = src[i + 1];
        if (ch === '/' && next === '/') {
            while (i < n && src[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
            i += 2;
            continue;
        }
        if (ch === '/' && regexAllowedAfter(prevSig)) {
            i += 1;
            let inClass = false;
            while (i < n) {
                const c = src[i];
                if (c === '\\') { i += 2; continue; }
                if (c === '[') { inClass = true; i += 1; continue; }
                if (c === ']') { inClass = false; i += 1; continue; }
                if (c === '/' && !inClass) { i += 1; break; }
                if (c === '\n') break;
                i += 1;
            }
            prevSig = '/';
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const quote = ch;
            const start = i;
            let j = i + 1;
            let raw = '';
            while (j < n) {
                const c = src[j];
                if (c === '\\') { raw += c + (src[j + 1] ?? ''); j += 2; continue; }
                if (c === quote) { j += 1; break; }
                raw += c;
                j += 1;
            }
            records.push({ start, end: j, quote, raw });
            i = j;
            prevSig = quote;
            continue;
        }
        if (!/\s/u.test(ch)) prevSig = ch;
        i += 1;
    }
    return records;
}

/**
 * 两条字面量之间那段代码算什么：**原样拼接** / **常量插值（洞）** / 断开。
 *
 * ★ `'A' + 'B'` = 一段连续文字（exact）；`'A' + CONST + 'B'` = 中间是运行时值（洞）。
 *   认出来之后，「A」和「B」拼成的那句仍能指回**一个**来源（t205 的 39% 失明就卡在这里）。
 */
function mergeKind(between) {
    if (/^\s*\+\s*$/u.test(between)) return 'exact';
    if (/^\s*\+\s*[A-Za-z_$][\w$.]*(\s*\([^)]*\))?\s*\+\s*$/u.test(between)) return 'hole-then-literal';
    if (/^\s*\+\s*[A-Za-z_$][\w$.]*(\s*\([^)]*\))?\s*[,;)]/u.test(between)) return 'hole-tail';
    if (/^\s*\+\s*[A-Za-z_$][\w$.]*(\s*\([^)]*\))?\s*$/u.test(between)) return 'hole-tail';
    return 'none';
}

/** 把一段文字转成正则字面量。 */
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 建「载体索引」：每一条**连续字符串段**（含 `+` 拼接与常量插值）= 一个来源。
 *
 * @param {string} srcRoot 源码根（用例可以对**临时副本**跑变异，不碰真仓库）。
 * @param {RegExp} split 这条索引按哪种粒度切（覆盖判据用子句粒度；重复判据用旧句子粒度）。
 * @returns {{files: number, runs: number, sourceUnits: number, exact: Map<string, Set<number>>, holes: object[]}} 索引。
 */
function buildCarrierIndex(srcRoot, split) {
    const runs = [];
    let files = 0;
    for (const file of listSrcFiles(path.join(srcRoot, 'src'))) {
        files += 1;
        const source = fs.readFileSync(file, 'utf8');
        const records = tokenizeSource(source);
        let i = 0;
        while (i < records.length) {
            let text = literalValue(records[i]);
            let j = i;
            while (j + 1 < records.length) {
                const between = source.slice(records[j].end, records[j + 1].start);
                const kind = mergeKind(between);
                if (kind === 'exact') {
                    text += literalValue(records[j + 1]);
                    j += 1;
                    continue;
                }
                if (kind === 'hole-then-literal') {
                    text += TEMPLATE_HOLE + literalValue(records[j + 1]);
                    j += 1;
                    continue;
                }
                if (kind === 'hole-tail') { text += TEMPLATE_HOLE; break; }
                break;
            }
            runs.push({ file, text });
            i = j + 1;
        }
    }
    const exact = new Map();
    const holes = [];
    let sourceUnits = 0;
    runs.forEach((run, runIndex) => {
        for (const unit of splitUnits(run.text, split)) {
            const fixed = Array.from(unit.split(TEMPLATE_HOLE).join('')).length;
            if (fixed < 10) continue;   // 全是洞的片段指不到任何文字（不能当来源）
            sourceUnits += 1;
            if (!unit.includes(TEMPLATE_HOLE)) {
                if (!exact.has(unit)) exact.set(unit, new Set());
                exact.get(unit).add(runIndex);
                continue;
            }
            const pattern = unit.split(TEMPLATE_HOLE).map(escapeRegExp).join('[\\s\\S]*?');
            try {
                holes.push({ re: new RegExp(`^${pattern}$`, 'u'), runIndex });
            } catch {
                // 正则表达不出来的（罕见字符）跳过：宁少认一个来源，也不让守卫自己崩。
            }
        }
    });
    return { files, runs: runs.length, sourceUnits, exact, holes, runFiles: runs.map((run) => run.file) };
}

const CARRIER_INDEX_CACHE = new Map();

/** 同一棵树、同一粒度只建一次索引（用例里会反复查同一批句子）。 */
function carrierIndexFor(srcRoot, split) {
    const key = `${path.resolve(srcRoot)}|${split.source}`;
    if (!CARRIER_INDEX_CACHE.has(key)) CARRIER_INDEX_CACHE.set(key, buildCarrierIndex(srcRoot, split));
    return CARRIER_INDEX_CACHE.get(key);
}

/** 一句可见的话，能被**几个来源**生成（精确句直接查表；带洞句才跑正则）。 */
function sourceRunSetOf(unit, index) {
    const found = new Set(index.exact.get(unit) ?? []);
    for (const hole of index.holes) {
        if (hole.re.test(unit)) found.add(hole.runIndex);
    }
    return found;
}

/** 同上，但返回**来源个数**（旧的调用点用这个）。 */
function sourceRunsOf(unit, index) {
    return sourceRunSetOf(unit, index).size;
}

/**
 * 一句可见的话，被**几个文件**各写了一份。
 *
 * ★★★ t217（F1）：判据从「几个来源（run）」改成「**几个文件**」。
 *   为什么必须改：扫描面一扩到面板的内联文案，同一个文件里**正常的**重复就全进来了 ——
 *   `var(--dsw-alias-label-secondary)` 出现 56 次、`session.projections.faceOf(...)` 5 次…
 *   这些是**同一份文件里的同一个模块**，改的时候跳不出这个文件，谈不上「手抄两份」。
 *   真正的病是**跨文件**：面板写一份、服务端写一份 —— 改了一处，另一处不会跟着变，
 *   而「两份一字不差」那道老守卫照样绿（t217 F1 点名的 2 处正是这种）。
 *   ⇒ 判据 = 同一句在**≥2 个文件**里各有一份字面量。
 *
 * @param {string} unit 句子。
 * @param {object} index 载体索引（{exact, holes, runFiles}）。
 * @returns {Set<string>} 涉及的文件（相对路径）。
 */
function sourceFilesOf(unit, index) {
    const out = new Set();
    for (const runIndex of sourceRunSetOf(unit, index)) {
        const file = index.runFiles?.[runIndex];
        if (typeof file === 'string') out.add(file);
    }
    return out;
}

/**
 * 扫描 A（重复判据 / t212 扩到**整棵树**）：**同一句话**被手抄了多份。
 *
 * ★ 判句面 = **全部模型可见面**：工具说明 + 递归参数说明 + 文案表 / 回落表 +
 *   **导出文案常量**（渲染 / 拒绝 / 错误文案在运行期才会出现，但模型照样读得到）。
 *   不再只判旧的那 48 段 —— 漏掉一段就是留一个「手抄也不红」的洞。
 * ★ **两种切句口径都判**（见 {@link DUPLICATE_SPLITS}）：只判一种会漏掉另一类重复
 *   （t212 清掉的 5 处存量正好横跨两档：3 处在参数说明里，2 处是导出文案）。
 * ★ 判据红了就**把重复抽成常量**，不许把判据收窄回去（这条规矩写在 t212 的验收里）。
 */
function duplicateAudit(srcRoot) {
    const surface = modelVisibleSurface();
    const entries = [];
    const duplicates = [];
    for (const { name, re } of DUPLICATE_SPLITS) {
        const index = carrierIndexFor(srcRoot, re);
        for (const segment of surface.segments) {
            const strict = segment.strict !== false;
            for (const unit of splitUnits(segment.text, re)) {
                const files = sourceFilesOf(unit, index);
                const carriers = sourceRunsOf(unit, index);
                entries.push({ unit, carriers, files, split: name, strict });
                // ★ 模型可见面：**任何**重复都算手抄（t212 原口径，一个字没放松）；
                //   面板/内联文案：**跨文件**才算（见 {@link sourceFilesOf} 的注释）。
                const flagged = strict ? carriers > 1 : files.size > 1;
                if (flagged) {
                    duplicates.push({ unit, carriers, files: [...files].sort(), split: name, strict });
                }
            }
        }
    }
    const unique = [...new Map(duplicates.map((entry) => [entry.unit, entry])).values()];
    const firstIndex = carrierIndexFor(srcRoot, DUPLICATE_SPLITS[0].re);
    return {
        readings: {
            surfaceSegments: surface.segments.length,
            paramDescriptions: surface.readings.paramDescriptions,
            panelExports: surface.readings.panelExports,
            inlineTexts: surface.readings.inlineTexts,
            sourceFiles: firstIndex.files,
            sourceRuns: firstIndex.runs,
            sourceUnits: firstIndex.sourceUnits,
            units: entries.length,
        },
        entries,
        duplicates: unique,
        duplicated: unique.map((entry) => `${JSON.stringify(entry.unit.slice(0, 60))} ← ${entry.files.join(' ≡ ')}（${entry.split}）`),
    };
}

/**
 * 扫描 B（覆盖判据 / t209 新增）：**模型看得见的每一句，都指得回至少一个来源**。
 *
 * ★ 旧守卫只对「它自己看见的 48 段」做重复判定；面外的句子（141 段参数说明、链式子句）
 *   手抄进 src 也永远绿。这里直接把「失明句子数」当判据：必须是 0。
 */
function coverageAudit(srcRoot) {
    const surface = modelVisibleSurface();
    const index = carrierIndexFor(srcRoot, CLAUSE_SPLIT);
    const clauses = [];
    // ★ t217（F1）：「每一句都指得回一个来源」这条**只管模型可见面**（`strict`）。
    //   面板/内联文案（`strict: false`）是**给用户看**的 UI 串，它们常常是模板片段
    //   （`已豁免 ${rows.length} 条…` 这种），本来就不该按「模型会照抄的说明」去要求可溯源 ——
    //   把它们也算进这条判据，只会让读数从 0 变成几百，然后把守卫关掉。
    //   它们由 `duplicateAudit` 的**跨文件**那档管。
    for (const segment of surface.segments) {
        if (segment.strict === false) continue;
        clauses.push(...splitUnits(segment.text, CLAUSE_SPLIT));
    }
    const blind = [];
    for (const clause of clauses) {
        if (sourceRunsOf(clause, index) === 0) blind.push(clause);
    }
    return {
        segments: surface.segments.filter((segment) => segment.strict !== false),
        readings: {
            ...surface.readings,
            sourceFiles: index.files,
            sourceRuns: index.runs,
            sourceUnits: index.sourceUnits,
            clauses: clauses.length,
        },
        blind,
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// 机制一：模型可见文案只允许有一个来源
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 / t212 机制一：模型看得见的每句话，源码里只允许有一份（整棵树，手抄两份 ⇒ 当场红）', () => {
    const audit = duplicateAudit(ROOT);
    const files = listSrcFiles();
    // ★ 扫描范围必须**递归**（第十二轮审查 F2：readdir 非递归 ⇒ src/upstream 扫不到）。
    assert.ok(files.length > 30, `★★ 扫描范围必须递归（本次扫到 ${files.length} 个文件；src/upstream 那几个也要在里面）`);
    assert.ok(files.some((one) => one.includes(`${path.sep}upstream${path.sep}`)),
        '★★ src/upstream 必须在扫描范围里（第十二轮审查 F2：非递归 ⇒ 那 4 个文件全绿）');
    assert.equal(audit.readings.sourceFiles, files.length, '★ 索引里的文件数必须与现扫的一致（不许写死）');

    // ★ 判句面 = **整棵树**（t212）：不再只判旧的 48 段（读数现算，不许写死）。
    assert.ok(audit.readings.surfaceSegments > 400,
        `★★ 判句面必须是整棵树（实际 ${audit.readings.surfaceSegments} 段可见面 / `
        + `${audit.readings.paramDescriptions} 条参数说明）`);
    assert.ok(audit.readings.units > 300,
        `★ 两种切句口径合起来要切出足够多的句子（实际 ${audit.readings.units} 句）`);
    assert.ok(audit.readings.sourceRuns > 1000,
        `★ 载体要扫出真实条数（实际 ${audit.readings.sourceRuns} 条连续字符串段 / ${audit.readings.sourceUnits} 条句子）`);

    // ★ 判据：同一句模型看得见的话，被**几个来源**生成；>1 就是手抄了多份。
    assert.deepEqual(audit.duplicated, [],
        '★★ 模型可见的同一句话在源码里被手抄了多份 ⇒ 抽成**一个常量**（一处变了另一处不会跟着变，'
        + '「两份一字不差」那道守卫照样绿，模型照着过期那份写就会当场被拒）：\n' + audit.duplicated.join('\n'));
});

test('★★★ t212 机制一：3 处存量重复抽成常量之后，渲染文本必须逐字不变（对照断言）', () => {
    const texts = modelVisibleSurface().segments.map((segment) => segment.text);

    // ① rubric 说明：两处**只差**「缺省 = [这句话] / [claim]」，其余逐字相同。
    const rubricTexts = [...new Set(texts.filter((text) => text.startsWith('冻结的判据清单（judge=model 时必填')))]
        .sort();
    assert.deepEqual(rubricTexts, [
        '冻结的判据清单（judge=model 时必填；缺省 = [这句话]）。★ 评审只判这几条，拒绝时必须报得出**第几条**。',
        '冻结的判据清单（judge=model 时必填；缺省 = [claim]）。',
    ].sort(), '★★ rubric 说明渲染出来的文字必须与抽常量之前**逐字相同**（抽的只是来源，不是文案）');

    // ② 验收条目 id 说明：两处渲染同一句（常量被复用，文案没变）。
    const idText = '验收条目 id（里程碑内唯一；不给就自动补 a1、a2…）。';
    assert.equal(texts.filter((text) => text === idText).length, 2,
        `★★ 验收条目 id 说明在两处的渲染文本必须逐字相同（实际出现 ${texts.filter((text) => text === idText).length} 次）`);

    // ③ 证据命令说明：两处渲染同一句。
    const evidenceText = '★ 证据命令里不许出现 ; | &；一次只标一条。';
    const evidenceHits = texts.filter((text) => text.includes(evidenceText)).length;
    assert.ok(evidenceHits >= 2,
        `★★ 证据命令说明在两处说明里都要逐字出现（实际命中 ${evidenceHits} 处）`);
});

test('★★★ t209 机制一：扫描面 = 整棵参数树（失明句子数必须是 0，读数现算）', () => {
    const audit = coverageAudit(ROOT);
    const readings = audit.readings;

    // ① 扫描面确实扩到了**整棵参数树**（结构关系由算法保证，数字不写死）。
    //    ★ t217（F1）：再加上「面板/欠账的导出文案」与「面板/欠账的内联长句」两类 ——
    //      以前这两类完全不在面上，手抄看不见。
    assert.equal(readings.surfaceSegments,
        readings.tools + readings.paramDescriptions + readings.textTableStrings
        + readings.exportedTexts + readings.panelExports + readings.inlineTexts,
        '★ 可见面 = 工具说明 + 递归到的全部参数说明 + 文案表字符串 + 导出文案常量'
        + ' + 面板/欠账导出文案 + 面板/欠账内联长句（一个都不能漏）');
    // ★ 下限按当前 schema 现算（旧顶层口径的 2 倍），不写死历史数字：
    //   参数树删字段后仍须保证「递归确实多扫到东西」的实质判据不失守。
    const nestedDescriptionFloor = readings.legacyTopLevelParams * 2;
    assert.ok(readings.paramDescriptions > nestedDescriptionFloor,
        `★★ 参数树里的 description 必须**递归**取（实际 ${readings.paramDescriptions} 条；`
        + `旧口径只有顶层 ${readings.legacyTopLevelParams} 条；现算下限为旧顶层的 2 倍 = ${nestedDescriptionFloor}）`);
    assert.ok(readings.paramDescriptions > readings.legacyTopLevelParams * 3,
        `★★ 递归必须真的多扫到东西（顶层 ${readings.legacyTopLevelParams} 条 vs 全树 ${readings.paramDescriptions} 条）`);
    // ② 深层那几类说明（t205 点名的 checks / judge / rubric / claim）必须在面上。
    for (const field of ['checks', 'judge', 'rubric', 'claim']) {
        assert.ok(audit.segments.some((segment) => segment.where.includes('.milestones')
            && segment.where.endsWith(`.${field}.description`)),
        `★★ 参数树里的 ${field}.description 必须在扫描面上（t205：那 141 段以前根本不在面上）`);
    }
    // ③ 切句口径：链式子句要能切开（句子数比旧面多出来的是子句，不是靠写死）。
    assert.ok(readings.clauses > 300, `★ 全树要切出足够多的子句（实际 ${readings.clauses} 句）`);
    assert.ok(readings.clauses > readings.legacyTopLevelParams * 3,
        `★ 子句数必须远超旧的 48 段（实际 ${readings.clauses} 句 / 顶层参数说明 ${readings.legacyTopLevelParams} 条）`);
    // ④ 判据：**失明句子数 = 0**（这就是 t205 报的 39%：旧口径 252 句里 99 句指不回任何来源）。
    assert.deepEqual(audit.blind, [],
        `★★ t205：模型看得见的句子必须**每一句都指得回一个来源**（本面 ${readings.surfaceSegments} 段 / `
        + `${readings.paramDescriptions} 条参数说明 / ${readings.textTableStrings} 条文案表字符串 / 切成 ${readings.clauses} 句；`
        + `其中 ${audit.blind.length} 句一个来源都指不回去 ⇒ 手抄进 src 也不会红）：\n`
        + audit.blind.map((sentence) => JSON.stringify(sentence.slice(0, 80))).join('\n'));
});

test('★★★ t209 机制一（反证）：手抄一句**原先失明**的句子进 src ⇒ 必须红（旧守卫那时是绿的）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t209-'));
    try {
        fs.cpSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), { recursive: true });
        CARRIER_INDEX_CACHE.clear();

        const before = duplicateAudit(tmp);
        const oldLiterals = legacyLiterals(tmp);
        // ★ 目标句子由算法现挑，不写死：**旧守卫 0 份**（看不见）但**新守卫 1 份**（指得回来源）。
        // ★ 挑一句**不带引号/反引号/转义**的（这样「手抄」出来就是一份逐字相同的字面量，
        //   旧守卫也看得见它 —— 对照组的读数才有意义）。
        const target = before.entries.find((entry) => entry.carriers === 1
            && legacyCarrierCount(entry.unit, oldLiterals) === 0
            && !entry.unit.includes('`')
            && !entry.unit.includes('${')
            && !entry.unit.includes('\\'));
        assert.ok(target, '★ 前置：必须存在「旧守卫 0 份、新守卫 1 份」的句子（这正是 t205 报的失明形状）');
        assert.equal(legacyCarrierCount(target.unit, oldLiterals), 0,
            '★ 前置：这句话在旧守卫眼里一个来源都没有（所以手抄它以前永远绿）');

        // ★ 真手抄：把这句话原样写进 src 里的一份新字面量（临时副本，不碰真仓库）。
        fs.writeFileSync(path.join(tmp, 'src', 'zz-mutant-copied-sentence.js'),
            `export const COPIED = \`${target.unit}\`;\n`);
        CARRIER_INDEX_CACHE.clear();

        const after = duplicateAudit(tmp);
        const afterEntry = after.entries.find((entry) => entry.unit === target.unit && entry.split === target.split);
        assert.ok(afterEntry, '★ 手抄之后这句话仍在可见面上');
        assert.equal(afterEntry.carriers, 2,
            `★★ 手抄一份之后必须数得到 2 个来源（实际 ${afterEntry.carriers}）⇒ 守卫当场红`);
        assert.ok(after.duplicated.some((line) => line.includes(JSON.stringify(target.unit.slice(0, 60)))),
            '★★ 重复判据必须把这句话报出来（否则这道守卫还是摆设）');
        // ★ 对照组：同样一份变异，**旧守卫**只数到刚抄进去的那 1 份 ⇒ 它那时是绿的（bug 的形状）。
        assert.equal(legacyCarrierCount(target.unit, legacyLiterals(tmp)), 1,
            '★★ 旧守卫（不认拼接/插值）只会数到刚抄进去的 1 份 ⇒ 这就是「手抄也照样绿」的那个洞');
    } finally {
        CARRIER_INDEX_CACHE.clear();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('★★★ t212 机制一（反证二）：把常量改回手抄 ⇒ 重复判据必须当场红（5 处都抓得到）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t212-'));
    try {
        fs.cpSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), { recursive: true });
        const toolsPath = path.join(tmp, 'src', 'tools.js');
        const original = fs.readFileSync(toolsPath, 'utf8');
        // ★ 每个常量各改回一处手抄（一次变异证明每一处都被判据覆盖）。
        const mutated = original
            .replace("description: RUBRIC_DESCRIPTION_HEAD + '缺省 = [claim]）。'",
                "description: '冻结的判据清单（judge=model 时必填；缺省 = [claim]）。'")
            .replace('description: ACCEPTANCE_ITEM_ID_DESCRIPTION',
                "description: '验收条目 id（里程碑内唯一；不给就自动补 a1、a2…）。'")
            .replace('    EVIDENCE_COMMAND_DESCRIPTION,',
                "    '★ 证据命令里不许出现 ; | &；一次只标一条。',")
            .replace('            + EVIDENCE_REQUIRED_SENTENCE,',
                "            + '★ **什么时候要交 evidence**：' + EVIDENCE_REQUIRED_RULE,")
            .replace('    return HOST_APPROVAL_QUESTION_NO_CARD;',
                "    return '未记录问题（原因：这次批准来自用户本人直接发话，没有对应的问句卡）';");
        assert.notEqual(mutated, original, '★ 前置：5 处都确实改成了手抄（源码被打动过）');
        fs.writeFileSync(toolsPath, mutated);
        CARRIER_INDEX_CACHE.clear();

        const audit = duplicateAudit(tmp);
        const units = audit.duplicates.map((entry) => entry.unit);
        assert.ok(units.includes('冻结的判据清单（judge=model 时必填'),
            '★★ rubric 说明的公共前半句改回手抄 ⇒ 必须报出来（含分号那档判据）');
        assert.ok(units.includes('验收条目 id（里程碑内唯一；不给就自动补 a1、a2…）'),
            '★★ 验收条目 id 说明改回手抄 ⇒ 必须报出来（不含分号那档判据）');
        assert.ok(units.includes('★ 证据命令里不许出现 ; | &；一次只标一条'),
            '★★ 证据命令说明改回手抄 ⇒ 必须报出来（不含分号那档判据）');
        assert.ok(units.some((unit) => unit.startsWith('★ **什么时候要交 evidence**：')),
            '★★ 「什么时候要交 evidence」那句改回手抄 ⇒ 必须报出来（扩到整棵树才发现的第 4 处）');
        assert.ok(units.includes('未记录问题（原因：这次批准来自用户本人直接发话，没有对应的问句卡）'),
            '★★ 批准问题文案改回手抄 ⇒ 必须报出来（把导出文案也算进可见面才发现的第 5 处）');
    } finally {
        CARRIER_INDEX_CACHE.clear();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});


test('★★★ t217 F1：面板/内联文案已在面上 —— 把那句话**抄进另一个文件**必须红（反证真跑）', () => {
    // ★ 这句在**切句之后**的第一个子句（判据按子句比，不按整段比）。
    const target = '只有 write / edit 这类带 file_path 的工具会被拦';
    const fullNote = '只有 write / edit 这类带 file_path 的工具会被拦；在 bash / pwsh 里跑脚本改文件绕得过锁（没有物理强制层）。';
    const surface = modelVisibleSurface();
    // ★ 改后绿：这句话**已经进面**了（来自 debts.js 的导出常量）。
    assert.ok(surface.segments.some((segment) => segment.text.includes(fullNote)),
        '★★ t217 之后：这句话必须在可见面上（以前不在 ⇒ 手抄永远绿）');
    // ★ 改前红的证据：**旧面**（工具说明 + 参数说明 + 文案表 + tools.js 导出常量）里没有这句。
    //   旧面 = 现在这个面的**前四类**（PANEL / INLINE 那两类是 t217 才加的）。
    const legacySegments = surface.segments.filter((segment) => !segment.where.startsWith('PANEL:')
        && !segment.where.startsWith('INLINE:'));
    assert.equal(legacySegments.filter((segment) => segment.text.includes(fullNote)).length, 0,
        '★★ 旧扫描面里**一句都没有**这句 —— 这就是「改前红」：那时手抄两份也看不见');
    const panelCategory = surface.segments.filter((segment) => segment.where.startsWith('PANEL:')
        || segment.where.startsWith('INLINE:'));
    assert.ok(panelCategory.length > 0,
        `★★ 面板/内联文案这一类必须真的收进面（实际 ${panelCategory.length} 段）`);
    assert.ok(surface.readings.panelExports > 0 && surface.readings.inlineTexts > 0,
        `★★ 两类都要有读数（导出 ${surface.readings.panelExports} 条 / 内联 ${surface.readings.inlineTexts} 条）`);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t217-'));
    try {
        fs.cpSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), { recursive: true });
        CARRIER_INDEX_CACHE.clear();
        const before = duplicateAudit(tmp);
        assert.equal(before.duplicated.filter((line) => line.includes(JSON.stringify(target.slice(0, 40)))).length, 0,
            '★ 前置：抽成常量之后这句话只有一个来源（判据绿）');

        // ★ 真抄：把它原样写进**另一个文件**（notes.js）的内联字符串里（临时副本，不碰真仓库）。
        const carrierPath = path.join(tmp, 'src', 'notes.js');
        fs.appendFileSync(carrierPath, `\nexport const COPIED_NOTE = '${fullNote}';\n`);
        CARRIER_INDEX_CACHE.clear();

        const after = duplicateAudit(tmp);
        const entry = after.entries.find((one) => one.unit === target);
        assert.ok(entry, '★ 抄进去之后这句话仍在可见面上');
        assert.ok(entry.files.size >= 2,
            `★★ 抄进另一个文件之后必须数到 ≥2 个文件（实际 ${entry.files.size}：${[...entry.files].join(' / ')}）`);
        assert.ok(after.duplicated.some((line) => line.includes(JSON.stringify(target.slice(0, 40)))),
            '★★ 重复判据必须把这句话报出来（否则「内联文案也收进面」这句就是空话）');
    } finally {
        CARRIER_INDEX_CACHE.clear();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制二：示例必须「可照抄且能跑通」
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 机制二：文案里的每个「可照抄」示例都要真能跑通（且字段一个都不许被静默丢）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't194-mech2' } } };

    for (const example of MODEL_TEXT.examples) {
        const tool = defs.find((one) => one.name === example.tool);
        assert.ok(tool, `★ 示例 ${example.id} 指向的工具 ${example.tool} 必须存在（0.5.0 只有 4 个注册名）`);
        // ★ 照抄：参数一个字不改（解冻只是因为要传副本，不是改内容）。
        const args = JSON.parse(JSON.stringify(example.args));
        const value = await tool.execute(args, exec);

        if (example.expectReject === true) {
            // ★ 反例（第十二轮审查 F1 那一族）：**当场被拒**，不许「报 ok 但把字段悄悄丢掉」。
            assert.equal(value?.ok, false,
                `★★ 反例 ${example.id}（${example.title}）必须当场被拒（机制三：写侧未知字段一律拒）`);
            assert.match(String(value?.message ?? ''), /不认识的字段/u,
                `★★ 拒绝理由要**点名**那个字段（实际：${String(value?.message ?? '')}）`);
            continue;
        }

        assert.equal(value?.ok, true,
            `★★ 示例 ${example.id} 照抄必须成功（实际：${JSON.stringify(value?.message ?? value)}）`);
        // ★ 契约里**没有字段被静默丢**（示例里的每个字段都得在账本里看得见）。
        const contract = await ledger.read(exec.agent.session.id);
        const milestone = (contract?.milestones ?? [])[0];
        assert.ok(milestone, `★★ 示例 ${example.id} 落库后要有里程碑`);
        for (const entry of example.args.milestones[0].acceptance ?? []) {
            const stored = (milestone.acceptance ?? []).find((one) => one.id === entry.id);
            assert.ok(stored, `★★ 示例 ${example.id} 的验收条目 ${entry.id} 必须落库（不许被静默丢）`);
            assert.equal(stored.claim, entry.claim, `★ claim 必须原样落库（${entry.id}）`);
            assert.equal(stored.judge, entry.judge, `★ judge 必须原样落库（${entry.id}）`);
            assert.equal((stored.checks ?? []).length, (entry.checks ?? []).length,
                `★ checks 必须原样落库（${entry.id}：不许静默丢判据）`);
        }
        // ★ 示例文本本身也来自**同一份**（文案与能跑的示例不许各写一份）。
        assert.ok(copyableExampleText(example.id, 'milestones').length > 0,
            `★★ 示例 ${example.id} 的文本必须能从文案表里取到（单源）`);
    }
});

test('★★★ t194 机制二（F1 那一族）：判据挂在**里程碑**层的示例 ⇒ 必须被当场拒', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't194-mech2-f1' } } };
    const bad = MODEL_TEXT.examples.find((one) => one.id === 'milestone-level-judge');
    assert.ok(bad, '★ 反例必须在文案表里（第十二轮审查 F1 那一族）');
    const value = await defs.find((one) => one.name === bad.tool)
        .execute(JSON.parse(JSON.stringify(bad.args)), exec);
    assert.equal(value?.ok, false, '★★ 判据挂在里程碑层必须当场被拒（以前 declare 报 ok、契约里 acceptance:[]）');
    assert.match(String(value?.message ?? ''), /judge/u,
        `★★ 拒绝理由要点名那个字段（实际：${String(value?.message ?? '')}）`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 机制三：写侧未知字段一律拒
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 机制三：写侧遇到未声明字段一律拒（跨工具行为用例）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: 't194-mech3' } } };
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');

    // ① declare：里程碑层多一个没声明的字段 ⇒ 拒，并点名。
    const declared = await lifecycle.execute({
        action: 'declare',
        objective: 't194 机制三：未知字段必须被拒',
        milestones: [{
            id: 'm1',
            title: '里程碑',
            acceptance: [{ id: 'a1', claim: '怎么算做对', judge: 'model' }],
            judge: 'machine',
        }],
    }, exec);
    assert.equal(declared?.ok, false, '★★ 里程碑层的未知字段必须被拒（不许静默丢）');
    assert.match(String(declared?.message ?? ''), /judge/u,
        `★★ 拒绝理由要**点名**那个字段（实际：${String(declared?.message ?? '')}）`);

    // ② declare：验收条目层多一个没声明的字段 ⇒ 拒，并点名。
    const declared2 = await lifecycle.execute({
        action: 'declare',
        objective: 't194 机制三：验收条目层也要拒',
        milestones: [{
            id: 'm1',
            title: '里程碑',
            acceptance: [{ id: 'a1', claim: '怎么算做对', judge: 'model', rubrik: ['typo'] }],
        }],
    }, exec);
    assert.equal(declared2?.ok, false, '★★ 验收条目层的未知字段必须被拒');
    assert.match(String(declared2?.message ?? ''), /rubrik/u,
        `★★ 拒绝理由要**点名**那个字段（实际：${String(declared2?.message ?? '')}）`);

    // ③ milestone add：标题层多一个没声明的字段 ⇒ 拒。
    assert.equal((await lifecycle.execute({
        action: 'declare',
        objective: 't194 机制三：先立一个正常契约',
        milestones: [{ id: 'm1', title: '里程碑', acceptance: [{ id: 'a1', claim: '怎么算做对', judge: 'model' }] }],
    }, exec))?.ok, true);
    const added = await milestone.execute({
        action: 'add',
        title: '新里程碑',
        judge: 'machine',
    }, exec);
    assert.equal(added?.ok, false, '★★ milestone add 的未知字段也必须被拒');
    assert.match(String(added?.message ?? ''), /judge/u,
        `★★ 拒绝理由要**点名**那个字段（实际：${String(added?.message ?? '')}）`);

    // ④ 被拒之后账本里**不许**留下那半截契约（不许「一半写进去了」）。
    const contract = await ledger.read(exec.agent.session.id);
    const stored = contract?.milestones ?? [];
    assert.equal(stored.filter((one) => one.judge !== undefined).length, 0,
        '★★ 被拒的写法不许有一丝写进账本');
});

test('★★★ t194 机制三：写侧的归一化入口都装了「未知字段一律拒」这道闸', async () => {
    const rules = fs.readFileSync(path.join(ROOT, 'src/rules.js'), 'utf8');
    // ★ 每个白名单式归一化都得调那道闸（否则又是一个「静默丢字段」的口子）。
    for (const name of [
        'normalizeContractMilestone',
        'normalizeContractAcceptance',
        'normalizeContractCheck',
        'normalizeAcceptanceItem',
        'normalizeMilestone',
    ]) {
        const start = rules.indexOf(`export function ${name}(`);
        assert.ok(start >= 0, `★ src/rules.js 里必须有 ${name}`);
        const body = rules.slice(start, start + 2500);
        assert.match(body, /rejectUnknownFields\(/u,
            `★★ ${name} 必须调 rejectUnknownFields（写侧未知字段一律拒：机制三）`);
    }
    assert.match(rules, /export function rejectUnknownFields\(/u,
        '★ src/rules.js 必须导出 rejectUnknownFields（机制三的唯一入口）');
});

// ═══════════════════════════════════════════════════════════════════════════
// F3：占位符只认「单一常量」的形态
// ═══════════════════════════════════════════════════════════════════════════
test('★★★ t194 F3：占位符只认**单一常量**的形态（尖括号带中文那种启发式不许再用）', () => {
    // ① 插件自己的槽位（单一常量）必须被认出来。
    assert.match(evidencePlaceholderReasonOf(EVIDENCE_SLOT), /占位符/u,
        '★★ 插件自己给的槽位必须被认成占位符');
    assert.match(evidencePlaceholderReasonOf([{ command: '<应含的那段文字>' }]), /占位符/u,
        '★★ 证据数组里的槽位也必须被认出来');
    // ② **正当命令**里的尖括号片段不许被说成占位符（第十二轮审查 F3 的实测那条）。
    assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<你好>\')"'), '',
        '★★ 正当命令里的 <你好> 不许被说成占位符（理由会指错方向）');
    assert.equal(evidencePlaceholderReasonOf('node -e "console.log(\'<b>x</b>\')"'), '',
        '★★ 正当命令里的 <b> 不许被说成占位符');
    // ③ 槽位清单本身是**常量**（不是运行时正则算出来的）。
    assert.ok(Array.isArray(EVIDENCE_SLOT_TOKENS) && EVIDENCE_SLOT_TOKENS.length > 1,
        '★★ 槽位清单必须是一份常量清单');
    assert.ok(EVIDENCE_SLOT_TOKENS.includes(EVIDENCE_SLOT), '★ 清单里必须含证据槽位本身');
    assert.ok(EVIDENCE_SLOT_TOKENS.includes('<里程碑 id>'),
        '★ 清单里必须含回落表里那些槽位（从回落表扫出来的那一份）');
    // ④ 源码里不许再留「尖括号里带中文」那种启发式正则。
    const tools = fs.readFileSync(path.join(ROOT, 'src/tools.js'), 'utf8');
    assert.doesNotMatch(tools, /EVIDENCE_PLACEHOLDER_PATTERN/u,
        '★★ 「尖括号里带中文」那个启发式正则必须删掉（第十二轮审查 F3：它会误伤正当命令）');
});
