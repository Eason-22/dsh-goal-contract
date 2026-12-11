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
 *     <DSH_HOME>/sessions/<workspace>/<会话目录名>/session.v4.jsonl.zstd
 *
 *   ★ 会话目录名有两种历史形态（**真机实测**，2026-12-05）：
 *     · `<sessionId>`          —— 老版本 DSH
 *     · `session-<sessionId>`  —— 当前版本 DSH（真机实例：
 *       C:\\Users\\Administrator\\.dsh\\sessions\\--C-Users-Administrator-Documents-deepseek-harness-default-workspace--\\
 *       session-1df31e27-d69b-4bdf-80c2-b99def972699\session.v4.jsonl.zstd）
 *   ⇒ findSessionLog 两种都认（见该函数的注释）。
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
import { zstdDecompressSync, createZstdDecompress } from 'node:zlib';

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
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
    const rootResolved = resolve(sessionsRoot);
    // ★ 兜底再判一次「还在根里」：段校验之外再加一道 resolve + relative，
    //   即便将来有人改坏了上面的校验，也走不出会话根。
    const insideRoot = (file) => {
        const rel = relative(rootResolved, resolve(file));
        return !(rel === '' || rel.startsWith('..') || isAbsolute(rel));
    };
    // ★★★ 会话目录名有两种历史形态（**真机实测**，2026-12-05）：
    //   · `<sessionId>`          —— 老版本 DSH（本机 `--wsl.localhost-…--` 那个 workspace 就是）
    //   · `session-<sessionId>`  —— 当前版本 DSH（本机 `--C-Users-…--` 那个 workspace 就是）
    //   ★ 2026-12-04 之前的代码只拼 `<sessionId>` ⇒ **当前版本的会话目录一个都找不到**
    //     （真机后果：空转哨兵的三轮窗口恒为空 ⇒ 方案 A 判定一次都没跑过）。
    //   两种都试；都找不到再退到「扫目录、按后缀匹配」（见下面第二段）。
    const dirNames = [sessionId, 'session-' + sessionId];
    for (const workspace of workspaces) {
        // ★ 目录名也是外部来的（磁盘上有什么就是什么）：同样按路径段校验，
        //   否则一个叫 `..` 的目录就能把路径拼到会话根之外。
        if (!isSafePathSegment(workspace)) continue;
        for (const name of dirNames) {
            const file = join(sessionsRoot, workspace, name, SESSION_LOG_FILE);
            if (!insideRoot(file)) continue;
            try {
                await fsp.access(file);
                return file;
            } catch {
     // degrade: 这个 workspace 下没有，继续找下一个
                // 这个 workspace 下没有，继续找下一个
            }
        }
    }
    // ★★ 兜底：目录名是**别的**前缀（将来 DSH 又改命名）⇒ 扫一遍每个 workspace
    //   下的会话目录，找**以 sessionId 结尾**的那个。
    //   ★ sessionId 已经过 isSafePathSegment（不含分隔符、不含控制字符），
    //     所以后缀匹配只可能落在会话根内部，不会拼出根外的路径。
    for (const workspace of workspaces) {
        if (!isSafePathSegment(workspace)) continue;
        const wsDir = join(sessionsRoot, workspace);
        let entries = [];
        try {
            entries = await fsp.readdir(wsDir, { withFileTypes: true });
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            continue;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (!entry.name.endsWith(sessionId)) continue;
            const file = join(wsDir, entry.name, SESSION_LOG_FILE);
            if (!insideRoot(file)) continue;
            try {
                await fsp.access(file);
                return file;
            } catch {
     // degrade: 目录在但文件不在，继续找
                // 目录在但文件不在，继续找
            }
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
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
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
 * @param {(buf: Buffer) => Buffer|string|Promise<Buffer|string>} [options.decompress]
 *        解压（测试可注入）。默认走 `decompressSessionLog`：**逐帧解到底**，
 *        不受 Node 版本的多帧语义影响（见该函数的注释：有些版本只解第一帧）。
 * @returns {Promise<{ turn: number, text: string, file: string | null }>}
 *          读不到时返回 `{ turn: -1, text: '', file: null }`，**从不抛错**。
 */
export async function readLastTurnAssistantText(sessionId, options = {}) {
    const {
        sessionsRoot = defaultSessionsRoot(),
        readFile = (file) => fsp.readFile(file),
        decompress = (buf) => decompressSessionLog(buf),
    } = options;
    const empty = { turn: -1, text: '', file: null };
    let file = null;
    try {
        file = await findSessionLog(sessionId, sessionsRoot);
        if (file === null) return empty;
        const compressed = await readFile(file);
        // ★ 默认的 decompress 是异步的（逐帧解）⇒ 必须 await；
        //   注入的同步 decompress 照样能用（await 一个非 thenable 仍是它本身）。
        const jsonl = (await decompress(compressed)).toString('utf8');
        const { turn, text } = lastTurnAssistantText(jsonl);
        return { turn, text, file };
    } catch {
     // degrade: 读不到（文件被占用 / 格式变化 / 权限）就当作「这一轮没读到」，不影响回合结束。
        // 读不到（文件被占用 / 格式变化 / 权限）就当作「这一轮没读到」，不影响回合结束。
        return { ...empty, file };
    }
}

// ── ★★★ t57：官方接口四级级联（live → sessionQuery → persistence → 文件兜底）──────
//
// ★ 为什么要有它（2026-12-05 真机根因）：
//   我们自己解 session.v4.jsonl.zstd 取三轮窗口 —— 实测宿主 7 次读取里
//   **6 次只读到 1 条事件**（只有 252 字符的会话头），1 次读到完整 6783 条；
//   磁盘上的文件始终是完整的 16 MB。
//   根因不是文件坏了，是**取数据的层选错了**：宿主有官方接口（官方插件都在用），
//   我们跳过了它、直接用最不稳的一层。
//
// ★ 抄的是官方插件 dsh-cost-meter/lib/session-storage-compat.js 的级联（原文）：
//   级联:live snapshotEvents → sessionQuery.readSession → sessionPersistence.open(read)
//   → JSONL 文件;单步异常降级下一步,全部失败返回 null(不抛错)。
//
// ★ 每一级的**形状契约**（照官方插件的实际用法逐条核过）：
//   ① live         ctx.get('sessions').get(sessionId)?.snapshotEvents()
//                  → Array<{type,seq,time,data}>（dsh-live-compact/index.js:1477、
//                  另一个官方记忆插件的 lib/index.js:8702 也这么用）
//   ② sessionQuery ctx.get('sessionQuery').readSession(sessionId)
//                  → { events, session, inheritedEventCount }
//   ③ persistence  ctx.get('sessionPersistence').open(sessionId,'read')
//                  → handle.read(offset) → { events }
//   ④ file         <sessionsRoot>/<ws>/<sessionId>/session.v4.jsonl.zstd（zstd JSONL）
//
// ★ fail-open：任何一级取不到 / 抛错 ⇒ 降级下一级；全部失败 ⇒ ok:false（**永不抛错**）。
// ★ 不静默：形状漂了（服务在、但返回的不是约定的形状）会记进 degraded，
//   由调用方写进审计流水 —— 免得又变成「表面上照样能跑、其实一直在退化解文件」。
//   （这正是 dsh-lazy-tools-studyzy/tests/session-query-contract.spec.ts 记的坑：
//    "the scan would silently fall back to decoding JSONL files and still appear to work"）
//
// ★ 不用 sessionQuery.observeSession：实测 39MB×44≈1.7GB 会 OOM
//   （见 dsh-better-sidebar/src/index.ts:184-188）。

/** 数据源级别（按优先级，从高到低）。 */
export const SESSION_EVENT_SOURCES = Object.freeze(['live', 'sessionQuery', 'persistence', 'file']);

/** 单次读取最多取多少条事件（防 runaway；与官方 cost-meter 的 maxEvents 同量级）。 */
const SESSION_EVENT_MAX = 200000;

/** 从宿主服务目录里取一个服务（取不到 / 抛错都当「没有这个服务」）。 */
function serviceOf(ctx, name) {
    try {
        const service = ctx?.get?.(name);
        return service ?? undefined;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return undefined;
    }
}

/** live 会话服务：优先 ctx.get('sessions')，兼容老式 ctx.sessions 属性。 */
function liveSessionsOf(ctx) {
    const service = serviceOf(ctx, 'sessions');
    if (service) return service;
    try {
        const legacy = ctx?.sessions;
        return legacy ?? undefined;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return undefined;
    }
}

/**
 * 解压会话日志（**多帧逐帧解到底**，并且**容忍末尾没写完的那一帧**）。
 *
 * ★★ 为什么必须逐帧解（2026-12-06 真机复现，这是「假结论」的根因）：
 *   会话日志是**多帧 zstd 拼接**（真机实测：一个会话 76 帧；另一台机器 2926 帧）。
 *   Node 自带的 zstd 解压**在部分版本上只解第一帧**就停：
 *     · Node v24.15.0（WSL 实测）：zstdDecompressSync(3 帧拼接) 只解出第 1 帧
 *       （43 字节 / 应为 120 字节）；**createZstdDecompress 流式同样只解第 1 帧**。
 *     · Node v24.22.1（Windows 实测）：两者都能解出全部 3 帧。
 *   ⇒ 结论：**不能依赖运行时的多帧语义，也不能靠流式**（流式在坏版本上一样坏）。
 *     唯一稳的办法是**自己按 zstd 帧结构切帧、逐帧解、再拼起来**。
 *   ★ 为什么这是「假结论」而不是「少读几条」：
 *     只解第一帧 = 只解出会话头那一条 ⇒ 按日志统计「事件条数」恒为 **0 条**
 *     ⇒ 会被误判成「事件没写进去 / 功能没生效」（上一轮就差点这么判）。
 *
 * ★ 为什么按「帧结构」切而不是按 magic 出现次数切：
 *   magic（28 B5 2F FD）这 4 个字节**也会出现在压缩数据里** ⇒ 按出现次数切会切错。
 *   帧是自描述的（RFC 8878）：帧头 + 若干数据块（块头 3 字节里带块长）+ 可选校验和
 *   ⇒ 能算出每一帧的**确切边界**。
 *
 * ★ fail-open：文件是宿主**边跑边追加**的，尾巴常常是「没写完的半帧」。
 *   ⇒ 逐帧解时**丢掉写坏的那一帧、保留前面写完的全部**；
 *     实在解不出来（文件坏了 / 不是 zstd）⇒ **返回空串，不抛**
 *     （调用方把它当成「这一轮没读到」，绝不让它把回合结束带崩）。
 *
 * @param {Buffer|Uint8Array} buf 压缩后的日志字节。
 * @returns {Promise<string>} 解压后的 JSONL 文本。
 */
export async function decompressSessionLog(buf) {
    const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? []);
    if (bytes.length === 0) return '';
    // ① 逐帧解：帧边界自己算 ⇒ 不依赖运行时的多帧语义（有些 Node 版本只解第一帧）。
    const frames = splitZstdFrames(bytes);
    if (frames.length > 0) {
        const parts = [];
        for (const frame of frames) {
            try {
                parts.push(zstdDecompressSync(bytes.subarray(frame.start, frame.end)));
            } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                break; // 这一帧坏了（多半是没写完）⇒ 前面写完的照样要
            }
        }
        if (parts.length > 0) {
            const text = Buffer.concat(parts).toString('utf8');
            // 整个 buffer 都是完整帧 ⇒ 不用再试别的解法。
            if (frames[frames.length - 1].end >= bytes.length) return text;
            // 尾巴还有没写完的字节 ⇒ 流式在「好版本」上能多读出那半帧的内容 ⇒ 取多的。
            const streamed = await decompressZstdStream(bytes);
            return streamed.length > text.length ? streamed : text;
        }
    }
    // ② 兜底：切不出完整帧（第一帧就没写完 / 不是 zstd）⇒ 用 Node 自带的两种解法尽力而为。
    try {
        return zstdDecompressSync(bytes).toString('utf8');
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        // 落到流式
    }
    try {
        return await decompressZstdStream(bytes);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        // 落到空串
    }
    // ③ 文件坏了 / 不是 zstd ⇒ 返回空串，**不抛**。
    return '';
}

