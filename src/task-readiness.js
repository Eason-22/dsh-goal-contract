/**
 * 任务联动「已达标·待确认」—— **只读纯模块**（需求见 docs/requirements-reminder-bc-20261226.md §4 / §5.1）。
 *
 * ★ 它只做一件事：读当前工作区 `.agent-teams/<teamId>/team.json`（只读），把 AgentTeams 任务的通过记录
 *   映射到仍未勾 / 未豁免的里程碑 / 验收条目上，产出「已达标·待确认 / 待完成 / 被阻止」与证据线索。
 *   · 只读：不写盘、不写账本、不调用 goal_milestone(accept)、不改勾选态 / 计数；
 *   · 不改判定：ready 只是展示标签，验收仍走既有判据（机器 checks / 验收员 / 用户确认）；
 *   · 坏输入 / 无团队 / 坏 JSON / 超长 / 缺字段一律降级为空结果，绝不抛错；
 *   · 除 readCaptainTeam 做只读 fs 外全部纯函数；所有返回对象 JSON-safe；
 *   · 只 import ./rules.js 与 ./ledger.js 的纯函数（不 import index / state-route / tools / milestone-reminder）。
 *
 * @module dsh-goal-contract/task-readiness
 */

import fs from 'node:fs';
import path from 'node:path';

import { contractMilestones } from './rules.js';
import {
    completionRequestOf,
    reduceAcceptanceState,
    reduceGoalState,
    waitingHumanOf,
} from './ledger.js';

// ── 常量（冻结值，见契约 §5.1.1）────────────────────────────────────────────

export const TASK_READINESS_STATE_DIR = '.agent-teams';
export const TASK_READINESS_TEAM_FILE = 'team.json';
export const TASK_READINESS_VERSION = 1;
export const TASK_READINESS_LABEL = '已达标·待确认';
export const TASK_READINESS_NOTICE_HEADLINE = '【已达标·待确认】';
export const TASK_READINESS_STATUSES = Object.freeze([
    'ready', 'pending', 'blocked', 'unbound', 'inactive', 'no-team', 'degraded', 'unavailable',
]);
export const TASK_READINESS_ITEM_STATES = Object.freeze(['ready', 'pending', 'blocked']);
export const QUALITY_TASK_KINDS = Object.freeze(['requirements', 'review', 'verification']);
export const TASK_READINESS_MAX_TEAM_FILES = 200;
export const TASK_READINESS_MAX_TEAM_BYTES = 4 * 1024 * 1024;
export const TASK_READINESS_MAX_ITEMS = 50;
export const TASK_READINESS_MAX_BOUND_TASKS = 20;
export const TASK_READINESS_MAX_ID_CHARS = 80;
export const TASK_READINESS_MAX_TITLE_CHARS = 120;
export const TASK_READINESS_MAX_SUBJECT_CHARS = 80;
export const TASK_READINESS_MAX_EXCERPT_CHARS = 160;
export const TASK_READINESS_MAX_NEXT_STEP_CHARS = 300;
export const TASK_READINESS_NOTICE_MAX_ITEMS = 3;
export const TASK_READINESS_NOTICE_MAX_CODEPOINTS = 600;

/**
 * 声明 / 建任务时的 coverageOf 绑定引导（逐字；`goal_lifecycle(action:"declare")` 成功回执引用它）。
 * 改一个字都要同步测试与契约 §4.5。
 */
export const TASK_BINDING_GUIDANCE_TEXT = '【任务绑定引导】如果用 AgentTeams 把里程碑分派给成员：在 agent_teams_create_task（或规划阶段的 agent_teams_edit_plan update_task）的 coverageOf 里填里程碑 id（如 "m1"）、验收键（如 "m1/a1"）或精确的里程碑标题/验收原文。绑定任务全部 completed 且质量任务（requirements / review / verification）verdict 为空或 pass 时，goal_milestone(action:"list") 与面板会显示「已达标·待确认」并给出证据线索；它不会自动勾选，验收仍按既有判据走 goal_milestone(action:"accept")。';

const EMPTY_STATUSES = Object.freeze(['unavailable', 'inactive', 'no-team', 'degraded', 'unbound']);
const ACTIVE_STATUSES = Object.freeze(['ready', 'pending', 'blocked', 'unbound']);
const TASK_OUTCOMES = Object.freeze(['passed', 'pending', 'blocked']);
const TASK_REASONS = Object.freeze(['', 'not-completed', 'task-failed', 'task-cancelled', 'verdict-not-pass']);
const EVIDENCE_FIELD_WHITELIST = Object.freeze(['output', 'acceptanceResults', 'commandsRun', 'changedPaths']);

// ── 字符串 / 数值小工具（全部码点安全、不抛错）───────────────────────────────

function codepointsOf(text) {
    return Array.from(String(text ?? '')).length;
}

/** 按 Unicode 码点截断（不切坏 surrogate pair）；超长时末尾加 `…` 并计入上限。 */
function clipText(value, maxCodepoints) {
    const text = typeof value === 'string' ? value : String(value ?? '');
    const max = Number.isFinite(Number(maxCodepoints)) ? Math.max(0, Math.floor(Number(maxCodepoints))) : 0;
    const points = Array.from(text);
    if (points.length <= max) return text;
    if (max <= 0) return '';
    if (max === 1) return '…';
    return `${points.slice(0, max - 1).join('')}…`;
}

