/**
 * 未完结事项（note）—— **一条 note，不分类型**。
 *
 * ★ 口径来源：《v5 施工总纲》§3（docs/v5-施工总纲-2026-12-09.md）。
 *   v3 的四类欠账（promise / owed / loose-end / temp-file）是**账本视角**，不是用户视角 ——
 *   用户要的只有一件事：「记下目标和里程碑之外的小事」。
 *   ⇒ 类型降级成内部 `source` 标签（只做归类，**不参与任何判定与召回**）。
 *
 * ★ 本模块是**叶子模块**（不 import 仓内任何文件）——
 *   工具层（tools.js）与捕获层（index.js）都用它，两边互不依赖。
 *
 * ★ 三条硬规则：
 *   ① `text` ≤ 200 码点（超了**拒收**，不静默截断 —— 截断会丢信息）；
 *   ② `cue` **至少一个线索**（milestone / paths / keywords / at）——
 *      没有线索 = 永远不会被召回 = 白记 ⇒ 拒收；
 *   ③ **捕获静默**：写 note 时不注入任何提醒、不复述、不跨轮追问。
 *
 * @module dsh-goal-contract/notes
 */

import os from 'node:os';
import path from 'node:path';

/** note 的状态（唯一真相）。 */
export const NOTE_STATUSES = Object.freeze(['open', 'done', 'dropped']);

/** note 的来源（**只做内部标签**，不参与任何判定与召回）。 */
export const NOTE_SOURCES = Object.freeze(['user-request', 'model-promise', 'temp-artifact', 'assumption']);

/** 正文长度上限（码点）。 */
export const NOTE_TEXT_MAX = 200;

/** 去重窗口：24 小时。 */
export const NOTE_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** 一次召回最多几条。 */
export const NOTE_RECALL_MAX = 3;

/** 一条召回最多几个字（码点）。 */
export const NOTE_RECALL_ITEM_MAX = 80;

/**
 * 豁免（dropped）的理由**最少几个字**（总纲 §4.4.3 / §3.4：≥8 字）。
 *
 * ★ 一个字的「x」不算理由 —— 账本里留的是「为什么决定不追了」的凭据。
 */
export const NOTE_REASON_MIN_LENGTH = 8;

/**
 * 捕获通道 → source 标签（总纲 §3.2）。
 *
 * ★ 谁在记决定它是什么：
 *   · 规则层筛出来的**用户要求** ⇒ 'user-request'；
 *   · 扫**模型正文**里的承诺 ⇒ 'model-promise'；
 *   · 扫**工具调用**里的临时物 ⇒ 'temp-artifact'；
 *   · 模型**显式**调 goal_note(action:"add") 自报 ⇒ 'assumption'。
 * ★ 四类都只做内部标签（不参与任何判定与召回）。
 */
export const NOTE_SOURCE_BY_CHANNEL = Object.freeze({
    'user-request': 'user-request',
    'model-promise': 'model-promise',
    'temp-artifact': 'temp-artifact',
    assumption: 'assumption',
});

/**
 * note 事件的种类（**append-only 事件流**里那一条是哪种）。
 *
 * ★ 'add'       —— 记了一条（status ⇒ open）；
 *   'surfaced'  —— 提过一次（**不改 status**，只往 surfaced 追加一条）；
 *   'surface'   —— 同 'surfaced'（**召回那一路的叫法**；两种写法都认，一种口径）；
 *   'settle'    —— 销了（status ⇒ done / dropped）；
 *   'carryover' —— 收尾时**带着未结**强行收尾（status 仍 open，只留痕）。
 */
export const NOTE_EVENTS = Object.freeze(['add', 'surfaced', 'surface', 'settle', 'carryover']);

/**
 * 把一条文本归一成**去重指纹**（归一化后取 SHA-256 前 16 位）。
 *
 * ★ 归一化：去首尾空白 + 连续空白压成一个 + 去句末标点 + 英文转小写。
 *   ⇒ 「回头做 X。」与「回头做 x」是同一条。
 *
 * @param {string} text 原文。
 * @param {{sha256?: Function}} [deps] 注入的哈希函数（测试用）。
 * @returns {string} 指纹（十六进制）。
 */
