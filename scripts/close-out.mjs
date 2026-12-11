#!/usr/bin/env node
/**
 * ★★★ t199（机制接线）：**统一收口入口** —— 三条机制一条命令，每步给**一句话结论**。
 *
 * ★ 为什么要有它（今天出问题的根因）：
 *   t197 把三条机制**写出来**了（写区核对 / 验证窗口锁 / codekg 基线卫生），
 *   但**没人会在正确时机跑它们** —— 机制存在 ≠ 机制生效。
 *   今天：写区越界 8 次靠人工追认、验证窗口被破 2 次产生幻红、基线脏过一次。
 *   ⇒ 现在只有一个入口，三步**按顺序**用它：
 *     ① `lock`     派验证**前**：记下 HEAD + 工作区指纹 + 验证主题（锁文件）
 *     ② `check`    验证结论**前**：核对锁 —— 窗口内被动过 ⇒ 结论**字节失效**（非零退出）
 *     ③ `scope`    任务收口**时**：核对写区 —— 越界且没追认 ⇒ **非零退出并点名**
 *   另有一条 `baseline`：拍基线前 / 收口前核对**基线卫生**（脏 ⇒ 拒绝收口）。
 *
 * ★ 三步的**顺序不能换**（§16「一处口径只有一种说法」）：
 *   先锁（记下当时是哪份字节）→ 再核（结论是不是还在那份字节上）→ 最后收口（改动在不在写区里）。
 *   反过来做毫无意义：没锁就核 = 没得核；没核就收口 = 拿幻红当通过依据。
 *
 * ★ 为什么「一句话结论」是硬要求：
 *   收口的人/代理只读一行就能知道「能不能收」——
 *   三行报告让人自己总结 ⇒ 总结出「看起来没问题」⇒ 机制白做。
 *   ⇒ 每一步的**最后一行**永远是那一句结论（`收口结论：…`），退出码与之对应。
 *
 * 用法：
 *     node scripts/close-out.mjs lock     --topic "第十五轮真机复验" [--task-id t199] [--repo .]
 *     node scripts/close-out.mjs check    [--repo .] [--json]
 *     node scripts/close-out.mjs baseline [--baseline <run.json>] [--dirty-ok] [--repo .] [--json]
 *     node scripts/close-out.mjs scope    --scope "src/tools.js,test" [--waivers <file.json>] [--base HEAD] [--repo .] [--json]
 *     node scripts/close-out.mjs env      [--state-dir <dir>] [--baseline <file>] [--json]
 *
 * ★ 演练（证明三条真会拦 ⇒ 在临时仓里真跑，不碰真仓库）：
 *     node scripts/close-out-drill.mjs
 *     node scripts/env-parity-drill.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

import {
    BASE_MANIFEST_REL,
    checkCodekgBaseline,
    checkVerificationLock,
    checkWriteScope,
    clearLock,
    lockVerification,
    readBaseManifest,
    readLock,
    snapshotBase,
} from './agent-mechanisms.mjs';
// ★★★ t201（机制六）：**环境一致性**也挂在同一个收口入口上（验证开工前跑一次）。
import { checkEnvParity, defaultStateDir } from './env-parity-check.mjs';

const argv = process.argv.slice(2);
const action = argv[0] ?? '';
const arg = (name, fallback = '') => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const repo = path.resolve(arg('repo', process.cwd()));
const json = flag('json');

/**
 * 读一份 JSON 文件（追认记录 / 基线记录）。
 *
 * @param {string} file 路径（空 = 没有）。
 * @returns {any} 解析结果；file 为空 ⇒ null。
 */
function readJsonFile(file) {
    if (file === '') return null;
    const full = path.resolve(file);
    if (!fs.existsSync(full)) {
        console.error(`文件不存在：${full}`);
        process.exit(2);
    }
    return JSON.parse(fs.readFileSync(full, 'utf8'));
}