/** 折叠空白（去首尾、内部连续空白 → 单个半角空格），仅用于展示与绑定比较的规范化前一步。 */
function collapseWhitespace(value) {
    return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

/** 绑定用的文本规范化：NFC + 去首尾空白 + 内部连续空白折叠为单个半角空格。 */
function normalizeBindingText(value) {
    if (typeof value !== 'string') return '';
    try {
        return value.normalize('NFC').replace(/\s+/gu, ' ').trim();
    } catch {
        // degrade: 极端字符串规范化失败 → 退回仅折叠空白
        return value.replace(/\s+/gu, ' ').trim();
    }
}

function toFiniteNonNegative(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function trimmedString(value, max = Infinity) {
    if (typeof value !== 'string') return '';
    const text = value.trim();
    return Number.isFinite(max) ? clipText(text, max) : text;
}

// ── 读盘（唯一非纯函数；只读、只读 team.json）────────────────────────────────

function emptyTeamRead(status, reason, readAt) {
    return {
        ok: false,
        status,
        reason,
        teamId: '',
        captainSessionId: '',
        createdAt: 0,
        team: null,
        scanned: 0,
        skipped: 0,
        readAt,
    };
}

/**
 * 只读当前工作区的 AgentTeams 团队：选 `captainSessionId === sessionId` 的有效团队中 `createdAt` 最大者。
 *
 * @param {{workspaceRoot?: string, sessionId?: string, stateDir?: string, now?: number}} [input]
 * @returns {{ok:boolean,status:'found'|'no-team'|'degraded',reason:string,teamId:string,captainSessionId:string,createdAt:number,team:object|null,scanned:number,skipped:number,readAt:number}}
 */
export function readCaptainTeam(input = {}) {
    const readAt = (() => {
        try {
            const source = input && typeof input === 'object' ? input : {};
            return typeof source.now === 'number' && Number.isFinite(source.now) && source.now >= 0 ? source.now : 0;
        } catch {
            // degrade: 读时间戳失败 → 0（仅诊断字段，不影响判定）
            return 0;
        }
    })();
    const { workspaceRoot, sessionId, stateDir = TASK_READINESS_STATE_DIR, now: _now } = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    void _now;
    try {
        const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (sid === '') return emptyTeamRead('degraded', 'invalid-input', readAt);
        if (typeof workspaceRoot !== 'string' || workspaceRoot.trim() === '') {
            return emptyTeamRead('degraded', 'invalid-input', readAt);
        }
        // 入参字符串本身坏 → invalid-input；给了但是不可用目录 → no-workspace
        if (typeof workspaceRoot !== 'string') return emptyTeamRead('degraded', 'invalid-input', readAt);
        let rootInfo = null;
        try {
            rootInfo = fs.statSync(workspaceRoot);
        } catch {
            // degrade: 工作区不存在/不可读 → 无工作区
            rootInfo = null;
        }
        if (!path.isAbsolute(workspaceRoot) || rootInfo === null || !rootInfo.isDirectory()) {
            return emptyTeamRead('degraded', 'no-workspace', readAt);
        }
        // ★ F2（t9 低危）：stateDir 固定工作区内的 `.agent-teams`（契约 §4.1）——
        //   不接受 `../..`、绝对路径或任意自定义目录；越界/非法值一律降级 invalid-input，绝不读工作区外。
        const stateRel = typeof stateDir === 'string' && stateDir.trim() !== '' ? stateDir.trim() : TASK_READINESS_STATE_DIR;
        if (stateRel !== TASK_READINESS_STATE_DIR) return emptyTeamRead('degraded', 'invalid-input', readAt);
        const stateRoot = path.join(workspaceRoot, stateRel);
        let stateInfo = null;
        try {
            stateInfo = fs.statSync(stateRoot);
        } catch {
            // degrade: `.agent-teams` 不存在 → 没有可读团队（不是错误）
            return emptyTeamRead('no-team', 'no-state-dir', readAt);
        }
        if (!stateInfo || !stateInfo.isDirectory()) return emptyTeamRead('no-team', 'no-state-dir', readAt);
        let dirEntries = null;
        try {
            dirEntries = fs.readdirSync(stateRoot, { withFileTypes: true });
        } catch {
            // degrade: 目录存在但读不了（权限 / IO 故障）→ 按读盘失败降级
            return emptyTeamRead('degraded', 'read-failed', readAt);
        }
        const candidates = (Array.isArray(dirEntries) ? dirEntries : [])
            .filter((entry) => entry && typeof entry === 'object'
                && typeof entry.isDirectory === 'function' && entry.isDirectory() === true
                && typeof entry.name === 'string'
                && entry.name !== ''
                && !entry.name.startsWith('.')
                && entry.name !== 'archive')
            .map((entry) => entry.name)
            .sort((a, b) => (a < b ? 1 : (a > b ? -1 : 0)))
            .slice(0, TASK_READINESS_MAX_TEAM_FILES);

        let scanned = 0;
        let skipped = 0;
        let validParsed = 0;
        let best = null;
        for (const teamId of candidates) {
            scanned += 1;
            const teamFile = path.join(stateRoot, teamId, TASK_READINESS_TEAM_FILE);
            let rawText = '';
            try {
                const info = fs.statSync(teamFile);
                if (!info.isFile() || !Number.isFinite(info.size) || info.size > TASK_READINESS_MAX_TEAM_BYTES) {
                    skipped += 1;
                    continue;
                }
                rawText = fs.readFileSync(teamFile, 'utf8');
            } catch {
                // degrade: 单个候选读不了 → 跳过，不影响其它候选
                skipped += 1;
                continue;
            }
            let parsed = null;
            try {
                parsed = JSON.parse(rawText);
            } catch {
                // degrade: 坏 JSON（含写入中的半截文件）→ 跳过该候选
                skipped += 1;
                continue;
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                skipped += 1;
                continue;
            }
            const captain = parsed.captainSessionId;
            if (typeof captain !== 'string') {
                skipped += 1;
                continue;
            }
            const createdRaw = parsed.createdAt;
            const createdOk = createdRaw === undefined || createdRaw === null
                || (typeof createdRaw === 'number' && Number.isFinite(createdRaw));
            if (!createdOk) {
                skipped += 1;
                continue;
            }
            const createdAt = typeof createdRaw === 'number' && Number.isFinite(createdRaw) ? createdRaw : 0;
            validParsed += 1;
            if (captain.trim() !== sid) continue;
            if (best === null
                || createdAt > best.createdAt
                || (createdAt === best.createdAt && teamId > best.teamId)) {
                best = { teamId, captainSessionId: captain, createdAt, team: parsed };
            }
        }
        if (best !== null) {
            return {
                ok: true,
                status: 'found',
                reason: '',
                teamId: best.teamId,
                captainSessionId: best.captainSessionId,
                createdAt: best.createdAt,
                team: best.team,
                scanned,
                skipped,
                readAt,
            };
        }
        if (candidates.length > 0 && validParsed === 0 && skipped > 0) {
            const degraded = emptyTeamRead('degraded', 'read-failed', readAt);
            degraded.scanned = scanned;
            degraded.skipped = skipped;
            return degraded;
        }
        const none = emptyTeamRead('no-team', 'no-matching-team', readAt);
        none.scanned = scanned;
        none.skipped = skipped;
        return none;
    } catch {
        // degrade: 任何意外都按降级返回，绝不抛错
        return emptyTeamRead('degraded', 'read-failed', readAt);
    }
}

// ── 未处理目标（契约顺序；里程碑节点 + 验收叶子）─────────────────────────────

function fallbackMilestoneId(owner, index) {
    const raw = typeof owner?.id === 'string' ? owner.id.trim() : '';
    return raw !== '' ? raw : `m${index + 1}`;
}

function fallbackAcceptanceId(entry, j) {
    const raw = typeof entry?.id === 'string' ? entry.id.trim() : '';
    return raw !== '' ? raw : `a${j + 1}`;
}

/**
 * 列出仍未勾 / 未豁免 / 未结案的「可绑定目标」：每个未处理的里程碑节点 + 每个未处理的验收叶子。
 * 顺序 = 契约顺序（父在前，子按验收条目顺序）。坏输入 → []。
 *
 * @param {any} contract
 * @param {any[]} entries
 * @returns {Array<{targetKey:string, kind:'milestone'|'acceptance', milestoneId:string, acceptanceId:string, title:string}>}
 */
export function listPendingReadinessTargets(contract, entries) {
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return [];
        const owners = contractMilestones(contract);
        if (!Array.isArray(owners) || owners.length === 0) return [];
        const list = Array.isArray(entries) ? entries : [];
        const state = reduceAcceptanceState(list, contract);
        const stateItems = Array.isArray(state?.items) ? state.items : [];
        const targets = [];
        owners.forEach((owner, index) => {
            const stateItem = stateItems[index];
            if (stateItem?.closed === true) return;
            if (!owner || typeof owner !== 'object') return;
            const milestoneId = fallbackMilestoneId(owner, index);
            const milestoneTitle = typeof owner.title === 'string' ? owner.title.trim() : '';
            const acceptance = Array.isArray(owner.acceptance) ? owner.acceptance : [];
            if (acceptance.length > 0) {
                if (stateItem?.checked === true) return;
                let hasUnfinishedLeaf = false;
                acceptance.forEach((entry, j) => {
                    if (!entry || typeof entry !== 'object') return;
                    const leaf = Array.isArray(stateItem?.milestones) ? stateItem.milestones[j] : null;
                    const checked = leaf?.checked === true;
                    const waived = entry.waived === true;
                    if (checked || waived) return;
                    hasUnfinishedLeaf = true;
                    const acceptanceId = fallbackAcceptanceId(entry, j);
                    const claim = typeof entry.claim === 'string'
                        ? entry.claim.trim()
                        : (typeof entry.title === 'string' ? entry.title.trim() : '');
                    targets.push({
                        targetKey: `${milestoneId}/${acceptanceId}`,
                        kind: 'acceptance',
                        milestoneId,
                        acceptanceId,
                        title: claim,
                    });
                });
                // 父里程碑节点本身：只要还有未勾未豁免的子叶，就仍可被 `m1` 级绑定覆盖。
                if (hasUnfinishedLeaf) {
                    targets.push({
                        targetKey: milestoneId,
                        kind: 'milestone',
                        milestoneId,
                        acceptanceId: '',
                        title: milestoneTitle,
                    });
                }
                return;
            }
            if (stateItem?.checked === true) return;
            targets.push({
                targetKey: milestoneId,
                kind: 'milestone',
                milestoneId,
                acceptanceId: '',
                title: milestoneTitle,
            });
        });
        // 父节点排在子叶前，便于阅读；验收叶子的相对顺序保持契约顺序。
        // 注：上面的 forEach 对每个 owner 先推子叶、后推父节点；这里稳定重排为「父在子前」。
        const milestoneTargets = targets.filter((one) => one.kind === 'milestone');
        const acceptanceTargets = targets.filter((one) => one.kind === 'acceptance');
        const ownerOrder = new Map();
        owners.forEach((owner, index) => ownerOrder.set(fallbackMilestoneId(owner, index), index));
        return [...milestoneTargets, ...acceptanceTargets]
            .map((one, order) => ({ one, order }))
            .sort((a, b) => {
                const ai = ownerOrder.get(a.one.milestoneId) ?? 0;
                const bi = ownerOrder.get(b.one.milestoneId) ?? 0;
                if (ai !== bi) return ai - bi;
                const aParent = a.one.kind === 'milestone' ? 0 : 1;
                const bParent = b.one.kind === 'milestone' ? 0 : 1;
                if (aParent !== bParent) return aParent - bParent;
                return a.order - b.order;
            })
            .map(({ one }) => one);
    } catch {
        // degrade: 坏契约 / 坏账本 → 没有可绑定目标
        return [];
    }
}

// ── coverageOf 绑定 ──────────────────────────────────────────────────────────

function evaluateCoverage(task) {
    const idRaw = typeof task?.id === 'string' ? task.id.trim() : '';
    const kindRaw = typeof task?.kind === 'string' ? task.kind.trim() : '';
    const subjectRaw = typeof task?.subject === 'string' ? task.subject.trim() : '';
    const statusRaw = typeof task?.status === 'string' ? task.status.trim() : '';
    const verdictRaw = task?.verdict === undefined || task?.verdict === null
        ? ''
        : String(task.verdict).trim();
    let outcome = 'pending';
    let reason = 'not-completed';
    if (statusRaw === 'completed') {
        if (verdictRaw === '' || verdictRaw === 'pass') {
            outcome = 'passed';
            reason = '';
        } else {
            outcome = 'blocked';
            reason = 'verdict-not-pass';
        }
    } else if (statusRaw === 'failed') {
        outcome = 'blocked';
        reason = 'task-failed';
    } else if (statusRaw === 'cancelled') {
        outcome = 'blocked';
        reason = 'task-cancelled';
    }
    return {
        rawId: idRaw,
        rawSubject: subjectRaw,
        rawKind: kindRaw,
        rawStatus: statusRaw,
        rawVerdict: verdictRaw,
        outcome,
        reason,
    };
}

function buildBindingResolver(pendingTargets) {
    const byAcceptanceKey = new Map();
    const byMilestoneId = new Map();
    const byTitle = new Map();
    for (const target of pendingTargets) {
        if (target.kind === 'acceptance') byAcceptanceKey.set(target.targetKey, target);
        if (target.kind === 'milestone') byMilestoneId.set(target.targetKey, target);
        const norm = normalizeBindingText(target.title);
        if (norm === '') continue;
        const list = byTitle.get(norm);
        if (list) list.push(target);
        else byTitle.set(norm, [target]);
    }
    const resolve = (raw) => {
        if (typeof raw !== 'string') return null;
        const s = raw.trim();
        if (s === '') return null;
        // 1) 验收键 m1/a1（只认验收叶子；精确、区分大小写）
        const acceptanceHit = byAcceptanceKey.get(s);
        if (acceptanceHit) return acceptanceHit;
        // 2) 里程碑 id（只认里程碑节点；精确、区分大小写）
        const milestoneHit = byMilestoneId.get(s);
        if (milestoneHit) return milestoneHit;
        // 3) 精确里程碑标题 / 验收原文（规范化后精确相等；歧义 → 不绑）
        const titleHit = byTitle.get(normalizeBindingText(s));
        if (titleHit && titleHit.length === 1) return titleHit[0];
        return null;
    };
    return resolve;
}

// ── 形状构造 / 归一化 ────────────────────────────────────────────────────────

/**
 * 规范空 TaskReadiness（降级 / 非活动 / 无绑定时的统一形状）。
 *
 * @param {string} [status]
 * @param {{teamId?: string, teamName?: string, teamCreatedAt?: number}} [meta]
 */
export function emptyTaskReadiness(status = 'unavailable', meta = {}) {
    let picked = typeof status === 'string' && EMPTY_STATUSES.includes(status) ? status : 'unavailable';
    try {
        const source = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
        const teamId = source.teamId;
        const teamName = source.teamName;
        const teamCreatedAt = source.teamCreatedAt;
        const created = typeof teamCreatedAt === 'number' && Number.isFinite(teamCreatedAt) ? teamCreatedAt : 0;
        return {
            version: TASK_READINESS_VERSION,
            status: picked,
            teamId: trimmedString(teamId, TASK_READINESS_MAX_ID_CHARS),
            teamName: trimmedString(teamName, 80),
            teamCreatedAt: created,
            generatedAt: 0,
            items: [],
            summary: { items: 0, ready: 0, pending: 0, blocked: 0 },
            readyKeys: [],
            degraded: picked === 'degraded' || picked === 'unavailable',
            truncated: false,
        };
    } catch {
        // degrade: 极端坏 meta → 退回最小空对象
        picked = 'unavailable';
        return {
            version: TASK_READINESS_VERSION,
            status: picked,
            teamId: '',
            teamName: '',
            teamCreatedAt: 0,
            generatedAt: 0,
            items: [],
            summary: { items: 0, ready: 0, pending: 0, blocked: 0 },
            readyKeys: [],
            degraded: true,
            truncated: false,
        };
    }
}

function deriveActiveStatus(items) {
    if (items.length === 0) return 'unbound';
    if (items.some((one) => one.state === 'blocked')) return 'blocked';
    if (items.some((one) => one.state === 'ready')) return 'ready';
    return 'pending';
}

function summaryOf(items) {
    return {
        items: items.length,
        ready: items.filter((one) => one.state === 'ready').length,
        pending: items.filter((one) => one.state === 'pending').length,
        blocked: items.filter((one) => one.state === 'blocked').length,
    };
}

function fieldsPresentIn(rawTask) {
    const out = [];
    for (const field of EVIDENCE_FIELD_WHITELIST) {
        const value = rawTask?.[field];
        if (typeof value === 'string') {
            if (value.trim() !== '') out.push(field);
        } else if (Array.isArray(value)) {
            if (value.length > 0) out.push(field);
        } else if (value !== undefined && value !== null) {
            out.push(field);
        }
    }
    return out;
}

function sanitizeTask(raw, idMax = TASK_READINESS_MAX_ID_CHARS) {
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const id = trimmedString(raw.id, idMax);
        if (id === '') return null;
        const outcome = TASK_OUTCOMES.includes(raw.outcome) ? raw.outcome : 'pending';
        let reason = TASK_REASONS.includes(raw.reason) ? raw.reason : '';
        if (outcome === 'passed') reason = '';
        else if (reason === '') reason = outcome === 'blocked' ? 'task-failed' : 'not-completed';
        return {
            id,
            subject: typeof raw.subject === 'string' ? clipText(raw.subject.trim(), TASK_READINESS_MAX_SUBJECT_CHARS) : '',
            kind: typeof raw.kind === 'string' ? clipText(raw.kind.trim(), 40) : '',
            quality: raw.quality === true,
            status: typeof raw.status === 'string' ? clipText(raw.status.trim(), 40) : '',
            verdict: typeof raw.verdict === 'string' ? clipText(raw.verdict.trim(), 40) : '',
            outcome,
            reason,
        };
    } catch {
        // degrade: 单条坏任务项 → 丢弃
        return null;
    }
}

