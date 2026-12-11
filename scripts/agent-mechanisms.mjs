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
export function checkWriteScope({ repo, scope = [], waivers = [], base = 'HEAD' } = {}) {
    const changed = changedFiles(repo, base);
    const outOfScope = changed.filter((one) => !inScope(one, scope));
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
    const report = [
        `写区核对：扫了 ${changed.length} 个实际改动的文件（基线 ${base}）`,
        `声明写区 ${scope.length} 条：${scope.map((one) => normalizePath(one)).join('、') || '（空）'}`,
        `越界 ${outOfScope.length} 个（其中 ${waived.length} 个有**显式追认**、${uncovered.length} 个没有）`,
        ok
            ? '结论：全部在写区内，或越界的都写了追认（谁批的、为什么）⇒ 通过'
            : `结论：**没有追认记录的越界文件 ${uncovered.length} 个** ⇒ 任务不算完成：${uncovered.join('、')}`,
    ].join('\n');
    return {
        ok,
        scanned: { base, changedCount: changed.length, files: changed, scopeCount: scope.length },
        outOfScope,
        waived,
        uncovered,
        report,
    };
}

/* ══════════════════════════ ② 验证窗口锁 ══════════════════════════ */

/** 写锁文件（含 HEAD、时间、验证主题 + 当时的工作区指纹）。 */
export function lockVerification({ repo, topic, taskId = '', head = null, at = null } = {}) {
    const file = path.join(repo, LOCK_REL);
    const currentHead = head ?? git(repo, ['rev-parse', 'HEAD']);
    const lock = {
        head: currentHead,
        startedAt: at ?? new Date().toISOString(),
        topic: String(topic ?? ''),
        taskId: String(taskId ?? ''),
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
