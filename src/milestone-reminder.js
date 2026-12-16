/**
 * 里程碑更新提醒（`milestone-reminder`）—— **纯函数模块**（零 IO、确定性、坏输入不抛错）。
 *
 * ★ 口径（docs/requirements-simplify-20261217.md §2.4）：
 *   · 证据只取助手给用户看的**最终回复正文**里的明确完成句；
 *   · 必须与当前**仍未勾选**的里程碑 / 验收条目有共有**实词**线索（泛词不算）；
 *   · 只提醒 active 且存在未勾项的目标；已勾 / 已豁免 / 已结案 / 非 active 一律不提；
 *   · 双冷却：距上次实际注入至少 24 个模型步 AND 至少 4 个 turn；
 *   · 不自动勾选、不阻断、不写任何状态（落盘与接线在 src/index.js）。
 *
 * ★ 依赖：只 import ./rules.js 的线索纯函数 / 契约纯函数与 ./ledger.js 的归约纯函数；
 *   rules.js **不** import 本模块（不成环）；本模块不 import index.js。
 *
 * @module dsh-goal-contract/milestone-reminder
 */

import {
    contractMilestones,
    latinWordsOf,
    stripCueStopWords,
    topicWordsOf,
} from './rules.js';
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
/** 一次文案最多提 2 条。 */
export const MILESTONE_REMINDER_MAX_ITEMS = 2;
/** 标题展示最多 40 码点。 */
export const MILESTONE_REMINDER_TITLE_MAX = 40;
/** 状态文件名（落在 <stateDir> 下）。 */
export const MILESTONE_REMINDER_STATE_FILE = 'milestone-reminder.json';
/** 状态文件版本。 */
export const MILESTONE_REMINDER_STATE_VERSION = 1;
/** 文案抬头。 */
export const MILESTONE_REMINDER_HEADLINE = '【里程碑更新提醒】';

/** 句级「明确完成句」的正向完成表达（子串命中，按此表唯一口径；不得只靠再加泛词放宽）。 */
export const MILESTONE_COMPLETION_MARKERS = Object.freeze([
    '已完成', '做完了', '完成了', '已交付', '交付完成',
    '已修复', '修复完成', '修好了', '已改完', '改完了',
    '已实现', '实现完成', '已通过', '验证通过', '审查通过', '测试通过',
    '全绿', '已合并', '合并完成', '已发布', '发布完成', '发版成功',
    '已上线', '上线成功',
]);

/**
 * 一句话里出现这些词即视为否定 / 失败 / 待办 / 计划 / 将来 / 不确定语境 ⇒ 整句不作为完成证据。
 * 判定是「子串出现即排除」（保守：宁可少提醒）。
 */
export const MILESTONE_SENTENCE_EXCLUDE_WORDS = Object.freeze([
    '尚未', '还未', '还没', '未完成', '没完成', '未通过', '没通过', '不通过',
    '未修复', '没修复', '未实现', '没实现', '未交付', '没交付', '未合并', '没合并',
    '失败', '报错', '红了', '不行', '不对', '不算', '不能', '无法', '没有', '没能', '未能',
    '并非', '不是', '待办', '待做', '待完成', '待修复', '待验证', '待交付', '待确认',
    '还需', '仍需', '还要', '需要继续', '接下来', '下一步', '后续', '稍后', '回头',
    '计划', '打算', '预计', '即将', '将要', '准备', '争取', '希望', '目标是',
]);

/** 问句判据（任一命中即不是完成句）；固定内部常量，不允许关闭。 */
const MILESTONE_QUESTION_MARKERS = Object.freeze([
    '?', '？', '吗', '嘛', '是否', '能否', '可否', '是不是', '有没有', '为什么',
    '怎么', '如何', '何时', '几时', '哪些', '哪个', '哪条', '哪一项', '哪项', '谁能',
    '会不会', '能不能', '可不可以',
]);

/** 泛词黑名单：只凭这些词重合不算「共有实词线索」。同时用于从线索里剔除。 */
export const MILESTONE_GENERIC_CLUES = Object.freeze([
    '完成', '已完成', '做完', '做了', '测试', '通过', '已通过', '验证', '审查', '检查',
    '修复', '修好', '实现', '合并', '发布', '上线', '交付', '全绿', '成功', '发版',
    '绿灯', '正常', '没问题', '确认', '已经', '全部', '所有', '可以', 'ok', 'pass',
    'passed', 'done', 'green', 'test', 'tests', 'passing',
]);

/** 中文二元线索里要丢弃的虚字（命中任一即丢弃那个 2 字串）。 */
const CJK_FUNCTION_CHARS = '的了着过和与及或把被就让给向对从于为而之其这那哪吗呢吧啊也都很还再又已未没不';

