/**
 * 从会话持久化日志里读「模型说了什么」。
 *
 * ★ 为什么需要这个文件（2026-11-06 实测结论）：
 *
 *   DSH 的事件层**不向插件暴露模型输出**，逐项验证过：
 *     agent/pre-step       → payload.messages 类型是 UserMessage[]（只有用户消息）
 *     agent/turn-stopping  → payload 只有 { agent, turn, signal }
 *     agent/assistant-stream → 三轮真机日志一致：只发结构事件
 *                              （start / chunk{type:'block-start'} / end），**流里没有文本**
 *     Service 目录          → 没有「读会话」这类服务
 *     agent.session        → 只有 id 一个字段
 *
 *   但是：**消息确实被持久化在磁盘上** ——
 *
 *     <DSH_HOME>/sessions/<workspace>/<sessionId>/session.v4.jsonl.zstd
 *
 *   zstd 压缩的 JSONL，每行一条事件，其中 `assistant/message` 类型长这样：
 *
 *     { type: 'assistant/message', seq, time, data: {
 *         turn, step,
 *         message: { role: 'assistant', content: [{ type: 'reasoning' | 'text', text: '…' }] },
 *     } }
 *
 *   实测：38 MB 的文件解压 + 解析耗时约 175 ms，对「回合结束」这个时机完全可接受。
 *
 * ★ 设计取舍：
 *   - **不猜 workspace 目录的转义规则**，而是遍历 `<sessionsRoot>/*` 找 `<sessionId>` 目录。
 *     转义规则（`C:\…` → `--C-…--`）是实现细节，猜错就会静默读不到。
 *   - **按 turn 取最新一轮**：模型一轮里可能有多个 step（对应多次 assistant/message），
 *     只保留 `data.turn` 最大的那些，避免把历史轮次的话当成这一轮说的。
 *   - **一切失败都返回空串**：读不到日志不该影响回合正常结束，更不该抛错。
 */

import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promises as fsp } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

/** 会话日志文件名（v4 格式，zstd 压缩的 JSONL）。 */
export const SESSION_LOG_FILE = 'session.v4.jsonl.zstd';

/**
 * 一个**安全**的路径段（单级目录名 / 文件名）吗？
 *
 * ★ 为什么需要它（安检 medium，`sessionlog.js:71`）：拼路径的两段
 *   （workspace 目录名、sessionId）都来自**外部**（目录枚举 + 调用方传参）。
 *   不校验就直接 join，`..` 或分隔符能把路径拼到会话根之外 ——
 *   读别人机器的任意文件。
 *
 * 口径：只放行「不含分隔符 / 不是 . 或 .. / 不含 NUL 与控制字符」的段。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafePathSegment(value) {
    if (typeof value !== 'string' || value === '') return false;
    if (value === '.' || value === '..') return false;
    // eslint-disable-next-line no-control-regex
    return !/[\\/\u0000-\u001f]/.test(value);
}

/**
 * 默认的会话根目录。
 *
 * @returns {string} 形如 `C:\Users\…\.dsh\sessions`。
 */
export function defaultSessionsRoot() {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh');
    return join(home, 'sessions');
}

/**
 * 找到某个会话的日志文件绝对路径。
 *
 * ★ 遍历而不是拼接：不依赖 workspace 目录的转义规则。
 *
 * @param {string} sessionId 会话 id（形如 `session-xxxx`）。
 * @param {string} [sessionsRoot] 会话根目录，默认 `~/.dsh/sessions`。
 * @returns {Promise<string | null>} 找到则返回文件路径，否则 `null`。
 */
