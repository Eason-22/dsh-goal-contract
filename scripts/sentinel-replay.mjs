#!/usr/bin/env node
/**
 * 离线回放 A：用**真实桌面历史**重算空转/捕获判定，输出差异清单。
 *
 * 施工总纲 §10.2 的红利就在这里：新判定到底跟老判定差在哪，不用等线上跑，
 * 拿老流水的只读副本重放一遍就能逐条看。
 *
 * ── 输入（**全部只读**）────────────────────────────────────────────────────
 *   · `<stateDir>/idle-audit.jsonl`   —— 老检测每次判定的审计（实测 2057 行）
 *   · `<stateDir>/route-gate.jsonl`   —— 老捕获提醒的挂起/结算（实测 3812 行）
 *   可选：`--sessions-dir`（默认不读，原因见 summary 的「口径与局限」第 5 条）。
 *
 * ── 输出（只落这两个地方）────────────────────────────────────────────────
 *   · `<outDir>/diff.jsonl`  —— 每行一条差异：`{kind,sessionId,at,old,new,reason,explain}`
 *   · `<outDir>/summary.md`  —— 条数、可解释比例、只读证明、口径与局限
 *
 * ── 重算口径（**如实写清，别把「数据不足」当成「判定错」**）─────────────────
 *   idle-audit 每一行只带了老判定自己的中间量，**没有**原始的每轮工具调用/正文。
 *   所以本脚本按下面的办法还原「推进」信号（两条独立证据，任一成立即算推进）：
 *     ① `noProgressRounds` 比上一行**变小** ⇒ 老引擎自己认为这一轮有进展（计数器被清零）；
 *     ② `milestones` 里 done 的条数**增加** ⇒ 这一轮确实勾掉了里程碑。
 *   然后把这些「轮」喂给 `detectIdleV2()`（纯函数），得到**新判定**。
 *
 *   ★ 由此产生的一条重要约束（**差异清单必须按它读**）：
 *     还原出来的轮次里 **没有工具调用、没有正文、也不知道有没有用户输入**，
 *     所以回放**主动关掉**「连续自说自话」判据（见 {@link REPLAY_IDLE_OPTIONS}：
 *     拿不到的数据不猜），层3 的另外三条也因为 calls/results 为空而天然命不中。
 *     ⇒ 回放里真正在判的是**层4（双窗燃烧率）** 和层1/层2 需要的里程碑状态。
 *     凡是「新判 idle、老判 not-idle」的差异，有相当一部分是**回放数据不足**造成的，
 *     不是新判定错了。
 *     每条差异都带 `explain` 分类，`summary.md` 给出**可解释比例**：
 *       · `old-disabled`      —— 老引擎当时被关掉了 ⇒ 不参与比较
 *       · `data-insufficient` —— 新判 idle/老判 not-idle，且长窗没满（证据不够）⇒ 不算结论
 *       · `waiting-misread`   —— 新判 waiting（等团队）而老判 idle ⇒ **老口径误报**
 *       · `new-stricter`      —— 新判 idle/老判 not-idle 且长窗确实满了 ⇒ 真差异
 *       · `new-laxer`         —— 新判 not-idle/老判 idle ⇒ 新口径放过了
 *       · `terminal`          —— 新判 terminal（完成收尾），与 idle 严格区分
 *
 * ── 只读证明（**桌面实例一直在写，所以不能只比整文件哈希**）─────────────────
 *   跑前跑后对同一个文件取整文件 sha256：
 *     · 完全相同                       ⇒ ✅ 没动过
 *     · 变了，但**变长且旧前缀逐字节不变** ⇒ ✅ 只可能是宿主自己在尾部追加（不是我们写的）
 *     · 变短了 / 前缀变了               ⇒ ❌ 有人改写了内容 ⇒ **报错退出（exit 3）**
 *   这个判据比「比哈希」更严：它把「追加」和「改写」分开了。
 *
 * ── 用法 ─────────────────────────────────────────────────────────────────
 *   node scripts/sentinel-replay.mjs --limit 20 --dry-run
 *   node scripts/sentinel-replay.mjs                 # 全量，写 .work/sentinel-replay/
 *   node scripts/sentinel-replay.mjs --state-dir <夹具目录>   # 单测用
 *
 * 退出码：0 = 正常（有差异也是 0，差异是**结果**不是错误）；3 = 只读守卫失败；4 = 入参错。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { detectIdleV2, createIdleV2State } from '../src/idle-v2.js';

/** 默认输出目录（**只在工作树里**，绝不写老目录）。 */
export const DEFAULT_OUT_DIR = path.join('.work', 'sentinel-replay');
/** 老账本默认位置（桌面实例）。 */
export const DEFAULT_STATE_DIR = path.join(os.homedir(), '.dsh', 'storages', 'dsh-goal-contract');