const GENERIC_SET = new Set(MILESTONE_GENERIC_CLUES.map((one) => String(one).toLowerCase()));
/** 泛词按长度降序排，替换时优先抹掉更长的（「已完成」先于「完成」）。 */
const GENERIC_BY_LENGTH = [...MILESTONE_GENERIC_CLUES]
    .map((one) => String(one))
    .sort((a, b) => b.length - a.length);

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * 切句并筛出「明确完成句」：返回按原文顺序的句子数组（保留句末标点；空 / 非字符串 → []）。
 *
 * @param {any} replyText 助手最终回复正文。
 * @returns {string[]}
 */
export function extractCompletionSentences(replyText) {
    try {
        if (typeof replyText !== 'string' || replyText.trim() === '') return [];
        // 按中文 / 英文句末标点（保留在句子里）与换行切分。
        const chunks = replyText.split(/(?<=[。！？!?；;])|\r?\n/u);
        const out = [];
        for (const raw of chunks) {
            const sentence = String(raw ?? '').trim();
            if (sentence === '') continue;
            if (!MILESTONE_COMPLETION_MARKERS.some((one) => sentence.includes(one))) continue;
            if (MILESTONE_QUESTION_MARKERS.some((one) => sentence.includes(one))) continue;
            if (MILESTONE_SENTENCE_EXCLUDE_WORDS.some((one) => sentence.includes(one))) continue;
            out.push(sentence);
        }
        return out;
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return [];
    }
}

/**
 * 句子 / 标题 → 共有实词线索数组（去重、保持首次出现顺序）。
 *
 * 算法（唯一一套）：
 *   ① 去掉仓内停用词（时间词 / 虚词）；
 *   ② 抹掉泛词黑名单（英文不区分大小写）；
 *   ③ 候选 = 话题词（不在泛词表）+ 拉丁 / 数字标识符（小写、≥2、不在泛词表）
 *      + 中文二元滑窗（连续汉字长度 ≥2；丢弃含虚字的、丢弃泛词）；
 *   ④ 仅保留码点长度 ≥2 的线索。
 *
 * @param {any} text 原文。
 * @returns {string[]}
 */
