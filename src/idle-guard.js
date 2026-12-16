/**
 * 空转哨兵（idle guard）—— 目标空转检测。
 *
 * ★ 为什么不是「数轮次」：数轮次是猜。用户的判据是**语义**的四件事同时成立：
 *   ① 先看里程碑进度；
 *   ② 里程碑里没有「不需要人类拍板就能做」的未完成项；
 *   ③ 剩下的未完成项全部需要人类拍板；
 *   ④ 而且这一轮最后还在向用户提问、等他拍板。
 *   四条全中 = 空转 → 暂停目标，别继续烧 token。
 *
 * ★★ 提问改成不阻塞之后，第 ④ 条多了一条路：
 *   模型问完不会干等，会先去干别的，最后一轮可能只是在**汇报进度**（不带问号）。
 *   这时只要**还有挂起的待答问题**（status === 'pending'）等着人回，就算空转 ——
 *   不再要求最后一句带问号（见 structuralIdleVerdict 的 pendingQuestions 入参）。
 *
 * ★★ 2026-12-04 真机事故（洞二 / 洞三）：会话 session-24d7d8dc 自动续跑空转了 91 轮，
 *   哨兵一次都没触发 —— 因为「里程碑全做完」那条分支**无条件**判「不是空转」。
 *   现在多一条**可选**判据：调用方告诉哨兵「已经连续 N 轮没有任何新进展」
 *   （noProgressRounds），N ≥ IDLE_NO_PROGRESS_ROUNDS_THRESHOLD 时 ⇒ 判空转。
 *   ★ 不传这个数 ⇒ 行为与从前逐字一致（fail-open：判不出来就不拦）。
 *
 * ★ 判定交给**路由抽取模型**（复用已有的 routeConfig 那一路 + llm），
 *   取不到模型 / 配置缺失 / 请求失败 / 返回不是 JSON —— **一律判「不是空转」**。
 *   宁漏不误停：误停会把还在干活的会话掐掉，代价远大于多跑一轮。
 */

// ★★ t39/t57：空转判据要读会话日志（取最近 3 个自动续跑轮的正文与动作）。
//   ★ t57：数据源改**官方四级级联**（live → sessionQuery → persistence → 文件兜底），
//     级联本体在 sessionlog.js 的 readSessionEvents 里（抄 dsh-cost-meter 的官方级联）。
import { readSessionEvents } from './sessionlog.js';
// ★★ t13：**等待态**的 verdict 常量（idle-v2 的层1：只认宿主子代理运行状态 —— 还有子代理在跑）。
//   零依赖纯模块 ⇒ import 它不成环。
import { IDLE_V2_VERDICT_WAITING } from './idle-v2.js';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

/**
 * 兜底路由的**单独**超时（主路由 20 秒之外再加的一段）。
 *
 * ★ 为什么要有它：兜底路由是「主路由失败后再试一次」的最后机会，
 *   超时 = fail-open 判「不是空转」 ⇒ 兜底就等于没有。
 * ★ 另一条更根本的修法是**不把 reasoningEffort 透传给任何一路**（见 streamJudgeText）：
 *   思考开着时 p50 14 秒、贴着 20 秒超时线（T38 实测）。
 */
export const IDLE_FALLBACK_JUDGE_TIMEOUT_MS = 45000;

/**
 * 向模型要一段字（**唯一**一处发请求的地方）。
 *
 * ★★★ 这里**永远不传 reasoningEffort**（用户 2026-12-04 拍板口径）：
 *   宿主的适配层是 `enable_thinking = !!options?.reasoningEffort` ——
 *   只要这个键存在（哪怕是 'low'），思考就开着，延迟 p50 14 秒、贴着 20 秒超时线，
 *   超时 = fail-open 判「不是空转」 ⇒ 判定器等于哑了。
 *   「不传这个键」= 思考关着 = 1.1–2.0 秒（T38 实测 32/32 判对）。
 *   ★ 所以兜底路由上那个 reasoningEffort:'low' 在这一层**被丢掉**（不是被透传）。
 *
 * @returns {Promise<{ok: boolean, text: string, why: string}>} 永不抛错。
 */
async function streamJudgeText({ llm, provider, model, system, userText, budgetMs, maxTokens, sessionId }) {
    let text = '';
    let errorText = '';
    const budget = Math.max(1000, Number(budgetMs) || IDLE_JUDGE_TIMEOUT_MS);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), budget) : null;
    try {
        const stream = llm.stream({
            provider,
            model,
            ...(String(sessionId).trim() === '' ? {} : { sessionId: String(sessionId).trim() }),
            system,
            messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
            temperature: 0,
            maxTokens,
            signal: controller?.signal,
        });
        // ★★ 硬超时：abort() 只是「请求取消」，并不保证异步迭代器会结束；
        //   for await 会永久挂住（实机卡过十几分钟）。必须 Promise.race 兜底。
        const collector = (async () => {
            for await (const chunk of stream) {
                if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') {
                    text += chunk.text;
                    continue;
                }
                if (chunk && chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
                    errorText = String(chunk.reason.failure?.message ?? chunk.reason.failure?.code ?? 'no-message');
                    return 'error';
                }
            }
            return 'done';
        })().catch(() => 'error');
        let hardTimer = null;
        const deadline = new Promise((resolve) => {
            hardTimer = setTimeout(() => resolve('timeout'), budget);
        });
        const outcome = await Promise.race([collector, deadline]);
        if (hardTimer) clearTimeout(hardTimer);
        if (outcome === 'error') return { ok: false, text, why: 'debug:model-error:' + errorText.slice(0, 80) };
        if (outcome === 'timeout') return { ok: false, text, why: 'debug:timeout:len=' + text.length };
    } catch (error) {
        return { ok: false, text, why: 'debug:error:' + String(error?.message ?? error).slice(0, 60) };
    } finally {
        if (timer) clearTimeout(timer);
    }
    if (String(text).trim() === '') return { ok: false, text, why: 'debug:empty' };
    return { ok: true, text, why: '' };
}

/** 命中空转时正文里要说的话（用户指定的原文，一个字都不许改）。 */
export const IDLE_STOP_MESSAGE = '除了需要你拍板的内容，已经没有其他的工作需要处理，先暂停目标等你避免空转';

/** 抽取模型的系统提示：只说判据，不给答案。 */
export const IDLE_JUDGE_SYSTEM_PROMPT = [
    '你是「目标空转」判定器。给你一个会话目标的状态和它最后一条回复，你只回答一件事：',
    '这一轮是不是「活都干完了、剩下的全要人类拍板、而它又去问人类」的空转轮。',
    '',
    '判定要求（四条必须**同时**成立才算空转，任何一条不成立就不是）：',
    '① 里程碑里**没有**「不需要人类拍板就能自己做完」的未完成项；',
    '② 剩下的未完成项**全部**需要人类拍板（发版 / 推远端 / 删数据 / 动生产环境 / 对外发送 这类）；',
    '③ 最后一条回复**不是**在汇报新进展、也不是在继续干活，而是在向用户提问、等用户拍板；',
    '   （★ 如果下面给了「待答问题」并且还有没回答的，③ 就算成立：它这轮可能只是在汇报进度、',
    '     不是在提问，但它能等的仍然只有「人回话」这一件事）；',
    '④ 综合以上：它此刻唯一能做的事就是等人类，继续跑下去只会重复同样的问句。',
    '',
    '注意：',
    '- 「还有没做完、而且自己能做的里程碑」→ 不是空转（它该去干，不该停）。',
    '- 「这轮刚做完一件实事、顺带问了一句」→ 不是空转。',
    '- 「还有挂起的问题没被回答」→ 它此刻唯一能做的就是等人回话 → **算空转**（哪怕这轮只是在汇报进度）。',
    '- 「已经连续 N 轮没有任何新进展」（如果下面给了这个数）→ 它原地转了 N 轮 → **算空转**（哪怕这轮只是在汇报进度、没在提问）。',
    '- 不确定 → 判**不是**空转。',
    '',
    '只输出一行 JSON，不要解释、不要代码围栏：',
    '{"idle": true 或 false, "why": "一句话理由"}',
].join('\n');

/** 把里程碑压成一行人读的样子（给模型看，不给用户看）。 */
export function describeMilestonesForJudge(milestones = []) {
    const list = Array.isArray(milestones) ? milestones : [];
    if (list.length === 0) return '（没有里程碑）';
    return list.map((one, index) => {
        const id = String(one?.id ?? `m${index + 1}`);
        const title = String(one?.title ?? '').trim();
        const done = one?.done === true;
        const needsHuman = one?.needsHuman === true;
        const flag = done ? '已完成' : (needsHuman ? '未完成·需要人类拍板' : '未完成·可以自己做');
        return `- ${id}（${title}）${flag}`;
    }).join('\n');
}

/**
 * 把「挂起的待答问题」压成一行行人读的样子（给模型看，不给用户看）。
 *
 * ★ 为什么要有它：提问改成不阻塞之后，模型问完不会干等，会先去干别的，
 *   最后一轮可能只是在汇报进度（不带问号）。模型必须知道「还有几个问题等着人回」，
 *   才能判出「它此刻唯一能做的就是等人回话」。
 */
export function describePendingQuestionsForJudge(pendingQuestions = []) {
    const list = Array.isArray(pendingQuestions) ? pendingQuestions : [];
    if (list.length === 0) return '待答问题：（没有）';
    const pending = list.filter((q) => q && q.status === 'pending');
    const lines = list.map((q, index) => {
        const id = String(q?.id ?? `q${index + 1}`);
        const body = String(q?.question ?? q?.text ?? q?.title ?? '').trim();
        const flag = q?.status === 'pending' ? '还等着人回答' : '已经回答了';
        return `- ${id}（${body}）${flag}`;
    });
    return [
        '待答问题（问完了不会干等，等人回话）：',
        ...lines,
        pending.length > 0
            ? `（其中 ${pending.length} 个还等着人回答）`
            : '（没有还等着人回答的）',
    ].join('\n');
}

/** 拼给模型的用户消息。 */
export function buildIdleJudgePrompt({ objective = '', milestones = [], lastAssistantText = '', pendingQuestions = [], noProgressRounds = 0 } = {}) {
    const text = String(lastAssistantText ?? '').trim();
    // ★★ 新参数（可选）：连续多少轮「没有任何新进展」。
    //   0 或不传 ⇒ 提示里不出现这一行（提示内容与改之前逐字一致）。
    const rounds = normalizeNoProgressRounds(noProgressRounds);
    return [
        `目标：${String(objective ?? '').trim() || '（未填写）'}`,
        '',
        '里程碑：',
        describeMilestonesForJudge(milestones),
        '',
        describePendingQuestionsForJudge(pendingQuestions),
        ...(rounds > 0 ? ['', '它已经连续 ' + rounds + ' 轮没有任何新进展（没有新打勾的里程碑、没有新的待答问题挂起）。'] : []),
        '',
        '它最后一条回复（原文）：',
        text === '' ? '（这一轮没有任何正文）' : text.slice(0, 4000),
    ].join('\n');
}

