#!/usr/bin/env node
/**
 * 验收拒绝分类器**准确率复算**（施工总纲 §15.4 判据 / t61 验证 V2 / t74 修复单）。
 *
 * ── 它解决什么 ──────────────────────────────────────────────────────────────
 * 「验收拒绝分类准确率 ≥95%」这条判据必须有**一把尺子**，而且这把尺子得能被别人
 * 原地重跑。本脚本就是那把尺子：
 *   · 读 **200 条独立人工标签**（`docs/measurements/2026-12-08-accept-reject-labels.jsonl`，
 *     打标人全程没看过分类器实现）；
 *   · 把老账本里对应的 reject 记录喂给 `classifyReject()`（确定性规则，不调模型）；
 *   · 输出**四类主分类准确率**、**全类别准确率**、**完整混淆矩阵**与逐条错分清单；
 *   · 四类主分类准确率低于阈值（默认 95%）⇒ **退出码非 0**。
 *
 * ── 分类口径（与 `scripts/accept-replay.mjs` 完全一致）───────────────────────
 *   · 分类器输入 = 老账本里那条 reject 记录本身（`reason` + `accept{text, milestoneText,
 *     evidence, exitCode}`）—— **两层验收的子条目原文（milestoneText）也算进去**，
 *     实现细节的判定靠的就是它；
 *   · 「同一条证据原样重交」按**同一条验收原文**的证据历史判定（与回放脚本同一口径：
 *     先按文件顺序扫全量 reject，边扫边把证据原文攒起来）。
 *
 * ── 只读（老账本一个字都不许改）──────────────────────────────────────────────
 *   跑前跑后各拍一次全量账本快照（文件名 + 大小 + mtime + sha256），逐个比对：
 *   **任何文件被改写 ⇒ 退出码 3**（本次读数不可信）。本脚本只读，不写账本。
 *
 * ── 用法 ────────────────────────────────────────────────────────────────────
 *   node scripts/accept-accuracy.mjs                    # 默认阈值 95%
 *   node scripts/accept-accuracy.mjs --min 90           # 换阈值
 *   node scripts/accept-accuracy.mjs --state-dir <目录> # 换账本目录
 *
 * 退出码：0 = 达标；1 = 四类主分类准确率低于阈值；3 = 只读守卫失败；4 = 入参/数据不对。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

import { ACCEPT_PRECHECK_MAIN_CATEGORIES, classifyReject } from '../src/accept-precheck.js';
import { collectRejects } from './accept-replay.mjs';
import {
    DEFAULT_STATE_DIR,
    compareSnapshots,
    listGuardedFiles,
    snapshotFiles,
} from './sentinel-replay.mjs';
import { createSandboxOnce } from '../test/_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({
    kind: 'test',
    owner: 'dsh-goal-contract',
    label: 'scripts/accept-accuracy.mjs',
});

/** 标签文件（相对仓库根）。 */
const LABELS_REL = path.join('docs', 'measurements', '2026-12-08-accept-reject-labels.jsonl');

/** 仓库根（脚本在 `<repo>/scripts/` 下）。 */
const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

/** 中文名（给人看的）。 */
const CATEGORY_LABELS = Object.freeze({
    env: '环境失败',
    'brittle-evidence': '证据太脆',
    'evidence-mismatch': '证据对不上',
    unprovable: '压根判不了',
    'real-failure': '**真失败**',
    'repeat-evidence': '同一证据重交',
    'reviewer-down': '验收员自己挂了',
    'acceptance-replaced': '验收被改过',
    compound: '一勾勾几条',
    'implementation-detail': '写成实现细节',
    unknown: '**不可分类**',
});

/**
 * 解析命令行（只认 `--state-dir` / `--labels` / `--min`）。
 *
 * @param {string[]} argv 命令行参数。
 * @returns {{stateDir: string, labelsFile: string, min: number}} 配置。
 */
