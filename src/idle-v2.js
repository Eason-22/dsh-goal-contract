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
 *   层1 等待态：**只认宿主给的子代理运行状态** —— 这个会话名下还有子代理正在跑
 *             （调用方把宿主接口读到的 `runningSubagents` 传进来，> 0 才算）
 *             ⇒ verdict=waiting，**这一轮不判空转**。**没有时间窗、也没有轮数/时长预算**：
 *             有 running 就一直等；没有 running（含读不到 / 读失败 → 0）立即回到其它层判定。
 *             ★ 不再看「最近一段时间内有没有派活类工具调用」（2026-12-16 用户纠正：
 *               那是猜的规则，会让没有子代理在跑的会话白等一段时间）；
 *             ★ 也不再看团队任务状态（任务状态≠有没有人在干活；且本插件拿不到可靠来源）。
 *   层2 终态：里程碑全部终态 + 没有自己能做的活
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

// ★★★ 层1（等待态）**没有时间窗常量、也没有轮数/时长预算常量**（2026-12-16 用户纠正后删掉）：
//   · 原来「一段时间内出现过派活类工具调用 ⇒ 等待」整条删掉 —— 那是拿工具调用记录猜有没有人在干活；
//   · 原来配套的轮数/时长预算也一起删掉 —— 它只服务于那条规则；
//   · 现在只看宿主给的子代理运行状态（`runningSubagents > 0`）：有 running 就等，
//     没有 running（含读不到 / 读失败 ⇒ 0）就立即回到其它层判定，不再空等任何时间。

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
/** 等待态（宿主报还有子代理正在跑）—— 不判空转。 */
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
     * ★ 默认 **算** —— 总纲 §5.3 说「待答问题不作为判定空转的依据」：
     *   如果「等人类拍板」不算推进，等人的会话会被层4 判成空转 ——
     *   而那正是历史上 109 次误判里占 52 次的那一类（§3）。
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
 * 易变内容的归一化（时间→<time>、UUID→<uuid>、地址→<addr>、临时路径→<tmp>、数字→#，空白折叠）。
 *
 * ★ 不截断：完整归一化后的文本由调用方决定怎么用 —— 结果指纹再截前 200 字符（指纹长度预算），
 *   报错签名则**整条**使用（见 {@link idleV2ErrorSignature}：固定截断会把「前 100 字符相同、
 *   后面不同」的两个错并成同一个签名）。
 *
 * @param {unknown} text
 * @returns {string}
 */
function idleV2NormalizeVolatile(text) {
    let s = String(text ?? '');
    s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, '<time>');
    s = s.replace(/0x[0-9a-fA-F]+/g, '<addr>');
    s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');
    s = s.replace(/[^\s]*[Tt]emp[^\s]*/g, '<tmp>');
    s = s.replace(/\/tmp\/[^\s]*/g, '<tmp>');
    s = s.replace(/\d+/g, '#');
    return s.replace(/\s+/g, ' ').trim();
}

/**
 * 结果指纹：去掉时间戳、地址、临时路径、随机 id、数字（unwedge S2 口径）。
 *
 * @param {unknown} text
 * @returns {string}
 */
export function idleV2ResultFingerprint(text) {
    return idleV2NormalizeVolatile(text).slice(0, 200);
}

/**
 * 报错签名（unwedge S3 口径）：**只认传入的 isError 标志**，把已确认失败的错误正文归一化。
 *
 * ★★ 不再看正文里的 `[exit code: 1-9]`、error、错误、失败、拒绝、denied 等字样：
 *   那些字样不是「这次调用失败」的证据（普通输出、读到的日志、退出码非 0 的正常命令
 *   都可能带着它们）⇒ 只认宿主明确报告的 `isError === true`，其余一律返回空串。
 * ★ 输入是调用方按确定性位置口径取出的**报错正文**（见 src/activity.js 的 toolErrorTextOf），
 *   本函数不猜哪行像报错、也不做固定长度截断：整条归一化（时间→<time>、UUID→<uuid>、
 *   地址→<addr>、临时路径→<tmp>、数字→#）后整条返回，供层3「同一动作→同一报错」
 *   与轮次控制比较「同一个错」。空 / 取不到正文 ⇒ 空串（调用方按未知兜底）。
 *
 * @param {{text?: string, isError?: boolean}} result
 * @returns {string} 空串 = 这一条没有宿主明确报告失败（或没有错误正文）。
 */
