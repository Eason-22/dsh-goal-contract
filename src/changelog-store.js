/**
 * 「目标执行文档」与「调整记录」的**落盘** + **两级过期清理**。
 *
 * ★ 用户原话（口径不能偏）：
 *   「存放要在插件目录不要放在别的外部区域比如就属于这个插件的/data」
 *   「避免用户单纯就是忘了结尾或者手动停止了并不想继续了」
 *
 * ── 目录结构 ────────────────────────────────────────────────────────────────
 *   <插件目录>/data/<目标id>/
 *     exec-doc.md    ← 目标执行文档（由 S4 写；本模块只负责**可读**与**可删**）
 *     changelog.md   ← 调整记录（本模块负责**生成 / 更新**）
 *
 *   ★ 目录**必须**在插件自己的目录下（用户原话）——
 *     放在插件目录里，用户卸载插件时文档跟着走；放在别处就成了没人管的孤儿目录。
 *
 * ── ★★ 两级过期清理（用户 2026-11-26 拍板，一条都不能错）────────────────────
 *   | 条件                                    | 动作                        |
 *   |-----------------------------------------|-----------------------------|
 *   | 文档 **30 天**没更新                     | **一律删**（不管目标进行中）  |
 *   | 文档 14~30 天没更新 **且** 目标已结束      | 删                          |
 *   | 文档 14 天内更新过                       | 留                          |
 *
 *   ★ **基准是 mtime（文档最后一次写入），不是目标创建时间**：
 *     一个跑了 60 天但**每天在更新**的目标，永远不能被删。
 *     「用户忘了结尾 / 手动停止」的表现是**不再更新**（mtime 停住），不是「还活着」。
 *
 * ── 为什么 plan / apply 分成两个函数 ────────────────────────────────────────
 *   `planCleanup` 是**纯函数**：只算「该删哪些」，**一个字都不碰磁盘**；
 *   真删是 `applyCleanup` 的活。
 *   清理逻辑写错会**删掉用户的目标文档** —— 所以「不该删的没删」
 *   比「该删的删了」更重要，必须能脱离磁盘单独测。
 *
 * ── 原子写（口径照抄本仓 writeCriticOverride 那一组）────────────────────────
 *   先写临时文件 → 再改名；失败**只 warn 不抛**；临时文件**不许留残留**。
 *
 * ── ★ 隐私（硬要求）─────────────────────────────────────────────────────────
 *   `data/` 里是**本机用户的目标文档**（可能是私事）——
 *   绝不能打进 npm 包发到插件市场。所以仓库根的 `.npmignore` 排除 `data/`，
 *   `package.json` 的 `files` 也只列必要项。**这条不做等于把用户本机目标文档发出去。**
 *
 * @module dsh-goal-contract/changelog-store
 */

import fs from 'node:fs';
import path from 'node:path';

import { formatChangelogLine } from './changelog.js';

/** 数据目录名（**在插件目录下**，不在任何外部区域）。 */
export const DATA_DIR_NAME = 'data';

/** 调整记录文件名。 */
export const CHANGELOG_FILE_NAME = 'changelog.md';

/** 目标执行文档文件名（由 S4 写，本模块只读 / 只删）。 */
export const EXEC_DOC_FILE_NAME = 'exec-doc.md';

/** 一级档：文档多少天没更新就**一律删**（不管目标是不是进行中）。 */
export const STALE_DAYS = 30;

/** 二级档：文档多少天没更新、且目标已结束就删（30 天以内那一段）。 */
export const INACTIVE_DAYS = 14;

/** 一天多少毫秒。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** 原子写失败时改名重试的次数（Windows 上杀毒软件会短暂占着文件）。 */
const RENAME_ATTEMPTS = 3;

/**
 * 取一段文本（去空白；非字符串一律按空处理）。
 * @param {any} value
 * @returns {string}
 */
