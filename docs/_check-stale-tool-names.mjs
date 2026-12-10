/**
 * ★ 自检：文档里不许再把**已下线的工具名**当成「现在能调的工具」写。
 *
 * 0.5.0 对外只有 **4 个工具 13 个动作**：`goal_lifecycle`（declare / amend / complete / status）、
 * `goal_milestone`（add / accept / waive / list）、`goal_note`（add / list / settle）、`goal_ask`（ask / void）。
 * 已下线的名字（本脚本盯的就是这几个）：`goal_contract` / `goal_item` / `goal_todo` / `goal_query` / `goal_claim`。
 *
 * ★ 判据（**残留 = 过时工具名出现在「当前口径」里**）：
 *   ① 历史文件清单（真机快照 / 交接记录 / 审计原文 / 旧总纲的归位表）—— 不算残留，**原文一个字不改**；
 *   ② 显式标记块 `<!-- t132:历史原文开始 -->` … `<!-- t132:历史原文结束 -->` —— 不算残留；
 *   ③ 这一行自带历史标记词（历史 / 当时 / 原文 / 照搬 / 已下线 / 归位 / 口径修正 / 0.2.x / 0.3.x / 0.4.x …）—— 不算残留；
 *   ④ 这一行所在 **markdown 表格**的表头带历史标记词 —— 整张表不算残留。
 *   其余一律算**规范性残留**，逐条打印出来。
 *
 * 跑法（仓库根目录）：`node docs/_check-stale-tool-names.mjs [模式]`
 *   无参数       → 全量读数（判定 + 逐文件清单 + 各项明细）
 *   --summary    → 只给判定与几个计数
 *   --residual   → 残留计数（规范性残留 / CHANGELOG 0.5.0 段）
 *   --grep-old   → 过时工具名在「当前口径」里的命中数（应为 0）
 *   --grep-append→ `appendMilestones` 与「不需」同现的命中数（应为 0）
 *   --item3      → known-gaps.md 第 3 条 20 行原文
 *   --approve-line → known-gaps.md 含「照样要用户批准」的行
 *   --promise    → known-gaps.md 含「新增一条验收承诺」与新工具名的行
 *   --v050       → known-gaps.md 含「0.5.0」的行
 *   --note-count → 历史文档里的「口径修正」注计数
 *   --notes      → 同上 + 逐份清单
 *   --known-gaps → known-gaps.md 第 3 条旧串残留 + 片段
 *   --changelog  → CHANGELOG 版本标题 + 新条目行号 + package.json 版本号
 * 退出码：0 = 全部达标；非 0 = 还有（清单打印在 stdout）。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SELF = fileURLToPath(import.meta.url);
const TEXT_EXT = new Set(['.md', '.txt']);
const MODES = ['known-gaps', 'changelog', 'residual', 'notes', 'note-count', 'promise', 'approve-line', 'approve', 'v050', 'grep-old', 'grep-append', 'item3', 'kg3', 'summary'];
const MODE = MODES.find((m) => process.argv.includes(`--${m}`)) ?? 'all';

/** 0.5.0 起已下线的工具名（作为「现在能调的工具」出现 = 残留）。 */
const STALE = /goal_contract|goal_item|goal_todo|goal_query|goal_claim/u;

/** 历史文件清单：真机快照 / 交接记录 / 审计原文 / 旧总纲（里面出现老名是**正确**的 —— 那是原文或归位表）。 */
const HISTORY_FILES = [
    'docs/measurements/',
    'docs/HANDOFF-',
    'docs/audit-',
    'docs/g15-failures.txt',
    'docs/ui-preview/',
    'docs/eval/',
    'docs/v5-施工总纲-',
];

/** 一行里出现这些词 = 讲的是历史，不是当前口径。 */
const HISTORY_WORDS = [
    '历史', '老名', '旧名', '老动作', '已下线', '下线', '归位', '当时', '快照',
    '原文', '照搬', '口径修正', '0.2.', '0.3.', '0.4.', '0.4.0', '回扫', '事故', '作废', '废弃', '已并入',
];