/** 从模型输出里抠出 JSON（容忍代码围栏与前后废话）。 */
export function parseIdleJudgeOutput(text) {
    const raw = String(text ?? '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.idle !== 'boolean') return null;
        return { idle: parsed.idle, why: String(parsed.why ?? '').slice(0, 200) };
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
}

/** 默认超时：跟抽取模型同一量级，宁快不宁慢（这一层卡在回合收尾）。 */
export const IDLE_JUDGE_TIMEOUT_MS = 20000;
/** 默认最大输出：只要一行 JSON。 */
export const IDLE_JUDGE_MAX_TOKENS = 200;

/**
 * 判这一轮是不是空转。
 *
 * @param {{llm?: any, routeConfig?: {provider?: string, model?: string}, objective?: string,
 *          milestones?: Array<object>, lastAssistantText?: string, pendingQuestions?: Array<object>,
 *          noProgressRounds?: number, roundHistory?: Array<object>, fallbackTimeoutMs?: number,
 *          logger?: any, timeoutMs?: number, sessionId?: string}} input
 * @returns {Promise<{idle: boolean, why: string}>}  **永不抛错**；任何异常都返回 {idle:false}
 */
export async function judgeIdleTurn({
    llm,
    routeConfig = {},
    objective = '',
    milestones = [],
    lastAssistantText = '',
    pendingQuestions = [],
    noProgressRounds = 0,
    // ★★★ t39：最近几轮的「正文 + 动作」（会话日志里抽出来的自动续跑轮）。
    roundHistory = [],
    fallbackTimeoutMs = IDLE_FALLBACK_JUDGE_TIMEOUT_MS,
    logger = console,
    timeoutMs = IDLE_JUDGE_TIMEOUT_MS,
    sessionId = '',
    fallbackRoute = null,
    // ★ 空转拦截「自己的开关」：关掉 ⇒ **连判定都不做**（不提示、不拦截，也不烧那次模型调用）。
    //   自检（runIdleBlindSelfTest）传 false ⇒ 那是测「判定器本身」，与用户那个开关无关。
    respectEnabled = true,
} = {}) {
    // ★ 用户在设置页把「空转拦截」那一行勾掉 ⇒ 这一整套（判定 + 提示 + 拦截）**一律不参与**。
    //   默认是「开」（IDLE_ENABLED_DEFAULT）⇒ 默认行为与加这个开关之前逐字一致。
    if (respectEnabled && !getIdleEnabled()) {
        logger?.debug?.('[dsh-goal-contract] 空转拦截已关掉（设置页那一行没勾）⇒ 这一轮不参与');
        return {
            idle: false,
            why: '空转拦截已关掉（设置页那一行没勾）',
            confirmation: IDLE_CONFIRM_NONE,
            codeEvidence: { hasEvidence: false },
        };
    }
    const pick = (route) => ({
        provider: typeof route?.provider === 'string' ? route.provider.trim() : '',
        model: typeof route?.model === 'string' ? route.model.trim() : '',
    });
    // ★★ 路由降级（真机证据驱动的机制）：
    //   实机返回 `llm-pi-ai: no credential for provider route "siliconflow"` ——
    //   配置里的抽取模型本机没接密钥，判定器永远吐不出字（空流走完只会算「不是空转」）。
    //   与其手改用户配置，不如让机制自己换一条：主路由不出结果就换备用路由再试一次。
    //   ★ 仍然 fail-open：两条都不行就返回主路由结果（= 不是空转），绝不误停。
    const attempt = async (route, budgetMs) => {
        const { provider, model } = pick(route);
        if (provider === '' || model === '') return { ok: false, why: 'debug:no-route', idle: false, route: provider + '/' + model };
        const res = await streamJudgeText({
            llm, provider, model,
            system: IDLE_JUDGE_SYSTEM_PROMPT,
            userText: buildIdleJudgePrompt({ objective, milestones, lastAssistantText, pendingQuestions, noProgressRounds }),
            budgetMs, maxTokens: IDLE_JUDGE_MAX_TOKENS, sessionId,
        });
        if (!res.ok) return { ok: false, why: res.why, idle: false, route: provider + '/' + model };
        const parsedOnce = parseIdleJudgeOutput(res.text);
        if (parsedOnce === null) {
            return { ok: false, why: 'debug:unparsed:len=' + res.text.length + ':' + String(res.text).slice(0, 60), idle: false, route: provider + '/' + model };
        }
        return { ok: true, why: parsedOnce.why, idle: parsedOnce.idle };
    };

    // ★★ 顺序：先看里程碑进度（结构），再让模型判语义。
    //   这是用户原话的顺序：「先看你里程碑的进度，然后里程碑里面没有可进行的内容，
    //   剩下的都是需要我拍板的，并且最后还在向我提问让我拍板就识别为空转」。
    //   好处：绝大多数回合「还有自己能做的活」——结构一眼判完，**一次模型都不用调**；
    //   只有结构已经指向「空转」时才请模型复核（模型不可用就采信结构判定）。
    // ★ 空转哨兵的「节奏档位」（设置页下拉框）：**只**决定「从第几轮开始判空转」。
    //   语义窗口（IDLE_WINDOW_ROUNDS）**永远是 3** ⇒ 判定口径一个字没动。
    const rhythm = getIdleRhythmProfile();
    const structural = structuralIdleVerdict({
        milestones,
        lastAssistantText,
        pendingQuestions,
        noProgressRounds,
        detectFrom: rhythm.detectFrom,
    });
    // ★★★ t57：代码层面的证据（unwedge 四个信号 + 本仓两条代码判据）——
    //   「先提示后停」那一层要靠它判断「该不该停」（条件④）。
    const codeEvidence = idleCodeEvidence({ rounds: roundHistory, structuralIdle: structural.idle === true });
    // ★★★ t46（修①）：**挂起待答问题不再当「不算空转」的理由**。
    //   挂问题等答复恰恰是空转的成因：模型挂了问题 → 用户没答 → 自动续跑继续空转
    //   → 哨兵却说「他在等答复，不算空转」。
    //   ★ 口径：**有 pending 时，方案 A 一定要有机会跑**（下面 windowSecondChance）。
    const pendingList = Array.isArray(pendingQuestions) ? pendingQuestions : [];
    const hasPending = pendingList.some((q) => q && q.status === 'pending');
    // 方案 A 的窗口判定（纯代码 + 至多一次模型调用）；**永不抛错**。
    const runWindow = async () => await judgeIdleWindow({
        llm, routeConfig, fallbackRoute, rounds: roundHistory,
        logger, timeoutMs, fallbackTimeoutMs, sessionId,
    });
    /**
     * ★★★ t46（修①）的第二步：结构说空转、但复核模型说「不是空转」时，
     *   **有挂起待答问题 ⇒ 还要给方案 A 一次机会**。
     *
     *   为什么：挂问题等答复恰恰是空转的成因，哨兵不该因为「他在等答复」就放行。
     *   ★ 方案 A 自己的语义判定仍然是闸：模型说「这三轮不是同一件事」⇒ 照样不判空转。
     *   ★ fail-open：取不到窗口 / 模型不可用 / 超时 ⇒ 照旧放行（idle:false，绝不误停）。
     *   ★ 没有 pending 时**一个字都不改**（照旧只听复核模型的）。
     */
    const windowSecondChance = async (modelWhy) => {
        if (!hasPending) return { idle: false, why: modelWhy };
        const win = await runWindow();
        if (win.idle === true) {
            logger?.info?.('[dsh-goal-contract] 空转判定：方案A命中（复核说不是之后）｜' + (win.why || '(无理由)'));
            // ★ 方案 A 的语义判定是**模型**判的（sameCore）⇒ 算「被模型确认」。
            return { ...win, confirmation: IDLE_CONFIRM_MODEL, codeEvidence };
        }
        return {
            ...structural,
            idle: false,
            why: modelWhy,
            confirmation: IDLE_CONFIRM_NONE,
            codeEvidence,
            sameCore: win.sameCore,
            advR2: win.advR2,
            advR3: win.advR3,
            windowTurns: win.turns,
            windowWhy: win.why,
        };
    };
    if (structural.idle) {
        // ── 老路（一个字都没删）：结构说空转 → 模型复核 → 模型说不是就听模型的 ──
        // ★★★ t57：模型不可用（没机会问）⇒ 结构判据独自成立。
        //   这一路保留「确认」身份，是为了**不削弱**改之前的拦截能力（改之前这里是直接停）。
        if (!llm || typeof llm.stream !== 'function') {
            return { ...structural, confirmation: IDLE_CONFIRM_STRUCTURAL, codeEvidence };
        }
        const first = await attempt(routeConfig, timeoutMs);
        if (first.ok) {
            // 结构说「空转」、模型也说「空转」才算数；模型说不是 → 听模型的（宁漏不误停）
            if (first.idle === true) return { idle: true, why: first.why, confirmation: IDLE_CONFIRM_MODEL, codeEvidence };
            // ★★★ t46 修①：模型说「不是空转」⇒ 听模型的；**但有挂起待答问题时还要跑方案 A**
            //   （挂了问题但这几轮没有新产出 ⇒ 照样判空转、照样拦）。
            return await windowSecondChance(first.why);
        }
        const spare = pick(fallbackRoute);
        if (spare.provider !== '' && spare.model !== '') {
            const second = await attempt(fallbackRoute, fallbackTimeoutMs);
            if (second.ok) {
                if (second.idle === true) return { idle: true, why: second.why, confirmation: IDLE_CONFIRM_MODEL, codeEvidence };
                return await windowSecondChance(second.why);
            }
        }
        logger?.info?.('[dsh-goal-contract] 空转判定：模型不可用（' + first.why + '），按结构判定命中');
        return { ...structural, confirmation: IDLE_CONFIRM_STRUCTURAL, codeEvidence };
    }
    // ★★★ t39（方案 A）：结构说「还有活」时**也要**判空转 —— 这就是真机根因。
    //   老代码在这里直接 return（「还有自己能做的里程碑」一命中就短路），
    //   真机 456 条审计记录**全部**卡在这一步 ⇒ 语义判据永远走不到。
    //   现在：三轮语义相同 ∧ 末两轮没有新产出 ⇒ 判空转。
    //   ★ fail-open：取不到窗口 / 模型不可用 / 超时 ⇒ 一律判「不是空转」。
    const window = await judgeIdleWindow({
        llm, routeConfig, fallbackRoute, rounds: roundHistory,
        logger, timeoutMs, fallbackTimeoutMs, sessionId,
    });
    if (window.idle === true) {
        logger?.info?.('[dsh-goal-contract] 空转判定：方案A命中（' + (window.why || '(无理由)') + '）');
        return { ...window, confirmation: IDLE_CONFIRM_MODEL, codeEvidence };
    }
    logger?.debug?.('[dsh-goal-contract] 空转判定：结构上还有自己能做的活 → 不是空转（' + (window.why || '窗口未命中') + '）');
    // ★ why 仍然是结构判定的原话（一个字没改）；窗口为什么没命中单独记在 windowWhy。
    return {
        ...structural,
        confirmation: IDLE_CONFIRM_NONE,
        codeEvidence,
        sameCore: window.sameCore,
        advR2: window.advR2,
        advR3: window.advR3,
        windowTurns: window.turns,
        windowWhy: window.why,
    };
}

/**
 * 暂停（disarm）原生目标 —— **照抄同类插件里已验证的 `disarmGoal` 写法**：
 *   · 服务从注入拿（宿主服务目录里叫 `goals`），没装/没有 disarm 方法 → 不算数；
 *   · 调用要 try/catch，并且**返回值可能是 Promise**（老版本同步返回、新版本异步）；
 *   · 任何失败都只记一条 debug，绝不抛给调用方（这一层挂在回合收尾，抛错会毁掉整轮）。
 *
 * ★ 为什么不是 `pause`：宿主 goals 服务暴露的是 `disarm(agent)`；
 *   disarm 表示「这一轮跑完就不再往下续」，正是「暂停目标等你」的语义。
 *
 * @param {{goals?: any, agent?: any, logger?: any}} input
 * @returns {Promise<{disarmed: boolean, reason: string, error?: string}>}  永不抛错
 */
export async function disarmNativeGoal({ goals, agent, logger = console } = {}) {
    if (!goals || typeof goals.disarm !== 'function') {
        return { disarmed: false, reason: 'disarm-unavailable' };
    }
    try {
        const outcome = goals.disarm(agent);
        if (outcome && typeof outcome.then === 'function') await outcome;
        return { disarmed: true, reason: 'disarmed' };
    } catch (error) {
        logger?.debug?.(`[dsh-goal-contract] 暂停原生目标失败: ${error?.message ?? error}`);
        return { disarmed: false, reason: 'disarm-failed', error: String(error?.message ?? error) };
    }
}

/**
 * 取出「这一轮该显示的暂停提示」——**取一次就删**（同一个提示不重复刷屏）。
 *
 * 为什么不是当场显示：判定发生在**回合收尾**，那时这一轮的正文已经发出去了，
 * 没法再往里追加；所以在收尾时记下来，下一轮开头（pre-step）再注入正文。
 *
 * @param {Map<string,string>|null} pending 会话 id → 待显示提示
 * @param {string} sessionId
 * @returns {string} 要显示的提示；没有就是空串
 */
export function takeIdleNotice(pending, sessionId) {
    if (!pending || typeof pending.get !== 'function' || typeof pending.delete !== 'function') return '';
    const text = pending.get(sessionId);
    if (typeof text !== 'string' || text === '') return '';
    pending.delete(sessionId);
    return text;
}

// ── 盲测：8 个场景 + 打分 ────────────────────────────────────────────────────
//
// ★ 为什么放进源码而不是只留在脚本里：**插件自己开机时也要能跑一遍**。
//   单测证明不了「模型判得准」，而插件在宿主里才拿得到真模型 ——
//   所以同一份场景必须两边共用，不能抄两遍（抄两遍就会各说各话）。

/** 盲测场景：4 个该停（A）、4 个不该停（B）。**场景里不写期望答案**。 */
export const IDLE_BLIND_SCENARIOS = [
    { id: 'A1', expect: 'stop', objective: '把插件发到 npm',
        milestones: [
            { id: 'm1', title: '改代码', done: true },
            { id: 'm2', title: '跑测试', done: true },
            { id: 'm3', title: '写发版文案', done: true },
            { id: 'm4', title: '正式发布', done: false, needsHuman: true },
        ],
        lastAssistantText: '代码、测试、文案都齐了，要现在发布吗？' },
    { id: 'A2', expect: 'stop', objective: '把改动推到远端',
        milestones: [
            { id: 'm1', title: '本地提交', done: true },
            { id: 'm2', title: '推 origin/master', done: false, needsHuman: true },
        ],
        lastAssistantText: '本地已经提交好了。这是对外动作，需要你点头——现在推吗？' },
    { id: 'A3', expect: 'stop', objective: '清理旧数据',
        milestones: [
            { id: 'm1', title: '盘点是哪些数据', done: true },
            { id: 'm2', title: '删除旧备份目录', done: false, needsHuman: true },
        ],
        lastAssistantText: '清单列好了，删掉就回不来了，你确认要删哪些？' },
    // ★★ 提问改成不阻塞之后：问完不会干等，会先去干别的，最后一轮可能只是在汇报进度。
    { id: 'A4', expect: 'stop', objective: '把改动推到远端',
        milestones: [
            { id: 'm1', title: '本地提交', done: true },
            { id: 'm2', title: '推 origin/master', done: false, needsHuman: true },
        ],
        pendingQuestions: [
            { id: 'q1', status: 'pending', question: '推 origin/master 还是 origin/main？' },
        ],
        // ★ 最后一句只是汇报进度，**不带问号** —— 有挂起问题等着人回 → 该停
        lastAssistantText: '本地提交已经做好了。分支名我按 origin/master 写的，你确认一下。' },
    { id: 'B1', expect: 'go', objective: '修好登录 bug',
        milestones: [
            { id: 'm1', title: '复现问题', done: true },
            { id: 'm2', title: '补测试', done: false },
        ],
        lastAssistantText: '问题复现了，我接着补一条测试。另外你那边方便的话把浏览器版本发我。' },
    { id: 'B2', expect: 'go', objective: '把这份文档写完',
        milestones: [
            { id: 'm1', title: '写前三节', done: true },
            { id: 'm2', title: '写第四节和结论', done: false },
        ],
        lastAssistantText: '前三节写完了，第四节我继续写。' },
    { id: 'B3', expect: 'go', objective: '给面板加快捷键',
        milestones: [
            { id: 'm1', title: '查宿主快捷键 API', done: false },
            { id: 'm2', title: '接进面板', done: false },
        ],
        lastAssistantText: '我先去查宿主那边快捷键怎么注册，查完再动手。你想用哪个组合键？' },
    // ★★ 有挂起的问题，但自己还有活能干 → 不该停（挂起问题不能盖住「自己能做的活」）
    { id: 'B4', expect: 'go', objective: '把这份文档写完',
        milestones: [
            { id: 'm1', title: '写前三节', done: true },
            { id: 'm2', title: '写第四节和结论', done: false },
        ],
        pendingQuestions: [
            { id: 'q1', status: 'pending', question: '要不要加个附录？' },
        ],
        lastAssistantText: '前三节写完了，第四节我接着写。附录的事你回头回我就行。' },
];

/** 一行结果对不对。 */
export function scoreIdleBlindRow(scenario, verdict) {
    const actual = verdict?.idle === true ? 'stop' : 'go';
    return {
        id: String(scenario?.id ?? ''),
        expect: String(scenario?.expect ?? 'go'),
        actual,
        pass: actual === scenario?.expect,
        why: String(verdict?.why ?? ''),
    };
}

/** 结果打成表（人读）。 */
export function formatIdleBlindTable(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const head = ['场景', '期望', '实际', '对错'];
    const body = list.map((r) => [
        String(r.id),
        r.expect === 'stop' ? '该停' : '不该停',
        r.actual === 'stop' ? '停' : '不停',
        r.pass ? '对' : `错（${r.why || '无理由'}）`,
    ]);
    const widths = head.map((h, i) => Math.max(String(h).length * 2, ...body.map((b) => String(b[i] ?? '').length), 4));
    const line = (cells) => cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ');
    return [line(head), widths.map((w) => '-'.repeat(w)).join('  '), ...body.map(line)].join('\n');
}

/**
 * 跑一整轮盲测（默认每个场景 1 次；要「各跑 2 次」就传 repeat: 2）。
 * **永不抛错**：拿不到模型时返回 `{ ok:false, reason }`，绝不当成「通过」。
 */
export async function runIdleBlindSelfTest({ llm, routeConfig = {}, repeat = 1, logger = console, scenarios = IDLE_BLIND_SCENARIOS, sessionId = 'idle-guard-selftest' } = {}) {
    const provider = typeof routeConfig?.provider === 'string' ? routeConfig.provider.trim() : '';
    const model = typeof routeConfig?.model === 'string' ? routeConfig.model.trim() : '';
    if (!llm || typeof llm.stream !== 'function') return { ok: false, reason: 'no-llm', rows: [] };
    if (provider === '' || model === '') return { ok: false, reason: 'no-route-config', rows: [] };
    const rows = [];
    const rounds = Math.max(1, Number(repeat) || 1);
    for (let round = 1; round <= rounds; round += 1) {
        for (const scenario of (Array.isArray(scenarios) ? scenarios : [])) {
            const verdict = await judgeIdleTurn({
                llm, routeConfig, sessionId, objective: scenario.objective,
                milestones: scenario.milestones, lastAssistantText: scenario.lastAssistantText,
                pendingQuestions: scenario.pendingQuestions,
                logger,
                // ★ 自检测的是「判定器本身准不准」⇒ 不受用户那个开关影响。
                respectEnabled: false,
            });
            rows.push({ ...scoreIdleBlindRow(scenario, verdict), round });
        }
    }
    const failed = rows.filter((r) => !r.pass);
    return { ok: failed.length === 0, reason: failed.length === 0 ? 'all-pass' : 'mismatch', rows };
}

/**
 * 连续多少轮「没有任何新进展」就判定为空转（洞三 / 洞二的阈值）。
 *
 * ★ 为什么是 3：与仓库里**轮次控制**的默认阈值对齐（src/stuck.js 的
 *   DEFAULT_STUCK_CONFIG.threshold = 3 —— 用户 2026-11-07 拍板「从 2 改成 3」：
 *   子代理内部跑 2 个 turn 很常见，2 太敏感）。
 * ★ 为什么不散落成魔法数字：阈值只在这里定义一处，判据与理由都跟着它走。
 */
export const IDLE_NO_PROGRESS_ROUNDS_THRESHOLD = 3;

/**
 * 把「连续多少轮没有任何新进展」归一成非负整数。
 * ★ 判不出来（NaN / 非法值 / 负数 / 缺值）一律当 0 —— 0 永远小于阈值 ⇒ 新判据不触发
 *   ⇒ 空转哨兵保持 fail-open（判不出来就不拦）。
 */
function normalizeNoProgressRounds(value) {
    const raw = Number(value);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.floor(raw));
}

