/**
 * 里程碑更新提醒（`milestone-reminder`）—— **纯函数模块**（零 IO、确定性、坏输入不抛错）。
 *
 * ★ 口径（B+C 计划，状态 v3；旧 24 步 / 4 turn 完成句口径仅作导出兼容，不再驱动运行层）：
 *   · 观测驱动：就绪提醒（AgentTeams 绑定任务全部通过 → 「已达标·待确认」）、
 *     陈旧兜底（连续 16 个模型步无验收更新且仍有未勾项 → 带未勾清单提醒一次）、
 *     极短进度行（每回合首步且状态指纹变化 → 一行 ≤120 码点）；
 *   · 只提醒 active + started 且存在未勾项的目标；已勾 / 已豁免 / 已结案 / 非 active 一律不提；
 *   · 节流按**未解决状态**：就绪事件留在 `readyPending`，4 步冷却只限频不丢事件；
 *     同一目标同一任务签名只提醒一次，签名变化 / 重新就绪才算新事件；
 *   · 进度行不占就绪 / 陈旧提醒的冷却；本模块只产出 Plan / 提交后的状态，不注入、不写盘；
 *   · 不自动勾选、不改账本、不绕过验收：`已达标·待确认` 只是任务侧证据就绪的显示标签，
 *     未勾项在进度行 / 陈旧兜底眼里仍是未勾；落盘与注入接线在 src/index.js。
 *   · 旧导出（完成句切句、24/4 冷却、固定 179 字文案）保留供旧调用方/旧单测引用，语义不变。
 *
 * ★ 依赖：只 import ./rules.js 的契约纯函数与 ./ledger.js 的归约纯函数；
 *   rules.js **不** import 本模块（不成环）；本模块不 import index.js。
 *
 * @module dsh-goal-contract/milestone-reminder
 */

import { contractMilestones } from './rules.js';
import {
    completionRequestOf,
    reduceAcceptanceState,
    reduceGoalState,
    waitingHumanOf,
} from './ledger.js';

/** 注入类名（唯一；与 rules.js 的 INJECTION_TOGGLE_CLASSES、client 的镜像同名）。 */
export const MILESTONE_REMINDER_CLASS = 'milestone-reminder';
/** 冷却：至少 24 个模型步。 */
export const MILESTONE_REMINDER_MIN_STEPS = 24;
/** 冷却：至少 4 个 turn。 */
export const MILESTONE_REMINDER_MIN_TURNS = 4;
/** 状态文件名（落在 <stateDir> 下）。 */
export const MILESTONE_REMINDER_STATE_FILE = 'milestone-reminder.json';
/** 状态文件版本（v3：v2 继承字段 + 进度指纹 / 未勾签名 / 陈旧尝试 / readyPending / readyNotified；v1 / v2 可读）。 */
export const MILESTONE_REMINDER_STATE_VERSION = 3;
/** 就绪 / 陈旧提醒两次实际注入之间的最小模型步差（冷却只限频，不丢未解决事件）。 */
export const MILESTONE_NUDGE_MIN_STEPS = 4;
/** 未勾清单无变化且无提醒注入的陈旧阈值（模型步）。 */
export const MILESTONE_STALE_MIN_STEPS = 16;
/** 极短进度行最大 Unicode 码点数。 */
export const MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS = 120;
/** 极短进度行抬头。 */
export const MILESTONE_PROGRESS_LINE_HEADLINE = '【目标进度】';
/** 陈旧兜底提醒抬头。 */
export const MILESTONE_STALE_REMINDER_HEADLINE = '【里程碑更新提醒·兜底】';
/** 陈旧兜底文案列出的未勾项上限。 */
export const MILESTONE_STALE_REMINDER_MAX_ITEMS = 5;
/** 陈旧兜底文案最大 Unicode 码点数。 */
export const MILESTONE_STALE_REMINDER_MAX_CODEPOINTS = 800;
/** `readyPending` / `readyNotified` 各最多保留条数（归一化截断）。 */
export const MILESTONE_READY_TRACK_LIMIT = 100;
/** 任务侧证据就绪的显示标签（逐字；与 task-readiness.js 的 TASK_READINESS_LABEL 必须一致，由各自单测断言）。 */
const MILESTONE_TASK_READY_LABEL = '已达标·待确认';
/** 就绪提醒一次最多点名的目标数（与 task-readiness.js 的 TASK_READINESS_NOTICE_MAX_ITEMS 同值；本模块不 import 它）。 */
const MILESTONE_READY_ACTION_MAX_ITEMS = 3;
/** 陈旧兜底最多列出的条数硬上限（入参 maxItems 夹在 1..10）。 */
const MILESTONE_STALE_REMINDER_MAX_ITEMS_CEILING = 10;
/** 状态里字符串字段的长度上限（Unicode 码点）。 */
const MILESTONE_STATE_STRING_MAX = 128;
/** 状态里跟踪项 key / taskIds 的长度上限（Unicode 码点）。 */
const MILESTONE_STATE_TRACK_KEY_MAX = 80;
const MILESTONE_STATE_TRACK_TASK_IDS_MAX = 200;
/** 文案抬头。 */
export const MILESTONE_REMINDER_HEADLINE = '【里程碑更新提醒】';
/** 未过提醒抬头。 */
export const MILESTONE_FAILED_REMINDER_HEADLINE = '【里程碑未过提醒】';
/** 里程碑更新提醒文案（逐字，软提醒：只提供线索，由模型自己判断）。 */
export const MILESTONE_REMINDER_TEXT = `${MILESTONE_REMINDER_HEADLINE}检测到可能有工作事项已经完成了。请你自己判断：如果确实有里程碑已经完成，就及时用 goal_milestone(action:"list") 查看未勾项，再用 goal_milestone（action:"accept"，milestoneId、证据按实际填）提交验收，坚决不要把里程碑都留到最后再一次性勾选——那样用户完全看不清你的进度。`;
/** 里程碑未过提醒文案（逐字：新出现验收被拒或验收员未评审之后的下一个模型步注入一次）。 */
export const MILESTONE_FAILED_REMINDER_TEXT = `${MILESTONE_FAILED_REMINDER_HEADLINE}你刚才的验收没有通过（被拒或未评审），那些里程碑还不算完成。请用 goal_milestone(action:"list") 看未勾项：能补证的继续补证；做不了或需要用户拍板的，就如实告诉用户还差什么，不要把没过的说成已完成。`;

/** 句级「明确完成句」的中文正向完成表达（子串命中，按此表唯一口径）。 */
export const MILESTONE_COMPLETION_MARKERS = Object.freeze([
    '已完成', '做完了', '完成了', '已交付', '交付完成',
    '已修复', '修复完成', '修好了', '已改完', '改完了',
    '已实现', '实现完成', '已通过', '验收通过', '验证通过', '审查通过', '测试通过',
    '全绿', '已合并', '合并完成', '已发布', '发布完成', '发版成功',
    '已上线', '上线成功',
]);

/**
 * 英文正向完成表达（**仅用于词边界正则、大小写不敏感**；不得塞进中文 `includes` 表）。
 * 覆盖完成 / 交付 / 测试通过 / “验收通过”的常用自然写法。
 */