const MARK_START = '<!-- t132:历史原文开始';
const MARK_END = '<!-- t132:历史原文结束';

const isHistoryFile = (rel) => HISTORY_FILES.some((prefix) => rel.includes(prefix));
const hasHistoryWord = (text) => HISTORY_WORDS.some((w) => text.includes(w));

const listTextFiles = (root) => {
    const out = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git') continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (TEXT_EXT.has(extname(entry.name))) out.push(full);
        }
    };
    walk(root);
    return out.filter((f) => f !== SELF);
};

/**
 * 扫一个文件，逐行判定过时工具名是不是「规范性残留」。
 */
const scanFile = (file) => {
    const rel = relative(ROOT, file).replace(/\\/gu, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
    const hits = [];
    const stale = [];
    let inMarked = false;
    let tableHistorical = false;
    let lastTableLine = '';
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (line.includes(MARK_START)) { inMarked = true; continue; }
        if (line.includes(MARK_END)) { inMarked = false; continue; }
        if (/^\|[\s:|-]+\|?\s*$/u.test(line)) {
            tableHistorical = hasHistoryWord(lastTableLine);
        } else if (line.trimStart().startsWith('|')) {
            lastTableLine = line;
        }
        if (!STALE.test(line)) continue;
        const judged = { file: rel, line: i + 1, text: line.trim().slice(0, 150), why: '当前口径里出现过时工具名' };
        if (isHistoryFile(rel)) judged.why = '历史文件（原文照录，不改）';
        else if (inMarked) judged.why = '显式标记的历史原文块';
        else if (hasHistoryWord(line)) judged.why = '这一行自带历史标记词';
        else if (tableHistorical) judged.why = '所在表格的表头带历史标记词';
        hits.push(judged);
        if (judged.why === '当前口径里出现过时工具名') stale.push(judged);
    }
    return { hits, stale };
};

/** CHANGELOG 只查 0.5.0 段（历史版本段出现老工具名是**正确**的 —— 那是当时的发布记录）。 */
const changelog050 = () => {
    const lines = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8').split(/\r?\n/u);
    const hits = [];
    const stale = [];
    let inSection = false;
    let inMarked = false;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (/^##\s/u.test(line)) {
            inSection = /^##\s0\.5\.0/u.test(line);
            inMarked = false;
            continue;
        }
        if (!inSection) continue;
        if (line.includes(MARK_START)) { inMarked = true; continue; }
        if (line.includes(MARK_END)) { inMarked = false; continue; }
        if (!STALE.test(line)) continue;
        const judged = {
            file: 'CHANGELOG.md',
            line: i + 1,
            text: line.trim().slice(0, 150),
            why: hasHistoryWord(line) ? '这一行自带历史标记词' : '0.5.0 段里出现过时工具名',
        };
        hits.push(judged);
        if (!hasHistoryWord(line) && !inMarked) stale.push(judged);
    }
    return { hits, stale };
};

const docFiles = listTextFiles(join(ROOT, 'docs'))
    .concat(listTextFiles(ROOT).filter((f) => ['README.md', 'README.en.md'].includes(relative(ROOT, f).replace(/\\/gu, '/'))));

const allHits = [];
const allStale = [];
for (const file of docFiles) {
    const { hits, stale } = scanFile(file);
    allHits.push(...hits);
    allStale.push(...stale);
}
const cl = changelog050();
allHits.push(...cl.hits);
allStale.push(...cl.stale);

const byFile = new Map();
for (const hit of allHits) byFile.set(hit.file, (byFile.get(hit.file) ?? 0) + 1);
const historical = allHits.length - allStale.length;

const clText = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
const hasNote = clText.includes('追加验收照样要用户批准')
    && clText.includes('Not needing `confirmReplace` is not the same as not needing approval');
const pkgVersion = readFileSync(join(ROOT, 'package.json'), 'utf8')
    .split(/\r?\n/u).find((l) => l.includes('"version"')) ?? '';