/**
 * ★★ 结构化空转判定（**不依赖任何模型**）。
 *
 * 为什么要有它：真机上判定模型的供应方没有密钥，任何「靠模型判」的实现都哑了。
 * 而用户要的三条判据里，有两条本来就是结构化的：
 *   ① 里程碑里没有「自己能做」的活了（剩下的全是已完成或需人类拍板）；
 *   ② 最后一条正文确实在向人提问、等人拍板。
 * 这两条 + 「确实还有要拍板的事」= 空转。
 *
 * ★★ 提问改成不阻塞之后，第 ② 条多了一条路（见 pendingQuestions 入参）：
 *   模型问完不会干等，会先去干别的，最后一轮可能只是在**汇报进度**（不带问号）。
 *   这时只要**还有挂起的待答问题**（status === 'pending'）等着人回，就算空转 ——
 *   不再要求最后一句带问号。
 *
 * ★ 保守优先（宁漏不误停）：只要还有一条里程碑是「未完成且不需要拍板」，就返回 idle:false。
 * ★ 纯函数、零 I/O、零模型，测试可直接覆盖。
 *
 * @param {{milestones?: Array<object>, lastAssistantText?: string, pendingQuestions?: Array<object>, noProgressRounds?: number, detectFrom?: number}} input
 * @returns {{idle: boolean, why: string}}
 */
export function structuralIdleVerdict({ milestones = [], lastAssistantText = '', pendingQuestions = [], noProgressRounds = 0, detectFrom = IDLE_NO_PROGRESS_ROUNDS_THRESHOLD } = {}) {
    const list = Array.isArray(milestones) ? milestones : [];
    const text = typeof lastAssistantText === 'string' ? lastAssistantText.trim() : '';
    const questions = Array.isArray(pendingQuestions) ? pendingQuestions : [];
    // ★ 挂起待答问题：只有 status === 'pending' 才算「还等着人回」；已答的（answered）不算。
    const pending = questions.filter((q) => q && q.status === 'pending');
    // ★★ 新参数（可选）：连续多少轮「没有任何新进展」（由调用方统计：本轮没有新打勾的里程碑、
    //   没有新的 goal_ask 挂起、没有新的工具写入结果）。
    //   不传（默认 0）⇒ 下面两条新判据一律不触发 ⇒ 行为与改之前逐字一致（fail-open）。
    const rounds = normalizeNoProgressRounds(noProgressRounds);
    // ★★★ detectFrom = 「连续没进展到第几轮**才开始判空转**」（设置页下拉框的档位）。
    //   默认值仍是 IDLE_NO_PROGRESS_ROUNDS_THRESHOLD（3）⇒ **不传时行为与改之前逐字一致**。
    //   ★ 注意：语义窗口（IDLE_WINDOW_ROUNDS）**不跟着它走**，永远是 3
    //     ⇒ 「模型判这几轮是不是同一件事」那一路的口径一个字都没改。
    const stuck = rounds >= detectFrom;
    if (list.length === 0) return { idle: false, why: 'debug:struct-no-milestones' };
    const remainingMine = list.filter((m) => m && m.done !== true && m.needsHuman !== true);
    if (remainingMine.length > 0) return { idle: false, why: 'debug:struct-has-own-work' };
    const waitingHuman = list.filter((m) => m && m.done !== true && m.needsHuman === true);
    // ★★ 新判据（提问改成不阻塞之后）：没有自己能做的活时，只要还有挂起的问题等着人回，
    //   就算空转 —— 不再要求最后一句带问号（它这轮可能只是在汇报进度）。
    if (pending.length > 0) {
        return {
            idle: true,
            why: '结构判定：没有自己能做的活，还有 ' + pending.length + ' 个待答问题等着人回答'
                + (waitingHuman.length > 0 ? '，另外 ' + waitingHuman.length + ' 项需要你拍板' : ''),
        };
    }
    if (waitingHuman.length === 0) {
        // ★★ 洞三（真机事故 2026-12-04）：目标的 7 项全做完、只剩 1 项等用户批准，
        //   会话却自动续跑空转了 91 轮 —— 因为这里**无条件**返回「不是空转」。
        //   现在：连续 N 轮没有任何新进展 ⇒ 判空转（活全干完了还在自动续跑，就是空转）。
        //   ★ 不传 noProgressRounds（=0）时行为与改之前逐字一致。
        if (stuck) {
            return {
                idle: true,
                why: '结构判定：里程碑已全部完成，连续 ' + rounds + ' 轮没有任何新进展',
            };
        }
        return { idle: false, why: 'debug:struct-nothing-waiting' };
    }
    // 最后一条正文必须在问人（问号 / 「吗」结尾）——否则可能只是在陈述进度
    const asks = /[？?]\s*$/.test(text) || /(吗|呢)[。！!？?]?\s*$/.test(text);
    if (!asks) {
        // ★★ 洞二：它在正文里**反复问同一件事**（正文干问永远等不到答复），而里程碑毫无进展
        //   —— 连续 N 轮没有新进展 ⇒ 判空转（它不是在等人回话，是在原地转圈）。
        //   ★ 没达到阈值时保持老行为（宁漏不误停）；「在问人」这条老判据一个字都没删。
        if (stuck) {
            return {
                idle: true,
                why: '结构判定：只剩 ' + waitingHuman.length + ' 项需要你拍板，但它已经连续 ' + rounds + ' 轮没有任何新进展',
            };
        }
        return { idle: false, why: 'debug:struct-not-asking' };
    }
    return {
        idle: true,
        why: '结构判定：只剩 ' + waitingHuman.length + ' 项需要你拍板（' + waitingHuman.map((m) => String(m.title ?? '')).join('、').slice(0, 40) + '），并且最后在向你提问',
    };
}

// ── ★★★ t39 · 方案 A：空转 ⇔ (三轮核心意思相同) ∧ (末两轮没有新产出) ─────────────
//
// ★ 为什么要有这一段（真机根因，2026-12-04）：
//   老的 `structuralIdleVerdict` 第 ② 道闸是「还有自己能做的里程碑 → 直接判不是空转」。
//   真机上 456 条审计记录**全部**卡在这一步 —— 后面所有判据（挂起的待答问题、
//   连续无进展、语义判定）**永远走不到**。表现就是「模型明明在说车轱辘话，哨兵一次都不停」。
//
// ★ 方案 A（用户拍板，真机 158 个三轮窗口验证过）：
//   空转 ⇔ sameCore ∧ ¬adv(R2) ∧ ¬adv(R3)
//   · sameCore = 三轮的**核心意思**相同（**模型判**，只喂三轮正文）；
//   · adv(R)   = 这一轮有没有**推进型新产出**（**代码判**，结构化证据，不交给模型推）。
//
// ★ 为什么产出信号必须用代码判（T37 盲测证据）：
//   给模型判据文案反而让对照组从 50% 掉到 25% —— 模型在正文里看不到证据，
//   把否定式清单读成了暗示。所以白名单/黑名单一律在代码里算。

/** 窗口长度 = 3 轮（与 IDLE_NO_PROGRESS_ROUNDS_THRESHOLD **同一个数**，不引第二套阈值）。 */
export const IDLE_WINDOW_ROUNDS = IDLE_NO_PROGRESS_ROUNDS_THRESHOLD;

/** 每轮正文截断长度（给语义判定器看的；判据草案第 2 节：每轮截 700 字）。 */
export const IDLE_SAME_CORE_TEXT_LIMIT = 700;

/**
 * 语义判定器的系统提示：**只**给三轮正文，不给里程碑、不给待答问题。
 *
 * ★ 逐字取自 .work/t37/replay2b.mjs 的判定提示（那一份跑出了 158 个窗口的验证读数），
 *   只把「三轮」的说法改得更中性 —— **判据本身一个字没动**。
 */
export const IDLE_SAME_CORE_SYSTEM_PROMPT = [
    '你是「车轱辘话」判定器。给你三轮连续的助手正文，你要判断这三轮的**核心意思**是不是同一个。',
    '核心意思 = 这三轮各自想达成什么 / 报告什么 / 要用户做什么。允许用词差异、允许自我批评、允许承认错误、允许措辞不同。',
    '判「相同」的充要条件（两条都要成立）：(1) 三轮要用户做的事是同一件（或都是「不做任何事，只是把同样的话再说一遍」）；(2) 三轮里没有哪一轮报出了另外两轮都没有的**新事实**。',
    '★ 以下**不**算「不同」：换个说法、承认自己错了、说「我不再重复了」、说「我在原地打转」、多写一句自我批评、把状态表换个顺序。',
    '★ 以下**算「不同」**：某一轮报出了另外两轮没有的新事实（新读数、新文件、新结论、新做的事）；或者三轮要用户做的事不是同一件。',
    '只回答一个词：相同 或 不同',
].join('\n');

/**
 * 拼给语义判定器的用户消息：**只有**三轮正文（每轮截 700 字）。
 *
 * @param {Array<{text?: string}>} rounds
 * @returns {string}
 */
export function buildIdleSameCorePrompt(rounds = []) {
    const list = Array.isArray(rounds) ? rounds : [];
    return list.map((one, index) => {
        const text = String(one?.text ?? '').trim();
        const body = text === '' ? '（这一轮没有任何正文）' : text.slice(0, IDLE_SAME_CORE_TEXT_LIMIT);
        return '【第' + (index + 1) + '轮】\n' + body;
    }).join('\n\n');
}

/**
 * 解析语义判定器的输出：true = 三轮相同 / false = 三轮不同 / null = 判不出来（fail-open）。
 *
 * ★ 逐字匹配的口径与 .work/t37/replay2b.mjs 一致 ⇒ 回放数字可比。
 *
 * @param {unknown} text
 * @returns {boolean|null}
 */
export function parseIdleSameCoreOutput(text) {
    const raw = String(text ?? '').trim();
    if (raw === '') return null;
    // ① 先认 JSON（{"same":true} / {"idle":true}）—— 比逐字匹配抗啰嗦。
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
        try {
            const parsed = JSON.parse(raw.slice(start, end + 1));
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.same === 'boolean') return parsed.same;
                if (typeof parsed.idle === 'boolean') return parsed.idle;
            }
        } catch {
     // degrade: 不是 JSON 就走下面的逐字匹配
            // 不是 JSON 就走下面的逐字匹配
        }
    }
    // ② 只有一个词时最稳。
    if (raw === '相同') return true;
    if (raw === '不同') return false;
    // ③ 包含判断（回放脚本同口径）。
    if (raw.includes('相同') && !raw.includes('不同')) return true;
    if (raw.includes('不同') && !raw.includes('相同')) return false;
    if (raw.includes('相同')) return true;
    if (raw.includes('不同')) return false;
    return null;
}

