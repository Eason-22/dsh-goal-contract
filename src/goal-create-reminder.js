/**
 * 目标创建提醒（`goal-create-reminder`）—— **纯函数模块**（零文件 IO、确定性、坏输入不抛错）。
 *
 * ★ 口径（docs/requirements-goal-create-reminder-20261217.md §2.1–§2.4）：
 *   · 证据只取**成功完成**的工具调用（工具名 + 参数 + action + 工作区根；不读结果正文、不调模型）；
 *   · 真正动手交付才算证据：改工作区文件 / 非只读命令 / 对外改状态；
 *     纯只读调研（含只读 run_code 家族）、桌面控制族、临时目录里的临时脚本、协调 / 派活不算；
 *   · 节奏只看 turn 键：首次证据后的下一个主会话模型步注入一次；之后每个新 turn 至多一次，
 *     不看模型步数、没有步数门槛、不排队；已注入 / 已抑制过的同一 turn 不再到期；
 *   · turn 键优先宿主 `turn`；缺失时退回真人消息标识；两者都没有 → 空串（不注入）；
 *   · 不自动创建目标、不阻断工具、不写状态（落盘与接线在 src/index.js）。
 *
 * ★ 依赖：只 import ./rules.js 的判定纯函数与 ./notes.js 的临时目录谓词（两个模块都不反向 import 本模块）。
 *
 * @module dsh-goal-contract/goal-create-reminder
 */

import os from 'node:os';
import path from 'node:path';

import {
    ROUTE_DESKTOP_TOOL_PREFIXES,
    commandTextOf,
    isCommandTool,
    isCoordinationTool,
    isDispatchTool,
    isMutatingAction,
    isPlanIntentTool,
    isReadOnlyShellCommand,
    isRouteBlockingTool,
    isUserRequestedDispatchTool,
    isWriteToolName,
} from './rules.js';
import { isUnderSystemTempDir } from './notes.js';

/** 注入类名（唯一；与 rules.js 的 INJECTION_TOGGLE_CLASSES、client 镜像同名）。 */
export const GOAL_CREATE_REMINDER_CLASS = 'goal-create-reminder';
/** 状态文件名（落在 <stateDir> 下）。 */
export const GOAL_CREATE_REMINDER_STATE_FILE = 'goal-create-reminder.json';
/** 逐字注入文案（唯一一份，不运行时拼接 / 改写 / 加前后缀）。 */
export const GOAL_CREATE_REMINDER_TEXT = '【目标创建提醒】检测到你已经开始动手干活了，但这个会话还没有目标、里程碑及对应验收，这会导致用户无法知道你后续的工作细节和进度。请主动调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收。';

/** turn 键 / 状态里的 turn 键串最长保留的 UTF-16 码元数。 */
const TURN_KEY_MAX_CHARS = 200;
/** 写类工具的路径参数候选键（按顺序取第一个非空字符串）。 */
const WRITE_TARGET_KEYS = Object.freeze([
    'file_path', 'filePath', 'path', 'filepath', 'filename', 'file', 'target', 'destination', 'to',
]);

function turnKeyStringOf(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().slice(0, TURN_KEY_MAX_CHARS);
}

function nonNegativeNumberOrZero(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return 0;
    return raw === 0 ? 0 : raw;
}

/**
 * 本轮 turn 键：优先 `turn:<宿主回合号>`；缺失 / 非法时退回 `human:<真人消息标识>`；都无 → ''。
 *
 * @param {{turn?: any, humanMark?: any}} [input]
 * @returns {string}
 */
export function goalCreateReminderTurnKey(input = {}) {
    try {
        const { turn, humanMark } = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        if (turn !== null && turn !== undefined && String(turn).trim() !== '') {
            const numericTurn = Number(turn);
            if (Number.isFinite(numericTurn) && numericTurn > 0) {
                return `turn:${numericTurn}`.slice(0, TURN_KEY_MAX_CHARS);
            }
        }
        const mark = typeof humanMark === 'string' ? humanMark.trim() : '';
        if (mark !== '') return `human:${mark}`.slice(0, TURN_KEY_MAX_CHARS);
        return '';
    } catch {
        // degrade: turn 键计算失败退为空串，不抛错
        return '';
    }
}

