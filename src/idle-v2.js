/**
 * 空转判定 v2（施工总纲 §8）—— 四层确定性判定内核。
 *
 * ★★★ 三条硬约束（写在这里就是为了让后来的人别动它）：
 *   ① **纯函数**：不读盘、不调模型、不看时钟。所有的「现在几点」都由调用方通过
 *      `now` 传进来 ⇒ 同输入必然同输出（可复现、可回放、可比对）。
 *   ② **不碰老账本**：判定输入只有会话活动与里程碑状态，**没有「账本有没有新写入」**
 *      这一项（总纲 §8.5 明确不再使用；§1 说这就是老判定最大的错源）。
 *   ③ **不碰待答问题**：「有挂起待答问题」不再作为空转判据（总纲 §5.3 / §8.5）。
 *      本模块**根本没有** pendingQuestions 这个入参 —— 传了也会被忽略。
 *
 * 四层（总纲 §8，从便宜到贵，命中即停）：
 *   层1 等待态：最近 10 分钟内有团队派活类调用，或存在未终态的团队任务
 *             ⇒ verdict=waiting，**这一轮不判空转**（等待预算：连续 12 轮 / 30 分钟）。
 *   层2 终态：里程碑全部终态 + 没有自己能做的活 + 没有在跑的团队任务
 *             ⇒ verdict=terminal（这是「完成收尾」，**不是空转**，文案必须区分）。
 *   层3 证据式重复（**只在同一用户轮内统计**）：同一动作→同一观察 4 次、
 *             同一动作→同一报错 3 次、连续自说自话 3 条、两种动作乒乓 6 个来回。
 *   层4 多窗口 + 迟滞：长窗 8 轮燃烧率（无推进轮占比）> 0.6 **且**短窗（最近 1 轮）
 *             仍无推进才提示；恢复阈值 0.3；提示上限 2 次、有冷却；
 *             停止要四个条件同时成立（停止模式开 + 提示用尽 + 判定被确认 + 有证据）。
 *
 * ★ 「乒乓 6 个来回」的口径：一次「来回」= 动作指纹的一次**切换**（A→B 算 1 次），
 *   所以 6 个来回 = 7 轮在两种动作之间来回切。
 * ★ 「同一动作→同一观察 4 次」按**不同轮次**计（同一轮里重复调同一个工具只算一次）。
 *
 * 与老判定（src/idle-guard.js 的 decideIdleAction）的关系：
 *   本模块**只判、不动节奏**。它给出的 verdict 里带了老节奏认识的字段
 *   （idle / confirmation / codeEvidence.hasEvidence），
 *   所以老 decideIdleAction 可以**一个字不改**直接吃这个 verdict；
 *   新节奏想自己控制提示次数与冷却，用本模块的 decideIdleV2Action（也是纯函数）。
 *   ★ 两者**二选一**，不要同时用（否则提示会算两遍）。
 */

// ════════════════════════════════════════════════════════════════════════════
// 阈值常量（总纲 §8 逐条对应；改这里 = 改判定口径）
// ════════════════════════════════════════════════════════════════════════════

/** 层1：最近多少毫秒内有团队派活类调用 ⇒ 判「等待态」。 */
export const IDLE_V2_WAIT_WINDOW_MS = 10 * 60 * 1000;
/** 层1：等待预算 —— 连续多少轮仍未结束就退出等待态、恢复判定。 */
export const IDLE_V2_WAIT_MAX_ROUNDS = 12;
/** 层1：等待预算 —— 等多久（毫秒）仍未结束就退出等待态、恢复判定。 */
export const IDLE_V2_WAIT_MAX_MS = 30 * 60 * 1000;

/** 层3：同一动作 → 同一观察，反复多少**轮**算卡死。 */
export const IDLE_V2_REPEAT_OBSERVATION_MIN = 4;
/** 层3：同一动作 → 同一报错，反复多少轮算卡死。 */
export const IDLE_V2_REPEAT_ERROR_MIN = 3;
/** 层3：连续自说自话多少条算卡死。 */
export const IDLE_V2_SELF_TALK_MIN = 3;
/** 层3：两种动作来回乒乓多少**次切换**算卡死。 */
export const IDLE_V2_PING_PONG_MIN = 6;

/** 层4：长窗多少轮。 */
export const IDLE_V2_LONG_WINDOW_ROUNDS = 8;
/** 层4：短窗多少轮（长窗的 1/12）。 */
export const IDLE_V2_SHORT_WINDOW_ROUNDS = 1;
/** 层4：触发阈值（燃烧率**超过**它才提示）。 */
export const IDLE_V2_BURN_TRIGGER = 0.6;
/** 层4：恢复阈值（燃烧率降到它以下才解除迟滞）。 */
export const IDLE_V2_BURN_RECOVER = 0.3;

/** 层4：最多提示几次。 */
export const IDLE_V2_MAX_HINTS = 2;
/** 层4：两次提示之间至少隔几轮（冷却）。 */
export const IDLE_V2_HINT_COOLDOWN_ROUNDS = 2;
/** 层4：提示用完后的升级，最多每几轮重复一次。 */
export const IDLE_V2_ESCALATE_REPEAT_ROUNDS = 8;

// ── verdict / layer / action 取值 ──────────────────────────────────────────
/** 判空转。 */
export const IDLE_V2_VERDICT_IDLE = 'idle';
/** 没判空转。 */
export const IDLE_V2_VERDICT_NOT_IDLE = 'not-idle';
/** 等待态（等团队）—— 不判空转。 */
export const IDLE_V2_VERDICT_WAITING = 'waiting';
/** 终态（完成收尾）—— 与 idle 明确区分。 */
export const IDLE_V2_VERDICT_TERMINAL = 'terminal';

/** 哪一层判出来的（0 = 四层都没命中）。 */
export const IDLE_V2_LAYER_NONE = 0;
export const IDLE_V2_LAYER_WAITING = 1;
export const IDLE_V2_LAYER_TERMINAL = 2;
export const IDLE_V2_LAYER_REPEAT = 3;
export const IDLE_V2_LAYER_BURN = 4;

