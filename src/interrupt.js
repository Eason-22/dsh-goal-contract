/**
 * 「强制打断」追踪器 —— 三个检测器的**纯逻辑**（工具连续失败 / 循环检测 / 文本重复）。
 *
 * ★ 这一份文件**只做判定**，不碰宿主、不碰 IO、不读任何全局状态：
 *   · record() —— 工具跑完之后调，登记一次工具调用；
 *   · judge()  —— 工具跑之前调，回答「这一次调用该不该拦」；
 *   · reset()  —— 命中后 / 清理时调，清空所有计数。
 *   真正的接线（把这一条调用拒掉、读宿主结果形状）在 src/index.js 里做。
 *
 * ★ 两个检测器（各自独立、各自可调，命中任一就拦）：
 *   ① toolFail —— 同一个工具**连续 N 次报同一个归一化错误**（默认 6）→ 再调它就拦；
 *      中间成功一次清零；换了一个错（归一化签名不同）旧链断掉、新错从 1 起算；
 *      报错正文为空 / 取不到 = 未知（不延续也不累计）；被拒绝 / 拦下的调用不算失败。
 *   ② loop     —— 「调用参数 + 结果」指纹连续没新东西（默认 3），或来回摆 A→B→A→B。
 *
 * ★ 循环检测的指纹**必须包含结果**（交接文档 2.3 第 1 条）：
 *   同一条命令跑两次但输出变了 = 有进展，**不许误报**。
 *
 * ★ 绝不抛错：畸形输入（args 是 null、resultText 是 undefined、config 缺字段）
 *   一律当「无信息」——不崩，也不影响另一个检测器。
 *
 * ★ 唯一依赖：src/activity.js 的 stableErrorSignature —— 「同一个错」的比较口径
 *   复用那一份归一化（时间 / 临时路径 / 数字等易变内容归一化后再哈希），**不另写一套**。
 *   activity.js 只依赖纯模块 idle-v2.js / injected-markers.js，不反向依赖本文件 ⇒ 不成环。
 *   签名与原文都只在内存里比一下，不落盘。
 */

import { stableErrorSignature } from './activity.js';

/** 工具连续失败的默认阈值（同一个工具连续报错几次就拦）。 */
export const DEFAULT_TOOL_FAIL_MAX = 6;

/** 循环检测的默认阈值（「调用参数 + 结果」连续几次没新东西就拦）。 */
export const DEFAULT_LOOP_MAX = 3;

/**
 * 易变字段：连续 ≥10 位的纯数字串（毫秒时间戳 / 随机 id 的量级）。
 *
 * ★ 比对前统一换成 `<num>`：每次调用都带一个**新时间戳**的同一个动作，
 *   仍然是「同一个动作」——不归一化就看不出它在原地打转。
 */
const VOLATILE_NUMBER_RE = /\d{10,}/g;

/**
 * 易变的**耗时**字段（`durationMs` / `elapsedMs` / `tookMs` 之类）：
 * 值不管几位数都换成 `<num>`。
 *
 * ★ 为什么单列这一条：`VOLATILE_NUMBER_RE` 只吃 ≥10 位数字（毫秒时间戳的量级），
 *   而真机的 `durationMs` 只有三位 —— 不单列它，耗时每次都不同，
 *   「结果相同」永远不成立，循环检测在真机上从不触发。
 * ★ 为什么按**键名**挑、而不是按位数一刀切：结果里「3 个文件 → 4 个文件」
 *   是**有进展**，只有**耗时**才是「没进展」——按位数一刀切会把两者混成一样（误报）。
 */