const kgFile = join(ROOT, 'docs', 'known-gaps.md');
const kgLines = readFileSync(kgFile, 'utf8').split(/\r?\n/u);
const OLD_ADD = 'goal_contract(action:"add")';
const oldAddLines = kgLines.filter((l) => l.includes(OLD_ADD));

const NOTE_RE = /口径修正（0\.5\.0 \/ t(129|132)，2026-12-10）/gu;
const noteFiles = [];
let noteLines = 0;
for (const file of listTextFiles(join(ROOT, 'docs'))) {
    const rel = relative(ROOT, file).replace(/\\/gu, '/');
    const n = (readFileSync(file, 'utf8').match(NOTE_RE) ?? []).length;
    if (n > 0) { noteLines += n; noteFiles.push(`${n}  ${rel}`); }
}

/** `appendMilestones` 与「不需」同现 = 旧的那种「免批准」写法。 */
const appendAndNoNeed = [];
for (const file of docFiles.concat([join(ROOT, 'CHANGELOG.md')])) {
    const rel = relative(ROOT, file).replace(/\\/gu, '/');
    readFileSync(file, 'utf8').split(/\r?\n/u).forEach((l, i) => {
        if (/appendMilestones/u.test(l) && /不需/u.test(l)) {
            appendAndNoNeed.push(`${rel}:${i + 1}: ${l.trim().slice(0, 150)}`);
        }
    });
}

// ═══ 模式输出（每个模式只打自己那一段，免得输出太长被截断） ═══════════════
const printFull = () => {
    console.log(`[1] ★ 判定：规范性残留（当前口径里出现过时工具名）= ${allStale.length} ｜ 历史类命中（真机快照 / 交接记录 / 审计原文 / 归位表 / 反向断言 / 原文照录）= ${historical}`);
    console.log('[2] 规范性残留逐条清单（清单为空 = 0 条）');
    allStale.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
    console.log(`[3] 历史类命中：${allHits.length} 行 / ${byFile.size} 个文件（逐文件计数）`);
    for (const [file, n] of [...byFile.entries()].sort((a, b) => b[1] - a[1])) {
        console.log(`    ${n}  ${file}`);
    }
    console.log('[4] CHANGELOG 0.5.0 段过时工具名命中 = ' + cl.hits.length);
    cl.hits.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
    console.log(`[5] CHANGELOG 0.5.0 段含「追加验收照样要用户批准（不用 confirmReplace ≠ 不需要批准）」= ${hasNote ? '是' : '否'}`);
    console.log(`[6] 历史文档里的「口径修正」注：${noteLines} 处，分布在 ${noteFiles.length} 份文档`);
    for (const f of noteFiles.sort()) console.log(`    ${f}`);
    console.log(`[7] known-gaps.md 第 3 条：老串 ${OLD_ADD} 残留行数 = ${oldAddLines.length}`);
    kgLines.forEach((l, i) => {
        if (!l.includes('goal_milestone(action:"add"')) return;
        for (let k = i; k < Math.min(i + 6, kgLines.length); k += 1) console.log(`    L${k + 1}: ${kgLines[k]}`);
    });
    console.log('[8] CHANGELOG 的版本标题（## 行）');
    clText.split(/\r?\n/u).forEach((l, i) => { if (l.startsWith('## ')) console.log(`    L${i + 1}: ${l}`); });
    console.log('    新条目所在行：');
    clText.split(/\r?\n/u).forEach((l, i) => {
        if (l.includes('追加验收照样要用户批准') || l.includes('Appending acceptance needs approval too')) {
            console.log(`    L${i + 1}: ${l}`);
        }
    });
    console.log(`    package.json：${pkgVersion.trim()}（没有新开版本号）`);
};