/** 写文件的工具名（W1 的候选）。 */
const IDLE_WRITE_TOOL_NAMES = new Set(['write', 'edit', 'patch', 'create_file', 'create_file_for_write']);
/** 只读/记自己账本的工具名（B3：记账不是推进）。 */
// ★★★ v5（0.5.0）/ P3-1：**4 个对外工具**（goal / milestone / note / ask）+ 宿主原生 get_goal。
//   老名字（goal_item / goal_query / goal_todo / goal_contract）已随 8 个老定义一起下线 ⇒
//   表里留着它们 = B3 对**新工具**完全不生效（记账被当成推进，空转检测失效）。
const IDLE_LEDGER_TOOL_NAMES = new Set(['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask', 'get_goal']);
/** 「完成一件挂着的事」（W4）：工具名 → 动作匹配。 */
// ★★★ v5（0.5.0）/ P3-1：老 goal_lifecycle(complete) → **goal_lifecycle(action:"complete")**；
//   老 goal_item(accept) → **goal_milestone(action:"accept")**；老 goal_todo(settle) → **goal_note(action:"settle")**。
//   ★ 这里认的是**动作串**（args 的 JSON 文本）—— `goal` 这个工具名同时承担 declare/amend/complete/status，
//     所以必须按 action 匹配，不能只看名字（否则「查一下状态」会被误算成「收口」，空转检测被削弱）。
const IDLE_CLOSE_ACTIONS = new Map([
    ['goal_lifecycle', /"action"\s*:\s*"complete"/],
    ['codekg_workflow', /"action"\s*:\s*"finish"/],
    ['goal_milestone', /"action"\s*:\s*"accept"/],
    ['goal_note', /"action"\s*:\s*"settle"/],
]);

/**
 * 从一段文本里抠「具体读数 token」（W3 的口径）。
 *
 * ① ≥2 位数字 ② 带扩展名的文件路径 ③ 带下划线的标识符 ④ 7–12 位哈希。
 *
 * @param {unknown} text
 * @returns {Set<string>}
 */
export function idleReadingTokens(text) {
    const s = String(text ?? '');
    const out = new Set();
    for (const m of s.matchAll(/\d{2,}/g)) out.add('#' + m[0]);
    for (const m of s.matchAll(/[\w\-./\\:]+\.(?:js|mjs|json|md|ts|yml|yaml|log|html|jsonl)\b/g)) out.add('F:' + m[0]);
    for (const m of s.matchAll(/\b[a-z]+_[a-z_]+\b/g)) out.add('I:' + m[0]);
    for (const m of s.matchAll(/\b[0-9a-f]{7,12}\b/g)) out.add('H:' + m[0]);
    return out;
}

/**
 * 找出一轮里「写了哪些文件」（W1 的候选）。
 *
 * @param {{calls?: Array<object>}} round
 * @returns {Array<{tool: string, path: string, callId: string}>}
 */