/**
 * 打印「详细读数 + 一句话结论」，并按结论决定退出码。
 *
 * ★ 为什么详细读数与结论**分成两段**：详细读数是给追问题的人看的（扫了多少、哪些文件），
 *   一句话结论是给「要不要收口」这个决定看的（只看最后一行就够）。
 *
 * @param {{lines?: string[]}} detail 详细读数。
 * @param {string} conclusion 一句话结论（以「收口结论：」开头）。
 * @param {boolean} ok 结论是否通过（false ⇒ 退出码 1）。
 * @returns {void}
 */
function report(detail, conclusion, ok) {
    if (json) {
        console.log(JSON.stringify({ ok, conclusion, ...detail }, null, 2));
    } else {
        for (const line of detail.lines ?? []) console.log(line);
        console.log(conclusion);
    }
    process.exit(ok ? 0 : 1);
}

/* ── ① 派验证前：写锁 ───────────────────────────────────────────────────── */

if (action === 'lock') {
    const topic = arg('topic', '');
    if (topic === '') {
        console.error('lock 必须给 --topic（验证主题：这条锁是给哪次验证开的）');
        process.exit(2);
    }
    const lock = lockVerification({ repo, topic, taskId: arg('task-id', '') });
    report(
        {
            lines: [
                `验证窗口已锁：HEAD ${lock.head.slice(0, 12)}｜${lock.startedAt}｜${lock.topic}`,
                `当时的工作区指纹：${lock.fingerprint.slice(0, 16)}`,
            ],
            lock,
        },
        `收口结论：验证窗口已锁（HEAD ${lock.head.slice(0, 12)}）—— 窗口内仓库被动过 ⇒ 验证结论**字节失效**；锁未清 ⇒ 不许改代码。`,
        true,
    );
}

/* ── ② 验证结论前：核对锁 ───────────────────────────────────────────────── */

if (action === 'check') {
    const result = checkVerificationLock(repo);
    report(
        {
            lines: [
                `验证窗口核对：扫了 ${result.scanned.changedCount} 个改动文件（锁文件 ${result.scanned.lockFileCount} 个）`,
                result.reason,
            ],
            result,
        },
        result.valid
            ? `收口结论：验证结论**有效**（窗口内仓库没被动过，扫了 ${result.scanned.changedCount} 个改动文件）。`
            : `收口结论：**字节失效**（${result.reason.replace(/^\*\*字节失效\*\*：/, '')}）—— 这条验证结论**不能**当通过依据。`,
        result.valid,
    );
}

/* ── ③ 拍基线前 / 收口前：基线卫生 ───────────────────────────────────────── */

if (action === 'baseline') {
    const baselineRaw = readJsonFile(arg('baseline', ''));
    const baseline = baselineRaw === null
        ? null
        : (Array.isArray(baselineRaw) ? baselineRaw : (baselineRaw.baseline ?? baselineRaw));
    const result = checkCodekgBaseline({ repo, baseline, allowDirty: flag('dirty-ok') });
    report(
        {
            lines: result.report.split('\n'),
            result,
        },
        result.ok
            ? '收口结论：基线**可作证据**（工作区干净、指纹与 HEAD 一致）。'
            : `收口结论：**拒绝收口**（基线卫生 ${result.problems.length} 条：${result.problems.join('；')}）。`,
        result.ok,
    );
}

/* ── ④ 任务收口：写区核对 ───────────────────────────────────────────────── */