/** `idle-v2` 的保留窗口（与 activity.js 的默认一致）。 */
const WINDOW_TURNS = 12;

/**
 * 回放专用判定参数 —— **把「需要数据、而回放又没有」的判据关掉，绝不猜**。
 *
 * ★ 为什么要关「连续自说自话」：
 *   那条判据问的是「这一轮**有没有用户输入**」，而 idle-audit 的每一行
 *   **根本没有这个字段**。第一版回放把每轮都当成 `userInput: false`，
 *   结果层3-③ 在 1246 条上命中 —— 那是**回放自己造出来的假空转**，
 *   不是新判定比老判定严（实测 1325 条差异里 1208 条是这么来的）。
 *   正确做法是**承认拿不到这个数据、把判据关掉**，而不是默认成 false。
 *
 * ★ 层3 的另外三条（同一观察 / 同一报错 / 乒乓）同样需要 `calls`/`results`，
 *   回放里它们是空数组 ⇒ 天然命不中，不需要额外关。
 *
 * ⇒ 于是回放里能真正说话的只剩 **层4（双窗燃烧率）**：
 *   而层4 只依赖「这一轮有没有推进」，那个信息可以由老引擎自己的
 *   `noProgressRounds` 还原（见 {@link buildRoundsFromAudit}）⇒ 可信。
 *
 * @type {Readonly<object>}
 */
export const REPLAY_IDLE_OPTIONS = Object.freeze({
    selfTalkMin: Number.POSITIVE_INFINITY,
});

// ════════════════════════════════════════════════════════════════════════════
// 入参
// ════════════════════════════════════════════════════════════════════════════

/**
 * 解析命令行参数（**不读盘、不写盘**，纯函数）。
 *
 * @param {string[]} argv `process.argv.slice(2)`。
 * @returns {{limit: number, dryRun: boolean, stateDir: string, outDir: string, sessionsDir: string, help: boolean}} 配置。
 */
export function parseArgs(argv = []) {
    const out = {
        limit: 0,
        dryRun: false,
        stateDir: DEFAULT_STATE_DIR,
        outDir: DEFAULT_OUT_DIR,
        sessionsDir: '',
        help: false,
    };
    const list = Array.isArray(argv) ? argv : [];
    for (let i = 0; i < list.length; i += 1) {
        const arg = String(list[i] ?? '');
        if (arg === '--help' || arg === '-h') { out.help = true; continue; }
        if (arg === '--dry-run') { out.dryRun = true; continue; }
        if (arg === '--limit') {
            const raw = Number(list[i + 1]);
            if (!Number.isFinite(raw) || raw < 0) {
                throw new Error('--limit 需要一个 >= 0 的数字，收到：' + String(list[i + 1]));
            }
            out.limit = Math.floor(raw);
            i += 1;
            continue;
        }
        if (arg === '--state-dir') { out.stateDir = String(list[i + 1] ?? ''); i += 1; continue; }
        if (arg === '--out-dir') { out.outDir = String(list[i + 1] ?? ''); i += 1; continue; }
        if (arg === '--sessions-dir') { out.sessionsDir = String(list[i + 1] ?? ''); i += 1; continue; }
    }
    return out;
}

// ════════════════════════════════════════════════════════════════════════════
// 只读守卫
// ════════════════════════════════════════════════════════════════════════════

/**
 * 算一个文件的 sha256（流式，不吃内存）。
 *
 * @param {string} file 文件路径。
 * @param {{end?: number}} [options] `end` = 只算前 N 字节（前缀比对用）。
 * @returns {string} 十六进制摘要；文件不存在给空串。
 */
export function sha256File(file, { end = 0 } = {}) {
    try {
        const hash = crypto.createHash('sha256');
        const fd = fs.openSync(file, 'r');
        try {
            const size = fs.fstatSync(fd).size;
            const limit = end > 0 ? Math.min(end, size) : size;
            const buf = Buffer.allocUnsafe(1024 * 1024);
            let read = 0;
            while (read < limit) {
                const want = Math.min(buf.length, limit - read);
                const got = fs.readSync(fd, buf, 0, want, read);
                if (got <= 0) break;
                hash.update(buf.subarray(0, got));
                read += got;
            }
        } finally {
            fs.closeSync(fd);
        }
        return hash.digest('hex');
    } catch {
        return '';
    }
}

/**
 * 给一组文件拍「大小 + 整文件 sha256」快照。
 *
 * @param {string[]} files 文件路径列表。
 * @returns {Map<string, {size: number, sha256: string}>} 快照。
 */
export function snapshotFiles(files) {
    const out = new Map();
    for (const file of files) {
        let size = -1;
        try { size = fs.statSync(file).size; } catch { size = -1; }
        out.set(file, { size, sha256: size >= 0 ? sha256File(file) : '' });
    }
    return out;
}