export const MILESTONE_COMPLETION_EN_MARKERS = Object.freeze([
    'done', 'completed', 'finished', 'implemented', 'fixed', 'resolved', 'passed', 'verified',
    'merged', 'released', 'shipped', 'deployed', 'delivered', 'landed',
    'tests pass', 'tests passed', 'all tests pass', 'all tests passed',
    'test passes', 'test passed', 'test suite passes', 'test suite passed',
    'acceptance passed', 'acceptance pass', 'acceptance check passed', 'acceptance checks passed',
    'acceptance check passes', 'acceptance checks pass', 'acceptance criteria passed',
    'acceptance criteria pass', 'acceptance criteria met', 'acceptance criteria are met',
    'acceptance criteria have been met', 'acceptance criteria were met', 'acceptance criteria satisfied',
    'met the acceptance criteria', 'met all acceptance criteria',
    'acceptance tests passed', 'acceptance tests pass', 'acceptance test passed', 'acceptance test passes',
    'acceptance check succeeded', 'acceptance checks succeeded', 'acceptance test succeeded', 'acceptance tests succeeded',
    'acceptance succeeded', 'acceptance was successful', 'acceptance passed successfully',
    'validation passed', 'validation passes', 'validation succeeded', 'verification passed', 'validated',
    'is complete', 'are complete', 'now complete', 'fully complete', 'task complete', 'work complete',
    'all complete', 'sign-off complete', 'signed off', 'completed successfully', 'finished successfully',
]);

/**
 * 一句话里出现这些词即视为否定 / 失败 / 待办 / 计划 / 将来 / 不确定语境 ⇒ 整句不作为完成证据。
 * 判定是「子串出现即排除」（保守：宁可少提醒）。
 */
export const MILESTONE_SENTENCE_EXCLUDE_WORDS = Object.freeze([
    '尚未', '还未', '还没', '未完成', '没完成', '未通过', '没通过', '不通过', '未验收通过',
    '未修复', '没修复', '未实现', '没实现', '未交付', '没交付', '未合并', '没合并',
    '失败', '报错', '红了', '不行', '不对', '不算', '不能', '无法', '没有', '没能', '未能',
    '并非', '不是', '待办', '待做', '待完成', '待修复', '待验证', '待交付', '待确认',
    '还需', '仍需', '还要', '需要继续', '接下来', '下一步', '后续', '稍后', '回头',
    '计划', '打算', '预计', '即将', '将要', '准备', '争取', '希望', '目标是',
]);

/**
 * 英文否定 / 未完成 / 计划 / 将来 / 不确定词（按词边界、大小写不敏感排除；保守：宁可少提醒）。
 * 缩写否定（don't / isn't / hasn't …）另由 `n't` 形态统一排除。
 */
export const MILESTONE_SENTENCE_EXCLUDE_EN_WORDS = Object.freeze([
    'not', 'never', 'failed', 'fails', 'fail', 'failure', 'failures', 'error', 'errors',
    'broken', 'unresolved', 'pending', 'todo', 'to-do', 'to do', 'to be done',
    'still need', 'still needs', 'still need to', 'still have to', 'still working', 'still broken', 'still failing',
    'need to', 'needs to', 'have to', 'has to', 'need work', 'needs work',
    'not yet', 'have yet to', 'yet to', 'plan', 'planned', 'planning', 'will', 'would',
    'going to', 'gonna', 'next', 'later', 'if', 'should', 'maybe', 'perhaps', 'might', 'must',
    'hope', 'hopefully', 'trying', 'try to', 'attempt', 'attempted', 'in progress', 'ongoing',
    'working on', 'wip', 'partially', 'partial', 'remaining', 'left', 'once', 'after', 'before',
    'until', 'unless', 'as soon as', 'supposed to', 'expected to', 'want to', 'wants to',
    'intend', 'intends', 'intended', 'aim', 'aiming', 'upcoming', 'tomorrow', 'soon',
    'eventually', 'follow-up', 'follow up', 'no longer', 'cannot', 'cant', 'dont', 'doesnt',
    'didnt', 'isnt', 'arent', 'wasnt', 'werent', 'havent', 'hasnt', 'hadnt', 'wont',
    'wouldnt', 'shouldnt', 'couldnt', 'mustnt',
]);

/** 英文句首助动词 / 疑问词（词边界；命中即整句不是完成句）。 */
const MILESTONE_QUESTION_EN_START_WORDS = Object.freeze([
    'should', 'would', 'could', 'can', 'will', 'shall', 'is', 'are', 'was', 'were', 'do', 'does', 'did',
    'have', 'has', 'had', 'why', 'how', 'what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'whether',
]);