if (action === 'scope') {
    // ★★★ t210：**按单归属** —— 开工时先 `scope --snapshot-base --task <单号>` 拍起点，
    //   收口时 `scope --scope "…" --base .work/task-base.json` 就只统计本单的改动。
    //   没给起点 ⇒ 明确提示「无法按单归属」，不再静默误报（t206 实测误报 9 个）。
    if (flag('snapshot-base')) {
        const manifest = snapshotBase({ repo, taskId: arg('task', ''), file: arg('base', BASE_MANIFEST_REL) });
        report(
            {
                lines: [
                    `起点快照：${path.resolve(repo, arg('base', BASE_MANIFEST_REL))}`,
                    `单号 ${manifest.taskId === '' ? '（没给 --task）' : manifest.taskId}｜HEAD ${manifest.head.slice(0, 8)}｜${manifest.at}`,
                    `当时已脏的文件 ${manifest.dirtyCount} 个（默认不计入本单）：${manifest.dirty.map((one) => one.file).join('、') || '（无）'}`,
                ],
                manifest,
            },
            `收口结论：本单起点已记下（当时已脏 ${manifest.dirtyCount} 个文件属于别的单）—— 收口时用 --base <这张快照>。`,
            true,
        );
    }
    const scope = arg('scope', '').split(',').map((one) => one.trim()).filter((one) => one !== '');
    const waiverRaw = readJsonFile(arg('waivers', ''));
    const waivers = waiverRaw === null
        ? []
        : (Array.isArray(waiverRaw) ? waiverRaw : (Array.isArray(waiverRaw.waivers) ? waiverRaw.waivers : []));
    const baseArg = arg('base', '');
    const isManifestPath = baseArg !== '' && /\.json$/iu.test(baseArg);
    const manifestFile = arg('base-manifest', isManifestPath ? baseArg : '');
    const baseManifest = manifestFile === '' ? null : readBaseManifest(path.resolve(repo, manifestFile));
    if (manifestFile !== '' && baseManifest === null) {
        report({ lines: [`起点快照读不出来：${path.resolve(repo, manifestFile)}`] },
            '收口结论：**起点快照读不出来**（先用 --snapshot-base 拍一张）—— 这次没法按单归属。', false);
    }
    const claims = arg('claim', '').split(',').map((one) => one.trim()).filter((one) => one !== '');
    const result = checkWriteScope({
        repo,
        scope,
        waivers,
        base: isManifestPath ? '' : baseArg,
        baseManifest,
        claims,
    });
    const lines = result.report.split('\n');
    for (const one of result.waived) {
        lines.push(`  · 已追认：${one.file}（${one.approvedBy}：${one.why}${one.taskId === '' ? '' : `；单号 ${one.taskId}`}）`);
    }
    for (const one of result.uncovered) {
        lines.push(`  · ✘ 没追认：${one}`);
    }
    report(
        {
            lines,
            result,
        },
        result.ok
            ? `收口结论：写区核对**通过**（扫了 ${result.scanned.changedCount} 个实际改动的文件，全部在声明写区内或都有追认）。`
            : `收口结论：**写区越界**（${result.uncovered.length} 个文件没有追认记录：${result.uncovered.join('、')}）—— 任务不算完成。`,
        result.ok,
    );
}

/* ── ⑤ 窗口结束：解锁（锁的另一半） ───────────────────────────────────────── */

if (action === 'unlock') {
    const lock = readLock(repo);
    const cleared = clearLock(repo);
    report(
        {
            lines: [
                cleared
                    ? `验证窗口已解锁（锁文件已删：${lock?.topic ?? '（无主题）'}）`
                    : '没有锁文件（本来就是开着的）',
            ],
        },
        cleared
            ? '收口结论：验证窗口已关闭 ⇒ 仓库可以再改了。'
            : '收口结论：没有锁文件（本来就是开着的）⇒ 仓库可以改。',
        true,
    );
}

/* ── ⑥ 验证开工前：环境一致性（机制六） ────────────────────────────────────── */

if (action === 'env') {
    const result = checkEnvParity({
        stateDir: arg('state-dir', '') !== '' ? arg('state-dir', '') : defaultStateDir(),
        baselineFile: arg('baseline', ''),
    });
    report(
        {
            lines: result.lines,
            result,
        },
        result.ok
            ? `收口结论：${result.conclusion}`
            : `收口结论：**${result.conclusion}**（${result.problems.length} 条不一致：${result.problems.join('；')}）`,
        result.ok,
    );
}

console.error(
    `用法：lock | check | baseline | scope | env | unlock（收到的是「${action}」）\n`
    + '  scope：--scope "a,b" [--base <commit|快照.json>] [--base-manifest <快照.json>] [--claim "x,y"] [--waivers <file.json>]\n'
    + '  scope：--snapshot-base --task <单号>（开工时拍起点，收口时用 --base <快照>）',
);
process.exit(2);
