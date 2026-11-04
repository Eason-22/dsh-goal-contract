/**
 * LLM 二审：把**软漂移信号**交给云端模型做一次独立判断。
 *
 * 边界（很重要，别越线）：
 *
 * - **LLM 不参与硬拦截**。硬信号（path-denied / path-not-allowed / command-denied）
 *   仍然只由 `src/rules.js` 的确定性规则决定，模型说了什么都不改这一条。
 * - **模型只给建议**。二审结果写进服务的 softSignals 与日志，供人看、供 UI 展示。
 * - **失败一律降级**。没有 llm 服务、超时、模型返回非法 JSON、适配器报错 ——
 *   全部记一条 warn，按 `verdict: 'none'`（= 不评审、也不判罪）处理，**绝不抛错**。
 *   一个拿不准的评审器比没有评审器更危险：它会让人误以为「已经查过了」。
 *
 * 评审器用宿主 `ctx.get('llm')` 的 `stream()` 发一次请求（provider / model 可配，
 * 默认 `deepseek-account` / `deepseek-flash`），要求模型只回一段 JSON：
 *
 *     {"verdict":"none|soft|hard","reason":"…","suggestion":"…"}
 *
 * 节流：同会话每 N 轮最多评审一次（默认 10，可配）；同一个信号指纹
 * （rule + detail）不重复调用 —— 同一个问题问一百遍模型也不会有新答案。
 *
 * @module dsh-goal-board/critic
 */

/** 默认评审 provider（可配）。 */
export const CRITIC_DEFAULT_PROVIDER = 'deepseek-account';

/** 默认评审 model（可配）。 */
export const CRITIC_DEFAULT_MODEL = 'deepseek-flash';

/** 默认节流：同会话每 N 轮最多评审一次。 */
export const CRITIC_DEFAULT_ROUNDS = 10;

/** 默认超时（毫秒）。超时按 none 处理。 */
export const CRITIC_DEFAULT_TIMEOUT_MS = 15000;

/** 评审结论的三个取值。 */
export const CRITIC_VERDICTS = Object.freeze(['none', 'soft', 'hard']);

/** 每个会话记住多少个信号指纹（防无限增长）。 */
const FINGERPRINT_CAP = 64;

/**
 * 契约四段的文字化（给模型看的）。
 *
 * @param {object|null} contract
 * @returns {string}
 */
export function describeContract(contract) {
    if (!contract) return '（这个会话还没有目标契约）';
    const list = (value) => (Array.isArray(value) && value.length > 0 ? value.join('；') : '（无）');
    return [
        `目标 objective：${contract.objective || '（无）'}`,
        `允许 allow：${list(contract.allow)}`,
        `禁止 deny：${list(contract.deny)}`,
        `验收 acceptance：${list(contract.acceptance)}`,
    ].join('\n');
}

/**
 * 评审器的 system 提示词。
 *
 * @param {object|null} contract
 * @returns {string}
 */
export function buildCriticSystemPrompt(contract) {
    return [
        '你是「目标漂移评审员」。会话在开始时立了一份目标契约（objective/allow/deny/acceptance），',
        '现在出现了一个**软信号**（多半是「连续多轮没有可核对的进展」）。',
        '请你判断这个软信号是不是真的偏离了契约。',
        '',
        '当前契约：',
        describeContract(contract),
        '',
        '只回一段 JSON，不要任何别的文字、不要代码块围栏：',
        '{"verdict":"none|soft|hard","reason":"一句话说明依据","suggestion":"一句话建议（none 时可为空）"}',
        '',
        '判定口径：',
        '- none：没有偏离，或证据不足（拿不准就选 none，不要判罪）。',
        '- soft：可能有偏离，但证据不足以下结论，提示需要留意。',
        '- hard：明确偏离了契约里的 allow / deny / objective。',
        '你的判断只是**建议**：真正的拦截由确定性规则决定，你不会真的阻断任何操作。',
    ].join('\n');
}

/**
 * 评审器的 user 提示词（信号 + 最近动作摘要）。
 *
 * @param {object} signal 软信号（{rule, detail, tool, …}）。
 * @param {string[]} [actions] 最近动作摘要。
 * @returns {string}
 */
export function buildCriticUserPrompt(signal, actions = []) {
    const lines = [
        '软信号：',
        `- 规则 rule：${signal?.rule ?? '(未知)'}`,
        `- 说明 detail：${signal?.detail ?? '(无)'}`,
        `- 触发工具 tool：${signal?.tool ?? '(未知)'}`,
        '',
        '最近动作摘要：',
    ];
    const recent = Array.isArray(actions) && actions.length > 0 ? actions : ['（没有可用的动作摘要）'];
    for (const action of recent) lines.push(`- ${String(action)}`);
    lines.push('', '请只回 JSON。');
    return lines.join('\n');
}

/**
 * 信号指纹：同一个信号（rule + detail）不重复送审。
 *
 * @param {object} signal
 * @returns {string}
 */
export function signalFingerprint(signal) {
    return `${signal?.rule ?? ''}|${signal?.detail ?? ''}`;
}

/**
 * 从模型回复里抠出 JSON 并校验结构。
 *
 * 模型经常在 JSON 外面套代码块围栏或加寒暄，这里都容错一下；
 * 抠不出来或结构不对就返回 null（调用方按 none 降级）。
 *
 * @param {string} text 模型原文。
 * @returns {{verdict: string, reason: string, suggestion: string}|null}
 */
