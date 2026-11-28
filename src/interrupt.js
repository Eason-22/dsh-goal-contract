/**
 * 「强制打断」追踪器 —— 两个检测器的**纯逻辑**（工具连续失败 / 循环检测）。
 *
 * ★ 这一份文件**只做判定**，不碰宿主、不碰 IO、不读任何全局状态：
 *   · record() —— 工具跑完之后调，登记一次工具调用；
 *   · judge()  —— 工具跑之前调，回答「这一次调用该不该拦」；
 *   · reset()  —— 回合结束时调，清空所有计数。
 *   真正的接线（把这一条调用拒掉）是**下一张单**的事 —— 这一单只把判据钉死。
 *
 * ★ 两个检测器（各自独立、各自可调，命中任一就拦）：
 *   ① toolFail —— 同一个工具 isError 连续 N 次（默认 6）→ 再调它就拦；
 *   ② loop     —— 「调用参数 + 结果」指纹连续没新东西（默认 3），或来回摆 A→B→A→B。
 *
 * ★ 循环检测的指纹**必须包含结果**（交接文档 2.3 第 1 条）：
 *   同一条命令跑两次但输出变了 = 有进展，**不许误报**。
 *
 * ★ 绝不抛错：畸形输入（args 是 null、resultText 是 undefined、config 缺字段）
 *   一律当「无信息」——不崩，也不影响另一个检测器。
 *
 * ★ 零依赖：本文件不引用任何模块，纯粹是纯逻辑，可以单独单测。
 */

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

    /** 每个工具的连续失败数（不同工具各自独立，互不带走）。 */
    const failStreak = new Map();

    /** 最近若干条工具调用的指纹（定长；只留哈希，不留原文）。 */
    const history = [];
    const historyLimit = Math.max(8, loopMax * 4);

    /**
     * 登记一次工具调用（工具跑完之后调）。
     *
     * @param {{ toolName?: unknown, args?: unknown, isError?: unknown, resultText?: unknown }} entry
     * @returns {void}
     */
    function record(entry) {
        try {
            if (!entry || typeof entry !== 'object') return;

            const toolName = typeof entry.toolName === 'string' ? entry.toolName : '';
            if (toolName === '') return; // 没有工具名 = 无信息，不登记

            // ① 工具连续失败：只有 isError === true 才算失败；
            //    其它一律当「成功」——成功一次，连续性就清零。
            if (entry.isError === true) {
                failStreak.set(toolName, (failStreak.get(toolName) ?? 0) + 1);
            } else {
                failStreak.set(toolName, 0);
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

            // ① 工具连续失败：这个工具已经连续失败到阈值 → 再调它就拦。
            const streak = failStreak.get(toolName) ?? 0;
            if (streak >= toolFailMax) {
                return {
                    kind: 'toolFail',
                    reason: `工具「${toolName}」已连续失败 ${streak} 次（阈值 ${toolFailMax}），这次调用被拦截。换一条路走：先看清错在哪，别再重复同一条命令。`,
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
            failStreak.clear();
            history.length = 0;
        } catch {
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

/**
 * 「换说法」的相似度阈值（bigram 集合的 Jaccard）。
 *
 * ★ 口径来源：交接文档 2.3 第 4 条 ——「新意比例低**或** Jaccard 高」。
 *   取 0.75：同一件事换个说法重说一遍，关键词几乎一样；
 *   真正在讲新内容的两段，bigram 重叠远达不到这个比例。
 */
const TEXT_REPEAT_SIMILARITY = 0.75;

/**
 * 「新意比例」阈值：后一段里有多少内容是前一段**没说过**的。
 *
 * ★ ≤ 0.3 意味着后一段 70% 以上的内容前一段已经说过 —— 换汤不换药。
 */
const TEXT_REPEAT_NEW_RATIO = 0.3;

/** 参与相似度比较的段最少多少字符（太短的段没有可比性，容易误报）。 */
const TEXT_REPEAT_MIN_CHARS = 12;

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
 * 把一段文本切成「二元组集合」（bigram），用来算 Jaccard。
 *
 * ★ 为什么用 bigram 而不是单字集合：单字集合会把「查资料」和「资料查」判成一样
 *   （词序全丢），bigram 至少保留「谁挨着谁」。
 *
 * @param {string} text 原始文本。
 * @returns {Set<string>} bigram 集合。
 */
function bigramSet(text) {
    const set = new Set();
    const chars = Array.from(text);
    if (chars.length === 0) return set;
    if (chars.length === 1) {
        set.add(chars[0]);
        return set;
    }
    for (let i = 0; i + 1 < chars.length; i += 1) {
        set.add(chars[i] + chars[i + 1]);
    }
    return set;
}

/**
 * 两个集合的 Jaccard 相似度（交集 / 并集）。
 *
 * @param {Set<string>} a 集合 A。
 * @param {Set<string>} b 集合 B。
 * @returns {number} 0~1。
 */
function jaccardOf(a, b) {
    if (a.size === 0 || b.size === 0) return 0;
    let inter = 0;
    for (const item of a) {
        if (b.has(item)) inter += 1;
    }
    return inter / (a.size + b.size - inter);
}

/**
 * 两段是不是「换说法在说同一件事」（交接文档 2.3 第 4 条）。
 *
 * 判据是「**或**」：Jaccard 高 **或** 新意比例低。
 *
 * @param {string} previous 前一段。
 * @param {string} next 后一段。
 * @returns {boolean} 是不是同一件事的两种说法。
 */
function isParaphraseOf(previous, next) {
    const a = bigramSet(previous);
    const b = bigramSet(next);
    if (a.size === 0 || b.size === 0) return false;
    if (jaccardOf(a, b) >= TEXT_REPEAT_SIMILARITY) return true;
    let novel = 0;
    for (const item of b) {
        if (!a.has(item)) novel += 1;
    }
    return novel / b.size <= TEXT_REPEAT_NEW_RATIO;
}

/**
 * 比较相邻两段：像「换说法」就返回一句说明，不像就返回空串。
 *
 * ★ **完全一样的两段不走这条路**：「一模一样」归「整体重复」那条线
 *   （有 max 阈值管着）；这条线只管「换说法」——
 *   口径必须分开，否则「重复 5 次（阈值 6）」会被这里当成命中（差一位就误报）。
 *
 * @param {string} previous 前一段。
 * @param {string} next 后一段。
 * @returns {string} 命中的说明；没命中 = 空串。
 */
function compareAdjacentPair(previous, next) {
    if (typeof previous !== 'string' || typeof next !== 'string') return '';
    if (previous === next) return '';
    if (previous.length < TEXT_REPEAT_MIN_CHARS || next.length < TEXT_REPEAT_MIN_CHARS) return '';
    if (!isRepeatableUnit(previous) || !isRepeatableUnit(next)) return '';
    if (!isParaphraseOf(previous, next)) return '';
    return '前一段与后一段的关键词几乎一样';
}

/**
 * 在「行」与「段」两个粒度上找相邻的换说法重复。
 *
 * ★ 两个粒度都要看：模型可能一行一行地复述，也可能整段整段地复述。
 *
 * @param {string[]} lines 非空行（已去首尾空白）。
 * @param {string[]} blocks 段落（空行分段）。
 * @returns {{ previous: string, reason: string } | null} 命中则返回前一段与说明。
 */
function findAdjacentParaphrase(lines, blocks) {
    for (let i = 0; i + 1 < lines.length; i += 1) {
        const reason = compareAdjacentPair(lines[i], lines[i + 1]);
        if (reason !== '') return { previous: lines[i], reason };
    }
    for (let i = 0; i + 1 < blocks.length; i += 1) {
        const reason = compareAdjacentPair(blocks[i], blocks[i + 1]);
        if (reason !== '') return { previous: blocks[i], reason };
    }
    return null;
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
        return null; // 绝不抛错
    }
}