export function parseAccuracyArgs(argv = []) {
    const cfg = {
        stateDir: DEFAULT_STATE_DIR,
        labelsFile: path.join(REPO_ROOT, LABELS_REL),
        min: 95,
        mutationCheck: false,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const one = String(argv[i] ?? '');
        if (one === '--state-dir' && argv[i + 1] !== undefined) {
            cfg.stateDir = String(argv[++i]);
        } else if (one === '--labels' && argv[i + 1] !== undefined) {
            cfg.labelsFile = String(argv[++i]);
        } else if (one === '--min' && argv[i + 1] !== undefined) {
            const value = Number(argv[++i]);
            if (!Number.isFinite(value)) throw new Error('--min 要一个数字');
            cfg.min = value;
        } else if (one === '--mutation-check') {
            cfg.mutationCheck = true;
        } else if (one === '--help' || one === '-h') {
            throw new Error('用法：node scripts/accept-accuracy.mjs [--state-dir <目录>] [--labels <文件>] [--min <百分比>] [--mutation-check]');
        } else {
            throw new Error('认不出的参数：' + one);
        }
    }
    return cfg;
}

/**
 * 读标签文件（200 行 JSONL）。
 *
 * @param {string} file 标签文件路径。
 * @returns {object[]} 标签数组。
 */
export function readLabels(file) {
    const raw = fs.readFileSync(file, 'utf8');
    const out = [];
    raw.split(/\r?\n/).forEach((line) => {
        const text = line.trim();
        if (text === '') return;
        out.push(JSON.parse(text));
    });
    return out;
}

/**
 * 把老账本里的 reject 全量分类（口径与 `scripts/accept-replay.mjs` 一致：
 * 按文件顺序扫，边扫边按「验收原文」攒证据原文，用来判「同一条证据原样重交」）。
 *
 * @param {object[]} records `collectRejects()` 的结果。
 * @returns {{items: object[]}} 每条记录带上分类结果。
 */
export function classifyLedgerRejects(records) {
    const items = [];
    const seenEvidenceByAcceptance = new Map();
    for (const rec of records) {
        const key = String(rec?.accept?.text ?? '');
        const previousEvidence = seenEvidenceByAcceptance.get(key) ?? [];
        const result = classifyReject(rec, { previousEvidence });
        const evidenceText = String(rec?.accept?.evidence ?? '');
        if (evidenceText !== '') {
            previousEvidence.push(evidenceText);
            seenEvidenceByAcceptance.set(key, previousEvidence);
        }
        items.push({
            goalId: rec?._goalId ?? '',
            at: rec?._at ?? 0,
            exitCode: rec?.accept?.exitCode ?? null,
            category: String(result?.category ?? 'unknown'),
            canMark: result?.canMark ?? null,
            countsAsRetryAttempt: result?.countsAsRetryAttempt === true,
            nextSteps: Array.isArray(result?.nextSteps) ? result.nextSteps : [],
            why: String(result?.why ?? ''),
        });
    }
    return { items };
}

/**
 * 比对：标签 × 分类。
 *
 * @param {object[]} labels 标签数组。
 * @param {object[]} items 分类结果数组。
 * @returns {object} 统计结果。
 */