export function noteFingerprint(text, deps = {}) {
    const normalized = String(text ?? '')
        .trim()
        .replace(/\s+/gu, ' ')
        .replace(/[。．.！!？?，,、；;：:]+$/u, '')
        .toLowerCase();
    const hash = typeof deps.sha256 === 'function' ? deps.sha256 : null;
    if (hash) return String(hash(normalized)).slice(0, 16);
    // ★ 没有注入哈希函数时用 FNV-1a（纯 JS、跨平台、够用 ——
    //   去重只要「同样的文本 ⇒ 同样的指纹」，不需要密码学强度）。
    let h1 = 0x811c9dc5;
    for (let index = 0; index < normalized.length; index += 1) {
        h1 ^= normalized.charCodeAt(index);
        h1 = Math.imul(h1, 0x01000193) >>> 0;
    }
    return h1.toString(16).padStart(8, '0');
}

/**
 * 规整一条 note 的**线索**（cue）。
 *
 * ★ 至少一个线索，否则拒收（没有线索 = 白记）。
 *
 * @param {any} input 输入。
 * @param {string} at 字段名（报错用）。
 * @returns {{milestone: string, paths: string[], keywords: string[], at: string}}
 */
export function normalizeNoteCue(input, at = 'cue') {
    if (input === undefined || input === null) {
        throw new Error(`${at} 必须带至少一个线索（milestone / paths / keywords / at 选一个），否则它永远不会被召回，等于白记`);
    }
    if (typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`${at} 必须是一个对象（{milestone, paths, keywords, at}）`);
    }
    const milestone = typeof input.milestone === 'string' ? input.milestone.trim() : '';
    const paths = Array.isArray(input.paths) ? input.paths.map((one) => String(one ?? '').trim()).filter((one) => one !== '') : [];
    const keywords = Array.isArray(input.keywords)
        ? input.keywords.map((one) => String(one ?? '').trim()).filter((one) => one !== '')
        : [];
    const when = typeof input.at === 'string' ? input.at.trim() : '';
    if (milestone === '' && paths.length === 0 && keywords.length === 0 && when === '') {
        throw new Error(`${at} 必须带至少一个线索（milestone / paths / keywords / at 选一个），否则它永远不会被召回，等于白记`);
    }
    return { milestone, paths, keywords, at: when };
}

/**
 * 规整一条 note（**写侧**：非法输入抛中文错，点名字段）。
 *
 * @param {any} input 输入。
 * @param {{index?: number}} [options] 序号（报错用）。
 * @returns {any} 规整后的 note。
 */
export function normalizeNote(input, options = {}) {
    const at = options.index === undefined ? 'note' : `note[${options.index}]`;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`${at} 必须是一个对象（{text, cue, status, anchor, ttlMs}）`);
    }
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (text === '') {
        throw new Error(`goal_note(action:"add") 缺 text：一句话说清要记什么`);
    }
    const points = Array.from(text);
    if (points.length > NOTE_TEXT_MAX) {
        throw new Error(
            `note 正文最长 ${NOTE_TEXT_MAX} 字，你写了 ${points.length} 字，删掉多余部分再记`,
        );
    }
    const status = String(input.status ?? 'open').trim();
    if (!NOTE_STATUSES.includes(status)) {
        throw new Error(`${at}.status 只能是 ${NOTE_STATUSES.join(' / ')}（现在拿到「${status}」）`);
    }
    // ★★★ source：**不传就是没指定**（不猜！），非法值**拒收**（不静默改标签）。
    //   总纲 §3.1：「source 不传 ⇒ 由插件按捕获通道自动判定」——
    //     谁在记决定它是什么：模型显式调 goal_note(action:"add") ⇒ assumption；
    //     规则层筛出来的用户要求 ⇒ user-request；扫模型正文 ⇒ model-promise；
    //     扫工具调用里的临时物 ⇒ temp-artifact。
    //   总纲 §3.1：「source 传了 ⇒ 接受四类中任意一个」—— 四类之外**拒**（静默改标签会骗人）。
    const rawSource = input.source === undefined || input.source === null
        ? ''
        : String(input.source).trim();
    if (rawSource !== '' && !NOTE_SOURCES.includes(rawSource)) {
        throw new Error(
            `source 只能是 ${NOTE_SOURCES.join(' / ')}（现在拿到「${rawSource}」）—— `
            + 'source 只做内部标签，不参与任何判定，但标签写错就查不出这条是从哪来的',
        );
    }
    // ★ 文案按总纲 §3.1 逐字来：「note 必须带至少一个线索（…）」—— 不带 "note.cue" 前缀。
    const cue = normalizeNoteCue(input.cue, 'note');
    const anchor = input.anchor && typeof input.anchor === 'object' && !Array.isArray(input.anchor)
        ? {
            turn: Number.isFinite(Number(input.anchor.turn)) ? Number(input.anchor.turn) : 0,
            messageId: String(input.anchor.messageId ?? ''),
        }
        : { turn: 0, messageId: '' };
    const ttlMs = Number.isFinite(Number(input.ttlMs)) && Number(input.ttlMs) >= 0 ? Number(input.ttlMs) : 0;
    return {
        text,
        cue,
        status,
        // ★ source **只做内部标签**：不参与判定、不参与召回、回执里也不回显。
        //   空 = 没指定（由调用方按捕获通道判定，见 {@link NOTE_SOURCE_BY_CHANNEL}）。
        source: rawSource,
        anchor,
        surfaced: [],
        ttlMs,
    };
}