function sanitizeHint(raw, teamId, idMax = TASK_READINESS_MAX_ID_CHARS) {
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const taskId = trimmedString(raw.taskId, idMax);
        if (taskId === '') return null;
        const tid = trimmedString(raw.teamId, TASK_READINESS_MAX_ID_CHARS) || teamId || '';
        const fieldsRaw = Array.isArray(raw.fields) ? raw.fields : [];
        const fields = EVIDENCE_FIELD_WHITELIST.filter((field) => fieldsRaw.includes(field));
        return {
            kind: 'team-task',
            teamId: tid,
            path: typeof raw.path === 'string' && raw.path.trim() !== ''
                ? clipText(raw.path.trim(), 200)
                : `.agent-teams/${tid}/${TASK_READINESS_TEAM_FILE}`,
            pointer: typeof raw.pointer === 'string' && raw.pointer.trim() !== ''
                ? clipText(raw.pointer.trim(), 120)
                : `tasks[id=${taskId}]`,
            taskId,
            taskKind: typeof raw.taskKind === 'string' ? clipText(raw.taskKind.trim(), 40) : '',
            subject: typeof raw.subject === 'string' ? clipText(raw.subject.trim(), TASK_READINESS_MAX_SUBJECT_CHARS) : '',
            status: typeof raw.status === 'string' ? clipText(raw.status.trim(), 40) : 'completed',
            verdict: typeof raw.verdict === 'string' ? clipText(raw.verdict.trim(), 40) : '',
            outputExcerpt: typeof raw.outputExcerpt === 'string'
                ? clipText(raw.outputExcerpt.replace(/\s+/gu, ' ').trim(), TASK_READINESS_MAX_EXCERPT_CHARS)
                : '',
            fields,
        };
    } catch {
        // degrade: 单条坏线索 → 丢弃
        return null;
    }
}