/**
 * 流式解压（**容忍尾巴没写完**：报错之前已经解出来的部分照样保留）。
 *
 * ★ 只当**兜底**用：实测有些 Node 版本的流式也只解第一帧（见上）。
 *
 * @param {Buffer} bytes 压缩后的字节。
 * @returns {Promise<string>} 解压后的文本（解不出来就是空串）。
 */
function decompressZstdStream(bytes) {
    return new Promise((resolve, reject) => {
        let stream;
        try {
            stream = createZstdDecompress();
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            reject(error);
            return;
        }
        const chunks = [];
        stream.on('data', (chunk) => { chunks.push(chunk); });
        stream.on('error', () => { resolve(Buffer.concat(chunks).toString('utf8')); });
        stream.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')); });
        stream.end(bytes);
    });
}

/** zstd 帧 magic（RFC 8878 §3.1.1）：28 B5 2F FD。 */
const ZSTD_FRAME_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/**
 * 按 zstd 帧结构（RFC 8878）把字节切成**完整的帧**。
 *
 * ★ 帧结构：magic(4) + 帧头 + 数据块(每块 3 字节块头 + 块数据) + 可选校验和(4)。
 *   帧头里：Frame_Header_Descriptor 1 字节（内容大小/单段/校验和/字典 ID 的标志）
 *   + Window_Descriptor（单段帧没有）+ Dictionary_ID(0/1/2/4) + Frame_Content_Size(0/1/2/4/8)。
 *
 * @param {Buffer|Uint8Array} bytes 压缩后的字节。
 * @returns {Array<{start: number, end: number}>} 每一帧的 [start, end) 区间（**只含完整帧**）。
 */