/**
 * 规整一次「结算」（settle）：只能 done / dropped。
 *
 * @param {any} input 输入。
 * @returns {{status: string, reason: string}}
 */
export function normalizeNoteSettle(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('结算参数必须是一个对象（{status, reason}）');
    }
    const status = String(input.status ?? '').trim();
    if (!NOTE_STATUSES.includes(status) || status === 'open') {
        throw new Error(`结算的 status 只能是 done / dropped（现在拿到「${status}」）`);
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    // ★ 总纲 §4.4.3 / §3.4：dropped 的理由**至少 8 字** —— 一个字的「x」不算理由。
    if (status === 'dropped' && reason.length < NOTE_REASON_MIN_LENGTH) {
        throw new Error(
            '决定不追了要写理由（≥8 字）：goal_note(action:"settle") 的 reason 必填'
            + (reason === '' ? '' : `（现在只有 ${reason.length} 个字）`),
        );
    }
    return { status, reason };
}

/**
 * 这条 note 的线索**命中**了某件事吗（召回判据）。
 *
 * @param {any} note 一条 note。
 * @param {{milestone?: string, path?: string, text?: string}} event 触发事件。
 * @returns {boolean}
 */
export function noteCueMatches(note, event = {}) {
    const cue = note?.cue ?? {};
    if (event?.milestone !== undefined && String(event.milestone) !== '' && cue.milestone === String(event.milestone)) {
        return true;
    }
    if (event?.path !== undefined && String(event.path) !== '' && Array.isArray(cue.paths)) {
        const path = String(event.path);
        if (cue.paths.some((one) => path === one || path.startsWith(`${one}/`))) return true;
    }
    if (event?.text !== undefined && String(event.text) !== '' && Array.isArray(cue.keywords)) {
        const text = String(event.text);
        if (cue.keywords.some((one) => one !== '' && text.includes(one))) return true;
    }
    return false;
}

/**
 * 这次召回**该不该提**这条 note（`surfaced` 去重口径）。
 *
 * ★ 规则（施工总纲 §3.3）：
 *   · 同一个 turn 里同一条只提一次；
 *   · 同一个会话里同一条最多提 3 次（第 4 次起不再提，只进收尾清单）。
 *
 * @param {any} note 一条 note。
 * @param {number} turn 当前轮次。
 * @returns {boolean} 该不该提。
 */
export function noteShouldSurface(note, turn) {
    const surfaced = Array.isArray(note?.surfaced) ? note.surfaced : [];
    if (surfaced.length >= 3) return false;
    const current = Number(turn);
    return !surfaced.some((one) => Number(one?.turn) === current);
}

/**
 * 截断一条召回正文到上限（码点），超了加「…」。
 *
 * @param {string} text 正文。
 * @param {number} [max] 上限。
 * @returns {string}
 */
export function noteRecallText(text, max = NOTE_RECALL_ITEM_MAX) {
    const points = Array.from(String(text ?? ''));
    if (points.length <= max) return points.join('');
    return `${points.slice(0, max).join('')}…`;
}

