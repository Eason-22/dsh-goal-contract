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
 * @module dsh-goal-contract/critic
 */

// ★★ t85（F-1）：两层验收的摊平口径**只认 rules.js 那一份**（别在这里重写一份）。
import { acceptanceItems, isAbsolutePath, CONTRACT_JUDGES } from './rules.js';
// ★ v5（0.5.0）：判定协议这一节要读文件（kind=file 的 check）——
//   只读、不写、不改入参。
import fs from 'node:fs';
import nodePath from 'node:path';
// ★★ t23：路由抽取（目标卡抽取）的默认 provider / model —— **真相只有一份**（goal-card.js），
//   这里只是再导出给配置层用（goal-card.js 零 import ⇒ 这里 import 它不成环）。
//
// ★★ 坑（踩过一次）：`export { X as Y } from './m.js'` **只导出、不在本文件里建局部绑定** ——
//   在本文件里写 `Y` 会抛 `Y is not defined`（ReferenceError）。
//   所以这里必须**先 import 成局部名、再 export 出去**。
import {
    CARD_DEFAULT_PROVIDER as ROUTE_EXTRACT_DEFAULT_PROVIDER,
    CARD_DEFAULT_MODEL as ROUTE_EXTRACT_DEFAULT_MODEL,
} from './goal-card.js';

export { ROUTE_EXTRACT_DEFAULT_PROVIDER, ROUTE_EXTRACT_DEFAULT_MODEL };

/**
 * 解析「路由抽取」那一路配置（**独立于二审** —— 两组互不覆盖）。
 *
 * ★ 口径：面板上的「路由抽取模型」写在**同一个配置文件**的 `routeExtract` 字段里
 *   （`{provider, model}`）；旧配置文件没有这个字段 → 回落 goal-card.js 的默认
 *   （siliconflow / Qwen/Qwen3-8B，DSH 已配置的硅基流动免费模型）。
 *
 * @param {any} config 含 `routeExtract` 的配置对象。
 * @param {{provider?: string, model?: string}} [fallback] 中间回落（profile 里的 card 配置）。
 * @returns {{provider: string, model: string}}
 */
export function resolveRouteExtractConfig(config = {}, fallback = {}) {
    const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
    const route = source.routeExtract && typeof source.routeExtract === 'object' && !Array.isArray(source.routeExtract)
        ? source.routeExtract
        : {};
    const text = (value, fallbackText) => (typeof value === 'string' && value.trim() !== ''
        ? value.trim()
        : fallbackText);
    // ★★ 2026-11-25（task-25 第 4 条）：**默认跟随二审主模型** ——
    //   用户原话：「改成默认值是主模型（你带代码的默认就行，不要动我现在的）」。
    //   回落顺序：抽取模型自己配的 → 二审主模型（source.provider / source.model）
    //   → profile 的 card 配置 → 常量（siliconflow / Qwen3-8B）。
    //   ★ 用户**已保存**的二审配置里那个 routeExtract 优先（不迁移、不覆盖）。
    const primaryProvider = text(source.provider, '');
    const primaryModel = text(source.model, '');
    const out = {
        provider: text(route.provider, text(primaryProvider, text(fallback.provider, ROUTE_EXTRACT_DEFAULT_PROVIDER))),
        model: text(route.model, text(primaryModel, text(fallback.model, ROUTE_EXTRACT_DEFAULT_MODEL))),
    };
    // ★★ 2026-11-26：抽取模型那一路**也要思考强度**（面板上第四个下拉）。
    //   口径与二审那组一致：强度是**这个模型自己**的。
    //   ★ 形状约定：**空串不写进这个键** —— 老配置 / 老断言的 deepEqual 形状一个字不变。
    //   ★ 「有没有这个键」是有意义的：**带了空串 = 用户选「默认」= 回到模型默认**；
    //   **没带这个键 = 这次没提这件事 = 沿用现值**（回落来源）。
    const hasEffort = route.reasoningEffort !== undefined && route.reasoningEffort !== null;
    const effort = hasEffort ? text(route.reasoningEffort, '') : text(fallback.reasoningEffort, '');
    if (effort !== '') out.reasoningEffort = effort;
    return out;
}

/** 默认评审 provider（可配）。 */
export const CRITIC_DEFAULT_PROVIDER = 'deepseek-account';

/** 默认评审 model（可配）。 */
export const CRITIC_DEFAULT_MODEL = 'deepseek-flash';

/** ★ 二审「复核轮数」的默认兜底值 —— **已下线**（2026-12-04，用户拍板「去掉冷静期」）。
 *  ★ 留着这个常量是因为老配置 / 老断言里还有这个字段（读出来照旧，不报错）；
 *    但**判定一个字都不看它** —— 任何一次触发都直接送审，不再有「冷却期」。
 *  ★ 面板上那个「轮数」输入框也已删掉（`src/client.js`）。 */
export const CRITIC_DEFAULT_ROUNDS = 10;

/** 默认超时（毫秒）。超时按 none 处理。
 *  ★ 2026-12-04（用户拍板）：**120 秒** —— 用户原话「有个别模型会特别啰嗦，
 *    70 秒都不够它思考」。 */
export const CRITIC_DEFAULT_TIMEOUT_MS = 120000;

/** 二审「单次超时」的**上限**（毫秒）：10 分钟。
 *  ★ 再大没有意义 —— 单次调用挂住那么久只会把整条会话卡死（用户报障「二审老把别的会话卡死」）。
 *  ★ 面板那个「超时」输入框与服务端的请求体校验都用它（三处各留一份：
 *    这里 / `src/state-route.js` / `src/client.js` —— 面板是独立打包的单文件，没有 import）。 */
export const CRITIC_TIMEOUT_MAX_MS = 600000;

/** ★ 二审的**总时长预算**（毫秒）：主路线 + 兜底路线 + 各自重试，加起来不许超过它。
 *  为什么必须单独有一个总预算：单次调用超时、路线最多 2 条、每条最多重试 1 次
 *  → 最坏 = 单次超时 × 4；用户报障「二审老把别的会话卡死」走的就是这条最坏路径。
 *  到预算就**立刻**降级成「未评审」（goal_accept 照常记欠账、提示用户），不许继续等。
 *
 *  ★★★ 2026-12-04：单次超时从 7 万改成 12 万后，**预算必须跟着重算**（不改就等于白改）——
 *   代码里每次尝试只等 `min(单次超时, 预算剩余)`：
 *   预算 9 万 < 单次超时 12 万 ⇒ 第一次尝试最多只等 9 万 ⇒ **12 万这个超时永远等不到**，
 *   用户要的「给啰嗦模型更多时间」根本不会发生。
 *  ⇒ 现在的取法：**120 秒 = 单次超时 × 1**。
 *   · 保证「主路线那一次」能等满 120 秒（用户要的就是这个）；
 *   · **不许**再乘 2 或乘 4：`test/reviewer-budget.test.mjs` 有一条守卫钉死
 *     「默认预算 ≤ 120 秒」—— 那条守卫生的就是「二审老把别的会话卡死」这个报障，
 *     整次评审最多占住会话 **2 分钟**，到点立刻降级成「未评审」（fail-open）。
 *   · 兜底路线仍然用得上：它是为「主路线 429 / 返回格式错（**几秒就失败**）」准备的 ——
 *     主路线快速失败时预算还剩一大截，兜底那次照样能等满 120 秒。
 *     （模型一直不回答时兜底也一样会挂 ⇒ 不值当为它再留一份预算。） */
export const CRITIC_DEFAULT_BUDGET_MS = 120000;

/** 评审结论的三个取值。 */
export const CRITIC_VERDICTS = Object.freeze(['none', 'soft', 'hard']);

/**
 * 一条「模型路线」：**服务商 / 模型 / 思考强度**三件套。
 *
 * ★ 为什么是三件套：强度是**每个模型自己**的
 *   （`resolveModelInfo` 返回的 `reasoning.efforts`），换个模型强度就不一样，
 *   所以强度必须跟着 provider+model 一起存、一起选。
 *
 * @param {any} value 原始值（可能是 undefined / 形状不对）。
 * @param {{provider?: string, model?: string, reasoningEffort?: string}} [fallback] 缺项时的回退。
 * @returns {{provider: string, model: string, reasoningEffort: string}}
 */
export function resolveCriticRoute(value, fallback = {}) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const text = (raw, fallbackText) => (typeof raw === 'string' && raw.trim() !== ''
        ? raw.trim()
        : (typeof fallbackText === 'string' ? fallbackText : ''));
    return {
        provider: text(source.provider, fallback.provider),
        model: text(source.model, fallback.model),
        // ★ 空串 = 用模型自己的默认强度（不硬塞一个可能无效的值）。
        reasoningEffort: text(source.reasoningEffort, fallback.reasoningEffort),
    };
}

/** 每个会话记住多少个信号指纹（防无限增长）。 */
const FINGERPRINT_CAP = 64;

/**
 * 把二审配置**解析**成一份可用的状态（**容错**：缺字段 / 类型错 / 值非法都回退到默认）。
 *
 * ★ 为什么要有它（以前配置写在代码里、界面上看不到）：
 *   现在二审的 provider / model / timeoutMs / rounds 由 profile 配置下发，
 *   声明在 {@link module:dsh-goal-contract/index.Config} 里，宿主设置页可看可改。
 *   但配置是**外部输入**：字段可能缺、类型可能错、值可能非法 ——
 *   **每一项都必须带默认回退**，而且**默认值一个都不能变**
 *   （deepseek-account / deepseek-flash / 10 轮 / 15 秒），
 *   否则「声明了 schema」这件事会让旧配置直接炸掉。
 *
 * ★ 现在多了两件：**思考强度**与**兜底路线**（同一套 服务商/模型/强度 三件套）。
 *   旧的 `{provider, model}` 配置照样能读（强度视为默认 = 空串）。
 *
 * @param {any} config 原始配置（可能是 undefined / null / 形状不对）。
 * @returns {{enabled: boolean, provider: string, model: string, reasoningEffort: string, fallback: {provider: string, model: string, reasoningEffort: string}, timeoutMs: number, rounds: number}}
 */
export function resolveCriticConfig(config = {}) {
    const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
    const text = (value, fallback) => (typeof value === 'string' && value.trim() !== ''
        ? value.trim()
        : fallback);
    const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0
        ? Number(value)
        : fallback);
    const provider = text(source.provider, CRITIC_DEFAULT_PROVIDER);
    const model = text(source.model, CRITIC_DEFAULT_MODEL);
    const reasoningEffort = text(source.reasoningEffort, '');
    return {
        // ★ 2026-11-23 甲方案（用户拍板）：**默认关** —— 默认「只用代码核对」
        //   （命令退出码 / 文件里有没有那段字 / 账本记录），一个模型都不调，
        //   所以不会再因为等模型几十秒而卡住别的会话。
        //   要用大模型做语义复核，必须在设置里显式打开「加上大模型复核」。
        enabled: source.enabled === true,
        provider,
        model,
        reasoningEffort,
        // ★ 兜底：没配就**沿用主路线**（主模型不可用时至少还有一条同样的路可试）。
        //   强度**不跟着主路线继承** —— 兜底可能是另一个模型，强度不一定认。
        fallback: resolveCriticRoute(source.fallback, { provider, model, reasoningEffort: '' }),
        timeoutMs: positive(source.timeoutMs, CRITIC_DEFAULT_TIMEOUT_MS),
        // ★ 总预算：整次评审（含兜底与重试）最多花多久，超了就按「未评审」降级。
        budgetMs: positive(source.budgetMs, CRITIC_DEFAULT_BUDGET_MS),
        // ★ `rounds` **已下线**（2026-12-04，用户拍板「去掉冷静期」）：判定一个字都不看它。
        //   留着这个字段只是为了老配置 / 老断言读出来不报错（形状照旧）。
        rounds: Math.floor(positive(source.rounds, CRITIC_DEFAULT_ROUNDS)),
    };
}

/**
 * 契约四段的文字化（给模型看的）。
 *
 * ★★ t85（F-1）：验收现在是「**验收条目 + 其下里程碑**」两层 ——
 *   以前这里直接 `value.join('；')`，两层对象数组被 join 成
 *   `[object Object]；[object Object]` → **二审连验收条原文都看不见**
 *   （它只看到一堆 `[object Object]`，于是判「证据不足」→ 里程碑永远标不上）。
 *   现在**两层展开**：先列条目标题，再缩进列出它的里程碑标题。
 *
 * ★ 摊平口径用 {@link module:dsh-goal-contract/rules.acceptanceItems}（**唯一真相**）：
 *   旧式字符串数组与新式两层对象数组走同一套口径，两种形状都读得出来。
 *
 * @param {object|null} contract
 * @returns {string}
 */