/** 问句判据（任一命中即不是完成句）；固定内部常量，不允许关闭。 */
const MILESTONE_QUESTION_MARKERS = Object.freeze([
    '?', '？', '吗', '嘛', '是否', '能否', '可否', '是不是', '有没有', '为什么',
    '怎么', '如何', '何时', '几时', '哪些', '哪个', '哪条', '哪一项', '哪项', '谁能',
    '会不会', '能不能', '可不可以',
]);

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** 英文短语 → 词边界、大小写不敏感正则（不误伤 undone / redone 等更长单词）。 */
function englishPhrasePattern(phrase) {
    return new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(phrase)}(?![A-Za-z0-9_])`, 'iu');
}

const EN_COMPLETION_PATTERNS = Object.freeze(MILESTONE_COMPLETION_EN_MARKERS.map((one) => englishPhrasePattern(one)));
const EN_EXCLUDE_PATTERNS = Object.freeze(MILESTONE_SENTENCE_EXCLUDE_EN_WORDS.map((one) => englishPhrasePattern(one)));
/** 英文句首助动词 / 疑问词（允许前面有几个引号 / 括号 / 列表符号）。 */
const EN_QUESTION_START_PATTERN = new RegExp(
    `^[\\s>"'\\u201c\\u2018(\\[\\-*_#\\x60]*(${MILESTONE_QUESTION_EN_START_WORDS.map(escapeRegExp).join('|')})(?![A-Za-z0-9_])`,
    'iu',
);
/** 英文否定缩写：don't / isn't / hasn't / won't …（含弯撇号）。 */
const EN_NEGATIVE_CONTRACTION_PATTERN = /n['\u2019]t(?![A-Za-z])/iu;
/** 英文常见缩写（句号不切句；e.g. / i.e. / etc. 等）。 */
const EN_ABBREVIATIONS = Object.freeze(new Set([
    'e.g.', 'i.e.', 'etc.', 'vs.', 'v.', 'eg.', 'ie.', 'mr.', 'mrs.', 'ms.', 'dr.', 'prof.',
    'sr.', 'jr.', 'st.', 'fig.', 'no.', 'approx.', 'esp.', 'inc.', 'ltd.', 'co.', 'corp.',
    'u.s.', 'u.k.', 'a.m.', 'p.m.',
]));

/**
 * 按英文句号切一句（保留句末标点；不切小数 / 版本号 / Node.js / 常见缩写）。
 * 只在「句号 + 可选收尾引号/括号 + 空白或行尾」处切；v1.2、Node.js 的句号后不是空白 ⇒ 天然不切。
 *
 * @param {string} line 一行文本。
 * @returns {string[]}
 */
function splitByEnglishPeriods(line) {
    const pieces = [];
    let start = 0;
    for (let i = 0; i < line.length; i += 1) {
        if (line[i] !== '.') continue;
        let j = i + 1;
        while (j < line.length && '"\'”’)]}'.includes(line[j])) j += 1;
        const atBoundary = j >= line.length || /\s/u.test(line[j]);
        if (!atBoundary) continue;
        let k = i - 1;
        while (k >= start && !/\s/u.test(line[k])) k -= 1;
        const token = line.slice(k + 1, i + 1);
        const cleaned = token.replace(/^[("'“’\[\]*_`]+/u, '').toLowerCase();
        if (EN_ABBREVIATIONS.has(cleaned)) continue;
        if (/^[a-z]\.$/u.test(cleaned)) continue;
        pieces.push(line.slice(start, j));
        start = j;
        i = j - 1;
    }
    if (start < line.length) pieces.push(line.slice(start));
    return pieces;
}

/** 按中英文句末标点与换行切句（保留句末标点）。 */
function splitSentences(replyText) {
    const out = [];
    for (const line of replyText.split(/\r?\n/u)) {
        for (const chunk of line.split(/(?<=[。！？!?；;])/u)) {
            for (const piece of splitByEnglishPeriods(chunk)) {
                const sentence = piece.trim();
                if (sentence !== '') out.push(sentence);
            }
        }
    }
    return out;
}

/** 英文句子是不是问句：句末问号（已由标点切句保留，? 在问题标点表里）或句首助动词/疑问词。 */
function isEnglishQuestion(sentence) {
    return EN_QUESTION_START_PATTERN.test(sentence);
}

/** 英文句子是否带否定 / 未完成 / 计划 / 不确定语境。 */
function hasEnglishExclusion(sentence) {
    if (EN_NEGATIVE_CONTRACTION_PATTERN.test(sentence)) return true;
    return EN_EXCLUDE_PATTERNS.some((pattern) => pattern.test(sentence));
}

/**
 * 切句并筛出「明确完成句」：返回按原文顺序的句子数组（保留句末标点；空 / 非字符串 → []）。
 * 中文沿用子串匹配；英文按词边界、大小写不敏感匹配，并做英文问句 / 否定 / 计划排除。
 *
 * @param {any} replyText 助手最终回复正文。
 * @returns {string[]}
 */
export function extractCompletionSentences(replyText) {
    try {
        if (typeof replyText !== 'string' || replyText.trim() === '') return [];
        const out = [];
        for (const sentence of splitSentences(replyText)) {
            const hasCompletion = MILESTONE_COMPLETION_MARKERS.some((one) => sentence.includes(one))
                || EN_COMPLETION_PATTERNS.some((pattern) => pattern.test(sentence));
            if (!hasCompletion) continue;
            if (MILESTONE_QUESTION_MARKERS.some((one) => sentence.includes(one))) continue;
            if (isEnglishQuestion(sentence)) continue;
            if (MILESTONE_SENTENCE_EXCLUDE_WORDS.some((one) => sentence.includes(one))) continue;
            if (hasEnglishExclusion(sentence)) continue;
            out.push(sentence);
        }
        return out;
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return [];
    }
}

/**
 * 从契约 + 账本归约出当前仍未勾的里程碑 / 验收条目（待提醒目标）。
 *
 * @param {any} contract 契约。
 * @param {any[]} entries 账本条目。
 * @returns {Array<{key:string, kind:'milestone'|'acceptance', milestoneId:string, acceptanceId:string, title:string}>}
 */
export function collectPendingMilestoneItems(contract, entries) {
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return [];
        const owners = contractMilestones(contract);
        if (!Array.isArray(owners) || owners.length === 0) return [];
        const list = Array.isArray(entries) ? entries : [];
        const state = reduceAcceptanceState(list, contract);
        const stateItems = Array.isArray(state?.items) ? state.items : [];
        const pending = [];
        owners.forEach((owner, index) => {
            const stateItem = stateItems[index];
            if (stateItem?.closed === true) return;
            const milestoneId = String(owner?.id ?? '').trim() || `m${index + 1}`;
            const acceptance = Array.isArray(owner?.acceptance) ? owner.acceptance : [];
            if (acceptance.length > 0) {
                acceptance.forEach((entry, j) => {
                    if (!entry || typeof entry !== 'object') return;
                    const leaf = stateItem?.milestones?.[j];
                    const done = leaf?.checked === true;
                    const waived = entry.waived === true;
                    if (done || waived) return;
                    const acceptanceId = String(entry.id ?? '').trim() || `a${j + 1}`;
                    pending.push({
                        key: `${milestoneId}/${acceptanceId}`,
                        kind: 'acceptance',
                        milestoneId,
                        acceptanceId,
                        title: String(entry.claim ?? entry.title ?? '').trim(),
                    });
                });
                return;
            }
            if (stateItem?.checked !== true) {
                pending.push({
                    key: milestoneId,
                    kind: 'milestone',
                    milestoneId,
                    acceptanceId: '',
                    title: String(owner?.title ?? '').trim(),
                });
            }
        });
        return pending;
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return [];
    }
}

/**
 * 目标仍进行中且存在未勾项才可评估。
 *
 * @param {any} contract 契约。
 * @param {any[]} entries 账本条目。
 * @returns {boolean}
 */
export function isMilestoneReminderEligible(contract, entries) {
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return false;
        if (collectPendingMilestoneItems(contract, entries).length === 0) return false;
        const list = Array.isArray(entries) ? entries : [];
        const goalState = reduceGoalState(list);
        if (goalState?.state !== 'active' || goalState?.started !== true) return false;
        if (completionRequestOf(list)?.pending === true) return false;
        if (waitingHumanOf(list)?.waiting === true) return false;
        return true;
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return false;
    }
}

/**
 * 双冷却判定。lastInjectedStep <= 0 或 lastInjectedTurn <= 0 ⇒ 从未注入过 ⇒ false（不冷却）。
 * 否则：当前未冷却 ⇔ (currentStep - lastInjectedStep >= 24) AND (currentTurn - lastInjectedTurn >= 4)。
 * 返回 true = 仍在冷却 / 应挡下。
 *
 * @param {{currentStep?: any, currentTurn?: any, lastInjectedStep?: any, lastInjectedTurn?: any}} [input]
 * @returns {boolean}
 */
export function milestoneReminderCoolingDown({ currentStep, currentTurn, lastInjectedStep, lastInjectedTurn } = {}) {
    try {
        const lastStep = Number(lastInjectedStep);
        const lastTurn = Number(lastInjectedTurn);
        if (!Number.isFinite(lastStep) || !Number.isFinite(lastTurn)) return false;
        if (lastStep <= 0 || lastTurn <= 0) return false;
        const step = Number(currentStep);
        const turn = Number(currentTurn);
        if (!Number.isFinite(step) || !Number.isFinite(turn)) return true;
        const stepOk = (step - lastStep) >= MILESTONE_REMINDER_MIN_STEPS;
        const turnOk = (turn - lastTurn) >= MILESTONE_REMINDER_MIN_TURNS;
        return !(stepOk && turnOk);
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return false;
    }
}

/**
 * 生成注入文案（文案 B，逐字，唯一一份）；未勾项数组为空 / 非法 → ''。不点名条目、不拼 milestoneId。
 *
 * @param {any} pendingItems 未勾项数组（只判是否存在有效项；文案不逐项拼接）。
 * @returns {string}
 */
export function milestoneReminderText(pendingItems) {
    try {
        const has = Array.isArray(pendingItems)
            && pendingItems.some((one) => one && typeof one === 'object' && !Array.isArray(one)
                && String(one.key ?? '').trim() !== '');
        return has ? MILESTONE_REMINDER_TEXT : '';
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return '';
    }
}

function toNonNegativeNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
    return value;
}

function isPlainObjectValue(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 调用方给的步号 / 轮次：转有限非负数，非法 → 0。 */
function toFiniteNonNegative(value) {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return num;
}

/** 截到 ≤ max 个 Unicode 码点（按 code point 计，不切坏 surrogate pair）；被截文本末尾加 `…`。 */
function truncateCodepoints(value, max) {
    const chars = Array.from(String(value ?? ''));
    if (!Number.isFinite(max) || max <= 0) return '';
    if (chars.length <= max) return chars.join('');
    if (max === 1) return '…';
    return `${chars.slice(0, max - 1).join('')}…`;
}

/** 单行显示文本：折叠所有空白（含换行 / 制表）为单个半角空格并去首尾空白。 */
function singleLine(value) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

/** 稳定短哈希（FNV-1a 64-bit over code points；确定性、无 IO、结果 16 位十六进制）。 */
function stableShortHash(text) {
    let hash = 0xcbf29ce484222325n;
    const mask = 0xffffffffffffffffn;
    for (const ch of String(text)) {
        const cp = BigInt(ch.codePointAt(0) ?? 0);
        for (const part of [cp & 0xffffn, cp >> 16n]) {
            hash ^= part;
            hash = (hash * 0x100000001b3n) & mask;
        }
    }
    return hash.toString(16).padStart(16, '0');
}

/** 通过任务签名：`item.tasks` 中 `outcome === 'passed'` 的 id 按原顺序以 `,` 连接；为空 / 坏 → `targetKey`。 */
function passedTaskSignatureOf(item, fallbackKey) {
    const tasks = isPlainObjectValue(item) && Array.isArray(item.tasks) ? item.tasks : [];
    const ids = [];
    for (const task of tasks) {
        if (!isPlainObjectValue(task) || task.outcome !== 'passed') continue;
        let id = '';
        if (typeof task.id === 'string') id = task.id.trim();
        else if (typeof task.id === 'number' && Number.isFinite(task.id)) id = String(task.id);
        if (id !== '') ids.push(id);
    }
    return ids.length > 0 ? ids.join(',') : String(fallbackKey ?? '');
}

/**
 * 从 taskReadiness（可空 / 坏）取当前 ready 目标：`state === 'ready'` 且 `targetKey` 为非空字符串；
 * 同一 key 去重取第一个；key / taskIds 按状态上限规范化（正常输入原样）。
 *
 * @returns {Array<{key:string, taskIds:string}>}
 */
function currentReadyTargets(taskReadiness) {
    const items = isPlainObjectValue(taskReadiness) && Array.isArray(taskReadiness.items) ? taskReadiness.items : [];
    const seen = new Set();
    const out = [];
    for (const item of items) {
        try {
            if (!isPlainObjectValue(item) || item.state !== 'ready') continue;
            const rawKey = item.targetKey;
            if (typeof rawKey !== 'string' || rawKey.trim() === '') continue;
            const key = truncateCodepoints(rawKey.trim(), MILESTONE_STATE_TRACK_KEY_MAX);
            if (key === '' || seen.has(key)) continue;
            seen.add(key);
            const taskIds = truncateCodepoints(passedTaskSignatureOf(item, key), MILESTONE_STATE_TRACK_TASK_IDS_MAX);
            out.push({ key, taskIds });
        } catch {
            // degrade: 单个坏项跳过，不影响其它项
        }
    }
    return out;
}

/** 未勾清单稳定签名（key + title，按 collectPendingMilestoneItems 顺序）。 */
function pendingSignatureOf(pendingItems) {
    const canonical = pendingItems.map((item) => `p\u0001${item.key}\u0001${item.title}`).join('\u0002');
    return `ps1:${Array.from(canonical).length}:${stableShortHash(canonical)}`;
}

/**
 * 就绪 / 陈旧提醒的步数冷却（只限频）：距上次实际注入不足 4 个模型步 → true。
 * - `lastInjectedStep` 非有限或 <= 0 → false（从未注入不冷却）；
 * - `currentStep` 非有限 → true（保守挡住）；
 * - 否则 `currentStep - lastInjectedStep < MILESTONE_NUDGE_MIN_STEPS`。
 *
 * @param {any} [input]
 * @returns {boolean}
 */
export function milestoneNudgeCoolingDown(input = {}) {
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const last = Number(source.lastInjectedStep);
        if (!Number.isFinite(last) || last <= 0) return false;
        const current = Number(source.currentStep);
        if (!Number.isFinite(current)) return true;
        return (current - last) < MILESTONE_NUDGE_MIN_STEPS;
    } catch {
        // degrade: 坏输入不抛错，按从未注入 / 不冷却处理
        return false;
    }
}

/**
 * 陈旧兜底是否到点：未勾清单自 lastPendingChangeStep 起 ≥16 步，且距 lastInjectedStep / lastStaleAttemptStep
 * 两者较晚者 ≥16 步。不抛错。
 *
 * @param {any} [input]
 * @returns {boolean}
 */
export function milestoneStaleDue(input = {}) {
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const current = Number(source.currentStep);
        const change = Number(source.lastPendingChangeStep);
        if (!Number.isFinite(current) || !Number.isFinite(change) || change <= 0) return false;
        const lastInjectedRaw = Number(source.lastInjectedStep);
        const lastAttemptRaw = Number(source.lastStaleAttemptStep);
        const lastInjected = Number.isFinite(lastInjectedRaw) && lastInjectedRaw > 0 ? lastInjectedRaw : 0;
        const lastAttempt = Number.isFinite(lastAttemptRaw) && lastAttemptRaw > 0 ? lastAttemptRaw : 0;
        const gapChange = current - change;
        const gapNudge = current - Math.max(lastInjected, lastAttempt);
        return gapChange >= MILESTONE_STALE_MIN_STEPS && gapNudge >= MILESTONE_STALE_MIN_STEPS;
    } catch {
        // degrade: 坏输入不抛错、不认定到点
        return false;
    }
}