export function splitZstdFrames(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
    const frames = [];
    let off = 0;
    while (off + 4 <= buf.length) {
        // ① 帧头 magic
        if (!buf.subarray(off, off + 4).equals(ZSTD_FRAME_MAGIC)) {
            // 跳过帧（skippable frame，magic 0x184D2A50~0x184D2A5F）里没有数据。
            const magic = buf.readUInt32LE(off);
            if ((magic & 0xfffffff0) === 0x184d2a50) {
                if (off + 8 > buf.length) break;
                const next = off + 8 + buf.readUInt32LE(off + 4);
                if (next > buf.length) break;
                off = next;
                continue;
            }
            break; // 不是帧头 ⇒ 到此为止（后面是垃圾 / 没写完）
        }
        // ② 帧头
        const desc = buf[off + 4];
        const fcsFlag = (desc >> 6) & 0x03;
        const singleSegment = (desc & 0x20) !== 0;
        const hasChecksum = (desc & 0x04) !== 0;
        const dictIdFlag = desc & 0x03;
        let p = off + 5;
        if (!singleSegment) p += 1; // Window_Descriptor
        p += [0, 1, 2, 4][dictIdFlag]; // Dictionary_ID
        p += fcsFlag === 0 ? (singleSegment ? 1 : 0) : (1 << fcsFlag); // Frame_Content_Size
        if (p > buf.length) break; // 帧头都没写完
        // ③ 数据块：块头 3 字节（bit0=最后一块，bit2-1=类型，bit23-3=块长）
        let last = false;
        while (!last) {
            if (p + 3 > buf.length) { p = -1; break; } // 块头被截断
            const header = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
            last = (header & 1) !== 0;
            const type = (header >> 1) & 0x03;
            const size = header >>> 3;
            if (type === 3) { p = -1; break; } // 保留块类型 ⇒ 不是合法帧
            p += 3 + size;
            if (p > buf.length) { p = -1; break; } // 块数据被截断
        }
        if (p < 0) break; // 这一帧没写完 ⇒ 前面写完的照样要
        // ④ 可选的内容校验和（4 字节）
        if (hasChecksum) {
            if (p + 4 > buf.length) break; // 校验和没写完 ⇒ 这帧不算完整
            p += 4;
        }
        frames.push({ start: off, end: p });
        off = p;
    }
    return frames;
}