/**
 * 列出「我们会读」的文件（老状态目录的根 + ledger/ 下全部 jsonl）。
 *
 * @param {string} stateDir 老状态目录。
 * @returns {string[]} 文件绝对路径列表。
 */
export function listGuardedFiles(stateDir) {
    const out = [];
    for (const name of ['idle-audit.jsonl', 'route-gate.jsonl']) {
        const file = path.join(stateDir, name);
        if (fs.existsSync(file)) out.push(file);
    }
    const ledgerDir = path.join(stateDir, 'ledger');
    try {
        for (const name of fs.readdirSync(ledgerDir)) {
            if (name.endsWith('.jsonl')) out.push(path.join(ledgerDir, name));
        }
    } catch {
        // 没有 ledger 目录不算错（夹具里可能没有）。
    }
    return out;
}

/**
 * 对比两次快照，判定「有没有人改写了内容」。
 *
 * ★ 三种结果分开，别混：
 *   · `same`        —— 一模一样；
 *   · `append-only` —— 变长且**旧前缀逐字节不变** ⇒ 只可能是宿主自己在尾部追加；
 *   · `modified`    —— 变短、或前缀变了 ⇒ **有人改写了内容**（这就是违规）。
 *
 * @param {Map<string, {size: number, sha256: string}>} before 跑前快照。
 * @param {Map<string, {size: number, sha256: string}>} after 跑后快照。
 * @returns {{same: string[], appendOnly: string[], modified: string[], ok: boolean}} 对比结果。
 */
export function compareSnapshots(before, after) {
    const same = [];
    const appendOnly = [];
    const modified = [];
    for (const [file, prev] of before) {
        const next = after.get(file);
        if (!next) { modified.push(file); continue; }
        if (prev.size === next.size && prev.sha256 === next.sha256) { same.push(file); continue; }
        // 变了 ⇒ 只接受「变长 + 旧前缀不变」这一种可能
        if (next.size > prev.size) {
            const prefix = sha256File(file, { end: prev.size });
            if (prefix !== '' && prefix === prev.sha256) { appendOnly.push(file); continue; }
        }
        modified.push(file);
    }
    return { same, appendOnly, modified, ok: modified.length === 0 };
}

// ════════════════════════════════════════════════════════════════════════════
// 读入
// ════════════════════════════════════════════════════════════════════════════

/**
 * 读一个 jsonl 文件（**只读**；坏行跳过并计数）。
 *
 * @param {string} file 文件路径。
 * @returns {{records: object[], badLines: number}} 记录与坏行数。
 */
export function readJsonl(file) {
    const records = [];
    let badLines = 0;
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return { records, badLines };
    }
    for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        try {
            records.push(JSON.parse(line));
        } catch {
            badLines += 1;
        }
    }
    return { records, badLines };
}

// ════════════════════════════════════════════════════════════════════════════
// 重算：idle-audit
// ════════════════════════════════════════════════════════════════════════════

/** 数一份 milestones 里 done 的条数。 */
function doneCountOf(row) {
    const list = Array.isArray(row?.milestones) ? row.milestones : [];
    let n = 0;
    for (const one of list) if (one?.done === true) n += 1;
    return n;
}

/**
 * 把 idle-audit 的连续行还原成「每轮推进标记」。
 *
 * @param {object[]} rows 同一会话、按时间正序的审计行。
 * @returns {Array<{turn: number, at: number, advance: boolean, why: string[]}>} 轮次。
 */
export function buildRoundsFromAudit(rows) {
    const rounds = [];
    let prevNoProgress = null;
    let prevDone = null;
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const at = Date.parse(String(row?.at ?? '')) || 0;
        const why = [];
        let advance = false;
        const curDone = doneCountOf(row);
        const curNoProgress = Number.isFinite(Number(row?.noProgressRounds)) ? Number(row.noProgressRounds) : null;
        // ① 老引擎自己的「连续无进展轮数」变小 ⇒ 这一轮有进展
        if (prevNoProgress !== null && curNoProgress !== null && curNoProgress < prevNoProgress) {
            advance = true;
            why.push('noProgressRounds ' + prevNoProgress + '→' + curNoProgress);
        }
        // ② 勾掉的里程碑变多 ⇒ 这一轮有进展
        if (prevDone !== null && curDone > prevDone) {
            advance = true;
            why.push('done ' + prevDone + '→' + curDone);
        }
        rounds.push({ turn: i, at, advance, why });
        prevNoProgress = curNoProgress === null ? prevNoProgress : curNoProgress;
        prevDone = curDone;
    }
    return rounds;
}

/**
 * 判断这一行是不是「老引擎当时被关掉了」（那种行不该拿来比）。
 *
 * @param {object} row 审计行。
 * @returns {boolean} true = 当时关掉了。
 */
export function isOldDisabled(row) {
    return String(row?.why ?? '').includes('空转拦截已关掉');
}