export function describeContract(contract) {
    if (!contract) return '（这个会话还没有目标契约）';
    const list = (value) => (Array.isArray(value) && value.length > 0 ? value.join('；') : '（无）');
    const items = acceptanceItems(contract.acceptance);
    // ★ 旧式（全是字符串）的契约保持**一行**的写法（逐字兼容从前，别白改老账本的观感）；
    //   两层契约才展开成多行（每条验收 + 它的里程碑）。
    const flat = items.every((item) => item.milestones.length === 0);
    const acceptanceText = flat
        ? list(contract.acceptance)
        : items.map((item) => [
            `- ${item.title}`,
            ...item.milestones.map((one) => `  - 里程碑 ${one.id}：${one.title}`),
        ].join('\n')).join('\n');
    return [
        `目标 objective：${contract.objective || '（无）'}`,
        `允许 allow：${list(contract.allow)}`,
        `禁止 deny：${list(contract.deny)}`,
        `验收 acceptance：${acceptanceText}`,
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
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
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
 * 二审闸（**已不再拦任何东西** —— 只记不拦）。
 *
 * ★★★ 2026-12-04（用户拍板「去掉冷静期」）：这闸**原来的两个拦截条件全被去掉**：
 *   ① 轮数限制（同会话每 N 轮最多送审一次）；
 *   ② 指纹去重（同一份证据不重复送审）。
 *
 * ★ 为什么**两个都去掉**（而不是只去轮数）：
 *   - **伤害是同一个**：任何一个条件命中 ⇒ `allowed:false` ⇒ 调用方**直接 return**，
 *     这条证据**根本没经过验收员**（用户原话：「放行是不对的啊，要拒绝啊」
 *     「你这无脑放行不对啊」）。「不审就放行」比「审了判不合格」还糟 —— 它是**静悄悄**的放行。
 *   - **它防的那件事真机上从未发生**：504 条审计流水里 `throttled` 记录 **0 条**。
 *   - **指纹去重是同一类洞**：同一份失败证据反复提交时不再问验收员 —— 与用户抱怨的
 *     「不审就放行」完全同构。留着它 = 洞还开着，只是换了个触发条件（冷却期 vs 重复证据）。
 *   ⇒ 现在**任何一次触发都会真的送审**；模型判不合格就是不合格。
 *
 * ★ **fail-open 一个字没动**：模型调不通 / 超时 / 返回不是合法 JSON ⇒ 降级成「未评审」
 *   （`verdict:'pass'` + `degraded:true`）—— 那条路照旧，判定失败**不会**误停也不会误拦。
 *
 * ★ 函数**保留**（调用点还在用它）：它现在只**记**（最后一轮 + 指纹），供日志/面板看
 *   「这个会话审过什么」，不再决定放不放行。`snapshot()` 的形状也照旧。
 *
 * @returns {{allow: (input: {goalId?: string, fingerprint?: string, round?: number}) => {allowed: boolean, reason: string}, snapshot: () => object}}
 */
export function createCriticGate() {
    const state = new Map();
    return {
        allow({ goalId = 'default', fingerprint = '', round = 0 } = {}) {
            const entry = state.get(goalId) ?? { lastRound: null, fingerprints: [] };
            const current = Number.isFinite(Number(round)) ? Number(round) : 0;
            entry.lastRound = current;
            if (fingerprint !== '' && !entry.fingerprints.includes(fingerprint)) {
                entry.fingerprints.push(fingerprint);
                if (entry.fingerprints.length > FINGERPRINT_CAP) {
                    entry.fingerprints = entry.fingerprints.slice(-FINGERPRINT_CAP);
                }
            }
            state.set(goalId, entry);
            // ★ 永远放行（= 永远真的去送审；不再有「冷却期内不审」那条静悄悄的放行路）。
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
 * ★ 2026-12-19：**只增字段**（旧 `text` / `error` 行为不变）——
 *   多记两样事实，供失败分类与关键读数留痕：
 *   · `reasoningChars`：`reasoning-delta` 累计字数（按**码点**计，思考占了多少额度）；
 *   · `finishKind`：`finish.reason.kind`（宿主种类：stop / tool-calls / max-tokens / aborted / error）。
 *     ★ 宿主侧类型证据（2026-12-19 已核 app.asar 的 `@deepseek-ai/dsh-llm` `FinishReasonMap`）：
 *       `'max-tokens': { kind: 'max-tokens' }`，另有 stop / tool-calls / aborted / error。
 *     ★ 别名归一（t8/F-D，兼容其他 provider）：`max-tokens` / `max_tokens` / `length` /
 *       `max_output_tokens` 等一律记成 `'max-tokens'`；`tool-call(s)` 归 `'tool-calls'`；
 *       `abort/cancel(l)ed` 归 `'aborted'`。
 *   它们是**读数**，不改变旧字段的含义（`error` 仍只在 finish.kind==='error' 时非空）。
 *
 * @param {AsyncIterable<any>} stream
 * @returns {Promise<{text: string, error: string, reasoningChars: number, finishKind: string}>}
 */
export async function collectStream(stream) {
    let text = '';
    let error = '';
    let reasoningChars = 0;
    let finishKind = '';
    for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue;
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
            text += chunk.text;
            continue;
        }
        if (chunk.type === 'reasoning-delta') {
            if (typeof chunk.text === 'string') {
                reasoningChars += Array.from(chunk.text).length;
            }
            continue;
        }
        if (chunk.type === 'finish' && chunk.reason && typeof chunk.reason === 'object') {
            const rawKind = typeof chunk.reason.kind === 'string' ? chunk.reason.kind.trim() : '';
            // ★ 2026-12-19（t8/F-D）：宿主 finish.kind 别名归一（小写 + 下划线/空白转连字符）。
            //   max-tokens / max_tokens / length / max_output_tokens 等统一记成 'max-tokens'。
            let kind = rawKind.toLowerCase().replace(/[_\s]+/gu, '-');
            if (kind === 'length' || kind === 'max-output-tokens' || kind === 'max-output-token'
                || kind === 'max-tokens-reached' || kind === 'max-tokens-exceeded' || kind === 'max-token') {
                kind = 'max-tokens';
            } else if (kind === 'tool-call' || kind === 'toolcalls') {
                kind = 'tool-calls';
            } else if (kind === 'abort' || kind === 'cancelled' || kind === 'canceled') {
                kind = 'aborted';
            }
            if (kind !== '') finishKind = kind;
            if (kind === 'error') {
                error = String(chunk.reason.failure?.message ?? chunk.reason.failure?.code ?? '模型返回错误');
            }
        }
    }
    return { text, error, reasoningChars, finishKind };
}

/**
 * 评审一个软信号。
 *
 * **绝不抛错**：任何失败都降级成 `verdict: 'none'` + `degraded: true`。
 *
 * ★ 现在多了一条**兜底路线**：主模型调不通（抛错 / 返回错误）时，
 *   自动改用兜底那条（同一套 服务商/模型/强度 三件套）；兜底也不通才降级。
 *
 * @param {{signal: object, contract: object|null, llm: any, config?: object, logger?: any, sessionId?: string}} input
 * @returns {Promise<{verdict: string, reason: string, suggestion: string, degraded: boolean, model: string, provider: string, reasoningEffort: string, usedFallback: boolean}>}
 */
export async function reviewSoftSignal({ signal, contract, llm, config = {}, logger = console, sessionId = '' } = {}) {
    // ★★ t35：当前会话 id（**可选**）。opencode-go 这类 provider 会**严格校验** sessionId，
    //   缺了就报 MissingSessionID；deepseek-account / siliconflow 不在意这个字段。
    //   ⇒ 空串就**不带这个键**（与 reasoningEffort 同一口径：别给 provider 传空串）。
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const provider = typeof config.provider === 'string' && config.provider.trim() !== ''
        ? config.provider.trim()
        : CRITIC_DEFAULT_PROVIDER;
    const model = typeof config.model === 'string' && config.model.trim() !== ''
        ? config.model.trim()
        : CRITIC_DEFAULT_MODEL;
    const reasoningEffort = typeof config.reasoningEffort === 'string'
        ? config.reasoningEffort.trim()
        : '';
    const timeoutMs = Number.isFinite(Number(config.timeoutMs)) && Number(config.timeoutMs) > 0
        ? Number(config.timeoutMs)
        : CRITIC_DEFAULT_TIMEOUT_MS;
    // ★ 兜底路线：没配就沿用主路线（兜底 = 主路线时不会被当成「换了一条路」）。
    const fallback = resolveCriticRoute(config.fallback, { provider, model, reasoningEffort: '' });
    const fallbackDiffers = fallback.provider !== provider
        || fallback.model !== model
        || fallback.reasoningEffort !== reasoningEffort;

    const degraded = (reason, route, usedFallback) => ({
        verdict: 'none',
        reason,
        suggestion: '',
        degraded: true,
        model: route?.model ?? model,
        provider: route?.provider ?? provider,
        reasoningEffort: route?.reasoningEffort ?? reasoningEffort,
        usedFallback: usedFallback === true,
    });

    if (!llm || typeof llm.stream !== 'function') {
        logger?.warn?.(`[dsh-goal-contract] 没有 llm 服务，软信号未做二审（按 none 处理）：${signal?.rule ?? ''}`);
        return degraded('宿主没有 llm 服务（或它没有 stream 方法），本次未评审', null, false);
    }

    /**
     * 用一条路线试一次评审（**绝不抛错**：失败只返回 error 文本）。
     *
     * @param {{provider: string, model: string, reasoningEffort: string}} route
     * @returns {Promise<{ok: boolean, text: string, error: string}>}
     */
    const callRoute = async (route) => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        let text = '';
        let streamError = '';
        try {
            const stream = llm.stream({
                provider: route.provider,
                model: route.model,
                // ★ 思考强度：只有选定了才带（空串 = 用模型自己的默认）。
                ...(route.reasoningEffort === '' ? {} : { reasoningEffort: route.reasoningEffort }),
                // ★★ t35：会话 id 同理 —— **只有非空才带**（严格校验的 provider 才需要它）。
                ...(sid === '' ? {} : { sessionId: sid }),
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
            return { ok: false, text: '', error: String(error?.message ?? error) };
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (streamError !== '') return { ok: false, text: '', error: streamError };
        return { ok: true, text, error: '' };
    };

    const primary = { provider, model, reasoningEffort };
    let attempt = await callRoute(primary);

    // ★ 主路线失败 → 换兜底路线再试一次（兜底与主路线相同时不重复试）。
    if (!attempt.ok && fallbackDiffers) {
        logger?.warn?.(
            `[dsh-goal-contract] 主模型调用失败，改用兜底模型重试：${attempt.error || '未知错误'}`,
        );
        attempt = await callRoute(fallback);
        if (!attempt.ok) {
            logger?.warn?.(`[dsh-goal-contract] 兜底模型调用也失败（按 none 处理，不判罪）：${attempt.error}`);
            return degraded(`调用模型失败（主路线与兜底路线都试过）：${attempt.error}`, fallback, true);
        }
        const parsedFallback = parseCriticVerdict(attempt.text);
        if (!parsedFallback) {
            logger?.warn?.('[dsh-goal-contract] 兜底模型返回的不是合法 JSON（按 none 处理，不判罪）');
            return degraded('兜底模型返回的不是合法 JSON', fallback, true);
        }
        logger?.info?.(
            `[dsh-goal-contract] 软信号二审完成（走兜底模型）：verdict=${parsedFallback.verdict}（${fallback.model}）`
            + `${parsedFallback.reason ? ` · ${parsedFallback.reason}` : ''}`,
        );
        return {
            verdict: parsedFallback.verdict,
            reason: parsedFallback.reason,
            suggestion: parsedFallback.suggestion,
            degraded: false,
            model: fallback.model,
            provider: fallback.provider,
            reasoningEffort: fallback.reasoningEffort,
            usedFallback: true,
        };
    }

    if (!attempt.ok) {
        logger?.warn?.(`[dsh-goal-contract] 软信号二审调用失败（按 none 处理，不判罪）：${attempt.error}`);
        return degraded(`调用模型失败：${attempt.error}`, primary, false);
    }

    const parsed = parseCriticVerdict(attempt.text);
    if (!parsed) {
        logger?.warn?.('[dsh-goal-contract] 软信号二审返回的不是合法 JSON（按 none 处理，不判罪）');
        return degraded('模型返回的不是合法 JSON', primary, false);
    }

    logger?.info?.(
        `[dsh-goal-contract] 软信号二审完成：verdict=${parsed.verdict}（${model}）${parsed.reason ? ` · ${parsed.reason}` : ''}`,
    );
    return {
        verdict: parsed.verdict,
        reason: parsed.reason,
        suggestion: parsed.suggestion,
        degraded: false,
        model,
        provider,
        reasoningEffort,
        usedFallback: false,
    };
}

// ════════════════════════════════════════════════════════════════════════════
// ★★ 审批卡片三层设计的**第 3 层**：二审只回答「要不要弹卡问用户」
// ════════════════════════════════════════════════════════════════════════════
//
// ★ ★ ★ 本段存在的**全部理由**（用户拍板时的原话）：
//   让模型判「用户说过的话与代理要做的事是否一致」然后据此放行，
//   等于用**概率判断替换确定性规则**，而且模型判错你**根本不知道** —— 因为没弹卡。
//   所以二审**只**回答一个问题：这次越界**要不要打扰用户**。
//   最坏后果只是**多问一次或少问一次**。
//
// ★ ★ ★ **结构上不具备放行权**（本段最重要的不变量，用例钉死）：
//   - 二审的返回值里**没有**任何「通过 / 放行 / 允许」字段；
//   - 它能产出的只有两种：「建议询问用户」与「建议不问用户」；
//   - 危险类（danger）**根本不调用二审** —— 直接拒，永不弹卡；
//   - 「建议不问」**不等于**动作被放行（放行权在确定性规则与用户手里）。
//
// ★ 与上面那个「漂移评审员」是**两个不同的人**，别混：
//   漂移评审员判「你有没有跑题」；本段判「要不要打扰用户」。

/** 二审结论：**建议询问用户**。 */
export const ASK_REVIEW_ASK = 'ask';
/** 二审结论：**建议不问用户**。 */
export const ASK_REVIEW_NO_ASK = 'no-ask';
/**
 * 二审的两种结论（**只有这两种** —— 没有「通过 / 放行 / 允许」这一档）。
 * @type {readonly string[]}
 */
export const ASK_REVIEW_DECISIONS = Object.freeze([ASK_REVIEW_ASK, ASK_REVIEW_NO_ASK]);

/**
 * 「要不要打扰用户」判断员的人格提示词。
 *
 * ★ 「你没有放行权」这段话**写进提示词**（不靠调用方记着）——
 *   模型最容易犯的错就是顺手给一句「看起来没问题，可以做」。
 *
 * @param {object|null} contract 当前契约（用来给上下文）。
 * @returns {string}
 */
export function buildAskReviewSystemPrompt(contract) {
    return [
        '你是「要不要打扰用户」的判断员（审批卡片的二审）。',
        '有人（代理）要做一件**越界**的事 —— 超出了目标契约允许的范围（这一点已由确定性规则判定，不用你再判）。',
        '你的**唯一**任务是回答一个问题：这次越界**要不要弹卡问用户**。',
        '',
        '★★ 你**没有放行权**（这不是客套，是结构上的事实）：',
        '  · 你的输出里**没有**「通过 / 放行 / 允许」这一档 —— 只有「建议询问」与「建议不问」两种；',
        '  · 放行权只有两处：**确定性规则**（越界就是越界）与**用户本人**（他可以把这条加进契约）；',
        '  · 你说「建议不问」**不等于**这次动作被允许 —— 越界的动作仍然由确定性规则按自己的口径处置；',
        '  · 你说「建议询问」也**不会**让任何危险动作通过（危险类根本不送到你这里）。',
        '  ⇒ 你判断错的最坏后果只是**多问一次或少问一次**，不会被当成放行。',
        '',
        '当前契约：',
        describeContract(contract),
        '',
        '只回一段 JSON，不要任何别的文字、不要代码块围栏：',
        '{"decision":"ask|no-ask","reason":"一句话说明依据"}',
        '',
        '判定口径：',
        '- ask：这次越界值得打扰用户（用户多半不知道他要动契约范围外的东西；或后果不可逆；或明显偏离当前目标）。',
        '- no-ask：这只是个小出入，用户在场也会说「你继续」（例行改动、明显落在目标范围内的动作）。',
        '拿不准就选 no-ask（少打扰人）。你的判断只是**建议**：要不要弹卡由闸决定。',
    ].join('\n');
}

/**
 * 「要不要打扰用户」判断员的 user 提示词（这次越界的具体形状）。
 *
 * @param {object|null} classification 确定性分类器的结论（`classifyToolCallDetail` 的返回）。
 * @param {string} [tool] 触发这次判定的工具名。
 * @returns {string}
 */
export function buildAskReviewUserPrompt(classification, tool = '') {
    return [
        '这次要做的动作（已被确定性规则判成「越界」）：',
        `- 触发工具 tool：${tool || '(未知)'}`,
        `- 命中的规则 rule：${classification?.rule ?? '(未知)'}`,
        `- 说明 detail：${classification?.reason ?? '(无)'}`,
        '',
        '请只回 JSON（decision 只能是 ask 或 no-ask）。',
    ].join('\n');
}

/**
 * 从模型回复里抠出 JSON 并校验结构（**只认两种值**）。
 *
 * ★ 认不出来（非法 JSON / decision 不在允许集合里）→ 返回 null，
 *   调用方按「建议不问」降级 —— 宁可少问一次，也不许把没看懂的回复当成结论。
 *
 * @param {string} text 模型原文。
 * @returns {{decision: string, reason: string}|null}
 */
export function parseAskReviewDecision(text) {
    if (typeof text !== 'string' || text.trim() === '') return null;
    let raw = text.trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/iu);
    if (fence) raw = fence[1].trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
    if (!parsed || typeof parsed !== 'object') return null;
    const decision = String(parsed.decision ?? '').trim().toLowerCase();
    if (!ASK_REVIEW_DECISIONS.includes(decision)) return null;
    return {
        decision,
        reason: typeof parsed.reason === 'string' ? parsed.reason : '',
    };
}

/**
 * 二审：这次越界**要不要弹卡问用户**。
 *
 * ★ **绝不抛错**：任何失败都降级成 `decision: 'no-ask'` + `degraded: true`
 *   （拿不准就不打扰人；越界的动作仍然由确定性规则处置 —— 降级**不等于放行**）。
 * ★ 返回值里**没有**「通过 / 放行 / 允许」字段（结构上不具备放行权）。
 *
 * @param {{classification?: object|null, contract?: object|null, llm?: any, config?: object, logger?: any, sessionId?: string, tool?: string}} input
 * @returns {Promise<{decision: string, reason: string, degraded: boolean, model: string, provider: string, reasoningEffort: string, usedFallback: boolean}>}
 */
export async function reviewAskDecision({ classification = null, contract = null, llm = null, config = {}, logger = console, sessionId = '', tool = '' } = {}) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const provider = typeof config.provider === 'string' && config.provider.trim() !== ''
        ? config.provider.trim()
        : CRITIC_DEFAULT_PROVIDER;
    const model = typeof config.model === 'string' && config.model.trim() !== ''
        ? config.model.trim()
        : CRITIC_DEFAULT_MODEL;
    const reasoningEffort = typeof config.reasoningEffort === 'string'
        ? config.reasoningEffort.trim()
        : '';
    const timeoutMs = Number.isFinite(Number(config.timeoutMs)) && Number(config.timeoutMs) > 0
        ? Number(config.timeoutMs)
        : CRITIC_DEFAULT_TIMEOUT_MS;
    const fallback = resolveCriticRoute(config.fallback, { provider, model, reasoningEffort: '' });
    const fallbackDiffers = fallback.provider !== provider
        || fallback.model !== model
        || fallback.reasoningEffort !== reasoningEffort;

    // ★ 降级口径固定为「建议不问」：宁可少问一次（动作照样被确定性规则挡住），
    //   也不许把「没看懂模型的回复」当成「建议打扰用户」。
    const degraded = (reason, route, usedFallback) => ({
        decision: ASK_REVIEW_NO_ASK,
        reason,
        degraded: true,
        model: route?.model ?? model,
        provider: route?.provider ?? provider,
        reasoningEffort: route?.reasoningEffort ?? reasoningEffort,
        usedFallback: usedFallback === true,
    });

    if (!llm || typeof llm.stream !== 'function') {
        logger?.warn?.(`[dsh-goal-contract] 没有 llm 服务，越界二审未做（按「建议不问」处理）：${classification?.rule ?? ''}`);
        return degraded('宿主没有 llm 服务（或它没有 stream 方法），本次未评审', null, false);
    }

    /**
     * 用一条路线试一次（**绝不抛错**：失败只返回 error 文本）。
     *
     * @param {{provider: string, model: string, reasoningEffort: string}} route
     * @returns {Promise<{ok: boolean, text: string, error: string}>}
     */
    const callRoute = async (route) => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        let text = '';
        let streamError = '';
        try {
            const stream = llm.stream({
                provider: route.provider,
                model: route.model,
                ...(route.reasoningEffort === '' ? {} : { reasoningEffort: route.reasoningEffort }),
                ...(sid === '' ? {} : { sessionId: sid }),
                system: buildAskReviewSystemPrompt(contract),
                messages: [{
                    role: 'user',
                    content: [{ type: 'text', text: buildAskReviewUserPrompt(classification, tool) }],
                }],
                temperature: 0,
                maxTokens: 200,
                signal: controller?.signal,
            });
            const collected = await collectStream(stream);
            text = collected.text;
            streamError = collected.error;
        } catch (error) {
            return { ok: false, text: '', error: String(error?.message ?? error) };
        } finally {
            if (timer) clearTimeout(timer);
        }
        if (streamError !== '') return { ok: false, text: '', error: streamError };
        return { ok: true, text, error: '' };
    };

    const primary = { provider, model, reasoningEffort };
    let attempt = await callRoute(primary);

    if (!attempt.ok && fallbackDiffers) {
        logger?.warn?.(
            `[dsh-goal-contract] 主模型调用失败，改用兜底模型重试（越界二审）：${attempt.error || '未知错误'}`,
        );
        attempt = await callRoute(fallback);
        if (!attempt.ok) {
            logger?.warn?.(`[dsh-goal-contract] 兜底模型调用也失败（按「建议不问」处理）：${attempt.error}`);
            return degraded(`调用模型失败（主路线与兜底路线都试过）：${attempt.error}`, fallback, true);
        }
        const parsedFallback = parseAskReviewDecision(attempt.text);
        if (!parsedFallback) {
            logger?.warn?.('[dsh-goal-contract] 兜底模型返回的不是合法结论（按「建议不问」处理）');
            return degraded('兜底模型返回的不是合法 JSON', fallback, true);
        }
        logger?.info?.(
            `[dsh-goal-contract] 越界二审完成（走兜底模型）：decision=${parsedFallback.decision}（${fallback.model}）`
            + `${parsedFallback.reason ? ` · ${parsedFallback.reason}` : ''}`,
        );
        return {
            decision: parsedFallback.decision,
            reason: parsedFallback.reason,
            degraded: false,
            model: fallback.model,
            provider: fallback.provider,
            reasoningEffort: fallback.reasoningEffort,
            usedFallback: true,
        };
    }

    if (!attempt.ok) {
        logger?.warn?.(`[dsh-goal-contract] 越界二审调用失败（按「建议不问」处理）：${attempt.error}`);
        return degraded(`调用模型失败：${attempt.error}`, primary, false);
    }

    const parsed = parseAskReviewDecision(attempt.text);
    if (!parsed) {
        logger?.warn?.('[dsh-goal-contract] 越界二审返回的不是合法结论（按「建议不问」处理）');
        return degraded('模型返回的不是合法 JSON', primary, false);
    }

    logger?.info?.(
        `[dsh-goal-contract] 越界二审完成：decision=${parsed.decision}（${model}）${parsed.reason ? ` · ${parsed.reason}` : ''}`,
    );
    return {
        decision: parsed.decision,
        reason: parsed.reason,
        degraded: false,
        model,
        provider,
        reasoningEffort,
        usedFallback: false,
    };
}

// ── 里程碑验收员（2026-11-06 用户拍板的方案 A）──────────────────────────────
//
// ★ 它跟上面的「漂移评审员」是**两个不同的人**，别混：
//   - 漂移评审员：判断「你有没有跑题」。口径是「拿不准就判无罪」，权力只是建议。
//   - 验收员（本段）：判断「这份证据够不够证明这条里程碑」。口径是
//     **「证据不够就必须说不够」**，而且**它说不够就真的不算完成**；
//     唯一的例外是「这件事机器根本判不出真伪」—— 那一档叫 needs-human（见下）。
//
// ★ 为什么必须有它（用户抓到的真实缺口）：goal_accept 原先只验退出码。
//   模型可以拿「查文件存在」的命令去标「行为正确」的里程碑 —— 退出码确实是 0，
//   但那句话根本没被证明。确定性证据只能保证「命令跑通了」，
//   保证不了「跑通的命令证明了这条结论」。
//
// ★★ 2026-12-03 用户拍板：口径从两档改成**三档**（理由见下面 REVIEWER_VERDICTS 的注释）。
//   老口径只有「够 / 不够」，于是「界面好不好看」「用户满不满意」这种
//   **机器判不出真伪**的结论，只能被硬塞进「不够」→ 变成「再补一条证据」，
//   可它永远补不上（补出来的还是一句主观描述）。
//   那是把「机器判不了」错当成「证据不够」，逼着人无限补证。

/**
 * 验收员的结论白名单（**只有这三种**；没有「无所谓」这一档，也永远没有「否决」）。
 *
 * ★ pass / insufficient 回答的是「**证据够不够**」；
 *   needs-human 回答的是「**这件事本来就不该由机器判**」——
 *   两者不可混：把「要人来定」塞进 insufficient，等于逼人补一条根本补不出来的证据。
 *
 * @type {readonly string[]}
 */
export const REVIEWER_VERDICTS = Object.freeze(['pass', 'insufficient', 'needs-human']);

/**
 * 验收员的人格提示词。
 *
 * ★ 与漂移评审员的三处关键差别，全部写进提示词里（不靠调用方记着）：
 *   1. 只管一件事：证据能不能证明这条结论；
 *   2. 口径反过来了：**证据不够 → insufficient**（偏严格，不是偏放过）；
 *      但「**机器判不出真伪**」不叫证据不够 —— 那一档是 needs-human（要人来定）；
 *   3. 它**有牙齿**：说不够就真的退回补证（不是「仅供参考」）。
 *
 * ★ 但它**不能否定验收条件本身** —— 那是用户定的，模型无权改。
 *
 * @param {object|null} contract 当前契约（用来给上下文）。
 * @returns {string}
 */
export function buildReviewerSystemPrompt(contract) {
    return [
        '你是「里程碑验收员」。有人声称目标契约里的某一条验收条目已经完成，',
        '并提交了一条证据命令（已由宿主亲自执行）。',
        '',
        '你的唯一任务：判断**这份证据是否真的支持「这一条已经完成」这个结论**。',
        '你不评价这个目标该不该这么定（那是用户的事），也不评价代码写得好不好。',
        '',
        '当前契约（只作上下文，不要改它）：',
        describeContract(contract),
        '',
        '以下情况**必须**判 insufficient：',
        '- 证据只证明「文件存在 / 命令能跑通」，却证明不了这一条要求的行为；',
        '- 证据查的是东西 A，而这一条要求的是东西 B（答非所问）；',
        '- 证据太弱：**任何情况下都会通过**（例如只查某个字段名出现过，而那个字段每条记录都有）；',
        '- 证据输出为空、或输出内容与结论无关；',
        '- 你无法从证据看出来这一条被满足了。',
        '',
        '判定口径（注意方向，和一般评审相反）：',
        '- pass：证据直接支持这条结论，且足够具体。',
        '- insufficient：这条结论**本来就能被证据证明**，但明显缺了某条可观察读数 —— ',
        '  补上一条证据就能补上。',
        '- needs-human：这条结论的证据**本身是描述型/主观型**，机器判不出真伪；',
        '  或者这条结论只能由人来定（例如「用户满意」「界面好看」「业务上要不要这样做」）。',
        '  这一档**不是要补证**：缺的不是证据，是人的判断 —— 不许拿它去要补证。',
        // ★★★ t29（施工总纲 §15.5「二审要给出为什么不够 + 可弃权」）：
        //   模型以前只拿到一句「证据不够」，不知道缺什么、下一条命令该跑什么 —— 于是
        //   一遍遍换证据撞墙（真机账本里 473 次「命令跑通了仍被判不够」）。
        //   现在两档各自必须说清「下一步做什么」，而且 needs-human 是**明确的弃权**。
        '- ★ 判 insufficient 时，reason 必须**可执行**：说清「缺哪一条可观察读数」，',
        '  并给出下一条该跑的**命令形状**（例如「换成 `node --test test/x.test.mjs` 并贴出 pass 行」）。',
        '  ✗ 反例：「证据不够充分」「建议补充更直接的证据」—— 这种理由等于没说，不许这么写。',
        '- ★ 判 needs-human 时，reason 必须写清「为什么只能由人定」，并明确这是**弃权交人**：',
        '  不是要模型再补证，也不是让模型换个说法再来 —— 这条从此挂给人，模型不许硬勾。',
        '★ 分不清该判哪一档时，问自己一句：**补一条可观察读数能不能把它变成真的？**',
        '  能 → insufficient（证据不够）；不能（读数本身就是主观描述）→ needs-human（要人来定）。',
        '',
        '你只能要求补证，**不能否决这条验收条目本身**（那是用户定的，你没有这个权力）。',
        '',
        // ★★ 甲方案③（2026-11-23 用户拍板）：**判据锁契约 + 一条一断言**。
        //   堵的洞：验收员可以拿契约外的标准加码（新增要求）、或把多条断言并成一条打钩（漏判）。
        //   三条全部「写死」在提示词里（每次请求都发），并给出可执行口径 + 正反例。
        '判据锁（三条硬规矩，先锁死再判）：',
        '- **只许用契约里的判据**：够不够，只拿上面契约里这一条的**原文**当判据；',
        '  契约里没写的要求一律不算判据。',
        '- **一次列全各断言过/不过**：把这一条原文拆成它包含的每一个断言，',
        '  在 assertions 里逐条标「过 / 不过」，一条不许漏、不许几条并成一条（合并 = 漏判）。',
        '- **不得新增要求**：不许加码、不许拿你自己的标准当门槛；',
        '  判 insufficient 时只许说「哪条断言缺什么证据」，不许提契约外的新条件。',
        '',
        '结论由断言汇总：全部过 → pass；任何一条不过 → insufficient；判不出真伪、必须由人定 → needs-human。',
        '正例：原文「A 且 B」→ assertions 列两条（A、B 各标过/不过），A 过 B 不过 → insufficient。',
        '反例：只回「基本都齐了」不逐条列断言 —— 不合格；把几条断言并成一条打钩 —— 不合格。',
        '',
        // ★★ 2026-11-23 用户报障：另一会话的契约把「增量扩展做完了没」写成「用户确认」，
        //   验收员只能照契约问 → 把技术判断题抛给了非程序员用户（他确认不了）。
        //   口径：技术结论只能靠可观察事实判，不许让用户替它担保；契约里写了「用户确认」也不算判据缺口。
        '★ 契约若要求「用户确认」技术性事项（代码对不对、逻辑成不成立、结果正不正确）：',
        '  不得把技术判断题抛给用户 —— 用户不判断技术结论。改用可观察事实判',
        '  （命令退出码、跑出来的结果一致/不一致、文件里有没有那段文字）；',
        '  证据够就 pass，不够就 insufficient 并说清缺哪条可观察证据。',
        '  把「用户还没点头」当作证据不足的理由，不合格。',
        '',
        '只回一段 JSON，不要任何别的文字、不要代码块围栏：',
        '{"assertions":[{"断言":"原文短语（≤20 字）","过":true|false}],"verdict":"pass|insufficient|needs-human","reason":"判 insufficient 说清缺哪条可观察读数；判 needs-human 说清这条为什么只能由人定"}',
        '',
        '★ reason **控制在 40 个字以内**：太长会把 JSON 截断，那份证据就只能按「未评审」处理，',
        '反而帮不上忙。宁可短，也要把 JSON 完整给出来。',
    ].join('\n');
}

/**
 * 找出**这条里程碑属于哪条验收条**（给二审当上下文）。
 *
 * ★★ t85（F-1）：二审必须知道「这个里程碑属于哪条验收」——
 *   以前它拿到的是**父条目标题**（在判「整条验收做到了吗」），里程碑自己的原文从没给过。
 *   现在 `milestone` 传的是里程碑标题，父条就靠**契约本身**反查回来
 *   （契约早就在传参里带着：`contract: current` —— 不用新增字段，
 *   也就不用改中间那层接线）。
 *
 * @param {object|null} contract 当前契约。
 * @param {string} milestoneTitle 里程碑标题。
 * @returns {string} 父条目标题（认不出来时返回空串 —— 宁可不给，也不给错的）。
 */
export function parentAcceptanceTitle(contract, milestoneTitle) {
    const want = String(milestoneTitle ?? '').trim();
    if (want === '') return '';
    const hits = acceptanceItems(contract?.acceptance)
        .filter((item) => item.milestones.some((one) => one.title === want))
        .map((item) => item.title);
    // 多条验收下有**同名**里程碑 → 指认会指错 → 宁可不给（系统提示词里已经有完整两层契约）。
    return hits.length === 1 ? hits[0] : '';
}

/**
 * 验收员的 user 提示词：只喂**事实**（里程碑原文 + 命令 + 退出码 + 真实输出）。
 *
 * ★ 故意**不喂**模型的自我陈述（「我已经做完了」「测试全过了」）——
 *   那些是不可核对的自我评价，喂进去只会让它被说服。
 *
 * ★★ 输出必须**两头都留**（2026-11-06 真机踩过）：只留末尾时，测试名全在开头、
 *   末尾只剩「tests/pass/fail」汇总 —— 验收员因此看不到任何一条测试名，
 *   两次都判「证据不够，缺 XXX 的证据」，而那些测试明明就在输出里。
 *   截断策略决定了它能不能看见证据，这是语义问题，不是性能问题。
 *
 * ★★ t85（F-1）：**里程碑自己的原文** + **它所属的验收条**（上下文）一起给。
 *   以前这里只有一行「这条验收条件的原文」，而传进来的其实是**父条目标题** ——
 *   于是二审在判「整条验收做到了吗」，而不是判「这个里程碑做到了吗」。
 *   两层契约下再叠上「契约被渲染成 `[object Object]`」，
 *   二审等于**什么原文都没看见** → 判「证据不足」→ 里程碑永远标不上。
 *
 * @param {{milestone?: string, acceptanceTitle?: string, contract?: object|null,
 *          evidence?: string, exitCode?: number, output?: string}} input
 * @returns {string}
 */
export function buildReviewerUserPrompt({
    milestone = '',
    acceptanceTitle = '',
    contract = null,
    evidence = '',
    exitCode = -1,
    output = '',
} = {}) {
    const raw = String(output ?? '');
    const BUDGET = 3000;
    const HEAD = 1400;
    const TAIL = 1400;
    let clipped;
    if (raw.length <= BUDGET) {
        clipped = raw;
    } else {
        const omitted = raw.length - HEAD - TAIL;
        clipped = `${raw.slice(0, HEAD)}\n…（中间省略 ${omitted} 字）…\n${raw.slice(-TAIL)}`;
    }
    // ★ 两层契约：里程碑原文 ≠ 父条目标题 → 两行都给（二审要靠上下文判断这条证据够不够）。
    //   父条从**契约**里反查（契约早就在传参里带着），不用新增字段。
    //   扁平契约（老式字符串数组）查不到父条 → 保持从前那一行，行为逐字不变。
    const milestoneText = String(milestone ?? '');
    const parentText = String(acceptanceTitle ?? '').trim()
        || parentAcceptanceTitle(contract, milestoneText);
    const head = (parentText !== '' && parentText !== milestoneText.trim())
        ? [`这条里程碑的原文：${milestoneText}`, `它所属的验收条：${parentText}`]
        : [`这条验收条目的原文：${milestoneText}`];
    return [
        ...head,
        '',
        `提交的证据命令：${evidence}`,
        `宿主执行的真实退出码：${exitCode}`,
        '',
        '命令的真实输出（过长时只省略中间，开头与结尾都保留）：',
        clipped.trim() === '' ? '(无输出)' : clipped,
        '',
        '请判断：上面这条证据，是否足以证明「这条验收条目已经完成」？',
    ].join('\n');
}

/* ══════════════════════════════════════════════════════════════════════════
 * t85：验收判定的**失败面**（原因可分辨 + 原文进 reason）
 * ══════════════════════════════════════════════════════════════════════════
 *
 * ★ 由来（验证者 t82 确定性复现，不是偶发）：真机那次「验收判定返回的不是
 *   合法 JSON」把**四种完全不同的坏法**报成同一句话 ——
 *     ① 空回复（模型什么也没回）
 *     ② 被 token 截断（JSON 写了一半）
 *     ③ 形状不对（回的是 JSON，但不是 {verdict:…} 这个对象）
 *     ④ 结论词不在白名单里（{"verdict":"maybe"}）
 *   用户拿到这一句话既没法排障，也没法判断该换模型、换提示词还是改证据；
 *   而模型原文只进了日志前 300 字，**用户看不到**。
 *
 * ★ 本节做两件事：
 *   ① 失败原因**可分辨**（四种各有独立文案 + 回归用例）；
 *   ② 降级时把**模型原文摘录**附进 reason（用户看得见「它到底返回了什么」）。
 */

/** 验收员结论解析失败的**四种可分辨原因**。 */
export const REVIEW_PARSE_FAILURES = Object.freeze({
    /** 模型什么也没回（或只回了一个空围栏）。 */
    EMPTY: 'empty',
    /** 模型回的是 JSON，但**被 token 上限从中间切断了**。 */
    TRUNCATED: 'truncated',
    /** 是 JSON，但**不是 {verdict:…} 这个对象**（数组、标量、缺 verdict 字段都算）。 */
    SHAPE: 'shape',
    /** 对象里有 verdict，但**结论词不在白名单里**。 */
    VERDICT: 'verdict',
});

/** 模型原文摘录进 reason 的**长度上限**（超出以省略号结尾）。 */
export const REVIEW_RAW_EXCERPT_MAX = 240;

/**
 * 里程碑验收员的输出上限（2026-12-19：800 ⇒ 2048）。
 * ★ 只动这一路：软信号二审仍是 400、提问判定仍是 200。
 */
export const REVIEWER_MAX_TOKENS = 2048;
/** 截断类失败后同路线加额重试的**上限**（封顶 4096，不再无限抬）。 */
export const REVIEWER_MAX_TOKENS_BOOSTED = 4096;

/**
 * 剥掉模型爱加的代码围栏（```json … ```）。
 *
 * ★ 围栏**没闭合**（被 token 截断）时也要剥掉开头那一行 ——
 *   否则 `{` 根本找不到，截断会被误判成「形状不对」。
 *
 * @param {string} text 模型原文。
 * @returns {string} 剥掉围栏后的正文。
 */
function stripJsonFence(text) {
    let out = String(text ?? '').trim();
    out = out.replace(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?/u, '');
    out = out.replace(/```[ \t]*$/u, '');
    return out.trim();
}

/**
 * 数一数大括号有没有闭合（**截断**的兜底判据）。
 *
 * @param {string} text 文本。
 * @returns {boolean} true = 还有没闭合的 `{`（多半是被截断）。
 */
function hasUnclosedBrace(text) {
    let depth = 0;
    for (const ch of String(text ?? '')) {
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
    }
    return depth > 0;
}

/**
 * 从模型原文里抽出「结论对象」。
 *
 * ★ 返回值把**坏法**分成四种（空回复 / 被截断 / 形状不对 / 结论词不在白名单），
 *   调用方据此给出**可分辨**的原因，而不是一律「不是合法 JSON」。
 *
 * ★ 数组输入**必须判为无效**：`[{…}]` 这种形状，切片会把数组里的对象切出来
 *   当成一个「看起来合法」的结论 —— 那不是模型给的结论对象。
 *
 * @param {string} text 模型原文。
 * @returns {{ok: true, value: object}
 *          |{ok: false, failure: string, detail: string}}
 */
function extractVerdictObject(text) {
    const raw = String(text ?? '').trim();
    if (raw === '') {
        return { ok: false, failure: REVIEW_PARSE_FAILURES.EMPTY, detail: '模型没有返回任何内容' };
    }
    const cleaned = stripJsonFence(raw);
    if (cleaned === '') {
        return { ok: false, failure: REVIEW_PARSE_FAILURES.EMPTY, detail: '模型只回了代码围栏，没有任何内容' };
    }

    // ① 整段就是合法 JSON ⇒ 直接用（数组 / 标量 ⇒ 形状不对）。
    try {
        const whole = JSON.parse(cleaned);
        if (Array.isArray(whole)) {
            return {
                ok: false,
                failure: REVIEW_PARSE_FAILURES.SHAPE,
                detail: '模型返回的是数组，结论必须是 {verdict:…} 这个对象',
            };
        }
        if (whole === null || typeof whole !== 'object') {
            return { ok: false, failure: REVIEW_PARSE_FAILURES.SHAPE, detail: '模型返回的不是 JSON 对象' };
        }
        return { ok: true, value: whole };
    } catch {
     // degrade: 整段不是合法 JSON ⇒ 走 ②（模型爱在 JSON 前后加话）。
        // 整段不是合法 JSON ⇒ 走 ②（模型爱在 JSON 前后加话）。
    }

    // ② 从中间切出第一个对象。
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0) {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.SHAPE,
            detail: '模型返回的内容里没有 JSON 对象',
        };
    }
    if (end <= start) {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.TRUNCATED,
            detail: '模型返回的 JSON 没有闭合（缺 }）',
        };
    }
    // ★ 数组里的对象**不算**结论（切片会把它伪装成一个合法对象）。
    const before = cleaned.slice(0, start).replace(/\s+$/u, '');
    if (before.endsWith('[')) {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.SHAPE,
            detail: '模型返回的是数组里的对象，结论必须是顶层 {verdict:…} 对象',
        };
    }
    const slice = cleaned.slice(start, end + 1);
    try {
        const value = JSON.parse(slice);
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
            return {
                ok: false,
                failure: REVIEW_PARSE_FAILURES.SHAPE,
                detail: '模型返回的不是 {verdict:…} 对象',
            };
        }
        return { ok: true, value };
    } catch (error) {
        const message = String(error?.message ?? error);
        const truncated = /end of (?:JSON )?input/iu.test(message) || hasUnclosedBrace(cleaned);
        return {
            ok: false,
            failure: truncated ? REVIEW_PARSE_FAILURES.TRUNCATED : REVIEW_PARSE_FAILURES.SHAPE,
            detail: message,
        };
    }
}

/**
 * 把模型原文压成**一行**摘录（进 reason 用 —— 让用户看得见「它到底返回了什么」）。
 *
 * ★ 换行与围栏必须处理：原文里一个换行就把 reason 撑成多行，围栏标记
 *   （```json）会把 reason 变成一段噪音。
 * ★ 长度必须有上限：**不许把整段原文无界拼进 reason**（那会撑爆账本记录）。
 *
 * @param {string} text 模型原文。
 * @param {number} [limit] 最多保留多少字（超出以省略号结尾）。
 * @returns {string} 一行摘录（空原文返回空串）。
 */
export function excerptModelText(text, limit = REVIEW_RAW_EXCERPT_MAX) {
    const raw = String(text ?? '');
    if (raw.trim() === '') return '';
    const flat = raw
        .replace(/```[a-zA-Z0-9_-]*/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0
        ? Math.floor(Number(limit))
        : REVIEW_RAW_EXCERPT_MAX;
    // ★ 2026-12-19（t8/F-E）：统一按**码点**计数与切分（与 reasoningChars / textChars 同口径；
    //   不再用 UTF-16 .length/.slice —— 遇到 emoji / 增补平面字符时「字数」与切片都会错位）。
    const points = Array.from(flat);
    if (points.length <= max) return flat;
    return `${points.slice(0, max).join('')}…`;
}

/**
 * 把解析失败原因翻成人话（**四种各有独立文案**）。
 *
 * ★ 共同前缀「返回的不是合法 JSON」**必须留着**：src/index.js 的
 *   classifyCriticUnreviewedReason 靠这四个字把降级判成 `invalid-output`
 *   （那是别人的写区，不许在这里改口径 ⇒ 只能改「后半句」把它拆细）。
 *
 * @param {string} failure REVIEW_PARSE_FAILURES 里的一个取值。
 * @param {string[]} allowed 这条解析器的结论词白名单（给用户看「到底该回什么」）。
 * @returns {string} 人话原因。
 */
function describeParseFailure(failure, allowed = []) {
    const list = Array.isArray(allowed) && allowed.length > 0 ? allowed.join(' / ') : '（空）';
    if (failure === REVIEW_PARSE_FAILURES.EMPTY) {
        return '返回的不是合法 JSON（空回复：模型什么也没回）';
    }
    if (failure === REVIEW_PARSE_FAILURES.TRUNCATED) {
        return '返回的不是合法 JSON（被 token 截断：JSON 没写完）';
    }
    if (failure === REVIEW_PARSE_FAILURES.VERDICT) {
        return `返回的不是合法 JSON（结论词不在白名单里，只认 ${list}）`;
    }
    return '返回的不是合法 JSON（形状不对：要的是 {verdict:…} 这个对象）';
}

/**
 * 解析验收员的结论（**带失败原因**：解析不出来时说得清是哪一种坏法）。
 *
 * ★ 大小写口径与 rubric 解析器**统一**（`Pass` 与 `pass` 同义）——
 *   原来 reviewer 解析器大小写敏感、rubric 解析器不敏感，两条路口径不一致。
 *
 * @param {string} text 模型原文。
 * @returns {{ok: true, verdict: string, reason: string}
 *          |{ok: false, failure: string, detail: string}}
 */
export function parseReviewerVerdictDetailed(text) {
    const extracted = extractVerdictObject(text);
    if (!extracted.ok) return extracted;
    const value = extracted.value;
    const rawVerdict = typeof value.verdict === 'string' ? value.verdict.trim() : '';
    if (rawVerdict === '') {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.SHAPE,
            detail: 'JSON 里没有 verdict 字段',
        };
    }
    const verdict = rawVerdict.toLowerCase();
    if (!REVIEWER_VERDICTS.includes(verdict)) {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.VERDICT,
            detail: `verdict=${rawVerdict}`,
        };
    }
    return {
        ok: true,
        verdict,
        reason: typeof value.reason === 'string' ? value.reason.trim() : '',
    };
}

/**
 * 解析验收员的结论（只认 pass / insufficient / needs-human —— 白名单就是 REVIEWER_VERDICTS）。
 *
 * @param {string} text 模型原文。
 * @returns {{verdict: string, reason: string}|null} 解析不出来返回 null。
 */
export function parseReviewerVerdict(text) {
    const outcome = parseReviewerVerdictDetailed(text);
    if (!outcome.ok) return null;
    return { verdict: outcome.verdict, reason: outcome.reason };
}

/**
 * ★★ 2026-12-03 用户拍板后的**保留函数**（不再参与主链判定）。
 *
 * 由来：本轮原本设计了「连续 2 次 insufficient 就自动升级成 needs-human」，
 * 但用户明确否掉了 —— 那会覆盖 2026-11-22 定的口径：
 * 「补证 2 次也不硬锁死，换一条新证据可以继续试」（用户要的就是这个自由度）。
 *
 * 现在**主链只认二审自己主动给的 needs-human**（见 src/tools.js 的两处分支），
 * 不做任何按次数自动升级。这个函数保留成纯函数，只用于：
 *   - 想统计「假如按次数升级会怎样」的分析脚本；
 *   - 未来若要改成可配阈值，有现成的确定性实现可接。
 *
 * ★ 规则：insufficient 且连续 ≥2 → needs-human；其余**原样返回**（含 pass / needs-human）。
 * ★ 纯函数：不读写盘、不调模型、不改入参、不抛错。
 *
 * @param {{verdict?: string, consecutiveInsufficient?: number}} input
 * @returns {string} 升级后的结论（pass / insufficient / needs-human）。
 */
export function escalateAfterInsufficient({ verdict, consecutiveInsufficient = 0 } = {}) {
    const current = typeof verdict === 'string' ? verdict.trim() : '';
    if (current !== 'insufficient') return current;
    const times = Number(consecutiveInsufficient);
    if (!Number.isFinite(times) || times < 2) return 'insufficient';
    return 'needs-human';
}

/** 「理由可执行」的最短长度（再短就只是一句「不够」，帮不上下一步）。 */
export const EXECUTABLE_REASON_MIN_LENGTH = 10;

/**
 * 判一句二审理由**能不能照着做**（**纯函数**：不读盘、不调模型、不改入参）。
 *
 * ★ 为什么需要它（施工总纲 §15.5「二审要给出为什么不够」）：
 *   真机账本里 473 次「命令跑通了仍被判不够」，模型拿到的理由大量是
 *   「证据不够充分」「建议补充更直接的证据」—— 照着做不出来，只能一遍遍换证据撞墙。
 *   这里把「可执行」落成可判定的口径：理由里必须点明**缺哪一条可观察读数**，
 *   或者给出**下一条能跑的命令**。
 *
 * ★ 判定口径（保守）：长度够 **且** 命中一个可执行标记（命令 / 文件名 / 读数 / 输出 / 字段…）。
 *   两样都满足才算可执行；拿不准就按「不可执行」处理 —— 宁可多给一句下一步，
 *   也不许把一句空话当成「模型知道该怎么改」。
 *
 * @param {string} reason 二审给的原文理由。
 * @returns {{executable: boolean, reason: string}}
 */
export function judgeReasonActionable(reason) {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length < EXECUTABLE_REASON_MIN_LENGTH) return { executable: false, reason: text };
    const marker = /(命令|command|node|npm|pnpm|grep|test|\.mjs|\.js|\.json|路径|文件|字段|读数|输出|退出码|exit\s*code|pass|断言|expect|stdout|stderr)/iu;
    return { executable: marker.test(text), reason: text };
}

/**
 * 把二审结论整理成「模型照着能走下一步」的一段话（**纯函数**）。
 *
 * ★ 两档各自要什么（施工总纲 §15.5）：
 *   - `insufficient`：理由**必须可执行**（缺哪条读数 + 下一条跑什么命令）。
 *     二审给的理由不可执行时，这里补一句可执行的下一步（**不伪造二审的原话**，
 *     原文照留，只是明确标注「这句话照着做不到」并给出替代动作）。
 *   - `needs-human`：这是**弃权交人** —— 不是要补证、也不是让模型换说法再来。
 *     返回里 `abstained: true`，调用方据此把这条挂给人（而不是让模型继续撞）。
 *
 * ★ 返回键集**固定**（与 reviewMilestoneEvidence 的不变量同一口径：
 *   只许「够不够 + 下一步」，**不加任何能改验收条件的字段**）。
 *
 * @param {{verdict?: string, reason?: string, degraded?: boolean}} review 二审结果。
 * @param {{milestone?: string, evidence?: string}} [options] 上下文（用来给具体的下一步）。
 * @returns {{verdict: string, reason: string, executable: boolean, abstained: boolean, nextStep: string}}
 */
export function executableReviewerReason(review, options = {}) {
    const source = (review && typeof review === 'object' && !Array.isArray(review)) ? review : {};
    const verdict = typeof source.verdict === 'string' ? source.verdict.trim() : '';
    const judged = judgeReasonActionable(source.reason);
    const original = judged.reason === '' ? '(没给理由)' : judged.reason;
    const milestone = String(options?.milestone ?? '').trim();
    const what = milestone === '' ? '这条结论' : `「${milestone}」`;
    // ★ pass / 未评审等其它档：原样返回，不编下一步。
    if (verdict !== 'insufficient' && verdict !== 'needs-human') {
        return { verdict, reason: original, executable: judged.executable, abstained: false, nextStep: '' };
    }
    if (verdict === 'needs-human') {
        return {
            verdict,
            reason: original,
            executable: judged.executable,
            // ★ 弃权交人：不是补证、不是换说法 —— 这条从此挂给人。
            abstained: true,
            nextStep: `这条${what}已经**弃权交人**：缺的不是证据，是人的判断。`
                + '不要换证据再试、也不要改措辞绕过去；'
                + '把二审的理由原样转述给用户，等他给一句结论再继续。',
        };
    }
    if (judged.executable) {
        return { verdict, reason: original, executable: true, abstained: false, nextStep: '' };
    }
    return {
        verdict,
        reason: original,
        executable: false,
        abstained: false,
        nextStep: `二审这句理由**照着做不到**（它没点明缺哪条可观察读数）—— 按这个方向换证据：`
            + `把${what}拆成一句能被命令直接断言的行为，`
            + '交一条能打印出 pass / fail 的命令（例如 `node --test test/xxx.test.mjs`）'
            + '或 file 证据（path + expectContains，文件里必须有那段文字）；'
            + '命令原文与真实输出会一起进二审 —— 别只写结论。',
    };
}


/**
 * 拼降级时给用户看的 reason（**原因 + 模型原文摘录**）。
 *
 * ★ 为什么必须带原文：只说「返回的不是合法 JSON」时，用户**看不到模型到底返回了什么**
 *   ⇒ 既没法排障，也没法判断是换模型、换提示词还是改证据。
 * ★ 摘录有长度上限（excerptModelText）且压成一行 ⇒ 不会把账本记录撑爆。
 *
 * ★ 2026-12-19：`readings`（关键读数：路线/第几次/耗时/maxTokens/finish/思考字数/正文字数/原文摘录上限）
 *   附在最后 —— 它们随 reason 进**未评审欠账的证据摘要**（goal_note list 看得到），不另加字段/UI。
 *
 * @param {{triedFallback?: boolean, lastFailure?: string, lastRaw?: string, readings?: string}} input
 * @returns {string} 降级原因。
 */
function degradedReviewReason({ triedFallback = false, lastFailure = '', lastRaw = '', readings = '' } = {}) {
    const cause = String(lastFailure || '').trim() || '返回的不是合法 JSON';
    const head = triedFallback
        ? `验收员主路线与兜底路线都没给出有效结论（最后失败：${cause}），这份证据没有经过有效评审`
        : `验收员${cause}，这份证据没有经过有效评审`;
    const excerpt = excerptModelText(lastRaw);
    const base = excerpt === '' ? head : `${head}；模型最后返回：${excerpt}`;
    const detail = String(readings ?? '').trim();
    return detail === '' ? base : `${base}｜关键读数：${detail}`;
}

/**
 * 让验收员看一份证据，回答「够不够证明这条里程碑」。
 *
 * ★ 失败时的分寸（**这条最容易做错，写清楚**）：
 *   没有 llm / 模型调用失败 / 返回不是合法 JSON 时，返回 `degraded:true` 且
 *   `verdict:'pass'` —— **不阻断**，但调用方必须把「二审没跑成」如实说出来。
 *   理由：硬证据（退出码）已经是最强那一层；二审是软层，
 *   软层坏掉不该让整个功能不可用，但**绝不能假装它跑过了**。
 *
 * @param {{milestone?: string, acceptanceTitle?: string, evidence?: string, exitCode?: number, output?: string,
 *          contract?: object|null, llm?: any, config?: object, logger?: any}} input
 * @returns {Promise<{verdict: string, reason: string, degraded: boolean, model: string, provider: string}>}
 */
export async function reviewMilestoneEvidence({
    milestone = '',
    acceptanceTitle = '',
    evidence = '',
    exitCode = -1,
    output = '',
    contract = null,
    llm = null,
    config = {},
    logger = console,
    // ★★ t35：当前会话 id（**可选**）—— opencode-go 这类 provider 缺了它会报 MissingSessionID。
    sessionId = '',
    // ★★★ t36：冻结 rubric 路径专用 —— 调用方提交的证据原文 + 前几轮评审记录（默认空：老调用方不受影响）。
    submittedEvidence = '',
    reviewHistory = [],
} = {}) {
    // ★ v5（0.5.0）：契约副本上带了 `reviewRubric` ⇒ 这一路走「**冻结 rubric**」的评审口径
    //   （只判声明时冻结的那几条、拒绝必须带序号）。没有它 ⇒ 走 0.4.0 的老口径（一字不变）。
    const rubricSpec = readReviewRubricSpec(contract);
    // ★ 空串 = 不带这个键（与 reasoningEffort 同一口径：别给 provider 传空串）。
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const provider = typeof config.provider === 'string' && config.provider.trim() !== ''
        ? config.provider.trim()
        : CRITIC_DEFAULT_PROVIDER;
    const model = typeof config.model === 'string' && config.model.trim() !== ''
        ? config.model.trim()
        : CRITIC_DEFAULT_MODEL;
    const reasoningEffort = typeof config.reasoningEffort === 'string'
        ? config.reasoningEffort.trim()
        : '';
    const timeoutMs = Number.isFinite(Number(config.timeoutMs)) && Number(config.timeoutMs) > 0
        ? Number(config.timeoutMs)
        : CRITIC_DEFAULT_TIMEOUT_MS;

    // ★ 总预算（2026-11-23，用户报障「二审老把别的会话卡死」）：
    //   单次超时 × 路线数 × 每条重试次数 = 最坏 4 次；整次验收没有总预算 ⇒ 会话被拖住。
    //   这里给整次验收一个**硬预算**（默认 = 单次超时 = 120 秒）：到点立刻停手、
    //   按「未评审」降级，会话继续往下走。
    //   ★ 2026-12-04：单次超时改成 120 秒 ⇒ 预算也改成 120 秒（**必须 ≥ 单次超时**，
    //     否则第一次尝试就被砍到「预算剩余」，那个超时永远等不到）。
    const budgetMs = Number.isFinite(Number(config.budgetMs)) && Number(config.budgetMs) > 0
        ? Number(config.budgetMs)
        : CRITIC_DEFAULT_BUDGET_MS;
    const deadline = Date.now() + budgetMs;
    let budgetHit = false;

    // ★ 兜底路线（2026-11-23 加）：主路线调不通、或两次都没回合法 JSON 时，换 config.fallback 再走一轮。
    //   与 reviewSoftSignal 同一口径：没配、或兜底与主路线完全相同 → 不重复走同一条。
    //   为什么必须加：真机实测主路线 429 / 输出不是 JSON 时，原来的实现直接降级成「未评审 → 照常放行」，
    //   等于这条证据根本没被二审过；兜底能让限流与偶发格式失败不再吃掉整次评审。
    const fallbackRoute = resolveCriticRoute(config.fallback, { provider, model, reasoningEffort: '' });
    const fallbackDiffers = fallbackRoute.provider !== provider
        || fallbackRoute.model !== model
        || fallbackRoute.reasoningEffort !== reasoningEffort;
    const routes = fallbackDiffers
        ? [{ provider, model, reasoningEffort }, fallbackRoute]
        : [{ provider, model, reasoningEffort }];

    // ★ 返回值的键集是被 acceptance-reviewer.test.mjs 写死的**安全不变量**（只许「够不够 + 谁审的」，
    //   任何能改验收条件的字段都不许出现）——别为了省事往里加字段；兜底与否看 model/provider 即可。
    const degraded = (reason, route) => ({
        verdict: 'pass',
        reason,
        degraded: true,
        model: route?.model ?? model,
        provider: route?.provider ?? provider,
    });

    if (!llm || typeof llm.stream !== 'function') {
        logger?.warn?.('[dsh-goal-contract] 没有 llm 服务，里程碑证据未做二审（照常记账，但会标注未评审）');
        return degraded('宿主没有 llm 服务，这份证据没有经过验收员评审', routes[0]);
    }

    let parsed = null;
    let usedFallback = false;
    let lastFailure = '';
    // ★ t85：最后一次失败的**模型原文**（降级时摘录进 reason ⇒ 用户看得见它到底返回了什么）。
    let lastRaw = '';
    let lastRoute = routes[0];
    let triedFallback = false;
    // ★ 2026-12-19：关键读数（随失败告警与未评审欠账证据摘要留痕；不加返回值字段、不加 UI）。
    let attemptCount = 0;
    let lastReadings = '';
    for (let routeIndex = 0; routeIndex < routes.length && !parsed && !budgetHit; routeIndex += 1) {
        const route = routes[routeIndex];
        lastRoute = route;
        const routeName = routeIndex === 0 ? '主路线' : '兜底路线';
        if (routeIndex > 0) {
            triedFallback = true;
            usedFallback = true;
            logger?.warn?.(`[dsh-goal-contract] 主验收路线不可用，改走兜底路线：${route.provider}/${route.model}`);
        }
        // ★ 2026-12-19：每条路线的额度独立 —— 第一次 2048；若遇「到上限/被截断/思考占满」，
        //   这条路线第二次自动加额到 4096（封顶，不无限抬）。普通非法 JSON 不加额。
        let attemptMaxTokens = REVIEWER_MAX_TOKENS;
        // ★ 2026-11-07（欠账 d56）：**每一条路线解析失败重试一次**。
        //   解析器本身已证明健壮，所以「不是合法 JSON」只可能是模型偶发没按格式回；
        //   两次都失败说明不是偶发，该换下一条路线，最后由兜底结论如实降级。
        for (let attempt = 0; attempt < 2 && !parsed && !budgetHit; attempt += 1) {
            // ★ 每次尝试前先看总预算还剩多少；剩多少等多少，绝不让单次调用把预算撑破。
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                budgetHit = true;
                lastFailure = `二审总时长超过 ${budgetMs >= 1000 ? `${Math.round(budgetMs / 1000)} 秒` : `${budgetMs} 毫秒`}预算`;
                logger?.warn?.(`[dsh-goal-contract] ${lastFailure}，停止重试，按「未评审」降级`);
                break;
            }
            const attemptTimeout = Math.min(timeoutMs, remaining);
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), attemptTimeout) : null;
            attemptCount += 1;
            const attemptNo = attemptCount;
            const usedMaxTokens = Math.min(REVIEWER_MAX_TOKENS_BOOSTED, attemptMaxTokens);
            const callStartedAt = Date.now();
            let text = '';
            try {
                const stream = llm.stream({
                    provider: route.provider,
                    model: route.model,
                    ...(route.reasoningEffort === '' ? {} : { reasoningEffort: route.reasoningEffort }),
                    // ★★ t35：会话 id —— **只有非空才带**（严格校验的 provider 才需要它）。
                    ...(sid === '' ? {} : { sessionId: sid }),
                    system: rubricSpec ? RUBRIC_REVIEW_SYSTEM : buildReviewerSystemPrompt(contract),
                    messages: [{
                        role: 'user',
                        content: [{
                            type: 'text',
                            text: rubricSpec
                                ? buildRubricReviewPrompt({
                                    claim: rubricSpec.claim,
                                    rubric: rubricSpec.rubric,
                                    checkSummary: evidence,
                                    output,
                                    // ★★★ t36：把提交的证据原文与同一验收条目最近几轮评审记录一起交给评审员。
                                    submittedEvidence,
                                    reviewHistory,
                                })
                                : buildReviewerUserPrompt({
                                    milestone,
                                    acceptanceTitle,
                                    contract,
                                    evidence,
                                    exitCode,
                                    output,
                                }),
                        }],
                    }],
                    temperature: 0,
                    // ★ 2048（2026-12-19 从 800 抬上来）：800 时思考一多就把 JSON 从中间切断。
                    maxTokens: usedMaxTokens,
                    signal: controller?.signal,
                });
                const collected = await collectStream(stream);
                const elapsedMs = Date.now() - callStartedAt;
                const textChars = Array.from(String(collected.text ?? '')).length;
                const reasoningChars = Number.isFinite(Number(collected.reasoningChars))
                    ? Number(collected.reasoningChars)
                    : 0;
                const finishKind = typeof collected.finishKind === 'string' ? collected.finishKind : '';
                const readings = `路线=${routeName}（${route.provider}/${route.model}）；第${attemptNo}次；`
                    + `耗时=${elapsedMs}ms；maxTokens=${usedMaxTokens}；finish=${finishKind || '(无 finish 帧)'}；`
                    + `思考=${reasoningChars}字；正文=${textChars}字；原文摘录上限=${REVIEW_RAW_EXCERPT_MAX}字`;
                lastReadings = readings;
                if (collected.error) {
                    lastFailure = `调用失败：${collected.error}`;
                    lastRaw = collected.text;
                    logger?.warn?.(
                        `[dsh-goal-contract] 验收员（${route.provider}/${route.model}）${lastFailure}`
                        + `｜关键读数：${readings}`,
                    );
                    // ★ t85：**与解析失败同一条链** —— 本路线重试一次，再换兜底路线。
                    //   （原来这里是 break ⇒ 调用失败只调一次就放弃，跟解析失败不对称。）
                    continue;
                }
                text = collected.text;
                // ★ t85：解析失败**分四种原因**（空回复 / 被截断 / 形状不对 / 结论词不在白名单），
                //   不再一律报「不是合法 JSON」—— 用户要能据此排障。
                // ★ 2026-12-19：分类看**宿主给的结束原因**（finishKind）——
                //   到上限（max-tokens）且正文空/不合法 ⇒ 报「输出被上限截断（思考 X 字、正文 Y 字）」
                //   （正文为空再说「思考占满了额度」），**不再叫「空回复：模型什么也没回」**；
                //   正常 stop 空正文才叫空回复；被中止（aborted）按中止说。
                //   这些仍归「未评审」，绝不放行。
                const outcome = rubricSpec ? parseRubricVerdictDetailed(text) : parseReviewerVerdictDetailed(text);
                if (outcome.ok) {
                    parsed = outcome;
                } else {
                    const allowed = rubricSpec ? RUBRIC_VERDICTS : REVIEWER_VERDICTS;
                    if (finishKind === 'max-tokens') {
                        lastFailure = '返回的不是合法 JSON（输出被上限截断（思考 '
                            + `${reasoningChars} 字、正文 ${textChars} 字）`
                            + `${textChars === 0 ? '，思考占满了额度' : ''}）`;
                    } else if (finishKind === 'aborted') {
                        lastFailure = '返回的不是合法 JSON（被中止：输出中途停住，思考 '
                            + `${reasoningChars} 字、正文 ${textChars} 字）`;
                    } else {
                        lastFailure = describeParseFailure(outcome.failure, allowed);
                    }
                    lastRaw = text;
                    // ★ 降级时必须留原文：否则事后只看到「不是合法 JSON」，查不出模型到底回了什么。
                    logger?.warn?.(
                        `[dsh-goal-contract] 验收员（${route.provider}/${route.model}）第 ${attempt + 1} 次${lastFailure}`
                        + `（明细：${outcome.detail}；原文前 300 字）：`
                        + Array.from(String(text ?? '')).slice(0, 300).join('')
                        + `｜关键读数：${readings}`,
                    );
                    // ★ 2026-12-19（t8/F-G）：加额触发口径**只有两种**（不把一切解析失败都算截断）：
                    //   ① finishKind === 'max-tokens'（宿主明确说到上限；别名已在 collectStream 归一）；
                    //   ② 明确的 JSON 半截：解析器判 TRUNCATED、原文确实还有未闭合的 `{`，且错误是
                    //      JSON.parse 的 end-of-input（或解析器明确说「没有闭合（缺 }）」）。
                    //   其余普通非法 JSON / 形状不对 / 结论词不在白名单 ⇒ 仍按原次数与 2048 重试、不加额。
                    let unclosedBraceDepth = 0;
                    for (const ch of String(text ?? '')) {
                        if (ch === '{') unclosedBraceDepth += 1;
                        else if (ch === '}') unclosedBraceDepth -= 1;
                    }
                    const detailText = String(outcome.detail ?? '');
                    const explicitHalfJson = outcome.failure === REVIEW_PARSE_FAILURES.TRUNCATED
                        && unclosedBraceDepth > 0
                        && (/end of (?:JSON )?input/iu.test(detailText) || detailText.includes('没有闭合'));
                    const truncated = finishKind === 'max-tokens' || explicitHalfJson;
                    if (truncated) {
                        attemptMaxTokens = Math.min(
                            REVIEWER_MAX_TOKENS_BOOSTED,
                            Math.max(REVIEWER_MAX_TOKENS, usedMaxTokens) * 2,
                        );
                    }
                }
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                lastFailure = `调用失败：${String(error?.message ?? error)}`;
                lastRaw = '';
                const elapsedMs = Date.now() - callStartedAt;
                lastReadings = `路线=${routeName}（${route.provider}/${route.model}）；第${attemptNo}次；`
                    + `耗时=${elapsedMs}ms；maxTokens=${usedMaxTokens}；finish=(抛出异常)；`
                    + `思考=0字；正文=0字；原文摘录上限=${REVIEW_RAW_EXCERPT_MAX}字`;
                logger?.warn?.(
                    `[dsh-goal-contract] 验收员（${route.provider}/${route.model}）${lastFailure}`
                    + `｜关键读数：${lastReadings}`,
                );
                // ★ t85：**抛异常也走重试 + 兜底**（原来这里是 break ⇒ 只调一次就放弃）。
                continue;
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
    }

    if (!parsed) {
        logger?.warn?.(
            `[dsh-goal-contract] 验收员${triedFallback ? '（主路线与兜底路线都试过）' : ''}没能给出有效结论：`
            + `${lastFailure || '未知原因'}（照常记账，但标注未评审）`
            + `${lastReadings === '' ? '' : `｜关键读数：${lastReadings}`}`,
        );
        return degraded(
            degradedReviewReason({ triedFallback, lastFailure, lastRaw, readings: lastReadings }),
            lastRoute,
        );
    }

    logger?.info?.(
        `[dsh-goal-contract] 里程碑验收员完成：verdict=${parsed.verdict}（${lastRoute.provider}/${lastRoute.model}`
        + `${usedFallback ? '，兜底路线' : ''}）`
        + `${parsed.reason ? ` · ${parsed.reason}` : ''}`,
    );
    // ★ v5（冻结 rubric 那一路）：结论词统一成老口径的三档（fail → insufficient），
    //   并且**把 rubric 序号写进 reason** —— 拒绝必须带序号（带不出就是不可执行）。
    const finalVerdict = rubricSpec && parsed.verdict === 'fail' ? 'insufficient' : parsed.verdict;
    const finalReason = rubricSpec
        ? markRubricReason(Array.isArray(parsed.failed) ? parsed.failed : [], parsed.reason)
        : parsed.reason;
    return {
        verdict: finalVerdict,
        reason: finalReason,
        degraded: false,
        model: lastRoute.model,
        provider: lastRoute.provider,
    };
}

/* ══════════════════════════════════════════════════════════════════════════
 * v5 判定协议（施工总纲 §1.6 / §1.7）：判据在**声明时冻结**，评审只读这一份
 * ══════════════════════════════════════════════════════════════════════════
 *
 * ── 它解决什么 ──
 * 0.4.0 的判定是「**判据现场生成**」：验收员拿着模型临时交上来的证据，
 * 自己决定「这算不算证明」。于是同一条验收每次判的门槛都可能不一样，
 * 补证次数也只能靠「连续被拒几次」这种间接信号去数。
 *
 * 0.5.0 把判据**在声明时冻结**（G-2）：
 *   验收条目 = claim（一句人话）+ checks（机器判据）+ judge（谁判）+ rubric（冻结清单）
 *   · machine —— 跑 checks；**全过即完成**，不调模型；
 *   · model   —— 先跑 checks（必须全过），再让评审**只**判冻结的 rubric 每一条；
 *   · human   —— 跑完 checks 直接挂起等用户拍板，**不消耗补证次数**。
 *
 * ── 三条硬规矩（G-3 / G-4 / G-5）──
 *   ① 拒绝必须带 **check id** 或 **rubric 序号**；带不出 = 不可执行 = 不计补证次数；
 *   ② 同一 check 连续失败 2 次 ⇒ 自动升级 needs-human（挂起等用户）；
 *   ③ 未评审 / 评审不可用 / 评审返回非法 JSON ⇒ **机器判据优先**：
 *      checks 全过就记完成并标「未评审」，**不阻塞、不记欠账**；拒绝**不生成欠账**。
 *
 * ★ 本节除了那一次**可选**的模型评审，其余全是**确定性规则**（不调模型、不读盘、
 *   不改入参）—— 同一个输入两次跑出同一个结论。
 */

/** 判定结果的四档（§1.6）：完成 / 不通过 / 要人定 / 未评审。 */
export const JUDGE_OUTCOMES = Object.freeze(['pass', 'fail', 'needs-human', 'unreviewed']);

/** 同一 check 连续失败几次 ⇒ 自动升级 needs-human（G-4）。 */
export const CHECK_FAILURE_ESCALATE_AFTER = 2;

/** 拒绝理由里的 check id 标记（账本只存 reason 原文 ⇒ 标记必须写在 reason 里）。 */
const CHECK_MARK_RE = /【check\s+([^\]】]+)】/u;

/** 拒绝理由里的 rubric 序号标记。 */
const RUBRIC_MARK_RE = /【rubric\s+([^\]】]+)】/u;

/** 插件自己写的记账类记录（**不打断**「连续失败」的连击）。 */
const BOOKKEEPING_ENTRY_KINDS = new Set(['deviation', 'action', 'route', 'capture-sample', 'phase']);

/**
 * 给一条拒绝理由打上 check id 标记（机器可读）。
 *
 * ★ 为什么标记写在 reason 里：账本的 accept 载荷是**白名单**（多一个字段就被丢掉），
 *   而 reason 是**原文**、一字不落地存着 ⇒ 标记跟着它走，读侧随时能解析回来。
 *
 * @param {string} checkId 失败的那条 check 的 id。
 * @param {string} text 人话理由。
 * @returns {string}
 */
export function markCheckReason(checkId, text) {
    const id = String(checkId ?? '').trim();
    if (id === '') return String(text ?? '');
    return `【check ${id}】${String(text ?? '')}`;
}

/**
 * 从一条拒绝理由里取出 check id（没有标记就返回空串）。
 * @param {string} reason 拒绝理由原文。
 * @returns {string}
 */
export function checkIdOfReason(reason) {
    const hit = CHECK_MARK_RE.exec(String(reason ?? ''));
    return hit ? String(hit[1] ?? '').trim() : '';
}

/**
 * 给一条拒绝理由打上 rubric 序号标记。
 * @param {number[]} numbers 没通过的那几条 rubric 的序号（1 起）。
 * @param {string} text 人话理由。
 * @returns {string}
 */
export function markRubricReason(numbers, text) {
    const list = (Array.isArray(numbers) ? numbers : [])
        .map((one) => Number(one))
        .filter((one) => Number.isFinite(one) && one > 0);
    if (list.length === 0) return String(text ?? '');
    return `【rubric ${list.join(',')}】${String(text ?? '')}`;
}

/**
 * 从一条拒绝理由里取出 rubric 序号（带不出就是空数组 = 不可执行）。
 * @param {string} reason 拒绝理由原文。
 * @returns {number[]}
 */
export function rubricNumbersOfReason(reason) {
    const hit = RUBRIC_MARK_RE.exec(String(reason ?? ''));
    if (!hit) return [];
    return String(hit[1] ?? '')
        .split(',')
        .map((one) => Number(one.trim()))
        .filter((one) => Number.isFinite(one) && one > 0);
}

/**
 * 从一段拒绝理由里找出「第几条 rubric 没通过」（**兜底口径**）。
 *
 * ★ 先看标记（`【rubric 2,3】`）；没有标记就找「第 N 条」这种写法 ——
 *   模型与评审实现都可能出现这种说法，认得出来才谈得上「拒绝带得出编号」。
 *
 * @param {string} text 拒绝理由原文。
 * @returns {number[]}
 */
export function rubricNumbersFromText(text) {
    const marked = rubricNumbersOfReason(text);
    if (marked.length > 0) return marked;
    const out = [];
    const re = /第\s*([0-9]+)\s*条/gu;
    let hit = re.exec(String(text ?? ''));
    while (hit !== null) {
        const num = Number(hit[1]);
        if (Number.isFinite(num) && num > 0 && !out.includes(num)) out.push(num);
        hit = re.exec(String(text ?? ''));
    }
    return out;
}

/**
 * 解析一条 check 的 `cwd`（§1.6 的 cwd 安全口径 —— **收窄**，不是放宽）。
 *
 * ★ cwd 只能落在**会话工作区内**：
 *   绝对路径、`..` 逃逸、落在工作区之外 ⇒ 一律拒（错误文案说清「只能在工作区内」）。
 *
 * @param {string} cwd 声明的 cwd（相对路径）。
 * @param {string} workspaceRoot 会话工作区根（绝对路径）。
 * @returns {{ok: boolean, cwd: string, reason: string}}
 */
export function resolveCheckCwd(cwd, workspaceRoot = '') {
    const text = typeof cwd === 'string' ? cwd.trim() : '';
    const root = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
    if (text === '') return { ok: true, cwd: root, reason: '' };
    if (isAbsolutePath(text)) {
        return {
            ok: false,
            cwd: '',
            reason: `cwd 只能是会话工作区内的相对路径（现在拿到的是绝对路径「${text}」）`,
        };
    }
    const normalized = text.replace(/\\/g, '/').replace(/^\.\//u, '');
    if (normalized.split('/').includes('..')) {
        return { ok: false, cwd: '', reason: `cwd 不能用 .. 逃出工作区（现在拿到的是「${text}」）` };
    }
    if (root === '') {
        return {
            ok: false,
            cwd: '',
            reason: '取不到会话工作区根，没法确认 cwd 在工作区内 —— 请去掉 cwd，或改成工作区内的相对路径',
        };
    }
    const base = nodePath.resolve(root);
    const full = nodePath.resolve(base, normalized);
    const rel = nodePath.relative(base, full);
    if (rel.startsWith('..') || nodePath.isAbsolute(rel)) {
        return {
            ok: false,
            cwd: '',
            reason: `cwd「${text}」不在会话工作区（${root}）内 —— cwd 只能落在工作区里`,
        };
    }
    return { ok: true, cwd: full, reason: '' };
}

/** 认得出的脚本解释器（P8：脚本类证据靠它识别）。 */
const SCRIPT_RUNNERS = new Set(['node', 'node.exe', 'python', 'python3', 'py', 'bash', 'sh', 'pwsh', 'powershell']);

/** 脚本文件的后缀。 */
const SCRIPT_EXT_RE = /\.(?:mjs|cjs|js|py|sh|ps1|bat|cmd)$/iu;

/**
 * 这条命令是不是「**跑一个脚本文件**」（P8 ②④）。
 *
 * ★ 为什么要单独认出来：脚本类证据的**脚本内部**可以随便写（管道、多条命令、
 *   退出码判断）—— 黑名单只该管**直接命令**那一条命令行，不该管脚本文件里的话。
 *
 * @param {string} command 命令原文。
 * @returns {{runner: string, script: string, args: string}|null} 不是脚本调用就返回 null。
 */
export function scriptInvocationOf(command) {
    const text = String(command ?? '').trim();
    if (text === '') return null;
    const hit = /^([A-Za-z0-9_.\-]+)\s+(?:"([^"]+)"|'([^']+)'|([^\s]+))(?:\s+([\s\S]*))?$/u.exec(text);
    if (!hit) return null;
    const runner = String(hit[1] ?? '').toLowerCase();
    if (!SCRIPT_RUNNERS.has(runner)) return null;
    const script = String(hit[2] ?? hit[3] ?? hit[4] ?? '').trim();
    if (!SCRIPT_EXT_RE.test(script)) return null;
    return { runner, script, args: String(hit[5] ?? '').trim() };
}

/**
 * 解析一条 check 的 `path`（**与 cwd 同一口径**的限界：只能在会话工作区内）。
 *
 * ★ 为什么与 cwd 同一口径（F6）：cwd 是「在哪个目录里跑命令」，path 是「读哪个文件」——
 *   两者都是「让宿主去碰一个地方」，口径必须一样（一个限死一个不限 = 留了一条绕路）。
 *
 * @param {string} target 声明的 path（相对路径）。
 * @param {string} workspaceRoot 会话工作区根（绝对路径）。
 * @returns {{ok: boolean, path: string, reason: string}}
 */
export function resolveCheckPath(target, workspaceRoot = '') {
    const text = typeof target === 'string' ? target.trim() : '';
    const root = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : '';
    if (text === '') {
        return { ok: false, path: '', reason: '这条 check 是 file，但没写 path（要查哪个文件）' };
    }
    if (isAbsolutePath(text)) {
        return {
            ok: false,
            path: '',
            reason: `path 只能是会话工作区内的相对路径（现在拿到的是绝对路径「${text}」）`,
        };
    }
    const normalized = text.replace(/\\/g, '/').replace(/^\.\//u, '');
    if (normalized.split('/').includes('..')) {
        return { ok: false, path: '', reason: `path 不能用 .. 逃出工作区（现在拿到的是「${text}」）` };
    }
    if (root === '') {
        return {
            ok: false,
            path: '',
            reason: '取不到会话工作区根，没法确认 path 在工作区内 —— 请去掉 path 或改成工作区内的相对路径',
        };
    }
    const base = nodePath.resolve(root);
    const full = nodePath.resolve(base, normalized);
    const rel = nodePath.relative(base, full);
    if (rel.startsWith('..') || nodePath.isAbsolute(rel)) {
        return {
            ok: false,
            path: '',
            reason: `path「${text}」不在会话工作区（${root}）内 —— path 只能落在工作区里`,
        };
    }
    return { ok: true, path: full, reason: '' };
}

/**
 * 按 `expect` 判一次检查的结果（`exit` / `contains` / `absent`）。
 *
 * ★ `absent` 是 P8 ③：「证明某句**不存在**」以前一律算失败，现在它是**一等公民**。
 * ★★ F7②：`contains` / `absent` **不是数组** ⇒ 直接判失败并说清「必须是字符串数组」
 *   （以前是「当成没这条判据」—— 静默忽略 = 把一条非法判据当成通过）。
 *
 * @param {{expect?: any, exitCode?: number, output?: string}} input
 * @returns {{passed: boolean, reason: string}}
 */
function checkExpect({ expect = {}, exitCode = -1, output = '' } = {}) {
    for (const key of ['contains', 'absent']) {
        const value = expect?.[key];
        if (value === undefined || value === null) continue;
        if (!Array.isArray(value)) {
            return {
                passed: false,
                reason: `expect.${key} 必须是字符串数组（现在拿到的是「${typeof value === 'object' ? JSON.stringify(value) : String(value)}」）`,
            };
        }
    }
    const wantExit = Number.isFinite(Number(expect?.exit)) ? Number(expect.exit) : 0;
    if (exitCode !== wantExit) {
        return { passed: false, reason: `退出码 ${exitCode}（期望 ${wantExit}）` };
    }
    const text = String(output ?? '');
    const contains = Array.isArray(expect?.contains) ? expect.contains : [];
    for (const one of contains) {
        if (!text.includes(String(one))) {
            return { passed: false, reason: `输出里没有「${String(one)}」` };
        }
    }
    const absent = Array.isArray(expect?.absent) ? expect.absent : [];
    for (const one of absent) {
        if (text.includes(String(one))) {
            return { passed: false, reason: `输出里出现了不该有的「${String(one)}」` };
        }
    }
    return { passed: true, reason: '' };
}

/**
 * 跑**一条** check（§1.1 的三种形态：command / file / record）。
 *
 * ★ 每条 check **独立跑、独立判**（§1.7：一条 check 不许证明整条里程碑）。
 *
 * @param {any} check 声明时冻结的一条 check。
 * @param {{runCommand?: Function, readFile?: Function, recordText?: Function, workspaceRoot?: string}} deps
 * @returns {Promise<{id: string, kind: string, passed: boolean, reason: string,
 *                    exitCode: number, output: string, env: boolean, cwd: string}>}
 */
export async function runContractCheck(check, deps = {}) {
    const source = check && typeof check === 'object' && !Array.isArray(check) ? check : {};
    const id = String(source.id ?? '').trim() || 'c1';
    const kind = String(source.kind ?? '').trim();
    const expect = source.expect && typeof source.expect === 'object' && !Array.isArray(source.expect)
        ? source.expect : {};
    const base = { id, kind, passed: false, reason: '', exitCode: -1, output: '', env: false, cwd: '' };

    if (kind === 'command') {
        const command = String(source.command ?? '');
        const cwdInfo = resolveCheckCwd(source.cwd, deps.workspaceRoot ?? '');
        if (!cwdInfo.ok) return { ...base, reason: cwdInfo.reason };
        const run = typeof deps.runCommand === 'function'
            ? await deps.runCommand(command, cwdInfo.cwd)
            : { exitCode: -1, output: '没有可用的命令执行器', envFailed: true };
        const output = String(run?.output ?? '');
        const exitCode = Number.isFinite(Number(run?.exitCode)) ? Number(run.exitCode) : -1;
        const env = run?.envFailed === true || run?.failureKind === 'env';
        const verdict = checkExpect({ expect, exitCode, output });
        return {
            ...base,
            passed: verdict.passed,
            reason: verdict.reason,
            exitCode,
            output,
            env,
            cwd: cwdInfo.cwd,
        };
    }

    if (kind === 'file') {
        const target = String(source.path ?? '').trim();
        if (target === '') return { ...base, reason: '这条 check 是 file，但没写 path（要查哪个文件）' };
        const root = String(deps.workspaceRoot ?? '');
        // ★★ F6：path 与 cwd 同一口径 —— 绝对路径 / `..` 逃逸 / 落在工作区外 ⇒ 一律拒。
        const resolved = resolveCheckPath(target, root);
        if (!resolved.ok) return { ...base, reason: resolved.reason };
        let text = null;
        try {
            text = typeof deps.readFile === 'function'
                ? deps.readFile(resolved.path)
                : fs.readFileSync(resolved.path, 'utf8');
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            text = null;
        }
        // ★★ F7③：`expect.exists` —— file 类 check 的「文件在 / 不在」语义。
        //   不给 = 默认必须存在（老口径）；exists:false = 证明「这个文件已经不在了」。
        const wantExists = expect.exists === undefined ? true : expect.exists === true;
        if (text === null || text === undefined) {
            if (!wantExists) {
                // ★ 文件确实不在 ⇒ 这条判据成立（「已经删干净了」）。
                return { ...base, passed: true, reason: '', exitCode: 0 };
            }
            return { ...base, reason: `文件读不到：${target}` };
        }
        if (!wantExists) {
            return { ...base, passed: false, reason: `文件还在（期望它不存在）：${target}`, exitCode: 0 };
        }
        // ★ absent / contains 只对**已存在**的文件生效（内容级断言）。
        const verdict = checkExpect({ expect, exitCode: 0, output: String(text) });
        return { ...base, passed: verdict.passed, reason: verdict.reason, exitCode: 0 };
    }

    if (kind === 'record') {
        const text = typeof deps.recordText === 'function' ? String(deps.recordText() ?? '') : '';
        const verdict = checkExpect({ expect, exitCode: 0, output: text });
        return { ...base, passed: verdict.passed, reason: verdict.reason, exitCode: 0 };
    }

    return { ...base, reason: `这条 check 的 kind 认不出来（${kind || '(空)'}）—— 只能是 command / file / record` };
}

/**
 * 跑一组 checks（**逐条独立**，一条挂了不影响后面几条继续跑）。
 *
 * @param {any[]} checks 声明时冻结的 checks。
 * @param {any} deps 同 {@link runContractCheck}。
 * @returns {Promise<Array<object>>}
 */
export async function runContractChecks(checks, deps = {}) {
    const list = Array.isArray(checks) ? checks : [];
    const results = [];
    for (const one of list) {
        results.push(await runContractCheck(one, deps));
    }
    return results;
}

/**
 * 数「**同一个 check** 连续失败了几次」（G-4 的判据）。
 *
 * ★★ F4（计数口径）：连击**只**被「**人介入**」打断 —— declare / amend / complete /
 *   pause（等你拍板）/ 同一条验收条目被人勾上或撤销（byUser 也算）。
 *   ★ **别的验收条目的 accept / reject 不算打断**（那是「另一条的事」，
 *     不该把这一条的连击清零）；别的 check 的失败也不算打断（各算各的）。
 *   ★ 插件自己的记账类记录（action / route / capture-sample / phase / owe / deviation）
 *     **不打断**（与账本 countRejections 同一族口径）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {{acceptanceId?: string, checkId?: string}} input
 * @returns {number}
 */
export function countCheckFailures(entries, { acceptanceId = '', checkId = '' } = {}) {
    const wanted = String(checkId ?? '').trim();
    if (wanted === '') return 0;
    const wantedAcceptance = String(acceptanceId ?? '').trim();
    const list = Array.isArray(entries) ? entries : [];
    let count = 0;
    for (let index = list.length - 1; index >= 0; index -= 1) {
        const entry = list[index];
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        if (kind === 'reject') {
            const entryCheck = checkIdOfReason(entry.reason);
            // ★ 别的 check 的失败：不打断、不计（各算各的）。
            if (entryCheck !== wanted) continue;
            const acc = String(entry.accept?.acceptance ?? '').trim();
            // ★ 别的验收条目的失败：不打断、不计。
            if (wantedAcceptance !== '' && acc !== '' && acc !== wantedAcceptance) continue;
            count += 1;
            continue;
        }
        if (BOOKKEEPING_ENTRY_KINDS.has(kind)) continue;
        if (kind === 'pause' || kind === 'declare' || kind === 'amend' || kind === 'complete') {
            // ★ 人介入（改了契约 / 收了尾 / 让你拍板）⇒ 连击重新计数。
            break;
        }
        if (kind === 'accept') {
            const acc = String(entry.accept?.acceptance ?? '').trim();
            const mid = String(entry.accept?.milestone ?? '').trim();
            const same = wantedAcceptance !== '' && (acc === wantedAcceptance || mid === wantedAcceptance);
            // ★ 同一条被人动过（勾上 / 撤销 / 用户当面确认）⇒ 重新计数；
            //   **别的验收条目**的 accept ⇒ 不打断。
            if (same) break;
            continue;
        }
        // 其它 kind（ owe / deviation / …）：不打断。
    }
    return count;
}

/**
 * 评审员的人格提示词（**冻结 rubric 专用**）。
 *
 * ★ 与 0.4.0 的验收员提示词**分开**：那一位判「证据够不够证明这条结论」，
 *   这一位判「**冻结的每一条判据**有没有被支持」—— 后者必须给出**序号**。
 */
const RUBRIC_REVIEW_SYSTEM = [
    '你是「验收判据评审员」。有人提交了机器检查的结果和/或证据，你要回答的是：',
    '**声明时冻结的每一条判据**，有没有被这份材料支持。',
    '',
    '硬规矩（写死，不许商量）：',
    '- **只判给你的那几条判据**：不许新增判据、不许改写判据、不许把几条并成一条；',
    '- 每条判据单独给「过 / 不过」，序号必须来自给你的清单（**从 1 起**）；',
    '- 有机器检查时：按机器检查结果 + 提交的证据一起判；没有机器检查时：按提交的证据逐条判（**证据不支持某一条照样判不过，并点名是第几条**）；连机器检查和提交的证据都没有时，才只能判「不过」并点名缺的是哪几条；',
    '- 判据本身就是主观描述、机器判不出真伪 → needs-human；',
    '- 有材料时同样按标准判：差一条可观察读数（证据不足 / 证据不支持某一条） → fail，并在 failed 里点名**是第几条**；',
    '- 全部都有支持 → pass。',
    '',
    '一致性规则（同一验收条目的历次评审必须前后一致、不许无故改口）：',
    '- 上一次已经判「过」的判据：如果没有新证据 / 材料变化，不得无故改判不过；',
    '- 上一次判「不过」的判据：本次提交的新证据如果直接回应了它，应当改判为「过」；',
    '- 必须逐条判断，给出不过的序号（failed）；只允许引用冻结判据清单里的序号，不得新增、改写或合并判据。',
    '',
    '只回一段 JSON，不要任何别的文字、不要代码块围栏：',
    '{"verdict":"pass|fail|needs-human","failed":[1,3],"reason":"不超过 40 字"}',
].join('\n');

/** ★★★ t36：喂给评审员的历史最多取最近几轮（同一验收条目的 reject 结论）。 */
export const RUBRIC_REVIEW_HISTORY_LIMIT = 3;
/** ★★★ t36：历史里「当时的证据（记录里存的那份）」最多保留多少字符（当前这次提交的证据原文不截断）。 */
export const RUBRIC_HISTORY_EVIDENCE_MAX = 240;

/**
 * ★★★ t36：从账本 history 里取出**同一验收条目最近几轮的 reject 结论**（给评审员看，钉住跨次一致性）。
 *
 * ★ 只复用已有记录、不造第二份真相：
 *   - 序号：**目前 reject 记录里没有结构化 `failedRubric` 字段**（写入侧只在 `reason` 里打
 *     `【rubric 2,3】` 标记）⇒ 实际只能从 `reason` 解析（`rubricNumbersFromText` 同一把尺）。
 *     代码里仍对 `entry.failedRubric` / `entry.accept.failedRubric` 做优先读取 —— 仅作将来若记录带了
 *     结构化字段时的前向兼容；现在的记录走不到那一支。
 *   - 理由：`entry.reason` 原文（含标记）；
 *   - 当时的证据（记录里存的那份）：`entry.accept.evidence` —— 新记录写入时优先记「本次提交的证据原文」；
 *     旧记录（t36 之前）这个字段存的是当时的 `checkSummary || claim`，不是提交的证据原文（历史文案不称它为「提交的证据」）。
 *   - 首轮（无历史 / 没有同条目的 reject）⇒ 返回空数组（不伪造）。
 *
 * @param {any[]} history 账本条目（按时间正序）。
 * @param {{ acceptanceId?: string, limit?: number }} [options]
 * @returns {{ failedRubric: number[], reason: string, evidenceSummary: string, at: number }[]} 按时间正序、最多 limit 条
 */
export function rubricReviewHistoryOf(history, { acceptanceId = '', limit = RUBRIC_REVIEW_HISTORY_LIMIT } = {}) {
    const list = Array.isArray(history) ? history : [];
    const id = String(acceptanceId ?? '').trim();
    if (id === '') return [];
    const matched = [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (String(entry.kind ?? '').trim() !== 'reject') continue;
        const acc = String(entry.accept?.acceptance ?? '').trim();
        const mid = String(entry.accept?.milestone ?? '').trim();
        if (acc !== id && mid !== id) continue;
        const rawReason = String(entry.reason ?? '').trim();
        if (rawReason === '') continue;
        const structured = Array.isArray(entry.failedRubric)
            ? entry.failedRubric
            : (Array.isArray(entry.accept?.failedRubric) ? entry.accept.failedRubric : null);
        const failedRubric = Array.isArray(structured)
            ? structured.map((one) => Number(one)).filter((one) => Number.isFinite(one) && one > 0)
            : rubricNumbersFromText(rawReason);
        const evidenceRaw = String(entry.accept?.evidence ?? entry.evidence ?? '').trim();
        const evidenceSummary = evidenceRaw.length > RUBRIC_HISTORY_EVIDENCE_MAX
            ? `${evidenceRaw.slice(0, RUBRIC_HISTORY_EVIDENCE_MAX)}…`
            : evidenceRaw;
        matched.push({
            failedRubric,
            reason: rawReason,
            evidenceSummary,
            at: Number(entry.at ?? 0) || 0,
        });
    }
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0
        ? Math.floor(Number(limit))
        : RUBRIC_REVIEW_HISTORY_LIMIT;
    return matched.slice(-max);
}

/**
 * 评审员要看的材料（**只给冻结的 rubric**，一条不多）—— ★★★ t36 起还包含：
 *   · 调用方本次提交的 `submittedEvidence` 原文（goal_milestone accept 的 evidence；缺省时用契约里那条的 evidence）；
 *   · `reviewHistory`：同一验收条目最近几轮 reject 结论（failedRubric 序号 + 当时的理由 + 当时的证据（记录里存的那份））。
 *     首轮没有历史就**不输出这一节**（不伪造）。
 *
 * @param {{claim?: string, rubric?: string[], checkSummary?: string, output?: string,
 *          submittedEvidence?: string, reviewHistory?: {failedRubric?: number[], reason?: string, evidenceSummary?: string}[]}} input
 * @returns {string}
 */
export function buildRubricReviewPrompt({
    claim = '',
    rubric = [],
    checkSummary = '',
    output = '',
    submittedEvidence = '',
    reviewHistory = [],
} = {}) {
    const list = (Array.isArray(rubric) ? rubric : [])
        .filter((one) => typeof one === 'string' && one.trim() !== '');
    const lines = list.map((one, index) => `${index + 1}. ${one}`);
    const submitted = String(submittedEvidence ?? '').trim();
    const history = Array.isArray(reviewHistory)
        ? reviewHistory.filter((one) => one && typeof one === 'object')
        : [];
    const parts = [
        `这条验收要证明的是：${String(claim ?? '')}`,
        '',
        '判据（**声明时冻结，就只有下面这几条；不许新增、不许改写、不许合并**）：',
        ...(lines.length > 0 ? lines : ['（这条验收没有冻结判据）']),
        '',
        '机器检查的结果：',
        String(checkSummary ?? '').trim() === '' ? '(无)' : String(checkSummary),
        '',
        '机器检查的真实输出：',
        String(output ?? '').trim() === '' ? '(无输出)' : String(output),
        '',
        '提交的证据（调用方这次随验收提交的 evidence 原文；没有提交就是「未提交证据」）：',
        submitted === '' ? '(未提交证据)' : submitted,
    ];
    if (history.length > 0) {
        parts.push(
            '',
            '前几次评审记录（同一验收条目的最近几轮结论，只作跨次一致性参考；**按时间从早到晚**，最后一条是最近一次；不存在的轮次不要编造）：',
        );
        history.forEach((one, index) => {
            const nums = Array.isArray(one.failedRubric)
                ? one.failedRubric.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
                : [];
            const reasonText = String(one.reason ?? '').trim();
            const evidenceText = String(one.evidenceSummary ?? one.evidence ?? '').trim();
            parts.push(
                `- 记录 ${index + 1}（${index === history.length - 1 ? '最近一次' : '更早一轮'}）：`
                + `判「不过」的判据序号：${nums.length > 0 ? `[${nums.join(', ')}]` : '（该轮未记录可解析的序号）'}；`
                + `当时的理由：${reasonText === '' ? '（未给理由）' : reasonText}；`
                + `当时的证据（记录里存的那份；新记录为提交的证据原文，旧记录可能为当时的检查摘要/验收文字）：${evidenceText === '' ? '（无）' : evidenceText}`,
            );
        });
    }
    parts.push(
        '',
        '一致性规则（必须遵守，同一验收条目的历次评审要前后一致）：',
        '- 上一次已经判「过」的判据：如果没有新证据 / 材料变化，不得无故改判不过；',
        '- 上一次判「不过」的判据：本次提交的新证据如果直接回应了它，应当改判为「过」；',
        '- 必须逐条判断，给出不过的序号（failed）；只允许引用上面冻结判据清单里的序号（从 1 起），不得新增、改写或合并判据。',
        '',
        '请**逐条**判断上面每一条判据有没有被上面的材料支持：',
        '- 有机器检查时：按机器检查结果 + 提交的证据一起判；没有机器检查时：按提交的证据逐条判（**证据不支持某一条照样判不过，并点名是第几条**）；连机器检查和提交的证据都没有时，才只能判「不过」并点名缺的是哪几条；',
        '- 全部支持 → "verdict":"pass"；',
        '- 有任何一条不被支持 → "verdict":"fail"，并在 "failed" 里给出**那些判据的序号**（从 1 起）；',
        '- 判据本身就是主观描述、机器判不出真伪 → "verdict":"needs-human"。',
        '',
        '★ "failed" 里的序号**必须**是上面判据清单里的编号；',
        '  给不出序号 = 你的结论不可执行（宿主会当它没跑成，按「不可执行」处理）。',
        '',
        '只回一段 JSON：',
        '{"verdict":"pass|fail|needs-human","failed":[1,3],"reason":"不超过 40 字"}',
    );
    return parts.join('\n');
}

/** 冻结 rubric 评审员的结论词白名单（**只认三种**）。 */
export const RUBRIC_VERDICTS = Object.freeze(['pass', 'fail', 'needs-human']);

/**
 * 解析冻结 rubric 的评审结论（**带失败原因**：解析不出来时说得清是哪一种坏法）。
 *
 * ★ `insufficient` 也认（模型沿用老词汇）⇒ 归到 fail。
 * ★ 大小写口径与 reviewer 解析器**统一**（`Pass` 与 `pass` 同义）。
 *
 * @param {string} text 模型原文。
 * @returns {{ok: true, verdict: string, failed: number[], reason: string}
 *          |{ok: false, failure: string, detail: string}}
 */
export function parseRubricVerdictDetailed(text) {
    const extracted = extractVerdictObject(text);
    if (!extracted.ok) return extracted;
    const value = extracted.value;
    const rawVerdict = typeof value.verdict === 'string' ? value.verdict.trim() : '';
    if (rawVerdict === '') {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.SHAPE,
            detail: 'JSON 里没有 verdict 字段',
        };
    }
    let verdict = rawVerdict.toLowerCase();
    if (verdict === 'insufficient') verdict = 'fail';
    if (!RUBRIC_VERDICTS.includes(verdict)) {
        return {
            ok: false,
            failure: REVIEW_PARSE_FAILURES.VERDICT,
            detail: `verdict=${rawVerdict}`,
        };
    }
    const failed = Array.isArray(value.failed)
        ? value.failed.map((one) => Number(one)).filter((one) => Number.isFinite(one) && one > 0)
        : [];
    return {
        ok: true,
        verdict,
        failed,
        reason: typeof value.reason === 'string' ? value.reason.trim() : '',
    };
}

/**
 * 解析冻结 rubric 的评审结论（**只认三种**：pass / fail / needs-human）。
 *
 * ★ `insufficient` 也认（模型沿用老词汇）⇒ 归到 fail。
 *
 * @param {string} text 模型原文。
 * @returns {{verdict: string, failed: number[], reason: string}|null} 解析不出来返回 null。
 */
export function parseRubricVerdict(text) {
    const outcome = parseRubricVerdictDetailed(text);
    if (!outcome.ok) return null;
    return { verdict: outcome.verdict, failed: outcome.failed, reason: outcome.reason };
}

/**
 * 从契约里读出「本次要按冻结 rubric 评审」的说明。
 *
 * ★ 传输方式：契约**副本**上多带一个 `reviewRubric` 字段（调用方临时加的，
 *   不落账本、不改契约）—— 评审入口只认 `milestone / evidence / exitCode /
 *   output / contract / sessionId` 这几个通道，rubric 只能搭 contract 过来。
 *
 * @param {any} contract 契约（可以是副本）。
 * @returns {{id: string, claim: string, rubric: string[]}|null}
 */
export function readReviewRubricSpec(contract) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return null;
    const spec = contract.reviewRubric;
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    const rubric = (Array.isArray(spec.rubric) ? spec.rubric : [])
        .filter((one) => typeof one === 'string' && one.trim() !== '');
    if (rubric.length === 0) return null;
    return {
        id: String(spec.id ?? '').trim(),
        claim: typeof spec.claim === 'string' ? spec.claim : '',
        rubric,
    };
}

/**
 * ★★★ v5 判定协议的主流程（§1.6）。
 *
 * 判定顺序（**顺序本身就是判据**）：
 *   ① 跑 checks（model 档也必须先跑 —— §1.6「先跑 checks（必须全过）」）；
 *   ② 有 check 没过 ⇒ 不通过（带 check id）；同一 check 连续失败 2 次 ⇒ 升级 needs-human；
 *   ③ 全过 ⇒ 看 judge：
 *      machine ⇒ **直接完成，不调模型**；
 *      human   ⇒ 挂起等用户拍板（不消耗补证次数）；
 *      model   ⇒ 让评审**只**判冻结的 rubric；
 *   ④ 评审不可用 / 返回非法 JSON ⇒ **机器判据优先**：记完成并标「未评审」
 *      （**不阻塞、不记欠账**）。
 *
 * @param {{acceptance?: any, deps?: any, history?: any[]}} input
 * @returns {Promise<{outcome: string, done: boolean, reason: string, checkResults: any[],
 *                    failedCheckId: string, failedRubric: number[], countsAsAttempt: boolean,
 *                    unreviewed: boolean, escalated: boolean, output: string, exitCode: number}>}
 */
export async function judgeContractAcceptance({ acceptance = null, deps = {}, history = [] } = {}) {
    const entry = acceptance && typeof acceptance === 'object' && !Array.isArray(acceptance)
        ? acceptance : {};
    const claim = typeof entry.claim === 'string' ? entry.claim : '';
    // ★ id 口径：**投影里的叶子 id**（legacyId 优先）—— 账本里写的就是它，
    //   两边必须一致（不然「连续失败几次」数不准、面板也找不到落点）。
    const acceptanceId = String(entry.legacyId || entry.id || '').trim();
    const judge = CONTRACT_JUDGES.includes(String(entry.judge ?? '').trim())
        ? String(entry.judge).trim()
        : 'model';
    const checks = Array.isArray(entry.checks) ? entry.checks : [];
    const rubric = (Array.isArray(entry.rubric) && entry.rubric.length > 0
        ? entry.rubric.filter((one) => typeof one === 'string' && one.trim() !== '')
        : (claim.trim() === '' ? [] : [claim]));

    const base = {
        outcome: 'fail',
        done: false,
        reason: '',
        checkResults: [],
        failedCheckId: '',
        failedRubric: [],
        // ★ 这次拒绝**算不算**一次补证失败（默认不算：判不出来的不许消耗额度）。
        countsAsAttempt: false,
        unreviewed: false,
        escalated: false,
        output: '',
        exitCode: -1,
        judge,
        rubric,
        acceptanceId,
        claim,
    };

    // ① 机器判据先跑。
    const checkResults = await runContractChecks(checks, deps);
    const failed = checkResults.filter((one) => one.passed !== true);
    if (failed.length > 0) {
        const first = failed[0];
        const streak = countCheckFailures(history, { acceptanceId, checkId: first.id });
        const escalated = streak + 1 >= CHECK_FAILURE_ESCALATE_AFTER;
        return {
            ...base,
            outcome: escalated ? 'needs-human' : 'fail',
            // ★★ F10：reason 里**不再点名 check id** —— 编号由 failedCheckId 带，
            //   由 markCheckReason 统一加一次（前缀重复出现「【check c1】check c1 …」是噪音）。
            reason: escalated
                ? `已经连续失败 ${streak + 1} 次 —— 自动升级为「等你拍板」，不再让你自己一遍遍试`
                : `没通过：${first.reason}`,
            checkResults,
            failedCheckId: first.id,
            // ★ check 失败**带得出 check id** ⇒ 算一次补证失败。
            countsAsAttempt: true,
            escalated,
            output: first.output,
            exitCode: first.exitCode,
        };
    }

    // ② machine：checks 全过即完成，**不调模型**。
    if (judge === 'machine') {
        if (checks.length === 0) {
            return {
                ...base,
                outcome: 'fail',
                reason: '这条验收声明为 machine 判定，但一条 check 都没有 —— 没有判据就不能判完成（改契约补上 checks）',
                checkResults,
                countsAsAttempt: false,
            };
        }
        return { ...base, outcome: 'pass', done: true, reason: 'checks 全过', checkResults };
    }

    // ③ human：挂起等用户拍板（**不消耗补证次数**）。
    if (judge === 'human') {
        return {
            ...base,
            outcome: 'needs-human',
            reason: '这条验收声明为 human 判定 —— 机器不代判，等用户拍板',
            checkResults,
            countsAsAttempt: false,
        };
    }

    // ④ model：只判**声明时冻结**的 rubric。
    if (rubric.length === 0) {
        return {
            ...base,
            outcome: 'fail',
            reason: '这条验收没有冻结判据（rubric 为空）—— 判不了，请改契约补上 rubric',
            checkResults,
            countsAsAttempt: false,
        };
    }
    const checkSummary = checkResults
        .map((one) => `${one.id}：${one.passed ? '过' : '不过'}${one.reason ? `（${one.reason}）` : ''}`)
        .join('；');
    const outputs = checkResults
        .map((one) => (one.output === '' ? '' : `[${one.id}] ${one.output}`))
        .filter((one) => one !== '')
        .join('\n');
    // ★★★ t36：交给评审员的**提交证据原文**（caller evidence 或契约里那条的 evidence；都由工具层透传过来）
    //   与**同一验收条目最近几轮的 reject 结论**（从账本 history 里取，不造第二份真相）。
    const submittedEvidence = typeof deps.submittedEvidence === 'string'
        ? deps.submittedEvidence.trim()
        : '';
    const rubricHistory = rubricReviewHistoryOf(history, { acceptanceId });
    const review = typeof deps.review === 'function'
        ? await deps.review({
            milestone: claim,
            evidence: checkSummary,
            exitCode: 0,
            output: outputs,
            // ★★★ t36：证据不再丢 + 历史可见 —— 评审链路把这两样带进评审材料（见 reviewMilestoneEvidence /
            //   buildRubricReviewPrompt）。review 的旧字段一字未改；下面两个是新增的可选字段。
            submittedEvidence,
            reviewHistory: rubricHistory,
            contract: {
                ...(deps.contract && typeof deps.contract === 'object' ? deps.contract : {}),
                reviewRubric: { id: acceptanceId, claim, rubric },
            },
            sessionId: typeof deps.sessionId === 'string' ? deps.sessionId : '',
        })
        : { verdict: 'unreviewed', reason: '没有评审入口', degraded: true };

    // ★ G-3：未评审 / 评审不可用 / 评审返回非法 JSON ⇒ **机器判据优先**。
    //   checks 全过就记完成并标「未评审」；**不阻塞、不记欠账**。
    if (review?.degraded === true || review?.verdict === 'disabled' || review?.verdict === 'unreviewed') {
        return {
            ...base,
            outcome: 'unreviewed',
            done: true,
            unreviewed: true,
            // ★★★ t191：**不许宣称跑了没跑的东西** ——
            //   这条**一条 check 都没有**（rubric-only：judge=model + 非迁移件的 rubric），
            //   写「checks 全过」是**假话**（压根没有 checks 可过）⇒ 回执只说「判据已过（未跑验收员）」。
            //   ★ 有 checks 的那一档才写「checks 全过」——那句话对它是事实。
            reason: (checks.length > 0
                ? `checks 全过，但评审没跑成（${review?.reason || '未知原因'}）`
                : `判据已过（未跑验收员：${review?.reason || '未知原因'}）`)
                + '—— 按「机器判据优先」记完成并标注未评审',
            checkResults,
            countsAsAttempt: false,
        };
    }
    if (review?.verdict === 'needs-human') {
        return {
            ...base,
            outcome: 'needs-human',
            reason: review?.reason || '评审说这条只能由人定',
            checkResults,
            countsAsAttempt: false,
        };
    }
    if (review?.verdict === 'insufficient' || review?.verdict === 'fail') {
        // ★ 序号有三个来源（按可靠度排）：评审结构化给的 `failed` → 理由里的标记 → 理由里的「第 N 条」。
        const fromField = Array.isArray(review?.failed)
            ? review.failed.map((one) => Number(one)).filter((one) => Number.isFinite(one) && one > 0)
            : [];
        const numbers = fromField.length > 0 ? fromField : rubricNumbersFromText(review?.reason);
        // ★ 拒绝必须带 rubric 序号；带不出 = 不可执行 = **不计补证次数**。
        const executable = numbers.length > 0;
        return {
            ...base,
            outcome: 'fail',
            // ★★ F10：编号由 failedRubric 带（markRubricReason 统一加一次），这里不重复写。
            reason: executable
                ? `没被证明：${review?.reason || '(没给理由)'}`
                : `评审说没通过，但**给不出 rubric 序号**（不可执行）：${review?.reason || '(没给理由)'}`,
            checkResults,
            failedRubric: numbers,
            countsAsAttempt: executable,
        };
    }
    return {
        ...base,
        outcome: 'pass',
        done: true,
        reason: review?.reason || 'rubric 全部通过',
        checkResults,
    };
}