export function compareWithLabels(labels, items) {
    const byKey = new Map();
    for (const one of items) {
        const key = `${one.goalId}@${one.at}`;
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(one);
    }
    const rows = [];
    let unmatched = 0;
    let exitMismatch = 0;
    for (const label of labels) {
        const key = `${label.sessionId}@${label.at}`;
        const candidates = byKey.get(key) ?? [];
        if (candidates.length === 0) {
            unmatched += 1;
            continue;
        }
        const hit = candidates[0];
        if ((hit.exitCode ?? null) !== (label.exitCode ?? null)) exitMismatch += 1;
        rows.push({
            expected: String(label.expected ?? ''),
            predicted: hit.category,
            exitCode: label.exitCode ?? null,
            why: String(label.why ?? ''),
            reason: String(label.reason ?? ''),
        });
    }

    const main = ACCEPT_PRECHECK_MAIN_CATEGORIES;
    const mainRows = rows.filter((one) => main.includes(one.expected));
    const mainHit = mainRows.filter((one) => one.expected === one.predicted).length;
    const allHit = rows.filter((one) => one.expected === one.predicted).length;

    // 混淆矩阵：行 = 人工标签，列 = 分类器结果。
    const categories = [...new Set(rows.flatMap((one) => [one.expected, one.predicted]))].sort();
    const matrix = {};
    for (const expected of categories) {
        matrix[expected] = {};
        for (const predicted of categories) matrix[expected][predicted] = 0;
    }
    for (const one of rows) {
        matrix[one.expected][one.predicted] += 1;
    }

    const recall = {};
    for (const expected of categories) {
        const total = rows.filter((one) => one.expected === expected).length;
        if (total === 0) continue;
        recall[expected] = { hit: matrix[expected][expected], total };
    }

    return {
        rows,
        categories,
        matrix,
        recall,
        unmatched,
        exitMismatch,
        mainTotal: mainRows.length,
        mainHit,
        mainRate: mainRows.length === 0 ? 0 : (100 * mainHit) / mainRows.length,
        allTotal: rows.length,
        allHit,
        allRate: rows.length === 0 ? 0 : (100 * allHit) / rows.length,
    };
}

/**
 * 安全边界自检（§15.4 / t74 判据二）：真失败不许给「可以勾」的建议。
 *
 * @param {object[]} items 分类结果数组。
 * @returns {{realFailures: number, canMarkTrueInRealFailure: number, markWordInRealFailure: number,
 *            canMarkTrueOutsideRealFailure: number}} 自检读数。
 */
export function checkSafety(items) {
    const realFailures = items.filter((one) => one.category === 'real-failure');
    const outside = items.filter((one) => one.category !== 'real-failure');
    return {
        realFailures: realFailures.length,
        canMarkTrueInRealFailure: realFailures.filter((one) => one.canMark === true).length,
        markWordInRealFailure: realFailures.filter((one) => JSON.stringify(one.nextSteps).includes('勾')).length,
        canMarkTrueOutsideRealFailure: outside.filter((one) => one.canMark === true).length,
    };
}

/**
 * 渲染给人看的报告。
 *
 * @param {object} input 报告素材。
 * @returns {string} markdown。
 */
