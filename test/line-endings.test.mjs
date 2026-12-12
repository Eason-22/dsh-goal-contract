/**
 * ★★★ t239 机制③：**被跟踪的文本文件必须是 LF**（行尾守卫）。
 *
 * ── 为什么要有这一条 ──────────────────────────────────────────────────────
 * 事故：一次补丁把文件写成了 **CRLF**（Windows 行尾），全量测试只有两条
 * 「逐字比对内容」的变异用例碰巧变红才发现 —— 行尾不是内容，绝大多数守卫看不见它。
 * 于是同一类问题可以静默混进发版：git 上显示「改动 1 行」，编辑器/工具链却处处对不上。
 *
 * ★ 判据（可执行）：`git ls-files --eol` 里 **w/（工作树）** 这一列，
 *   凡是被跟踪的文本文件，不许是 `crlf` 或 `mixed`。
 *   · 用 git 而不是自己读文件：`.gitattributes` 的 `text=auto eol=lf` 口径由 git 自己算，
 *     二进制文件 git 会标 `w/none`（不参与判定），不用手写扩展名白名单；
 *   · 拿不到 git（不是仓库 / 没有 git 命令）⇒ 如实报「这次没判定」，**不静默当绿**。
 *
 * ★ 冻结名单：2026-12-12 那批补丁遗留的 5 个 CRLF 文件（3 个 docs + 2 个），
 *   属**本轮写区之外**（docs / scripts），由 owner 在发版前转成 LF，转完从名单删掉。
 *   口径是**封闭**的：名单里的文件一旦变成 LF ⇒ 本条用例红（逼你删掉失效条目）；
 *   名单外的任何文件写成 CRLF ⇒ 红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/**
 * 2026-12-12 补丁遗留的 CRLF（**冻结名单** —— 不是「允许新文件写成 CRLF」）。
 *
 * ★ 每一条都要写清为什么现在还留着；转成 LF 之后必须从那一条里删掉（否则本用例会红）。
 */
const LEGACY_CRLF = Object.freeze([
    { file: 'docs/DECISION-NEEDED-2026-12-12.md', why: '2026-12-12 补丁写入 CRLF 的遗留（docs 不在本轮写区；发版前由 owner 转 LF）' },
    { file: 'docs/measurements/2026-12-11-goal-contract-0.5.0-verification-log.md', why: '2026-12-12 补丁写入 CRLF 的遗留（docs 不在本轮写区；发版前由 owner 转 LF）' },
    { file: 'docs/measurements/2026-12-12-t224-final-web-verify.md', why: '2026-12-12 补丁写入 CRLF 的遗留（docs 不在本轮写区；发版前由 owner 转 LF）' },
    { file: 'docs/v5-施工总纲-2026-12-09.md', why: '2026-12-12 补丁写入 CRLF 的遗留（docs 不在本轮写区；发版前由 owner 转 LF）' },
    { file: 'scripts/post-merge-check.mjs', why: '2026-12-12 补丁写入 CRLF 的遗留（scripts 不在本轮写区；发版前由 owner 转 LF）' },
]);

/**
 * 用 `git ls-files --eol` 扫工作树行尾。
 *
 * @param {string} repoRoot 仓库根目录。
 * @returns {{available: boolean, reason: string, files: number, counts: Record<string, number>,
 *            hits: Array<{file: string, eol: string}>}} 扫描读数。
 */
