/**
 * 「待答问题的答案」怎么变成一条**用户消息**，又怎么**送回模型**。
 *
 * ★ 为什么单独一份（本仓已有 steer 写法可照抄）：
 *   src/index.js 约 9775 行的 `onBreak` 里已经有一份稳的写法：
 *       agent.steer({ id: randomUUID(), role: 'user', source: { kind: 'system' },
 *                      content: [{ type: 'text', text }] })
 *   —— **id 必须非空**（缺 id 会让整条会话被判 corrupt：宿主校验
 *      `assertMessageEventShape` 要求 data.id 是非空字符串）。
 *   本文件把那套形状**参数化**：来源标记、callId、outcome 都由调用方给，
 *   正文按「原问题 + 用户的回答」逐条拼出来。
 *
 * ★ 来源标记刻意与官方错开：
 *   官方用 `user-question-reply`，本插件用 `goal-question-reply`
 *   （与 src/projection.js 的 GOAL_QUESTION_REPLY_KIND 同一份）——
 *   两份投影各认各的，不会互相误判；而且宿主把这条消息记成 user/message 事件时，
 *   本插件自己的投影正好靠 source.kind + source.callId 把那条提问标成「已答」。
 *
 * ★ 正文为什么这么写（模型要能对得上号）：
 *   ① 先说清「这是用户对你**之前那个提问**的回答」—— 不然模型会当成新一轮提问；
 *   ② **逐条**列出原问题原文 + 用户的回答（原问题一字不改，答案取 selected 与 custom）；
 *   ③ 结尾一句「没答的题不要再问」—— 用户没答的题不许模型反复追着问。
 *
 * ★ 这个文件**不碰宿主服务**（agents / 投影 / 路由都在调用方那边）：
 *   agent 由调用方给进来，pending 清单也由调用方给进来 —— 所以整份逻辑可单测。
 *
 * @module dsh-goal-contract/answer-steer
 */

import { randomUUID } from 'node:crypto';

/** 本插件自己的「用户答复了」来源标记（官方用 user-question-reply，刻意错开）。 */
export const ANSWER_SOURCE_KIND = 'goal-question-reply';

/** 会话已经不在运行（agent 取不到 / 没有 steer）—— 答案送不进去。 */
export const ANSWER_ERROR_NO_SESSION = '这个会话已经不在运行，答案发不进去';

/** 那条提问已经不在待答清单里（已经答过了 / 过期了）。 */
export const ANSWER_ERROR_NOT_PENDING = '这个问题已经不在待答清单里';

/** 发送失败时的原因前缀（后面接具体原因）。 */
export const ANSWER_ERROR_SEND_FAILED = '答案发送失败：';

/**
 * 把一条答案（selected + custom）压成一行人话。
 *
 * @param {any} entry 客户端送来的一条答案 `{ id, selected?, custom? }`。
 * @returns {string} 一行中文（什么都没填时给一句占位，不静默丢掉这条）。
 */
function answerLineOf(entry) {
    const parts = [];
    const selected = Array.isArray(entry?.selected) ? entry.selected : [];
    const labels = selected
        .map((one) => (typeof one === 'string' ? one : String(one?.label ?? '')))
        .map((one) => one.trim())
        .filter((one) => one !== '');
    if (labels.length > 0) parts.push(labels.join('、'));
    const custom = typeof entry?.custom === 'string' ? entry.custom.trim() : '';
    if (custom !== '') parts.push(`用户补充：${custom}`);
    if (parts.length === 0) return '（用户没有回答这一条）';
    return parts.join('；');
}

/**
 * 造一条「用户答复」的用户消息（**纯函数**：不碰宿主、不读文件、不发消息）。
 *
 * ★ 形状照抄本仓既有的 steer 写法（见文件头）：
 *   `{ id, role: 'user', source, content: [{ type: 'text', text }] }`
 *   —— id 必填且非空（缺了会话会被判 corrupt）。
 *
 * @param {{callId?: string, questions?: any[], answers?: any[]}} input
 *   `callId`：那条提问的调用 id（回写到 source，投影靠它把这条标成「已答」）。
 *   `questions`：原问题清单（`{ id, question, detail? }`）——**原问题一字不改**地引用。
 *   `answers`：用户的回答（`{ id, selected?, custom? }`）。
 * @returns {{id: string, role: string, source: object, content: Array<{type: string, text: string}>}}
 */