export function renderReport(input) {
    const { compare, safety, meta } = input;
    const lines = [];
    lines.push('# 验收拒绝分类器准确率复算');
    lines.push('');
    lines.push('> 尺子：200 条**独立人工标签** × `src/accept-precheck.js` 的 `classifyReject()`。');
    lines.push('> 标签文件：`' + meta.labelsFile + '`');
    lines.push('> 账本（只读）：`' + meta.ledgerDir + '`（reject 记录 ' + meta.rejects + ' 条）');
    lines.push('');
    lines.push('## 一、总表');
    lines.push('');
    lines.push('| 口径 | 分母 | 命中 | 准确率 |');
    lines.push('|---|---|---|---|');
    lines.push('| **四类主分类**（env / brittle-evidence / evidence-mismatch / unprovable） | ' + compare.mainTotal + ' | ' + compare.mainHit + ' | **' + compare.mainRate.toFixed(2) + '%** |');
    lines.push('| 全类别（200 条逐条比对） | ' + compare.allTotal + ' | ' + compare.allHit + ' | ' + compare.allRate.toFixed(2) + '% |');
    lines.push('');
    lines.push('## 二、混淆矩阵（行 = 人工标签 expected，列 = 分类器 category）');
    lines.push('');
    lines.push('| expected ↓ / category → | ' + compare.categories.join(' | ') + ' | 合计 |');
    lines.push('|---' + compare.categories.map(() => '---').join('|') + '|---|');
    for (const expected of compare.categories) {
        const row = compare.matrix[expected];
        const total = compare.categories.reduce((sum, one) => sum + (row[one] ?? 0), 0);
        lines.push('| `' + expected + '`（' + (CATEGORY_LABELS[expected] ?? '') + '） | '
            + compare.categories.map((one) => String(row[one] ?? 0)).join(' | ')
            + ' | ' + total + ' |');
    }
    lines.push('');
    lines.push('## 三、逐标签召回');
    lines.push('');
    lines.push('| 标签类别 | 判对 / 总数 | 召回 |');
    lines.push('|---|---|---|');
    for (const [name, value] of Object.entries(compare.recall)) {
        lines.push('| `' + name + '` | ' + value.hit + ' / ' + value.total + ' | ' + (100 * value.hit / value.total).toFixed(1) + '% |');
    }
    lines.push('');
    lines.push('## 四、安全边界自检');
    lines.push('');
    lines.push('| 检查项 | 读数 |');
    lines.push('|---|---|');
    lines.push('| 判为真失败的记录数 | ' + safety.realFailures + ' |');
    lines.push('| 真失败里 `canMark === true` | **' + safety.canMarkTrueInRealFailure + '** |');
    lines.push('| 真失败的 nextSteps 全文含「勾」 | **' + safety.markWordInRealFailure + '** |');
    lines.push('| 非真失败里 `canMark === true` | **' + safety.canMarkTrueOutsideRealFailure + '** |');
    lines.push('');
    lines.push('## 五、错分清单');
    lines.push('');
    const errors = compare.rows.filter((one) => one.expected !== one.predicted);
    if (errors.length === 0) {
        lines.push('（无）');
    } else {
        lines.push('| # | expected | predicted | exitCode | 拒因摘录 |');
        lines.push('|---|---|---|---|---|');
        errors.forEach((one, index) => {
            lines.push('| ' + (index + 1) + ' | `' + one.expected + '` | `' + one.predicted + '` | ' + one.exitCode + ' | '
                + String(one.reason).replace(/\|/g, '\\|').slice(0, 120) + ' |');
        });
    }
    lines.push('');
    lines.push('## 六、只读证明');
    lines.push('');
    lines.push('- 跑前跑后账本快照比对：**' + (meta.readOnlyOk ? '逐文件一致（内容被改写 0 个）' : '**有文件被改写**') + '**');
    lines.push('- 文件数 / 总字节 / **聚合 sha256**：');
    lines.push('  - 跑前：' + meta.before.files + ' 个文件 / ' + meta.before.bytes + ' 字节 / `' + meta.before.sha256 + '`');
    lines.push('  - 跑后：' + meta.after.files + ' 个文件 / ' + meta.after.bytes + ' 字节 / `' + meta.after.sha256 + '`');
    lines.push('- 两次聚合 sha256 **' + (meta.before.sha256 === meta.after.sha256 ? '完全一致 ⇒ 老账本一个字都没动' : '不一致（有问题！）') + '**');
    lines.push('- 被改写的文件数：' + meta.modifiedCount + '；只在尾部追加（宿主自己写的）：' + meta.appendOnlyCount);
    lines.push('- 本脚本只读账本，不写任何账本文件。');
    lines.push('');
    return lines.join('\n');
}

/**
 * 给一组文件算**聚合 sha256**（文件名 + 各文件 sha256，按文件名排序后逐个累加）。
 *
 * ★ 一把能直接念出来的尺子：跑前跑后两次聚合 sha256 一样 ⇒ 老账本一个字节都没动。
 *
 * @param {Map<string, {size: number, sha256: string}>} snapshot 快照。
 * @returns {{files: number, bytes: number, sha256: string}} 聚合读数。
 */