/**
 * 解析 JSONL 文本 → 事件数组（半行 / 坏行一律跳过）。
 *
 * @param {string} jsonl 解压后的 JSONL 文本。
 * @returns {Array<object>}
 */
export function parseSessionEventLines(jsonl) {
    const text = typeof jsonl === 'string' ? jsonl : '';
    if (text === '') return [];
    const events = [];
    for (const line of text.split('\n')) {
        if (line === '') continue;
        try {
            events.push(JSON.parse(line));
        } catch {
     // degrade: 半行 / 坏行跳过：日志是追加写的，末行可能不完整
            // 半行 / 坏行跳过：日志是追加写的，末行可能不完整
        }
    }
    return events;
}

/**
 * ① live：内存里的会话快照（零 I/O、零 zstd）。
 * @returns {{ok: boolean, events?: Array<object>, reason: string}}
 */
function eventsFromLive(ctx, sessionId) {
    const sessions = liveSessionsOf(ctx);
    if (!sessions || typeof sessions.get !== 'function') return { ok: false, reason: 'missing' };
    let session;
    try {
        session = sessions.get(sessionId);
    } catch (error) {
        return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 60) };
    }
    if (!session || typeof session.snapshotEvents !== 'function') return { ok: false, reason: 'missing' };
    let events;
    try {
        events = session.snapshotEvents();
    } catch (error) {
        return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 60) };
    }
    // ★ 形状契约：snapshotEvents() 必须返回数组。
    //   形状漂了（服务在、返回的不是数组）要**记下来**，不能悄悄当成「没数据」——
    //   那会退化解文件还看不出来（这正是我们要防的那次坑）。
    if (!Array.isArray(events)) return { ok: false, reason: 'shape' };
    return { ok: true, events };
}