/** 策略动作（与老 idle-guard 的四个动作同名同义）。 */
export const IDLE_V2_ACTION_CONTINUE = 'continue';
export const IDLE_V2_ACTION_HINT = 'hint';
export const IDLE_V2_ACTION_ESCALATE = 'escalate';
export const IDLE_V2_ACTION_STOP = 'stop';

/** 默认参数（可被调用方逐项覆盖）。 */
const IDLE_V2_DEFAULT_OPTIONS = Object.freeze({
    waitWindowMs: IDLE_V2_WAIT_WINDOW_MS,
    waitMaxRounds: IDLE_V2_WAIT_MAX_ROUNDS,
    waitMaxMs: IDLE_V2_WAIT_MAX_MS,
    repeatObservationMin: IDLE_V2_REPEAT_OBSERVATION_MIN,
    repeatErrorMin: IDLE_V2_REPEAT_ERROR_MIN,
    selfTalkMin: IDLE_V2_SELF_TALK_MIN,
    pingPongMin: IDLE_V2_PING_PONG_MIN,
    longWindowRounds: IDLE_V2_LONG_WINDOW_ROUNDS,
    shortWindowRounds: IDLE_V2_SHORT_WINDOW_ROUNDS,
    burnTrigger: IDLE_V2_BURN_TRIGGER,
    burnRecover: IDLE_V2_BURN_RECOVER,
    maxHints: IDLE_V2_MAX_HINTS,
    cooldownRounds: IDLE_V2_HINT_COOLDOWN_ROUNDS,
    escalateRepeatRounds: IDLE_V2_ESCALATE_REPEAT_ROUNDS,
    stopEnabled: true,
    /**
     * 长窗没凑满就不判（证据不足 ⇒ 不提示）。
     * ★ 这是**保守**选择：老判定第 3 轮就敢拦，新口径要 8 轮双窗才动（总纲 §8.4 的本意）。
     */
    requireFullWindow: true,
    /**
     * 「向用户提问并挂起」算不算这一轮有推进。
     * ★ 默认 **算** —— 老口径（measureIdleNoProgress 的第 ② 条）就是这么算的，
     *   而且总纲 §5.3 说「待答问题不作为判定空转的依据」：
     *   如果「等人类拍板」不算推进，等人的会话会被层4 判成空转 ——
     *   而那正是老判定 109 次误判里占 52 次的那一类（§3）。
     * ★ 层3 的「同一动作→同一观察」会把**反复问同一句**照出来，所以这条不会变成
     *   「问一句就假装有进展」的漏洞。
     */
    questionCallsCountAsProgress: true,
});

// ════════════════════════════════════════════════════════════════════════════
// 工具名口径（只作口径参考，代码是新写的）
// ════════════════════════════════════════════════════════════════════════════

/**
 * 团队派活类调用（总纲 §8.1 点名的五类：建任务单 / 改派 / 加人 / 发消息 / 批准）。
 *
 * ★ **认形状不认名字**（本仓上架硬要求，见 test/universality.test.mjs）：
 *   这里只按**后缀**匹配（`…_create_task` / `create_task` / `…_send_message` …），
 *   不写死任何一个具体生态的插件名前缀 —— 换个生态照样认得出来。
 * ★ 建任务单有两种常见后缀（`create_task` 与 `task_create`），都认。
 */
const IDLE_V2_DISPATCH_TOOL_PATTERN = /(^|_)(create_task|task_create|reassign_task|add_member|send_message|approve)$/;
/** 写文件的工具名。 */
const IDLE_V2_WRITE_TOOL_NAMES = new Set([
    'write', 'edit', 'patch', 'create_file', 'create_file_for_write',
    'ops_write', 'ops_edit', 'apply_patch', 'file_write', 'str_replace',
]);
/** 「向用户提问并挂起」的工具名。 */
// ★★★ v5（0.5.0）/ P3-1：v5 的提问工具叫 **`ask`**。
//   表里不登记它 = 「提问」不再算「把球交给用户」⇒ 空转检测把「等用户回答」误判成空转。
// ★★ t59：老名 `goal_ask` 已随 8 个老定义一起下线、**不再注册**（任何新会话都调不出这个名字）
//   ⇒ 从这张表里删掉。旧会话日志里可能还有它，但那是历史记录，不是「现在还会发生的提问」；
//   留着反而会让「这个名字还能用」的错觉继续存在。新面 `ask` 与宿主的
//   `ask_user_question` 两个入口**一个不少**。
const IDLE_V2_QUESTION_TOOL_NAMES = new Set(['goal_ask', 'ask_user_question']);
/** 任务/里程碑的终态取值。 */
const IDLE_V2_TERMINAL_STATUS = new Set([
    'done', 'completed', 'complete', 'closed', 'settled', 'accepted',
    'skipped', 'waived', 'cancelled', 'canceled', 'failed', 'aborted',
]);
/** 团队任务的终态取值。 */
const IDLE_V2_TERMINAL_TASK_STATUS = new Set([
    'done', 'completed', 'complete', 'closed', 'settled',
    'cancelled', 'canceled', 'failed', 'aborted', 'timeout',
]);

// ════════════════════════════════════════════════════════════════════════════
// 小工具（纯函数）
// ════════════════════════════════════════════════════════════════════════════

/** 四舍五入到 4 位（避免浮点噪声让同一输入看起来不一样）。 */
function round4(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 10000) / 10000;
}

/** 稳定序列化（对象键排序 ⇒ 同样的动作永远同一个指纹）。 */
function stableStringify(value) {
    if (value === null || value === undefined) return '';
    if (typeof value !== 'object') return String(value);
    if (Array.isArray(value)) return '[' + value.map((v) => stableStringify(v)).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

/** 调用参数 → 文本（对象用稳定序列化，字符串原样）。 */
function idleV2ArgsText(args) {
    if (args === null || args === undefined) return '';
    if (typeof args === 'string') return args;
    if (typeof args === 'object') return stableStringify(args);
    return String(args);
}

/**
 * 一次工具调用的「动作指纹」：工具名 + 归一化参数（数字全变 #）。
 *
 * @param {{name?: string, args?: unknown}} call
 * @returns {string}
 */
export function idleV2CallSignature(call) {
    const name = String(call?.name ?? '');
    const args = idleV2ArgsText(call?.args).replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 160);
    return name + ':' + args;
}