/**
 * 进度指纹：不 eligible → ''；否则对「未勾项 key + title（collectPendingMilestoneItems 顺序）」与
 * 「ready 目标 key + 通过任务签名（taskReadiness.items 顺序）」的规范串取稳定短哈希。
 * 不看时间 / 步号、不读盘；坏 taskReadiness 当作无就绪项。
 * 口径：这里按 §5.2.3.3 纳入**所有**有效 ready 项（含带未勾子项的父里程碑节点 `m1`），
 * 所以「父节点就绪 / 任务签名变化」仍算状态变化；进度行的就绪计数另按下文只数本身是未勾项的 ready 项。
 *
 * @param {any} [input]
 * @returns {string}
 */
export function milestoneProgressFingerprint(input = {}) {
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const { contract, entries, taskReadiness = null } = source;
        if (!isMilestoneReminderEligible(contract, entries)) return '';
        const pendingItems = collectPendingMilestoneItems(contract, entries);
        const readyTargets = currentReadyTargets(taskReadiness);
        const pendingPart = pendingItems.map((item) => `p\u0001${item.key}\u0001${item.title}`).join('\u0002');
        const readyPart = readyTargets.map((target) => `r\u0001${target.key}\u0001${target.taskIds}`).join('\u0002');
        const canonical = `fp1\u0003${pendingPart}\u0003${readyPart}`;
        return `fp1:${Array.from(canonical).length}:${stableShortHash(canonical)}`;
    } catch {
        // degrade: 坏输入 → 空指纹（不触发进度行）
        return '';
    }
}