/**
 * 是否到期：goalExists !== true AND deliverySeen === true AND turnKey 非空
 * AND turnKey !== lastInjectedTurnKey AND turnKey !== lastSuppressedTurnKey。
 * 不接收也不看任何步数 / 冷却参数。
 *
 * @param {{goalExists?: any, deliverySeen?: any, turnKey?: any, lastInjectedTurnKey?: any, lastSuppressedTurnKey?: any}} [input]
 * @returns {boolean}
 */
export function goalCreateReminderDue(input = {}) {
    try {
        const {
            goalExists,
            deliverySeen,
            turnKey,
            lastInjectedTurnKey,
            lastSuppressedTurnKey,
        } = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        if (goalExists === true) return false;
        if (deliverySeen !== true) return false;
        const key = turnKeyStringOf(turnKey);
        if (key === '') return false;
        if (key === turnKeyStringOf(lastInjectedTurnKey)) return false;
        if (key === turnKeyStringOf(lastSuppressedTurnKey)) return false;
        return true;
    } catch {
        // degrade: 到期判定失败按不到期处理，不抛错
        return false;
    }
}

/**
 * 规整落盘状态（坏形状回落 {version:1, sessions:{}}；只保留白名单 5 键；
 * 跳过原型键；不改入参；不抛错）。
 *
 * @param {any} raw 读盘解析后的对象。
 * @returns {{version:number, sessions: Record<string, {deliverySeen:boolean,evidenceAt:number,lastInjectedTurnKey:string,lastInjectedAt:number,lastSuppressedTurnKey:string}>}}
 */
