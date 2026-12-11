#!/usr/bin/env node
/**
 * ★★★ t197（机制四 / P1）：**三条「靠人盯」的流程 → 机制** ——
 *   ① **写区自动核对**（第 10 项）：任务收口时用 `git diff --name-only` 反查实际改动，
 *      与任务声明的写区比对；差集非空 ⇒ 必须有**显式追认记录**（谁批的、为什么），
 *      否则该任务**不算完成**。
 *   ② **验证窗口锁**（第 13 项）：派验证任务前写锁文件（含 HEAD + 时间 + 验证主题）；
 *      期间检测到仓库被改 ⇒ 验证结论标记「**字节失效**」并**拒绝**作为通过依据；
 *      锁未清 ⇒ 不许改代码。
 *   ③ **codekg 基线卫生**（第 11 项）：拍基线前检查工作区是否干净 / 基线指纹是否等于 HEAD；
 *      不一致 ⇒ **拒绝收口**（不许拿脏基线当证据）。
 *
 * ★ 为什么放一个库里（三条机制共用同一套 git 读数）：
 *   「实际改了哪些文件」「当前 HEAD 是什么」「工作区内容指纹怎么算」这三件事
 *   三条机制都要用 ⇒ 只许有一份实现（§16「一处口径只有一种说法」）。
 *
 * ★ 三条机制都必须：① 能被**改坏**触发（用例模拟越界/并发改动/脏基线 ⇒ 必红）
 *   ② **报告扫了什么、扫了多少**（真实数量，不许写死）。
 *
 * ★ 纯函数优先：每条机制都接受 `repo`（可指向临时仓）⇒ 用例能在临时 git 仓里真跑，
 *   不碰真仓库（§15「机制要能自己验证」）。
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 验证窗口锁文件（放 .work/ —— 已被 .gitignore 忽略，锁不进版本库）。 */
export const LOCK_REL = '.work/verification-lock.json';