/**
 * 极短进度行（单行、≤120 Unicode 码点）。不 eligible / 无未勾项 → 空形状。
 * 必含：抬头、`未勾 N 项`、`下一项：<key>`；有就绪目标时含 `已达标·待确认 R 项`。
 * 超限时依次缩短 / 去掉标题、再去掉尾提示；正常 key 不截断；病态超长 key 仍守住 120 硬上限。
 *
 * ★ 唯一口径（父里程碑节点，C v1 对齐）：
 *   `taskReadiness.items` 可能含「带未勾子验收的父里程碑节点」（m1 级绑定 → targetKey = `m1`）。
 *   它只代表**该里程碑节点自身**由任务侧覆盖达标，不代表未勾的子验收（`m1/a1` 等）达标。
 *   进度行是关于未勾项的：`readyCount` 与 `下一项` 的可选就绪标记**只统计 targetKey 恰是
 *   `collectPendingMilestoneItems` 返回的未勾项 key（验收叶子 key 或无子项里程碑 key）的 ready 项**；
 *   父里程碑节点（`m1` 不在 pendingItems 里）不计入 `已达标·待确认 R 项`，也绝不把子项标成就绪。
 *   （指纹仍按 §5.2.3.3 纳入所有有效 ready 项含父节点；planner 的就绪集 / 提醒仍按 §5.2.3.6 含父节点。）
 *
 * @param {any} [input]
 * @returns {{text:string, fingerprint:string, pendingCount:number, readyCount:number}}
 */
export function buildMilestoneProgressLine(input = {}) {
    const empty = { text: '', fingerprint: '', pendingCount: 0, readyCount: 0 };
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const { contract, entries, taskReadiness = null } = source;
        if (!isMilestoneReminderEligible(contract, entries)) return empty;
        const pendingItems = collectPendingMilestoneItems(contract, entries);
        const pendingCount = pendingItems.length;
        if (pendingCount === 0) return empty;
        const pendingKeySet = new Set(pendingItems.map((item) => item.key));
        // 只认「本身就是未勾项」的 ready 目标：父里程碑节点（带未勾子验收）不计入进度行就绪计数、不标记子项。
        const readyTargets = currentReadyTargets(taskReadiness).filter((target) => pendingKeySet.has(target.key));
        const readyCount = readyTargets.length;
        const fingerprint = milestoneProgressFingerprint({ contract, entries, taskReadiness });
        const readyKeySet = new Set(readyTargets.map((target) => target.key));
        const nextItem = pendingItems.find((item) => item && !readyKeySet.has(item.key)) ?? pendingItems[0] ?? null;
        const nextKey = singleLine(nextItem?.key ?? '');
        const nextIsReady = readyKeySet.has(nextItem?.key ?? '');
        const rawTitle = singleLine(nextItem?.title ?? '');
        const titleShort = rawTitle === '' ? '' : truncateCodepoints(rawTitle, 24);
        const max = MILESTONE_PROGRESS_LINE_MAX_CODEPOINTS;
        const len = (text) => Array.from(text).length;

        const head = `${MILESTONE_PROGRESS_LINE_HEADLINE}未勾 ${pendingCount} 项`;
        const readySegment = readyCount > 0 ? `｜${MILESTONE_TASK_READY_LABEL} ${readyCount} 项` : '';
        const nextPrefix = `｜下一项：${nextKey}`;
        const readyMark = `（${MILESTONE_TASK_READY_LABEL}）`;
        const tail = '｜goal_milestone(action:"list") 看证据';
        const result = (text) => ({ text, fingerprint, pendingCount, readyCount });

        // 标题候选：完整短标题 → 逐码点缩短的标题 → 无标题；就绪的下一项可带（已达标·待确认）。
        const titleVariants = [];
        if (titleShort !== '') {
            const mark = nextIsReady ? readyMark : '';
            titleVariants.push(` ${titleShort}${mark}`);
            const titleChars = Array.from(titleShort);
            for (let keep = titleChars.length - 1; keep >= 1; keep -= 1) {
                const shortened = truncateCodepoints(titleShort, keep);
                if (shortened !== titleShort) titleVariants.push(` ${shortened}${mark}`);
            }
        }
        titleVariants.push(nextIsReady ? readyMark : '');
        titleVariants.push('');

        // 先保留尾提示、逐步缩短/去掉标题；仍超限再去掉尾提示。
        for (const withTail of [true, false]) {
            for (const variant of titleVariants) {
                const candidate = `${head}${readySegment}${nextPrefix}${variant}${withTail ? tail : ''}`;
                if (len(candidate) <= max) return result(candidate);
            }
        }

        // 病态超长 key：正常 key 不会走到这里；仍守住 120 硬上限，按键的码点安全截短并保留抬头 / 计数 / 下一项。
        const beforeKey = `${head}${readySegment}｜下一项：`;
        const budget = max - len(beforeKey);
        if (budget >= 1) {
            const truncatedKey = truncateCodepoints(nextKey, budget);
            const withMark = `${beforeKey}${truncatedKey}${nextIsReady ? readyMark : ''}`;
            if (len(withMark) <= max) return result(withMark);
            const bare = `${beforeKey}${truncatedKey}`;
            if (len(bare) <= max) return result(bare);
        }
        const minimal = `${head}${readySegment}`;
        return result(len(minimal) <= max ? minimal : truncateCodepoints(minimal, max));
    } catch {
        // degrade: 坏输入 → 空形状
        return empty;
    }
}

/**
 * 陈旧兜底文案（带未勾清单）：`【里程碑更新提醒·兜底】` 开头，≤800 码点，最多列出 maxItems（夹在 1..10）条。
 * 每项标题截到 40 码点；仅 readyKeys 内的项标 ` [已达标·待确认]`；未勾项仍是未勾，不写任何「已自动完成」。
 *
 * @param {any} [input]
 * @returns {string}
 */