/**
 * ② sessionQuery.readSession：宿主官方的「读一个会话」服务。
 * @returns {Promise<{ok: boolean, events?: Array<object>, reason: string}>}
 */
async function eventsFromQuery(ctx, sessionId) {
    const query = serviceOf(ctx, 'sessionQuery');
    if (!query || typeof query.readSession !== 'function') return { ok: false, reason: 'missing' };
    let snapshot;
    try {
        snapshot = await query.readSession(sessionId);
    } catch (error) {
        return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 60) };
    }
    // ★ 形状契约：readSession() 必须返回 { events: Array }。
    if (!snapshot || !Array.isArray(snapshot.events)) return { ok: false, reason: 'shape' };
    return { ok: true, events: snapshot.events };
}

/**
 * ③ sessionPersistence.open('read') + 分页 read(offset)（不取写所有权）。
 * @returns {Promise<{ok: boolean, events?: Array<object>, reason: string}>}
 */
async function eventsFromPersistence(ctx, sessionId) {
    const persistence = serviceOf(ctx, 'sessionPersistence');
    if (!persistence || typeof persistence.open !== 'function') return { ok: false, reason: 'missing' };
    let handle;
    try {
        handle = await persistence.open(sessionId, 'read');
    } catch (error) {
        return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 60) };
    }
    if (!handle || typeof handle.read !== 'function') return { ok: false, reason: 'shape' };
    const events = [];
    let offset = 0;
    try {
        for (;;) {
            const chunk = await handle.read(offset);
            const list = Array.isArray(chunk?.events) ? chunk.events : [];
            if (list.length === 0) break;
            for (const one of list) events.push(one);
            if (events.length >= SESSION_EVENT_MAX) break;
            const lastSeq = Number(list[list.length - 1]?.seq);
            const nextOffset = Number.isFinite(lastSeq) ? lastSeq + 1 : offset + list.length;
            // 防御：后端 offset 语义若为「条数」而非 seq，旧值可能不再前进。
            if (!(nextOffset > offset)) break;
            offset = nextOffset;
        }
    } catch (error) {
        // 读到一半：保留已读到的（fail-open：宁可少读，不可全丢）。
        if (events.length === 0) {
            try { await handle.close?.(); } catch {/* degrade: 关闭失败不影响结果 */ }
            return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 60) };
        }
    }
    try { await handle.close?.(); } catch {/* degrade: 关闭失败不能覆盖读取结果 */ }
    return { ok: true, events };
}

