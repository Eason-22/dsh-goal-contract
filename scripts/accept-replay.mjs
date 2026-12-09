#!/usr/bin/env node
/**
 * 离线回放 B：把老账本里**全部 reject** 用新分类器重跑一遍，给类别分布与建议。
 *
 * 施工总纲 §15 的验收部分能不能站住，看这里：历史上每一次「勾不上」
 * 到底属于四类主分类（环境 / 证据脆 / 证据对不上 / 判不了）还是**真失败**。
 *
 * ── 输入（**全部只读**）────────────────────────────────────────────────────
 *   · `<stateDir>/ledger/*.jsonl` —— 老账本分片（实测 3497 个文件 / 102MB / 2536 条 reject）
 *   一条 reject 的形状（抄自 ledger.js 的 normalizeAcceptPayload）：
 *   ```json
 *   {"kind":"reject","reason":"…","accept":{"index":0,"checked":false,"text":"…",
 *     "evidence":"…","exitCode":1,"milestone":"m3","milestoneText":"…"}}
 *   ```
 *
 * ── 输出（只落这两个地方）────────────────────────────────────────────────
 *   · `<outDir>/accept.jsonl`        —— 每条 reject 一行：分类 + 置信度 + 是否占补证次数 + 三条建议
 *   · `<outDir>/accept-summary.md`   —— 四类分布、不可分类清单、按验收原文的排行、只读证明
 *
 * ── 分类口径 ─────────────────────────────────────────────────────────────
 *   直接用 `src/accept-precheck.js` 的 {@link classifyReject}（**确定性**：退出码 + 关键词，
 *   不调模型、不读盘）。它给 11 个细分类，其中 §15.4 的**四类主分类**是：
 *     `env`（环境坏了）、`brittle-evidence`（证据太脆）、`evidence-mismatch`（证据对不上）、
 *     `unprovable`（压根判不了）。
 *   其余（`real-failure` / `repeat-evidence` / `reviewer-down` / `acceptance-replaced` /
 *   `compound` / `implementation-detail` / `unknown`）单独列，**不与四类主分类混算**。
 *
 * ★ 「不可分类」= 落到 `unknown` 的那些：字段缺失 / 读不出读数 / 文案对不上任何判据。
 *   它们**不代表真失败**（分类器明确拒绝把读不出来的当成真失败），单独列清单。
 *
 * ── 只读证明 ─────────────────────────────────────────────────────────────
 *   与 A 脚本同一套：跑前跑后整文件 sha256，区分「没变 / 只追长 / 被改写」。
 *   任何被改写 ⇒ **exit 3**。
 *
 * ── 用法 ─────────────────────────────────────────────────────────────────
 *   node scripts/accept-replay.mjs --limit 200 --dry-run
 *   node scripts/accept-replay.mjs                  # 全量
 *
 * 退出码：0 = 正常；3 = 只读守卫失败；4 = 入参错。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
    ACCEPT_PRECHECK_MAIN_CATEGORIES,
    classifyReject,
    seasonStats,
} from '../src/accept-precheck.js';
import {
    DEFAULT_OUT_DIR,
    DEFAULT_STATE_DIR,
    compareSnapshots,
    listGuardedFiles,
    parseArgs,
    readJsonl,
    renderCategoryBar,
    snapshotFiles,
} from './sentinel-replay.mjs';

/** 四类主分类的中文名（报告里给人看）。 */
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
 * 从账本行里挑出 reject 记录，并转成分类器要的形状。
 *
 * @param {object} row 账本里的一行。
 * @returns {object|null} 分类器输入（`{kind:'reject', reason, accept, output}`）；不是 reject 给 null。
 */
export function toRejectRecord(row) {
    if (!row || typeof row !== 'object') return null;
    if (String(row.kind ?? '') !== 'reject') return null;
    const accept = row.accept && typeof row.accept === 'object' ? row.accept : {};
    return {
        kind: 'reject',
        reason: String(row.reason ?? ''),
        accept: {
            index: accept.index,
            checked: accept.checked,
            text: accept.text,
            evidence: accept.evidence,
            exitCode: accept.exitCode,
            milestone: accept.milestone,
            milestoneText: accept.milestoneText,
        },
        // 可选字段原样带上（分类器认得 output / failureKind / envFailed / reviewerDown…）
        ...(row.output !== undefined ? { output: row.output } : {}),
        ...(row.failureKind !== undefined ? { failureKind: row.failureKind } : {}),
        ...(row.envFailed !== undefined ? { envFailed: row.envFailed } : {}),
        ...(row.timedOut !== undefined ? { timedOut: row.timedOut } : {}),
        ...(row.reviewerDown !== undefined ? { reviewerDown: row.reviewerDown } : {}),
        ...(row.degraded !== undefined ? { degraded: row.degraded } : {}),
        // 溯源用
        _goalId: String(row.goalId ?? ''),
        _at: Number(row.at ?? 0),
        _revision: row.revision,
    };
}

