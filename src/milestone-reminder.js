/**
 * 里程碑提醒（`milestone-reminder`）—— **纯函数模块**（零 IO、确定性、坏输入不抛错）。
 *
 * ★ 现行口径（状态 v4；旧 24 步 / 4 turn 完成句等导出仅作兼容保留，不再驱动运行层）：
 *   · 陈旧兜底：目标 active + started 且有未勾项；距未勾清单最近变化（首次为首次具备资格）
 *     至少 24 个模型步 AND 至少 3 个轮次；且距上次实际注入（或关闭被抑制的尝试）
 *     同样至少 24 步 AND 3 轮 → 带未勾清单的【里程碑更新提醒·兜底】提醒一次；
 *   · 目标收尾确认提醒：目标 active + started、至少有一条里程碑/验收项、所有条目已勾选或豁免、
 *     且目标尚未真正标记完成（complete-requested 等用户确认仍算未完成）→ 全部勾选后的
 *     下一个模型步立即提醒一次【目标收尾确认提醒】；之后距上次实际提醒至少 24 步 AND 3 轮
 *     再提醒，直到目标真正完成才停止；中途新增未完成项则本条暂停，再次全部勾完重新触发；
 *   · 不向对话注入就绪提醒或进度行；`已达标·待确认` 只作为任务侧证据标签保留在面板 /
 *     goal_milestone(list)，并可作陈旧兜底未勾清单里已就绪项的标注；
 *   · 开关关闭时不注入、不补发、不更新实际注入时间；关闭被抑制时记一次尝试，重开不补发；
 *   · 本模块只产出 Plan / 提交后的状态，不注入、不写盘；不自动勾选、不改账本；
 *   · 旧导出（完成句切句、24/4 冷却、固定 179 字更新文案、未过提醒文案）保留供旧调用方引用，语义不变。
 *
 * ★ 依赖：只 import ./rules.js 的契约纯函数与 ./ledger.js 的归约纯函数；
 *   rules.js **不** import 本模块（不成环）；本模块不 import index.js。
 *
 * @module dsh-goal-contract/milestone-reminder
 */

import { contractMilestones } from './rules.js';
import {
    reduceAcceptanceState,
    reduceGoalState,
} from './ledger.js';

/** 注入类名（唯一；与 rules.js 的 INJECTION_TOGGLE_CLASSES、client 的镜像同名）。 */
export const MILESTONE_REMINDER_CLASS = 'milestone-reminder';
/** 旧完备提醒（24 步 / 4 turn）纯函数兼容常量：仅 milestoneReminderCoolingDown 使用，不驱动运行层。 */
export const MILESTONE_REMINDER_MIN_STEPS = 24;
/** 旧完备提醒（24 步 / 4 turn）纯函数兼容常量：仅 milestoneReminderCoolingDown 使用，不驱动运行层。 */
export const MILESTONE_REMINDER_MIN_TURNS = 4;
/** 状态文件名（落在 <stateDir> 下）。 */
export const MILESTONE_REMINDER_STATE_FILE = 'milestone-reminder.json';
/** 状态文件版本（v4：移除就绪/进度状态；v1/v2/v3 可读，未知字段归一化时丢弃）。 */
export const MILESTONE_REMINDER_STATE_VERSION = 4;
/** 陈旧兜底：首次/未勾清单变化后至少等待的模型步数。 */
export const MILESTONE_STALE_MIN_STEPS = 24;
/** 陈旧兜底：首次/未勾清单变化后至少等待的轮次数。 */
export const MILESTONE_STALE_MIN_TURNS = 3;
/** 目标收尾确认提醒：两次实际提醒之间至少间隔的模型步数。 */
export const MILESTONE_CLOSURE_MIN_STEPS = 24;
/** 目标收尾确认提醒：两次实际提醒之间至少间隔的轮次数。 */
export const MILESTONE_CLOSURE_MIN_TURNS = 3;
/** 陈旧兜底提醒抬头。 */
export const MILESTONE_STALE_REMINDER_HEADLINE = '【里程碑更新提醒·兜底】';
/** 陈旧兜底文案列出的未勾项上限。 */
export const MILESTONE_STALE_REMINDER_MAX_ITEMS = 5;
/** 陈旧兜底文案最大 Unicode 码点数。 */
export const MILESTONE_STALE_REMINDER_MAX_CODEPOINTS = 800;
/** 任务侧证据就绪的显示标签（逐字；与 task-readiness.js 的 TASK_READINESS_LABEL 必须一致，由各自单测断言）。 */
const MILESTONE_TASK_READY_LABEL = '已达标·待确认';
/** 陈旧兜底最多列出的条数硬上限（入参 maxItems 夹在 1..10）。 */
const MILESTONE_STALE_REMINDER_MAX_ITEMS_CEILING = 10;
/** 状态里字符串字段的长度上限（Unicode 码点）。 */
const MILESTONE_STATE_STRING_MAX = 128;
/** 陈旧兜底里就绪项 key 的长度上限（Unicode 码点）。 */
const MILESTONE_READY_KEY_MAX = 80;
/** 文案抬头。 */
export const MILESTONE_REMINDER_HEADLINE = '【里程碑更新提醒】';
/** 目标收尾确认提醒抬头。 */
export const MILESTONE_CLOSURE_REMINDER_HEADLINE = '【目标收尾确认提醒】';
/** 目标收尾确认提醒文案（逐字；软提醒：先向用户确认是否收尾，不得自行标完成）。 */
export const MILESTONE_CLOSURE_REMINDER_TEXT = `${MILESTONE_CLOSURE_REMINDER_HEADLINE}所有里程碑都已勾选，但目标还没有标记为完成。\n请先向用户确认：这项工作是否已经全部完成？还有没有需要补充的内容，或需要新增的里程碑？\n如果有新增，请用 goal_milestone(action:"add") 把新增的里程碑加进去，再继续推进；\n如果用户确认已经完成，再按既有流程完成目标。需要用户拍板时，可以用 goal_ask 挂起问题。\n不要自行把目标标成完成。`;
/** 未过提醒抬头。 */
export const MILESTONE_FAILED_REMINDER_HEADLINE = '【里程碑未过提醒】';
/** 旧里程碑更新提醒文案（逐字，仅导出兼容，不再驱动运行层）。 */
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
 * 统计契约里至少有多少条「里程碑 / 验收项」（用于收尾确认提醒的「至少一条」门槛）。
 * 带验收子项的里程碑只数验收子项；不带验收的独立里程碑数它自己。
 *
 * @param {any} contract 契约。
 * @returns {number}
 */
