/**
 * ★ 自检：docs/ 里不许再有「追加验收 = 免批准 / 免问用户」这类旧口径。
 *
 * 现在的口径（0.5.0 / t129）：**不用 confirmReplace ≠ 不需要批准** ——
 * 追加验收就是改验收，照样要有用户批准；放行有两条路：
 * ① 回答那张问题卡（goal_ask(action:"ask")）② 在对话里点名这次要改什么。
 *
 * 跑法（仓库根目录）：
 *   `node docs/_check-append-wording.mjs`          → 旧口径残留读数（退出码 0 = 规范性残留 0）
 *   `node docs/_check-append-wording.mjs --all`    → 追加「全仓 appendMilestones 命中清单」
 *   `node docs/_check-append-wording.mjs --judge`  → 追加「全仓逐条判定」
 * 退出码：0 = 规范性残留 0；非 0 = 还有旧说法（清单打印在 stdout）。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DOCS = join(ROOT, 'docs');
const SELF = fileURLToPath(import.meta.url);
const ALL = process.argv.includes('--all');
const JUDGE = process.argv.includes('--judge');
const TEXT_EXT = new Set(['.md', '.txt', '.mjs', '.js', '.json', '.yml', '.yaml']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);

/**
 * 旧口径：把「追加验收」说成不必问用户 / 不必批准。
 * 写法用「要?」兼容「不需要批准」与「不用批准」两种写法。
 */
const OLD_PHRASES = [/不[需用]要?问用户/u, /不[需用]要?批准/u, /不[需用]要?用户批准/u];
/** 旧整句：「不需要 + confirmReplace」（新口径写的是「不用 confirmReplace ≠ 不需要批准」）。 */
const OLD_SENTENCE = /不需要.{0,3}confirmReplace/u;
/** 新口径的三个锚点（缺了就说明文档没写对）。 */
const NEW_PHRASES = [/≠ 不需要批准/u, /回答那张问题卡/u, /点名这次要改什么/u];

const listTextFiles = (root) => {
    const out = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (SKIP_DIRS.has(entry.name)) continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (TEXT_EXT.has(extname(entry.name))) out.push(full);
        }
    };
    walk(root);
    /** 这个检查脚本自己写着那些旧词，扫的时候跳过自己。 */
    return out.filter((f) => f !== SELF);
};

const scan = (list, patterns) => {
    const hits = [];
    for (const file of list) {
        readFileSync(file, 'utf8').split(/\r?\n/u).forEach((line, i) => {
            if (patterns.some((re) => re.test(line))) {
                hits.push({ file: relative(ROOT, file), line: i + 1, text: line.trim() });
            }
        });
    }
    return hits;
};

/**
 * 逐条判定一行旧搭配到底算不算「规范性残留」。
 * ★ 只承认三类非残留：① 这行自带「≠」（就是本次改准后的正确说法）；
 *   ② 它在 test/ 里（测试里的反向断言 / 历史注释，不在写区）；
 *   ③ 无关上下文（plan.changelog 字段说明）。其余一律算残留。
 */
const judgeOld = (hit) => {
    if (hit.text.includes('≠')) return '正确说法（自带 ≠ 的新口径）';
    if (hit.file.startsWith('test' + '/') || hit.file.startsWith('test\\')) {
        return '测试里的反向断言 / 历史注释（不在写区，保留不动）';
    }
    if (hit.text.includes('在不需要批准的变更里为空串')) {
        return '无关上下文（plan.changelog 的 approvedBy 字段说明）';
    }
    /** 只有「谈到验收 / appendMilestones / confirmReplace」的行才可能是在讲这条旧口径。 */
    const aboutThisRule = hit.text.includes('验收')
        || hit.text.includes('appendMilestones')
        || hit.text.includes('confirmReplace');
    if (!aboutThisRule) return '无关上下文（讲的是别的场景，不是「追加验收」这条）';
    return '★ 规范性残留（要改）';
};

/** 逐条判定一行 appendMilestones 命中是不是在讲「批准」这件事。 */
const judgeAppend = (hit) => {
    if (hit.text.includes('照样要用户批准')) return '已带「照样要用户批准」口径';
    if (hit.file.includes('/test/') || hit.file.includes('\\test\\')) return '测试用例';
    if (hit.file.endsWith('CHANGELOG.md')) return '历史发布记录（讲替换闸，不是批准闸）';
    if (hit.file.includes('/docs/') || hit.file.includes('\\docs\\')) return '文档';
    if (hit.file.includes('/.work/') || hit.file.includes('\\.work\\')) return 't129 实测脚本';
    return '工具源码';
};

const docsFiles = listTextFiles(DOCS);
const repoFiles = ALL || JUDGE ? listTextFiles(ROOT) : docsFiles;

const docsOld = scan(docsFiles, OLD_PHRASES);
const docsBad = docsOld.filter((x) => judgeOld(x).startsWith('★'));
const oldSentence = scan(docsFiles, [OLD_SENTENCE]);
const target = [
    join(DOCS, 'known-gaps.md'),
    join(DOCS, 'measurements', '2026-12-06-exitcode-refusals-debts.md'),
];
const fixed = scan(target, NEW_PHRASES);

console.log(`[1] docs 旧搭配（免批准 / 免问用户）命中行数 = ${docsOld.length}（其中规范性残留 = ${docsBad.length}）`);
docsOld.forEach((x) => console.log(`    ${x.file}:${x.line}: ${judgeOld(x)} ｜ ${x.text.slice(0, 110)}`));
console.log(`[2] docs 旧整句（不需要 + confirmReplace）残留行数 = ${oldSentence.length}`);
oldSentence.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.text}`));
console.log(`[3] 两份目标文档的新口径锚点命中行数 = ${fixed.length}`);
fixed.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.text}`));
console.log(`[4] docs 内 appendMilestones 命中行数 = ${scan(docsFiles, [/appendMilestones/u]).length}`);

if (ALL || JUDGE) {
    const repoHits = scan(repoFiles, [/appendMilestones/u]);
    const counts = new Map();
    for (const hit of repoHits) {
        counts.set(hit.file, (counts.get(hit.file) ?? 0) + 1);
    }
    console.log(`[5] 全仓 appendMilestones 命中行数 = ${repoHits.length}`);
    for (const file of [...counts.keys()].sort()) {
        console.log(`    ${file}  ${counts.get(file)} 处`);
    }
    console.log('[6] 全仓 appendMilestones 逐条判定');
    repoHits.forEach((x) => console.log(`    ${x.file}:${x.line}: ${judgeAppend(x)} ｜ ${x.text.slice(0, 110)}`));
}

if (JUDGE) {
    const allOld = scan(repoFiles, OLD_PHRASES);
    const bad = allOld.filter((x) => judgeOld(x).startsWith('★'));
    console.log(`[7] 全仓旧搭配命中行数 = ${allOld.length}`);
    allOld.forEach((x) => console.log(`    ${x.file}:${x.line}: ${judgeOld(x)} ｜ ${x.text.slice(0, 110)}`));
    console.log(`[8] 全仓旧搭配里「规范性残留」行数 = ${bad.length}`);
    bad.forEach((x) => console.log(`    ${x.file}:${x.line}: ${x.text}`));
}

process.exit(docsBad.length + oldSentence.length === 0 ? 0 : 1);