/**
 * 给一条差异分类（决定「可解释比例」怎么算）。
 *
 * @param {{oldIdle: boolean, newVerdict: string, layer: number, fullWindow: boolean, oldDisabled: boolean}} input 判定。
 * @returns {{explain: string, note: string}} 分类与一句人话。
 */
export function explainDiff({ oldIdle, newVerdict, layer, fullWindow, oldDisabled }) {
    if (oldDisabled) {
        return { explain: 'old-disabled', note: '老引擎当时被关掉了（设置页没勾），这行不参与比较' };
    }
    const newIdle = newVerdict === 'idle';
    if (newVerdict === 'waiting' && oldIdle) {
        return { explain: 'waiting-misread', note: '新判定看清了「在等团队」，老判定把它当空转 —— 这正是要消灭的误报' };
    }
    if (newVerdict === 'terminal') {
        return { explain: 'terminal', note: '新判定认出这是完成收尾（与空转严格区分）' };
    }
    if (newIdle && !oldIdle) {
        return fullWindow
            ? { explain: 'new-stricter', note: '长窗满了且燃烧率过阈值（迟滞档时阈值会降到 0.3，见 reason 里的「阈值」）—— 真差异，要人工看' }
            : { explain: 'data-insufficient', note: '长窗还没满（证据不够）—— 不算结论，别当新判定更严' };
    }
    if (!newIdle && oldIdle) {
        return { explain: 'new-laxer', note: '老判定说空转、新判定没判 —— 新口径放过了，要人工看' };
    }
    return { explain: 'other', note: '其它差异' };
}

/**
 * 重算 idle-audit，产出差异清单。
 *
 * @param {object[]} records idle-audit 的全部行（任意顺序，内部按会话+时间归并）。
 * @param {{limit?: number}} [options] `limit` = 最多看多少行（0 = 全量）。
 * @returns {{diffs: object[], checked: number, skippedDisabled: number, bySession: Map<string, number>, counts: object}} 结果。
 */
export function replayIdleAudit(records, { limit = 0 } = {}) {
    const list = Array.isArray(records) ? records : [];
    const capped = limit > 0 ? list.slice(0, limit) : list;

    // 按会话归并（保持各自时间正序 —— 文件本身是按时间追加的）
    const bySession = new Map();
    for (const row of capped) {
        const sid = String(row?.sessionId ?? '');
        if (sid === '') continue;
        if (!bySession.has(sid)) bySession.set(sid, []);
        bySession.get(sid).push(row);
    }

    const diffs = [];
    let checked = 0;
    let skippedDisabled = 0;
    const counts = { idle: 0, notIdle: 0, waiting: 0, terminal: 0 };

    for (const [sessionId, rows] of bySession) {
        const rounds = buildRoundsFromAudit(rows);
        let state = createIdleV2State();
        for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i];
            const round = rounds[i];
            // 把「还原出来的轮」转成 idle-v2 认识的形状（没有工具/正文 ⇒ 只有推进标记）
            const window = rounds
                .slice(Math.max(0, i - WINDOW_TURNS + 1), i + 1)
                .map((one) => ({ turn: one.turn, at: one.at, advance: one.advance, calls: [], results: [], userInput: false, text: '' }));
            const verdict = detectIdleV2({
                now: round.at,
                rounds: window,
                state,
                options: REPLAY_IDLE_OPTIONS,
            });
            if (verdict?.state) state = verdict.state;

            checked += 1;
            const v = String(verdict?.verdict ?? 'not-idle');
            if (v === 'idle') counts.idle += 1;
            else if (v === 'waiting') counts.waiting += 1;
            else if (v === 'terminal') counts.terminal += 1;
            else counts.notIdle += 1;

            const oldIdle = row?.idle === true;
            const newIdle = v === 'idle';
            const oldDisabled = isOldDisabled(row);
            if (oldDisabled) { skippedDisabled += 1; continue; }
            if (oldIdle === newIdle) continue;

            const fullWindow = (verdict?.windows?.long?.rounds ?? 0) >= 8;
            const { explain, note } = explainDiff({
                oldIdle,
                newVerdict: v,
                layer: verdict?.layer ?? 0,
                fullWindow,
                oldDisabled,
            });
            diffs.push({
                kind: 'idle',
                sessionId,
                at: String(row?.at ?? ''),
                old: oldIdle ? 'idle' : 'not-idle',
                new: v,
                reason: String(verdict?.reason ?? ''),
                explain,
                note,
                layer: verdict?.layer ?? 0,
                // ★ 把判定依据的数值一起带上：标了「要人工看」的条目，
                //   人工得能看见燃烧率/窗口，否则「人工看」等于让他重跑一遍。
                burnRate: typeof verdict?.burnRate === 'number' ? verdict.burnRate : null,
                longWindow: verdict?.windows?.long ?? null,
                shortWindow: verdict?.windows?.short ?? null,
                oldNoProgressRounds: Number.isFinite(Number(row?.noProgressRounds))
                    ? Number(row.noProgressRounds) : null,
                // ★ 这一条的「推进」是靠什么还原的：
                //   · `counter+milestone` —— 有 noProgressRounds（老引擎自己的计数器）可依据，证据强
                //   · `milestone-only`    —— 那几行**没有** noProgressRounds 字段（早期版本），
                //                            只能靠 done 数变化 ⇒ 证据弱，人工看时要知道
                progressEvidence: Number.isFinite(Number(row?.noProgressRounds)) ? 'counter+milestone' : 'milestone-only',
                oldWhy: String(row?.why ?? ''),
            });
        }
    }

    return { diffs, checked, skippedDisabled, bySession: new Map([...bySession].map(([k, v]) => [k, v.length])), counts };
}