/**
 * 把任意值归一成规范、JSON-safe 的 TaskReadiness（幂等；坏值 → 空 `unavailable`；永不抛错）。
 *
 * @param {any} raw
 * @returns {object}
 */
export function normalizeTaskReadinessPayload(raw) {
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyTaskReadiness('unavailable');
        const teamId = trimmedString(raw.teamId, TASK_READINESS_MAX_ID_CHARS);
        const teamName = trimmedString(raw.teamName, 80);
        const teamCreatedAt = typeof raw.teamCreatedAt === 'number' && Number.isFinite(raw.teamCreatedAt)
            ? raw.teamCreatedAt
            : 0;
        const generatedAt = typeof raw.generatedAt === 'number' && Number.isFinite(raw.generatedAt) && raw.generatedAt >= 0
            ? raw.generatedAt
            : 0;
        let truncated = raw.truncated === true;
        const rawItems = Array.isArray(raw.items) ? raw.items : [];
        if (rawItems.length > TASK_READINESS_MAX_ITEMS) truncated = true;
        const items = [];
        for (const rawItem of rawItems) {
            if (items.length >= TASK_READINESS_MAX_ITEMS) break;
            if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
            const targetKey = trimmedString(rawItem.targetKey, TASK_READINESS_MAX_ID_CHARS * 2 + 8);
            if (targetKey === '') continue;
            if (!TASK_READINESS_ITEM_STATES.includes(rawItem.state)) continue;
            const milestoneId = trimmedString(rawItem.milestoneId, TASK_READINESS_MAX_ID_CHARS);
            if (milestoneId === '') continue;
            const acceptanceId = trimmedString(rawItem.acceptanceId, TASK_READINESS_MAX_ID_CHARS);
            const kind = rawItem.kind === 'acceptance' ? 'acceptance' : 'milestone';
            const state = rawItem.state;
            // ★ 父节点口径：nodeOnly / pendingChildKeys 只对里程碑节点有意义；验收叶子强制 false / []。
            const rawChildKeys = kind === 'milestone' && Array.isArray(rawItem.pendingChildKeys) ? rawItem.pendingChildKeys : [];
            if (rawChildKeys.length > TASK_READINESS_MAX_BOUND_TASKS) truncated = true;
            const pendingChildKeys = [];
            for (const one of rawChildKeys) {
                if (pendingChildKeys.length >= TASK_READINESS_MAX_BOUND_TASKS) break;
                if (typeof one !== 'string') continue;
                const key = clipText(one.trim(), TASK_READINESS_MAX_ID_CHARS * 2 + 8);
                if (key === '' || pendingChildKeys.includes(key)) continue;
                pendingChildKeys.push(key);
            }
            const nodeOnly = kind === 'milestone' && (rawItem.nodeOnly === true || pendingChildKeys.length > 0);
            const rawTasks = Array.isArray(rawItem.tasks) ? rawItem.tasks : [];
            if (rawTasks.length > TASK_READINESS_MAX_BOUND_TASKS) truncated = true;
            const tasks = [];
            for (const one of rawTasks) {
                if (tasks.length >= TASK_READINESS_MAX_BOUND_TASKS) break;
                const clean = sanitizeTask(one);
                if (clean) tasks.push(clean);
            }
            let evidenceHints = [];
            if (state === 'ready') {
                const rawHints = Array.isArray(rawItem.evidenceHints) ? rawItem.evidenceHints : [];
                if (rawHints.length > TASK_READINESS_MAX_BOUND_TASKS) truncated = true;
                for (const one of rawHints) {
                    if (evidenceHints.length >= TASK_READINESS_MAX_BOUND_TASKS) break;
                    const clean = sanitizeHint(one, teamId);
                    if (clean) evidenceHints.push(clean);
                }
            }
            items.push({
                targetKey,
                kind,
                milestoneId,
                acceptanceId,
                nodeOnly,
                pendingChildKeys,
                title: typeof rawItem.title === 'string'
                    ? clipText(rawItem.title.trim(), TASK_READINESS_MAX_TITLE_CHARS)
                    : '',
                state,
                // 父节点（nodeOnly）即使 ready 也不给完整达标标签：它只代表节点自身绑定通过，未勾子项仍未勾。
                label: state === 'ready' && !nodeOnly ? TASK_READINESS_LABEL : '',
                tasks,
                evidenceHints,
                nextStep: typeof rawItem.nextStep === 'string'
                    ? clipText(rawItem.nextStep.trim(), TASK_READINESS_MAX_NEXT_STEP_CHARS)
                    : '',
            });
        }
        let status = TASK_READINESS_STATUSES.includes(raw.status) ? raw.status : 'unavailable';
        if (ACTIVE_STATUSES.includes(status)) {
            status = deriveActiveStatus(items);
        } else if (items.length > 0) {
            // 非活动 / 降级状态不得携带任何 ready 项（不显示「已达标·待确认」）
            items.length = 0;
        }
        const degraded = raw.degraded === true || status === 'degraded' || status === 'unavailable';
        return {
            version: TASK_READINESS_VERSION,
            status,
            teamId,
            teamName,
            teamCreatedAt,
            generatedAt,
            items,
            summary: summaryOf(items),
            readyKeys: items.filter((one) => one.state === 'ready').map((one) => one.targetKey),
            degraded,
            truncated,
        };
    } catch {
        // degrade: 坏载荷 → 空 unavailable
        return emptyTaskReadiness('unavailable');
    }
}

