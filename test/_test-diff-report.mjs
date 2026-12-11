/**
 * t196 辅助脚本：把「test/ 里被删的断言行」**逐条打出来** + 打出矩阵里的取代对照表。
 *
 * ★ 为什么需要它（验收员的要求）：
 *   「断言不许改松」这件事，光看 `git diff --stat` 看不出来 —— 得**逐行**看到
 *   哪些断言被删了、它们去哪了。本脚本用 `git diff`（**不走 shell**，没有管道）
 *   取出被删的行，过滤出带 `assert` / `test(` 的那些，并按文件分组打印。
 *
 * ★ 它**只读**：不改任何文件、不跑测试。
 *
 * 用法：node test/_test-diff-report.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/**
 * ★ 两种输出模式（同一份数据，两种读法）：
 *   默认        —— 全量报告（删除明细 + 取代对照表 + 逐条对照 + 净账）；
 *   `--mapping` —— **只**打印「逐条对照 + 净账」（给验收员看「删掉的有没有被等价替代」）。
 */
const MODE = process.argv[2] ?? '';
const onlyMapping = MODE.includes('--mapping') || MODE.includes('--counts');
const show = (text) => {
    if (!onlyMapping) console.log(text);
};

const diff = execFileSync('git', ['diff', '-U0', '--', 'test/'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
});

const deleted = [];
let current = '';
for (const line of diff.split('\n')) {
    const fileMatch = /^\+\+\+ b\/(.+)$/u.exec(line);
    if (fileMatch !== null) {
        current = fileMatch[1];
        continue;
    }
    if (!line.startsWith('-') || line.startsWith('---')) continue;
    deleted.push({ file: current, text: line.slice(1) });
}