export function idleV2ErrorSignature(result) {
    if (result?.isError !== true) return '';
    const text = String(result?.text ?? '').trim();
    if (text === '') return '';
    return idleV2NormalizeVolatile(text);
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
 * 这次写入**真的落盘**了吗？（只认宿主明确报告这次调用失败 ⇒ 没落盘，不算推进。）
 *
 * ★★ 只认传入的 `isError === true`；不再看正文里的 `[exit code: 1-9]` 或
 *   拒绝/被拦/not allowed/denied/守卫 等字样 —— 退出码非 0 或正文里出现这些词
 *   都不再单独判定「没落盘」，写入是否成功与其它工具调用同一把尺。
 * ★★ 已确认接受的已知代价：**退出码非 0 的写也算落盘（本口径的已知代价）** —— 宿主对
 *   非 0 退出但正常返回的命令报 `isError: false`，这正是「退出码不决定失败」的同一口径；
 *   代价是包着写命令的失败（如命令中途报错）会多算一次推进，削弱层4 燃烧率信号。
 *   真正反复跑同一条命令的原地循环由轮次控制的循环检测负责（阈值/判据不在本模块）。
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
    return hit?.isError !== true;
}

/**
 * 这个工具名算不算「团队派活类调用」？（总纲 §8.1 的五个，前缀可有可无。）
 *
 * ★★ 2026-12-16（t28）：它**只用来判「这一轮有没有推进」**（派活 = 有推进，见
 *   {@link idleV2WindowAdvance}，服务于层4 的燃烧率），**不是等待态的判据**。
 *   等待态只看宿主给的子代理运行状态（`runningSubagents > 0`）——
 *   工具调用记录里出现派活类工具**不再**意味着有人在跑。
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function idleV2IsDispatchTool(name) {
    return IDLE_V2_DISPATCH_TOOL_PATTERN.test(String(name ?? ''));
}

/**
 * 这个工具名算不算「派活类」？（**推进标记**与**层3 跳过集合**必须用同一份判定。）
 *
 * ★★★ R10-F2：以前这两处**各写一份** ——
 *   · 推进标记（{@link idleV2WindowAdvance}）只认 `idleV2IsDispatchTool` + 宿主那个 `subagent`；
 *   · 层3 的跳过集合（{@link idleV2ActionPairs}）**多认**了一个 `*_subagent` 后缀。
 *   ⇒ 像 `defer_execute_subagent` 这种「名字像派活、却不在派活后缀表里」的工具：
 *   **被层3 跳过**（不算重复动作）**却不算推进** ⇒ 反复调用它反而撞上第三条证据
 *   「连续自说自话」⇒ 误判空转（假空转）。
 *   ⇒ 现在两份判定合到这一处（一个决定一条路）：派活类工具**既算推进、也不进层3 重复证据**。
 *
 * @param {unknown} name 工具名。
 * @returns {boolean} true = 算派活类。
 */