export function scanWorkingTreeEol(repoRoot) {
    let raw = '';
    try {
        raw = execFileSync('git', ['ls-files', '--eol', '-z'], {
            cwd: repoRoot,
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        // ★ 拿不到 git ⇒ 如实报告（不静默当绿：CI 同口径才有意义）。
        return {
            available: false,
            reason: String(error?.message ?? error),
            files: 0,
            counts: {},
            hits: [],
        };
    }
    const counts = { lf: 0, crlf: 0, mixed: 0, none: 0, binary: 0, unknown: 0 };
    const hits = [];
    for (const record of raw.split('\0')) {
        if (record === '') continue;
        const tab = record.indexOf('\t');
        const meta = tab < 0 ? record : record.slice(0, tab);
        const file = tab < 0 ? '' : record.slice(tab + 1);
        // ★ `w/-text` = git 判定的二进制（不参与「文本文件必须 LF」的判定）。
        const match = /(?:^|\s)w\/(lf|crlf|mixed|none|-text)(?:\s|$)/u.exec(meta);
        const kind = match ? match[1] : 'unknown';
        const eol = kind === '-text' ? 'binary' : kind;
        counts[eol] = (counts[eol] ?? 0) + 1;
        if (eol === 'crlf' || eol === 'mixed') hits.push({ file, eol });
    }
    return {
        available: true,
        reason: '',
        files: counts.lf + counts.crlf + counts.mixed + counts.none + counts.binary + counts.unknown,
        counts,
        hits,
    };
}

test('★★★ t239 机制③：被跟踪的文本文件必须是 LF（CRLF / mixed ⇒ 红）', (t) => {
    const result = scanWorkingTreeEol(ROOT);
    assert.equal(result.available, true,
        `★ 行尾守卫必须用 git 的同口径（这是 CI 怎么判的唯一依据）：${result.reason}`);
    assert.ok(result.files > 100, `★ 至少要扫到 100 个被跟踪文件（实际 ${result.files}）`);
    const legacy = new Set(LEGACY_CRLF.map((one) => one.file));
    const unexpected = result.hits.filter((one) => !legacy.has(one.file));
    t.diagnostic(`[t239 eol] 扫了 ${result.files} 个被跟踪文件：${JSON.stringify(result.counts)}；`
        + `CRLF/mixed 命中 ${result.hits.length}（冻结名单 ${LEGACY_CRLF.length} 个）`);
    assert.deepEqual(
        unexpected,
        [],
        '★★ 这些被跟踪文件是 CRLF / mixed 行尾（不是 LF）——\n'
        + unexpected.map((one) => `  ${one.eol}  ${one.file}`).join('\n')
        + '\n（把行尾转成 LF；确实是遗留就进 LEGACY_CRLF 并写清理由）',
    );
    // ★ 冻结名单是**封闭**的：文件已经转成 LF ⇒ 名单该删（否则它永远替一个不存在的问题说话）。
    const stale = [...legacy].filter((file) => !result.hits.some((one) => one.file === file));
    assert.deepEqual(stale, [],
        `★★ LEGACY_CRLF 里有**已失效**的条目（这些文件已经是 LF ⇒ 从名单删掉）：${stale.join(' / ')}`);
    for (const one of LEGACY_CRLF) {
        assert.ok(String(one.why ?? '').trim().length >= 8, `★ 冻结名单（${one.file}）必须写清为什么留着（≥8 字）`);
    }
});

test('★★★ t239 机制③ 反证：人为写入 CRLF ⇒ 必红（改回 LF ⇒ 绿）', () => {
    // ★ 临时 git 仓：同一份内容先写成 CRLF，再写成 LF —— 守卫必须分别报红 / 放行。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't239-eol-'));
    try {
        const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
        git(['init', '-q']);
        fs.writeFileSync(path.join(dir, 'a.txt'), 'first\r\nsecond\r\n', 'utf8');
        fs.writeFileSync(path.join(dir, 'b.txt'), 'first\nsecond\n', 'utf8');
        git(['add', 'a.txt', 'b.txt']);
        const withCrlf = scanWorkingTreeEol(dir);
        assert.equal(withCrlf.available, true, '★ 临时仓里也必须走 git 口径');
        assert.deepEqual(
            withCrlf.hits.map((one) => one.file),
            ['a.txt'],
            '★★ 人为写入 CRLF 的文件必须被报出来（这条守卫不是摆设），LF 的那份不许误报',
        );
        // ★ 对照：同一份内容写回 LF（工作树改完重新 add）⇒ 命中消失。
        fs.writeFileSync(path.join(dir, 'a.txt'), 'first\nsecond\n', 'utf8');
        git(['add', 'a.txt']);
        const withLf = scanWorkingTreeEol(dir);
        assert.deepEqual(withLf.hits, [], '★ 改回 LF 之后不许再报（报的是行尾事实，不是文件名）');
        console.log(`  ✔ t239 机制③ 反证读数：CRLF 时命中 ${withCrlf.hits.length} 个（${withCrlf.hits.map((one) => one.file).join(', ')}）；`
            + `改回 LF 后命中 ${withLf.hits.length} 个`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