export async function findSessionLog(sessionId, sessionsRoot = defaultSessionsRoot()) {
    if (!isSafePathSegment(sessionId)) return null;
    let workspaces = [];
    try {
        workspaces = await fsp.readdir(sessionsRoot);
    } catch {
        return null;
    }
    const rootResolved = resolve(sessionsRoot);
    for (const workspace of workspaces) {
        // ★ 目录名也是外部来的（磁盘上有什么就是什么）：同样按路径段校验，
        //   否则一个叫 `..` 的目录就能把路径拼到会话根之外。
        if (!isSafePathSegment(workspace)) continue;
        const file = join(sessionsRoot, workspace, sessionId, SESSION_LOG_FILE);
        // ★ 兜底再判一次「还在根里」：段校验之外再加一道 resolve + relative，
        //   即便将来有人改坏了上面的校验，也走不出会话根。
        const rel = relative(rootResolved, resolve(file));
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
        try {
            await fsp.access(file);
            return file;
        } catch {
            // 这个 workspace 下没有，继续找下一个
        }
    }
    return null;
}

/**
 * 把一条 `assistant/message` 的 data 拆成纯文本。
 *
 * @param {object} data 事件里的 `data` 字段。
 * @returns {string} 拼接后的文本（reasoning 与 text 都要，承诺可能说在任一处）。
 */
export function textOfAssistantData(data) {
    const content = data?.message?.content;
    if (!Array.isArray(content)) return '';
    const parts = [];
    for (const part of content) {
        if (typeof part === 'string') parts.push(part);
        else if (part && typeof part.text === 'string') parts.push(part.text);
    }
    return parts.join('\n');
}

/**
 * 解析 JSONL 文本，取出**最后一轮**的助手输出。
 *
 * ★ 为什么按 turn 过滤：一轮里模型可能经过多个 step，
 *   如果不按 turn 收敛，会把前几天说过的话也算进「这一轮说的」。
 *
 * @param {string} jsonl 解压后的完整 JSONL 文本。
 * @returns {{ turn: number, text: string }} 最后一轮的 turn 与文本；没有则 turn = -1、text = ''。
 */
export function lastTurnAssistantText(jsonl) {
    if (typeof jsonl !== 'string' || jsonl === '') return { turn: -1, text: '' };
    let maxTurn = -1;
    /** @type {string[]} */
    let parts = [];
    for (const line of jsonl.split('\n')) {
        if (line === '') continue;
        let event;
        try {
            event = JSON.parse(line);
        } catch {
            continue; // 半行 / 坏行一律跳过：日志是追加写的，末行可能不完整
        }
        if (event?.type !== 'assistant/message') continue;
        const turn = Number(event?.data?.turn);
        if (!Number.isFinite(turn)) continue;
        if (turn > maxTurn) {
            maxTurn = turn;
            parts = []; // 换轮了，之前攒的作废
        }
        if (turn === maxTurn) {
            const text = textOfAssistantData(event.data);
            if (text !== '') parts.push(text);
        }
    }
    return { turn: maxTurn, text: parts.join('\n') };
}

/**
 * 读某个会话**最后一轮**模型说的话。
 *
 * 这是承诺取证的真正数据源（见文件头部的说明）。
 *
 * @param {string} sessionId 会话 id。
 * @param {object} [options] 选项。
 * @param {string} [options.sessionsRoot] 会话根目录。
 * @param {(file: string) => Promise<Buffer>} [options.readFile] 读文件（测试可注入）。
 * @param {(buf: Buffer) => Buffer} [options.decompress] 解压（测试可注入）。
 * @returns {Promise<{ turn: number, text: string, file: string | null }>}
 *          读不到时返回 `{ turn: -1, text: '', file: null }`，**从不抛错**。
 */
export async function readLastTurnAssistantText(sessionId, options = {}) {
    const {
        sessionsRoot = defaultSessionsRoot(),
        readFile = (file) => fsp.readFile(file),
        decompress = (buf) => zstdDecompressSync(buf),
    } = options;
    const empty = { turn: -1, text: '', file: null };
    let file = null;
    try {
        file = await findSessionLog(sessionId, sessionsRoot);
        if (file === null) return empty;
        const compressed = await readFile(file);
        const jsonl = decompress(compressed).toString('utf8');
        const { turn, text } = lastTurnAssistantText(jsonl);
        return { turn, text, file };
    } catch {
        // 读不到（文件被占用 / 格式变化 / 权限）就当作「这一轮没读到」，不影响回合结束。
        return { ...empty, file };
    }
}