export function buildMilestoneStaleReminder(input = {}) {
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const rawPending = Array.isArray(source.pendingItems) ? source.pendingItems : [];
        const rawReady = Array.isArray(source.readyKeys) ? source.readyKeys : [];
        const readySet = new Set(rawReady.filter((key) => typeof key === 'string' && key.trim() !== '').map((key) => key.trim()));
        const items = [];
        for (const raw of rawPending) {
            if (!isPlainObjectValue(raw)) continue;
            const key = singleLine(raw.key ?? '');
            if (key === '') continue;
            const title = truncateCodepoints(singleLine(raw.title ?? ''), 40);
            items.push({ key, title, ready: readySet.has(String(raw.key ?? '').trim()) });
        }
        if (items.length === 0) return '';

        const requested = Number(source.maxItems);
        let maxItems = Number.isFinite(requested) ? Math.trunc(requested) : MILESTONE_STALE_REMINDER_MAX_ITEMS;
        maxItems = Math.min(MILESTONE_STALE_REMINDER_MAX_ITEMS_CEILING, Math.max(1, maxItems));

        const rawStale = source.staleSteps === undefined || source.staleSteps === null ? NaN : Number(source.staleSteps);
        const staleSteps = Number.isFinite(rawStale) ? Math.max(0, Math.trunc(rawStale)) : MILESTONE_STALE_MIN_STEPS;

        const max = MILESTONE_STALE_REMINDER_MAX_CODEPOINTS;
        const len = (text) => Array.from(text).length;
        const header = `${MILESTONE_STALE_REMINDER_HEADLINE}已连续 ${staleSteps} 个模型步没有验收更新且仍有未勾项（共 ${items.length} 项）。请用 goal_milestone(action:"list") 对照未勾清单：能交的按既有判据用 goal_milestone(action:"accept", …) 提交验收；做不了或需要用户拍板的，如实告知还差什么。`;
        const listHead = '未勾清单：';
        const lineOf = (item) => `· ${item.key}${item.title !== '' ? ` ${item.title}` : ''}${item.ready ? ` [${MILESTONE_TASK_READY_LABEL}]` : ''}`;
        const compose = (shown) => {
            const rest = items.length - shown;
            const note = rest > 0 ? `…其余 ${rest} 项用 goal_milestone(action:"list") 查看。` : '';
            const lines = [header, listHead, ...items.slice(0, shown).map(lineOf)];
            if (note !== '') lines.push(note);
            return lines.join('\n');
        };
        let shown = Math.min(maxItems, items.length);
        while (shown > 0 && len(compose(shown)) > max) shown -= 1;
        return compose(shown);
    } catch {
        // degrade: 坏输入 → 空串（不产生陈旧动作）
        return '';
    }
}

/** 跟踪项（readyPending / readyNotified）白名单归一化：key / taskIds 长度上限、去重、上限 100 条。 */
function normalizeTrackedEntries(rawList, kind) {
    const out = [];
    if (!Array.isArray(rawList)) return out;
    const seen = new Set();
    const timeField = kind === 'pending' ? 'sinceStep' : 'at';
    for (const raw of rawList) {
        if (out.length >= MILESTONE_READY_TRACK_LIMIT) break;
        if (!isPlainObjectValue(raw)) continue;
        if (typeof raw.key !== 'string') continue;
        const key = truncateCodepoints(raw.key.trim(), MILESTONE_STATE_TRACK_KEY_MAX);
        if (key === '' || seen.has(key)) continue;
        seen.add(key);
        const taskIds = typeof raw.taskIds === 'string'
            ? truncateCodepoints(raw.taskIds, MILESTONE_STATE_TRACK_TASK_IDS_MAX)
            : '';
        const time = toNonNegativeNumber(raw[timeField]);
        out.push(kind === 'pending'
            ? { key, taskIds, sinceStep: time }
            : { key, taskIds, at: time });
    }
    return out;
}

/** 会话状态项默认值（v3）。每次返回新对象。 */
function defaultSessionEntry() {
    return {
        stepSeq: 0,
        lastInjectedStep: 0,
        lastInjectedTurn: 0,
        lastInjectedAt: 0,
        pendingFailedReminder: false,
        acceptanceFailedWatermark: -1,
        lastProgressFingerprint: '',
        lastProgressTurn: 0,
        lastProgressAt: 0,
        lastPendingSignature: '',
        lastPendingChangeStep: 0,
        lastStaleAttemptStep: 0,
        readyPending: [],
        readyNotified: [],
    };
}

/** 规整单个会话的 v3 状态项（坏 / 缺 → 默认值；只保留白名单键；字段顺序固定）。 */
function normalizeSessionEntry(raw) {
    try {
        if (!isPlainObjectValue(raw)) return defaultSessionEntry();
        const watermarkRaw = raw.acceptanceFailedWatermark;
        const acceptanceFailedWatermark = (typeof watermarkRaw === 'number'
            && Number.isInteger(watermarkRaw) && watermarkRaw >= 0)
            ? watermarkRaw
            : -1;
        return {
            stepSeq: toNonNegativeNumber(raw.stepSeq),
            lastInjectedStep: toNonNegativeNumber(raw.lastInjectedStep),
            lastInjectedTurn: toNonNegativeNumber(raw.lastInjectedTurn),
            lastInjectedAt: toNonNegativeNumber(raw.lastInjectedAt),
            pendingFailedReminder: raw.pendingFailedReminder === true,
            acceptanceFailedWatermark,
            lastProgressFingerprint: typeof raw.lastProgressFingerprint === 'string'
                ? truncateCodepoints(raw.lastProgressFingerprint, MILESTONE_STATE_STRING_MAX)
                : '',
            lastProgressTurn: toNonNegativeNumber(raw.lastProgressTurn),
            lastProgressAt: toNonNegativeNumber(raw.lastProgressAt),
            lastPendingSignature: typeof raw.lastPendingSignature === 'string'
                ? truncateCodepoints(raw.lastPendingSignature, MILESTONE_STATE_STRING_MAX)
                : '',
            lastPendingChangeStep: toNonNegativeNumber(raw.lastPendingChangeStep),
            lastStaleAttemptStep: toNonNegativeNumber(raw.lastStaleAttemptStep),
            readyPending: normalizeTrackedEntries(raw.readyPending, 'pending'),
            readyNotified: normalizeTrackedEntries(raw.readyNotified, 'notified'),
        };
    } catch {
        // degrade: 坏输入（含抛错 getter / Proxy）→ 默认值
        return defaultSessionEntry();
    }
}

/**
 * 观测一步并规划至多三个动作（顺序固定：readiness → stale → progress；readiness / stale 互斥）。
 * 纯函数：不修改任何入参、不注入、不写盘；`entry` 不含任何注入结果（由 commitMilestoneReminderAction 提交）。
 * 任何子步骤抛错 → 整体 catch 返回空计划（entry 为归一化副本，changed:false）。
 *
 * ★ 唯一口径（父里程碑节点）：`readyKeys` / `readyPending` / `readyNotified` / readiness 动作按 §5.2.3.6
 *   以 `taskReadiness.items` 的 ready 项为准（含带未勾子项的父里程碑节点 `m1`：父节点就绪是真实事件，
 *   仍进 pending、冷却满足后提醒一次、签名变化再提醒）；但父节点就绪**只代表该节点自身**，不代表其未勾
 *   子验收达标。index 拼正文时必须把父节点写成「里程碑节点 m1（未勾子验收仍未勾）」，不得说整个里程碑完成；
 *   进度行的就绪计数 / 下一项标记只数本身是未勾项的 ready 项（见 buildMilestoneProgressLine）。
 *
 * @param {any} [input]
 * @returns {{entry:object, changed:boolean, actions:object[], pendingCount:number, pendingKeys:string[], readyKeys:string[], fingerprint:string}}
 */