export function aggregateDigest(snapshot) {
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    let files = 0;
    for (const file of [...snapshot.keys()].sort()) {
        const one = snapshot.get(file);
        hash.update(path.basename(file));
        hash.update(String(one?.sha256 ?? ''));
        bytes += Math.max(0, Number(one?.size ?? 0));
        files += 1;
    }
    return { files, bytes, sha256: hash.digest('hex') };
}

/**
 * 变异清单：把 t74 的每一处修复**回退**（每个根因一条）。
 *
 * ★ 用法：`--mutation-check` —— 把 `src/accept-precheck.js` 与
 *   `test/sentinel-accept-precheck.test.mjs` 复制到临时目录，在副本上回退这些修复，
 *   再跑那份用例：**必须变红**（变绿说明用例没牙）。仓库里的源码一个字节都不动。
 *
 * @type {readonly {name: string, from: string, to: string}[]}
 */
export const MUTATIONS = Object.freeze([
    {
        name: '旧顺序：原样重交抢在环境类前面',
        from: '    if (hasExit && (exit === 127 || exit === 128 || exit === 129)) {',
        to: '    if (hasExit && (exit === 127 || exit === 128 || exit === 129) && !isRepeatEvidence(info, opts)) {',
    },
    {
        name: '旧顺序：同一条证据重交抢在脆证据前面',
        move: {
            block: [
                '    // ⑨ 同一条证据原样重交（从历史里看出来的）—— 只在别的信号都解释不了时才用它。',
                '    if (isRepeatEvidence(info, opts)) {',
                '        return makeResult(',
                "            'repeat-evidence',",
                "            '这条证据跟上一次**原样重交**（没跑新东西）—— 该拒，得交一条新证据。',",
                "            'high',",
                '            info.acceptance,',
                '        );',
                '    }',
                '',
                '',
            ].join('\n'),
            before: '    // ④ 证据写脆了（§15.4 判据二）',
        },
    },
    {
        name: 'exitCode=-1 的「二审说证据不够」判据删掉',
        from: '    if (noExitCode && reviewerSaidInsufficient) {',
        to: '    if (false && noExitCode && reviewerSaidInsufficient) {',
    },
    {
        name: 'exitCode=-1 的「内容真的不在」判据删掉',
        from: '    if (noExitCode && CONTENT_MISSING_RE.test(signal)) {',
        to: '    if (false && noExitCode && CONTENT_MISSING_RE.test(signal)) {',
    },
    {
        name: '占位命令判据删掉',
        from: '    if (PLACEHOLDER_EVIDENCE_RE.test(signal)) {',
        to: '    if (false && PLACEHOLDER_EVIDENCE_RE.test(signal)) {',
    },
    {
        name: '「二审说证据不够」不再挡在 reviewer-down 前面',
        from: '    if (!reviewerSaidInsufficient && REVIEWER_DOWN_RE.test(signal)) {',
        to: '    if (REVIEWER_DOWN_RE.test(signal)) {',
    },
    {
        name: 'REVIEWER_DOWN_RE 重新吃「失败/没跑」',
        from: '不可用|没起来|degraded',
        to: '不可用|失败|没跑|没起来|degraded',
    },
    {
        name: '两层验收的子条目原文不参与判定',
        from: '    push(accept.milestoneText);',
        to: '    // MUTATION: 子条目原文不参与判定',
    },
    {
        name: '口径⑥ 回退（退出码 > 0 也先看实现细节）',
        from: '    if (!commandReallyFailed) {',
        to: '    if (true) {',
    },
    {
        name: '实现词表缩回旧版',
        from: "    'flag', '变量', '行数', '行号', '实现',\n    // ↓ t74：补齐 §15.4 判据五词表里原来漏掉的那几个（t61 的错分里有 5 条是词表不够用）。\n    '源码', '字节', '字段名', '常量', '函数名', '标识符', 'md5', 'sha256',",
        to: "    'flag', '变量', '行数', '行号', '实现',",
    },
    {
        name: 'cwd 不存在不再算环境',
        from: '    if (CWD_ENV_RE.test(signal)) {',
        to: '    if (false && CWD_ENV_RE.test(signal)) {',
    },
    {
        name: 'EPERM 不再算环境',
        from: '    if (EPERM_ENV_RE.test(signal)) {',
        to: '    if (false && EPERM_ENV_RE.test(signal)) {',
    },
    {
        name: '脆证据只在退出码 > 0 时才算（回到旧版：文件类证据（-1）认不出脆证据）',
        from: '    if (FILE_MISSING_RE.test(signal)) {',
        to: '    if (positiveExit && FILE_MISSING_RE.test(signal)) {',
    },
]);