function idleV2IsDispatchLikeTool(name) {
    const key = String(name ?? '');
    return idleV2IsDispatchTool(key) || key === 'subagent' || key.endsWith('_subagent');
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
            // ★★★ R10-F2：**派活类**的判定用同一份（与层3 的跳过集合一致）——
            //   名字像派活但不在派活后缀表里的工具（如 `defer_execute_subagent`）
            //   **也算推进** ⇒ 不会因为「被层3 跳过」而反被第三条证据判成空转。
            if (idleV2IsDispatchLikeTool(name)) {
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
        // ★★★ t32 / F3（t30 复审）：**派活类工具不进层3「同一动作→同一观察 / 同一报错」的证据**。
        //   派活在推进口径里算「新派活 = 有推进」（advance=true），但层3 不看推进标记 ——
        //   不跳过的话，反复用同一个派活工具（同名同参同结果）第 1 次就可能被层3 判空转；
        //   而它没有子代理 running 时又不再算等待 ⇒ 单纯派活会被误报成空转。
        //   ⇒ 跳过派活类（含宿主自带的 subagent 入口）。真实重复的非派活动作照常走层3。
        //   ★★ R10-F2：跳过集合与**推进标记**用同一份判定（{@link idleV2IsDispatchLikeTool}）——
        //   否则「被跳过却不算推进」的工具（`*_subagent` 后缀那一类）会反被第三条证据判成空转。
        const callName = String(call?.name ?? '');
        if (idleV2IsDispatchLikeTool(callName)) continue;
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
 * ★★ 2026-12-16（t28）：等待态没有时间窗、也没有轮数/时长预算 ⇒ 状态里不再有 `wait`
 *   （旧状态对象里带的 `wait` 字段会被忽略）。
 *
 * @returns {{burn: {active: boolean}, policy: object}}
 */
export function createIdleV2State() {
    return {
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

/** 合并调用方给的状态（缺的补默认）。旧状态里的 `wait` 字段忽略（等待态已无预算状态）。 */
function mergeIdleV2State(state) {
    const base = createIdleV2State();
    const raw = state && typeof state === 'object' ? state : {};
    const burn = raw.burn && typeof raw.burn === 'object' ? raw.burn : {};
    const policy = raw.policy && typeof raw.policy === 'object' ? raw.policy : {};
    return {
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
 * ★★ 2026-12-16（t28）：层1 等待态**只认** `runningSubagents`（宿主子代理运行状态接口读到的
 *   正在 running 的子代理数，由调用方传进来）。团队任务状态、工具调用记录里的派活类调用
 *   都**不再**判等待（也不再是入参）。
 *
 * @param {{
 *   now?: number,
 *   rounds?: Array<object>,
 *   milestones?: Array<object>,
 *   ownTasks?: Array<object>|null,
 *   runningSubagents?: number,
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
    const rounds = Array.isArray(raw.rounds) ? raw.rounds : [];
    const state = mergeIdleV2State(raw.state);
    const nextState = {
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
    // ★★★ 2026-12-16（t28，用户纠正）：**等待态只有一个来源 —— 宿主给的子代理运行状态**。
    //   `runningSubagents` = 接线层调宿主接口读到的「这个会话名下还有几个子代理正在跑」
    //   （ctx.subagents.rootOf(agent) → listDescendants(root.id) → ctx.agents.get(id).status === 'running'；
    //   见 src/index.js 的 readRunningSubagents）。**只对树根会话采用**，读不到 / 抛错 ⇒ 0。
    //   · 有 running（> 0）⇒ 等待：不判空转、不提示、不拦截；**没有时间窗、也没有轮数/时长预算**
    //     —— 只要还在跑就一直等，跑完了（running=0）当轮就回到其它层判定。
    //   · 没有 running（含读不到 / 读失败 ⇒ 0）⇒ **这里不命中**，立即走层2/3/4（fail-open：
    //     不冒充等待，也就不会因为最近派过活而白等一段时间）。
    //   · **不再看**工具调用记录里的派活类调用、**不再看**团队任务状态 —— 那些是猜的规则：
    //     派了活不代表有人还在跑，任务状态也不等于有没有人在干活。
    const runningSubagents = Math.max(0, Number(raw.runningSubagents) || 0);
    if (runningSubagents > 0) {
        const ev = ['还有 ' + runningSubagents + ' 个子代理正在跑'];
        return idleV2Verdict({
            verdict: IDLE_V2_VERDICT_WAITING,
            layer: IDLE_V2_LAYER_WAITING,
            idle: false,
            evidence: ev,
            reason: '等待态：' + ev.join('；')
                + '（这一轮不判空转、不提示、不拦截；子代理还在跑就一直等，跑完立即恢复判定）',
            burnRate,
            windows,
            confirmed: false,
            hasEvidence: true,
            state: nextState,
        });
    }

    // ── 层2：终态 ───────────────────────────────────────────────────────
    const milestones = Array.isArray(raw.milestones) ? raw.milestones : [];
    const ownWork = idleV2OwnWorkCount(milestones, raw.ownTasks);
    if (milestones.length > 0
        && idleV2AllMilestonesTerminal(milestones)
        && ownWork === 0) {
        return idleV2Verdict({
            verdict: IDLE_V2_VERDICT_TERMINAL,
            layer: IDLE_V2_LAYER_TERMINAL,
            idle: false,
            evidence: [
                '里程碑 ' + milestones.length + ' 项全部终态',
                '没有自己能做的活',
            ],
            reason: '终态：里程碑已全部处于终态、没有自己能做的活 —— '
                + '属于「完成收尾」，按正常结束处理。',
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
            reason: '层3 证据式重复：' + repeat.evidence.join('；'),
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
                + '（阈值 ' + threshold + '）且短窗仍无推进 ⇒ 提示。',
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
            + '（燃烧率 ' + burnRate + '，阈值 ' + threshold + '）。',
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
            ? '等待态（还有子代理正在跑），这一轮不判空转'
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
