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
    acquireWriter,
    checkCodekgBaseline,
    checkVerificationLock,
    checkWriteScope,
    checkWriterExclusive,
    clearLock,
    lockVerification,
    readBaseManifest,
    readLock,
    readWriterLock,
    releaseWriter,
    writerLockStale,
    WRITER_TTL_HOURS,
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

/* ── ⓪ 改代码前：写者锁（同一 worktree 只允许一个写者） ───────────────────── */

if (action === 'writer') {
    // ★★★ t213：**一个 worktree 同一时刻只允许一个单改代码** —— 改之前 acquire、提交/收口后 release。
    //   ★ 只约束**改代码**：审查 / 验证 / 跑测试（只读）不需要这把锁，照常并行。
    const task = arg('task', '');
    if (flag('status')) {
        const held = readWriterLock(repo);
        const age = held === null ? { stale: false, hours: 0 } : writerLockStale(held);
        report(
            {
                lines: held === null
                    ? ['写者锁：**空**（没人占 ⇒ 谁都可以改代码）']
                    : [
                        `写者锁：被 **${String(held.task ?? '(无单号)')}** 占着`,
                        `占有时间 ${String(held.at ?? '')}｜已占 ${age.hours} 小时｜会话 ${String(held.sessionId ?? '') === '' ? '（未记）' : held.sessionId}｜HEAD ${String(held.head ?? '').slice(0, 8)}`,
                        // ★★★ t214：超 TTL **只标「可能失效」，不自动放**。
                        ...(age.stale
                            ? [`⚠ **可能失效**（已超 ${age.hours} 小时，占用人 ${String(held.task ?? '(无单号)')}）—— TTL ${WRITER_TTL_HOURS} 小时；`
                                + `确认它真的没在写，才用 writer --task ${String(held.task ?? '<单号>')} --release --force 人工放掉（**不会自动放**：悄悄放会让两个人同时写）。`]
                            : []),
                    ],
                holder: held,
                ...age,
            },
            held === null
                ? '收口结论：写者锁空着 ⇒ 可以改代码。'
                : age.stale
                    ? `收口结论：写者锁被 ${String(held.task ?? '(无单号)')} 占着（**可能失效**：已超 ${age.hours} 小时）—— 别的单仍**只读**；确认它死了再 --force 人工放。`
                    : `收口结论：写者锁被 ${String(held.task ?? '(无单号)')} 占着 ⇒ 别的单现在**只读**（改代码要先等它 release）。`,
            true,
        );
    }
    if (flag('acquire')) {
        const got = acquireWriter({ repo, task, sessionId: arg('session', ''), force: flag('force') });
        if (!got.ok) {
            // ★★★ t219：**被验证窗口挡住**（不是被写者锁挡住）—— 说清是谁在验，别让人以为是锁的问题。
            if (got.verification !== undefined && got.verification !== null) {
                const verifier = String(got.verification.taskId ?? '').trim() || '(窗口没记单号)';
                report(
                    {
                        lines: [
                            `✘ **${verifier}** 正开着验证窗口（主题：${String(got.verification.topic ?? '')}｜${String(got.verification.startedAt ?? '')}）`,
                            '验证窗口开着的时候**任何人都不许改代码** —— 你改了，这一窗的读数就整窗作废（今天真实发生过：并行单改了 7 个文件，三条闸全拒）。',
                            `先等它 unlock；确认这次改的就是你自己的窗口 ⇒ 带 --force（会打印「你正在覆盖别人的验证窗口」）。`,
                        ],
                        verification: got.verification,
                    },
                    `收口结论：**不许拿写者锁**（${verifier} 正在验证）—— 等它 unlock 再来；确实要改就带 --force，但那一窗的结论会作废。`,
                    false,
                );
            }
            report(
                {
                    lines: [
                        `✘ 写者锁被 **${String(got.holder?.task ?? '(无单号)')}** 占着（${String(got.holder?.at ?? '')}）`,
                        `占用人还没 release ⇒ 你现在**不许改代码**（只读可以：审查 / 验证 / 跑测试不受限）。`,
                    ],
                    holder: got.holder,
                },
                `收口结论：**拿不到写者锁**（被 ${String(got.holder?.task ?? '(无单号)')} 占着）—— 等它 release，或先 writer --status 看清谁在写。`,
                false,
            );
        }
        const overrode = got.overrodeVerification === true;
        report(
            {
                lines: [
                    `写者锁已拿到：单号 ${got.lock.task}｜${got.lock.at}｜HEAD ${got.lock.head.slice(0, 8)}`,
                    ...(got.reused === true ? ['（同一单重复 acquire ⇒ 幂等，没换锁）'] : []),
                    ...(overrode
                        ? [`⚠⚠ **你正在覆盖别人的验证窗口**（${String(got.verification?.taskId ?? '').trim() || '(窗口没记单号)'}｜主题：${String(got.verification?.topic ?? '')}）—— 这一窗的验证结论已经作废，必须重开窗口重验。`]
                        : []),
                ],
                lock: got.lock,
                overrodeVerification: overrode,
            },
            overrode
                ? `收口结论：写者锁已拿到（${got.lock.task}）—— **但你正在覆盖别人的验证窗口**（那一窗结论作废，重开窗口重验）。`
                : `收口结论：写者锁已拿到（${got.lock.task}）⇒ 现在只有你能改代码；提交/收口后记得 writer --release --task ${got.lock.task}。`,
            true,
        );
    }
    if (flag('release')) {
        const dropped = releaseWriter({ repo, task, force: flag('force') });
        if (!dropped.ok) {
            report(
                { lines: [`✘ 写者锁被 **${String(dropped.holder?.task ?? '(无单号)')}** 占着，只能由它自己 release`], holder: dropped.holder },
                `收口结论：**不能替别人释放**（写者锁被 ${String(dropped.holder?.task ?? '(无单号)')} 占着）—— 越权释放会让两个单同时以为自己能写。`,
                false,
            );
        }
        report(
            { lines: [dropped.released ? `写者锁已释放（原占用人 ${String(dropped.lock?.task ?? '')}）` : '本来就没有写者锁'] },
            dropped.released
                ? '收口结论：写者锁已释放 ⇒ 下一个单可以改代码了。'
                : '收口结论：本来就没有写者锁（空着的锁不用放）。',
            true,
        );
    }
    console.error('writer 要给 --acquire / --release / --status 其中之一');
    process.exit(2);
}