/**
 * 只保留指定里程碑下的任务联动项（工具 list 按 status / milestoneId 过滤后用）；不修改入参。
 *
 * @param {any} taskReadiness
 * @param {Iterable<string>|string[]} milestoneIds
 */
export function filterTaskReadinessByMilestoneIds(taskReadiness, milestoneIds) {
    try {
        const base = normalizeTaskReadinessPayload(taskReadiness);
        if (!ACTIVE_STATUSES.includes(base.status) || base.items.length === 0) return base;
        let ids = [];
        if (milestoneIds instanceof Set) ids = [...milestoneIds];
        else if (Array.isArray(milestoneIds)) ids = milestoneIds;
        const allowed = new Set(ids.map((one) => String(one ?? '').trim()).filter((one) => one !== ''));
        const items = base.items.filter((one) => allowed.has(one.milestoneId));
        const next = {
            ...base,
            items,
            summary: summaryOf(items),
            readyKeys: items.filter((one) => one.state === 'ready').map((one) => one.targetKey),
        };
        next.status = items.length === 0 ? 'unbound' : deriveActiveStatus(items);
        return normalizeTaskReadinessPayload(next);
    } catch {
        // degrade: 过滤失败 → 空 unavailable（宁可不显示，也不误报）
        return emptyTaskReadiness('unavailable');
    }
}