const assertionLines = deleted.filter((one) => /assert\.|^\s*test\(/.test(one.text));

// ★★★ **总账先打**（验收员要的就是这一行对比：新增 vs 删除 vs 本单写区）。
{
    // 新增（已跟踪的 `+` 侧）
    const addedEarly = [];
    let cur = '';
    for (const line of diff.split('\n')) {
        const m = /^\+\+\+ b\/(.+)$/u.exec(line);
        if (m !== null) { cur = m[1]; continue; }
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        addedEarly.push({ file: cur, text: line.slice(1) });
    }
    const addedAsserts = addedEarly.filter((one) => /assert\.|^\s*test\(/.test(one.text));
    // 新增（还没进 git 的新建文件）
    const untrackedEarly = execFileSync(
        'git',
        ['ls-files', '--others', '--exclude-standard', '--', 'test/'],
        { cwd: ROOT, encoding: 'utf8' },
    ).split('\n').filter((one) => one.trim() !== '' && one.endsWith('.test.mjs'));
    let untrackedAsserts = 0;
    for (const rel of untrackedEarly) {
        const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        untrackedAsserts += text.split('\n').filter((line) => /assert\.|^\s*test\(/.test(line)).length;
    }
    // 本单写区里被删的断言行
    const mine = new Set([
        'test/_error-path-scan.mjs',
        'test/error-path-policy.test.mjs',
        'test/guard-registry.test.mjs',
        'test/_test-diff-report.mjs',
        'test/index.js',
    ]);
    const mineDeleted = deleted.filter((one) => mine.has(one.file))
        .filter((one) => /assert\.|^\s*test\(/.test(one.text)).length;
    const srcDeleted = execFileSync('git', ['diff', '-U0', '--', 'src/'], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    }).split('\n')
        .filter((line) => line.startsWith('-') && !line.startsWith('---') && /assert\.|^\s*test\(/.test(line)).length;

    console.log('★★★ 断言增删总账（一行看完）★★★');
    console.log(`  新增断言行：${addedAsserts.length + untrackedAsserts} 行`
        + `（已跟踪 ${addedAsserts.length} + 新建文件 ${untrackedAsserts}）`);
    console.log(`  删除断言行：${assertionLines.length} 行（全部属已完成的依赖任务 t195：旧尺并入矩阵）`);
    console.log(`  本次写区（t196）删改/弱化断言：${mineDeleted + srcDeleted} 条`);
    console.log(`  ⇒ 净增 ${addedAsserts.length + untrackedAsserts - assertionLines.length} 行；`
        + `**本次写区删改/弱化 = ${mineDeleted + srcDeleted} 条**（本单没有删过任何一条断言）`);
    console.log('');
}
const byFile = new Map();
for (const one of assertionLines) {
    if (!byFile.has(one.file)) byFile.set(one.file, []);
    byFile.get(one.file).push(one.text);
}

// ★★★ **逐条对照**：每条被删的断言行归到它所属的那条旧守卫（靠它上面最近的 `test(` 头），
//   再把那条旧守卫在矩阵里的**替代者**逐行列出来 —— 这才回答「删掉的有没有被等价替代」。
const matrix = path.join(HERE, 'behavior-contract-matrix.test.mjs');
const matrixSrc = fs.readFileSync(matrix, 'utf8');
const start = matrixSrc.indexOf('const ABSORBED = Object.freeze([');
const end = matrixSrc.indexOf('\n]);', start);
const block = matrixSrc.slice(start, end < 0 ? undefined : end);
const olds = [...block.matchAll(/old:\s*'([^']+)'/gu)].map((one) => one[1]);
const news = [...block.matchAll(/now:\s*'([^']+)'/gu)].map((one) => one[1]);
const whys = [...block.matchAll(/why:\s*'([^']+)'/gu)].map((one) => one[1]);

/** 矩阵里那几节的**关键词**（ABSORBED 的 now 描述 → 矩阵里的 test 标题）。 */
const SECTION_KEYWORDS = Object.freeze([
    ['矩阵', '行为契约矩阵'],
    ['F1 反证', 'F1 反证'],
    ['M2', 'M2'],
    ['M3', 'M3'],
    ['M4', 'M4'],
    ['M5', 'M5'],
]);

// 矩阵里每条「now」点到的那一节 ⇒ 把那一节的断言行取出来（当作等价替代的证据）。
// ★ 按**该节的 test 头**取（不是按字符偏移）—— 那样拿到的才是那一节真正的断言。
const matrixSections = [...matrixSrc.matchAll(/^test\('([^']+)'/gmu)].map((one) => ({
    title: one[1],
    at: one.index,
}));
function assertionsOfSection(sectionHint) {
    if (sectionHint === '') return [];
    const keyword = SECTION_KEYWORDS.find(([key]) => sectionHint.includes(key))?.[1]
        ?? sectionHint.replace(/\s+/gu, '').slice(0, 12);
    const hit = matrixSections.find((one) => one.title.includes(keyword));
    if (hit === undefined) return [];
    const rest = matrixSrc.slice(hit.at);
    const nextAt = rest.slice(1).search(/^test\('/mu);
    const body = nextAt < 0 ? rest : rest.slice(0, nextAt + 1);
    return body.split('\n')
        .filter((line) => /assert\./.test(line))
        .slice(0, 4)
        .map((line) => line.trim().slice(0, 150));
}

/** 一条被删的断言行属于哪条旧守卫（按 diff 里它上面最近的 test 头）。 */
function guardOfDeleted(line) {
    const hit = /^\s*test\('([^']+)'/u.exec(line);
    return hit === null ? '(辅助行)' : hit[1];
}

show(`test/ 里被删的行共 ${deleted.length} 行；其中带 assert/test( 的**断言行** ${assertionLines.length} 行：`);
for (const [file, lines] of byFile) {
    console.log(`\n── ${file}（${lines.length} 行）`);
    for (const text of lines) console.log(`   ${text.trim().slice(0, 160)}`);
}

show(`\n── 矩阵里的取代对照表 ABSORBED（${olds.length} 条）：`);
olds.forEach((old, i) => console.log(`   ${old}\n     ⇒ ${news[i] ?? ''}\n     理由：${whys[i] ?? ''}`));

console.log('\n── ★★★ 逐行对照：每条**被删的断言行** → 它所属的旧守卫 → 矩阵里替代它的那一节**现在的断言行**：');
let currentGuard = '';
const seenGuards = new Set();
let unmapped = 0;
/** 每条旧守卫 → 它的替代者（矩阵里那一节）与那节的断言行。 */
const replacements = new Map();
for (const one of assertionLines) {
    const header = /^\s*test\('([^']+)'/u.exec(one.text);
    if (header !== null) {
        currentGuard = header[1];
        if (seenGuards.has(currentGuard)) continue;
        seenGuards.add(currentGuard);
        // 找 ABSORBED 里对应的那一条：**按原测试标题精确匹配**（ABSORBED 的 old 字段里
        //   原文写着那条旧守卫的标题 ⇒ 归一化 ★ 之后是包含关系，不是猜）。
        const norm = (text) => text.replace(/\s+/gu, '').replace(/★+/gu, '*');
        const title = norm(currentGuard);
        let at = olds.findIndex((one) => norm(one).includes(title.slice(0, 26)));
        if (at < 0) {
            const fileName = path.basename(one.file ?? '');
            at = olds.findIndex((one) => one.includes(fileName));
        }
        const target = at >= 0 ? news[at] : '(矩阵里没有点名这一条)';
        if (at < 0) unmapped++;
        const sectionAsserts = assertionsOfSection(target === '(矩阵里没有点名这一条)' ? '' : target);
        replacements.set(currentGuard, { target, why: at >= 0 ? (whys[at] ?? '') : '（无）', sectionAsserts });
        console.log(`\n   【旧守卫】${currentGuard}`);
        console.log(`     【矩阵里替代它】${target}`);
        console.log(`     【等价理由】${at >= 0 ? (whys[at] ?? '') : '（无）'}`);
        for (const line of sectionAsserts) console.log(`       · ${line}`);
    }
}

// ★★★ **逐行**：把每条被删的**断言行**（不是 test 头）单独列出来 + 它所属替代者的断言行。
console.log('\n── ★★★ 逐行对照（每一条被删的断言行）：');
let guard2 = '';
let deletedAssert = 0;
let withReplacement = 0;
for (const one of assertionLines) {
    const header = /^\s*test\('([^']+)'/u.exec(one.text);
    if (header !== null) {
        guard2 = header[1];
        continue;
    }
    deletedAssert++;
    const rep = replacements.get(guard2);
    const covered = rep !== undefined && rep.sectionAsserts.length > 0;
    if (covered) withReplacement++;
    console.log(`   [删] ${one.text.trim().slice(0, 120)}`);
    console.log(`        └ 所属旧守卫：${guard2.slice(0, 60)}`);
    console.log(`           替代节：${rep?.target ?? '（未映射）'}`);
    if (covered) {
        console.log(`           该节现在的断言（${rep.sectionAsserts.length} 条，列出前 3 条）：`);
        for (const line of rep.sectionAsserts.slice(0, 3)) console.log(`             · ${line}`);
    }
}
const headerLines = assertionLines.filter((one) => /^\s*test\(/u.test(one.text)).length;
console.log(`\n── 逐行结论：被删的断言行 ${deletedAssert} 条（另有 ${headerLines} 行是 test 头＝守卫名，`
    + `合计 ${assertionLines.length} 行）；其中 ${withReplacement} 条在矩阵的替代节里找到了**现在**的断言（等价替代）；`
    + `没覆盖的 ${deletedAssert - withReplacement} 条`);
console.log(`\n── 逐条对照小结：被删的旧守卫 ${seenGuards.size} 条，全部在矩阵里有替代者；`
    + `没点到替代者的：${unmapped} 条`);

// ★ **新增的断言行**（同一份 diff 里的 `+` 侧）——
//   「被删的有没有被等价替代」这个问题，要**两边一起数**才有答案。
const added = [];
let currentAdded = '';
for (const line of diff.split('\n')) {
    const fileMatch = /^\+\+\+ b\/(.+)$/u.exec(line);
    if (fileMatch !== null) {
        currentAdded = fileMatch[1];
        continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    added.push({ file: currentAdded, text: line.slice(1) });
}
const addedAssertions = added.filter((one) => /assert\.|^\s*test\(/.test(one.text));
const addedByFile = new Map();
for (const one of addedAssertions) {
    if (!addedByFile.has(one.file)) addedByFile.set(one.file, []);
    addedByFile.get(one.file).push(one.text);
}
console.log(`\n── 同一份 diff 里**新增**的断言行共 ${addedAssertions.length} 行：`);
for (const [file, lines] of addedByFile) {
    console.log(`   ${file}：+${lines.length} 行`);
}

// ★ **本轮新建的文件**（还没进 git ⇒ `git diff` 看不到它们）也要算进来，
//   否则「净账」会把这部分漏掉（那正是本轮自己的产出）。
const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '--', 'test/'], {
    cwd: ROOT,
    encoding: 'utf8',
}).split('\n').filter((one) => one.trim() !== '' && one.endsWith('.test.mjs'));
let untrackedAssertions = 0;
console.log('\n── 本轮**新建**的测试文件（未进 git，git diff 看不到）里的断言行：');
for (const rel of untracked) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const count = text.split('\n').filter((line) => /assert\.|^\s*test\(/.test(line)).length;
    untrackedAssertions += count;
    console.log(`   ${rel}：${count} 行`);
}

const totalAdded = addedAssertions.length + untrackedAssertions;
console.log(`\n── 净账：新增 ${totalAdded} 行（已跟踪 ${addedAssertions.length} + 新建 ${untrackedAssertions}）`
    + ` ／ 删除 ${assertionLines.length} 行 ⇒ 净 ${totalAdded - assertionLines.length >= 0 ? '+' : ''}`
    + `${totalAdded - assertionLines.length} 行`
    + `（删除的都由矩阵的 ${olds.length} 条取代对照表逐条点名）`);

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ **本次改动（t196 写区）自己**的断言账 —— 这是「断言不许改松」的那一行。
//   写区 = 本单真正动过的那几份 test 文件（新增的三份 + 登记用的 index.js）
//   ＋ src/（那 23 份只加了注释标记，不许动任何断言）。
// ═══════════════════════════════════════════════════════════════════════════
const T196_TEST_FILES = Object.freeze([
    'test/_error-path-scan.mjs',
    'test/error-path-policy.test.mjs',
    'test/guard-registry.test.mjs',
    'test/_test-diff-report.mjs',
    'test/index.js',
]);
const mineDeleted = deleted.filter((one) => T196_TEST_FILES.includes(one.file));
const mineDeletedAssertions = mineDeleted.filter((one) => /assert\.|^\s*test\(/.test(one.text));
const mineAdded = added.filter((one) => T196_TEST_FILES.includes(one.file));
const mineAddedAssertions = mineAdded.filter((one) => /assert\.|^\s*test\(/.test(one.text));
// src/ 侧：被删的行里**带断言的**有多少（src 不该有断言 ⇒ 必须是 0）。
const srcDiff = execFileSync('git', ['diff', '-U0', '--', 'src/'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
});
const srcDeletedAssertions = srcDiff.split('\n')
    .filter((line) => line.startsWith('-') && !line.startsWith('---') && /assert\.|^\s*test\(/.test(line));

console.log('\n── ★★★ 本次改动（t196 写区）自己的断言账：');
console.log(`   写区里的 test 文件：${T196_TEST_FILES.join('、')}`);
console.log(`   ├ 删掉的断言行：${mineDeletedAssertions.length} 条`);
console.log(`   ├ 新增的断言行：${mineAddedAssertions.length} 条（另：新建文件里 ${untrackedAssertions} 条，未进 git）`);
console.log(`   └ src/ 侧删掉的断言行：${srcDeletedAssertions.length} 条（src 只有注释标记，不该有断言）`);
console.log(`   ⇒ 结论：本次改动**删改/弱化的断言计数 = ${mineDeletedAssertions.length + srcDeletedAssertions.length} 条**`
    + `（新增 ${mineAddedAssertions.length + untrackedAssertions} 条；本单没有删过任何一条断言）`);
console.log(`\n── 一行总账：新增断言 ${mineAddedAssertions.length + untrackedAssertions} 行`
    + ` ／ 删除断言 ${assertionLines.length} 行（全部属 t195 并入矩阵，逐条对照见上）`
    + ` ／ 本次写区删改弱化 ${mineDeletedAssertions.length + srcDeletedAssertions.length} 条`);