/* ── ① 派验证前：写锁 ───────────────────────────────────────────────────── */

if (action === 'lock') {
    // ★★★ t212：**一个动作两件事** —— 锁验证窗口 **+** 拍本单起点。
    //   ★ 为什么必须合成一步：t210 实测「拍起点」这一步**没人记得**（协议写了两步），
    //     拍晚了（改完才拍）会把自己刚改的文件判成「别的单的」⇒ 收口时误报。
    //   ⇒ 现在 lock 顺手拍；不给 --task 时**明确说没拍**（不许静默）。
    const task = arg('task', arg('task-id', ''));
    const topic = arg('topic', task === '' ? '' : `单 ${task} 的验证窗口`);
    if (topic === '') {
        console.error('lock 必须给 --topic（验证主题）或 --task（单号：顺便拍本单起点）');
        process.exit(2);
    }
    const lock = lockVerification({
        repo,
        topic,
        taskId: task,
        sessionId: arg('session', ''),
    });
    const lines = [
        `验证窗口已锁：HEAD ${lock.head.slice(0, 12)}｜${lock.startedAt}｜${lock.topic}`,
        `当时的工作区指纹：${lock.fingerprint.slice(0, 16)}`,
    ];
    let manifest = null;
    if (task === '') {
        // ★ 不许静默：没拍起点就得说清楚后果。
        lines.push('⚠ 这次只锁窗口、没拍单起点；收口时无法按单归属'
            + '（--scope 会退回按 HEAD 比全工作区，同 worktree 里别的单的在飞改动会被算成本单越界）。'
            + '要按单归属请带 --task <单号>。');
    } else {
        manifest = snapshotBase({ repo, taskId: task, file: arg('base', BASE_MANIFEST_REL) });
        lines.push(`本单起点已拍：${path.resolve(repo, arg('base', BASE_MANIFEST_REL))}`
            + `（单号 ${manifest.taskId}｜HEAD ${manifest.head.slice(0, 8)}｜当时已脏 ${manifest.dirtyCount} 个文件属别的单）`);
    }
    report(
        { lines, lock, manifest },
        task === ''
            ? `收口结论：验证窗口已锁（HEAD ${lock.head.slice(0, 12)}）—— 窗口内仓库被动过 ⇒ 验证结论**字节失效**；锁未清 ⇒ 不许改代码。★ 但**这次没拍单起点** ⇒ 收口时无法按单归属。`
            : `收口结论：验证窗口已锁 + 本单起点已拍（HEAD ${lock.head.slice(0, 12)}｜单号 ${manifest.taskId}｜当时已脏 ${manifest.dirtyCount} 个属别的单）—— 窗口内仓库被动过 ⇒ 验证结论**字节失效**；锁未清 ⇒ 不许改代码；收口时用 --scope "…" --base .work/task-base.json 按单归属。`,
        true,
    );
}