/**
 * 读整个 ledger 目录，收集全部 reject。
 *
 * @param {string} ledgerDir ledger 目录。
 * @param {{limit?: number}} [options] `limit` = 最多取多少条 reject（0 = 全量）。
 * @returns {{records: object[], files: number, badLines: number, totalLedgerRows: number}} 结果。
 */
export function collectRejects(ledgerDir, { limit = 0 } = {}) {
    const out = [];
    let files = 0;
    let badLines = 0;
    let totalLedgerRows = 0;
    let names = [];
    try {
        names = fs.readdirSync(ledgerDir).filter((name) => name.endsWith('.jsonl')).sort();
    } catch {
        return { records: out, files: 0, badLines: 0, totalLedgerRows: 0 };
    }
    for (const name of names) {
        if (limit > 0 && out.length >= limit) break;
        files += 1;
        const { records, badLines: bad } = readJsonl(path.join(ledgerDir, name));
        badLines += bad;
        totalLedgerRows += records.length;
        for (const row of records) {
            if (limit > 0 && out.length >= limit) break;
            const rec = toRejectRecord(row);
            if (rec !== null) out.push(rec);
        }
    }
    return { records: out, files, badLines, totalLedgerRows };
}

/**
 * 给每条 reject 分类，并按类别汇总。
 *
 * @param {object[]} records `collectRejects()` 的记录。
 * @returns {{items: object[], byCategory: Map<string, number>, mainCategoryCounts: object, unclassified: object[], retryPolicySplit: object}} 结果。
 */
export function classifyAll(records) {
    const items = [];
    const byCategory = new Map();
    const unclassified = [];
    const mainCategoryCounts = {};
    for (const name of ACCEPT_PRECHECK_MAIN_CATEGORIES) mainCategoryCounts[name] = 0;
    let countsAsRetry = 0;
    let notRetry = 0;

    // 同一个验收原文的证据原文序列（判「同一条证据原样重交」用）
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

        const category = String(result?.category ?? 'unknown');
        byCategory.set(category, (byCategory.get(category) || 0) + 1);
        if (ACCEPT_PRECHECK_MAIN_CATEGORIES.includes(category)) mainCategoryCounts[category] += 1;
        if (result?.countsAsRetryAttempt === true) countsAsRetry += 1;
        else notRetry += 1;

        const item = {
            goalId: rec._goalId,
            at: rec._at,
            revision: rec._revision,
            index: rec?.accept?.index,
            acceptance: String(rec?.accept?.text ?? ''),
            milestone: rec?.accept?.milestone ?? '',
            exitCode: rec?.accept?.exitCode ?? null,
            category,
            confidence: String(result?.confidence ?? ''),
            countsAsRetryAttempt: result?.countsAsRetryAttempt === true,
            canMark: result?.canMark ?? null,
            why: String(result?.why ?? ''),
            nextSteps: Array.isArray(result?.nextSteps)
                ? result.nextSteps.map((one) => ({ id: one?.id ?? '', action: one?.action ?? '', label: one?.label ?? '', tool: one?.tool ?? '' }))
                : [],
        };
        items.push(item);
        if (category === 'unknown') {
            unclassified.push({
                goalId: item.goalId,
                at: item.at,
                acceptance: item.acceptance.slice(0, 120),
                reason: String(rec?.reason ?? '').slice(0, 200),
            });
        }
    }

    return {
        items,
        byCategory,
        mainCategoryCounts,
        unclassified,
        retryPolicySplit: { countsAsRetry, notRetry },
    };
}

/**
 * 渲染 accept-summary.md。
 *
 * @param {object} input 各部分结果。
 * @returns {string} markdown。
 */