// ── 证据线索 / 下一步 ────────────────────────────────────────────────────────

/**
 * 父节点（m1 级绑定且其下仍有未勾验收子项）的 nextStep：绝不给整条里程碑 accept 模板，
 * 只说明节点绑定已通过、子项仍未勾，要求先逐条按既有判据验收子项。
 */
function nodeOnlyNextStep(target, childKeys) {
    try {
        const children = clipText(childKeys.join('、'), 80);
        // ★ t11-F3：父节点 canonical nextStep 不带「（已达标·待确认）」注记，也不引导 accept 整条父里程碑；
        //   只说明节点绑定任务已通过、未勾子验收仍要先逐条按既有判据验收。
        const text = `节点 ${target.milestoneId} 的绑定任务已通过；其下验收子项仍未勾（${children}）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。`;
        return clipText(text, TASK_READINESS_MAX_NEXT_STEP_CHARS);
    } catch {
        // degrade: 文案构造失败 → 空串（不抛）
        return '';
    }
}

function nextStepOf(target, state, passedTasks, teamId, taskIdsLabel) {
    try {
        const acceptLocator = target.kind === 'acceptance'
            ? `milestoneId:"${target.milestoneId}", acceptanceId:"${target.acceptanceId}"`
            : `milestoneId:"${target.milestoneId}"`;
        if (state === 'ready') {
            const ids = passedTasks.map((one) => one.id).join('、');
            const text = `用 goal_milestone(action:"accept", ${acceptLocator}, evidence:"<引用任务 ${ids} 的通过记录原文；见 .agent-teams/${teamId}/${TASK_READINESS_TEAM_FILE}>") 提交验收；仍按既有判据判定。`;
            return clipText(text, TASK_READINESS_MAX_NEXT_STEP_CHARS);
        }
        if (state === 'blocked') {
            const blockedIds = passedTasks.length === 0 ? taskIdsLabel : passedTasks.join('、');
            return clipText(`被阻止：绑定任务未通过或已失败（${blockedIds}）。`, TASK_READINESS_MAX_NEXT_STEP_CHARS);
        }
        return clipText(`尚未达标：等待绑定任务完成（${taskIdsLabel}）。`, TASK_READINESS_MAX_NEXT_STEP_CHARS);
    } catch {
        // degrade: 文案构造失败 → 空串（不抛）
        return '';
    }
}

// ── 核心判定 ─────────────────────────────────────────────────────────────────

/**
 * 由契约 + 账本 + 团队读数算出任务联动结果。永不抛错，返回规范化 JSON-safe 对象。
 *
 * @param {{contract?: any, entries?: any[], teamRead?: any, now?: number}} [input]
 */