/**
 * 归约一份 note 清单（**读侧**：落盘的一行行事件 ⇒ 现在该是什么状态）。
 *
 * ★ 落盘是 **append-only**：每次 add / settle 追加一行事件；
 *   归约按 id 取**最后一次**状态为准（与账本的归约口径一致）。
 *
 * @param {any[]} events 事件数组。
 * @returns {any[]} 归约后的 note 清单（按 id 排序，时间正序）。
 */
export function reduceNotes(events) {
    const list = Array.isArray(events) ? events : [];
    const map = new Map();
    for (const event of list) {
        if (!event || typeof event !== 'object') continue;
        const id = typeof event.id === 'string' ? event.id.trim() : '';
        if (id === '') continue;
        const kind = String(event.kind ?? event.event ?? 'add');
        const previous = map.get(id);
        if (kind === 'settle') {
            map.set(id, {
                ...(previous ?? {}),
                id,
                status: String(event.status ?? 'done'),
                reason: String(event.reason ?? ''),
                settledAt: Number(event.at) || 0,
            });
            continue;
        }
        if (kind === 'surfaced' || kind === 'surface') {
            // ★ **只追加一条提过记录** —— 不许碰 status（提过 ≠ 做完了）。
            //   （早先这里的 bug：surfaced 事件走 add 分支 ⇒ status 被重置成 open ⇒ 已销掉的 note 又活了。）
            //   ★ 'surface' 与 'surfaced' 是**同一种事件**（召回那一路的叫法）—— 一种口径。
            map.set(id, {
                ...(previous ?? { id, text: '', cue: {}, source: '', status: 'open', createdAt: Number(event.at) || 0 }),
                id,
                surfaced: [...(Array.isArray(previous?.surfaced) ? previous.surfaced : []), ...normalizeSurfaced(event.surfaced)],
            });
            continue;
        }
        if (kind === 'carryover') {
            // ★ 收尾时带着未结 note 强行收尾的留痕 —— status 仍 open（只是记一笔）。
            map.set(id, {
                ...(previous ?? {}),
                id,
                text: String(event.text ?? previous?.text ?? ''),
                cue: event.cue ?? previous?.cue ?? {},
                status: 'open',
                carriedOverAt: Number(event.at) || 0,
            });
            continue;
        }
        map.set(id, {
            ...(previous ?? {}),
            id,
            text: String(event.text ?? ''),
            cue: event.cue ?? previous?.cue ?? {},
            source: String(event.source ?? previous?.source ?? ''),
            anchor: event.anchor ?? previous?.anchor ?? { turn: 0, messageId: '' },
            fingerprint: String(event.fingerprint ?? previous?.fingerprint ?? ''),
            createdAt: Number(event.at) || 0,
            status: 'open',
            surfaced: Array.isArray(previous?.surfaced) ? previous.surfaced : [],
            ttlMs: Number(event.ttlMs) || 0,
        });
    }
    return [...map.values()].sort((a, b) => (Number(a.createdAt) - Number(b.createdAt)));
}

/**
 * 规整 surfaced 记录（每条 {at, cue, turn}）。
 *
 * @param {any} value 载荷。
 * @returns {any[]} 规整后的记录。
 */
export function normalizeSurfaced(value) {
    const list = Array.isArray(value) ? value : [];
    return list
        .filter((one) => one && typeof one === 'object' && !Array.isArray(one))
        .map((one) => Object.freeze({
            at: Number(one.at) || 0,
            cue: String(one.cue ?? ''),
            turn: Number(one.turn) || 0,
        }));
}

/**
 * 找出**重复**的 note（同指纹 + 24 小时内）。
 *
 * ★ 去重**跨重启有效**（指纹落盘 ⇒ 重启后仍认得出）。
 *
 * @param {any[]} notes 已有的 note 清单。
 * @param {string} fingerprint 这次的指纹。
 * @param {number} at 这一刻。
 * @returns {any|null} 重复的那条（没有 ⇒ null）。
 */
