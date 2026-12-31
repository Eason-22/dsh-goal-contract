/**
 * 轮次控制 · 工具同错 / 循环检测的**纯逻辑记录器**（2026-12-19 v4：只提醒、不拦截）。
 *
 * ★ 这一份文件只做记录与判阈值，不碰宿主、不碰 IO、不读全局配置：
 *   · record(entry) —— **工具真实执行完之后**调：登记一次调用；
 *                      若这一次使某个检测器首次达阈值，返回一条提醒事件（否则 null）。
 *   · reset()       —— 会话清理时调：清空全部计数。
 *   ★ 没有「调用前 judge」：v4 起两个检测器都不再拒绝调用、不再 cancel 回合。
 *
 * ★ 两个检测器（各自独立计数、各自可调阈值）：
 *   ① toolFail —— 同一个工具**连续 N 次报同一个归一化错误**（默认 6）。
 *      中间成功一次清零；换了一个错（归一化签名不同）旧链断掉、新错从 1 起算；
 *      报错正文为空 / 取不到 = 未知（不延续也不累计）；被拒绝的调用不算失败、不动链；
 *      只读工具（index 在 entry 上标 `readonly: true`）不参与 toolFail。
 *      达阈值那一次返回事件并**只清这个工具的链**（之后重新累计）。
 *   ② loop     —— 「调用参数 + 结果」指纹连续没新东西（默认 3），或来回摆 A→B→A→B。
 *      参数比的是归一化指纹（容忍时间戳 / 耗时），结果变了就算有进展。
 *      达阈值那一次返回事件并**只清 loop 自己的历史窗口**（之后重新累计）。
 *
 * ★ 同一次 record 两个检测器同时达阈值 ⇒ 只返回 toolFail 一条事件，并同时重置两者
 *   （避免同一次调用现场连喊两句、也避免下一条调用再补发一条 loop）。
 * ★ 绝不抛错：畸形输入（args 是 null、resultText 是 undefined、config 缺字段）一律当「无信息」。
 * ★ 开关（enabled）不在这里判：记录器永远记账并照常返回事件，由接线层按配置决定
 *   要不要把事件变成给模型的提醒（关闭 = 丢弃事件、计数继续）。
 *
 * ★ 唯一依赖：src/activity.js 的 stableErrorSignature —— 「同一个错」的比较口径复用那一份归一化。
 */

import { stableErrorSignature } from './activity.js';

/** 工具连续失败的默认阈值（同一个工具连续报错几次提醒）。 */
export const DEFAULT_TOOL_FAIL_MAX = 6;

/** 循环检测的默认阈值（「调用参数 + 结果」连续几次没新东西提醒）。 */
export const DEFAULT_LOOP_MAX = 3;

/**
 * 易变字段：连续 ≥10 位的纯数字串（毫秒时间戳 / 随机 id 的量级）。
 * 比对前统一换成 `<num>`：每次调用都带一个新时间戳的同一个动作，仍然是「同一个动作」。
 */
const VOLATILE_NUMBER_RE = /\d{10,}/g;

/**
 * 易变的**耗时**字段（`durationMs` / `elapsedMs` / `tookMs` 之类）：值不管几位数都换成 `<num>`。
 * 按**键名**挑、不按位数一刀切 —— 结果里「3 个文件 → 4 个文件」是有进展，不能被抹成一样。
 * ★ 由 normalizeVolatileTimings 线性扫描，不再用带 `[\w]*…[\w]*` 回溯的正则。
 */

/** 稳定序列化参数时的最大递归深度（防深对象打爆栈）。 */
const MAX_ARGS_DEPTH = 6;

/**
 * 字符串哈希（FNV-1a + djb2 各 32 位，拼成 64 位十六进制）。
 * 只存哈希不存原文：结果可能几 MB，留定长指纹就够比对；全程读过，任何位置改动都能发现。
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

/** ASCII 数字（等价于正则 `\d`，不含全角等 Unicode 数字）。 */
function isAsciiDigit(code) {
    return code >= 0x30 && code <= 0x39;
}

/** ASCII 单词字符（等价于正则 `\w`：A-Z a-z 0-9 _）。 */
function isAsciiWordChar(code) {
    return (code >= 0x30 && code <= 0x39)
        || (code >= 0x41 && code <= 0x5a)
        || (code >= 0x61 && code <= 0x7a)
        || code === 0x5f;
}

/** 等价于正则 `\s` 的空白字符集合（ECMAScript WhiteSpace + LineTerminator）。 */
function isRegexWhitespace(code) {
    return code === 0x09 || code === 0x0a || code === 0x0b || code === 0x0c || code === 0x0d
        || code === 0x20 || code === 0xa0 || code === 0x1680 || code === 0x2028 || code === 0x2029
        || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff
        || (code >= 0x2000 && code <= 0x200a);
}

/** 耗时字段的关键词（不区分 ASCII 大小写，与原正则的 /i 一致）。 */
const TIMING_KEYWORDS = Object.freeze(['duration', 'elapsed', 'took']);