export function buildAnswerMessage({ callId, questions, answers } = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const given = Array.isArray(answers) ? answers : [];
    const answerById = new Map();
    for (const one of given) {
        const id = String(one?.id ?? '').trim();
        if (id !== '') answerById.set(id, one);
    }
    const lines = [];
    lines.push('【用户答复】下面是用户对你**之前那个提问**的回答（不是新的问题）：');
    lines.push('');
    let index = 0;
    const used = new Set();
    for (const one of list) {
        index += 1;
        const id = String(one?.id ?? '').trim();
        const original = typeof one?.question === 'string' ? one.question : '';
        const detail = typeof one?.detail === 'string' ? one.detail : '';
        const answer = answerById.get(id);
        if (id !== '') used.add(id);
        lines.push(`${index}. 原问题（id: ${id}）：`);
        lines.push(`   ${original !== '' ? original : '（这条问题没有正文）'}`);
        if (detail !== '') lines.push(`   说明：${detail}`);
        lines.push(`   用户的回答：${answer ? answerLineOf(answer) : '（用户没有回答这一条）'}`);
        lines.push('');
    }
    // ★ 面板送来的答案里出现了清单外的问题 id —— **不许悄悄丢掉用户说的话**。
    const extra = given.filter((one) => {
        const id = String(one?.id ?? '').trim();
        return id !== '' && !used.has(id);
    });
    if (extra.length > 0) {
        lines.push(`另外还有 ${extra.length} 条回答没有对应的问题（原问题清单里找不到）：`);
        for (const one of extra) {
            lines.push(`   id ${String(one?.id ?? '')}：${answerLineOf(one)}`);
        }
        lines.push('');
    }
    if (index === 0 && extra.length === 0) {
        lines.push('（这次没有可回传的答案内容）');
        lines.push('');
    }
    lines.push('★ 用户没有回答的题不要再问一遍，按现有信息继续做。');
    return {
        id: randomUUID(),
        role: 'user',
        source: {
            kind: ANSWER_SOURCE_KIND,
            callId: String(callId ?? ''),
            outcome: 'answered',
        },
        content: [{ type: 'text', text: lines.join('\n') }],
    };
}

/**
 * 把用户的答案**用 agent.steer 当一条用户消息送回模型**。
 *
 * ★ 三条硬规矩（每一条都**不抛**——抛出来会打穿路由）：
 *   ① agent 取不到 / 没有 steer ⇒ 会话不在运行 ⇒ 回中文错误（400）。
 *   ② 待答清单里**没有**这条 callId（已答 / 过期）⇒ 回中文错误（404）。
 *   ③ steer 抛错 ⇒ 回中文错误（400）。
 * ★ 成功 ⇒ { ok: true }。
 *
 * @param {{agent?: any, pending?: any[], callId?: string, answers?: any[]}} input
 *   `agent`：宿主那个会话句柄（**由调用方取**，这个函数不查表）。
 *   `pending`：该会话的待答问题清单（投影状态里的 `pending` 数组）。
 *   `callId`：那条提问的调用 id。
 *   `answers`：用户的回答。
 * @returns {{ok: boolean, error?: string, status?: number}}
 */
export function deliverAnswer({ agent, pending, callId, answers } = {}) {
    const targetCallId = typeof callId === 'string' ? callId.trim() : '';
    // ① 会话还在不在。
    if (!agent || typeof agent.steer !== 'function') {
        return { ok: false, error: ANSWER_ERROR_NO_SESSION, status: 400 };
    }
    // ② 那条提问还在不在待答清单里。
    const list = Array.isArray(pending) ? pending : [];
    const entry = list.find((one) => (
        one && String(one?.callId ?? '') === targetCallId
        && String(one?.status ?? 'pending') === 'pending'
    ));
    if (!entry) {
        return { ok: false, error: ANSWER_ERROR_NOT_PENDING, status: 404 };
    }
    // ③ 造消息 → steer（**只走这一条路**，不再走引导文案注入）。
    try {
        const message = buildAnswerMessage({
            callId: targetCallId,
            questions: Array.isArray(entry?.questions) ? entry.questions : [],
            answers: Array.isArray(answers) ? answers : [],
        });
        agent.steer(message);
    } catch (error) {
        return {
            ok: false,
            error: ANSWER_ERROR_SEND_FAILED + String(error?.message ?? error),
            status: 400,
        };
    }
    return { ok: true };
}