/** 跑一条只读的 git 命令，拿 stdout（失败就抛，调用方自己接）。 */
export function git(repo, args) {
    return execFileSync('git', args, {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
}

/** 这个仓里**实际被改动**的文件（已跟踪的改动 + 未跟踪的新文件；相对仓库根的 POSIX 路径）。 */
export function changedFiles(repo, base = 'HEAD') {
    const tracked = git(repo, ['diff', '--name-only', base])
        .split('\n').map((one) => one.trim()).filter((one) => one !== '');
    const untracked = git(repo, ['ls-files', '--others', '--exclude-standard'])
        .split('\n').map((one) => one.trim()).filter((one) => one !== '');
    // ★ 机制自己的产物（锁文件、.work 里的草稿）**不算改动** ——
    //   否则「写锁」这一步自己就把工作区弄脏了（锁文件一落盘，指纹就变了 ⇒ 永远「字节失效」）。
    const isMechanismArtifact = (one) => {
        const p = normalizePath(one);
        return p === normalizePath(LOCK_REL) || p.startsWith('.work/');
    };
    return [...new Set([...tracked, ...untracked])]
        .filter((one) => !isMechanismArtifact(one))
        .sort();
}

/** 归一化成仓库相对、POSIX 分隔的路径。 */
export function normalizePath(file) {
    return String(file ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * 这个文件算不算在**声明的写区**里。
 *
 * ★ 与旧口径的差别（这一条就是第 10 项说的「changedPaths 校验只认字面」）：
 *   旧的只认**字面相等** ⇒ 声明 `test` 就只认 `test` 这个文件本身，
 *   `test/goal-item.test.mjs` 反而算越界 ⇒ 每次都得人工追认。
 *   现在：**目录写区覆盖它下面的全部文件**（声明 `test` ⇒ test/ 下都算数 ✔）。
 */
export function inScope(file, scope) {
    const target = normalizePath(file);
    return (Array.isArray(scope) ? scope : []).some((one) => {
        const s = normalizePath(one);
        if (s === '') return false;
        return target === s || target.startsWith(`${s}/`);
    });
}

/** 工作区**内容**指纹（改动过的文件：路径 + 内容 ⇒ 一个 sha256）。 */
export function worktreeFingerprint(repo, base = 'HEAD') {
    const files = changedFiles(repo, base);
    const hash = crypto.createHash('sha256');
    for (const file of files) {
        hash.update(file);
        hash.update('\0');
        try {
            hash.update(fs.readFileSync(path.join(repo, file)));
        } catch {
            hash.update('<读不到>');
        }
        hash.update('\0');
    }
    return { fingerprint: hash.digest('hex'), fileCount: files.length };
}

/* ══════════════════════════ ① 写区自动核对 ══════════════════════════ */

/** 任务起点的**归因快照**（放 .work/ —— 已被 .gitignore 忽略，快照不进版本库）。 */
export const BASE_MANIFEST_REL = '.work/task-base.json';

/** 一个文件当前内容的 sha256（读不到 ⇒ null，如实返回而不是假装有）。 */
export function contentHash(repo, file) {
    try {
        return crypto.createHash('sha256').update(fs.readFileSync(path.join(repo, file))).digest('hex');
    } catch {
        return null;
    }
}

/**
 * ★★★ t210（机制四补丁）：**拍「本单起点」快照** —— 写区核对按单归属的前提。
 *
 * ★ 为什么需要它（t206 实测的误报）：
 *   写区核对原来拿 `HEAD` 比**整个工作区** ⇒ 同一个 worktree 里 5 个单并行改代码时，
 *   别的单的在飞改动全被算成本单「越界」（一次误报 9 个）。
 *   根因不是「比较范围太大」，而是**没有「本单起点」这个概念**：
 *   只看「跟 HEAD 不一样」永远分不清「我改的」与「我开工前别人就改了的」。
 *   ⇒ 开工时拍一张快照：记下 HEAD + **当时就已经脏的文件及其内容哈希**。
 *     收口时这些文件默认**不计入本单**（属别的单的在飞改动），只有显式 `claims` 才认领。
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {string} [options.taskId] 单号（写进快照，便于核对「这张快照是哪张单的」）。
 * @param {string} [options.file] 快照路径（相对仓库根；默认 .work/task-base.json）。
 * @param {string} [options.at] 时间戳（默认现在）。
 * @returns {{taskId: string, head: string, at: string, dirtyCount: number, dirty: Array<{file: string, hash: string|null}>}}
 */
export function snapshotBase({ repo, taskId = '', file = BASE_MANIFEST_REL, at = null } = {}) {
    const head = git(repo, ['rev-parse', 'HEAD']);
    const dirty = changedFiles(repo, head).map((one) => ({ file: one, hash: contentHash(repo, one) }));
    const manifest = {
        taskId: String(taskId ?? ''),
        head,
        at: at ?? new Date().toISOString(),
        dirtyCount: dirty.length,
        dirty,
    };
    const full = path.join(repo, normalizePath(file));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return manifest;
}

/** 读一张起点快照（读不到 / 坏了 ⇒ null，调用方按「没有快照」处理）。 */
export function readBaseManifest(file) {
    if (String(file ?? '').trim() === '') return null;
    const full = path.resolve(String(file));
    if (!fs.existsSync(full)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed;
    } catch {
        return null;
    }
}

/**
 * 核对「实际改动」与「声明写区」。
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {string[]} options.scope 声明的写区（文件或目录）。
 * @param {Array<{file: string, approvedBy: string, why: string, taskId?: string}>} [options.waivers]
 *        显式**追认**记录（谁批的、为什么）。
 * @param {string} [options.base] 与哪个基线比（默认 HEAD）。
 * @returns {{ok: boolean, scanned: object, outOfScope: string[], waived: object[], uncovered: string[], report: string}}
 */
/**
 * 核对「实际改动」与「声明写区」，并**按单归属**（t210）。
 *
 * ★ 归属口径（唯一一条）：
 *   - 给了**起点快照**（`baseManifest`）⇒ 只把「快照之后才变脏」的文件算**本单**；
 *     快照时就已经脏的文件 = 别的单的在飞改动 ⇒ **不计入**（除非 `claims` 显式认领）。
 *   - 只给了 `--base <commit>` ⇒ 跟那个 commit 比（别的单若已**提交**，天然被排除）。
 *   - 什么起点都没给 ⇒ 退回跟 HEAD 比**整个工作区**（旧行为），
 *     并且**明确打印警告**说「无法按单归属」（不许静默误报）。
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {string[]} [options.scope] 声明写区。
 * @param {object[]} [options.waivers] 追认记录。
 * @param {string} [options.base] 起点 ref（'' = 没给）。
 * @param {object|null} [options.baseManifest] 起点快照。
 * @param {string[]} [options.claims] 显式认领（起点时就脏、但确实是本单改的）。
 * @returns {object}
 */
export function checkWriteScope({
    repo,
    scope = [],
    waivers = [],
    base = '',
    baseManifest = null,
    claims = [],
} = {}) {
    const claimed = new Set((Array.isArray(claims) ? claims : []).map((one) => normalizePath(one)));
    const manifest = baseManifest && typeof baseManifest === 'object' && !Array.isArray(baseManifest)
        ? baseManifest
        : null;
    const givenBase = String(base ?? '').trim();
    // ★ 起了快照就以快照的 HEAD 为基线（它是「本单开工那一刻」的唯一真相）。
    const ref = givenBase !== ''
        ? givenBase
        : (manifest !== null && String(manifest.head ?? '') !== '' ? String(manifest.head) : 'HEAD');
    const mode = manifest !== null ? 'manifest' : (givenBase !== '' ? 'commit' : 'head');
    const warning = mode === 'head'
        ? '⚠ 无法按单归属（没给 --base / --base-manifest）⇒ 改用 HEAD 比较整个工作区：'
            + '同 worktree 里别的单的在飞改动会被算成本单越界（t206 实测误报 9 个）。'
            + '开工时先跑 `--snapshot-base --task <单号>`，收口时用 `--base <快照>`。'
        : '';
    const changed = changedFiles(repo, ref);
    const dirtyAtBase = new Map(
        (Array.isArray(manifest?.dirty) ? manifest.dirty : [])
            .map((one) => [normalizePath(one.file), one.hash ?? null]),
    );
    const attributed = [];
    const foreign = [];
    for (const file of changed) {
        const atBase = dirtyAtBase.get(normalizePath(file));
        if (mode === 'manifest' && atBase !== undefined && !claimed.has(normalizePath(file))) {
            // ★ 起点时就脏 ⇒ 属**别的单**的在飞改动（除非本单显式认领）。
            foreign.push({ file, hashChanged: contentHash(repo, file) !== atBase });
            continue;
        }
        attributed.push(file);
    }
    const outOfScope = attributed.filter((one) => !inScope(one, scope));
    const waived = [];
    const uncovered = [];
    for (const file of outOfScope) {
        const waiver = (Array.isArray(waivers) ? waivers : []).find((one) => (
            one
            && normalizePath(one.file) === normalizePath(file)
            && String(one.approvedBy ?? '').trim() !== ''
            && String(one.why ?? '').trim() !== ''
        ));
        if (waiver === undefined) {
            uncovered.push(file);
        } else {
            waived.push({
                file,
                approvedBy: String(waiver.approvedBy),
                why: String(waiver.why),
                taskId: String(waiver.taskId ?? ''),
            });
        }
    }
    const ok = uncovered.length === 0;
    const taskLabel = String(manifest?.taskId ?? '') === '' ? '（无单号）' : ` ${manifest.taskId}`;
    const modeText = {
        manifest: `按单归属（起点快照${taskLabel}｜${String(manifest?.at ?? '')}｜HEAD ${ref.slice(0, 8)}）`,
        commit: `跟起点 ${ref} 比（未提交的在飞改动仍会被算进来）`,
        head: '跟 HEAD 比整个工作区（**没有起点 ⇒ 无法按单归属**）',
    }[mode];
    const report = [
        `写区核对：扫了 ${changed.length} 个实际改动的文件（基线 ${ref}｜${modeText}）`,
        ...(foreign.length === 0
            ? []
            : [`  · 不计入本单 ${foreign.length} 个（起点时就已经是脏的 ⇒ 别的单的在飞改动）：${foreign.map((one) => one.file).join('、')}`]),
        ...(warning === '' ? [] : [warning]),
        `声明写区 ${scope.length} 条：${scope.map((one) => normalizePath(one)).join('、') || '（空）'}`,
        `本单改动 ${attributed.length} 个；越界 ${outOfScope.length} 个（其中 ${waived.length} 个有**显式追认**、${uncovered.length} 个没有）`,
        ok
            ? '结论：全部在写区内，或越界的都写了追认（谁批的、为什么）⇒ 通过'
            : `结论：**没有追认记录的越界文件 ${uncovered.length} 个** ⇒ 任务不算完成：${uncovered.join('、')}`,
    ].join('\n');
    return {
        ok,
        mode,
        warning,
        scanned: {
            base: ref,
            mode,
            changedCount: changed.length,
            attributedCount: attributed.length,
            foreignCount: foreign.length,
            files: changed,
            attributed,
            foreign,
            scopeCount: scope.length,
            claims: [...claimed],
        },
        outOfScope,
        waived,
        uncovered,
        report,
    };
}

/* ══════════════════════════ ② 验证窗口锁 ══════════════════════════ */

/** 写锁文件（含 HEAD、时间、验证主题 + 当时的工作区指纹）。 */
export function lockVerification({ repo, topic, taskId = '', sessionId = '', head = null, at = null } = {}) {
    const file = path.join(repo, LOCK_REL);
    const currentHead = head ?? git(repo, ['rev-parse', 'HEAD']);
    const lock = {
        head: currentHead,
        startedAt: at ?? new Date().toISOString(),
        topic: String(topic ?? ''),
        taskId: String(taskId ?? ''),
        // ★★★ t212：**这条窗口是谁开的**（会话 id）—— 同 worktree 多会话并行时，
        //   光有主题分不清「谁在等我关窗」；不给就空串（老调用方形状不变）。
        sessionId: String(sessionId ?? ''),
        fingerprint: worktreeFingerprint(repo).fingerprint,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
    return lock;
}

/** 读锁文件（没有 = null）。 */
export function readLock(repo) {
    const file = path.join(repo, LOCK_REL);
    if (!fs.existsSync(file)) return null;
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/** 清锁（验证结束、窗口关闭时）。 */
export function clearLock(repo) {
    const file = path.join(repo, LOCK_REL);
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file, { force: true });
    return true;
}

/**
 * 核对锁：仓库在窗口内**被动过**没有。
 *
 * @returns {{state: 'none'|'valid'|'stale', valid: boolean, reason: string, scanned: object}}
 *   state='stale' ⇒ 验证结论**字节失效**（不能拿它当通过依据）。
 */
export function checkVerificationLock(repo) {
    const lock = readLock(repo);
    if (lock === null) {
        return {
            state: 'none',
            valid: true,
            reason: '没有锁文件（验证窗口没开）',
            scanned: { lockFileCount: 0, changedCount: changedFiles(repo).length },
        };
    }
    const head = git(repo, ['rev-parse', 'HEAD']);
    const current = worktreeFingerprint(repo);
    const scanned = {
        lockFileCount: 1,
        changedCount: current.fileCount,
        lockedHead: String(lock.head ?? ''),
        currentHead: head,
    };
    if (head !== lock.head) {
        return {
            state: 'stale',
            valid: false,
            reason: `**字节失效**：窗口内 HEAD 变了（${String(lock.head ?? '')} → ${head}）`,
            scanned,
        };
    }
    if (current.fingerprint !== lock.fingerprint) {
        return {
            state: 'stale',
            valid: false,
            reason: `**字节失效**：窗口内工作区内容变了（HEAD 没变，但 ${current.fileCount} 个改动文件的内容不同）`,
            scanned,
        };
    }
    return { state: 'valid', valid: true, reason: '锁期间仓库没被动过 ⇒ 验证结论有效', scanned };
}

/** 锁未清 ⇒ 不许改代码（写流程开工前先问这一句）。 */
export function assertNoLockForWrite(repo) {
    const lock = readLock(repo);
    if (lock === null) {
        return { ok: true, reason: '没有锁（可以改代码）', scanned: { lockFileCount: 0 } };
    }
    return {
        ok: false,
        reason: `**验证窗口开着**（${String(lock.topic ?? '')}，${String(lock.startedAt ?? '')}）⇒ 锁未清不许改代码`,
        scanned: { lockFileCount: 1, lockedHead: String(lock.head ?? '') },
    };
}

/* ══════════════════════════ ③ codekg 基线卫生 ══════════════════════════ */

/**
 * 拍基线前（或收口前）核对：**工作区干净吗？基线指纹还等于 HEAD 吗？**
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {object|null} [options.baseline] codekg 的 run 记录（含 baseline_head / baseline_fingerprint）。
 * @param {boolean} [options.allowDirty] 显式允许工作区不干净（`--dirty-ok`）。
 * @returns {{ok: boolean, problems: string[], scanned: object, report: string}}
 */
export function checkCodekgBaseline({ repo, baseline = null, allowDirty = false } = {}) {
    const status = git(repo, ['status', '--porcelain']).split('\n').map((one) => one.trim()).filter((one) => one !== '');
    const head = git(repo, ['rev-parse', 'HEAD']);
    const current = worktreeFingerprint(repo);
    const problems = [];
    if (status.length > 0 && !allowDirty) {
        problems.push(`工作区不干净（${status.length} 项）：${status.slice(0, 5).join(' | ')}${status.length > 5 ? ' …' : ''}`);
    }
    if (baseline !== null && baseline !== undefined) {
        const baselineHead = String(baseline.baseline_head ?? baseline.head ?? '');
        if (baselineHead !== '' && baselineHead !== head) {
            problems.push(`基线 HEAD 与当前 HEAD 不一致（基线 ${baselineHead} → 当前 ${head}）`);
        }
        const baselineFingerprint = String(baseline.baseline_fingerprint ?? baseline.fingerprint ?? '');
        if (baselineFingerprint !== '' && baselineFingerprint !== current.fingerprint) {
            problems.push('基线指纹与当前工作区指纹不一致（基线不是当前这份代码的证据）');
        }
    }
    const ok = problems.length === 0;
    const report = [
        `基线卫生：扫了 ${status.length} 项工作区改动（当前 HEAD ${head.slice(0, 12)}）`,
        baseline === null || baseline === undefined
            ? '没有给基线记录（只查了工作区是否干净）'
            : `基线 HEAD ${String(baseline.baseline_head ?? baseline.head ?? '').slice(0, 12)}`,
        ok
            ? '结论：基线可作证据（工作区干净、指纹与 HEAD 一致）'
            : `结论：**拒绝收口**（${problems.length} 条）：${problems.join('；')}`,
    ].join('\n');
    return {
        ok,
        problems,
        scanned: {
            dirtyCount: status.length,
            dirtyFiles: status.slice(0, 20),
            head,
            fingerprint: current.fingerprint,
            changedFileCount: current.fileCount,
        },
        report,
    };
}

/* ══════════════════════════ ③ 写者锁（t213） ══════════════════════════ */

/** 写者锁文件（放 .work/ —— 已被 .gitignore 忽略，锁不进版本库、也不算改动）。 */
export const WRITER_LOCK_REL = '.work/writer-lock.json';

/**
 * ★★★ t214：写者锁的 **TTL（小时）** —— 超时**只标「可能失效」，绝不自动释放**。
 *
 * ★ 为什么不自动放（这是刻意选的反方向）：
 *   自动放 = 悄悄让第二个人也以为自己能写 ⇒ 两个人同时改同一个仓
 *   —— 那正是这条机制要消灭的事（t210/t212/t213 连续三单的读数污染）。
 *   ⇒ 超时只**标记 + 提示**，放锁必须由人显式 `--force`（人知道那个单是真的死了还是还在跑）。
 */
export const WRITER_TTL_HOURS = 4;
export const WRITER_TTL_MS = WRITER_TTL_HOURS * 3600 * 1000;

/**
 * 写者锁已经占了多久（小时，保留 1 位小数；时间戳坏掉 ⇒ 0）。
 *
 * @param {object|null} lock 写者锁。
 * @param {number} [now] 当前时间（毫秒）。
 * @returns {number}
 */
export function writerLockAgeHours(lock, now = Date.now()) {
    const at = Date.parse(String(lock?.at ?? ''));
    if (!Number.isFinite(at)) return 0;
    return Math.max(0, Math.round(((now - at) / 3600000) * 10) / 10);
}

/**
 * 这把锁是不是**可能失效**（超过 TTL）。
 *
 * ★ 判据是**只读**的：它只影响「怎么描述这把锁」，**不影响「能不能拿锁」** ——
 *   超时的锁照样拒别人（见 {@link acquireWriter}：TTL 不参与放锁）。
 *
 * @param {object|null} lock 写者锁。
 * @param {number} [now] 当前时间（毫秒）。
 * @returns {{stale: boolean, hours: number}}
 */
export function writerLockStale(lock, now = Date.now()) {
    const hours = writerLockAgeHours(lock, now);
    return { stale: hours >= WRITER_TTL_HOURS, hours };
}

/** 读写者锁（没有 = null）。 */
export function readWriterLock(repo) {
    const file = path.join(repo, WRITER_LOCK_REL);
    if (!fs.existsSync(file)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed;
    } catch {
        return null;
    }
}

/**
 * ★★★ t213（机制）：**占写者锁** —— 同一个 worktree 同一时刻**只允许一个单改代码**。
 *
 * ★ 为什么要有（连续三单都在报同一件事）：
 *   ① 验证窗口里别的单改了 48 个文件 ⇒ 结论「字节失效」；
 *   ② 写区核对把别人的在飞改动算成本单越界（误报 9 个）；
 *   ③ 全量测试出现「不是我造成的红」、codekg 判 exit 7。
 *   根因只有一条：**同一个 worktree 里允许多个「正在改」的单** —— 读数互相污染。
 *   ⇒ 改代码前先占锁；被别人占着就**当场非零退出并点名占用人**（不许靠记性）。
 *
 * ★ 只约束**改代码**：审查 / 验证 / 跑测试是只读的 ⇒ 不需要这把锁，照常并行。
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {string} options.task 单号（谁在写）。
 * @param {string} [options.sessionId] 会话 id（可选，便于找人）。
 * @param {string} [options.at] 时间戳。
 * @returns {{ok: boolean, lock?: object, holder?: object}}
 */
export function acquireWriter({ repo, task, sessionId = '', at = null, force = false } = {}) {
    const me = String(task ?? '').trim();
    if (me === '') return { ok: false, reason: '必须给 --task（谁在写：没有单号就分不清该谁让路）' };
    const held = readWriterLock(repo);
    if (held !== null && String(held.task ?? '') !== me) {
        // ★ 被别人占着 ⇒ 拒绝，并**点名占用人**（不点名就等于让人自己去猜）。
        return { ok: false, holder: held };
    }
    // ★★★ t219：**同时看验证窗口** —— 别人正在验的时候，谁都不许改代码。
    //   ★ 为什么必须有这一条（今天真实造成一次整窗作废）：t216 真机复验进行中，
    //     并行单 t217 改了 7 个文件 ⇒ 三条闸（check / scope / report）全部拒绝，
    //     整窗读数只能逐条归属、不能当通过依据。根因就是**写者锁只看写者锁**。
    //   ★ 验证者自己不受影响：窗口的 taskId 就是我自己 ⇒ 放行（否则先 lock 再 acquire 会自锁死）。
    //   ★ 窗口没记单号 ⇒ 无法归属 ⇒ 当「别人的」处理（宁可多拦一句，也不要让窗口被悄悄写坏）。
    const verification = readLock(repo);
    const verificationHolder = verification === null ? '' : String(verification.taskId ?? '').trim();
    const verificationIsMine = verification !== null && verificationHolder === me;
    if (verification !== null && !verificationIsMine && force !== true) {
        return { ok: false, holder: held, verification };
    }
    const lock = {
        task: me,
        sessionId: String(sessionId ?? ''),
        at: at ?? new Date().toISOString(),
        head: git(repo, ['rev-parse', 'HEAD']),
    };
    const file = path.join(repo, WRITER_LOCK_REL);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
    // ★ force 越过别人的验证窗口 ⇒ 如实标出来（调用方必须打印警告，见 close-out.mjs）。
    return {
        ok: true,
        lock,
        reused: held !== null,
        overrodeVerification: verification !== null && !verificationIsMine,
        verification,
    };
}

/**
 * 释放写者锁（**只有占用人能放**；要强放必须显式 force）。
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {string} options.task 单号。
 * @param {boolean} [options.force] 强放（越权释放 —— 只在占用人已经失联时用）。
 * @returns {{ok: boolean, released: boolean, lock?: object, holder?: object}}
 */
export function releaseWriter({ repo, task, force = false } = {}) {
    const me = String(task ?? '').trim();
    const held = readWriterLock(repo);
    if (held === null) return { ok: true, released: false };
    if (String(held.task ?? '') !== me && force !== true) {
        // ★ 不许「别人替你把锁放了」：那会让两个单同时以为自己能写。
        return { ok: false, holder: held };
    }
    fs.rmSync(path.join(repo, WRITER_LOCK_REL), { force: true });
    return { ok: true, released: true, lock: held };
}

/**
 * ★ 收口互斥判据：**有别的单还占着写者锁 ⇒ 不许宣布「可收口」**。
 *
 * @param {object} options
 * @param {string} options.repo 仓库根。
 * @param {string} [options.task] 本单号（占用人就是自己 ⇒ 通过）。
 * @returns {{ok: boolean, holder: object|null, self: boolean}}
 */
export function checkWriterExclusive({ repo, task = '', now = Date.now() } = {}) {
    const held = readWriterLock(repo);
    if (held === null) return { ok: true, holder: null, self: false, stale: false, hours: 0 };
    const { stale, hours } = writerLockStale(held, now);
    const mine = String(task ?? '').trim();
    // ★ TTL 在这里**只带出 stale/hours**，不改变 ok —— 「可能失效」不等于「可以拿」。
    if (mine !== '' && String(held.task ?? '') === mine) return { ok: true, holder: held, self: true, stale, hours };
    if (mine === '' && String(held.task ?? '') === '') return { ok: true, holder: held, self: true, stale, hours };
    return { ok: false, holder: held, self: false, stale, hours };
}