// ════════════════════════════════════════════════════════════════════════════
// 重算：route-gate（挂起 / 结算）
// ════════════════════════════════════════════════════════════════════════════

/**
 * 对比 route-gate 的挂起/结算，产出差异清单。
 *
 * ★ 老口径（事实）：`arm` = 挂起提醒、`settle` = 后来处理了、`superseded` = 被新挂起顶替。
 * ★ 新口径（重算）：按 `message-state.js` 的**续作证据**判 ——
 *   挂起之后该会话出现了推进（同一会话后续 idle-audit 里 done 变多 / noProgressRounds 归零）
 *   ⇒ 新判定会记 `handled`（不算没处理）；一直没推进 ⇒ 新判定也认为没处理（一致）。
 *
 * @param {object[]} routeRecords route-gate 的全部行。
 * @param {object[]} auditRecords idle-audit 的全部行（用来查「之后有没有推进」）。
 * @param {{limit?: number}} [options] 配置。
 * @returns {{diffs: object[], armed: number, settled: number, superseded: number, unsettled: number, explainable: number}} 结果。
 */
export function replayRouteGate(routeRecords, auditRecords, { limit = 0 } = {}) {
    const routes = Array.isArray(routeRecords) ? routeRecords : [];
    const capped = limit > 0 ? routes.slice(0, limit) : routes;

    // 每个会话的推进时间点（还原出来的轮→有推进的时刻）
    const progressAt = new Map();
    const auditBySession = new Map();
    for (const row of (Array.isArray(auditRecords) ? auditRecords : [])) {
        const sid = String(row?.sessionId ?? '');
        if (sid === '') continue;
        if (!auditBySession.has(sid)) auditBySession.set(sid, []);
        auditBySession.get(sid).push(row);
    }
    for (const [sid, rows] of auditBySession) {
        const rounds = buildRoundsFromAudit(rows);
        progressAt.set(sid, rounds.filter((one) => one.advance).map((one) => one.at));
    }

    const arms = new Map();   // key → {at, sessionId, quote, reason}
    const settledKeys = new Set();
    let superseded = 0;
    for (const row of capped) {
        const action = String(row?.action ?? '');
        const key = String(row?.key ?? '');
        if (action === 'arm') {
            if (!arms.has(key)) {
                arms.set(key, {
                    at: String(row?.at ?? ''),
                    atMs: Number(row?.atMs ?? 0) || Date.parse(String(row?.at ?? '')) || 0,
                    sessionId: String(row?.sessionId ?? ''),
                    quote: String(row?.quote ?? ''),
                    reason: String(row?.reason ?? ''),
                });
            }
        } else if (action === 'settle') {
            settledKeys.add(key);
        } else if (action === 'superseded') {
            superseded += 1;
        }
    }

    const diffs = [];
    let settled = 0;
    let unsettled = 0;
    for (const [key, arm] of arms) {
        const wasSettled = settledKeys.has(key);
        if (wasSettled) settled += 1;
        else unsettled += 1;

        // 新口径：挂起之后该会话有没有推进（续作证据）
        const progresses = progressAt.get(arm.sessionId) ?? [];
        const later = progresses.find((t) => t > arm.atMs);
        const newHandled = wasSettled || later !== undefined;

        // 老口径的结论：settle 过 = 处理了；没 settle = 还挂着（= 认为没处理）
        const oldHandled = wasSettled;
        if (oldHandled === newHandled) continue;

        diffs.push({
            kind: 'route',
            sessionId: arm.sessionId,
            at: arm.at,
            old: oldHandled ? 'handled' : 'dangling',
            new: newHandled ? 'handled' : 'dangling',
            reason: newHandled
                ? '新口径：挂起之后出现了推进（续作证据），这句其实被处理了'
                : '新口径：挂起之后一直没有推进信号，与老口径一致',
            explain: 'continuation-evidence',
            note: '老口径要求「回写结算」才算处理；新口径认「后续有推进」= 续作证据',
            quote: arm.quote.slice(0, 120),
            evidenceAt: later ?? 0,
        });
    }

    return { diffs, armed: arms.size, settled, superseded, unsettled, explainable: diffs.length };
}