export function findDuplicateNote(notes, fingerprint, at) {
    const list = Array.isArray(notes) ? notes : [];
    const now = Number(at) || 0;
    for (const note of list) {
        if (String(note?.fingerprint ?? '') !== String(fingerprint ?? '')) continue;
        const created = Number(note?.createdAt) || 0;
        if (created <= 0) continue;
        if (now - created > NOTE_DEDUPE_WINDOW_MS) continue;
        return note;
    }
    return null;
}

/**
 * 这条 note 是不是**已经过期**（ttl 到期）。
 *
 * @param {any} note 一条 note。
 * @param {number} at 这一刻。
 * @returns {boolean}
 */
export function noteExpired(note, at) {
    const ttl = Number(note?.ttlMs) || 0;
    if (ttl <= 0) return false;
    const created = Number(note?.createdAt) || 0;
    if (created <= 0) return false;
    return (Number(at) || 0) - created > ttl;
}

/**
 * 未结的 note（**收尾闸看的就是这个**）。
 *
 * @param {any[]} notes note 清单。
 * @returns {any[]}
 */
export function filterOpenNotes(notes) {
    const list = Array.isArray(notes) ? notes : [];
    return list.filter((one) => String(one?.status ?? 'open') === 'open');
}

/**
 * **真正的 note**（**不含旧欠账的兼容投影**）。
 *
 * ★ 为什么分这一层：0.4.0 的欠账在读侧被投影成 note（老账在 goal_note(action:"list") 里看得见、能销），
 *   但**收尾闸挡的是 note**（未完结事项），**欠账由它自己那道闸管**（口径各归各）。
 *   两道闸都算旧欠账 ⇒ 一条旧账会被拒两次、且文案只说「欠账」不说「未完结事项」——
 *   用户按文案去销 note 会发现那条其实是旧账 ⇒ 口径漂移。
 *
 * @param {any[]} notes note 清单（含旧账投影）。
 * @returns {any[]}
 */
export function realNotes(notes) {
    const list = Array.isArray(notes) ? notes : [];
    return list.filter((one) => one?.legacy !== true);
}

/**
 * 从账本条目里归约出 note 清单（**旧欠账也投影在里面** —— 读侧兼容）。
 *
 * ★ 为什么要有这层：账本端口可能**没有** notes 能力（老端口 / 测试桩）⇒
 *   读侧要能自己从 history + debts 归约出来（口径只有一份，就在这里）。
 * ★ 旧欠账（0.4.0 的 promise / owed / loose-end / temp-file）**不迁移、不改写**，
 *   只是读侧投影成 note；它们的 type 只当**内部 source 标签**。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {any[]} [legacyDebts] 旧欠账（已归约的）。
 * @returns {any[]} note 清单。
 */
export function notesFromEntries(entries, legacyDebts = []) {
    const list = Array.isArray(entries) ? entries : [];
    const events = list
        .filter((entry) => String(entry?.kind ?? '') === 'note')
        .map((entry) => ({
            id: String(entry?.note?.id ?? ''),
            event: String(entry?.note?.event ?? 'add'),
            text: String(entry?.note?.text ?? ''),
            cue: entry?.note?.cue ?? null,
            status: String(entry?.note?.status ?? 'open'),
            source: String(entry?.note?.source ?? 'user-request'),
            reason: String(entry?.note?.reason ?? ''),
            fingerprint: String(entry?.note?.fingerprint ?? ''),
            anchor: entry?.note?.anchor ?? null,
            ttlMs: Number(entry?.note?.ttlMs) || 0,
            // ★ **surfaced 随事件流一起归约**（唯一真相 = 账本里的 note 事件）。
            surfaced: normalizeSurfaced(entry?.note?.surfaced),
            at: Number(entry?.at) || 0,
        }));
    const reduced = reduceNotes(events);
    const legacy = (Array.isArray(legacyDebts) ? legacyDebts : []).map((debt) => ({
        id: String(debt?.id ?? ''),
        event: String(debt?.status ?? 'open') === 'open' ? 'add' : 'settle',
        text: String(debt?.content ?? ''),
        cue: null,
        status: String(debt?.status ?? 'open') === 'open' ? 'open' : 'done',
        // ★ 老欠账的 type 只当**内部 source 标签**（不参与判定、不参与召回）。
        source: String(debt?.type ?? 'owed'),
        reason: String(debt?.waiveReason ?? ''),
        fingerprint: '',
        anchor: debt?.anchor ?? null,
        ttlMs: 0,
        surfaced: [],
        at: Number(debt?.at ?? debt?.createdAt) || 0,
        legacy: true,
    }));
    // ★ 同一条 id：**note 事件流说了算**（它更具体：它知道 surfaced / 结算 / 强行收尾）。
    //   旧欠账只补「这条 id 还没有 note 事件」的那些。
    const byId = new Map();
    for (const one of legacy) {
        if (!one?.id) continue;
        byId.set(one.id, one);
    }
    for (const one of reduced) {
        if (!one?.id) continue;
        byId.set(one.id, one);
    }
    return [...byId.values()].sort((a, b) => (Number(a.at) - Number(b.at)));
}