const VOLATILE_TIMING_RE = /((?:"|')?[\w]*(?:duration|elapsed|took)[\w]*(?:"|')?\s*[:=]\s*)\d+/gi;

/** 稳定序列化参数时的最大递归深度（防深对象打爆栈）。 */
const MAX_ARGS_DEPTH = 6;

/**
 * 字符串哈希（FNV-1a + djb2 各 32 位，拼成 64 位十六进制）。
 *
 * ★ 为什么存哈希而不是原文：**结果可能有几 MB**（一次 grep 全仓输出就能到几 MB），
 *   把它整段留在内存里，几十次调用就把这一回合的内存吃掉了。留一个定长的
 *   哈希（16 个十六进制字符）就够比对了。
 *   取舍：① 存哈希后**拿不回原文**（这个检测器只需要「一样 / 不一样」）；
 *   ② 理论上存在哈希碰撞（64 位，十万条量级下概率约 10^-10，可忽略）；
 *   ③ 哈希是**全程读**的，所以结果里任何位置的改动都能被发现（不会漏判）。
 *
 * @param {string} text 待哈希的字符串。
 * @returns {string} 16 位十六进制。
 */
function hashText(text) {
    let h1 = 0x811c9dc5;
    let h2 = 5381;
    for (let i = 0; i < text.length; i += 1) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = (Math.imul(h2, 33) ^ c) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * 把工具参数变成稳定字符串（键排序 → 参数顺序不同也算同一次调用）。
 *
 * @param {unknown} value 原始参数。
 * @param {number} [depth] 递归深度上限（防循环引用打爆栈）。
 * @returns {string}
 */
function stableArgs(value, depth = 0) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
    if (typeof value === 'function' || typeof value === 'symbol') return `[${typeof value}]`;
    if (depth >= MAX_ARGS_DEPTH) return '…';
    if (Array.isArray(value)) return `[${value.map((item) => stableArgs(item, depth + 1)).join(',')}]`;
    if (typeof value === 'object') {
        try {
            const keys = Object.keys(value).sort();
            return `{${keys.map((k) => `${JSON.stringify(k)}:${stableArgs(value[k], depth + 1)}`).join(',')}}`;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return '[object]';
        }
    }
    return String(value);
}

/**
 * 把易变字段（连续 ≥10 位的纯数字串）换成 `<num>`。
 *
 * @param {string} text 稳定序列化后的参数字符串。
 * @returns {string}
 */
function normalizeVolatile(text) {
    return text.replace(VOLATILE_NUMBER_RE, '<num>');
}

/**
 * 阈值归一化：非法值一律退回默认（**绝不抛错** —— 一个配置写错不该让插件崩）。
 *
 * @param {unknown} raw 原始阈值。
 * @param {number} fallback 默认值。
 * @returns {number}
 */
function readMax(raw, fallback) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.floor(n);
}

/**
 * 「拒绝 / 拦截回执」的文本开头名单（宿主把拒绝原因原样包成 `Error: <原因>`）。
 *
 * ★ 被拒绝 / 拦下的调用**工具体没有执行** ⇒ 不是工具失败，绝不能喂给失败计数。
 *   这里只认**能明确辨认的拒绝回执**：
 *     · 本插件自己的各类拒绝文案（轮次控制 / 旧拦截文案 / 目标契约守卫 / 审批卡片闸 / 目标变更闸 / 原生目标闸）；
 *     · 宿主审批不通过的英文原文（结构化身份丢失时的兜底）。
 * ★ 不用泛词（`denied` / `拒绝` / `失败`）去猜：普通工具报错（如 EACCES permission denied）
 *   里也会出现这些词，那样会把真失败排除掉。认不出的第三方闸拒绝 → 残留边界，见汇报。
 */
const DENIAL_RECEIPT_PATTERNS = Object.freeze([
    /^【轮次控制 · 已拦截这一步】/,
    /^【轮次控制已拦截】/,
    /^【连续失败拦截】/,
    /^【目标契约守卫】/,
    /^【危险类 · 直接拒】/,
    /^【越界 · 等用户拍板】/,
    /^目标变更被拦下[:：]/,
    /^目标变更还是被拦[:：]/,
    /^目标变更闸自身出错了/,
    /^降级闸自身出错了/,
    /^原生目标工具只负责展示与推动/,
    /^目标是否完成由用户判断，模型不能自己宣布收尾/,
    /^这个会话还没有目标契约：先 goal_lifecycle/,
    /^the user rejected tool\b/i,
    /^approval for tool\b.*\bwas cancelled\b/i,
    /^tool\b.*\brequires approval\b/i,
]);

/**
 * 这段报错正文是不是一条**拒绝 / 拦截回执**。
 *
 * @param {unknown} text 报错正文（可带宿主加的 `Error: ` 信封）。
 * @returns {boolean} 是能明确辨认的拒绝回执 → true。
 */
export function isInterruptDenialText(text) {
    const raw = String(text ?? '').trim();
    if (raw === '') return false;
    const body = raw.replace(/^error\s*[:：]\s*/i, '');
    return DENIAL_RECEIPT_PATTERNS.some((pattern) => pattern.test(body));
}

/**
 * 创建一个「强制打断」追踪器。一个 turn 一个实例。
 *
 * @param {{ toolFail?: {max:number}, loop?: {max:number} }} config
 * @returns {{ record: (entry: unknown) => void, judge: (call: unknown) => ({kind: string, reason: string, count: number} | null), reset: () => void }}
 */
export function createInterruptTracker(config) {
    /** @type {{ toolFail?: { max?: unknown }, loop?: { max?: unknown } }} */
    const cfg = (config && typeof config === 'object') ? config : {};
    const toolFailMax = readMax(cfg.toolFail && typeof cfg.toolFail === 'object' ? cfg.toolFail.max : undefined, DEFAULT_TOOL_FAIL_MAX);
    const loopMax = readMax(cfg.loop && typeof cfg.loop === 'object' ? cfg.loop.max : undefined, DEFAULT_LOOP_MAX);

    /**
     * 每个工具当前的「连续同一个错」链：工具名 → `{ signature, count }`。
     * ★ 只存归一化报错签名的哈希与次数，不存报错原文；不同工具各自独立。
     */
    const failChain = new Map();

    /** 最近若干条工具调用的指纹（定长；只留哈希，不留原文）。 */
    const history = [];
    const historyLimit = Math.max(8, loopMax * 4);

    /**
     * 登记一次工具调用（工具跑完之后调）。
     *
     * ★ 失败判定的输入口径（宿主结果形状的读取在 src/index.js，这里只认这几个字段）：
     *   · `isError === true` ⇒ 宿主明确报告这次调用本身失败；
     *   · `rejected === true` ⇒ 被拒绝 / 拦下的调用（工具体没执行）——不算失败，也不清零已有链；
     *   · `errorText` ⇒ 这次失败的报错正文（没给时退回 `resultText`；空 / 空白 = 未知）；
     *   · `resultText` ⇒ 循环检测用的结果文本（所有调用都记，含被拒绝的调用）。
     *
     * @param {{ toolName?: unknown, args?: unknown, isError?: unknown, rejected?: unknown, errorText?: unknown, resultText?: unknown }} entry
     * @returns {void}
     */
    function record(entry) {
        try {
            if (!entry || typeof entry !== 'object') return;

            const toolName = typeof entry.toolName === 'string' ? entry.toolName : '';
            if (toolName === '') return; // 没有工具名 = 无信息，不登记

            // ① 工具连续失败：同一个工具 + 连续同一个归一化报错。
            //    · 被拒绝 / 拦下的调用（或正文本身就是插件自己的拒绝回执）⇒ 不算失败、不动已有链；
            //    · 成功一次 ⇒ 清零；
            //    · 报错正文空 / 取不到（未知）⇒ 不延续也不累计（旧链断掉）；
            //    · 报错签名变了 ⇒ 旧链断掉、新错从 1 起算。
            const rawErrorText = entry.errorText !== undefined ? entry.errorText : entry.resultText;
            const errorText = (rawErrorText === null || rawErrorText === undefined)
                ? ''
                : String(rawErrorText).trim();
            const failed = entry.isError === true;
            const rejected = entry.rejected === true || (failed && isInterruptDenialText(errorText));
            if (!rejected) {
                if (!failed) {
                    failChain.delete(toolName);
                } else if (errorText === '') {
                    failChain.delete(toolName);
                } else {
                    const signature = stableErrorSignature(errorText);
                    const previous = failChain.get(toolName);
                    const count = (previous && previous.signature === signature) ? previous.count + 1 : 1;
                    failChain.set(toolName, { signature, count });
                }
            }

            // ② 循环检测：登记指纹。
            //    ★ callKey 用**原始参数**（一模一样 = 真的同一次调用）；
            //      normCallKey 用**归一化参数**（容忍时间戳 / 随机 id，用来抓来回摆）。
            //    ★ 结果只留哈希（可能几 MB，见 hashText 的取舍说明）。
            const argsText = stableArgs(entry.args);
            const resultText = (entry.resultText === null || entry.resultText === undefined)
                ? ''
                : String(entry.resultText);
            history.push({
                callKey: hashText(`${toolName}\u0000${argsText}`),
                normCallKey: hashText(`${toolName}\u0000${normalizeVolatile(argsText)}`),
                resultKey: hashText(normalizeVolatile(resultText).replace(VOLATILE_TIMING_RE, '$1<num>')),
            });
            while (history.length > historyLimit) history.shift();
        } catch {
     // degrade: 绝不抛错：登记失败当「无信息」。
            // 绝不抛错：登记失败当「无信息」。
        }
    }

    /**
     * 判断**这一次**调用该不该被拦（工具跑之前调）。
     *
     * @param {{ toolName?: unknown, args?: unknown }} call
     * @returns {{ kind: 'toolFail' | 'loop', reason: string, count: number } | null} 不该拦 → null。
     */
    function judge(call) {
        try {
            if (!call || typeof call !== 'object') return null;

            const toolName = typeof call.toolName === 'string' ? call.toolName : '';
            if (toolName === '') return null; // 没有工具名 = 无信息，不拦

            // ① 工具连续失败：这个工具已经连续同一个错到阈值 → 再调它就拦。
            const streak = failChain.get(toolName)?.count ?? 0;
            if (streak >= toolFailMax) {
                return {
                    kind: 'toolFail',
                    reason: `工具「${toolName}」已连续 ${streak} 次报同一个错（阈值 ${toolFailMax}），这次调用被拦截。换一条路走：先看清错在哪，别再重复同一条命令。`,
                    count: streak,
                };
            }

            // ② 循环检测。先算这一次调用的两把钥匙。
            const argsText = stableArgs(call.args);
            const normCallKey = hashText(`${toolName}\u0000${normalizeVolatile(argsText)}`);

            // ②a **一模一样**：最近 N 次「参数 + 结果」全相同，且这次调的还是同一个东西。
            //    ★ 参数比的是**归一化**指纹：动作里每次都带一个新时间戳，也算同一个动作
            //      （结果相同 = 没有新进展 = 在原地打转）；**结果变了才算有进展**。
            if (history.length >= loopMax) {
                const tail = history.slice(-loopMax);
                const head = tail[0];
                const same = tail.every((it) => it.normCallKey === head.normCallKey && it.resultKey === head.resultKey);
                if (same && normCallKey === head.normCallKey) {
                    return {
                        kind: 'loop',
                        reason: `最近 ${loopMax} 次「调用参数 + 结果」完全一样，这次调用又被拦。换一条路走：同样的动作再跑一遍不会有新结果。`,
                        count: loopMax,
                    };
                }
            }

            // ②b **来回摆**：A→B→A→B（周期 2）。
            //    摆动需要的来回次数 = max(2, ceil(阈值 / 2))，所以默认阈值下就是两个来回。
            //    ★ 这里用**归一化参数**：动作里带的时间戳每次都变，也不该把摆动抹平。
            const span = 2 * Math.max(2, Math.ceil(loopMax / 2));
            if (history.length >= span) {
                const tail = history.slice(-span);
                const keyOf = (it) => `${it.normCallKey}\u0000${it.resultKey}`;
                const first = keyOf(tail[0]);
                const second = keyOf(tail[1]);
                if (first !== second) {
                    let alternating = true;
                    for (let i = 1; i < span; i += 1) {
                        const expected = (i % 2 === 0) ? first : second;
                        if (keyOf(tail[i]) !== expected) { alternating = false; break; }
                    }
                    if (alternating && (normCallKey === tail[0].normCallKey || normCallKey === tail[1].normCallKey)) {
                        return {
                            kind: 'loop',
                            reason: `最近 ${span} 次在两个动作之间来回摆（A→B→A→B），这次调用被拦截。换一条路走：别在两个动作之间反复横跳。`,
                            count: span,
                        };
                    }
                }
            }

            return null;
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            return null; // 绝不抛错
        }
    }

    /**
     * 清空所有计数（回合结束时调）。
     *
     * @returns {void}
     */
    function reset() {
        try {
            failChain.clear();
            history.length = 0;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            // 绝不抛错
        }
    }

    return { record, judge, reset };
}

// ═══════════════════════════════════════════════════════════════════════════
// 第三个检测器：文本重复（交接文档 2.3 第 3、4 条）
// ═══════════════════════════════════════════════════════════════════════════

/** 文本重复的默认阈值（同一段内容**连续**重复几次就打断）。
 *  ★ 2026-11-27 用户定稿：6 → **10**（改成只判连续重复后，阈值相应放宽）。 */
export const DEFAULT_TEXT_REPEAT_MAX = 30;

/** 重复单元（窗口）最多几行。 */
const TEXT_REPEAT_MAX_WINDOW = 12;

/** 实义字符（字母 / 数字 / 汉字）—— `------` 这种分隔线一个都没有。 */
const MEANINGFUL_CHAR_RE = /[\p{L}\p{N}]/u;

/**
 * 判断一段候选「重复单元」算不算**有意义的重复**（交接文档 2.3 第 3 条）。
 *
 * ★ 这是防误报的第一道闸，**必须有**：markdown 表格线 `------`、分隔线 `===`
 *   在正常长文里能出现几十次 —— 不挡掉的话这个检测器会天天误报，一误报就打断一次。
 *
 * 两条判据（都要过）：
 *   ① ≥2 个**不同字符**（`------` 只有 1 个 → 直接否）；
 *   ② ≥30% 是**实义字符**（字母 / 数字 / 汉字；`------` 是 0% → 直接否）。
 *
 * @param {string} unit 候选重复单元（可能多行）。
 * @returns {boolean} 能不能算「有意义的重复单元」。
 */
function isRepeatableUnit(unit) {
    if (typeof unit !== 'string' || unit === '') return false;
    const chars = Array.from(unit);
    if (chars.length === 0) return false;
    if (new Set(chars).size < 2) return false;
    let meaningful = 0;
    for (const ch of chars) {
        if (MEANINGFUL_CHAR_RE.test(ch)) meaningful += 1;
    }
    return meaningful / chars.length >= 0.3;
}

/**
 * 「单个词能不能算重复单元」（词级连续重复判据用）。
 *
 * ★ 为什么不能复用 isRepeatableUnit（2026-11-27 实测踩到）：
 *   isRepeatableUnit 里有一条 `new Set(chars).size < 2 → false`，
 *   意思是「整行里只有一种字符 → 没意义」——那是给**整行/长片段**防
 *   markdown 表格线（`------`）设计的。套到**词**上就会把最典型的死循环
 *   「做 做 做 做 做」直接过滤掉（单字只有一个字符），判据永远不命中。
 *
 *   词级的正确口径：**允许单字**（「做」「啊」「1」都是合法词），
 *   只排除**纯符号/纯标点**（`---`、`***`、`...`、`>>>`），它们连续出现
 *   是排版（表格线、分隔线），不是死循环。
 *
 * @param {string} token 单个词。
 * @returns {boolean} 能不能当重复单元。
 */
function isRepeatableToken(token) {
    if (typeof token !== 'string' || token === '') return false;
    // 只要有一个「有意义的字符」（文字 / 数字 / 字母）就算合法词
    return Array.from(token).some((ch) => MEANINGFUL_CHAR_RE.test(ch));
}

/**
 * 判断一段模型输出是否在重复。纯函数，无副作用。
 *
 * ★ 两种命中（交接文档 2.3 第 3、4 条）：
 *   ① **整体重复**：同一段内容（连续 1..12 行）出现 max 次（默认 6）；
 *   ② **换说法反复搜**：相邻两段高度相似（Jaccard 高**或**新意比例低）——
 *      按交接文档「**连续两次**就算」，这条线不受 max 约束。
 *
 * ★ 防误报（交接文档 2.3 第 3 条，**最重要的一条**）：
 *   重复单元必须 ≥2 个不同字符、≥30% 实义字符 ——
 *   否则 markdown 表格线 `------` 会天天误报。
 *
 * ★ 绝不抛错：null / 非字符串 / 空串 → 返回 null；配置非法 → 走默认阈值。
 *
 * @param {string} text 本次 assistant 消息的全文。
 * @param {{ max?: number, enabled?: boolean }} config 配置（max 默认 6）。
 * @returns {{ repeated: boolean, unit?: string, count?: number, reason?: string } | null}
 *          没重复 → `{ repeated: false }`；无信息（畸形输入 / 被关掉）→ null。
 */
export function detectTextRepeat(text, config) {
    try {
        if (typeof text !== 'string') return null;
        if (text.trim() === '') return null;

        const cfg = (config && typeof config === 'object') ? config : {};
        if (cfg.enabled === false) return null;
        const max = readMax(cfg.max, DEFAULT_TEXT_REPEAT_MAX);

        // 切行：去空行、每行去首尾空白 —— 「重复单元」就是连续几行。
        const lines = [];
        for (const raw of text.split(/\r?\n/)) {
            const line = raw.trim();
            if (line !== '') lines.push(line);
        }
        if (lines.length === 0) return null;

        // ★★★ 2026-11-27 重写判据：**只判「紧挨着的连续重复」**（用户定稿口径）。
        //
        //   为什么换掉旧口径（旧版两个形态都保留成反面记录，别再改回去）：
        //     · 旧①「同一段出现 max 次」——不要求连续，散落在整段里的相同片段也算，
        //       于是「多步都用了同样的表格/同样的结论行」会被累加成命中；
        //     · 旧②「相邻两段换说法高度相似」——按词袋相似度算，**根本不懂语义**，
        //       正常复述需求、总结一遍再说一遍都能中，误杀最严重。
        //
        //   新口径（用户原话）：「只记录一个同一步里面的重复，比如思考过程里面一直出现
        //     '做 做 做 做 做 做' 这种没意义且连续的重复，**不连续都不用管**」。
        //
        //   两个形态，共同要求：**必须是紧挨着的（连续 run），中间夹了别的内容就断掉重算**。
        //     ① 行级：同一行紧挨着连续出现 max 次
        //     ② 词级：同一行内同一个词紧挨着连续出现 max 次（「做 做 做 做」）
        //
        //   ★ 命中后调用方只看 repeated===true —— 口径没变，只换了判据本身。

        // ① 行级连续重复
        let runLine = null;
        let runLineCount = 0;
        for (const line of lines) {
            if (line === runLine) {
                runLineCount += 1;
                if (runLineCount >= max && isRepeatableUnit(line)) {
                    return {
                        repeated: true,
                        unit: line,
                        count: runLineCount,
                        reason: `同一行连续重复了 ${runLineCount} 次（阈值 ${max}）`,
                    };
                }
            } else {
                runLine = line;
                runLineCount = 1;
            }
        }

        // ② 词级连续重复（同一行内同一词紧挨着出现，如「做 做 做 做」）
        for (const line of lines) {
            const tokens = line.split(/\s+/).filter((t) => t !== '');
            if (tokens.length < max) continue;
            let runToken = null;
            let runTokenCount = 0;
            for (const token of tokens) {
                if (token === runToken) {
                    runTokenCount += 1;
                    // ★ 词级用 isRepeatableToken（允许单字「做」，只排除纯符号）。
                    //   不能用 isRepeatableUnit —— 它会把单字判成「没意义」直接过滤掉。
                    if (runTokenCount >= max && isRepeatableToken(token)) {
                        return {
                            repeated: true,
                            unit: token,
                            count: runTokenCount,
                            reason: `同一行内「${token}」连续重复了 ${runTokenCount} 次（阈值 ${max}）`,
                        };
                    }
                } else {
                    runToken = token;
                    runTokenCount = 1;
                }
            }
        }

        return { repeated: false };
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null; // 绝不抛错
    }
}