// ════════════════════════════════════════════════════════════════════════════
// 汇总
// ════════════════════════════════════════════════════════════════════════════

/**
 * 渲染一个条形（报告里看分布用，纯文本不依赖颜色）。
 *
 * ★ 放在这里而不是 accept-replay 里：两个回放脚本共用同一个「条长」口径，
 *   报告之间的条形长度才可比。
 *
 * @param {number} count 这个类别的条数。
 * @param {number} total 总数。
 * @param {number} [width] 满格宽度（默认 24）。
 * @returns {string} 形如 `███████·················` 的字符串。
 */
export function renderCategoryBar(count, total, width = 24) {
    const safeTotal = Number(total) > 0 ? Number(total) : 0;
    const filled = safeTotal === 0 ? 0 : Math.round((Number(count) || 0) / safeTotal * width);
    const clamped = Math.max(0, Math.min(width, filled));
    return '█'.repeat(clamped) + '·'.repeat(width - clamped);
}

/**
 * 汇总计数与可解释比例。
 *
 * @param {{idleDiffs?: object[], routeDiffs?: object[], idleResult?: object, routeResult?: object, readOnly?: object|null}} input 各部分结果。
 * @returns {object} 汇总。
 */
export function summarize({ idleDiffs = [], routeDiffs = [], idleResult = {}, routeResult = {}, readOnly = null } = {}) {
    const all = [...idleDiffs, ...routeDiffs];
    const byExplain = new Map();
    const progressEvidence = new Map();
    for (const one of all) {
        byExplain.set(one.explain, (byExplain.get(one.explain) || 0) + 1);
        if (one.progressEvidence) {
            progressEvidence.set(one.progressEvidence, (progressEvidence.get(one.progressEvidence) || 0) + 1);
        }
    }
    // 「可解释」= 有明确分类且不是 data-insufficient（数据不足不是结论）
    const notExplained = (byExplain.get('data-insufficient') || 0) + (byExplain.get('other') || 0);
    const explainable = all.length - notExplained;
    return {
        totalDiffs: all.length,
        idleDiffs: idleDiffs.length,
        routeDiffs: routeDiffs.length,
        checked: idleResult.checked ?? 0,
        skippedDisabled: idleResult.skippedDisabled ?? 0,
        armed: routeResult.armed ?? 0,
        settled: routeResult.settled ?? 0,
        unsettled: routeResult.unsettled ?? 0,
        superseded: routeResult.superseded ?? 0,
        byExplain: Object.fromEntries([...byExplain].sort((a, b) => b[1] - a[1])),
        progressEvidence: Object.fromEntries([...progressEvidence].sort((a, b) => b[1] - a[1])),
        explainable,
        explainableRatio: all.length === 0 ? 1 : Number((explainable / all.length).toFixed(4)),
        readOnly,
    };
}

/**
 * 渲染 summary.md（**给人看的**，含口径与局限）。
 *
 * @param {object} summary `summarize()` 的结果。
 * @param {{stateDir: string, outDir: string, limit: number, dryRun: boolean}} meta 运行信息。
 * @returns {string} markdown。
 */