export function countMilestoneReminderItems(contract) {
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return 0;
        const owners = contractMilestones(contract);
        if (!Array.isArray(owners)) return 0;
        let total = 0;
        for (const owner of owners) {
            if (!owner || typeof owner !== 'object') continue;
            const acceptance = Array.isArray(owner.acceptance) ? owner.acceptance : [];
            if (acceptance.length > 0) {
                total += acceptance.filter((entry) => entry && typeof entry === 'object').length;
            } else {
                total += 1;
            }
        }
        return total;
    } catch {
        // degrade: 坏输入按 0 条处理，不抛错
        return 0;
    }
}

/** 目标 active 且 started（已真正声明/修订过契约）。 */
function goalActiveStarted(entries) {
    const goalState = reduceGoalState(Array.isArray(entries) ? entries : []);
    return goalState?.state === 'active' && goalState?.started === true;
}

/**
 * 陈旧兜底资格：目标 active + started 且存在未勾项。
 *
 * @param {any} contract 契约。
 * @param {any[]} entries 账本条目。
 * @returns {boolean}
 */
export function isMilestoneReminderEligible(contract, entries) {
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return false;
        if (collectPendingMilestoneItems(contract, entries).length === 0) return false;
        return goalActiveStarted(entries);
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return false;
    }
}

/**
 * 目标收尾确认资格：目标 active + started、至少有一条里程碑/验收项、
 * 所有条目都已勾选或豁免（没有未勾项），且目标尚未标记完成
 * （已提交完成申请等待用户确认时状态仍为 active，仍算未完成，照常提醒）。
 *
 * @param {any} contract 契约。
 * @param {any[]} entries 账本条目。
 * @returns {boolean}
 */