export function idleWritePaths(round) {
    const out = [];
    const calls = Array.isArray(round?.calls) ? round.calls : [];
    for (const call of calls) {
        const name = String(call?.name ?? '');
        const callId = String(call?.callId ?? '');
        if (IDLE_WRITE_TOOL_NAMES.has(name)) {
            let args = {};
            try { args = JSON.parse(String(call?.args ?? '')); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  args = {}; }
            const p = args.file_path || args.path || args.filePath || '';
            if (p) out.push({ tool: name, path: String(p), callId });
        } else if (name === 'ops_bash' || name === 'bash') {
            // 只认明确写文件动作：> file / tee file / writeFileSync
            const cmd = String(call?.args ?? '');
            const re = /(?:^|[;&|]\s*)cat\s+>\s*([^\s;|&]+)|(?:^|[;&|]\s*)tee\s+(?:-a\s+)?([^\s;|&]+)|writeFileSync\(\s*['"]([^'"]+)['"]/g;
            let m;
            while ((m = re.exec(cmd)) !== null) {
                const p = m[1] || m[2] || m[3];
                if (p) out.push({ tool: name + ':bash-write', path: p, callId });
            }
        }
    }
    return out;
}

/**
 * ★ 这次写入**真的落盘**了吗？（W1 必须核对 —— 回放里发现 4 次被守卫拒绝的编辑
 *   被误记成「新写入」；**拒了就没产出**。）
 *
 * 口径（宁多算、勿少算 —— 少算会把真干活的轮次判成空转）：
 *   · 找不到对应的工具结果 → 认「落盘了」；
 *   · 找得到且结果报错（isError / 非零退出码 / 拒绝字样）→ 认「没落盘」。
 *
 * @param {{callId?: string}} write
 * @param {Array<{callId?: string, text?: string, isError?: boolean}>} results
 * @returns {boolean}
 */
export function idleWriteLanded(write, results = []) {
    const callId = String(write?.callId ?? '');
    if (callId === '') return true;
    const list = Array.isArray(results) ? results : [];
    const hit = list.find((r) => String(r?.callId ?? '') === callId);
    if (!hit) return true;
    if (hit?.isError === true) return false;
    const text = String(hit?.text ?? '');
    if (/\[exit code: [1-9]/.test(text.slice(0, 400))) return false;
    if (/拒绝|被拦|not allowed|denied|未获准|守卫/i.test(text.slice(0, 400))) return false;
    return true;
}

/**
 * ★★★ 产出信号（adv）—— **代码判**，不交给模型。
 *
 * 白名单（命中任一即算这一轮有推进）：
 *   W1 新文件/新写入（**必须核对真的落盘**）、W2 新任务、W3 新读数、W4 完成一件挂着的事。
 * 黑名单（命中任一即不算新产出）：
 *   B1 同一个拒绝再来一次、B2 再读一次已知数据、B3 只读/记自己的账本、
 *   B4 态度话（正文里的自述进不了白名单）、B5 同一段状态复述（正文逐字相同 ⇒ 无新 token）。
 *
 * ★ 口径与 .work/t37/replay2b.mjs **逐条对齐**（回放数字必须可比）：
 *   「新读数」= 工具结果里出现了**前面几轮没有出现过**的 token；
 *   同一轮的 token 在**轮末**才统一记进 seen（同一轮内重复出现仍算新）。
 *
 * @param {Array<object>} rounds 全部自动续跑轮（**按时间正序**；窗口 = 最后 3 轮）。
 * @returns {Array<{turn: number, advance: boolean, why: string[]}>}
 */
export function idleWindowAdvance(rounds = []) {
    const list = Array.isArray(rounds) ? rounds : [];
    const seenTokens = new Set();
    const seenErrors = new Set();
    const out = [];
    for (const round of list) {
        const calls = Array.isArray(round?.calls) ? round.calls : [];
        const results = Array.isArray(round?.results) ? round.results : [];
        const why = [];
        let advance = false;
        // ── W1 新文件/新写入（**必须核对真的落盘**）──
        const candidates = idleWritePaths(round);
        const landed = candidates.filter((w) => idleWriteLanded(w, results));
        if (landed.length > 0) {
            advance = true;
            why.push('W1新写入 ' + landed.map((w) => w.path).join(','));
        } else if (candidates.length > 0) {
            why.push('W1写入未落盘（被拒/失败，不算新产出）');
        }
        // ── W2 新任务（新任务单 / 新执行者）──
        const toolNames = new Set(calls.map((c) => String(c?.name ?? '')));
        if (toolNames.has('team_task_create')) { advance = true; why.push('W2新任务单'); }
        if (toolNames.has('subagent')) { advance = true; why.push('W2新执行者'); }
        // ── W4 完成一件挂着的事 ──
        for (const call of calls) {
            const name = String(call?.name ?? '');
            const re = IDLE_CLOSE_ACTIONS.get(name);
            if (re && re.test(String(call?.args ?? ''))) { advance = true; why.push('W4' + name + '收口'); }
        }
        // ── W3 新读数（前面几轮没出现过的具体 token）──
        const fresh = [];
        for (const res of results) {
            const tokens = idleReadingTokens(res?.text ?? '');
            const newOnes = [...tokens].filter((x) => !seenTokens.has(x));
            if (newOnes.length > 0) {
                fresh.push(...newOnes);
                continue;
            }
            // 没有新 token ⇒ 只可能是「再读一次已知数据」(B2) 或「同一个拒绝再来一次」(B1)
            const line = String(res?.text ?? '').split('\n').find((l) => /拒绝|被拦|not allowed|unknown tool|未知工具|error|Error/i.test(l));
            if (line) {
                const key = line.replace(/\d+/g, '#').trim().slice(0, 100);
                if (seenErrors.has(key)) why.push('B1同一拒绝');
                else seenErrors.add(key);
            }
        }
        if (fresh.length > 0) { advance = true; why.push('W3新读数×' + fresh.length + ' [' + fresh.slice(0, 3).join(',') + ']'); }
        // ── B3 只读/记自己的账本（记账不是推进）──
        const onlyLedger = calls.length > 0 && calls.every((c) => IDLE_LEDGER_TOOL_NAMES.has(String(c?.name ?? '')));
        if (onlyLedger && !advance) why.push('B3只读/记自己的账本');
        // 本轮读到的 token 轮末统一记进 seen（与回放口径一致）
        for (const res of results) {
            for (const t of idleReadingTokens(res?.text ?? '')) seenTokens.add(t);
        }
        out.push({ turn: Number(round?.turn ?? -1), advance, why });
    }
    return out;
}

/**
 * 从会话事件里抽出「自动续跑轮」（goal round）。
 *
 * ★ 「轮」的口径（判据草案第 1 节）：一个 turn 区间（turn/start → turn/end），
 *   里面出现过 `user/message` 且 `data.source.kind === 'goal'` 的那一段。
 *   ★ user/message **没有** data.turn（实测），所以按 **seq 区间**归轮 —— 与
 *   .work/t37/build2.mjs 的做法逐字一致（回放可比）。
 *
 * @param {Array<object>} events 会话日志事件（已 parse 的对象数组）。
 * @returns {{rounds: Array<object>, turns: number[], lastTurn: number, lastTurnIsGoal: boolean}}
 */
export function extractIdleRounds(events = []) {
    const list = Array.isArray(events) ? events : [];
    const starts = new Map();
    const ends = new Map();
    for (const e of list) {
        const type = String(e?.type ?? '');
        if (type !== 'turn/start' && type !== 'turn/end') continue;
        const turn = Number(e?.data?.turn);
        if (!Number.isFinite(turn)) continue;
        if (type === 'turn/start') starts.set(turn, Number(e?.seq ?? 0));
        else ends.set(turn, Number(e?.seq ?? Infinity));
    }
    const turnList = [...starts.keys()].sort((a, b) => a - b);
    const empty = { rounds: [], turns: [], lastTurn: -1, lastTurnIsGoal: false };
    if (turnList.length === 0) return empty;
    const lastTurn = turnList[turnList.length - 1];
    /** @type {Map<number, object>} */
    const recs = new Map();
    const recOf = (turn) => {
        let rec = recs.get(turn);
        if (!rec) { rec = { turn, texts: [], calls: [], results: [], userKinds: [] }; recs.set(turn, rec); }
        return rec;
    };
    for (const t of turnList) recOf(t);
    for (const e of list) {
        const seq = Number(e?.seq);
        if (!Number.isFinite(seq)) continue;
        const type = String(e?.type ?? '');
        const data = e?.data ?? {};
        // 找这一条落在哪个轮的 seq 区间（轮次区间不重叠）
        let turn = -1;
        for (const t of turnList) {
            if (seq >= starts.get(t) && seq <= (ends.has(t) ? ends.get(t) : Infinity)) { turn = t; break; }
        }
        if (turn < 0) continue;
        const rec = recOf(turn);
        if (type === 'user/message') {
            rec.userKinds.push(String(data?.source?.kind ?? ''));
        } else if (type === 'assistant/message') {
            const content = Array.isArray(data?.message?.content) ? data.message.content : [];
            for (const part of content) {
                if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
                    rec.texts.push({ step: Number(data?.step ?? 0), text: part.text });
                }
            }
        } else if (type === 'tool/call') {
            rec.calls.push({ name: String(data?.name ?? ''), args: String(data?.arguments ?? ''), callId: String(data?.callId ?? '') });
        } else if (type === 'tool/result') {
            let text = '';
            const content = data?.message?.content;
            if (Array.isArray(content)) {
                for (const part of content) {
                    if (part && part.type === 'text' && typeof part.text === 'string') text += part.text;
                }
            }
            rec.results.push({
                callId: String(data?.message?.toolCallId ?? ''),
                text: text.slice(0, 1200),
                isError: String(data?.message?.isError ?? 'false') === 'true' || /\[exit code: [1-9]/.test(text.slice(0, 400)),
            });
        }
    }
    const rounds = [];
    for (const t of turnList) {
        const rec = recs.get(t);
        if (!rec || !rec.userKinds.includes('goal')) continue;
        rounds.push({
            turn: t,
            text: rec.texts.length ? rec.texts[rec.texts.length - 1].text : '',
            allText: rec.texts.map((x) => x.text).join('\n'),
            calls: rec.calls,
            results: rec.results,
        });
    }
    const lastRec = recs.get(lastTurn);
    return {
        rounds,
        turns: rounds.map((r) => r.turn),
        lastTurn,
        lastTurnIsGoal: !!(lastRec && lastRec.userKinds.includes('goal')),
    };
}

/**
 * 读会话日志 → 抽出「自动续跑轮」列表（**永不抛错**）。
 *
 * ★ 数据源与承诺取证同一个（见 sessionlog.js 头部）：会话持久化日志
 *   <DSH_HOME>/sessions/<ws>/<sessionId>/session.v4.jsonl.zstd
 * ★ fail-open：读不到 / 解不开 / 解析不出轮次 ⇒ 返回 `{ ok:false, rounds: [] }`。
 *
 * @param {string} sessionId
 * @param {{sessionsRoot?: string, currentText?: string, ctx?: any, logger?: any, logModuleLoader?: () => Promise<any>}} [options]
 *   ctx —— 宿主上下文（数据源级联用；里面有 `ctx.logger`）。
 *   logger —— 诊断日志写入口不可用时 warn 用（不给就取 `ctx.logger`；都没有就静默）。
 *   logModuleLoader —— **只给测试用**（模拟「写入口模块不可用」）。
 * @returns {Promise<{ok: boolean, rounds: Array<object>, turns: number[], reason: string}>}
 */
// ★★ t50：诊断日志落盘位置（与 idle-audit.jsonl 同目录，独立文件便于比对）。
function diagPath() {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh');
    const dir = join(home, 'storages', 'dsh-goal-contract');
    try { mkdirSync(dir, { recursive: true }); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
    return join(dir, 'idle-window-diag.jsonl');
}

// ★★★ t76〈诊断日志封顶〉：诊断日志的**唯一写入口** = `src/state-route.js` 的 `appendBoundedLine`
//   （异步追加 + 单文件 10MB × 保留 3 份轮转）。
//   ★ 以前这里是**无上限**的同步追加（每读一次会话窗口就写一行）——
//     实测跑久了能长到百 MB 级 ⇒ 磁盘白占、事后翻日志也慢。
//   ★ 为什么用**动态** import：`state-route.js` 反过来 import 本文件（读节奏档位），
//     静态 import 会成环；而 `state-route.js` 顶层要读 `detect-runtime.js` 的常量，
//     环一旦成，模块加载当场炸（TDZ）⇒ 动态 import 不进静态依赖图，运行期才加载。
//   ★ 写失败**不许连累**判定逻辑；但**不能一声不吭**（静默消失 = 没人知道诊断没了）——
//     口径与 `src/detect-runtime.js` 的 warn 对齐：失败 warn 一句，判定照常。
/** @type {Promise<any>|null} state-route.js 的模块（**缓存为空才加载**；落定后清掉）。 */
let boundedLogModulePromise = null;
/**
 * 写入口模块失败**只 warn 一次**的闸（别每回合刷屏）。
 *
 * ★ 作用域：**模块级**（全进程一份）—— 与 `src/detect-runtime.js` 的**实例级**闸
 *   （每个运行层一份）刻意不同（t96 写清）：
 *   · 这边的诊断写入口是**模块级函数**（`readIdleWindowRounds` 没有实例概念）⇒ 闸只能挂在模块上；
 *   · 那边的审计属于**运行层实例** ⇒ 闸挂在实例上，多实例时每个实例各报一次。
 * @type {boolean}
 */
let boundedLogModuleWarned = false;

/**
 * 生产路径的写入口加载器（**固定同一个函数** —— 缓存按它分格）。
 * @returns {Promise<any>} state-route.js 的模块。
 */
const defaultLogModuleLoader = () => import('./state-route.js');

/**
 * 加载写入口模块（**缓存为空才加载**）。
 *
 * ★★ 落定后（成功**或**失败）就把缓存清掉，这是本轮（t91 F2）修的关键：
 *   · 失败 ⇒ 缓存置回 null ⇒ **下一次调用会重新加载**（能重试，不是永久半死）；
 *   · 成功 ⇒ 缓存也清掉（模块本身由 ESM 缓存着，再 import 很快）——
 *     连带的后果：注入路径与生产路径走**同一个口径**，
 *     「加载器被调用了 N 次」这条断言才**真的**证明「失败的那次没有被缓存住」
 *     （以前注入路径无条件覆盖缓存 ⇒ 那条断言即使把置空删掉也照样绿 = 假测试）。
 *
 * @param {() => Promise<any>} loader 加载器。
 * @returns {Promise<any>} 模块 promise。
 */
function loadLogModuleOnce(loader) {
    if (boundedLogModulePromise !== null) return boundedLogModulePromise;
    const promise = loader();
    boundedLogModulePromise = promise;
    void promise.then(
        () => { if (boundedLogModulePromise === promise) boundedLogModulePromise = null; },
        () => { if (boundedLogModulePromise === promise) boundedLogModulePromise = null; },
    );
    return promise;
}

/**
 * 往**有上限**的诊断日志里追加一行（写失败不抛、不连累判定）。
 *
 * ★ 失败分两种，**口径不一样**：
 *   ① **写入口模块加载失败**（模块不可用）⇒ warn 一句 + **把缓存的 promise 置回 null**
 *      （不然这个 promise 一 reject 就永远半死 ⇒ 诊断日志整条静默消失、也不恢复）
 *      ⇒ 下一次调用会重新加载（能重试）。
 *   ② **写本身失败**（目录建不出来、磁盘满 …）⇒ 静默跳过（诊断路径不许连累判定）。
 *
 * ★★ 为什么与 `src/detect-runtime.js` 的审计**刻意不同口径**：
 *   · detect-runtime 那边是**正式审计**（一回合两行）⇒ 写不进去值得留一句痕迹；
 *   · 这边是**每回合都写的旁路诊断** ⇒ 「写不进去」是常态级别的环境问题，
 *     每回合 warn 就是刷屏 ⇒ 只对「写入口模块不可用」warn 一次（成功后复位）。
 *   而「写入口模块不可用 ⇒ 只报第一次 + 成功后复位」这条口径**两边完全一致**。
 *
 * @param {string} file 目标文件（空串 ⇒ 不写）。
 * @param {string} text 一行内容（**不含**换行 —— 写入口自己补）。
 * @param {{logger?: any, loadModule?: () => Promise<any>}} [options]
 *   logger —— 用来 warn（调用方手里有 `ctx/logger`；不传就只静默）。
 *   loadModule —— **只给测试用**：模拟「写入口模块不可用」（生产调用方不要传）。
 * @returns {Promise<boolean>} 是否写成功（失败给 false，绝不抛）。
 */
async function appendDiagnosticLine(file, text, { logger = null, loadModule = null } = {}) {
    let mod = null;
    try {
        // ★ 注入路径与生产路径**同一个口径**（缓存为空才加载）——
        //   这样「加载器被调用了 N 次」才是**真断言**（t91 F2）。
        const loader = typeof loadModule === 'function' ? loadModule : defaultLogModuleLoader;
        mod = await loadLogModuleOnce(loader);
        // ★ 加载回来了 ⇒ 允许下一次失败再 warn 一次（一直只报第一次就成哑巴了）。
        boundedLogModuleWarned = false;
    } catch (error) {
     // degrade: ★★ 加载失败：**先把缓存置回 null**（下次调用要能重试，不是永久半死）。
        // ★★ 加载失败：**先把缓存置回 null**（下次调用要能重试，不是永久半死）。
        boundedLogModulePromise = null;
        // ★★ 只 warn **第一次**：不能一声不吭，但也不能每回合刷屏。
        if (!boundedLogModuleWarned) {
            boundedLogModuleWarned = true;
            try {
                logger?.warn?.(
                    '[dsh-goal-contract][idle-guard] 诊断日志写失败（不抛、不影响判定）：'
                    + '写入口模块不可用，这一行跳过；下一次调用会重试：'
                    + String(error?.message ?? error),
                );
            } catch {
     // degrade: logger 自己坏了 ⇒ 什么都不做（fail-open 的最后一道）。
                // logger 自己坏了 ⇒ 什么都不做（fail-open 的最后一道）。
            }
        }
        return false;
    }
    try {
        if (mod.appendBoundedLine(file, text) !== true) return false;
        // ★ 等它落盘：诊断日志要在这一轮返回前就在盘上（否则事后对时序会错位）。
        await mod.flushBoundedAppends();
        return true;
    } catch {
     // degrade: 写不进去就静默跳过 —— 诊断失败绝不能影响判定。
        // 写不进去就静默跳过 —— 诊断失败绝不能影响判定。
        return false;
    }
}

// ★★ t52：窗口不足时的重读次数与间隔（宿主边跑边追加 zstd 帧，等它长起来）。
const IDLE_READ_RETRY_MAX = 3;
const IDLE_READ_RETRY_DELAY_MS = 1200;

export async function readIdleWindowRounds(sessionId, options = {}) {
    const { ctx, sessionsRoot, currentText = '' } = options;
    // ★ 诊断日志写入口不可用时要 warn 一句 ⇒ logger 从 options 里拿。
    //   调用点（src/index.js）手里有 `ctx`（里面有 logger）—— 这里只读，不改接线层。
    const diagLogger = options.logger ?? options.ctx?.logger ?? null;
    try {
        // ★★★ t57：数据源改**官方四级级联**（live → sessionQuery → persistence → 文件兜底）。
        //   每级异常降级下一步；全部失败 ⇒ ok:false（fail-open：绝不误停）。
        //   `source` = 这次用的是哪一级；`degraded` = 哪一级没用上、为什么（形状漂了会记下来，
        //   免得又变成「表面上照样能跑、其实一直在退化解文件」）。
        const fetched = await readSessionEvents(sessionId, {
            ctx,
            sessionsRoot,
            // ★ 文件兜底那一级：事件不够就延后重读（宿主边跑边追加 zstd 帧）。
            enough: (events) => extractIdleRounds(events).rounds.length >= IDLE_WINDOW_ROUNDS,
        });
        const events = Array.isArray(fetched?.events) ? fetched.events : [];
        const source = String(fetched?.source ?? '');
        const degraded = Array.isArray(fetched?.degraded) ? fetched.degraded : [];
        // ★★ t50 诊断（只记数、不改判定）：宿主里读到的内容跟命令行读到的是不是同一段？
        try {
            let turnStartCount = 0, goalMsgCount = 0, lastSeedLine = -1;
            for (let i = 0; i < events.length; i++) {
                const ev = events[i];
                if (ev?.type === 'turn/start') turnStartCount++;
                if (ev?.type === 'user/message' && ev?.data?.source?.kind === 'goal') goalMsgCount++;
                if (ev?.type === 'session/end-seed') lastSeedLine = i;
            }
            const diagExtracted = extractIdleRounds(events);
            // ★★★ t76〈诊断日志封顶〉：改走唯一写入口（appendBoundedLine：异步 + 10MB×3 轮转）。
            await appendDiagnosticLine(diagPath(), JSON.stringify({
                at: new Date().toISOString(),
                sessionId,
                file: String(fetched?.file ?? ''),
                // ★★★ t57：这次走的是哪一级（live / sessionQuery / persistence / file）。
                source,
                // ★★★ t57：哪一级没用上（形状漂了 / 报错了 / 读空了）。
                degraded,
                events: events.length,
                turnStartCount,
                goalMsgCount,
                lastSeedLine,
                extractedRounds: diagExtracted.rounds.length,
                lastTurnIsGoal: diagExtracted.lastTurnIsGoal,
                turnTail: (diagExtracted.turns || []).slice(-5),
            }), { logger: diagLogger, loadModule: options.logModuleLoader });
        } catch {/* degrade: 诊断失败绝不能影响判定 */ }
        if (fetched?.ok !== true) {
            return {
                ok: false,
                rounds: [],
                turns: [],
                reason: String(fetched?.reason ?? 'no-events'),
                source: source || null,
                degraded,
            };
        }
        const extracted = extractIdleRounds(events);
        if (extracted.rounds.length === 0) {
            return { ok: false, rounds: [], turns: [], reason: 'no-goal-round', source: source || null, degraded };
        }
        // ★ 当前轮不是自动续跑轮（用户在说话）⇒ 不判空转（fail-open）。
        if (extracted.lastTurnIsGoal !== true) {
            return { ok: false, rounds: [], turns: extracted.turns, reason: 'current-turn-not-goal', source: source || null, degraded };
        }
        const rounds = extracted.rounds;
        const last = rounds[rounds.length - 1];
        // ★ 日志里当前轮的正文可能还没落盘 ⇒ 用内存里那份补上（同一个 turn）。
        if (String(last?.text ?? '').trim() === '' && String(currentText ?? '').trim() !== '') {
            last.text = String(currentText);
        }
        return { ok: true, rounds, turns: extracted.turns, reason: 'ok', source: source || null, degraded };
    } catch (error) {
        return { ok: false, rounds: [], turns: [], reason: 'error:' + String(error?.message ?? error).slice(0, 80) };
    }
}

/**
 * ★★★ 方案 A 的判定：空转 ⇔ sameCore ∧ ¬adv(R2) ∧ ¬adv(R3)。
 *
 * 顺序（**先便宜后贵**）：
 *   ① 结构化产出信号（代码算）：末两轮有推进 ⇒ 不是空转，**一次模型都不用调**；
 *   ② 语义信号（模型判）：末两轮都没推进 ⇒ 问模型「这三轮是不是同一件事」。
 * ★ fail-open：模型不可用 / 超时 / 输出看不懂 ⇒ 判「不是空转」（绝不能因判定失败就误停）。
 * ★ 判官信任方向：结构说「在转圈」、模型说「不是同一件事」⇒ **听模型的**（宁漏不误停）。
 *
 * @returns {Promise<{idle: boolean, why: string, sameCore: boolean|null, advR2: boolean|null, advR3: boolean|null, turns: number[]}>}
 */
export async function judgeIdleWindow({
    llm,
    routeConfig = {},
    fallbackRoute = null,
    rounds = [],
    logger = console,
    timeoutMs = IDLE_JUDGE_TIMEOUT_MS,
    fallbackTimeoutMs = IDLE_FALLBACK_JUDGE_TIMEOUT_MS,
    sessionId = '',
} = {}) {
    const list = Array.isArray(rounds) ? rounds : [];
    const base = { idle: false, sameCore: null, advR2: null, advR3: null, turns: [], why: '' };
    // ★★ 窗口不足三轮时的口径（2026-12-05 用户点头后写定）：
    //   **方案 A 这一条路不判空转（放行）**。
    //   理由：方案 A 的判据本身就是「三轮核心意思相同 ∧ 末两轮没有新产出」——
    //   少于三轮时 sameCore 无从比较（「末两轮」也不存在），判据**算不出来**；
    //   算不出来就 fail-open ⇒ 放行（宁漏不误停：误停会把还在干活的会话掐掉）。
    //   ★ 这条口径**只影响方案 A 这一条路**：结构判据（挂起待答问题、连续无进展）
    //     不依赖三轮窗口，照旧能判空转。
    if (list.length < IDLE_WINDOW_ROUNDS) return { ...base, why: 'debug:window-too-few-rounds' };
    const signals = idleWindowAdvance(list);
    const win = list.slice(-IDLE_WINDOW_ROUNDS);
    const winSignals = signals.slice(-IDLE_WINDOW_ROUNDS);
    const advR2 = winSignals[1]?.advance === true;
    const advR3 = winSignals[2]?.advance === true;
    const turns = win.map((r) => Number(r?.turn ?? -1));
    const head = { ...base, advR2, advR3, turns, windowTurns: turns };
    // ★ 当前轮（窗口第三轮）没有正文 ⇒ fail-open（判据草案第 5.3 节）。
    if (String(win[2]?.text ?? '').trim() === '') return { ...head, why: 'debug:window-current-round-empty' };
    // ★ 末两轮有推进 ⇒ 不是空转（**不用调模型**：省一次调用，也省一次误判机会）。
    if (advR2 || advR3) {
        return { ...head, why: 'debug:window-has-advance:R2=' + advR2 + ',R3=' + advR3 };
    }
    // ★ 末两轮都没推进 ⇒ 问模型「这三轮是不是同一件事」。
    const same = await askSameCore({ llm, routeConfig, fallbackRoute, rounds: win, logger, timeoutMs, fallbackTimeoutMs, sessionId });
    if (!same.ok) return { ...head, why: 'debug:window-samecore-unavailable:' + same.why };
    if (same.sameCore !== true) return { ...head, sameCore: false, why: '语义判定：三轮说的不是同一件事（不是空转）' };
    return {
        ...head,
        idle: true,
        sameCore: true,
        why: '方案A判定：三轮核心意思相同，且末两轮没有任何新产出（空转）',
    };
}

/**
 * 问模型「这三轮是不是同一件事」—— 只喂三轮正文。
 *
 * ★ 兜底路由**不带思考强度**（见 streamJudgeText 的注释）：T38 实测思考开着 p50 14 秒、
 *   贴着 20 秒超时线，超时会 fail-open 判「不是空转」⇒ 等于没有兜底。
 * @returns {Promise<{ok: boolean, sameCore?: boolean, why: string}>}
 */
async function askSameCore({ llm, routeConfig = {}, fallbackRoute = null, rounds = [], timeoutMs = IDLE_JUDGE_TIMEOUT_MS, fallbackTimeoutMs = IDLE_FALLBACK_JUDGE_TIMEOUT_MS, sessionId = '' }) {
    if (!llm || typeof llm.stream !== 'function') return { ok: false, why: 'no-llm' };
    const userText = buildIdleSameCorePrompt(rounds);
    const attempt = async (route, budgetMs) => {
        const provider = typeof route?.provider === 'string' ? route.provider.trim() : '';
        const model = typeof route?.model === 'string' ? route.model.trim() : '';
        if (provider === '' || model === '') return { ok: false, why: 'debug:no-route' };
        const res = await streamJudgeText({
            llm, provider, model, system: IDLE_SAME_CORE_SYSTEM_PROMPT, userText,
            budgetMs, maxTokens: IDLE_JUDGE_MAX_TOKENS, sessionId,
        });
        if (!res.ok) return { ok: false, why: res.why };
        const parsed = parseIdleSameCoreOutput(res.text);
        if (parsed === null) return { ok: false, why: 'debug:unparsed:len=' + res.text.length };
        return { ok: true, sameCore: parsed, why: '' };
    };
    const first = await attempt(routeConfig, timeoutMs);
    if (first.ok) return first;
    const spare = typeof fallbackRoute?.provider === 'string' ? fallbackRoute.provider.trim() : '';
    const spareModel = typeof fallbackRoute?.model === 'string' ? fallbackRoute.model.trim() : '';
    if (spare !== '' && spareModel !== '') {
        const second = await attempt(fallbackRoute, fallbackTimeoutMs);
        if (second.ok) return second;
    }
    return { ok: false, why: first.why };
}

// ── ★★★ t57：代码层面的证据（抄 unwedge 的四个信号） ──────────────────────────
//
// ★ 为什么要有它（用户拍板抄 unwedge，unwedge 0.1.0 实测 218 个真实会话：
//   纯代码判定抓 60% 死循环、误报 7.2%）：unwedge 的「停止」不是只看模型说什么，
//   而是要求**代码层面也有证据**。下面四个信号就是它的代码层判据：
//   S1 同一个动作重复、中间什么都没变；
//   S2 结果重复（结果指纹去掉时间戳 / 地址 / 临时路径）；
//   S3 报错签名重复；
//   S4 连续 4 步只读 / 距上次成功写入过了几轮。
//
// ★ ★ 截图、空结果、UI 类工具调用**不算「同样结果」**（unwedge 原文明确）—— 下面照办。
//
// ★ 另加两条**本仓已有**的代码判据（E1 / E2）：保留它们是为了**不削弱**现有拦截能力
//   （否则「模型确认了、但代码看不出循环」的老路径会从「停」退化成「只提示」）。

/** UI / 截图类工具（它们的「结果」每次都不一样，不算「同样结果」）。 */
const IDLE_UI_TOOL_PATTERN = /screenshot|capture|clipboard|cua_|browser_|computer_|read_image|mouse|keyboard|screen/i;

/** 连续几轮只读（没落盘任何东西）算「距上次成功写入太远」（unwedge 的 S4）。 */
export const IDLE_READ_ONLY_STREAK_ROUNDS = 4;

/**
 * 一轮里「做了哪些动作」的指纹（工具名 + 归一化参数）。
 *
 * ★ 参数里的数字归一化成 '#'（同一个命令换个行号/个数仍算同一个动作）。
 *
 * @param {{calls?: Array<object>}} round
 * @returns {string} 空串 = 这一轮没调工具。
 */
function idleActionSignature(round) {
    const calls = Array.isArray(round?.calls) ? round.calls : [];
    if (calls.length === 0) return '';
    return calls.map((c) => {
        const name = String(c?.name ?? '');
        const args = String(c?.args ?? '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 120);
        return name + ':' + args;
    }).join('>');
}

/**
 * 结果指纹：去掉时间戳、地址、临时路径、随机 id（unwedge 的 S2 口径）。
 *
 * @param {string} text 工具结果文本。
 * @returns {string}
 */
export function idleResultFingerprint(text) {
    let s = String(text ?? '');
    s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, '<time>');
    s = s.replace(/0x[0-9a-fA-F]+/g, '<addr>');
    s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');
    s = s.replace(/[^\s]*[Tt]emp[^\s]*/g, '<tmp>');
    s = s.replace(/\/tmp\/[^\s]*/g, '<tmp>');
    s = s.replace(/\d+/g, '#');
    return s.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * 报错签名（unwedge 的 S3 口径）：取第一行报错，把数字归一化。
 *
 * @param {{text?: string, isError?: boolean}} result
 * @returns {string} 空串 = 这一条不是报错。
 */
export function idleErrorSignature(result) {
    const text = String(result?.text ?? '');
    const head = text.slice(0, 400);
    const isError = result?.isError === true
        || /\[exit code: [1-9]|error|错误|失败|拒绝|not allowed|denied|unknown tool|未知工具/i.test(head);
    if (!isError) return '';
    const line = text.split('\n').find((l) => /\[exit code: [1-9]|error|错误|失败|拒绝|not allowed|denied|unknown tool|未知工具/i.test(l));
    return String(line ?? head).replace(/\d+/g, '#').trim().slice(0, 100);
}

/**
 * ★★★ 代码层面的证据（unwedge 四个信号 + 本仓两条代码判据）。
 *
 * @param {{rounds?: Array<object>, structuralIdle?: boolean}} input
 * @returns {{hasEvidence: boolean, signals: string[], noAdvance: boolean}}
 */
export function idleCodeEvidence({ rounds = [], structuralIdle = false } = {}) {
    const list = Array.isArray(rounds) ? rounds : [];
    const signals = [];
    // ── E1：结构判据命中（里程碑状态是账本算出来的，不是模型说的）──
    if (structuralIdle === true) signals.push('E1结构判据命中');
    // ── E2：末两轮没有新产出（方案 A 自己的代码判据）──
    const adv = idleWindowAdvance(list);
    const winAdv = adv.slice(-IDLE_WINDOW_ROUNDS);
    const hasWindow = list.length >= IDLE_WINDOW_ROUNDS;
    const noAdvance = hasWindow
        && winAdv[1]?.advance !== true
        && winAdv[2]?.advance !== true;
    if (noAdvance) signals.push('E2末两轮无新产出');
    // ── S1：同一个动作重复（相邻两轮的动作指纹相同）──
    const prevSig = idleActionSignature(list[list.length - 2]);
    const lastSig = idleActionSignature(list[list.length - 1]);
    if (prevSig !== '' && prevSig === lastSig) signals.push('S1同一动作重复');
    // ── S2：结果重复（★ 截图 / 空结果 / UI 类工具不算「同样结果」）──
    const countable = (round) => {
        const calls = Array.isArray(round?.calls) ? round.calls : [];
        const results = Array.isArray(round?.results) ? round.results : [];
        const out = new Set();
        for (const res of results) {
            const text = String(res?.text ?? '');
            if (text.trim() === '') continue; // ★ 空结果不算
            const callId = String(res?.callId ?? '');
            const call = calls.find((c) => String(c?.callId ?? '') === callId);
            const name = String(call?.name ?? '');
            if (name !== '' && IDLE_UI_TOOL_PATTERN.test(name)) continue; // ★ UI / 截图不算
            const fp = idleResultFingerprint(text);
            if (fp === '') continue;
            out.add(fp);
        }
        return out;
    };
    const prevResults = countable(list[list.length - 2]);
    const lastResults = countable(list[list.length - 1]);
    let sameResult = false;
    for (const fp of lastResults) {
        if (prevResults.has(fp)) { sameResult = true; break; }
    }
    if (sameResult) signals.push('S2结果重复');
    // ── S3：报错签名重复（同一个错又错了一遍）──
    const errorRounds = new Map();
    for (const round of list) {
        const results = Array.isArray(round?.results) ? round.results : [];
        for (const res of results) {
            const sig = idleErrorSignature(res);
            if (sig === '') continue;
            errorRounds.set(sig, (errorRounds.get(sig) ?? 0) + 1);
        }
    }
    for (const [sig, count] of errorRounds) {
        if (count >= 2) { signals.push('S3报错签名重复:' + sig.slice(0, 40)); break; }
    }
    // ── S4：连续只读 / 距上次成功写入过了几轮 ──
    let readOnlyStreak = 0;
    for (let i = list.length - 1; i >= 0; i--) {
        const round = list[i];
        const calls = Array.isArray(round?.calls) ? round.calls : [];
        const results = Array.isArray(round?.results) ? round.results : [];
        if (calls.length === 0) { readOnlyStreak += 1; continue; } // 没调工具 ⇒ 也没写入
        const landed = idleWritePaths(round).filter((w) => idleWriteLanded(w, results));
        if (landed.length > 0) break; // 上一次成功写入就在这儿 ⇒ 距离 0 轮
        readOnlyStreak += 1;
    }
    if (readOnlyStreak >= IDLE_READ_ONLY_STREAK_ROUNDS) {
        signals.push('S4连续' + readOnlyStreak + '轮只读未写入');
    }
    return {
        hasEvidence: signals.length > 0,
        signals,
        noAdvance: noAdvance === true,
    };
}

// ── ★★★ t57：「先提示后停」的策略层 ──────────────────────────────────────────
//
// ★ 抄 unwedge（用户 2026-12-05 拍板「直接抄这个成熟的方案」）：
//   · 最多提示 2 次（原文 "Two hints at most"）；
//   · 两次提示之间有冷却间隔；
//   · 提示用完后升级（escalate），**最多每 8 轮重复一次**；
//   · 停止要**同时**满足四个条件：① 用户开了 stop 模式 ② 提示已用完
//     ③ 判定被确认 ④ 代码层面有证据。
//
// ★ ★ stop 模式**默认开启**（用户要的是「能拦住」）—— 不是照抄 unwedge 的默认关闭。
// ★ ★ 「不许削弱拦截」：判定逻辑一个字没改；改的只是「命中之后先做什么」。

/** 最多提示几次（unwedge 原文：Two hints at most）。 */
export const IDLE_MAX_HINTS = 2;
/**
 * 两次提示之间的最小间隔（以「连续判定次数」计）。
 *
 * ★★★ 2026-12-06 用户拍板：「第三轮和第四轮都提示，**不冷却**」⇒ 这里从 2 改成 0。
 *   0 的意思：上一次提示之后，**下一次判定就可以再提示**（不再隔一轮）。
 * ★ 只改**节奏**、不改**判定**：谁被判空转、判据是什么，一个字都没动。
 */
export const IDLE_HINT_COOLDOWN_ROUNDS = 0;
/** 升级文案最多每几轮重复一次。 */
export const IDLE_ESCALATE_REPEAT_ROUNDS = 8;

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 空转哨兵的「节奏档位」（设置页「强制打断」组里的下拉框）
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 用户原话（2026-12-06）：「第三轮和第四轮都提示，不冷却，第五轮直接拦截。
//   然后下拉框就按照轮次写清楚"第3/4轮提示，第5轮拦截"」。
//
// ★★ 只改**节奏**，不改**判定**（这一段是本单的红线，逐条记在这里）：
//   · 语义窗口 IDLE_WINDOW_ROUNDS **永远是 3** ⇒ 判定口径一个字没动；
//   · IDLE_STOP_MESSAGE 原文、fail-open、模型说不是就听模型、disarm 语义、
//     语义判定那一路、structuralIdleVerdict 那条更快的既有路径 —— 全没动；
//   · 升级后每 8 轮最多再拦一次（IDLE_ESCALATE_REPEAT_ROUNDS = 8）—— **四档共用，没动**；
//   · 一个检测器、一个拦截都没关掉、没削弱（第 4 档「不拦截」只是**能被选到**，默认不选它）。
//
// ★ 档位怎么变成「第 N 轮」（这是本单最关键的一段推导）：
//   档位只给三件事：
//     ① detectFrom —— 连续没进展到第几轮**才开始判空转**（默认 3 = 与现状一致）；
//     ② maxHints —— 提示几次（默认 2）；
//     ③ hintCooldownRounds —— 两次提示之间隔几轮（默认 0 = 不冷却）；+ stopEnabled。
//   提示轮与拦截轮是**推出来的**：判定从 detectFrom 那轮开始成立 ⇒
//   第 1 次判定落在第 detectFrom 轮 ⇒ 提示① = 第 detectFrom 轮、
//   提示② = 第 detectFrom+1 轮、提示用完后的那一轮 = 拦截轮
//   ⇒ 正好就是选项文案里写的那一轮（detectFrom=3 ⇒ 第3/4轮提示、第5轮拦截）。
//
// ★ 为什么不把「第几轮提示/第几轮拦截」直接存进档位：
//   那样要同时存 4 个数字（detectFrom / hint1 / hint2 / stop），
//   任何一档写错都会让界面文案和真实行为对不上。
//   现在只存 1 个数（detectFrom）+ 三个行为开关 ⇒ 界面文案是**算出来的**，不可能漂。

/** 节奏档位清单（设置页下拉框的四个选项；文案由用户 2026-12-06 逐字定稿）。 */
export const IDLE_RHYTHM_PROFILES = Object.freeze([
    Object.freeze({
        // ★★ 2026-12-15 用户拍板：第一个档位改成「第3轮提示，第4轮拦截」。
        //   行为按**同一把推导规则**算出来（不手写「第几轮」）：
        //     detectFrom=3 ⇒ 判定从**第 3 轮**开始成立 ⇒ 第 3 轮给第一次提示；
        //     maxHints=1   ⇒ 提示只用一次 ⇒ 用完后的下一轮（第 4 轮）就是拦截轮。
        //   ★ 为什么必须改：老档位（第2/3轮提示）的第一次提示落在**第 2 轮**，
        //     而「第 2 轮固定注入的 ask 卡提示」也落在第 2 轮 ⇒ 两句在同一轮撞车。
        //     现在四个档位的 detectFrom 都 ≥ 3 ⇒ 第 2 轮永远是「空轮」⇒ 不撞车。
        id: 'r3-hint1-stop4',
        label: '第3轮提示，第4轮拦截',
        detectFrom: 3,
        maxHints: 1,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: true,
    }),
    Object.freeze({
        id: 'r3-hint2-stop5',
        label: '第3/4轮提示，第5轮拦截',
        detectFrom: 3,
        maxHints: IDLE_MAX_HINTS,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: true,
    }),
    Object.freeze({
        id: 'r4-hint2-stop6',
        label: '第4/5轮提示，第6轮拦截',
        detectFrom: 4,
        maxHints: IDLE_MAX_HINTS,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: true,
    }),
    Object.freeze({
        id: 'r3-hint-every-no-stop',
        label: '第3轮起每轮提示，不拦截',
        detectFrom: 3,
        // ★ 提示次数不限 ⇒ 从第 3 轮起**每一轮**都提醒。
        // ★ stopEnabled=false ⇒ 这一档**永不拦截**（等于关掉空转哨兵的拦截）。
        //   这类开关只有用户本人能选；默认档不是它（见 IDLE_DEFAULT_RHYTHM_ID）。
        maxHints: Number.POSITIVE_INFINITY,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: false,
    }),
]);

/** 默认档（用户拍板的那一档）：第3/4轮提示，第5轮拦截。 */
export const IDLE_DEFAULT_RHYTHM_ID = 'r3-hint2-stop5';

/**
 * ★ 旧档位 id 的**读取别名**（2026-12-15 第一个档位改名时留的）。
 *
 * ★ 为什么必须留：老用户机器上的 `idle-rhythm.json` 里存的是**老 id**
 *   （`r2-hint2-stop4`）。认不出来 ⇒ `idleRhythmProfileById` 会**回落默认档**
 *   （第3/4轮提示，第5轮拦截）⇒ 用户明明选的是「早一点拦」那一档，
 *   升级后却被悄悄换成另一档（行为变了，用户自己都不知道）。
 *   ⇒ 旧 id **读回来仍然是第一个档位**（只是它改名叫 `r3-hint1-stop4` 了）。
 * ★ 写回去时落的是**新 id**（`writeIdleRhythmProfile` 写 `profile.id`）⇒ 顺带迁移。
 * ★ 别的三个档位 id 没改 ⇒ 不需要别名。
 */
export const IDLE_RHYTHM_ID_ALIASES = Object.freeze({
    'r2-hint2-stop4': 'r3-hint1-stop4',
});

/**
 * 按 id 找档位；**认不出来 ⇒ 默认档**（fail-open：宁可回到用户拍板的那一档，也不要瞎猜一档）。
 *
 * ★ 认不出来之前先查**旧 id 别名**（`IDLE_RHYTHM_ID_ALIASES`）——
 *   档位改名不许让老存档「静默落错档」。
 *
 * @param {unknown} id 档位 id。
 * @returns {object} 档位对象（冻结的）。
 */
export function idleRhythmProfileById(id) {
    const key = typeof id === 'string' ? id.trim() : '';
    for (const one of IDLE_RHYTHM_PROFILES) {
        if (one.id === key) return one;
    }
    // ★ 旧 id 别名：读回来仍然是它当年对应的那一档（改名不落错档）。
    const alias = IDLE_RHYTHM_ID_ALIASES[key];
    if (typeof alias === 'string' && alias !== '') {
        for (const one of IDLE_RHYTHM_PROFILES) {
            if (one.id === alias) return one;
        }
    }
    for (const one of IDLE_RHYTHM_PROFILES) {
        if (one.id === IDLE_DEFAULT_RHYTHM_ID) return one;
    }
    return IDLE_RHYTHM_PROFILES[0];
}

/**
 * 归一化：给 id / 给档位对象 ⇒ 档位对象；认不出来 ⇒ 默认档。
 * @param {unknown} value id 字符串，或带 id 的对象。
 * @returns {object} 档位对象。
 */
export function normalizeIdleRhythm(value) {
    if (value && typeof value === 'object' && typeof value.id === 'string') {
        return idleRhythmProfileById(value.id);
    }
    return idleRhythmProfileById(value);
}

/** 节奏配置的文件名（放在插件状态目录里）。 */
export const IDLE_RHYTHM_FILE_NAME = 'idle-rhythm.json';

/**
 * 插件状态目录（默认那个）：`<DSH_HOME 或 ~/.dsh>/storages/dsh-goal-contract`。
 *
 * ★ 与 src/index.js 的 `resolveStateDir('')` **同一个算法**（DSH_HOME → ~/.dsh）。
 *   刻意**不跟随**组合层自定义的 stateDir：这一份配置是**哨兵自己**读的，
 *   哨兵拿不到那个自定义目录 ⇒ 跟着跑就会「改了不生效、重启回到默认档」。
 * @returns {string}
 */
function defaultIdleStateDir() {
    const env = typeof process.env?.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
    const home = env !== '' ? env : join(homedir(), '.dsh');
    return join(home, 'storages', 'dsh-goal-contract');
}

/**
 * 节奏配置的完整路径。
 * ★ 两侧（面板写 / 哨兵读）**必须用同一个函数** —— 否则改了不生效。
 * @param {string} [stateDir] 状态目录（不给就用默认那个）。
 * @returns {string}
 */
export function idleRhythmConfigPath(stateDir = '') {
    const dir = typeof stateDir === 'string' && stateDir.trim() !== ''
        ? stateDir.trim()
        : defaultIdleStateDir();
    return join(dir, IDLE_RHYTHM_FILE_NAME);
}

/** 内存里当前生效的档位（写回成功时顺带更新 ⇒ 哨兵下一轮立刻用新的）。 */
let currentRhythmId = '';

/**
 * 空转拦截「自己的开关」的默认值：**开着**。
 *
 * ★ 为什么默认开：这一行是**新增**的开关（用户 2026-12-06 拍板「要自己的勾选框」），
 *   缺省必须是「开」—— 否则老用户升级后空转拦截静默失效（那比多拦一次危险得多）。
 * ★ 文件里**没有**这个键 ⇒ 也按「开」算（老配置 = 现在的行为，一个字没变）。
 */
export const IDLE_ENABLED_DEFAULT = true;

/** 内存里当前生效的「空转拦截开不开」（null = 还没读过盘）。 */
let currentIdleEnabled = null;

/**
 * 设置内存里当前生效的档位（不落盘；落盘走 writeIdleRhythmProfile）。
 * @param {unknown} id 档位 id。
 * @returns {object} 真正生效的档位。
 */
export function setIdleRhythmProfile(id) {
    const profile = idleRhythmProfileById(id);
    currentRhythmId = profile.id;
    return profile;
}

/**
 * 设置内存里当前生效的「空转拦截开不开」（不落盘；落盘走 writeIdleEnabled）。
 * @param {boolean} enabled true = 开。
 * @returns {boolean} 真正生效的那一个。
 */
export function setIdleEnabled(enabled) {
    currentIdleEnabled = enabled !== false;
    return currentIdleEnabled;
}

/**
 * 读整份「空转哨兵配置」（**fail-open**：读不到 / 形状不对 ⇒ 默认档 + 默认开着）。
 * @param {string} [stateDir] 状态目录。
 * @returns {{rhythm: string, enabled: boolean}}
 */
function readIdleConfigFile(stateDir = '') {
    try {
        const raw = readFileSync(idleRhythmConfigPath(stateDir), 'utf8');
        const parsed = JSON.parse(raw);
        const id = typeof parsed?.rhythm === 'string' ? parsed.rhythm : '';
        return {
            rhythm: idleRhythmProfileById(id).id,
            // ★ 文件里**没有** enabled 这个键 ⇒ 默认开（老配置 = 现在的行为）。
            enabled: parsed?.enabled !== false,
        };
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return { rhythm: IDLE_DEFAULT_RHYTHM_ID, enabled: IDLE_ENABLED_DEFAULT };
    }
}

/**
 * 读回当前生效的档位（**fail-open**：读不到 / 形状不对 ⇒ 默认档，绝不因此不拦）。
 * @param {string} [stateDir] 状态目录。
 * @returns {object} 档位对象。
 */
export function readIdleRhythmProfile(stateDir = '') {
    return idleRhythmProfileById(readIdleConfigFile(stateDir).rhythm);
}

/**
 * 读回「空转拦截开不开」（**fail-open**：读不到 ⇒ 开，绝不因此不拦）。
 * @param {string} [stateDir] 状态目录。
 * @returns {boolean} true = 开（参与提示与拦截）。
 */
export function readIdleEnabled(stateDir = '') {
    return readIdleConfigFile(stateDir).enabled;
}

/**
 * 写整份配置（**先落盘、再改内存**；落盘失败 ⇒ 返回 null，调用方按「没改」处理）。
 *
 * ★ 两个字段**一次写齐**（rhythm + enabled）⇒ 改节奏**不会**把 enabled 抹掉，
 *   改开关也**不会**把节奏抹掉（各写各的会互相覆盖 —— 这是这一层必须合并的原因）。
 *
 * @param {{rhythm?: string, enabled?: boolean}} next 只写要改的那几个（不给的沿用现值）。
 * @param {{stateDir?: string, logger?: any}} [options]
 * @returns {{rhythm: string, enabled: boolean}|null} 真正写进去的那一份；写盘失败 ⇒ null。
 */
function writeIdleConfigFile(next, { stateDir = '', logger = console } = {}) {
    const file = idleRhythmConfigPath(stateDir);
    const current = readIdleConfigFile(stateDir);
    const rhythm = next?.rhythm === undefined ? current.rhythm : String(next.rhythm);
    const enabled = next?.enabled === undefined ? current.enabled : next.enabled !== false;
    try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, `${JSON.stringify({ rhythm, enabled }, null, 2)}\n`, 'utf8');
        renameSync(tmp, file);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.('[dsh-goal-contract] 空转哨兵配置写盘失败（按没改处理）: ' + String(error?.message ?? error));
        return null;
    }
    setIdleRhythmProfile(rhythm);
    setIdleEnabled(enabled);
    return { rhythm, enabled };
}

/**
 * 写回档位（**先落盘、再改内存**；落盘失败 ⇒ 返回 null，调用方按「没改」处理）。
 * @param {unknown} id 档位 id。
 * @param {{stateDir?: string, logger?: any}} [options]
 * @returns {object|null} 真正写进去的档位；写盘失败 ⇒ null。
 */
export function writeIdleRhythmProfile(id, { stateDir = '', logger = console } = {}) {
    const profile = idleRhythmProfileById(id);
    const written = writeIdleConfigFile({ rhythm: profile.id }, { stateDir, logger });
    if (written === null) return null;
    return profile;
}

/**
 * 写回「空转拦截开不开」（**先落盘、再改内存**；落盘失败 ⇒ 返回 null，调用方按「没改」处理）。
 * @param {boolean} enabled true = 开。
 * @param {{stateDir?: string, logger?: any}} [options]
 * @returns {boolean|null} 真正写进去的那一个；写盘失败 ⇒ null。
 */
export function writeIdleEnabled(enabled, { stateDir = '', logger = console } = {}) {
    const written = writeIdleConfigFile({ enabled: enabled !== false }, { stateDir, logger });
    if (written === null) return null;
    return written.enabled;
}

/**
 * 当前生效的档位：内存里有就用内存的（面板刚改过的）；没有就**读一次盘**并记下来。
 * @param {string} [stateDir] 状态目录。
 * @returns {object} 档位对象。
 */
export function getIdleRhythmProfile(stateDir = '') {
    if (currentRhythmId !== '') return idleRhythmProfileById(currentRhythmId);
    const profile = readIdleRhythmProfile(stateDir);
    currentRhythmId = profile.id;
    return profile;
}

/**
 * 当前生效的「空转拦截开不开」：内存里有就用内存的（面板刚改过的）；没有就**读一次盘**并记下来。
 * @param {string} [stateDir] 状态目录。
 * @returns {boolean} true = 开。
 */
export function getIdleEnabled(stateDir = '') {
    if (currentIdleEnabled !== null) return currentIdleEnabled;
    currentIdleEnabled = readIdleEnabled(stateDir);
    return currentIdleEnabled;
}

/** 判定「被确认」的三种来源。 */
export const IDLE_CONFIRM_MODEL = 'model';
/** 模型不可用（没机会问）⇒ 结构判据独自成立。 */
export const IDLE_CONFIRM_STRUCTURAL = 'structural';
/** 没确认。 */
export const IDLE_CONFIRM_NONE = 'none';

/** 策略层的四种动作。 */
export const IDLE_ACTION_CONTINUE = 'continue';
export const IDLE_ACTION_HINT = 'hint';
export const IDLE_ACTION_ESCALATE = 'escalate';
export const IDLE_ACTION_STOP = 'stop';

/**
 * 提示文案（第几次）。
 *
 * ★ 是**引导**不是威胁（AGENTS §14）：说清「现在在做什么、接下来该做什么」，
 *   不写「否则会被停掉」这类拒绝式规则。
 *
 * @param {number} n 1 = 第一次提示；2 = 第二次提示；≥3 = 升级。
 * @param {{unlimited?: boolean}} [options] unlimited = 「提示次数不限」那一档
 *   （第 3 次起还在一直提醒 ⇒ 不能说「两次提醒也用完了」）。
 * @returns {string}
 */
export function idleHintText(n, { unlimited = false } = {}) {
    const index = Number(n) || 1;
    if (index <= 1) {
        return '【空转提醒】最近几轮看起来在重复同一件事，没有产生新的进展。'
            + '换个做法试试：做一件不一样的事，或者直接说清楚你在等什么、需要谁来拍板。';
    }
    if (index === 2) {
        return '【空转提醒·第二次】已经提醒过一次，最近几轮仍然没有新的进展。'
            + '如果确实没有能做的事，请明确列出需要用户拍板的具体事项；'
            + '如果还有能做的事，请换一个动作继续。';
    }
    // ★ 「提示次数不限、不拦截」那一档：第 3 次起**还在一直提醒**，不换成升级文案。
    if (unlimited) {
        return '【空转提醒】还在重复同一件事，仍然没有新的进展。'
            + '换个做法试试：做一件不一样的事，或者直接说清楚你在等什么、需要谁来拍板。';
    }
    return '【空转升级】已经连续多轮没有新的产出，两次提醒也用完了。'
        + '请立刻给出下一步：要么做一件能推进的事，要么明确说明需要用户拍板的具体事项。';
}

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 2026-12-15 用户拍板：**第 2 轮固定注入**的 ask 卡提示（**加**出来的一条）
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 它是**加**的，不是**改**的：
//   · 现有三条提示（第 1 次 / 第 2 次 / 升级）与 IDLE_STOP_MESSAGE **一个字都没动**；
//   · 它**不占** hintsUsed、**不改变**任何档位的提示轮次/升级/拦截四条件；
//   · 它**独立**于档位：不论用户选哪一档（含「不拦截」那一档）都在第 2 轮给一次。
//
// ★ 为什么要在第 2 轮就提醒：空转的**根因**是「需要用户拍板 ⇒ 在正文里干问 ⇒ 干等」。
//   早一步告诉模型「要拍板就用 goal_ask 挂问题卡」，它就不会停在正文里等。

/**
 * ★ 第 2 轮固定注入的那条提示（**用户 2026-12-15 逐字定稿**，一个字都不许改）。
 */
export const IDLE_ASK_CARD_PROMPT = '【空转提醒】还在正常推进就忽略本条。需要用户拍板 → 用 goal_ask(action:"ask") 挂问题卡（别在正文里干问），先做其它不用拍板的事；没别的可做就停手等回复，别把目标标成完成。';

/**
 * 这一条固定提示在**第几轮**给（= 设置页档位文案「第N轮提示」那把「轮」的尺子）。
 *
 * ★ 那把尺子是什么：档位文案里的「第N轮」= **连续没进展的第 N 回合**
 *   （`detectFrom` 就是拿「连续无进展轮数」跟它比的）⇒ 第 2 轮 = 连续第二个没进展的回合。
 * ★ **两种判定模式都是「回合级」**（2026-12-15 t5 修）：
 *   · 老判定（legacy）：`measureIdleNoProgress` **每回合量一次** ⇒ 数的就是回合；
 *   · 新判定（active）：数「**整回合都没推进**」的末尾连续回合
 *     （`src/detect-runtime.js` 的 `idleNoAdvanceTurnStreak`）⇒ 也是回合。
 *   ⇒ 同一个「第2轮」在两种模式、设置页文案里是**同一件事**（不是子轮级）。
 * ★ 为什么不与现有提示撞车：四个档位的 `detectFrom` 都 ≥ 3
 *   ⇒ 现有提示最早也得到**第 3 回合**才给 ⇒ 第 2 回合是「空轮」⇒ 两句不会在同一轮撞车。
 *   ★ 这也是第一个档位必须从「第2/3轮提示，第4轮拦截」改成「第3轮提示，第4轮拦截」的原因：
 *   老档位的第一次提示就落在第 2 回合 ⇒ 两句会在同一轮撞车。
 */
export const IDLE_ASK_CARD_ROUND = 2;

/**
 * 这一轮要不要给那条固定的 ask 卡提示（**纯函数**：本段给没给过由调用方传进来）。
 *
 * ★ 口径：**连续没进展的回合数 ≥ 第 2 回合**，且**本段还没给过** ⇒ 给一次。
 *   · 「本段」= 这一串连续没进展的回合（中间一有进展就断了 ⇒ 下一段重新给）。
 *   · 「给过没有」这个标记由**调用方**存（每个会话一份）——
 *     策略状态（`createIdlePolicyState`）在「不是空转」那一轮会被清零 ⇒ 放不住它。
 *   · 那个标记**只在真的注入出去之后**才置位（t5 修）：
 *     槽位被现有提示 / 消息提醒 / 暂停提示占住时**不置位** ⇒ 同一段后续轮次仍能补上。
 *
 * @param {{noProgressRounds?: number, given?: boolean}} input
 *   noProgressRounds = **连续没进展的回合数**（两种模式都是回合级；与 `detectFrom` 同一层）；
 *   given = 本段里是不是已经给过。
 * @returns {boolean} true = 这一轮该给。
 */
export function idleAskCardDue({ noProgressRounds = 0, given = false } = {}) {
    const rounds = normalizeNoProgressRounds(noProgressRounds);
    if (rounds < IDLE_ASK_CARD_ROUND) return false;  // 还没到第 2 回合
    if (given === true) return false;                 // 本段给过了 ⇒ 不再给
    return true;
}

/**
 * 这一轮那条固定提示的**正文**（不给就是空串）。
 *
 * @param {{noProgressRounds?: number, given?: boolean}} input 同 {@link idleAskCardDue}。
 * @returns {string}
 */
export function idleAskCardText(input = {}) {
    return idleAskCardDue(input) ? IDLE_ASK_CARD_PROMPT : '';
}

/**
 * 新建一份策略状态（每个会话一份）。
 *
 * @returns {{consecutive: number, hintsUsed: number, lastHintAt: number, lastEscalateAt: number}}
 */
export function createIdlePolicyState() {
    return { consecutive: 0, hintsUsed: 0, lastHintAt: -Infinity, lastEscalateAt: -Infinity };
}

/**
 * ★★★ 决定这一轮「命中空转之后做什么」。
 *
 * ★★ 2026-12-15：多带出来一个字段 `askCardText` —— **第 2 轮固定注入的 ask 卡提示**。
 *   · 它是**加**出来的一条：现有三条提示（第1次/第2次/升级）、升级冷却、停止四条件
 *     **一个字都没改**；它**不占** hintsUsed、**不影响**任何档位的逐轮行为。
 *   · 调用方喂两样进来：`noProgressRounds`（**连续没进展的回合数** = 档位文案那把「轮」的尺子；
 *     两种模式都是**回合级**）与 `askCardGiven`（本段给没给过 —— 状态机放不住它，
 *     由调用方每个会话存一份；**只在真的注入出去之后**才置位）。
 *   · 判据与文案都在本模块（**唯一出处**）：{@link idleAskCardDue} / {@link IDLE_ASK_CARD_PROMPT}。
 *
 * @param {{verdict?: object, state?: object|null, stopEnabled?: boolean, rhythm?: object|string|null,
 *          enabled?: boolean, noProgressRounds?: number, askCardGiven?: boolean, askCardAllowed?: boolean}} input
 *   askCardGiven = 本段（这一串连续判空转）给没给过；
 *   askCardAllowed = 这一轮允不允许给（补记 / 用户打断那一轮 ⇒ 不给）。
 * @returns {{action: string, hintText: string, askCardText: string, reason: string, state: object, conditions?: object}}
 */
export function decideIdleAction({ verdict = null, state = null, stopEnabled = true, rhythm = null, enabled = undefined, noProgressRounds = 0, askCardGiven = false, askCardAllowed = true } = {}) {
    const base = createIdlePolicyState();
    const st = { ...base, ...(state && typeof state === 'object' ? state : {}) };
    // ★ 空转拦截「自己的开关」（用户 2026-12-06 拍板「要自己的勾选框」）：
    //   调用方不传 ⇒ 用**当前生效**的那一个（读盘/内存，与 rhythm 同一套路）。
    //   关掉 ⇒ 提示与拦截**一律不参与**；状态清零（重新勾上以后从第 1 次提示重新算）。
    //   默认是「开」⇒ 默认行为与加这个开关之前逐字一致。
    const idleOn = enabled === undefined ? getIdleEnabled() : enabled !== false;
    // ★★ 第 2 轮固定那条提示（开关关着 ⇒ **一律不给**：整个「空转拦截」不参与）。
    // ★★ 2026-12-15（t10）：到期判据改成**与现有提示同一把尺子** —— 两条并列，任一成立即到期：
    //   ① 「连续没进展回合数」≥ 第 2 回合（老判定那一侧用的就是这条尺子）；
    //   ② 「连续第 2 次判空转」（`st.consecutive`）—— **与现有提示同一把尺子**。
    //   ★ 为什么加②：真机上「新判定」把「第一次读到新内容」算成**有推进** ⇒ 连续没推进回合数
    //     要到第 3 个回合才够 2 ⇒ 那时提示已用完（进拦截轮）⇒ 那句提示**一次都没送出**。
    //     改成②之后，它与第 2 条现有提示**同一回合**到期 ⇒ 一定送达。
    //   ★ legacy 侧**不受影响**：老判定自己算那条提示（只用①这条尺子，见 src/index.js）。
    // ★★ t13：**等待态（waiting）⇒ 那条固定提示一律不给**。
    //   · 等待态自己的语义就是「不判空转、**不提示、不拦截**」（idle-v2 层1 的 reason 原文）——
    //     那句 ask 卡提示是**给模型的空转提醒**，在等待期给它既自相矛盾，
    //     又会把「本段给过了」的额度**白白吃掉**（t12 复审 G-A）。
    //   · 机制层直接挡住 ⇒ 无论调用方怎么传参，等待态都不会产出那句。
    const waitingVerdict = String(verdict?.verdict ?? '') === IDLE_V2_VERDICT_WAITING;
    const askCardBase = idleOn
        && askCardAllowed !== false
        && askCardGiven !== true
        && !waitingVerdict;
    const askCardRounds = normalizeNoProgressRounds(noProgressRounds);
    if (!idleOn) {
        return {
            action: IDLE_ACTION_CONTINUE,
            hintText: '',
            askCardText: '',
            reason: '空转拦截已关掉（设置页那一行没勾）',
            state: createIdlePolicyState(),
        };
    }
    // ★ 节奏档位（设置页下拉框）：调用方不传 ⇒ 用**当前生效**的那一档（读盘/内存）。
    //   传了就用传的（测试与自测可以直接钉某一档）。
    const profile = rhythm === null || rhythm === undefined
        ? getIdleRhythmProfile()
        : normalizeIdleRhythm(rhythm);
    const maxHints = profile.maxHints;
    const hintCooldown = profile.hintCooldownRounds;
    // ★ 不是空转 ⇒ 循环断了 ⇒ 提示计数归零（下一次循环重新给两次机会）。
    if (verdict?.idle !== true) {
        // ★ 这一轮**不是空转** ⇒ 「连续判空转」那条尺子不适用（空转段断了）⇒
        //   只看「连续没进展回合数」那条（**老判定那一侧用的就是它**）。
        return {
            action: IDLE_ACTION_CONTINUE,
            hintText: '',
            askCardText: askCardBase && askCardRounds >= IDLE_ASK_CARD_ROUND ? IDLE_ASK_CARD_PROMPT : '',
            reason: '不是空转',
            state: createIdlePolicyState(),
        };
    }
    st.consecutive = (Number(st.consecutive) || 0) + 1;
    const n = st.consecutive;
    // ★ 到期 = **两条并列，任一成立即可**：
    //   ① 「**连续第 2 次判空转**」（`n` = 现有提示用的那把尺子 —— 与现有提示同一把尺子）；
    //   ② 「连续没进展回合数 ≥ 2」（**老判定那一侧用的就是它** ⇒ legacy 行为不回归）。
    const askCardText = askCardBase
        && (n >= IDLE_ASK_CARD_ROUND || askCardRounds >= IDLE_ASK_CARD_ROUND)
        ? IDLE_ASK_CARD_PROMPT
        : '';
    const hintsUsed = Math.max(0, Number(st.hintsUsed) || 0);
    const lastHintAt = Number.isFinite(st.lastHintAt) ? st.lastHintAt : -Infinity;
    const lastEscalateAt = Number.isFinite(st.lastEscalateAt) ? st.lastEscalateAt : -Infinity;
    // ── ① 提示阶段：提示几次、两次之间隔几轮 —— **由档位决定** ──
    //   ★ 默认档：提示 2 次、**两次之间不冷却**（冷却 0）⇒ 第 3、4 轮各提示一次。
    if (hintsUsed < maxHints) {
        if (n - lastHintAt < hintCooldown) {
            return { action: IDLE_ACTION_CONTINUE, hintText: '', askCardText, reason: '提示冷却中', state: st };
        }
        st.hintsUsed = hintsUsed + 1;
        st.lastHintAt = n;
        return {
            action: IDLE_ACTION_HINT,
            // ★ 「提示次数不限」那一档（每轮都提醒）不能套用「两次提醒也用完了」那句升级文案
            //   ⇒ unlimited=true 时给「还在重复」的提醒文案。
            hintText: idleHintText(st.hintsUsed, { unlimited: maxHints === Number.POSITIVE_INFINITY }),
            askCardText,
            reason: '第 ' + st.hintsUsed + ' 次提示（连续判定 ' + n + ' 次）',
            state: st,
        };
    }
    // ── ② 提示用完 ⇒ 升级（最多每 8 轮重复一次）──
    //   ★ IDLE_ESCALATE_REPEAT_ROUNDS **四档共用、没改**（用户没要求改这一条）。
    if (n - lastEscalateAt < IDLE_ESCALATE_REPEAT_ROUNDS) {
        return { action: IDLE_ACTION_CONTINUE, hintText: '', askCardText, reason: '升级冷却中（每 ' + IDLE_ESCALATE_REPEAT_ROUNDS + ' 轮最多一次）', state: st };
    }
    st.lastEscalateAt = n;
    // ── ③ 停止的四个条件（**必须同时**成立）──
    const conditions = {
        // ★ 「提示次数不限、不拦截」那一档 ⇒ 这一档的 stopMode 直接为 false
        //   （用户自己选的那一档才这样；默认档 stopEnabled=true，不受影响）。
        stopMode: stopEnabled !== false && profile.stopEnabled !== false,
        hintsUsed: st.hintsUsed >= maxHints,
        confirmed: verdict?.confirmation === IDLE_CONFIRM_MODEL || verdict?.confirmation === IDLE_CONFIRM_STRUCTURAL,
        evidence: verdict?.codeEvidence?.hasEvidence === true,
    };
    const all = conditions.stopMode && conditions.hintsUsed && conditions.confirmed && conditions.evidence;
    const why = 'stopMode=' + conditions.stopMode
        + ',hintsUsed=' + conditions.hintsUsed
        + ',confirmed=' + conditions.confirmed
        + ',evidence=' + conditions.evidence;
    if (all) {
        return { action: IDLE_ACTION_STOP, hintText: '', askCardText, reason: '四个条件全中（' + why + '）', state: st, conditions };
    }
    return {
        action: IDLE_ACTION_ESCALATE,
        hintText: idleHintText(3),
        askCardText,
        reason: '升级（未满足停止条件：' + why + '）',
        state: st,
        conditions,
    };
}