/**
 * 把源码回退成「修复前」的样子（逐条替换；锚点找不到就报错，不许静默跳过）。
 *
 * @param {string} source 原始源码。
 * @returns {string} 变异后的源码。
 */
export function applyMutations(source) {
    let out = source;
    for (const one of MUTATIONS) {
        if (one.move) {
            // 「把这一段挪到那一段前面」—— 模拟旧的判定顺序。
            if (!out.includes(one.move.block)) throw new Error('变异锚点（要挪的块）找不到：' + one.name);
            if (!out.includes(one.move.before)) throw new Error('变异锚点（要挪到的位置）找不到：' + one.name);
            out = out.replace(one.move.block, '');
            out = out.replace(one.move.before, one.move.block + one.move.before);
            continue;
        }
        if (!out.includes(one.from)) throw new Error('变异锚点找不到：' + one.name);
        out = out.split(one.from).join(one.to);
    }
    return out;
}

/**
 * 变异自证：回退修复 ⇒ 用例必须变红。
 *
 * ★ 全程在**临时目录的副本**上做，仓库里的源码一个字节都不动。
 *
 * @returns {{ok: boolean, failed: number, failedNames: string[], exitCode: number|null, note: string}} 结果。
 */
export function runMutationCheck() {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-mutation-'));
    try {
        fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });
        fs.mkdirSync(path.join(tmpRoot, 'test'), { recursive: true });
        // ★ 整个 src/ 都复制过去（rules.js 还要 import ./contract-empty.js 等同目录文件）。
        for (const name of fs.readdirSync(path.join(REPO_ROOT, 'src'))) {
            if (!name.endsWith('.js')) continue;
            fs.copyFileSync(path.join(REPO_ROOT, 'src', name), path.join(tmpRoot, 'src', name));
        }
        fs.copyFileSync(
            path.join(REPO_ROOT, 'test', 'sentinel-accept-precheck.test.mjs'),
            path.join(tmpRoot, 'test', 'sentinel-accept-precheck.test.mjs'),
        );
        const mutated = applyMutations(fs.readFileSync(path.join(tmpRoot, 'src', 'accept-precheck.js'), 'utf8'));
        fs.writeFileSync(path.join(tmpRoot, 'src', 'accept-precheck.js'), mutated, 'utf8');

        const run = spawnSync(
            process.execPath,
            ['--test', 'test/sentinel-accept-precheck.test.mjs'],
            { cwd: tmpRoot, encoding: 'utf8' },
        );
        const output = String(run.stdout ?? '') + String(run.stderr ?? '');
        // 同一条用例在「内联列表」与「failing tests 汇总」里各出现一次 ⇒ 去重。
        const failedNames = [...new Set([...output.matchAll(/^✖\s+(.+?)\s+\(\d/gm)].map((one) => one[1].trim()))];
        const t74Failed = failedNames.filter((one) => one.startsWith('t74'));
        return {
            ok: (run.status !== 0) && t74Failed.length >= 4,
            failed: failedNames.length,
            failedNames,
            t74Failed: t74Failed.length,
            exitCode: run.status,
            note: '在临时目录的副本上回退 ' + MUTATIONS.length + ' 处修复后，用例必须变红',
        };
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
}

/**
 * 跑一次复算。
 *
 * @param {string[]} argv 命令行参数。
 * @returns {{exitCode: number, compare: object, safety: object, report: string}} 结果。
 */