const printSummary = () => {
    console.log(`[1] ★ 判定：规范性残留（当前口径里出现过时工具名）= ${allStale.length} ｜ 历史类命中（真机快照 / 交接记录 / 审计原文 / 归位表 / 反向断言 / 原文照录）= ${historical}`);
    console.log('[2] 规范性残留逐条清单（清单为空 = 0 条）');
    allStale.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
    console.log(`[3] 历史类命中：${allHits.length} 行 / ${byFile.size} 个文件`);
    console.log('[4] CHANGELOG 0.5.0 段过时工具名命中 = ' + cl.hits.length);
    console.log(`[5] CHANGELOG 0.5.0 段含「追加验收照样要用户批准（不用 confirmReplace ≠ 不需要批准）」= ${hasNote ? '是' : '否'}`);
    console.log(`[6] 历史文档里的「口径修正」注：${noteLines} 处，分布在 ${noteFiles.length} 份文档`);
};

switch (MODE) {
    case 'summary':
        printSummary();
        process.exit(allStale.length === 0 && hasNote ? 0 : 1);
        break;
    case 'residual':
        console.log(`[R1] known-gaps.md 第 3 条旧串 ${OLD_ADD} 残留行数 = ${oldAddLines.length}`);
        console.log(`[R2] 全仓规范性残留（当前口径里出现过时工具名）= ${allStale.length}`);
        console.log(`[R3] CHANGELOG 0.5.0 段过时工具名命中 = ${cl.hits.length}`);
        console.log(`[R4] CHANGELOG 0.5.0 段含「追加验收照样要用户批准」= ${hasNote ? '是' : '否'}`);
        process.exit(oldAddLines.length === 0 && allStale.length === 0 && cl.hits.length === 0 ? 0 : 1);
        break;
    case 'grep-old':
        console.log(`[G1] 过时工具名（goal_contract / goal_item / goal_todo / goal_query / goal_claim）在「当前口径」里的命中 = ${allStale.length}`);
        allStale.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
        console.log(`[G2] CHANGELOG.md 的 0.5.0 段命中 = ${cl.hits.length}`);
        cl.hits.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
        process.exit(allStale.length === 0 && cl.hits.length === 0 ? 0 : 1);
        break;
    case 'grep-append':
        console.log(`[A1] docs + README.md + README.en.md + CHANGELOG.md 里「appendMilestones」与「不需」同现的命中 = ${appendAndNoNeed.length}`);
        appendAndNoNeed.forEach((x) => console.log(`    ${x}`));
        process.exit(appendAndNoNeed.length === 0 ? 0 : 1);
        break;
    case 'kg3': {
        const at = kgLines.findIndex((l) => l.startsWith('3. **'));
        console.log(`[X1] known-gaps.md 第 3 条（L${at + 1} 起）原文：`);
        for (let k = at; k < Math.min(at + 6, kgLines.length); k += 1) console.log(`    L${k + 1}: ${kgLines[k]}`);
        console.log(`[X2] 第 3 条旧串 ${OLD_ADD} 残留行数 = ${oldAddLines.length}`);
        process.exit(at >= 0 && oldAddLines.length === 0 ? 0 : 1);
        break;
    }
    case 'item3': {
        const at = kgLines.findIndex((l) => l.startsWith('3. **'));
        console.log(`[I1] known-gaps.md 第 3 条从 L${at + 1} 起，20 行原文：`);
        for (let k = at; k < Math.min(at + 20, kgLines.length); k += 1) console.log(`    L${k + 1}: ${kgLines[k]}`);
        process.exit(at >= 0 ? 0 : 1);
        break;
    }
    case 'approve-line': {
        const hits = kgLines.map((l, i) => `${i + 1}: ${l}`).filter((l) => l.includes('照样要用户批准'));
        console.log(`[L1] known-gaps.md 里含「照样要用户批准」的行 = ${hits.length}`);
        hits.forEach((l) => console.log(`    ${l}`));
        const old = kgLines.map((l, i) => `${i + 1}: ${l}`).filter((l) => l.includes(OLD_ADD));
        console.log(`[L2] known-gaps.md 里含旧串 ${OLD_ADD} 的行 = ${old.length}`);
        process.exit(hits.length > 0 && old.length === 0 ? 0 : 1);
        break;
    }
    case 'promise': {
        const hits = kgLines.map((l, i) => `${i + 1}: ${l}`).filter((l) => /新增.{0,3}验收承诺/u.test(l));
        console.log(`[P1] known-gaps.md 里含「新增验收承诺」（= 新增一条验收承诺）的行 = ${hits.length}`);
        hits.forEach((l) => console.log(`    ${l}`));
        const tool = kgLines.map((l, i) => `${i + 1}: ${l}`).filter((l) => l.includes('goal_milestone(action:"add"'));
        console.log(`[P2] known-gaps.md 里含新工具名 goal_milestone(action:"add") 的行 = ${tool.length}`);
        tool.forEach((l) => console.log(`    ${l}`));
        console.log(`[P3] known-gaps.md 第 3 条旧串 ${OLD_ADD} 残留行数 = ${oldAddLines.length}`);
        process.exit(hits.length > 0 && tool.length > 0 && oldAddLines.length === 0 ? 0 : 1);
        break;
    }
    case 'v050': {
        const hits = kgLines.map((l, i) => `${i + 1}: ${l}`).filter((l) => l.includes('0.5.0'));
        console.log(`[V1] known-gaps.md 里含「0.5.0」的行 = ${hits.length}`);
        hits.forEach((l) => console.log(`    ${l}`));
        process.exit(hits.length > 0 ? 0 : 1);
        break;
    }
    case 'note-count':
        console.log(`[N1] 历史文档里的「口径修正」注：${noteLines} 处，分布在 ${noteFiles.length} 份文档`);
        console.log(`[N2] 全仓规范性残留（当前口径里出现过时工具名）= ${allStale.length}`);
        allStale.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
        process.exit(noteLines > 0 && allStale.length === 0 ? 0 : 1);
        break;
    case 'notes':
        console.log(`[N1] 历史文档里的「口径修正」注：${noteLines} 处，分布在 ${noteFiles.length} 份文档`);
        for (const f of noteFiles.sort()) console.log(`    ${f}`);
        console.log(`[N2] 全仓规范性残留（当前口径里出现过时工具名）= ${allStale.length}`);
        allStale.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.why} ｜ ${x.text}`));
        process.exit(noteLines > 0 && allStale.length === 0 ? 0 : 1);
        break;
    case 'known-gaps': {
        console.log(`[K1] known-gaps.md 第 3 条旧串 ${OLD_ADD} 残留行数 = ${oldAddLines.length}`);
        oldAddLines.forEach((l) => console.log(`    ${l.trim()}`));
        const at = kgLines.findIndex((l) => l.startsWith('3. **'));
        console.log(`[K2] known-gaps.md 第 3 条（L${at + 1} 起 6 行）：`);
        for (let k = at; k < Math.min(at + 6, kgLines.length); k += 1) console.log(`    L${k + 1}: ${kgLines[k]}`);
        process.exit(oldAddLines.length === 0 ? 0 : 1);
        break;
    }
    case 'changelog':
        console.log('[C1] CHANGELOG 的版本标题（## 行）');
        clText.split(/\r?\n/u).forEach((l, i) => { if (l.startsWith('## ')) console.log(`    L${i + 1}: ${l}`); });
        console.log('    新条目所在行：');
        clText.split(/\r?\n/u).forEach((l, i) => {
            if (l.includes('追加验收照样要用户批准') || l.includes('Appending acceptance needs approval too')) {
                console.log(`    L${i + 1}: ${l}`);
            }
        });
        console.log(`    package.json：${pkgVersion.trim()}（没有新开版本号）`);
        process.exit(hasNote && !/^##\s+0\.[6-9]|^##\s+1\./mu.test(clText) ? 0 : 1);
        break;
    default:
        printFull();
        process.exit(allStale.length === 0 && hasNote ? 0 : 1);
}