/**
 * ④ 文件兜底：<sessionsRoot>/<ws>/<sessionId>/session.v4.jsonl.zstd（zstd JSONL）。
 *
 * ★ 宿主边跑边追加 zstd 帧 ⇒ 读到的可能只有开头几帧（实测只解出会话头 252 字符）。
 *   事件不够时延后重读（`options.enough` 判「够不够」），最多 `options.retryMax` 次。
 * @returns {Promise<{ok: boolean, events?: Array<object>, reason: string, file?: string}>}
 */
async function eventsFromFile(sessionId, options) {
    const file = await findSessionLog(sessionId, options.sessionsRoot);
    if (file === null) return { ok: false, reason: 'no-log' };
    const readOnce = async () => parseSessionEventLines(await decompressSessionLog(await fsp.readFile(file)));
    let events = [];
    try {
        events = await readOnce();
    } catch (error) {
        return { ok: false, reason: 'error:' + String(error?.message ?? error).slice(0, 60) };
    }
    const enough = typeof options.enough === 'function' ? options.enough : null;
    const retryMax = Math.max(0, Number(options.retryMax ?? 3) || 0);
    const retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? 1200) || 0);
    if (enough) {
        for (let attempt = 1; attempt <= retryMax; attempt++) {
            if (enough(events)) break;
            if (attempt === retryMax) break;
            await new Promise((r) => setTimeout(r, retryDelayMs));
            try {
                const again = await readOnce();
                if (again.length > events.length) events = again;
            } catch {
     // degrade: 重读失败就按现有结果继续，绝不能因此误停
                // 重读失败就按现有结果继续，绝不能因此误停
            }
        }
    }
    return { ok: true, events, file };
}

/**
 * ★★★ 读一个会话的全部事件（四级级联，**永不抛错**）。
 *
 * @param {string} sessionId 会话 id。
 * @param {{ctx?: any, sessionsRoot?: string, maxEvents?: number,
 *          enough?: (events: Array<object>) => boolean,
 *          retryMax?: number, retryDelayMs?: number}} [options]
 * @returns {Promise<{ok: boolean, events: Array<object>, source: string|null,
 *                    reason: string, degraded: string[], file: string|null}>}
 *          `source` = 'live' | 'sessionQuery' | 'persistence' | 'file' | null；
 *          `degraded` = 「哪一级没用上、为什么」（形状漂了 / 报错了 / 读空了）。
 */
export async function readSessionEvents(sessionId, options = {}) {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    const empty = { ok: false, events: [], source: null, reason: 'no-session-id', degraded: [], file: null };
    if (id === '') return empty;
    const degraded = [];
    const note = (level, reason) => {
        const text = String(reason ?? '');
        // 'missing' = 这个服务压根不存在（正常，不是异常）⇒ 不记。
        if (text === '' || text === 'missing') return;
        degraded.push(level + ':' + text);
    };
    // ① live（内存快照）
    const live = eventsFromLive(options.ctx, id);
    if (live.ok && live.events.length > 0) {
        return { ok: true, events: live.events, source: 'live', reason: 'ok', degraded, file: null };
    }
    if (live.ok) note('live', 'empty');
    else note('live', live.reason);
    // ② sessionQuery
    const query = await eventsFromQuery(options.ctx, id);
    if (query.ok && query.events.length > 0) {
        return { ok: true, events: query.events, source: 'sessionQuery', reason: 'ok', degraded, file: null };
    }
    if (query.ok) note('sessionQuery', 'empty');
    else note('sessionQuery', query.reason);
    // ③ sessionPersistence
    const persistence = await eventsFromPersistence(options.ctx, id);
    if (persistence.ok && persistence.events.length > 0) {
        return { ok: true, events: persistence.events, source: 'persistence', reason: 'ok', degraded, file: null };
    }
    if (persistence.ok) note('persistence', 'empty');
    else note('persistence', persistence.reason);
    // ④ 文件兜底（老路，**保留**）
    const file = await eventsFromFile(id, options);
    if (file.ok && file.events.length > 0) {
        return { ok: true, events: file.events, source: 'file', reason: 'ok', degraded, file: file.file ?? null };
    }
    if (file.ok) note('file', 'empty');
    else note('file', file.reason);
    return {
        ok: false,
        events: [],
        source: null,
        reason: file.ok ? 'empty-log' : String(file.reason ?? 'no-events'),
        degraded,
        file: file.file ?? null,
    };
}