export function runAccuracy(argv = []) {
    const cfg = parseAccuracyArgs(argv);
    const labels = readLabels(cfg.labelsFile);

    const guarded = listGuardedFiles(cfg.stateDir);
    const before = snapshotFiles(guarded);
    const ledgerDir = path.join(cfg.stateDir, 'ledger');
    const collect = collectRejects(ledgerDir, { limit: 0 });
    const classified = classifyLedgerRejects(collect.records);
    const after = snapshotFiles(guarded);
    const readOnly = compareSnapshots(before, after);

    const compare = compareWithLabels(labels, classified.items);
    const safety = checkSafety(classified.items);
    const report = renderReport({
        compare,
        safety,
        meta: {
            labelsFile: cfg.labelsFile,
            ledgerDir,
            rejects: collect.records.length,
            readOnlyOk: readOnly.ok,
            before: aggregateDigest(before),
            after: aggregateDigest(after),
            modifiedCount: readOnly.modified.length,
            appendOnlyCount: readOnly.appendOnly.length,
        },
    });

    let exitCode = 0;
    if (!readOnly.ok) exitCode = 3;
    else if (compare.unmatched > 0) exitCode = 4;
    else if (compare.mainRate < cfg.min) exitCode = 1;
    else if (safety.canMarkTrueInRealFailure > 0 || safety.markWordInRealFailure > 0 || safety.canMarkTrueOutsideRealFailure > 0) exitCode = 1;

    return { exitCode, compare, safety, report, min: cfg.min };
}

const SELF_FILE = path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === SELF_FILE;

if (invokedDirectly) {
    try {
        const cfg = parseAccuracyArgs(process.argv.slice(2));
        if (cfg.mutationCheck) {
            const mutation = runMutationCheck();
            console.log('# 变异自证（把 t74 的修复回退，用例必须变红）');
            console.log('');
            console.log('- 回退的修复处数：' + MUTATIONS.length);
            console.log('- 变异后跑用例的退出码：' + mutation.exitCode + '（0 = 变绿 = 用例没牙，不合格）');
            console.log('- 变红的用例数：' + mutation.failed + '（其中 t74 新增的：' + mutation.t74Failed + '）');
            for (const name of mutation.failedNames) console.log('  ✖ ' + name);
            console.log('');
            if (mutation.ok) {
                console.log('✅ 变异自证通过：回退修复后 t74 的用例确实变红（≥4 条），说明这些用例有牙。');
                process.exit(0);
            }
            console.error('❌ 变异自证不通过：回退修复后用例没有如期变红（或变红不足 4 条）—— 用例可能没钉住修复。');
            process.exit(1);
        }
        const result = runAccuracy(process.argv.slice(2));
        console.log(result.report);
        console.log('');
        if (result.exitCode === 3) {
            console.error('❌ 只读守卫失败：老账本里有文件内容被改写，本次读数不可信。');
        } else if (result.exitCode === 4) {
            console.error('❌ 标签与账本对不上（有 ' + result.compare.unmatched + ' 条没匹配上），本次读数不可信。');
        } else if (result.exitCode === 1) {
            console.error('❌ 四类主分类准确率 ' + result.compare.mainRate.toFixed(2) + '% < 阈值 ' + result.min + '%（或安全边界被放松）。');
        } else {
            console.log('✅ 四类主分类准确率 ' + result.compare.mainRate.toFixed(2) + '% ≥ ' + result.min + '%'
                + '（' + result.compare.mainHit + '/' + result.compare.mainTotal + '）；全类别 '
                + result.compare.allRate.toFixed(2) + '%（' + result.compare.allHit + '/' + result.compare.allTotal + '）。');
        }
        process.exit(result.exitCode);
    } catch (err) {
        console.error('复算失败：' + String(err?.message ?? err));
        process.exit(4);
    }
}