/** 系统临时目录里的验证脚本临时物：自动结清时写进账本的理由（固定文案）。 */
export const TEMP_DIR_ARTIFACT_CLEAR_REASON =
  '系统临时目录里的验证脚本不是待办，自动结清留痕';

/**
 * 这个路径是否在系统临时目录「里面」。
 * - target 必须是非空字符串、且是绝对路径（相对路径一律 false，不按 cwd 猜）。
 * - tmpDir 默认 os.tmpdir()；两边先 path.resolve 再 path.relative。
 * - 严格在目录下：target === tmpDir → false；rel 为 '' 或路径越界 → false。
 * - 坏输入一律 false，不抛错。
 *
 * @param {any} target
 * @param {{tmpDir?: string}} [options]
 * @returns {boolean}
 */
export function isUnderSystemTempDir(target, options = {}) {
    try {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const tmpDir = opts.tmpDir === undefined ? os.tmpdir() : opts.tmpDir;
        if (typeof target !== 'string') return false;
        const trimmed = target.trim();
        if (trimmed === '') return false;
        if (typeof tmpDir !== 'string' || tmpDir.trim() === '') return false;
        if (!path.isAbsolute(trimmed)) return false;
        const base = path.resolve(tmpDir);
        const resolved = path.resolve(trimmed);
        const rel = path.relative(base, resolved);
        if (rel === '') return false;
        if (rel.startsWith('..')) return false;
        if (path.isAbsolute(rel)) return false;
        return true;
    } catch {
        // degrade: 坏输入或坏路径降级为 false，不抛错
        return false;
    }
}

/**
 * 这条 note 是不是「系统临时目录里的临时物」：
 *   note.source === 'temp-artifact'
 *   AND cue.paths 里至少有一条非空路径
 *   AND 所有非空路径都满足 isUnderSystemTempDir(path)。
 * 非对象 / 坏形状一律 false，不抛错。
 *
 * @param {any} note
 * @param {{tmpDir?: string}} [options]
 * @returns {boolean}
 */
export function isSystemTempArtifactNote(note, options = {}) {
    try {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const tmpDir = opts.tmpDir === undefined ? os.tmpdir() : opts.tmpDir;
        if (!note || typeof note !== 'object' || Array.isArray(note)) return false;
        if (note.source !== 'temp-artifact') return false;
        const paths = Array.isArray(note.cue?.paths) ? note.cue.paths : [];
        const nonEmpty = paths
            .map((one) => (typeof one === 'string' ? one.trim() : String(one ?? '').trim()))
            .filter((one) => one !== '');
        if (nonEmpty.length === 0) return false;
        return nonEmpty.every((one) => isUnderSystemTempDir(one, { tmpDir }));
    } catch {
        // degrade: 坏输入或坏路径降级为 false，不抛错
        return false;
    }
}

/**
 * 「还需要用户处理的未结事项」：
 *   filterOpenNotes(notes).filter((note) => !isSystemTempArtifactNote(note, options))
 * 保留既有顺序；不改入参；非数组按 [] 处理。
 *
 * @param {any[]} notes
 * @param {{tmpDir?: string}} [options]
 * @returns {any[]}
 */
export function actionableOpenNotes(notes, options = {}) {
    const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const tmpDir = opts.tmpDir === undefined ? os.tmpdir() : opts.tmpDir;
    return filterOpenNotes(notes).filter((note) => !isSystemTempArtifactNote(note, { tmpDir }));
}