export function computeTaskReadiness(input = {}) {
    const { contract, entries, teamRead = null, now = Date.now() } = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
            return emptyTaskReadiness('inactive');
        }
        const list = Array.isArray(entries) ? entries : [];
        if (!Array.isArray(entries)) return emptyTaskReadiness('inactive');
        const goal = reduceGoalState(list);
        if (goal?.state !== 'active' || goal?.started !== true) return emptyTaskReadiness('inactive');
        if (completionRequestOf(list)?.pending === true) return emptyTaskReadiness('inactive');
        if (waitingHumanOf(list)?.waiting === true) return emptyTaskReadiness('inactive');
        const pendingTargets = listPendingReadinessTargets(contract, list);
        if (pendingTargets.length === 0) return emptyTaskReadiness('inactive');

        if (!teamRead || typeof teamRead !== 'object' || Array.isArray(teamRead)) {
            return emptyTaskReadiness('unavailable');
        }
        if (teamRead.status === 'no-team') return emptyTaskReadiness('no-team');
        if (teamRead.status === 'degraded') return emptyTaskReadiness('degraded');
        if (teamRead.status !== 'found' || !teamRead.team || typeof teamRead.team !== 'object' || Array.isArray(teamRead.team)) {
            return emptyTaskReadiness('unavailable');
        }

        const team = teamRead.team;
        const teamId = trimmedString(teamRead.teamId, TASK_READINESS_MAX_ID_CHARS)
            || trimmedString(team.id, TASK_READINESS_MAX_ID_CHARS);
        if (teamId === '') return emptyTaskReadiness('unavailable');
        const teamName = typeof team.name === 'string' ? clipText(team.name.trim(), 80) : '';
        const teamCreatedAt = typeof teamRead.createdAt === 'number' && Number.isFinite(teamRead.createdAt)
            ? teamRead.createdAt
            : (typeof team.createdAt === 'number' && Number.isFinite(team.createdAt) ? team.createdAt : 0);
        const generatedAt = typeof now === 'number' && Number.isFinite(now) && now >= 0 ? now : 0;

        const rawTasks = Array.isArray(team.tasks) ? team.tasks : [];
        const resolve = buildBindingResolver(pendingTargets);
        // targetKey → Map(taskId → { evaluated, rawTask })
        const bindings = new Map();
        for (const rawTask of rawTasks) {
            if (!rawTask || typeof rawTask !== 'object' || Array.isArray(rawTask)) continue;
            const evaluated = evaluateCoverage(rawTask);
            if (evaluated.rawId === '') continue;
            const coverage = Array.isArray(rawTask.coverageOf) ? rawTask.coverageOf : [];
            const hitKeys = new Set();
            for (const raw of coverage) {
                const target = resolve(raw);
                if (target) hitKeys.add(target.targetKey);
            }
            for (const key of hitKeys) {
                let bucket = bindings.get(key);
                if (!bucket) {
                    bucket = new Map();
                    bindings.set(key, bucket);
                }
                if (!bucket.has(evaluated.rawId)) bucket.set(evaluated.rawId, { evaluated, rawTask });
            }
        }

        let truncated = false;
        const provisional = [];
        // 每个里程碑节点下仍未勾 / 未豁免的验收子键（契约顺序）—— 父节点绑定只代表节点自身，不代表这些子项。
        const pendingChildrenByMilestone = new Map();
        for (const target of pendingTargets) {
            if (target.kind !== 'acceptance') continue;
            const list = pendingChildrenByMilestone.get(target.milestoneId);
            if (list) list.push(target.targetKey);
            else pendingChildrenByMilestone.set(target.milestoneId, [target.targetKey]);
        }
        for (const target of pendingTargets) {
            const bucket = bindings.get(target.targetKey);
            if (!bucket || bucket.size === 0) continue;
            const bound = [...bucket.values()];
            if (bound.length > TASK_READINESS_MAX_BOUND_TASKS) truncated = true;
            const hasBlocked = bound.some((one) => one.evaluated.outcome === 'blocked');
            const hasPending = bound.some((one) => one.evaluated.outcome === 'pending');
            const state = hasBlocked ? 'blocked' : (hasPending ? 'pending' : 'ready');
            // ★ 父节点口径（t3/t4/t6 唯一）：带未勾验收子项的里程碑节点，m1 级绑定只覆盖节点自身。
            const childKeysRaw = target.kind === 'milestone'
                ? (pendingChildrenByMilestone.get(target.milestoneId) ?? [])
                : [];
            const nodeOnly = target.kind === 'milestone' && childKeysRaw.length > 0;
            const pendingChildKeys = childKeysRaw
                .slice(0, TASK_READINESS_MAX_BOUND_TASKS)
                .map((key) => clipText(key, TASK_READINESS_MAX_ID_CHARS * 2 + 8));
            if (childKeysRaw.length > TASK_READINESS_MAX_BOUND_TASKS) truncated = true;
            const payloadTasks = bound.slice(0, TASK_READINESS_MAX_BOUND_TASKS).map(({ evaluated }) => ({
                id: clipText(evaluated.rawId, TASK_READINESS_MAX_ID_CHARS),
                subject: clipText(evaluated.rawSubject, TASK_READINESS_MAX_SUBJECT_CHARS),
                kind: clipText(evaluated.rawKind, 40),
                quality: QUALITY_TASK_KINDS.includes(evaluated.rawKind),
                status: clipText(evaluated.rawStatus, 40),
                verdict: clipText(evaluated.rawVerdict, 40),
                outcome: evaluated.outcome,
                reason: evaluated.reason,
            }));
            const evidenceHints = state === 'ready'
                ? bound.slice(0, TASK_READINESS_MAX_BOUND_TASKS).map(({ evaluated, rawTask }) => {
                    const displayId = clipText(evaluated.rawId, TASK_READINESS_MAX_ID_CHARS);
                    const outputText = typeof rawTask?.output === 'string'
                        ? clipText(rawTask.output.replace(/\s+/gu, ' ').trim(), TASK_READINESS_MAX_EXCERPT_CHARS)
                        : '';
                    return {
                        kind: 'team-task',
                        teamId,
                        path: `.agent-teams/${teamId}/${TASK_READINESS_TEAM_FILE}`,
                        pointer: `tasks[id=${displayId}]`,
                        taskId: displayId,
                        taskKind: clipText(evaluated.rawKind, 40),
                        subject: clipText(evaluated.rawSubject, TASK_READINESS_MAX_SUBJECT_CHARS),
                        status: 'completed',
                        verdict: evaluated.rawVerdict === 'pass' ? 'pass' : '',
                        outputExcerpt: outputText,
                        fields: fieldsPresentIn(rawTask),
                    };
                })
                : [];
            const passedIds = [];
            const allIds = [];
            for (const { evaluated } of bound) {
                const displayId = clipText(evaluated.rawId, TASK_READINESS_MAX_ID_CHARS);
                allIds.push(displayId);
                if (evaluated.outcome === 'passed') passedIds.push(displayId);
            }
            const blockedIds = [];
            for (const { evaluated } of bound) {
                if (evaluated.outcome === 'blocked') blockedIds.push(clipText(evaluated.rawId, TASK_READINESS_MAX_ID_CHARS));
            }
            let nextStep = '';
            if (state === 'ready' && nodeOnly) nextStep = nodeOnlyNextStep(target, childKeysRaw);
            else if (state === 'ready') nextStep = nextStepOf(target, 'ready', passedIds.map((id) => ({ id })), teamId, '');
            else if (state === 'blocked') nextStep = nextStepOf(target, 'blocked', blockedIds, teamId, allIds.join('、'));
            else nextStep = nextStepOf(target, 'pending', [], teamId, allIds.join('、'));
            provisional.push({
                targetKey: target.targetKey,
                kind: target.kind,
                milestoneId: clipText(target.milestoneId, TASK_READINESS_MAX_ID_CHARS),
                acceptanceId: clipText(target.acceptanceId, TASK_READINESS_MAX_ID_CHARS),
                nodeOnly,
                pendingChildKeys,
                title: clipText(target.title, TASK_READINESS_MAX_TITLE_CHARS),
                state,
                // 父节点带未勾子项时不给完整达标标签（只代表节点绑定通过，不代表整个里程碑/子项已达标）
                label: state === 'ready' && !nodeOnly ? TASK_READINESS_LABEL : '',
                tasks: payloadTasks,
                evidenceHints,
                nextStep,
            });
        }

        if (provisional.length === 0) {
            const none = emptyTaskReadiness('unbound', { teamId, teamName, teamCreatedAt });
            none.generatedAt = generatedAt;
            return none;
        }
        if (provisional.length > TASK_READINESS_MAX_ITEMS) truncated = true;
        const items = provisional.slice(0, TASK_READINESS_MAX_ITEMS);
        const status = deriveActiveStatus(items);
        return normalizeTaskReadinessPayload({
            version: TASK_READINESS_VERSION,
            status,
            teamId,
            teamName,
            teamCreatedAt,
            generatedAt,
            items,
            summary: summaryOf(items),
            readyKeys: items.filter((one) => one.state === 'ready').map((one) => one.targetKey),
            degraded: false,
            truncated,
        });
    } catch {
        // degrade: 任何意外 → 空 unavailable（不抛错、不影响调用方）
        return emptyTaskReadiness('unavailable');
    }
}

// ── 提醒文本（就绪）──────────────────────────────────────────────────────────

function taskIdsForNotice(item) {
    const tasks = Array.isArray(item?.tasks) ? item.tasks : [];
    const passed = tasks.filter((one) => one && one.outcome === 'passed' && typeof one.id === 'string' && one.id.trim() !== '');
    const picked = passed.length > 0 ? passed : tasks.filter((one) => one && typeof one.id === 'string' && one.id.trim() !== '');
    const ids = [];
    for (const one of picked) {
        const id = one.id.trim();
        if (!ids.includes(id)) ids.push(id);
    }
    return ids;
}