export function renderSummaryMarkdown(summary, meta) {
    const lines = [];
    lines.push('# 离线回放 A：空转 / 捕获判定差异');
    lines.push('');
    lines.push('> 生成方式：`node scripts/sentinel-replay.mjs' + (meta.limit > 0 ? ' --limit ' + meta.limit : '') + (meta.dryRun ? ' --dry-run' : '') + '`');
    lines.push('> 老目录（只读）：`' + meta.stateDir + '`');
    lines.push('');
    lines.push('## 一、条数');
    lines.push('');
    lines.push('| 项 | 数 |');
    lines.push('|---|---|');
    lines.push('| 重算过的 idle-audit 行 | ' + summary.checked + ' |');
    lines.push('| 其中老引擎当时被关掉（不参与比较） | ' + summary.skippedDisabled + ' |');
    lines.push('| 唯一挂起 mark（route-gate） | ' + summary.armed + ' |');
    lines.push('| ├ 已结算 | ' + summary.settled + ' |');
    lines.push('| └ 未结算（挂着） | ' + summary.unsettled + ' |');
    lines.push('| 被新挂起顶替（superseded） | ' + summary.superseded + ' |');
    lines.push('| **差异总条数** | **' + summary.totalDiffs + '** |');
    lines.push('| ├ 空转判定差异 | ' + summary.idleDiffs + ' |');
    lines.push('| └ 捕获挂起/结算差异 | ' + summary.routeDiffs + ' |');
    lines.push('');
    lines.push('## 二、可解释比例');
    lines.push('');
    lines.push('**' + summary.explainable + ' / ' + summary.totalDiffs + ' = '
        + (summary.explainableRatio * 100).toFixed(2) + '%**');
    lines.push('');
    lines.push('分母是「差异总条数」，分子是「能归入明确原因、且不是数据不足」的条数。');
    lines.push('');
    lines.push('| 原因分类 | 条数 | 含义 |');
    lines.push('|---|---|---|');
    const meaning = {
        'continuation-evidence': '挂起之后有推进（续作证据）—— 老口径要求回写结算才算处理，新口径认推进',
        'data-insufficient': '长窗没满（证据不够）—— **不是判定错，别当结论**',
        'waiting-misread': '新判定看清「在等团队」，老判定当空转 —— 老误报',
        'new-stricter': '长窗满了且燃烧率过阈值（迟滞档阈值 0.3）—— 真差异，要人工看',
        'new-laxer': '老判空转、新没判 —— 新口径放过了，要人工看',
        terminal: '新判定认出完成收尾（与空转严格区分）',
        'old-disabled': '老引擎当时关着',
        other: '其它',
    };
    for (const [key, count] of Object.entries(summary.byExplain)) {
        lines.push('| `' + key + '` | ' + count + ' | ' + (meaning[key] ?? '') + ' |');
    }
    lines.push('');
    lines.push('### 差异的「推进证据强度」');
    lines.push('');
    if (summary.progressEvidence && Object.keys(summary.progressEvidence).length > 0) {
        lines.push('| 还原方式 | 条数 | 强度 |');
        lines.push('|---|---|---|');
        const strength = {
            'counter+milestone': '强（用了老引擎自己的 `noProgressRounds` 计数器）',
            'milestone-only': '**弱**（那几行没有计数器字段，只能靠 done 数变化）',
        };
        for (const [key, count] of Object.entries(summary.progressEvidence)) {
            lines.push('| `' + key + '` | ' + count + ' | ' + (strength[key] ?? '') + ' |');
        }
        lines.push('');
        lines.push('> `milestone-only` 的那些来自**早期版本**的审计行（那时还没有 `noProgressRounds` 字段）。');
        lines.push('> 它们的「没推进」可能被高估 ⇒ 人工看差异时先看这一列。');
    } else {
        lines.push('（没有差异）');
    }
    lines.push('');
    lines.push('## 三、只读证明（跑前跑后 sha256）');
    lines.push('');
    const ro = summary.readOnly;
    if (ro) {
        lines.push('- 受保护文件数：**' + (ro.same.length + ro.appendOnly.length + ro.modified.length) + '**');
        lines.push('- 完全没变：' + ro.same.length);
        lines.push('- 只变长、旧前缀逐字节不变（宿主自己在尾部追加，不是我们写的）：' + ro.appendOnly.length);
        lines.push('- **内容被改写：' + ro.modified.length + '**');
        lines.push('');
        lines.push('判定口径：整文件 sha256 相同 ⇒ 没动过；变长且旧前缀 sha256 不变 ⇒ 宿主追加；变短或前缀变了 ⇒ 改写（违规）。');
        lines.push('');
        if (ro.appendOnly.length > 0) {
            lines.push('> 为什么会有「只变长」：桌面实例一直在跑，它自己会往 `idle-audit.jsonl` 追加新判定。');
            lines.push('> 本脚本只读；这条口径把「宿主追加」与「我们改写」分开，比单纯比哈希更严。');
            lines.push('');
            lines.push('<details><summary>只追加的文件（前 10 个）</summary>');
            lines.push('');
            for (const file of ro.appendOnly.slice(0, 10)) lines.push('- `' + path.basename(file) + '`');
            lines.push('');
            lines.push('</details>');
            lines.push('');
        }
        if (ro.modified.length > 0) {
            lines.push('### ❌ 内容被改写的文件');
            lines.push('');
            for (const file of ro.modified) lines.push('- `' + file + '`');
            lines.push('');
        }
        lines.push('- 结论：**' + (ro.ok ? '✅ 只读守住（没有任何内容被改写）' : '❌ 有文件被改写，本次结果不可信') + '**');
    } else {
        lines.push('（本次是 --dry-run，没有做跑后快照）');
    }
    lines.push('');
    lines.push('## 四、口径与局限（**读差异清单前必看**）');
    lines.push('');
    lines.push('1. **回放拿不到工具调用、正文，也不知道每轮有没有用户输入。**');
    lines.push('   idle-audit 每行只带老判定自己的中间量，所以「推进」只能靠两条间接证据还原：');
    lines.push('   `noProgressRounds` 变小、或 done 的里程碑变多。');
    lines.push('   回放因此**主动关掉**了「连续自说自话」这条判据（拿不到 `userInput` 就不猜）；');
    lines.push('   层3 的另外三条（同一观察 / 同一报错 / 乒乓）因为 `calls`/`results` 为空也天然命不中。');
    lines.push('   ⇒ 回放里真正在判的是**层4（双窗燃烧率）**，以及层1/层2 需要的里程碑状态。');
    lines.push('2. 「新判 idle / 老判 not-idle」的差异里，**长窗没满**的那些归 `data-insufficient`');
    lines.push('   （证据不够），**不进可解释比例的分子** —— 我们不把「自己看不清」算成「新判定对」。');
    lines.push('3. `waiting-misread` 与 `continuation-evidence` 这两类才是真正有价值的差异：');
    lines.push('   前者说明老口径把「等团队」误判成空转，后者说明老口径把「后续已推进」仍当成没处理。');
    lines.push('4. **本脚本不写老目录**（只读守卫在跑前跑后各比一次 sha256），输出只落 `' + meta.outDir + '`。');
    lines.push('5. 会话日志（`~/.dsh/sessions`，实测 4.6GB）**默认不读**：回放要的证据已经全在审计行里，');
    lines.push('   读它既慢又对哈希证明没有增益。需要时可显式 `--sessions-dir`，但本脚本不拿它当判据。');
    lines.push('');
    return lines.join('\n');
}