export function renderAcceptSummaryMarkdown({
    classified,
    stats,
    collect,
    readOnly,
    meta,
}) {
    const lines = [];
    const total = classified.items.length;
    lines.push('# 离线回放 B：历史 reject 分类报告');
    lines.push('');
    lines.push('> 生成方式：`node scripts/accept-replay.mjs' + (meta.limit > 0 ? ' --limit ' + meta.limit : '') + (meta.dryRun ? ' --dry-run' : '') + '`');
    lines.push('> 老账本（只读）：`' + path.join(meta.stateDir, 'ledger') + '`');
    lines.push('');
    lines.push('## 一、读了多少');
    lines.push('');
    lines.push('| 项 | 数 |');
    lines.push('|---|---|');
    lines.push('| ledger 分片文件 | ' + collect.files + ' |');
    lines.push('| 账本总行数 | ' + collect.totalLedgerRows + ' |');
    lines.push('| **reject 条数（本次分类）** | **' + total + '** |');
    lines.push('| 坏行（JSON 解析失败） | ' + collect.badLines + ' |');
    lines.push('');
    lines.push('## 二、四类主分类分布（§15.4）');
    lines.push('');
    lines.push('| 主分类 | 中文 | 条数 | 占比 |');
    lines.push('|---|---|---|---|');
    for (const name of ACCEPT_PRECHECK_MAIN_CATEGORIES) {
        const count = classified.mainCategoryCounts[name] ?? 0;
        const pct = total === 0 ? '0.00%' : ((count / total) * 100).toFixed(2) + '%';
        lines.push('| `' + name + '` | ' + (CATEGORY_LABELS[name] ?? '') + ' | ' + count + ' | ' + pct + ' |');
    }
    const mainSum = ACCEPT_PRECHECK_MAIN_CATEGORIES.reduce((sum, name) => sum + (classified.mainCategoryCounts[name] ?? 0), 0);
    lines.push('| **四类合计** |  | **' + mainSum + '** | ' + (total === 0 ? '0.00%' : ((mainSum / total) * 100).toFixed(2) + '%') + ' |');
    lines.push('');
    lines.push('## 三、全部细分类分布');
    lines.push('');
    lines.push('| 细分类 | 中文 | 条数 | 条形 |');
    lines.push('|---|---|---|---|');
    const sorted = [...classified.byCategory.entries()].sort((a, b) => b[1] - a[1]);
    for (const [name, count] of sorted) {
        lines.push('| `' + name + '` | ' + (CATEGORY_LABELS[name] ?? '') + ' | ' + count + ' | ' + renderCategoryBar(count, total) + ' |');
    }
    lines.push('');
    lines.push('## 四、不可分类清单（`unknown`）');
    lines.push('');
    if (classified.unclassified.length === 0) {
        lines.push('✅ 没有不可分类的记录 —— 每条 reject 都落进了某个明确类别。');
    } else {
        lines.push('共 **' + classified.unclassified.length + '** 条读不出类别（字段缺失 / 读数对不上任何判据）。');
        lines.push('');
        lines.push('> ★ 这些**不代表真失败**：分类器的口径是「读不出来就落 unknown」，');
        lines.push('>   绝不把「无法判定」当成「模型没干好」。');
        lines.push('');
        lines.push('| goalId | 时刻 | 验收（前 60 字） | reason（前 120 字） |');
        lines.push('|---|---|---|---|');
        for (const one of classified.unclassified.slice(0, 50)) {
            const at = one.at ? new Date(one.at).toISOString().slice(0, 19).replace('T', ' ') : '';
            lines.push('| `' + one.goalId.slice(0, 8) + '` | ' + at + ' | ' + escapeCell(one.acceptance) + ' | ' + escapeCell(one.reason) + ' |');
        }
        if (classified.unclassified.length > 50) {
            lines.push('');
            lines.push('（只列前 50 条；完整清单见 `accept.jsonl` 里 category=unknown 的行）');
        }
    }
    lines.push('');
    lines.push('## 五、补证次数口径（§15.5「环境失败不占补证次数」）');
    lines.push('');
    lines.push('| 项 | 条数 |');
    lines.push('|---|---|');
    lines.push('| 算「又一次补证失败」 | ' + classified.retryPolicySplit.countsAsRetry + ' |');
    lines.push('| **不算**（环境/验收员挂了/验收被改/判不了） | ' + classified.retryPolicySplit.notRetry + ' |');
    lines.push('');
    lines.push('## 六、最常勾不上的验收（按验收原文分组）');
    lines.push('');
    if (stats && Array.isArray(stats.acceptanceRanking) && stats.acceptanceRanking.length > 0) {
        lines.push('| 验收原文（前 70 字） | 次数 | 最常见类别 | 最长连续同类 |');
        lines.push('|---|---|---|---|');
        for (const one of stats.acceptanceRanking.slice(0, 15)) {
            lines.push('| ' + escapeCell(String(one.text ?? '').slice(0, 70)) + ' | ' + one.count
                + ' | `' + String(one.top ?? '') + '` | ' + (one.longestRun ?? 0) + ' |');
        }
    } else {
        lines.push('（没有可排行的数据）');
    }
    lines.push('');
    lines.push('## 七、只读证明（跑前跑后 sha256）');
    lines.push('');
    if (readOnly) {
        lines.push('- 受保护文件数：**' + (readOnly.same.length + readOnly.appendOnly.length + readOnly.modified.length) + '**');
        lines.push('- 完全没变：' + readOnly.same.length);
        lines.push('- 只变长、旧前缀逐字节不变（宿主自己追加）：' + readOnly.appendOnly.length);
        lines.push('- **内容被改写：' + readOnly.modified.length + '**');
        lines.push('');
        lines.push('- 结论：**' + (readOnly.ok ? '✅ 只读守住（老账本一个字都没被改）' : '❌ 有文件被改写，本次结果不可信') + '**');
        if (readOnly.modified.length > 0) {
            lines.push('');
            for (const file of readOnly.modified) lines.push('- `' + file + '`');
        }
    } else {
        lines.push('（本次是 --dry-run，没有做跑后快照）');
    }
    lines.push('');
    lines.push('## 八、口径与局限');
    lines.push('');
    lines.push('1. 分类**完全确定性**（退出码 + 关键词），不调模型 —— 同一批账本重跑结果逐字一致。');
    lines.push('2. `unknown` 一律不当真失败；`real-failure` 才是模型真没干好。');
    lines.push('3. 「同一条证据原样重交」需要历史序列：本脚本按**同一验收原文**维护证据序列');
    lines.push('   （`previousEvidence`），所以同一句验收反复勾不上时，重复证据会被识别出来。');
    lines.push('4. 本脚本**不写老账本**（跑前跑后 sha256 对比），输出只落 `' + meta.outDir + '`。');
    lines.push('');
    return lines.join('\n');
}