export function isClosureReminderEligible(contract, entries) {
    try {
        if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return false;
        if (countMilestoneReminderItems(contract) === 0) return false;
        if (collectPendingMilestoneItems(contract, entries).length !== 0) return false;
        return goalActiveStarted(entries);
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

/**
 * 从 taskReadiness（可空 / 坏）取当前 ready 目标的 key（只用于陈旧兜底清单里标注已就绪项）。
 *
 * @returns {string[]}
 */
function currentReadyKeys(taskReadiness) {
    const items = isPlainObjectValue(taskReadiness) && Array.isArray(taskReadiness.items) ? taskReadiness.items : [];
    const seen = new Set();
    const out = [];
    for (const item of items) {
        try {
            if (!isPlainObjectValue(item) || item.state !== 'ready') continue;
            const rawKey = item.targetKey;
            if (typeof rawKey !== 'string' || rawKey.trim() === '') continue;
            const key = truncateCodepoints(rawKey.trim(), MILESTONE_READY_KEY_MAX);
            if (key === '' || seen.has(key)) continue;
            seen.add(key);
            out.push(key);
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

/** 双维冷却：距 from 至少 minSteps 个模型步 AND 至少 minTurns 个轮次。 */
function elapsedAtLeast(currentStep, currentTurn, fromStep, fromTurn, minSteps, minTurns) {
    if (!Number.isFinite(currentStep) || !Number.isFinite(currentTurn)) return false;
    if (!Number.isFinite(fromStep) || !Number.isFinite(fromTurn)) return false;
    return (currentStep - fromStep) >= minSteps && (currentTurn - fromTurn) >= minTurns;
}

function positiveOrZero(value) {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * 陈旧兜底是否到点（不抛错）：
 *   · 未勾清单自 lastPendingChangeStep / lastPendingChangeTurn 起至少 24 步 AND 3 轮；
 *   · 且距上一次实际注入（lastInjectedStep/Turn）或关闭被抑制的尝试
 *     （lastStaleAttemptStep/Turn）两者较晚者至少 24 步 AND 3 轮。
 *
 * @param {any} [input]
 * @returns {boolean}
 */
export function milestoneStaleDue(input = {}) {
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const current = Number(source.currentStep);
        const currentTurn = Number(source.currentTurn);
        const change = Number(source.lastPendingChangeStep);
        const changeTurn = Number(source.lastPendingChangeTurn);
        if (!Number.isFinite(current) || !Number.isFinite(currentTurn)) return false;
        if (!Number.isFinite(change) || !Number.isFinite(changeTurn) || change <= 0) return false;
        if (!elapsedAtLeast(current, currentTurn, change, changeTurn, MILESTONE_STALE_MIN_STEPS, MILESTONE_STALE_MIN_TURNS)) return false;
        const stepFloor = Math.max(positiveOrZero(source.lastInjectedStep), positiveOrZero(source.lastStaleAttemptStep));
        const turnFloor = Math.max(positiveOrZero(source.lastInjectedTurn), positiveOrZero(source.lastStaleAttemptTurn));
        return elapsedAtLeast(current, currentTurn, stepFloor, turnFloor, MILESTONE_STALE_MIN_STEPS, MILESTONE_STALE_MIN_TURNS);
    } catch {
        // degrade: 坏输入不抛错、不认定到点
        return false;
    }
}

/**
 * 目标收尾确认提醒的后续复提醒是否到点：
 * 距上次实际注入（lastInjectedStep/Turn）或关闭被抑制的尝试
 * （lastClosureAttemptStep/Turn）两者较晚者至少 24 步 AND 3 轮。
 * （本轮次的「首次即时」由 planner 的 closureEpisodeActive 判断，不走本函数。）
 *
 * @param {any} [input]
 * @returns {boolean}
 */
export function milestoneClosureReminderDue(input = {}) {
    try {
        const source = isPlainObjectValue(input) ? input : {};
        const current = Number(source.currentStep);
        const currentTurn = Number(source.currentTurn);
        if (!Number.isFinite(current) || !Number.isFinite(currentTurn)) return false;
        const stepFloor = Math.max(positiveOrZero(source.lastInjectedStep), positiveOrZero(source.lastClosureAttemptStep));
        const turnFloor = Math.max(positiveOrZero(source.lastInjectedTurn), positiveOrZero(source.lastClosureAttemptTurn));
        return elapsedAtLeast(current, currentTurn, stepFloor, turnFloor, MILESTONE_CLOSURE_MIN_STEPS, MILESTONE_CLOSURE_MIN_TURNS);
    } catch {
        // degrade: 坏输入不抛错、不认定到点
        return false;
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

/** 会话状态项默认值（v4）。每次返回新对象。 */
function defaultSessionEntry() {
    return {
        stepSeq: 0,
        lastInjectedStep: 0,
        lastInjectedTurn: 0,
        lastInjectedAt: 0,
        pendingFailedReminder: false,
        acceptanceFailedWatermark: -1,
        lastPendingSignature: '',
        lastPendingChangeStep: 0,
        lastPendingChangeTurn: 0,
        lastStaleAttemptStep: 0,
        lastStaleAttemptTurn: 0,
        closureEpisodeActive: false,
        lastClosureAttemptStep: 0,
        lastClosureAttemptTurn: 0,
    };
}

/** 规整单个会话的 v4 状态项（坏 / 缺 → 默认值；只保留白名单键；旧就绪/进度字段丢弃）。 */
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
            lastPendingSignature: typeof raw.lastPendingSignature === 'string'
                ? truncateCodepoints(raw.lastPendingSignature, MILESTONE_STATE_STRING_MAX)
                : '',
            lastPendingChangeStep: toNonNegativeNumber(raw.lastPendingChangeStep),
            lastPendingChangeTurn: toNonNegativeNumber(raw.lastPendingChangeTurn),
            lastStaleAttemptStep: toNonNegativeNumber(raw.lastStaleAttemptStep),
            lastStaleAttemptTurn: toNonNegativeNumber(raw.lastStaleAttemptTurn),
            closureEpisodeActive: raw.closureEpisodeActive === true,
            lastClosureAttemptStep: toNonNegativeNumber(raw.lastClosureAttemptStep),
            lastClosureAttemptTurn: toNonNegativeNumber(raw.lastClosureAttemptTurn),
        };
    } catch {
        // degrade: 坏输入（含抛错 getter / Proxy）→ 默认值
        return defaultSessionEntry();
    }
}

/**
 * 观测一步并规划至多一个提醒动作（陈旧兜底、目标收尾确认提醒二选一；互斥）。
 * 纯函数：不修改任何入参、不注入、不写盘；`entry` 不含任何注入结果（由 commitMilestoneReminderAction 提交）。
 * 任何子步骤抛错 → 整体 catch 返回空计划（entry 为归一化副本，changed:false）。
 *
 * @param {any} [input]
 * @returns {{entry:object, changed:boolean, actions:object[], pendingCount:number, pendingKeys:string[], readyKeys:string[]}}
 */
export function planMilestoneReminderStep(input = {}) {
    const source = isPlainObjectValue(input) ? input : {};
    let baseEntry;
    try {
        baseEntry = normalizeSessionEntry(source.entry);
    } catch {
        // degrade: entry 读取抛错（抛错 getter / Proxy）→ 默认 v4 条目
        baseEntry = defaultSessionEntry();
    }
    try {
        const { contract, ledgerEntries, taskReadiness = null } = source;
        const currentStep = toFiniteNonNegative(source.currentStep);
        const currentTurn = toFiniteNonNegative(source.currentTurn);
        const entry = { ...baseEntry };
        const staleEligible = isMilestoneReminderEligible(contract, ledgerEntries);
        const closureEligible = isClosureReminderEligible(contract, ledgerEntries);
        const readyKeys = currentReadyKeys(taskReadiness);

        // 两者都不具备资格：清掉未勾清单计时与收尾确认事件状态（暂停期间不攒事件、恢复不补发旧提醒）。
        if (!staleEligible && !closureEligible) {
            entry.lastPendingSignature = '';
            entry.lastPendingChangeStep = 0;
            entry.lastPendingChangeTurn = 0;
            entry.closureEpisodeActive = false;
            entry.lastClosureAttemptStep = 0;
            entry.lastClosureAttemptTurn = 0;
            return {
                entry,
                changed: JSON.stringify(entry) !== JSON.stringify(baseEntry),
                actions: [],
                pendingCount: 0,
                pendingKeys: [],
                readyKeys: [],
            };
        }

        const actions = [];

        // 目标收尾确认：全部条目已勾选/豁免且目标未真正完成。
        if (closureEligible) {
            // 没有未勾项 → 未勾计时归零；收尾提醒有自己的事件状态。
            entry.lastPendingSignature = '';
            entry.lastPendingChangeStep = 0;
            entry.lastPendingChangeTurn = 0;
            const firstOfEpisode = entry.closureEpisodeActive !== true;
            if (firstOfEpisode || milestoneClosureReminderDue({
                currentStep,
                currentTurn,
                lastInjectedStep: entry.lastInjectedStep,
                lastInjectedTurn: entry.lastInjectedTurn,
                lastClosureAttemptStep: entry.lastClosureAttemptStep,
                lastClosureAttemptTurn: entry.lastClosureAttemptTurn,
            })) {
                actions.push({
                    type: 'closure',
                    text: MILESTONE_CLOSURE_REMINDER_TEXT,
                    keys: [],
                    reason: '目标收尾确认提醒：全部里程碑已完成·待用户确认是否收尾',
                });
            }
            return {
                entry,
                changed: JSON.stringify(entry) !== JSON.stringify(baseEntry),
                actions,
                pendingCount: 0,
                pendingKeys: [],
                readyKeys,
            };
        }

        // 陈旧兜底：有未勾项。离开收尾态（含中途新增未完成里程碑）→ 清除收尾事件状态，
        // 再次全部勾完时按「首次事件」重新触发；未勾签名变化（含首次具备资格）→ 重置步/轮计时。
        entry.closureEpisodeActive = false;
        entry.lastClosureAttemptStep = 0;
        entry.lastClosureAttemptTurn = 0;
        const pendingItems = collectPendingMilestoneItems(contract, ledgerEntries);
        const pendingKeys = pendingItems.map((item) => item.key);
        const pendingSignature = pendingSignatureOf(pendingItems);
        if (entry.lastPendingSignature !== pendingSignature) {
            entry.lastPendingSignature = pendingSignature;
            entry.lastPendingChangeStep = currentStep;
            entry.lastPendingChangeTurn = currentTurn;
        }
        if (pendingItems.length > 0 && milestoneStaleDue({
            currentStep,
            currentTurn,
            lastPendingChangeStep: entry.lastPendingChangeStep,
            lastPendingChangeTurn: entry.lastPendingChangeTurn,
            lastInjectedStep: entry.lastInjectedStep,
            lastInjectedTurn: entry.lastInjectedTurn,
            lastStaleAttemptStep: entry.lastStaleAttemptStep,
            lastStaleAttemptTurn: entry.lastStaleAttemptTurn,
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
                    keys: pendingKeys,
                    reason: `陈旧兜底：已连续 ${staleSteps} 个模型步没有验收更新且仍有未勾项（未勾 ${pendingKeys.join('、')}）`,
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
        };
    }
}

/**
 * 按**实际注入结果**提交一个动作到 v4 状态项（纯函数，返回新对象，不改入参）。
 * - injected：真实注入 → 更新 lastInjectedStep/Turn/At；陈旧记 attempt，收尾标记本事件已送达并记 attempt；
 * - suppressed（开关关闭）：写一次 attempt 抑制标记，**不更新** lastInjected*；收尾事件标记为已处理（重开不补发）；
 * - 两者皆 false（decision 不可注入等）：不改任何字段，动作保留待下一步重试。
 *
 * @param {any} [input]
 * @returns {object} 归一化后的 v4 会话状态项
 */
export function commitMilestoneReminderAction(input = {}) {
    let source = {};
    let entry = defaultSessionEntry();
    try {
        source = isPlainObjectValue(input) ? input : {};
        entry = normalizeSessionEntry(source.entry);
        const action = isPlainObjectValue(source.action) ? source.action : null;
        const type = action && typeof action.type === 'string' ? action.type : '';
        if (!action || (type !== 'stale' && type !== 'closure')) return entry;

        const injected = source.injected === true;
        const suppressed = source.suppressed === true;
        if (!injected && !suppressed) return entry;

        const currentStep = toFiniteNonNegative(source.currentStep);
        const currentTurn = toFiniteNonNegative(source.currentTurn);
        const nowValue = source.now === undefined ? Date.now() : Number(source.now);
        const now = Number.isFinite(nowValue) && nowValue >= 0 ? nowValue : 0;

        if (type === 'stale') {
            entry.lastStaleAttemptStep = currentStep;
            entry.lastStaleAttemptTurn = currentTurn;
            if (injected) {
                entry.lastInjectedStep = currentStep;
                entry.lastInjectedTurn = currentTurn;
                entry.lastInjectedAt = now;
            }
            return entry;
        }

        // type === 'closure'
        entry.closureEpisodeActive = true;
        entry.lastClosureAttemptStep = currentStep;
        entry.lastClosureAttemptTurn = currentTurn;
        if (injected) {
            entry.lastInjectedStep = currentStep;
            entry.lastInjectedTurn = currentTurn;
            entry.lastInjectedAt = now;
        }
        return entry;
    } catch {
        // degrade: 坏输入 → 尽量返回归一化副本，不抛错
        try {
            return normalizeSessionEntry(source.entry);
        } catch {
            // degrade: 连归一化也失败（抛错 getter / Proxy）→ 返回默认 v4 条目
            return defaultSessionEntry();
        }
    }
}

/**
 * 规整落盘状态为 v4（坏形状回落 `{version:4, sessions:{}}`；只保留白名单键）。
 * 旧 v1 / v2 / v3 可直接读入：`stepSeq / lastInjected* / pendingFailedReminder / acceptanceFailedWatermark /
 * lastPendingSignature / lastPendingChangeStep / lastStaleAttemptStep` 保留；旧就绪/进度字段
 * （readyPending / readyNotified / lastProgress* 等）与任何未知字段忽略丢弃，不恢复待发。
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