/**
 * 一个 `[\w]` 词段里是否含有耗时关键词（不区分 ASCII 大小写）。
 *
 * @param {string} text 原始文本。
 * @param {number} start 词段起始下标。
 * @param {number} end 词段结束下标（不含）。
 * @returns {boolean}
 */
function containsTimingKeyword(text, start, end) {
    for (let i = start; i < end; i += 1) {
        for (const keyword of TIMING_KEYWORDS) {
            if (i + keyword.length > end) continue;
            let matched = true;
            for (let k = 0; k < keyword.length; k += 1) {
                let code = text.charCodeAt(i + k);
                if (code >= 0x41 && code <= 0x5a) code += 0x20;
                if (code !== keyword.charCodeAt(k)) {
                    matched = false;
                    break;
                }
            }
            if (matched) return true;
        }
    }
    return false;
}

/**
 * 把结果里的**耗时**字段值换成 `<num>`（`duration` / `elapsed` / `took` 相关键名）。
 *
 * 与原正则 `((?:"|')?[\w]*(?:duration|elapsed|took)[\w]*(?:"|')?\s*[:=]\s*)\d+` 的
 * 替换语义一致：键名（可带引号）后必须紧跟空白 + `:`/`=` + 空白 + ASCII 数字，只替换数字，
 * 键名、引号、大小写、空白与冒号/等号原样保留。
 * 实现按 `[\w]` 词段从左到右单趟扫描（跳过已替换数字后继续），
 * 遇到超长无空白 token 也只走一遍，不会像 `[\w]*…[\w]*` 那样逐位置回溯。
 *
 * @param {string} text 已经过 normalizeVolatile 的结果正文。
 * @returns {string}
 */