function asText(value) {
    if (typeof value === 'string') return value.trim();
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

/**
 * 目标 id → 安全的目录名（**绝不许越出 data/**）。
 *
 * ★ 目标 id 是外部输入（会话 id 之类），不许拿它直接拼路径：
 *   `../..` / `a/b` / `a\\b` 一律**判废**（返回空串），
 *   免得清理时把 data/ 外面的东西删了。
 * @param {any} value
 * @returns {string} 判废时返回空串。
 */
function safeGoalId(value) {
    const id = asText(value);
    if (id === '') return '';
    if (id === '.' || id === '..') return '';
    if (id.includes('/') || id.includes('\\')) return '';
    if (id.includes('\0')) return '';
    return id;
}

/**
 * 天数 → 毫秒（非法值一律回落到默认值，绝不出现 NaN 天）。
 * @param {any} value
 * @param {number} fallbackDays
 * @returns {number}
 */
function daysToMs(value, fallbackDays) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallbackDays * DAY_MS;
    return n * DAY_MS;
}

/**
 * 取一个文件的最后写入时刻（不是文件 → 0）。
 * @param {string} file
 * @returns {number}
 */
function mtimeOf(file) {
    try {
        const st = fs.statSync(file);
        return st.isFile() ? (Number(st.mtimeMs) || 0) : 0;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 0（降级）
        return 0;
    }
}

/**
 * 同步等一小会儿（Windows 上改名被占用时退避用；不引入异步）。
 * @param {number} ms
 */
function sleepSync(ms) {
    if (!(ms > 0)) return;
    const shared = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(shared, 0, 0, ms);
}

/**
 * 数据目录的绝对路径（`<插件目录>/data`）。
 * @param {string} pluginRoot 插件根目录（**插件自己**的目录）。
 * @returns {string} 插件根目录不合法时返回空串。
 */
export function resolveDataDir(pluginRoot) {
    const root = asText(pluginRoot);
    if (root === '') return '';
    return path.resolve(root, DATA_DIR_NAME);
}

/**
 * 某个目标的目录（`<插件目录>/data/<目标id>`）。
 * @param {string} pluginRoot
 * @param {string} goalId
 * @returns {string} 目标 id 判废 / 插件根目录缺失时返回空串。
 */
export function goalDirPath(pluginRoot, goalId) {
    const dataDir = resolveDataDir(pluginRoot);
    if (dataDir === '') return '';
    const id = safeGoalId(goalId);
    if (id === '') return '';
    return path.join(dataDir, id);
}

/**
 * 原子写一个文件（写临时文件 → 改名）。
 *
 * ★ 口径照抄本仓 `writeCriticOverride`：失败**只 warn 不抛**，
 *   并且临时文件**不许留残留**（失败时当场删掉）。
 *
 * @param {string} file 目标文件。
 * @param {string} text 内容。
 * @param {{logger?: any}} [options]
 * @returns {boolean} 是否写成功。
 */
function atomicWriteFile(file, text, options = {}) {
    const logger = options?.logger ?? console;
    // 临时名带 pid + 计数器：并发写同一个目标也不会互相踩（也不会撞上正式文件名）。
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    try {
        fs.writeFileSync(tmp, text, 'utf8');
        let lastError = null;
        for (let attempt = 0; attempt < RENAME_ATTEMPTS; attempt += 1) {
            try {
                fs.renameSync(tmp, file);
                return true;
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                lastError = error;
                if (attempt < RENAME_ATTEMPTS - 1) sleepSync(25 * (attempt + 1));
            }
        }
        throw lastError ?? new Error('rename failed');
    } catch (error) {
     // degrade: 临时文件清不掉就算了（绝不许因为清残留而抛错，把真正的错盖掉）。
        // 临时文件清不掉就算了（绝不许因为清残留而抛错，把真正的错盖掉）。
        try {
            fs.rmSync(tmp, { force: true });
        } catch {
     // degrade: 忽略：清不掉残留也不能因此抛错
            /* 忽略：清不掉残留也不能因此抛错 */
        }
        logger?.warn?.(`[dsh-goal-contract] 写不进去（按没写处理）: ${file} — ${error?.message ?? error}`);
        return false;
    }
}

/**
 * 写 / 更新某个目标的**调整记录**（`changelog.md`）。
 *
 * ★ 文件里**只有调整记录行**，一行一条 —— 每一行都来自
 *   `formatChangelogLine`（本模块**不重新实现格式化**）。
 * ★ 原子写：先写临时文件再改名；写不进去只 warn、返回 null。
 *
 * @param {string} goalId 目标 id。
 * @param {any[]} entries `buildChangelog` 的输出。
 * @param {{pluginRoot?: string, logger?: any}} [options]
 * @returns {string|null} 写成功 → 文件绝对路径；失败 → null。
 */