/**
 * 一轮的「动作指纹」：这一轮所有工具调用的指纹（排序 ⇒ 与调用顺序无关）。
 *
 * @param {{calls?: Array<object>}} round
 * @returns {string} 空串 = 这一轮没调工具。
 */
export function idleV2RoundActionSignature(round) {
    const calls = Array.isArray(round?.calls) ? round.calls : [];
    if (calls.length === 0) return '';
    return calls.map((c) => idleV2CallSignature(c)).sort().join('>');
}

/**
 * 结果指纹：去掉时间戳、地址、临时路径、随机 id、数字（unwedge S2 口径）。
 *
 * @param {unknown} text
 * @returns {string}
 */
export function idleV2ResultFingerprint(text) {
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
 * 报错签名（unwedge S3 口径）：取第一行报错，把数字归一化。
 *
 * @param {{text?: string, isError?: boolean}} result
 * @returns {string} 空串 = 这一条不是报错。
 */
export function idleV2ErrorSignature(result) {
    const text = String(result?.text ?? '');
    const head = text.slice(0, 400);
    const isError = result?.isError === true
        || /\[exit code: [1-9]|error|错误|失败|拒绝|not allowed|denied|unknown tool|未知工具/i.test(head);
    if (!isError) return '';
    const line = text.split('\n').find((l) => /\[exit code: [1-9]|error|错误|失败|拒绝|not allowed|denied|unknown tool|未知工具/i.test(l));
    return String(line ?? head).replace(/\d+/g, '#').trim().slice(0, 100);
}

/**
 * 从一段文本里抠「具体读数 token」（新读数的口径）。
 *
 * ① ≥2 位数字 ② 带扩展名的文件路径 ③ 带下划线的标识符 ④ 7–12 位哈希。
 *
 * @param {unknown} text
 * @returns {Set<string>}
 */
export function idleV2ReadingTokens(text) {
    const s = String(text ?? '');
    const out = new Set();
    for (const m of s.matchAll(/\d{2,}/g)) out.add('#' + m[0]);
    for (const m of s.matchAll(/[\w\-./\\:]+\.(?:js|mjs|json|md|ts|yml|yaml|log|html|jsonl)\b/g)) out.add('F:' + m[0]);
    for (const m of s.matchAll(/\b[a-z]+_[a-z_]+\b/g)) out.add('I:' + m[0]);
    for (const m of s.matchAll(/\b[0-9a-f]{7,12}\b/g)) out.add('H:' + m[0]);
    return out;
}

/**
 * 这一轮写了哪些文件（写文件 = 推进；**只写老账本不算**，总纲 §8.5）。
 *
 * @param {{calls?: Array<object>}} round
 * @returns {Array<{tool: string, path: string, callId: string}>}
 */
export function idleV2WritePaths(round) {
    const out = [];
    const calls = Array.isArray(round?.calls) ? round.calls : [];
    for (const call of calls) {
        const name = String(call?.name ?? '');
        const callId = String(call?.callId ?? '');
        if (IDLE_V2_WRITE_TOOL_NAMES.has(name)) {
            let args = {};
            const raw = call?.args;
            if (raw && typeof raw === 'object') args = raw;
            else {
                try { args = JSON.parse(String(raw ?? '')); } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  args = {}; }
            }
            const p = args.file_path || args.path || args.filePath || args.target || '';
            if (p) out.push({ tool: name, path: String(p), callId });
        } else if (name === 'ops_bash' || name === 'bash') {
            const cmd = idleV2ArgsText(call?.args);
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
 * 这次写入**真的落盘**了吗？（被守卫拒绝 / 非零退出 ⇒ 没落盘，不算推进。）
 *
 * @param {{callId?: string}} write
 * @param {Array<{callId?: string, text?: string, isError?: boolean}>} results
 * @returns {boolean}
 */
export function idleV2WriteLanded(write, results = []) {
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
 * 这个工具名算不算「团队派活类调用」？（总纲 §8.1 的五个，前缀可有可无。）
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function idleV2IsDispatchTool(name) {
    return IDLE_V2_DISPATCH_TOOL_PATTERN.test(String(name ?? ''));
}

/**
 * 一个任务/里程碑是不是终态。
 *
 * @param {object} item
 * @returns {boolean}
 */
export function idleV2IsTerminalItem(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.done === true || item.waived === true || item.skipped === true) return true;
    const status = String(item.status ?? item.state ?? '').trim().toLowerCase();
    if (status === '') return false;
    return IDLE_V2_TERMINAL_STATUS.has(status);
}

/**
 * 一个团队任务是不是终态。
 *
 * @param {object} task
 * @returns {boolean}
 */
export function idleV2IsTerminalTask(task) {
    if (!task || typeof task !== 'object') return false;
    if (task.done === true) return true;
    const status = String(task.status ?? task.state ?? '').trim().toLowerCase();
    if (status === '') return false;
    return IDLE_V2_TERMINAL_TASK_STATUS.has(status);
}

// ════════════════════════════════════════════════════════════════════════════
// 层1：等待态
// ════════════════════════════════════════════════════════════════════════════

/**
 * 最近窗口内的团队派活类调用。
 *
 * ★ 没有时间戳的调用**保守当成刚刚**（宁漏不误停：等一等比误停好）。
 *
 * @param {Array<object>} rounds 会话轮次（按时间正序）。
 * @param {Array<object>|null} teamCalls 单独的派活调用流水（可选）。
 * @param {number} now 当前时刻（毫秒）。
 * @param {number} windowMs 窗口长度（毫秒）。
 * @returns {Array<{name: string, at: number|null}>}
 */
export function idleV2DispatchCalls(rounds = [], teamCalls = null, now = 0, windowMs = IDLE_V2_WAIT_WINDOW_MS) {
    const out = [];
    const since = Number(now) - Number(windowMs);
    const push = (name, at) => {
        const n = String(name ?? '');
        if (!idleV2IsDispatchTool(n)) return;
        const t = Number(at);
        const hasTime = Number.isFinite(t);
        if (hasTime && t < since) return;
        out.push({ name: n, at: hasTime ? t : null });
    };
    if (Array.isArray(teamCalls)) {
        for (const c of teamCalls) push(c?.name ?? c?.tool, c?.at ?? c?.timestamp ?? c?.ts);
    }
    const list = Array.isArray(rounds) ? rounds : [];
    for (const r of list) {
        const calls = Array.isArray(r?.calls) ? r.calls : [];
        for (const c of calls) push(c?.name, c?.at ?? c?.timestamp ?? r?.at);
    }
    return out;
}

/**
 * 还有几个未终态的团队任务。
 *
 * @param {Array<object>|null} teamTasks
 * @returns {number}
 */
export function idleV2OpenTeamTasks(teamTasks) {
    if (!Array.isArray(teamTasks)) return 0;
    return teamTasks.filter((t) => !idleV2IsTerminalTask(t)).length;
}

// ════════════════════════════════════════════════════════════════════════════
// 层2：终态
// ════════════════════════════════════════════════════════════════════════════

/**
 * 里程碑是不是**全部**终态。
 *
 * ★ 「等人类拍板」但还没终态的里程碑**不算终态** —— 目标还没完，不能说完成。
 *
 * @param {Array<object>} milestones
 * @returns {boolean}
 */
export function idleV2AllMilestonesTerminal(milestones = []) {
    const list = Array.isArray(milestones) ? milestones : [];
    if (list.length === 0) return false;
    return list.every((m) => idleV2IsTerminalItem(m));
}

/**
 * 「自己能做的活」还有几件。
 *
 * @param {Array<object>} milestones
 * @param {Array<object>|null} ownTasks 调用方给的「自己的活」（给了就以它为准）。
 * @returns {number}
 */
export function idleV2OwnWorkCount(milestones = [], ownTasks = null) {
    if (Array.isArray(ownTasks)) {
        return ownTasks.filter((t) => !idleV2IsTerminalTask(t)).length;
    }
    const list = Array.isArray(milestones) ? milestones : [];
    return list.filter((m) => !idleV2IsTerminalItem(m) && m?.needsHuman !== true).length;
}

// ════════════════════════════════════════════════════════════════════════════
// 推进（无推进轮的定义，总纲 §8.4）
// ════════════════════════════════════════════════════════════════════════════

/**
 * 逐轮算「这一轮有没有推进」。
 *
 * ★ 无推进轮 = 没有新里程碑、没有新写入、没有新派活、没有新读数（总纲 §8.4）。
 * ★ **老账本的新写入不算推进**（总纲 §8.5：那是老判定最大的错源）。
 * ★ 「新读数」= 工具结果里出现了前面几轮没出现过的 token（同一轮内重复出现仍算新）。
 *
 * @param {Array<object>} rounds 会话轮次（按时间正序）。
 * @param {object} [options] 判定参数（`questionCallsCountAsProgress` 等）。
 * @returns {Array<{turn: number, advance: boolean, why: string[]}>}
 */
export function idleV2WindowAdvance(rounds = [], options = {}) {
    const opts = { ...IDLE_V2_DEFAULT_OPTIONS, ...(options && typeof options === 'object' ? options : {}) };
    const list = Array.isArray(rounds) ? rounds : [];
    const seen = new Set();
    const out = [];
    for (const round of list) {
        const calls = Array.isArray(round?.calls) ? round.calls : [];
        const results = Array.isArray(round?.results) ? round.results : [];
        const why = [];
        let advance = false;
        // ★ 采集层已经算好推进标记时，**以它为准**（避免两套口径打架）。
        if (typeof round?.advance === 'boolean') {
            advance = round.advance;
            if (advance) why.push('采集层给的推进标记');
        }
        if (round?.newMilestone === true || Number(round?.milestonesAdded ?? 0) > 0) {
            advance = true; why.push('新里程碑');
        }
        if (round?.newDispatch === true) {
            advance = true; why.push('新派活');
        }
        for (const call of calls) {
            const name = String(call?.name ?? '');
            if (idleV2IsDispatchTool(name) || name === 'subagent') {
                advance = true; why.push('新派活:' + name);
            }
        }
        if (opts.questionCallsCountAsProgress) {
            if (round?.newQuestion === true) {
                advance = true; why.push('向用户提问');
            } else {
                for (const call of calls) {
                    if (!IDLE_V2_QUESTION_TOOL_NAMES.has(String(call?.name ?? ''))) continue;
                    advance = true; why.push('向用户提问:' + String(call?.name ?? ''));
                }
            }
        }
        const writes = idleV2WritePaths(round).filter((w) => idleV2WriteLanded(w, results));
        if (writes.length > 0) {
            advance = true; why.push('新写入×' + writes.length);
        }
        const tokens = idleV2ReadingTokens(results.map((r) => r?.text ?? '').join('\n'));
        const fresh = [...tokens].filter((t) => !seen.has(t));
        if (fresh.length > 0) {
            advance = true; why.push('新读数×' + fresh.length);
        }
        for (const t of tokens) seen.add(t);
        out.push({ turn: Number(round?.turn ?? -1), advance, why });
    }
    return out;
}

// ════════════════════════════════════════════════════════════════════════════
// 层3：证据式重复（只在同一用户轮内统计）
// ════════════════════════════════════════════════════════════════════════════

/**
 * 把轮次按「同一个用户轮」分组。
 *
 * ★ 分组口径：轮次带 `userTurn`（用户轮 id）就按它分；带 `userInput: true`
 *   就说明这是一个新用户轮的开始；都没有 ⇒ 沿用上一轮的分组。
 *
 * @param {Array<object>} rounds
 * @returns {Array<{key: string, rounds: Array<object>}>}
 */
export function idleV2UserTurnGroups(rounds = []) {
    const list = Array.isArray(rounds) ? rounds : [];
    const groups = [];
    let current = null;
    for (let i = 0; i < list.length; i++) {
        const round = list[i];
        const explicit = round?.userTurn ?? round?.userTurnId;
        let key;
        if (explicit !== undefined && explicit !== null && String(explicit) !== '') {
            key = 'ut:' + String(explicit);
        } else if (round?.userInput === true) {
            key = 'ut@' + i;
        } else {
            key = current ? current.key : 'ut@0';
        }
        if (!current || current.key !== key) {
            current = { key, rounds: [], startIndex: i };
            groups.push(current);
        }
        current.rounds.push(round);
    }
    return groups;
}

/** 一轮里「动作 → 观察/报错」的配对。 */
function idleV2ActionPairs(round, kind) {
    const calls = Array.isArray(round?.calls) ? round.calls : [];
    const results = Array.isArray(round?.results) ? round.results : [];
    const out = [];
    for (const call of calls) {
        const callId = String(call?.callId ?? '');
        if (callId === '') continue;
        const result = results.find((r) => String(r?.callId ?? '') === callId);
        if (!result) continue;
        const sig = kind === 'error' ? idleV2ErrorSignature(result) : idleV2ResultFingerprint(result?.text ?? '');
        if (!sig) continue;
        const action = idleV2CallSignature(call);
        out.push({ key: action + ' ⇒ ' + sig, action, sig });
    }
    return out;
}

/**
 * 乒乓计数：连续轮次里，动作指纹在**两种**之间来回切的次数。
 *
 * @param {Array<string>} sigs 每轮的动作指纹。
 * @returns {number}
 */
export function idleV2PingPongSwitches(sigs = []) {
    const list = (Array.isArray(sigs) ? sigs : []).filter((s) => String(s ?? '') !== '');
    let best = 0;
    let i = 0;
    while (i < list.length) {
        const distinct = new Set();
        const seg = [];
        let j = i;
        while (j < list.length) {
            const s = list[j];
            if (distinct.size === 2 && !distinct.has(s)) break;
            distinct.add(s);
            seg.push(s);
            j++;
        }
        let switches = 0;
        for (let k = 1; k < seg.length; k++) if (seg[k] !== seg[k - 1]) switches++;
        if (switches > best) best = switches;
        if (j > i) i = j; else i++;
    }
    return best;
}

/**
 * 层3：找证据式重复（四种模式）。
 *
 * @param {Array<object>} rounds
 * @param {Array<object>|null} advance 预先算好的逐轮推进（不给就自己算）。
 * @param {object} [options]
 * @returns {{hits: Array<object>, evidence: string[]}}
 */
export function idleV2RepeatEvidence(rounds = [], advance = null, options = {}) {
    const opts = { ...IDLE_V2_DEFAULT_OPTIONS, ...(options && typeof options === 'object' ? options : {}) };
    const list = Array.isArray(rounds) ? rounds : [];
    const adv = Array.isArray(advance) ? advance : idleV2WindowAdvance(list, opts);
    const groups = idleV2UserTurnGroups(list);
    const hits = [];
    const evidence = [];
    for (const group of groups) {
        const rs = group.rounds;
        // ① 同一动作 → 同一观察，反复（按**不同轮次**计）
        const obsCount = new Map();
        for (const r of rs) {
            const inThisRound = new Set();
            for (const pair of idleV2ActionPairs(r, 'observation')) {
                if (inThisRound.has(pair.key)) continue;
                inThisRound.add(pair.key);
                obsCount.set(pair.key, (obsCount.get(pair.key) ?? 0) + 1);
            }
        }
        for (const [key, count] of obsCount) {
            if (count >= opts.repeatObservationMin) {
                hits.push({ pattern: 'same-observation', group: group.key, count, detail: key });
                evidence.push('同一动作→同一观察反复 ' + count + ' 次：' + key.slice(0, 120));
            }
        }
        // ② 同一动作 → 同一报错，反复
        const errCount = new Map();
        for (const r of rs) {
            const inThisRound = new Set();
            for (const pair of idleV2ActionPairs(r, 'error')) {
                if (inThisRound.has(pair.key)) continue;
                inThisRound.add(pair.key);
                errCount.set(pair.key, (errCount.get(pair.key) ?? 0) + 1);
            }
        }
        for (const [key, count] of errCount) {
            if (count >= opts.repeatErrorMin) {
                hits.push({ pattern: 'same-error', group: group.key, count, detail: key });
                evidence.push('同一动作→同一报错反复 ' + count + ' 次：' + key.slice(0, 120));
            }
        }
        // ③ 连续自说自话（无用户输入、无实质推进）
        let streak = 0;
        let best = 0;
        for (let i = 0; i < rs.length; i++) {
            const r = rs[i];
            const noUser = r?.userInput !== true;
            // ★ adv 是**全局**逐轮推进表 ⇒ 这里要用组内起点换算成全局下标
            //   （否则第二个用户轮会拿第一个用户轮的推进标记来判）。
            const noAdvance = adv[group.startIndex + i]?.advance !== true;
            if (noUser && noAdvance) {
                streak++;
                if (streak > best) best = streak;
            } else {
                streak = 0;
            }
        }
        if (best >= opts.selfTalkMin) {
            hits.push({ pattern: 'self-talk', group: group.key, count: best });
            evidence.push('连续自说自话 ' + best + ' 条（无用户输入、无实质推进）');
        }
        // ④ 两种动作来回乒乓
        const switches = idleV2PingPongSwitches(rs.map((r) => idleV2RoundActionSignature(r)));
        if (switches >= opts.pingPongMin) {
            hits.push({ pattern: 'ping-pong', group: group.key, count: switches });
            evidence.push('两种动作来回乒乓 ' + switches + ' 个来回');
        }
    }
    return { hits, evidence };
}

// ════════════════════════════════════════════════════════════════════════════
// 层4：多窗口 + 迟滞
// ════════════════════════════════════════════════════════════════════════════

/**
 * 长窗 / 短窗的燃烧率。
 *
 * ★ 燃烧率 = 窗口里「无推进轮」的占比（总纲 §8.4）。
 *
 * @param {Array<object>} advance 逐轮推进结果。
 * @param {object} [options]
 * @returns {{full: boolean, long: {rounds: number, noAdvance: number, rate: number}, short: {rounds: number, noAdvance: number, rate: number}}}
 */
export function idleV2BurnWindows(advance = [], options = {}) {
    const opts = { ...IDLE_V2_DEFAULT_OPTIONS, ...(options && typeof options === 'object' ? options : {}) };
    const list = Array.isArray(advance) ? advance : [];
    const longSlice = list.slice(-opts.longWindowRounds);
    const shortSlice = list.slice(-opts.shortWindowRounds);
    const countNo = (arr) => arr.filter((x) => x?.advance !== true).length;
    const longNo = countNo(longSlice);
    const shortNo = countNo(shortSlice);
    return {
        full: list.length >= opts.longWindowRounds,
        long: {
            rounds: longSlice.length,
            noAdvance: longNo,
            rate: round4(longSlice.length ? longNo / longSlice.length : 0),
        },
        short: {
            rounds: shortSlice.length,
            noAdvance: shortNo,
            rate: round4(shortSlice.length ? shortNo / shortSlice.length : 0),
        },
    };
}

// ════════════════════════════════════════════════════════════════════════════
// 状态
// ════════════════════════════════════════════════════════════════════════════

/**
 * 新建一份判定状态（每个会话一份；JSON 安全 ⇒ -1 表示「还没有」）。
 *
 * @returns {{wait: {rounds: number, startedAt: number|null}, burn: {active: boolean}, policy: object}}
 */
export function createIdleV2State() {
    return {
        wait: { rounds: 0, startedAt: null },
        burn: { active: false },
        policy: createIdleV2PolicyState(),
    };
}

/**
 * 新建一份策略状态（提示次数、冷却、上次升级）。
 *
 * @returns {{consecutive: number, hintsUsed: number, lastHintAt: number, lastEscalateAt: number}}
 */
export function createIdleV2PolicyState() {
    return { consecutive: 0, hintsUsed: 0, lastHintAt: -1, lastEscalateAt: -1 };
}

/** 合并调用方给的状态（缺的补默认）。 */
function mergeIdleV2State(state) {
    const base = createIdleV2State();
    const raw = state && typeof state === 'object' ? state : {};
    const wait = raw.wait && typeof raw.wait === 'object' ? raw.wait : {};
    const burn = raw.burn && typeof raw.burn === 'object' ? raw.burn : {};
    const policy = raw.policy && typeof raw.policy === 'object' ? raw.policy : {};
    return {
        wait: {
            rounds: Math.max(0, Number(wait.rounds) || 0),
            // ★★★ t82（t60 验证 V1 的 D1 红灯根因）：`null` / `undefined` 必须**原样保住**。
            //   `Number(null)` 是 **0**（不是 NaN！）⇒ 以前这句
            //   `Number.isFinite(Number(wait.startedAt)) ? Number(wait.startedAt) : null`
            //   把「还没开始等」的 null 变成了 0 ⇒ 等待预算里 `elapsed = now - 0`
            //   = 一百多年 ⇒ `overBudget` 永远为真 ⇒ **层1「等待态」永远被跳过**
            //   （真机路径上 verdict 恒为 not-idle，等待态等于不存在）。
            //   ⇒ 只有「既不是 null 也不是 undefined」时才当数字用。
            startedAt: (wait.startedAt === null || wait.startedAt === undefined)
                ? null
                : (Number.isFinite(Number(wait.startedAt)) ? Number(wait.startedAt) : null),
        },
        burn: { active: burn.active === true },
        policy: { ...base.policy, ...policy },
    };
}

// ════════════════════════════════════════════════════════════════════════════
// 判定主体
// ════════════════════════════════════════════════════════════════════════════

/** 组装标准形状的 verdict。 */
function idleV2Verdict({
    verdict, layer, idle = false, evidence = [], reason = '',
    burnRate = null, windows = null, confirmed = false, hasEvidence = false, state = null,
}) {
    const ev = Array.isArray(evidence) ? evidence.filter((x) => String(x ?? '') !== '') : [];
    return {
        verdict,
        layer,
        idle: idle === true,
        evidence: ev,
        reason: String(reason ?? ''),
        burnRate: typeof burnRate === 'number' && Number.isFinite(burnRate) ? burnRate : null,
        windows: windows ?? null,
        confirmed: confirmed === true,
        hasEvidence: hasEvidence === true,
        // ★ 与老 decideIdleAction 兼容的字段：老节奏可以**一个字不改**直接吃这个 verdict。
        confirmation: confirmed === true ? 'structural' : 'none',
        codeEvidence: { hasEvidence: hasEvidence === true, signals: ev },
        state,
    };
}

/**
 * ★★★ 四层空转判定（总纲 §8）。
 *
 * ★ 纯函数：不读盘、不调模型、不看时钟（`now` 由调用方给）⇒ 同输入同输出。
 * ★ **不接** pendingQuestions / 账本写入数 —— 这两样按总纲 §5.3 / §8.5 不再是判据。
 *
 * @param {{
 *   now?: number,
 *   rounds?: Array<object>,
 *   milestones?: Array<object>,
 *   ownTasks?: Array<object>|null,
 *   teamTasks?: Array<object>|null,
 *   teamCalls?: Array<object>|null,
 *   state?: object|null,
 *   options?: object,
 * }} input
 * @returns {{
 *   verdict: string, layer: number, idle: boolean, evidence: string[], reason: string,
 *   burnRate: number|null, windows: object|null, confirmed: boolean, hasEvidence: boolean,
 *   confirmation: string, codeEvidence: object, state: object,
 * }}
 */
export function detectIdleV2(input = {}) {
    const raw = input && typeof input === 'object' ? input : {};
    const opts = { ...IDLE_V2_DEFAULT_OPTIONS, ...(raw.options && typeof raw.options === 'object' ? raw.options : {}) };
    const now = Number.isFinite(Number(raw.now)) ? Number(raw.now) : 0;
    const rounds = Array.isArray(raw.rounds) ? raw.rounds : [];
    const state = mergeIdleV2State(raw.state);
    const nextState = {
        wait: { rounds: 0, startedAt: null },
        burn: { active: state.burn.active },
        policy: { ...state.policy },
    };

    // 逐轮推进 + 双窗（纯计算，先算好给每层用）
    const advance = idleV2WindowAdvance(rounds, opts);
    const windows = idleV2BurnWindows(advance, opts);
    const burnRate = windows.long.rate;
    // ★ 迟滞状态先算好：燃烧率掉到恢复阈值以下就把「已触发」复位 ——
    //   哪一层先返回都带着这份最新状态（不然层3 先命中时复位会丢）。
    let burnActive = state.burn.active;
    if (burnActive && burnRate <= opts.burnRecover) burnActive = false;
    const burnThreshold = burnActive ? opts.burnRecover : opts.burnTrigger;
    nextState.burn = { active: burnActive };

    // ── 层1：等待态 ──────────────────────────────────────────────────────
    const dispatch = idleV2DispatchCalls(rounds, raw.teamCalls, now, opts.waitWindowMs);
    const openTeamTasks = idleV2OpenTeamTasks(raw.teamTasks);
    // ★★ 2026-12-15（t10，用户拍板）：**还有子代理正在跑 ⇒ 一直算等待**。
    //   · 口径 = 宿主提供的**子代理运行状态**（子代理树 + 每个成员的实时 running 状态），
    //     **不认任何生态名**、也**不看「任务状态」**（任务可能永远完不成 ⇒ 不能拿它当等待的依据）。
    //   · 这条**不受等待预算**（12 轮 / 30 分钟）限制 —— 用户要的是
    //     「子代理还在跑，就一直算等待、不判空转、不提示、不拦截」；
    //     否则过了 30 分钟又会被判空转，等于没修。
    //   · 「10 分钟内有派活调用」那条**保持原样**（仍受预算约束，见下面那段）。
    //   · 没有子代理在跑（树空 / 全是 inactive）⇒ 这里不命中 ⇒ 恢复正常判定（层2/3/4 照旧）。
    const runningSubagents = Math.max(0, Number(raw.runningSubagents) || 0);
    if (runningSubagents > 0) {
        const ev = ['还有 ' + runningSubagents + ' 个子代理正在跑'];
        return idleV2Verdict({
            verdict: IDLE_V2_VERDICT_WAITING,
            layer: IDLE_V2_LAYER_WAITING,
            idle: false,
            evidence: ev,
            reason: '等待态：' + ev.join('；')
                + '（这一轮不判空转、不提示、不拦截；**不受等待预算限制** —— 子代理还在跑就一直等）',
            burnRate,
            windows,
            confirmed: false,
            hasEvidence: true,
            state: nextState,
        });
    }
    let waitNote = '';
    if (dispatch.length > 0 || openTeamTasks > 0) {
        const waitRounds = state.wait.rounds + 1;
        const startedAt = state.wait.startedAt === null ? now : state.wait.startedAt;
        const elapsed = now - startedAt;
        const overBudget = waitRounds >= opts.waitMaxRounds || elapsed >= opts.waitMaxMs;
        if (!overBudget) {
            nextState.wait = { rounds: waitRounds, startedAt };
            const ev = [];
            if (dispatch.length > 0) {
                ev.push('最近 ' + Math.round(opts.waitWindowMs / 60000) + ' 分钟内有团队派活类调用：'
                    + [...new Set(dispatch.map((d) => d.name))].join('、'));
            }
            if (openTeamTasks > 0) ev.push('还有 ' + openTeamTasks + ' 个未终态的团队任务');
            return idleV2Verdict({
                verdict: IDLE_V2_VERDICT_WAITING,
                layer: IDLE_V2_LAYER_WAITING,
                idle: false,
                evidence: ev,
                reason: '等待态：' + ev.join('；') + '（这一轮不判空转；等待预算 '
                    + opts.waitMaxRounds + ' 轮 / ' + Math.round(opts.waitMaxMs / 60000) + ' 分钟）',
                burnRate,
                windows,
                confirmed: false,
                hasEvidence: ev.length > 0,
                state: nextState,
            });
        }
        // ★ 等待预算用完 ⇒ **退出等待态、恢复判定**（防「永远在等」）。
        waitNote = '（等待预算已用尽：连续 ' + waitRounds + ' 轮 / '
            + Math.round(elapsed / 60000) + ' 分钟仍未结束 ⇒ 退出等待态，恢复判定）';
    }

    // ── 层2：终态 ───────────────────────────────────────────────────────
    const milestones = Array.isArray(raw.milestones) ? raw.milestones : [];
    const ownWork = idleV2OwnWorkCount(milestones, raw.ownTasks);
    if (milestones.length > 0
        && idleV2AllMilestonesTerminal(milestones)
        && ownWork === 0
        && openTeamTasks === 0) {
        return idleV2Verdict({
            verdict: IDLE_V2_VERDICT_TERMINAL,
            layer: IDLE_V2_LAYER_TERMINAL,
            idle: false,
            evidence: [
                '里程碑 ' + milestones.length + ' 项全部终态',
                '没有自己能做的活',
                '没有在跑的团队任务',
            ],
            reason: '终态：里程碑已全部处于终态、没有自己能做的活、没有在跑的团队任务 —— '
                + '属于「完成收尾」，按正常结束处理。' + waitNote,
            burnRate,
            windows,
            confirmed: false,
            hasEvidence: true,
            state: nextState,
        });
    }

    // ── 层3：证据式重复（只在同一用户轮内统计）─────────────────────────
    const repeat = idleV2RepeatEvidence(rounds, advance, opts);
    if (repeat.hits.length > 0) {
        return idleV2Verdict({
            verdict: IDLE_V2_VERDICT_IDLE,
            layer: IDLE_V2_LAYER_REPEAT,
            idle: true,
            evidence: repeat.evidence,
            reason: '层3 证据式重复：' + repeat.evidence.join('；') + waitNote,
            burnRate,
            windows,
            confirmed: true,
            hasEvidence: true,
            state: nextState,
        });
    }

    // ── 层4：多窗口 + 迟滞 ──────────────────────────────────────────────
    const threshold = burnThreshold;
    const windowReady = opts.requireFullWindow ? windows.full : true;
    const shortNoProgress = windows.short.rounds > 0 && windows.short.noAdvance > 0;
    const burnFires = windowReady && burnRate > threshold && shortNoProgress;
    nextState.burn = { active: burnActive || burnFires };
    if (burnFires) {
        const ev = [
            '长窗 ' + windows.long.rounds + ' 轮燃烧率 ' + burnRate
                + '（无推进 ' + windows.long.noAdvance + ' 轮）',
            '短窗最近 ' + windows.short.rounds + ' 轮仍无推进',
        ];
        return idleV2Verdict({
            verdict: IDLE_V2_VERDICT_IDLE,
            layer: IDLE_V2_LAYER_BURN,
            idle: true,
            evidence: ev,
            reason: '层4 多窗口：长窗 ' + windows.long.rounds + ' 轮燃烧率 ' + burnRate
                + '（阈值 ' + threshold + '）且短窗仍无推进 ⇒ 提示。' + waitNote,
            burnRate,
            windows,
            confirmed: true,
            hasEvidence: true,
            state: nextState,
        });
    }

    // ── 四层都没命中 ────────────────────────────────────────────────────
    return idleV2Verdict({
        verdict: IDLE_V2_VERDICT_NOT_IDLE,
        layer: IDLE_V2_LAYER_NONE,
        idle: false,
        evidence: [],
        reason: '四层都没命中：没有等待态、没有终态、没有证据式重复，双窗也没到阈值'
            + '（燃烧率 ' + burnRate + '，阈值 ' + threshold + '）。' + waitNote,
        burnRate,
        windows,
        confirmed: false,
        hasEvidence: false,
        state: nextState,
    });
}

// ════════════════════════════════════════════════════════════════════════════
// 策略层：提示 → 升级 → 停止（总纲 §8.4）
// ════════════════════════════════════════════════════════════════════════════

/**
 * 提示文案（第几次）。
 *
 * @param {number} n
 * @returns {string}
 */
export function idleV2HintText(n) {
    const index = Number(n) || 1;
    if (index <= 1) {
        return '【空转提醒】最近几轮在重复同一件事，没有产生新的推进。'
            + '换一个做法试试：做一件能推进的事，或者明确说清在等谁拍板。';
    }
    if (index === 2) {
        return '【空转提醒·第二次】已经提醒过一次，最近几轮仍然没有新的推进。'
            + '确实没有能做的事，就列清需要拍板的具体事项；还有能做的事，就换一个动作继续。';
    }
    return '【空转升级】已经连续多轮没有新的产出，两次提醒也用完了。'
        + '请立刻给出下一步：要么做一件能推进的事，要么明确说明需要拍板的具体事项。';
}

/**
 * ★ 判定命中之后做什么（提示上限 2 次 + 冷却 + 停止四条件）。
 *
 * ★ 与老 decideIdleAction 同一套形状，但**独立**（新口径的冷却是 2 轮，
 *   老口径用户拍板的是 0）。**二选一，别同时用。**
 *
 * @param {{verdict?: object, policy?: object|null, stopEnabled?: boolean, options?: object}} input
 * @returns {{action: string, hintText: string, reason: string, state: object, conditions?: object}}
 */
export function decideIdleV2Action({ verdict = null, policy = null, stopEnabled = true, options = {} } = {}) {
    const opts = { ...IDLE_V2_DEFAULT_OPTIONS, ...(options && typeof options === 'object' ? options : {}) };
    const base = createIdleV2PolicyState();
    const st = { ...base, ...(policy && typeof policy === 'object' ? policy : {}) };
    // 不是空转 ⇒ 循环断了 ⇒ 提示计数归零（与老节奏同一口径）。
    if (!verdict || verdict.idle !== true) {
        const reason = verdict?.verdict === IDLE_V2_VERDICT_WAITING
            ? '等待态（等团队），这一轮不判空转'
            : verdict?.verdict === IDLE_V2_VERDICT_TERMINAL
                ? '终态：已完成收尾，按正常结束处理'
                : '不是空转';
        return { action: IDLE_V2_ACTION_CONTINUE, hintText: '', reason, state: createIdleV2PolicyState() };
    }
    st.consecutive = (Number(st.consecutive) || 0) + 1;
    const n = st.consecutive;
    const hintsUsed = Math.max(0, Number(st.hintsUsed) || 0);
    const lastHintAt = Number.isFinite(Number(st.lastHintAt)) ? Number(st.lastHintAt) : -1;
    const lastEscalateAt = Number.isFinite(Number(st.lastEscalateAt)) ? Number(st.lastEscalateAt) : -1;
    // ── ① 提示阶段：上限 2 次、两次之间有冷却 ──
    if (hintsUsed < opts.maxHints) {
        if (lastHintAt >= 0 && n - lastHintAt < opts.cooldownRounds) {
            return {
                action: IDLE_V2_ACTION_CONTINUE,
                hintText: '',
                reason: '提示冷却中（两次提示至少隔 ' + opts.cooldownRounds + ' 轮）',
                state: st,
            };
        }
        st.hintsUsed = hintsUsed + 1;
        st.lastHintAt = n;
        return {
            action: IDLE_V2_ACTION_HINT,
            hintText: idleV2HintText(st.hintsUsed),
            reason: '第 ' + st.hintsUsed + ' 次提示（连续判定 ' + n + ' 次）',
            state: st,
        };
    }
    // ── ② 提示用完 ⇒ 升级（最多每 N 轮重复一次）──
    if (lastEscalateAt >= 0 && n - lastEscalateAt < opts.escalateRepeatRounds) {
        return {
            action: IDLE_V2_ACTION_CONTINUE,
            hintText: '',
            reason: '升级冷却中（每 ' + opts.escalateRepeatRounds + ' 轮最多一次）',
            state: st,
        };
    }
    st.lastEscalateAt = n;
    // ── ③ 停止的四个条件（必须**同时**成立）──
    const conditions = {
        stopMode: stopEnabled !== false && opts.stopEnabled !== false,
        hintsUsed: st.hintsUsed >= opts.maxHints,
        confirmed: verdict.confirmed === true,
        evidence: verdict.hasEvidence === true,
    };
    const all = conditions.stopMode && conditions.hintsUsed && conditions.confirmed && conditions.evidence;
    const why = 'stopMode=' + conditions.stopMode
        + ',hintsUsed=' + conditions.hintsUsed
        + ',confirmed=' + conditions.confirmed
        + ',evidence=' + conditions.evidence;
    if (all) {
        return {
            action: IDLE_V2_ACTION_STOP,
            hintText: '',
            reason: '四个条件全中（' + why + '）',
            state: st,
            conditions,
        };
    }
    return {
        action: IDLE_V2_ACTION_ESCALATE,
        hintText: idleV2HintText(3),
        reason: '升级（未满足停止条件：' + why + '）',
        state: st,
        conditions,
    };
}