/** markdown 表格单元里的 `|` 与换行要转义，不然表格会散。 */
function escapeCell(text) {
    return String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').trim();
}

/**
 * 跑一次验收回放。
 *
 * @param {string[]} argv 命令行参数。
 * @returns {{exitCode: number, summary: object, wrote: string[], readOnly: object|null}} 结果。
 */
export function runAcceptReplay(argv = []) {
    const cfg = parseArgs(argv);
    if (cfg.stateDir === '') throw new Error('--state-dir 不能是空串');

    const guarded = listGuardedFiles(cfg.stateDir);
    const before = snapshotFiles(guarded);

    const ledgerDir = path.join(cfg.stateDir, 'ledger');
    const collect = collectRejects(ledgerDir, { limit: cfg.limit });
    const classified = classifyAll(collect.records);
    const stats = seasonStats(collect.records);

    const after = snapshotFiles(guarded);
    const readOnly = compareSnapshots(before, after);

    const summary = {
        files: collect.files,
        totalRows: collect.totalLedgerRows,
        rejects: classified.items.length,
        badLines: collect.badLines,
        mainCategoryCounts: classified.mainCategoryCounts,
        byCategory: Object.fromEntries([...classified.byCategory.entries()].sort((a, b) => b[1] - a[1])),
        unclassified: classified.unclassified.length,
        retryPolicySplit: classified.retryPolicySplit,
        readOnlyOk: readOnly.ok,
    };

    const wrote = [];
    if (!cfg.dryRun) {
        fs.mkdirSync(cfg.outDir, { recursive: true });
        const detailFile = path.join(cfg.outDir, 'accept.jsonl');
        const body = classified.items.map((one) => JSON.stringify(one)).join('\n');
        fs.writeFileSync(detailFile, body === '' ? '' : body + '\n', 'utf8');
        wrote.push(detailFile);
        const summaryFile = path.join(cfg.outDir, 'accept-summary.md');
        fs.writeFileSync(summaryFile, renderAcceptSummaryMarkdown({
            classified, stats, collect, readOnly, meta: cfg,
        }), 'utf8');
        wrote.push(summaryFile);
    } else {
        console.log(renderAcceptSummaryMarkdown({ classified, stats, collect, readOnly, meta: cfg }));
    }

    return { exitCode: readOnly.ok ? 0 : 3, summary, wrote, readOnly };
}

/** 是不是「被直接执行」（被测试 import 时不跑主流程）。 */
const SELF_FILE = path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const invokedDirectly = process.argv[1] !== undefined
    && path.resolve(process.argv[1]) === SELF_FILE;

if (invokedDirectly) {
    try {
        const result = runAcceptReplay(process.argv.slice(2));
        if (result.exitCode !== 0) {
            console.error('❌ 只读守卫失败：老账本里有文件内容被改写，本次结果不可信。');
            process.exit(result.exitCode);
        }
        process.exit(0);
    } catch (err) {
        console.error('回放失败：' + String(err?.message ?? err));
        process.exit(4);
    }
}