export function writeChangelogDoc(goalId, entries, options = {}) {
    const logger = options?.logger ?? console;
    const dir = goalDirPath(options?.pluginRoot, goalId);
    if (dir === '') {
        logger?.warn?.('[dsh-goal-contract] 插件根目录缺失或目标 id 不合法，调整记录没写');
        return null;
    }
    const list = Array.isArray(entries) ? entries : [];
    const lines = list.map((entry) => formatChangelogLine(entry));
    const text = lines.length === 0 ? '' : `${lines.join('\n')}\n`;
    const file = path.join(dir, CHANGELOG_FILE_NAME);
    try {
        fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[dsh-goal-contract] 目标目录建不出来（按没写处理）: ${dir} — ${error?.message ?? error}`);
        return null;
    }
    if (!atomicWriteFile(file, text, { logger })) return null;
    return file;
}

/**
 * 写 / 覆盖某个目标的**目标执行文档**（`exec-doc.md`）。
 *
 * ★ **覆盖写**（不是追加）：用户原话「后续有变化的时候也更新进去，保持是最新的状态」——
 *   文档要能**整体替换**；追加会让旧内容和新内容混在一起，读的人分不清哪条才是现状。
 * ★ 原子写：先写临时文件 → 再改名（口径与 `writeChangelogDoc` **完全一致**，不另发明一套）。
 * ★ 写不进去**只 warn、不抛**：文档写不进去不该把「声明目标契约」这件事一起搞挂。
 *
 * @param {string} goalId 目标 id。
 * @param {string} content 文档正文（Markdown）。
 * @param {{pluginRoot?: string, logger?: any}} [options]
 * @returns {string|null} 写成功 → 文件绝对路径；失败 → null。
 */
export function writeExecDoc(goalId, content, options = {}) {
    const logger = options?.logger ?? console;
    const dir = goalDirPath(options?.pluginRoot, goalId);
    if (dir === '') {
        logger?.warn?.('[dsh-goal-contract] 插件根目录缺失或目标 id 不合法，目标执行文档没写');
        return null;
    }
    const text = typeof content === 'string' ? content : '';
    const file = path.join(dir, EXEC_DOC_FILE_NAME);
    try {
        fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.(`[dsh-goal-contract] 目标目录建不出来（按没写处理）: ${dir} — ${error?.message ?? error}`);
        return null;
    }
    if (!atomicWriteFile(file, text, { logger })) return null;
    return file;
}

/**
 * 读某个目标的**目标执行文档**（`exec-doc.md`）。
 *
 * ★ 没有 / 读不出来 → 返回 null（调用方自己决定怎么办），**不抛错**。
 *
 * @param {string} goalId
 * @param {string} pluginRoot
 * @returns {string|null}
 */
export function readExecDoc(goalId, pluginRoot) {
    const dir = goalDirPath(pluginRoot, goalId);
    if (dir === '') return null;
    try {
        return fs.readFileSync(path.join(dir, EXEC_DOC_FILE_NAME), 'utf8');
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
}

/**
 * 列出数据目录里被跟踪的目标（一个子目录 = 一个目标）。
 *
 * ★ `mtimeMs` = **调整记录最后一次写入**的时刻；
 *   调整记录还没有时回落到**目录自身**的 mtime（目录存在 = 有过一次写入动作）。
 * ★ `execDocMtimeMs` = 目标执行文档最后一次写入的时刻（没有 → 0）。
 *   两者的**较新者**才是「文档最后一次写入」（= 过期判定的基准）。
 *
 * @param {string} pluginRoot
 * @returns {Array<{goalId: string, mtimeMs: number, execDocMtimeMs: number}>}
 */
export function listTrackedGoals(pluginRoot) {
    const dataDir = resolveDataDir(pluginRoot);
    if (dataDir === '') return [];
    let entries;
    try {
        entries = fs.readdirSync(dataDir, { withFileTypes: true });
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
        return []; // data/ 还不存在 → 一个目标都没有
    }
    const out = [];
    for (const dirent of entries) {
        // 只认**真目录**：软链 / 符号链接一律跳过（不许顺着它删到 data/ 外面去）。
        if (!dirent.isDirectory()) continue;
        const goalId = safeGoalId(dirent.name);
        if (goalId === '') continue;
        const dir = path.join(dataDir, goalId);
        let dirMtime = 0;
        try {
            dirMtime = Number(fs.statSync(dir).mtimeMs) || 0;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            continue; // 目录读不到（刚被删 / 没权限）→ 当它不存在
        }
        const changelogMtime = mtimeOf(path.join(dir, CHANGELOG_FILE_NAME));
        const execDocMtime = mtimeOf(path.join(dir, EXEC_DOC_FILE_NAME));
        out.push(Object.freeze({
            goalId,
            mtimeMs: changelogMtime > 0 ? changelogMtime : dirMtime,
            execDocMtimeMs: execDocMtime,
        }));
    }
    out.sort((a, b) => (a.goalId < b.goalId ? -1 : (a.goalId > b.goalId ? 1 : 0)));
    return Object.freeze(out);
}

/**
 * 目标是不是**还在进行中**。
 *
 * ★ 口径：
 *   ① 调用方给了 `isActive(goalId)` → 听它的；
 *   ② 否则给了 `activeGoalIds`（Set / 数组）→ 在里面就是进行中；
 *   ③ **什么都没给 → 按「进行中」算** ——
 *      拿不到状态时宁可留着，也别在没依据时删掉用户的目标文档。
 *      （「30 天一律删」是用户拍板的无条件规则，不受这一条影响。）
 *
 * @param {string} goalId
 * @param {{isActive?: Function, activeGoalIds?: Set<string>|string[]}} [options]
 * @returns {boolean}
 */
function isGoalActive(goalId, options = {}) {
    if (typeof options?.isActive === 'function') {
        try {
            return Boolean(options.isActive(goalId));
        } catch {
     // degrade: 读不到 ⇒ 这一格退成 true（降级）
            return true; // 判不出来 → 按进行中算（不删）
        }
    }
    const ids = options?.activeGoalIds;
    if (ids instanceof Set) return ids.has(goalId);
    if (Array.isArray(ids)) return ids.includes(goalId);
    return true;
}

/**
 * 目标文档的**最后一次写入**时刻（两个文档里较新的那个）。
 * @param {{mtimeMs?: number, execDocMtimeMs?: number}} goal
 * @returns {number} 一个都没有 → 0。
 */
function lastUpdateOf(goal) {
    const a = Number(goal?.mtimeMs);
    const b = Number(goal?.execDocMtimeMs);
    const first = Number.isFinite(a) && a > 0 ? a : 0;
    const second = Number.isFinite(b) && b > 0 ? b : 0;
    return Math.max(first, second);
}

/**
 * **两级过期清理的判定**（纯函数：只说「删 / 不删」，一个字都不碰磁盘）。
 *
 * ★★ 用户 2026-11-26 拍板的规则，一条都不能错：
 *   ① 文档 30 天没更新 → 一律删（不管目标是不是进行中）
 *   ② 文档 14~30 天没更新 且 目标已结束 → 删
 *   ③ 文档 14 天内更新过 → 留
 *   ★ 基准是 **mtime（文档最后一次写入）**，不是目标创建时间。
 *
 * @param {{goalId?: string, mtimeMs?: number, execDocMtimeMs?: number}} goal
 * @param {{now?: number, staleDays?: number, inactiveDays?: number, isActive?: Function, activeGoalIds?: Set<string>|string[]}} [options]
 * @returns {{expired: boolean, reason: string, ageMs: number, ageDays: number, active: boolean, lastUpdateMs: number}}
 */
export function decideExpiry(goal, options = {}) {
    const now = Number.isFinite(Number(options?.now)) ? Number(options.now) : Date.now();
    const staleMs = daysToMs(options?.staleDays, STALE_DAYS);
    const inactiveMs = daysToMs(options?.inactiveDays, INACTIVE_DAYS);
    const goalId = safeGoalId(goal?.goalId);
    const active = isGoalActive(goalId, options);
    const lastUpdateMs = lastUpdateOf(goal);
    // ★ 一个时间戳都没有 → 判不了它有多旧 → 保留（宁可留着，也别误删）。
    if (lastUpdateMs <= 0) {
        return { expired: false, reason: 'no-timestamp', ageMs: 0, ageDays: 0, active, lastUpdateMs };
    }
    const ageMs = Math.max(0, now - lastUpdateMs);
    const ageDays = ageMs / DAY_MS;
    // ① 30 天没更新 → 一律删（不管目标是不是进行中）
    if (ageMs >= staleMs) {
        return { expired: true, reason: 'stale-30d', ageMs, ageDays, active, lastUpdateMs };
    }
    // ② 14~30 天没更新 且 目标已结束 → 删
    if (ageMs >= inactiveMs && !active) {
        return { expired: true, reason: 'inactive-14d', ageMs, ageDays, active, lastUpdateMs };
    }
    // ③ 14 天内更新过 → 留
    return { expired: false, reason: 'fresh', ageMs, ageDays, active, lastUpdateMs };
}

/**
 * 算出**该删哪些**（**纯函数：不碰磁盘**，一个字节都不写、一个都不删）。
 *
 * @param {Array<{goalId: string, mtimeMs: number, execDocMtimeMs: number}>} goals
 *   `listTrackedGoals` 的输出。
 * @param {{now?: number, staleDays?: number, inactiveDays?: number, isActive?: Function, activeGoalIds?: Set<string>|string[], pluginRoot?: string}} [options]
 * @returns {{toDelete: Array<object>, toKeep: Array<object>}}
 */
export function planCleanup(goals, options = {}) {
    const list = Array.isArray(goals) ? goals : [];
    const dataDir = resolveDataDir(options?.pluginRoot);
    const toDelete = [];
    const toKeep = [];
    for (const goal of list) {
        if (!goal || typeof goal !== 'object') continue;
        const goalId = safeGoalId(goal.goalId);
        if (goalId === '') continue;
        const verdict = decideExpiry(goal, options);
        const item = {
            goalId,
            dir: dataDir === '' ? '' : path.join(dataDir, goalId),
            ageMs: verdict.ageMs,
            ageDays: verdict.ageDays,
            active: verdict.active,
            reason: verdict.reason,
        };
        if (verdict.expired) toDelete.push(item);
        else toKeep.push(item);
    }
    return Object.freeze({ toDelete: Object.freeze(toDelete), toKeep: Object.freeze(toKeep) });
}

/**
 * 真删（把 `planCleanup` 判出来的过期目标目录删掉）。
 *
 * ★ **安全阀**：只删 `data/` 底下**一层**目录 —— 路径越界一律跳过。
 * ★ 删不掉的**如实记进 failed**（不抛错），留着总比半删强。
 *
 * @param {{toDelete?: Array<{goalId: string, dir?: string}>}} plan `planCleanup` 的输出。
 * @param {{pluginRoot?: string, logger?: any}} [options]
 * @returns {{deleted: string[], failed: string[]}} 删掉了哪些 / 删不掉哪些。
 */
export function applyCleanup(plan, options = {}) {
    const logger = options?.logger ?? console;
    const dataDir = resolveDataDir(options?.pluginRoot);
    const items = Array.isArray(plan?.toDelete) ? plan.toDelete : [];
    const deleted = [];
    const failed = [];
    if (dataDir === '') {
        logger?.warn?.('[dsh-goal-contract] 没有插件根目录，过期清理没执行（一个都没删）');
        return { deleted, failed };
    }
    const base = path.resolve(dataDir);
    for (const item of items) {
        const goalId = safeGoalId(item?.goalId);
        if (goalId === '') continue;
        const dir = path.resolve(asText(item?.dir) || path.join(base, goalId));
        // ★ 只删 data/ 底下的一层目录，绝不越界。
        if (path.dirname(dir) !== base) {
            logger?.warn?.(`[dsh-goal-contract] 目标目录越界（跳过，没删）: ${dir}`);
            failed.push(goalId);
            continue;
        }
        try {
            fs.rmSync(dir, { recursive: true, force: true });
            deleted.push(goalId);
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[dsh-goal-contract] 过期文档删不掉（留着）: ${dir} — ${error?.message ?? error}`);
            failed.push(goalId);
        }
    }
    return { deleted, failed };
}