// ════════════════════════════════════════════════════════════════════════════
// 主流程
// ════════════════════════════════════════════════════════════════════════════

/**
 * 跑一次回放。
 *
 * @param {string[]} argv 命令行参数。
 * @returns {{exitCode: number, summary: object|null, wrote: string[], readOnly: object|null}} 结果。
 */
export function runReplay(argv = []) {
    const cfg = parseArgs(argv);
    if (cfg.help) {
        console.log('用法：node scripts/sentinel-replay.mjs [--limit N] [--dry-run] [--state-dir DIR] [--out-dir DIR]');
        return { exitCode: 0, summary: null, wrote: [], readOnly: null };
    }
    if (cfg.stateDir === '') throw new Error('--state-dir 不能是空串');

    const guarded = listGuardedFiles(cfg.stateDir);
    const before = snapshotFiles(guarded);

    const idleFile = path.join(cfg.stateDir, 'idle-audit.jsonl');
    const routeFile = path.join(cfg.stateDir, 'route-gate.jsonl');
    const { records: idleRecords, badLines: idleBad } = readJsonl(idleFile);
    const { records: routeRecords, badLines: routeBad } = readJsonl(routeFile);

    const idleResult = replayIdleAudit(idleRecords, { limit: cfg.limit });
    const routeResult = replayRouteGate(routeRecords, idleRecords, { limit: cfg.limit });
    const idleDiffs = idleResult.diffs;
    const routeDiffs = routeResult.diffs;

    // 只读守卫：跑后快照（`--dry-run` 也做 —— 证明「连只看也没写」更有说服力）
    const after = snapshotFiles(guarded);
    const readOnly = compareSnapshots(before, after);

    const summary = summarize({ idleDiffs, routeDiffs, idleResult, routeResult, readOnly });
    summary.badLines = idleBad + routeBad;
    summary.idleRows = idleRecords.length;
    summary.routeRows = routeRecords.length;

    const wrote = [];
    if (!cfg.dryRun) {
        fs.mkdirSync(cfg.outDir, { recursive: true });
        const diffFile = path.join(cfg.outDir, 'diff.jsonl');
        const stream = [...idleDiffs, ...routeDiffs].map((one) => JSON.stringify(one)).join('\n');
        fs.writeFileSync(diffFile, stream === '' ? '' : stream + '\n', 'utf8');
        wrote.push(diffFile);
        const summaryFile = path.join(cfg.outDir, 'summary.md');
        fs.writeFileSync(summaryFile, renderSummaryMarkdown(summary, cfg), 'utf8');
        wrote.push(summaryFile);
    } else {
        // dry-run 也要能看见读数（不落盘）
        console.log(renderSummaryMarkdown(summary, cfg));
    }

    return { exitCode: readOnly.ok ? 0 : 3, summary, wrote, readOnly };
}

/** 是不是「被直接执行」（被测试 import 时不跑主流程）。 */
const SELF_PATH = fileURLToPath(import.meta.url);
const invokedDirectly = process.argv[1] !== undefined
    && path.resolve(process.argv[1]) === path.resolve(SELF_PATH);

if (invokedDirectly) {
    try {
        const result = runReplay(process.argv.slice(2));
        if (result.exitCode !== 0) {
            console.error('❌ 只读守卫失败：老目录里有文件内容被改写，本次结果不可信。');
            process.exit(result.exitCode);
        }
        if (result.summary && result.summary.idleRows === 0) {
            console.error('⚠ 没读到 idle-audit.jsonl（老目录里没有这个文件？）—— 换 --state-dir 试试。');
        }
        process.exit(0);
    } catch (err) {
        console.error('回放失败：' + String(err?.message ?? err));
        process.exit(4);
    }
}