export function parseCriticVerdict(text) {
    if (typeof text !== 'string' || text.trim() === '') return null;
    let raw = text.trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) raw = fence[1].trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object') return null;
    const verdict = String(parsed.verdict ?? '').trim().toLowerCase();
    if (!CRITIC_VERDICTS.includes(verdict)) return null;
    return {
        verdict,
        reason: typeof parsed.reason === 'string' ? parsed.reason : '',
        suggestion: typeof parsed.suggestion === 'string' ? parsed.suggestion : '',
    };
}

/**
 * 节流闸：同会话每 N 轮最多放行一次；同一指纹不重复放行。
 *
 * @param {{rounds?: number}} [options]
 * @returns {{allow: (input: {goalId?: string, fingerprint?: string, round?: number}) => {allowed: boolean, reason: string}, snapshot: () => object}}
 */
export function createCriticGate({ rounds = CRITIC_DEFAULT_ROUNDS } = {}) {
    const limit = Number.isFinite(Number(rounds)) && Number(rounds) > 0 ? Math.floor(Number(rounds)) : CRITIC_DEFAULT_ROUNDS;
    const state = new Map();
    return {
        allow({ goalId = 'default', fingerprint = '', round = 0 } = {}) {
            const entry = state.get(goalId) ?? { lastRound: null, fingerprints: [] };
            if (entry.fingerprints.includes(fingerprint)) {
                return { allowed: false, reason: 'duplicate-fingerprint' };
            }
            const current = Number.isFinite(Number(round)) ? Number(round) : 0;
            if (entry.lastRound !== null && current - entry.lastRound < limit) {
                return { allowed: false, reason: 'throttled' };
            }
            entry.lastRound = current;
            entry.fingerprints.push(fingerprint);
            if (entry.fingerprints.length > FINGERPRINT_CAP) {
                entry.fingerprints = entry.fingerprints.slice(-FINGERPRINT_CAP);
            }
            state.set(goalId, entry);
            return { allowed: true, reason: 'ok' };
        },
        snapshot() {
            return Object.fromEntries([...state.entries()].map(([key, value]) => [key, {
                lastRound: value.lastRound,
                fingerprints: [...value.fingerprints],
            }]));
        },
    };
}

/**
 * 把模型回复的流式分片拼成一段文本。
 *
 * @param {AsyncIterable<any>} stream
 * @returns {Promise<{text: string, error: string}>}
 */
async function collectStream(stream) {
    let text = '';
    let error = '';
    for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue;
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
            text += chunk.text;
            continue;
        }
        if (chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
            error = String(chunk.reason.failure?.message ?? chunk.reason.failure?.code ?? '模型返回错误');
        }
    }
    return { text, error };
}

/**
 * 评审一个软信号。
 *
 * **绝不抛错**：任何失败都降级成 `verdict: 'none'` + `degraded: true`。
 *
 * @param {{signal: object, contract: object|null, llm: any, config?: object, logger?: any}} input
 * @returns {Promise<{verdict: string, reason: string, suggestion: string, degraded: boolean, model: string, provider: string}>}
 */
export async function reviewSoftSignal({ signal, contract, llm, config = {}, logger = console } = {}) {
    const provider = typeof config.provider === 'string' && config.provider.trim() !== ''
        ? config.provider.trim()
        : CRITIC_DEFAULT_PROVIDER;
    const model = typeof config.model === 'string' && config.model.trim() !== ''
        ? config.model.trim()
        : CRITIC_DEFAULT_MODEL;
    const timeoutMs = Number.isFinite(Number(config.timeoutMs)) && Number(config.timeoutMs) > 0
        ? Number(config.timeoutMs)
        : CRITIC_DEFAULT_TIMEOUT_MS;

    const degraded = (reason) => ({
        verdict: 'none',
        reason,
        suggestion: '',
        degraded: true,
        model,
        provider,
    });

    if (!llm || typeof llm.stream !== 'function') {
        logger?.warn?.(`[dsh-goal-board] 没有 llm 服务，软信号未做二审（按 none 处理）：${signal?.rule ?? ''}`);
        return degraded('宿主没有 llm 服务（或它没有 stream 方法），本次未评审');
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;
    let text = '';
    let streamError = '';
    try {
        const stream = llm.stream({
            provider,
            model,
            system: buildCriticSystemPrompt(contract),
            messages: [{
                role: 'user',
                content: [{ type: 'text', text: buildCriticUserPrompt(signal, config.actions) }],
            }],
            temperature: 0,
            maxTokens: 400,
            signal: controller?.signal,
        });
        const collected = await collectStream(stream);
        text = collected.text;
        streamError = collected.error;
    } catch (error) {
        const message = String(error?.message ?? error);
        logger?.warn?.(`[dsh-goal-board] 软信号二审调用失败（按 none 处理，不判罪）：${message}`);
        return degraded(`调用模型失败：${message}`);
    } finally {
        if (timer) clearTimeout(timer);
    }

    if (streamError !== '') {
        logger?.warn?.(`[dsh-goal-board] 软信号二审返回错误（按 none 处理，不判罪）：${streamError}`);
        return degraded(`模型返回错误：${streamError}`);
    }

    const parsed = parseCriticVerdict(text);
    if (!parsed) {
        logger?.warn?.('[dsh-goal-board] 软信号二审返回的不是合法 JSON（按 none 处理，不判罪）');
        return degraded('模型返回的不是合法 JSON');
    }

    logger?.info?.(
        `[dsh-goal-board] 软信号二审完成：verdict=${parsed.verdict}（${model}）${parsed.reason ? ` · ${parsed.reason}` : ''}`,
    );
    return {
        verdict: parsed.verdict,
        reason: parsed.reason,
        suggestion: parsed.suggestion,
        degraded: false,
        model,
        provider,
    };
}