export function planMilestoneReminderStep(input = {}) {
    const source = isPlainObjectValue(input) ? input : {};
    let baseEntry;
    try {
        baseEntry = normalizeSessionEntry(source.entry);
    } catch {
        // degrade: entry 读取抛错（抛错 getter / Proxy）→ 默认 v3 条目
        baseEntry = defaultSessionEntry();
    }
    try {
        const { contract, ledgerEntries, taskReadiness = null } = source;
        const currentStep = toFiniteNonNegative(source.currentStep);
        const currentTurn = toFiniteNonNegative(source.currentTurn);
        const allowProgress = source.allowProgress === undefined ? true : source.allowProgress === true;

        // 步骤 A（资格）：不 eligible 时清掉就绪待处理 / 已提醒与全部计时 / 指纹（暂停期间不攒事件、恢复不补发旧行）。
        const eligible = isMilestoneReminderEligible(contract, ledgerEntries);
        const pendingItems = eligible ? collectPendingMilestoneItems(contract, ledgerEntries) : [];
        const pendingKeys = pendingItems.map((item) => item.key);
        const entry = {
            ...baseEntry,
            readyPending: baseEntry.readyPending.map((one) => ({ ...one })),
            readyNotified: baseEntry.readyNotified.map((one) => ({ ...one })),
        };
        if (!eligible) {
            entry.readyPending = [];
            entry.readyNotified = [];
            entry.lastPendingSignature = '';
            entry.lastPendingChangeStep = 0;
            entry.lastProgressFingerprint = '';
            entry.lastProgressTurn = 0;
            entry.lastProgressAt = 0;
            return {
                entry,
                changed: JSON.stringify(entry) !== JSON.stringify(baseEntry),
                actions: [],
                pendingCount: 0,
                pendingKeys: [],
                readyKeys: [],
                fingerprint: '',
            };
        }

        // 步骤 B（未勾签名）：签名变化（含首次 eligible）→ 重置陈旧计时起点。
        const pendingSignature = pendingSignatureOf(pendingItems);
        if (entry.lastPendingSignature !== pendingSignature) {
            entry.lastPendingSignature = pendingSignature;
            entry.lastPendingChangeStep = currentStep;
        }

        // 步骤 C（就绪集同步）：readyPending 存未送达事件，readyNotified 存本轮已提醒（或关闭被抑制）。
        const readyTargets = currentReadyTargets(taskReadiness);
        const readyKeys = readyTargets.map((target) => target.key);
        const readyByKey = new Map(readyTargets.map((target) => [target.key, target.taskIds]));
        const orderIndex = new Map(readyTargets.map((target, index) => [target.key, index]));

        const notifiedRetained = [];
        for (const old of entry.readyNotified) {
            if (readyByKey.has(old.key) && readyByKey.get(old.key) === old.taskIds) notifiedRetained.push({ ...old });
        }
        const notifiedKeySet = new Set(notifiedRetained.map((one) => one.key));

        const pendingRetained = [];
        const pendingSeen = new Set();
        for (const old of entry.readyPending) {
            if (!readyByKey.has(old.key)) continue; // 不再 ready（已勾 / 豁免 / 暂停 / 签名不再出现）→ 已解决，不再提醒
            if (notifiedKeySet.has(old.key)) continue; // 同签名已在已提醒 → 保持「仅一次」
            if (pendingSeen.has(old.key)) continue;
            const signature = readyByKey.get(old.key);
            pendingSeen.add(old.key);
            if (old.taskIds === signature) {
                pendingRetained.push({ ...old });
            } else {
                // 任务签名变了 → 替换为新事件（新 sinceStep）
                pendingRetained.push({ key: old.key, taskIds: signature, sinceStep: currentStep });
            }
        }
        for (const target of readyTargets) {
            if (notifiedKeySet.has(target.key) || pendingSeen.has(target.key)) continue;
            pendingSeen.add(target.key);
            pendingRetained.push({ key: target.key, taskIds: target.taskIds, sinceStep: currentStep });
        }
        pendingRetained.sort((a, b) => (orderIndex.get(a.key) ?? 0) - (orderIndex.get(b.key) ?? 0));
        entry.readyPending = normalizeTrackedEntries(pendingRetained, 'pending');
        entry.readyNotified = normalizeTrackedEntries(notifiedRetained, 'notified');

        // 步骤 D（动作选择）。
        const actions = [];
        const cooling = milestoneNudgeCoolingDown({ currentStep, lastInjectedStep: entry.lastInjectedStep });

        // readiness：有待处理就绪事件且不在冷却 → 取前至多 3 条；其余留在 readyPending，下一轮冷却满足后再提醒。
        if (entry.readyPending.length > 0 && !cooling) {
            const chosen = entry.readyPending.slice(0, MILESTONE_READY_ACTION_MAX_ITEMS);
            const notified = chosen.map((one) => ({ key: one.key, taskIds: one.taskIds }));
            const keys = chosen.map((one) => one.key);
            const taskIdList = [];
            for (const one of chosen) {
                for (const id of String(one.taskIds).split(',')) {
                    const trimmed = id.trim();
                    if (trimmed !== '' && !taskIdList.includes(trimmed)) taskIdList.push(trimmed);
                }
            }
            const teamId = isPlainObjectValue(taskReadiness) && typeof taskReadiness.teamId === 'string'
                ? taskReadiness.teamId
                : '';
            actions.push({
                type: 'readiness',
                keys,
                notified,
                reason: `任务/验证事件达标·待确认（未勾 ${keys.join('、')}；团队 ${teamId}；任务 ${taskIdList.join('、')}）`,
            });
        }

        // stale：仅当本步没有就绪动作、仍有未勾项且到点。
        if (actions.length === 0 && pendingItems.length > 0 && milestoneStaleDue({
            currentStep,
            lastPendingChangeStep: entry.lastPendingChangeStep,
            lastInjectedStep: entry.lastInjectedStep,
            lastStaleAttemptStep: entry.lastStaleAttemptStep,
        })) {
            const staleSteps = currentStep - entry.lastPendingChangeStep;
            const text = buildMilestoneStaleReminder({
                pendingItems,
                readyKeys,
                staleSteps,
                maxItems: MILESTONE_STALE_REMINDER_MAX_ITEMS,
            });
            if (text !== '') {
                actions.push({
                    type: 'stale',
                    text,
                    keys: pendingItems.map((item) => item.key),
                    reason: `陈旧兜底：已连续 ${staleSteps} 个模型步没有验收更新且仍有未勾项（未勾 ${pendingItems.map((item) => item.key).join('、')}）`,
                });
            }
        }

        // progress：回合首步（allowProgress）且指纹变化才出；不更新 lastInjected*，不占就绪 / 陈旧冷却。
        const fingerprint = milestoneProgressFingerprint({ contract, entries: ledgerEntries, taskReadiness });
        if (allowProgress && fingerprint !== '' && fingerprint !== entry.lastProgressFingerprint) {
            const line = buildMilestoneProgressLine({ contract, entries: ledgerEntries, taskReadiness });
            if (line.text !== '') {
                actions.push({
                    type: 'progress',
                    text: line.text,
                    fingerprint,
                    reason: `目标进度行（未勾 ${pendingItems.length} 项；状态变化）`,
                });
            }
        }

        return {
            entry,
            changed: JSON.stringify(entry) !== JSON.stringify(baseEntry),
            actions,
            pendingCount: pendingItems.length,
            pendingKeys,
            readyKeys,
            fingerprint,
        };
    } catch {
        // degrade: 整体失败 → 空计划（不提醒、不推进状态）
        return {
            entry: baseEntry,
            changed: false,
            actions: [],
            pendingCount: 0,
            pendingKeys: [],
            readyKeys: [],
            fingerprint: '',
        };
    }
}