/* ── ② 验证结论前：核对锁 ───────────────────────────────────────────────── */

if (action === 'check') {
    // ★★★ t213：**收口互斥** —— 有别的单还占着写者锁 ⇒ 不许宣布「可收口」。
    //   （两单同时在改的时候，这份「字节有效」根本无从谈起。）
    const writer = checkWriterExclusive({ repo, task: arg('task', '') });
    if (!writer.ok) {
        report(
            {
                lines: [
                    `写者锁被 **${String(writer.holder?.task ?? '(无单号)')}** 占着（${String(writer.holder?.at ?? '')}）`,
                    '它还没 release ⇒ 现在这个仓有人在改代码，任何「可收口」结论都不成立。',
                    ...(writer.stale
                        ? [`⚠ 这把锁**可能失效**（已超 ${writer.hours} 小时，占用人 ${String(writer.holder?.task ?? '(无单号)')}）—— 确认它没在写就用 writer --release --task <单号> --force 人工放掉后再来（不会自动放）。`]
                        : []),
                ],
                writer,
            },
            `收口结论：**拒绝给结论**（写者锁被 ${String(writer.holder?.task ?? '(无单号)')} 占着——等它 release 再来）。`,
            false,
        );
    }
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
    // ★★★ t213：**收口互斥** —— 有别的单还占着写者锁 ⇒ 写区核对也没有意义（改动里混着别人的活）。
    const writerGuard = checkWriterExclusive({ repo, task: arg('task', '') });
    if (!writerGuard.ok) {
        report(
            {
                lines: [
                    `写者锁被 **${String(writerGuard.holder?.task ?? '(无单号)')}** 占着（${String(writerGuard.holder?.at ?? '')}）`,
                    '它还没 release ⇒ 现在这个仓有人在改代码 —— 写区核对会把它的改动算进来，结论不成立。',
                ],
                writer: writerGuard,
            },
            `收口结论：**拒绝收口**（写者锁被 ${String(writerGuard.holder?.task ?? '(无单号)')} 占着——等它 release 再来，或本单先 writer --status 看清谁在写）。`,
            false,
        );
    }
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
    `用法：writer | lock | check | baseline | scope | env | unlock（收到的是「${action}」）\n`
    + '  writer：--task <单号> --acquire | --release | --status（改代码前必须 acquire；只读不受限）\n'
    + '  lock：--topic "<验证主题>" [--task <单号>] [--session <id>]（给 --task 就**顺手拍本单起点**）\n'
    + '  scope：--scope "a,b" [--base <commit|快照.json>] [--base-manifest <快照.json>] [--claim "x,y"] [--waivers <file.json>]',
);
process.exit(2);