/**
 * 就绪提醒正文（≤600 码点；无 ready 项 → ''）。
 *
 * ★ 父子节点口径（t3/t4/t6 唯一）：
 *   · 父节点（`nodeOnly: true` / 带 `pendingChildKeys`，即 m1 级绑定命中仍有未勾验收子项的里程碑节点）：
 *     只写「节点 m1 绑定任务已通过（已达标·待确认）；仅指该节点，其下未勾验收子项 m1/a1、m1/a3 仍未勾」，
 *     绝不说整个里程碑 / 其子验收已达标，也不给整条 accept 模板；
 *   · 验收叶子 / 无子项的独立里程碑：仍点名条目原文与通过任务；
 *   · 可选 `pendingItems`（未勾项清单，如 collectPendingMilestoneItems 的输出）：给出未勾总数 N，
 *     说明未勾项仍未勾、不会自动勾选。
 *
 * @param {{teamId?: string, items?: any[], pendingItems?: any[]}} [input]
 * @param {{maxItems?: number}} [options]
 * @returns {string}
 */
export function buildTaskReadinessNotice(input = {}, options = {}) {
    try {
        const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const teamId = safeInput.teamId;
        const items = safeInput.items;
        const maxItems = safeOptions.maxItems === undefined ? TASK_READINESS_NOTICE_MAX_ITEMS : safeOptions.maxItems;
        const source = Array.isArray(items) ? items : [];
        const ready = source.filter((one) => one && typeof one === 'object'
            && one.state === 'ready'
            && typeof one.targetKey === 'string' && one.targetKey.trim() !== '');
        if (ready.length === 0) return '';
        // 可选未勾清单：只取 key（对象 {key} 或字符串）；给未勾总数 N，不改写任何项的勾选态。
        const rawPending = Array.isArray(safeInput.pendingItems) ? safeInput.pendingItems : [];
        const pendingKeys = [];
        for (const one of rawPending) {
            const key = typeof one === 'string' ? one.trim() : (one && typeof one === 'object' && typeof one.key === 'string' ? one.key.trim() : '');
            if (key === '' || pendingKeys.includes(key)) continue;
            pendingKeys.push(key);
        }
        const pendingCount = pendingKeys.length;
        let limit = Number.isFinite(Number(maxItems)) ? Math.floor(Number(maxItems)) : TASK_READINESS_NOTICE_MAX_ITEMS;
        limit = Math.min(TASK_READINESS_NOTICE_MAX_ITEMS, Math.max(1, limit));
        const selected = ready.slice(0, limit);
        const remaining = ready.length - selected.length;
        const team = typeof teamId === 'string' ? teamId.trim() : '';
        void team;
        const header = `${TASK_READINESS_NOTICE_HEADLINE}以下 ${selected.length} 项绑定任务已通过（${TASK_READINESS_LABEL}），但账本还没勾选（不会自动勾选；验收仍走既有判据）：`;
        const footer = '下一步：先用 goal_milestone(action:"list") 查看证据线索，再按既有验收判据用 goal_milestone(action:"accept", …) 提交验收。';
        const moreLine = remaining > 0
            ? `…另有 ${remaining} 条绑定任务已通过（${TASK_READINESS_LABEL}），用 goal_milestone(action:"list") 查看。`
            : '';

        const compose = (titleLimit, compact = false) => {
            const keyMax = compact ? 16 : 32;
            const idEachMax = compact ? 12 : 16;
            const idsMax = compact ? 24 : 40;
            const childMax = compact ? 24 : 48;
            const lines = [header];
            if (pendingCount > 0) {
                lines.push(compact
                    ? `当前目标仍有未勾项 ${pendingCount} 项仍未勾（不会自动勾选）。`
                    : `当前目标仍有 ${pendingCount} 项未勾项仍未勾（不会自动勾选）；以上仅指对应绑定对象，不代表未勾项已完成。`);
            }
            for (const item of selected) {
                const keyRaw = String(item.targetKey).trim();
                const key = clipText(keyRaw, keyMax);
                const titleRaw = typeof item.title === 'string' ? item.title.trim() : '';
                const title = titleRaw === '' ? '' : ` ${clipText(titleRaw, titleLimit)}`;
                const ids = taskIdsForNotice(item).map((id) => clipText(id, idEachMax)).join('、');
                const idText = ids === '' ? '—' : clipText(ids, idsMax);
                const childrenRaw = Array.isArray(item.pendingChildKeys)
                    ? item.pendingChildKeys.filter((one) => typeof one === 'string' && one.trim() !== '').map((one) => one.trim())
                    : [];
                const children = childrenRaw.length > 0
                    ? childrenRaw
                    : pendingKeys.filter((one) => one.startsWith(`${keyRaw}/`));
                const isAcceptance = item.kind === 'acceptance' || (item.kind !== 'milestone' && keyRaw.includes('/'));
                const nodeOnly = isAcceptance === false && (item.nodeOnly === true || children.length > 0);
                if (nodeOnly) {
                    // 父节点：只代表节点自身绑定通过，绝不写成整个里程碑/其未勾子验收已达标。
                    const childText = children.length > 0 ? clipText(children.join('、'), childMax) : '';
                    lines.push(childText !== ''
                        ? `· 节点 ${key} 绑定任务已通过（${TASK_READINESS_LABEL}）；仅指该节点，其下未勾验收子项 ${childText} 仍未勾（任务 ${idText} completed）`
                        : `· 节点 ${key} 绑定任务已通过（${TASK_READINESS_LABEL}）；仅指该节点绑定，其下未勾验收子项仍未勾（任务 ${idText} completed）`);
                } else if (isAcceptance) {
                    lines.push(`· ${key}${title} — ${TASK_READINESS_LABEL}（任务 ${idText} completed）`);
                } else {
                    lines.push(`· ${key}${title} — ${TASK_READINESS_LABEL}（任务 ${idText} completed）`);
                }
            }
            if (moreLine !== '') lines.push(moreLine);
            lines.push(footer);
            return lines.join('\n');
        };
        for (const titleLimit of [24, 16, 8, 0]) {
            const text = compose(titleLimit, false);
            if (codepointsOf(text) <= TASK_READINESS_NOTICE_MAX_CODEPOINTS) return text;
        }
        for (const titleLimit of [16, 8, 0]) {
            const text = compose(titleLimit, true);
            if (codepointsOf(text) <= TASK_READINESS_NOTICE_MAX_CODEPOINTS) return text;
        }
        // 极端长 key / 团队无关字段：兜底按码点截断，保证上限
        return clipText(compose(0, true), TASK_READINESS_NOTICE_MAX_CODEPOINTS);
    } catch {
        // degrade: 文案构造失败 → 空串
        return '';
    }
}