function normalizeVolatileTimings(text) {
    const length = text.length;
    let result = '';
    let last = 0;
    let i = 0;
    while (i < length) {
        if (!isAsciiWordChar(text.charCodeAt(i))) {
            i += 1;
            continue;
        }
        const wordStart = i;
        while (i < length && isAsciiWordChar(text.charCodeAt(i))) i += 1;
        if (!containsTimingKeyword(text, wordStart, i)) continue;

        // 可选的尾引号 → 空白* → [:或=] → 空白* → ASCII 数字+
        let p = i;
        const quote = text.charCodeAt(p);
        if (quote === 0x22 || quote === 0x27) p += 1;
        while (p < length && isRegexWhitespace(text.charCodeAt(p))) p += 1;
        const separator = text.charCodeAt(p);
        if (separator !== 0x3a && separator !== 0x3d) continue;
        p += 1;
        while (p < length && isRegexWhitespace(text.charCodeAt(p))) p += 1;
        if (p >= length || !isAsciiDigit(text.charCodeAt(p))) continue;
        const digitsStart = p;
        while (p < length && isAsciiDigit(text.charCodeAt(p))) p += 1;

        result += text.slice(last, digitsStart) + '<num>';
        last = p;
        i = p;
    }
    return last === 0 ? text : result + text.slice(last);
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
 *   只认能明确辨认的拒绝回执；不用泛词（`denied` / `拒绝` / `失败`）去猜，避免把真失败排除掉。
 */
const DENIAL_RECEIPT_PATTERNS = Object.freeze([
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
 * 创建一个「工具同错 / 循环检测」记录器（每个会话一个实例）。
 *
 * @param {{ toolFail?: {max?: number}, loop?: {max?: number} }} [config] 各自阈值；非法值回默认。
 * @returns {{
 *   record: (entry: unknown) => ({kind: 'toolFail'|'loop', count: number, threshold: number, toolName: string} | null),
 *   reset: () => void,
 * }}
 */
export function createInterruptTracker(config) {
    const cfg = (config && typeof config === 'object') ? config : {};
    const toolFailMax = readMax(cfg.toolFail && typeof cfg.toolFail === 'object' ? cfg.toolFail.max : undefined, DEFAULT_TOOL_FAIL_MAX);
    const loopMax = readMax(cfg.loop && typeof cfg.loop === 'object' ? cfg.loop.max : undefined, DEFAULT_LOOP_MAX);

    /**
     * 每个工具当前的「连续同一个错」链：工具名 → `{ signature, count }`。
     * 只存归一化报错签名的哈希与次数，不存报错原文；不同工具各自独立。
     */
    const failChain = new Map();

    /** 最近若干条工具调用的指纹（定长；只留哈希，不留原文）。 */
    const history = [];
    /** 摆动判定需要的窗口长度：A→B→A→B 的周期为 2，需要 max(2, ceil(loopMax / 2)) 个来回。 */
    const alternatingSpan = 2 * Math.max(2, Math.ceil(loopMax / 2));
    const historyLimit = Math.max(8, loopMax * 4, alternatingSpan);

    /**
     * 登记一次**真实执行完**的工具调用；本次使某个检测器首次达阈值时返回事件。
     *
     * @param {{
     *   toolName?: unknown, args?: unknown, isError?: unknown, rejected?: unknown,
     *   readonly?: unknown, errorText?: unknown, resultText?: unknown,
     * }} entry 本次调用（readonly=true ⇒ 不参与 toolFail；loop 仍登记）。
     * @returns {{kind: 'toolFail'|'loop', count: number, threshold: number, toolName: string} | null}
     *   本次触发的事件；没有命中返回 null。命中后对应计数已清零（重新累计）。
     */
    function record(entry) {
        try {
            if (!entry || typeof entry !== 'object') return null;
            const toolName = typeof entry.toolName === 'string' ? entry.toolName : '';
            if (toolName === '') return null; // 没有工具名 = 无信息，不登记

            // ── ① toolFail：同一个工具 + 连续同一个归一化报错 ────────────────
            //   · 被拒绝 / 拦下的调用（或正文本身就是拒绝回执）⇒ 不算失败、不动已有链；
            //   · 成功一次 ⇒ 清零；报错正文空 / 未知 ⇒ 旧链断掉、不累计；
            //   · 报错签名变了 ⇒ 旧链断掉、新错从 1 起算；
            //   · 只读工具（entry.readonly === true）⇒ 不参与（不累计也不清链）；
            //   · 累计到阈值那一次 ⇒ 返回事件并只清这个工具的链（重新累计）。
            let toolFailEvent = null;
            const readonly = entry.readonly === true;
            const rawErrorText = entry.errorText !== undefined ? entry.errorText : entry.resultText;
            const errorText = (rawErrorText === null || rawErrorText === undefined)
                ? ''
                : String(rawErrorText).trim();
            const failed = entry.isError === true;
            const rejected = entry.rejected === true || (failed && isInterruptDenialText(errorText));
            if (!readonly && !rejected) {
                if (!failed) {
                    failChain.delete(toolName);
                } else if (errorText === '') {
                    failChain.delete(toolName);
                } else {
                    const signature = stableErrorSignature(errorText);
                    const previous = failChain.get(toolName);
                    const count = (previous && previous.signature === signature) ? previous.count + 1 : 1;
                    if (count >= toolFailMax) {
                        failChain.delete(toolName);
                        toolFailEvent = { kind: 'toolFail', count, threshold: toolFailMax, toolName };
                    } else {
                        failChain.set(toolName, { signature, count });
                    }
                }
            }

            // ── ② loop：登记指纹（所有调用都登记，含被拒绝的调用）────────────
            //   callKey 用原始参数（一模一样）；normCallKey 用归一化参数（容忍时间戳 / 随机 id）。
            const argsText = stableArgs(entry.args);
            const resultText = (entry.resultText === null || entry.resultText === undefined)
                ? ''
                : String(entry.resultText);
            history.push({
                callKey: hashText(`${toolName}\u0000${argsText}`),
                normCallKey: hashText(`${toolName}\u0000${normalizeVolatile(argsText)}`),
                resultKey: hashText(normalizeVolatileTimings(normalizeVolatile(resultText))),
            });
            while (history.length > historyLimit) history.shift();

            let loopEvent = null;
            // ②a 一模一样：最近 loopMax 次「参数 + 结果」全相同（参数比归一化指纹）
            if (history.length >= loopMax) {
                const tail = history.slice(-loopMax);
                const head = tail[0];
                const same = tail.every((it) => it.normCallKey === head.normCallKey && it.resultKey === head.resultKey);
                if (same) {
                    loopEvent = { kind: 'loop', count: loopMax, threshold: loopMax, toolName };
                }
            }
            // ②b 来回摆：A→B→A→B（周期 2，最近 alternatingSpan 条严格交替）
            if (!loopEvent && history.length >= alternatingSpan) {
                const tail = history.slice(-alternatingSpan);
                const keyOf = (it) => `${it.normCallKey}\u0000${it.resultKey}`;
                const first = keyOf(tail[0]);
                const second = keyOf(tail[1]);
                if (first !== second) {
                    let alternating = true;
                    for (let i = 1; i < alternatingSpan; i += 1) {
                        const expected = (i % 2 === 0) ? first : second;
                        if (keyOf(tail[i]) !== expected) {
                            alternating = false;
                            break;
                        }
                    }
                    if (alternating) {
                        loopEvent = { kind: 'loop', count: alternatingSpan, threshold: loopMax, toolName };
                    }
                }
            }

            // ── ③ 收口：同一次调用两者同时达阈值 ⇒ 只回 toolFail，两条状态都消费 ──
            if (toolFailEvent) {
                if (loopEvent) history.length = 0;
                return toolFailEvent;
            }
            if (loopEvent) {
                history.length = 0; // 只清 loop 自己；failChain 原样保留
                return loopEvent;
            }
            return null;
        } catch {
            // degrade: 绝不抛错：登记失败当「无信息」。
            return null;
        }
    }

    /**
     * 清空全部计数（会话清理时调）。
     *
     * @returns {void}
     */
    function reset() {
        try {
            failChain.clear();
            history.length = 0;
        } catch {
            // degrade: 清空计数失败也绝不抛错，会话清理与主流程照常继续
        }
    }

    return { record, reset };
}
