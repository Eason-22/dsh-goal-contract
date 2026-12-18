/**
 * 目标创建提醒（`goal-create-reminder`）—— **纯函数模块**（零文件 IO、确定性、坏输入不抛错）。
 *
 * ★ 口径（2026-12-17 用户修订版；2026-12-18 口径同步）：
 *   · 只在主会话（root）、且**宿主回合号是正偶数**（第 2、4、6…轮）时
 *     注入一次；同一回合绝不重复；奇数轮不注入；
 *   · 是否到期只看：正偶数 turn + 该 turn 尚未实际注入/抑制；
 *     有没有「正在推进的目标」由调用方（src/index.js）读账本判定后通过参数
 *     `advancingGoalExists` 传入（false = 没有正在推进的目标 ⇒ 可到期；其它值 ⇒ 不到期）；
 *     不再看是否动过手 / 是否出现交付证据 / 工具调用次数 / 模型步数；
 *   · turn 键只认宿主的正整数 turn；缺失 / 非整数 / 非正数 → 空串 → 不注入
 *     （猜不出奇偶就保守不提醒；不再用真人消息标识兜底）；
 *   · 不自动创建目标、不阻断工具、不写状态（落盘与接线在 src/index.js）。
 *
 * ★ 本模块零本地依赖；不反向 import 其它模块。
 *
 * @module dsh-goal-contract/goal-create-reminder
 */

/** 注入类名（唯一；与 rules.js 的 INJECTION_TOGGLE_CLASSES、client 镜像同名）。 */
export const GOAL_CREATE_REMINDER_CLASS = 'goal-create-reminder';
/** 状态文件名（落在 <stateDir> 下）。 */
export const GOAL_CREATE_REMINDER_STATE_FILE = 'goal-create-reminder.json';
/** 逐字注入文案（唯一一份，不运行时拼接 / 改写 / 加前后缀；2026-12-17 用户定稿 210 码点）。 */
export const GOAL_CREATE_REMINDER_TEXT = '【目标创建提醒】如果你和用户已经确认了实施方案，且接下来是要落地并验收的多步任务，请先调用 goal_lifecycle({ action: "declare", objective: "这次要做成什么", milestones: [{ title: "做完能看见的结果" }] }) 建好目标、里程碑及对应验收，再动手；如果还在讨论方案、只是查资料或回答提问，或者只是简单改个文档这类小活，不用创建目标，忽略本条即可。';

/** turn 键串最长保留的 UTF-16 码元数。 */
const TURN_KEY_MAX_CHARS = 200;

function turnKeyStringOf(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().slice(0, TURN_KEY_MAX_CHARS);
}

function nonNegativeNumberOrZero(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return 0;
    return raw === 0 ? 0 : raw;
}

/**
 * 本轮 turn 键：只认宿主给的正整数回合号（数字或纯数字串）→ `turn:<n>`；其余 → ''。
 * 缺失 / 非整数 / 0 / 负数 / 非数字串 / 布尔 / 数组等一律空串（不猜奇偶 → 不注入）。
 *
 * @param {{turn?: any}} [input]
 * @returns {string}
 */
export function goalCreateReminderTurnKey(input = {}) {
    try {
        const holder = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        const raw = holder.turn;
        if (typeof raw !== 'number' && typeof raw !== 'string') return '';
        if (typeof raw === 'string' && raw.trim() === '') return '';
        const turn = Number(raw);
        if (!Number.isSafeInteger(turn) || turn <= 0) return '';
        return `turn:${turn}`.slice(0, TURN_KEY_MAX_CHARS);
    } catch {
        // degrade: turn 键计算失败退为空串，不抛错
        return '';
    }
}

/**
 * 是否到期：advancingGoalExists === false AND turn 是正偶数 AND 该 turn 未实际注入 / 未因开关关闭被评估过。
 * `advancingGoalExists` 由调用方（src/index.js）读账本判定后传入：false = 没有正在推进的目标；其它值 = 不到期。
 * 不接收也不看任何步数 / 冷却 / 交付证据参数。
 *
 * @param {{advancingGoalExists?: any, turnKey?: any, lastInjectedTurnKey?: any, lastSuppressedTurnKey?: any}} [input]
 * @returns {boolean}
 */
export function goalCreateReminderDue(input = {}) {
    try {
        const {
            advancingGoalExists,
            turnKey,
            lastInjectedTurnKey,
            lastSuppressedTurnKey,
        } = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        if (advancingGoalExists !== false) return false;
        const key = turnKeyStringOf(turnKey);
        const match = /^turn:(\d+)$/u.exec(key);
        if (!match) return false;
        const turn = Number(match[1]);
        if (!Number.isSafeInteger(turn) || turn <= 0 || turn % 2 !== 0) return false;
        if (key === turnKeyStringOf(lastInjectedTurnKey)) return false;
        if (key === turnKeyStringOf(lastSuppressedTurnKey)) return false;
        return true;
    } catch {
        // degrade: 到期判定失败按不到期处理，不抛错
        return false;
    }
}

/**
 * 规整落盘状态（坏形状回落 {version:1, sessions:{}}；只保留白名单 3 键；
 * 跳过原型键；不改入参；不抛错。旧版遗留的 deliverySeen / evidenceAt 字段一律丢弃）。
 *
 * @param {any} raw 读盘解析后的对象。
 * @returns {{version:number, sessions: Record<string, {lastInjectedTurnKey:string,lastInjectedAt:number,lastSuppressedTurnKey:string}>}}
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