export function normalizeGoalCreateReminderState(raw) {
    const empty = () => ({ version: 1, sessions: {} });
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty();
        const source = raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)
            ? raw.sessions
            : null;
        if (source === null) return empty();
        const sessions = {};
        for (const sessionId of Object.keys(source)) {
            if (sessionId === '' || sessionId === '__proto__' || sessionId === 'constructor' || sessionId === 'prototype') continue;
            const value = source[sessionId];
            if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
            Object.defineProperty(sessions, sessionId, {
                value: {
                    deliverySeen: value.deliverySeen === true,
                    evidenceAt: nonNegativeNumberOrZero(value.evidenceAt),
                    lastInjectedTurnKey: turnKeyStringOf(value.lastInjectedTurnKey),
                    lastInjectedAt: nonNegativeNumberOrZero(value.lastInjectedAt),
                    lastSuppressedTurnKey: turnKeyStringOf(value.lastSuppressedTurnKey),
                },
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return { version: 1, sessions };
    } catch {
        // degrade: 坏状态形状降级为空状态，不抛错
        return empty();
    }
}

function tempDirPattern() {
    return /(\$env:TEMP|\$env:TMP|%TEMP%|%TMP%|\$\{TMPDIR\}|\$TMPDIR)/giu;
}

function isAbsolutePathToken(token) {
    if (typeof token !== 'string' || token === '') return false;
    if (token.includes('://')) return false;
    if (token.startsWith('//')) return false;
    if (/^[A-Za-z]:[\\/]/u.test(token)) return true;
    if (/^\\\\/u.test(token)) return true;
    return token.startsWith('/');
}

function isSameOrUnderRoot(token, root) {
    if (typeof root !== 'string' || root.trim() === '') return false;
    try {
        const resolvedRoot = path.resolve(root);
        const resolvedToken = path.resolve(token);
        const rel = path.relative(resolvedRoot, resolvedToken);
        if (rel === '') return true;
        if (rel.startsWith('..')) return false;
        if (path.isAbsolute(rel)) return false;
        return true;
    } catch {
        // degrade: 路径归属比较失败按不在根下处理
        return false;
    }
}

/**
 * 一条命令是否**只**在系统临时目录里活动（临时目录里的临时脚本 → 不算交付证据）。
 *
 * @param {any} command 命令文本。
 * @param {{tmpDir?: string, workspaceRoot?: string}} [options]
 * @returns {boolean}
 */
function isTempOnlyShellCommand(command, { tmpDir, workspaceRoot } = {}) {
    try {
        const text = String(command ?? '').trim();
        if (text === '') return false;
        const effectiveTmpDir = typeof tmpDir === 'string' && tmpDir.trim() !== '' ? tmpDir.trim() : os.tmpdir();
        const effectiveWorkspaceRoot = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
        const normalized = text.replace(tempDirPattern(), () => effectiveTmpDir);
        const rawTokens = normalized.split(/[\s"'`;|&<>()]+/u);
        const absoluteTokens = rawTokens
            .map((one) => one.trim().replace(/[,;]+$/u, ''))
            .filter((one) => one !== '' && isAbsolutePathToken(one));
        if (absoluteTokens.length === 0) return false;
        const allTemp = absoluteTokens.every((token) => isUnderSystemTempDir(token, { tmpDir: effectiveTmpDir }) === true);
        if (!allTemp) return false;
        if (effectiveWorkspaceRoot !== ''
            && absoluteTokens.some((token) => isSameOrUnderRoot(token, effectiveWorkspaceRoot))) {
            return false;
        }
        return true;
    } catch {
        // degrade: 临时脚本判定失败按非临时处理，不抛错
        return false;
    }
}

function safeArgsOf(args) {
    if (args && typeof args === 'object' && !Array.isArray(args)) return args;
    return null;
}

function writeTargetPathOf(args) {
    for (const key of WRITE_TARGET_KEYS) {
        const value = args?.[key];
        if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    return '';
}

function absoluteTargetPathOf(targetPath, workspaceRoot) {
    if (targetPath === '') return '';
    if (path.isAbsolute(targetPath)) return targetPath;
    if (typeof workspaceRoot === 'string' && workspaceRoot.trim() !== '') {
        return path.resolve(workspaceRoot.trim(), targetPath);
    }
    return '';
}

/**
 * 一次成功调用是不是「真实交付动作」（§2.1.2）。调用方只在成功结果时调用。
 * 坏输入 / 任何异常 → false（不抛错）。
 *
 * @param {{tool?: any, args?: any, action?: any, tmpDir?: string, workspaceRoot?: string}} [input]
 * @returns {boolean}
 */
export function isGoalCreateDeliveryEvidence(input = {}) {
    try {
        const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        const { tool, args, action, tmpDir, workspaceRoot } = raw;
        const name = String(tool ?? '').trim();
        if (name === '') return false;
        // 入参畸形（参数 / 动作不是普通对象）一律按不是证据处理。
        if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) return false;
        if (action !== undefined && (action === null || typeof action !== 'object' || Array.isArray(action))) return false;
        const safeArgs = safeArgsOf(args);
        if (safeArgs === null) return false;
        const lowerName = name.toLowerCase();
        const effectiveArgs = safeArgs;
        const effectiveAction = action ?? { tool: name };
        const effectiveTmpDir = typeof tmpDir === 'string' && tmpDir.trim() !== '' ? tmpDir.trim() : os.tmpdir();
        const effectiveWorkspaceRoot = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';

        // ② 不是交付动作的调用先排除。
        if (isCoordinationTool(name) === true) return false;
        if (isDispatchTool(name) === true || isUserRequestedDispatchTool(name) === true) return false;
        if (ROUTE_DESKTOP_TOOL_PREFIXES.some((prefix) => lowerName.startsWith(prefix))) return false;
        if (/(^|[._-])run_code$/iu.test(name)) return false;
        if (isPlanIntentTool(name) === true) return false;

        // ③ 命令类：只读 / 仅临时目录脚本不算；其余非只读命令算。
        if (isCommandTool(name) === true) {
            const command = commandTextOf(effectiveAction, effectiveArgs).trim();
            if (command === '') return false;
            if (isReadOnlyShellCommand(command) === true) return false;
            if (isTempOnlyShellCommand(command, {
                tmpDir: effectiveTmpDir,
                workspaceRoot: effectiveWorkspaceRoot,
            }) === true) return false;
            return true;
        }

        // ④ 非命令类：只读 / 认不出的工具不触发。
        if (isRouteBlockingTool(name, effectiveAction, effectiveArgs) !== true) return false;
        if (isWriteToolName(name) === true || effectiveAction.kind === 'write') {
            const targetPath = writeTargetPathOf(effectiveArgs);
            const absTarget = absoluteTargetPathOf(targetPath, effectiveWorkspaceRoot);
            if (absTarget !== '' && isUnderSystemTempDir(absTarget, { tmpDir: effectiveTmpDir }) === true) {
                return false;
            }
            return true;
        }
        if (isMutatingAction(effectiveAction) !== true) return false;
        return true;
    } catch {
        // degrade: 交付证据判定失败按不是证据处理，不抛错
        return false;
    }
}