/**
 * 按**实际注入结果**提交一个动作到 v3 状态项（纯函数，返回新对象，不改入参）。
 * - injected：真实注入 → 就绪 / 陈旧更新 lastInjected*；进度只更新 lastProgress*；
 * - suppressed（开关关闭）：就绪事件移入 readyNotified（不再重试）、陈旧记 lastStaleAttemptStep、进度记当前指纹，
 *   三者都**不更新** lastInjected*；
 * - 两者皆 false（decision 不可注入等）：不改任何字段，事件保留待下一步重试。
 *
 * @param {any} [input]
 * @returns {object} 归一化后的 v3 会话状态项
 */
export function commitMilestoneReminderAction(input = {}) {
    let source = {};
    let entry = defaultSessionEntry();
    try {
        source = isPlainObjectValue(input) ? input : {};
        entry = normalizeSessionEntry(source.entry);
        const action = isPlainObjectValue(source.action) ? source.action : null;
        const type = action && typeof action.type === 'string' ? action.type : '';
        if (!action || (type !== 'readiness' && type !== 'stale' && type !== 'progress')) return entry;

        const injected = source.injected === true;
        const suppressed = source.suppressed === true;
        const currentStep = toFiniteNonNegative(source.currentStep);
        const currentTurn = toFiniteNonNegative(source.currentTurn);
        const nowValue = source.now === undefined ? Date.now() : Number(source.now);
        const now = Number.isFinite(nowValue) && nowValue >= 0 ? nowValue : 0;

        if (type === 'readiness') {
            if (!injected && !suppressed) return entry;
            const keysToRemove = new Set();
            if (Array.isArray(action.keys)) {
                for (const key of action.keys) {
                    if (typeof key === 'string' && key.trim() !== '') keysToRemove.add(truncateCodepoints(key.trim(), MILESTONE_STATE_TRACK_KEY_MAX));
                }
            }
            const incoming = [];
            const notifiedInput = Array.isArray(action.notified) ? action.notified : [];
            for (const item of notifiedInput) {
                if (!isPlainObjectValue(item) || typeof item.key !== 'string' || item.key.trim() === '') continue;
                const key = truncateCodepoints(item.key.trim(), MILESTONE_STATE_TRACK_KEY_MAX);
                const taskIds = typeof item.taskIds === 'string'
                    ? truncateCodepoints(item.taskIds, MILESTONE_STATE_TRACK_TASK_IDS_MAX)
                    : '';
                incoming.push({ key, taskIds });
                keysToRemove.add(key);
            }
            // 动作已送达（或开关关闭被抑制一次）：从 pending 移除，写入 / 更新 notified（at = now）。
            entry.readyPending = entry.readyPending.filter((one) => !keysToRemove.has(one.key));
            for (const item of incoming) {
                const existing = entry.readyNotified.find((one) => one.key === item.key);
                if (existing) {
                    existing.taskIds = item.taskIds;
                    existing.at = now;
                } else {
                    entry.readyNotified.push({ key: item.key, taskIds: item.taskIds, at: now });
                }
            }
            entry.readyNotified = normalizeTrackedEntries(entry.readyNotified, 'notified');
            entry.readyPending = normalizeTrackedEntries(entry.readyPending, 'pending');
            if (injected) {
                entry.lastInjectedStep = currentStep;
                entry.lastInjectedTurn = currentTurn;
                entry.lastInjectedAt = now;
            }
            return entry;
        }

        if (type === 'stale') {
            if (!injected && !suppressed) return entry;
            entry.lastStaleAttemptStep = currentStep;
            if (injected) {
                entry.lastInjectedStep = currentStep;
                entry.lastInjectedTurn = currentTurn;
                entry.lastInjectedAt = now;
            }
            return entry;
        }

        // type === 'progress'：只写自己的 lastProgress*，永不更新 lastInjected*。
        if (!injected && !suppressed) return entry;
        entry.lastProgressFingerprint = truncateCodepoints(String(action.fingerprint ?? ''), MILESTONE_STATE_STRING_MAX);
        entry.lastProgressTurn = currentTurn;
        entry.lastProgressAt = now;
        return entry;
    } catch {
        // degrade: 坏输入 → 尽量返回归一化副本，不抛错
        try {
            return normalizeSessionEntry(source.entry);
        } catch {
            // degrade: 连归一化也失败（抛错 getter / Proxy）→ 返回默认 v3 条目
            return defaultSessionEntry();
        }
    }
}

/**
 * 规整落盘状态为 v3（坏形状回落 `{version:3, sessions:{}}`；只保留白名单键）。
 * 旧 v1 / v2 可直接读入：`stepSeq / lastInjected* / pendingFailedReminder / acceptanceFailedWatermark` 保留，
 * v3 新字段缺省为零值 / 空数组；旧 `pendingReminder` 与任何未知字段忽略丢弃，不恢复待发。
 * 幂等；`JSON.stringify` 后可直接落盘；会话键用 defineProperty 安全写入（防原型污染）。
 *
 * @param {any} raw 读盘解析后的对象。
 * @returns {{version:number, sessions: Record<string, ReturnType<typeof defaultSessionEntry>>}}
 */
export function normalizeMilestoneReminderState(raw) {
    const empty = () => ({ version: MILESTONE_REMINDER_STATE_VERSION, sessions: {} });
    try {
        if (!isPlainObjectValue(raw)) return empty();
        const source = raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)
            ? raw.sessions
            : null;
        if (source === null) return empty();
        const sessions = {};
        for (const sessionId of Object.keys(source)) {
            if (sessionId === '' || sessionId === '__proto__' || sessionId === 'constructor' || sessionId === 'prototype') continue;
            const value = source[sessionId];
            if (!isPlainObjectValue(value)) continue;
            Object.defineProperty(sessions, sessionId, {
                value: normalizeSessionEntry(value),
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return { version: MILESTONE_REMINDER_STATE_VERSION, sessions };
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return empty();
    }
}