export function contentCluesOf(text) {
    try {
        const source = String(text ?? '');
        if (source.trim() === '') return [];
        const stripped0 = stripCueStopWords(source);
        // ② 抹掉泛词 → body（中文二元线索只从 body 里取）。
        let body = stripped0;
        for (const word of GENERIC_BY_LENGTH) {
            if (word === '') continue;
            body = body.replace(new RegExp(escapeRegExp(word), 'gi'), ' ');
        }
        const out = [];
        const seen = new Set();
        const push = (value) => {
            const clue = String(value ?? '').trim();
            if (clue === '') return;
            if (Array.from(clue).length < 2) return;
            if (seen.has(clue)) return;
            seen.add(clue);
            out.push(clue);
        };
        // 话题词。
        for (const word of topicWordsOf(stripped0)) {
            if (GENERIC_SET.has(String(word).toLowerCase())) continue;
            push(word);
        }
        // 拉丁 / 数字标识符（小写化）。
        for (const word of latinWordsOf(source)) {
            const lower = String(word).toLowerCase();
            if (Array.from(lower).length < 2) continue;
            if (GENERIC_SET.has(lower)) continue;
            push(lower);
        }
        // 中文二元线索：每一段连续汉字（长度 ≥ 2）取相邻 2 字滑窗。
        for (const run of body.match(/[\u4e00-\u9fff]{2,}/gu) ?? []) {
            const chars = Array.from(run);
            for (let i = 0; i + 1 < chars.length; i += 1) {
                const bigram = chars[i] + chars[i + 1];
                if (Array.from(bigram).length < 2) continue;
                if ([...bigram].some((ch) => CJK_FUNCTION_CHARS.includes(ch))) continue;
                if (GENERIC_SET.has(bigram)) continue;
                push(bigram);
            }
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
 * 句级匹配：对每个明确完成句与每个 pending 条目做共有实词线索匹配。
 * 返回命中条目（每项附 sentence / sharedClues / score），按 score 降序、最长共有线索码点数降序、
 * pending 原顺序升序排序，最多截取 MILESTONE_REMINDER_MAX_ITEMS 条；无命中 → []。
 *
 * @param {{replyText?: any, pending?: any[]}} [input]
 * @returns {Array<{key:string,kind:string,milestoneId:string,acceptanceId:string,title:string,sentence:string,sharedClues:string[],score:number}>}
 */
export function matchPendingMilestones({ replyText, pending } = {}) {
    try {
        const items = Array.isArray(pending) ? pending : [];
        if (items.length === 0) return [];
        const sentences = extractCompletionSentences(replyText);
        if (sentences.length === 0) return [];
        const candidates = [];
        items.forEach((item, pendingIndex) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) return;
            const key = String(item.key ?? '').trim();
            if (key === '') return;
            const titleClues = new Set(contentCluesOf(item.title));
            if (titleClues.size === 0) return;
            let best = null;
            sentences.forEach((sentence, sentenceIndex) => {
                const sentenceClues = contentCluesOf(sentence);
                const shared = sentenceClues.filter((clue) => titleClues.has(clue));
                if (shared.length === 0) return;
                const score = shared.length;
                const longest = shared.reduce((max, clue) => Math.max(max, Array.from(clue).length), 0);
                const better = best === null
                    || score > best.score
                    || (score === best.score && longest > best.longest)
                    || (score === best.score && longest === best.longest && sentenceIndex < best.sentenceIndex);
                if (!better) return;
                best = { sentence, sentenceIndex, shared, score, longest };
            });
            if (best === null) return;
            candidates.push({
                pendingIndex,
                match: {
                    key: String(item.key),
                    kind: String(item.kind ?? ''),
                    milestoneId: String(item.milestoneId ?? ''),
                    acceptanceId: String(item.acceptanceId ?? ''),
                    title: String(item.title ?? ''),
                    sentence: best.sentence,
                    sharedClues: best.shared,
                    score: best.score,
                },
                longest: best.longest,
            });
        });
        candidates.sort((a, b) => (
            (b.match.score - a.match.score)
            || (b.longest - a.longest)
            || (a.pendingIndex - b.pendingIndex)
        ));
        return candidates.slice(0, MILESTONE_REMINDER_MAX_ITEMS).map((one) => one.match);
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return [];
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

function displayTitleOf(item) {
    const raw = String(item?.title ?? '').trim();
    const fallback = String(item?.milestoneId ?? '').trim()
        || String(item?.acceptanceId ?? '').trim()
        || '（未命名）';
    const titleStr = raw !== '' ? raw : fallback;
    const points = Array.from(titleStr);
    if (points.length > MILESTONE_REMINDER_TITLE_MAX) {
        return `${points.slice(0, MILESTONE_REMINDER_TITLE_MAX - 1).join('')}…`;
    }
    return titleStr;
}

function idsLabelOf(item) {
    const milestoneId = String(item?.milestoneId ?? '');
    if (String(item?.kind ?? '') === 'acceptance') {
        return `milestoneId="${milestoneId}", acceptanceId="${String(item?.acceptanceId ?? '')}"`;
    }
    return `milestoneId="${milestoneId}"`;
}

/**
 * 生成注入文案（逐字模板）；matches 为空 → ''。只取排序后的前 2 条。
 *
 * @param {any} matches 命中条目数组。
 * @returns {string}
 */
export function milestoneReminderText(matches) {
    try {
        const list = Array.isArray(matches)
            ? matches.filter((one) => one && typeof one === 'object' && !Array.isArray(one))
            : [];
        if (list.length === 0) return '';
        const picked = list.slice(0, MILESTONE_REMINDER_MAX_ITEMS);
        if (picked.length === 1) {
            const item = picked[0];
            return `${MILESTONE_REMINDER_HEADLINE}你刚才说的事已完成，但「${displayTitleOf(item)}」还没勾选：`
                + `请核对后用 goal_milestone(action:"accept") 并附证据（${idsLabelOf(item)}）；不自动勾选，也不阻断。`;
        }
        const [first, second] = picked;
        return `${MILESTONE_REMINDER_HEADLINE}你刚才说的事已完成，但「${displayTitleOf(first)}」和「${displayTitleOf(second)}」还没勾选：`
            + `请逐条核对后用 goal_milestone(action:"accept") 并附证据（${idsLabelOf(first)}；${idsLabelOf(second)}）；不自动勾选，也不阻断。`;
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return '';
    }
}

function toNonNegativeNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
    return value;
}

/**
 * 规整落盘状态（坏形状回落 {version:1, sessions:{}}；只保留白名单键与非负有限数值）。
 *
 * @param {any} raw 读盘解析后的对象。
 * @returns {{version:number, sessions: Record<string, {stepSeq:number,lastInjectedStep:number,lastInjectedTurn:number,lastInjectedAt:number}>}}
 */
export function normalizeMilestoneReminderState(raw) {
    const empty = { version: MILESTONE_REMINDER_STATE_VERSION, sessions: {} };
    try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
        const source = raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions)
            ? raw.sessions
            : null;
        if (source === null) return empty;
        const sessions = {};
        for (const sessionId of Object.keys(source)) {
            if (sessionId === '' || sessionId === '__proto__' || sessionId === 'constructor' || sessionId === 'prototype') continue;
            const value = source[sessionId];
            if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
            Object.defineProperty(sessions, sessionId, {
                value: {
                    stepSeq: toNonNegativeNumber(value.stepSeq),
                    lastInjectedStep: toNonNegativeNumber(value.lastInjectedStep),
                    lastInjectedTurn: toNonNegativeNumber(value.lastInjectedTurn),
                    lastInjectedAt: toNonNegativeNumber(value.lastInjectedAt),
                },
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
        return { version: MILESTONE_REMINDER_STATE_VERSION, sessions };
    } catch {
        // degrade: 坏输入降级为空结果，不抛错
        return empty;
    }
}
