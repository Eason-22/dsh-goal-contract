/**
 * 空转哨兵（idle guard）—— **节奏层 + 暂停动作**（老判定已下架 · t35）。
 *
 * ★★★ 2026-12-16（用户拍板「A 下架老判定（legacy）」）：这个文件以前是**两套判定**住在一起 ——
 *   · **老引擎**（~1400 行）：`judgeIdleTurn`（调抽取模型判空转）、它的提示词/解析/盲测、
 *     `structuralIdleVerdict`（结构判据）、三轮窗口读取（`readIdleWindowRounds`）、
 *     `judgeIdleWindow`（语义窗口）、`idleCodeEvidence`（代码层证据）……
 *   · **节奏层**（~600 行，现在留下的）：「先提示后停」的策略（四档节奏、提示/升级/拦截）、
 *     空转拦截开关与节奏档位的读写（`idle-rhythm.json`）、`disarmNativeGoal`（暂停原生目标）、
 *     `IDLE_STOP_MESSAGE`（暂停提示原文）、`takeIdleNotice`（下一轮开头念的那句）。
 *   ⇒ **老引擎已随 t34 一起下线**（运行层 `src/detect-runtime.js` 是现在唯一的判定），
 *     这里只留**节奏层**（判定结论由运行层给，节奏/拦截动作在这里）。
 *
 * ★ 为什么节奏层要留下（它不是「老判定」）：
 *   判据（判不判空转）归**新判定**；但「判成空转之后怎么提示、提示几次、第几轮拦截」
 *   是**用户可配的节奏**（设置页四档 + `idle.stop` 开关）⇒ 它是**产品能力**，不是老引擎。
 *
 * ★ 判据口径只在这一处：新判定（`src/detect-runtime.js`）复用这里的
 *   `decideIdleAction`（老节奏那四个条件：① stop 开着 ② 提示用完 ③ 判定被确认 ④ 代码层有证据）
 *   —— **判定与动作分开**（运行层判、这里做动作）。
 */

// ★★ t13：**等待态**的 verdict 常量（idle-v2 的层1：只认宿主子代理运行状态 —— 还有子代理在跑）。
//   零依赖纯模块 ⇒ import 它不成环。
import { IDLE_V2_VERDICT_WAITING } from './idle-v2.js';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

/** 命中空转时正文里要说的话（用户指定的原文，一个字都不许改）。 */
export const IDLE_STOP_MESSAGE = '除了需要你拍板的内容，已经没有其他的工作需要处理，先暂停目标等你避免空转';

/**
 * 暂停（disarm）原生目标 —— **照抄同类插件里已验证的 `disarmGoal` 写法**：
 *   · 服务从注入拿（宿主服务目录里叫 `goals`），没装/没有 disarm 方法 → 不算数；
 *   · 调用要 try/catch，并且**返回值可能是 Promise**（老版本同步返回、新版本异步）；
 *   · 任何失败都只记一条 debug，绝不抛给调用方（这一层挂在回合收尾，抛错会毁掉整轮）。
 *
 * ★ 为什么不是 `pause`：宿主 goals 服务暴露的是 `disarm(agent)`；
 *   disarm 表示「这一轮跑完就不再往下续」，正是「暂停目标等你」的语义。
 *
 * @param {{goals?: any, agent?: any, logger?: any}} input
 * @returns {Promise<{disarmed: boolean, reason: string, error?: string}>}  永不抛错
 */
export async function disarmNativeGoal({ goals, agent, logger = console } = {}) {
    if (!goals || typeof goals.disarm !== 'function') {
        return { disarmed: false, reason: 'disarm-unavailable' };
    }
    try {
        const outcome = goals.disarm(agent);
        if (outcome && typeof outcome.then === 'function') await outcome;
        return { disarmed: true, reason: 'disarmed' };
    } catch (error) {
        logger?.debug?.(`[dsh-goal-contract] 暂停原生目标失败: ${error?.message ?? error}`);
        return { disarmed: false, reason: 'disarm-failed', error: String(error?.message ?? error) };
    }
}

/**
 * 取出「这一轮该显示的暂停提示」——**取一次就删**（同一个提示不重复刷屏）。
 *
 * 为什么不是当场显示：判定发生在**回合收尾**，那时这一轮的正文已经发出去了，
 * 没法再往里追加；所以在收尾时记下来，下一轮开头（pre-step）再注入正文。
 *
 * @param {Map<string,string>|null} pending 会话 id → 待显示提示
 * @param {string} sessionId
 * @returns {string} 要显示的提示；没有就是空串
 */
export function takeIdleNotice(pending, sessionId) {
    if (!pending || typeof pending.get !== 'function' || typeof pending.delete !== 'function') return '';
    const text = pending.get(sessionId);
    if (typeof text !== 'string' || text === '') return '';
    pending.delete(sessionId);
    return text;
}

/**
 * 把「连续多少轮没有任何新进展」归一成非负整数。
 * ★ 判不出来（NaN / 非法值 / 负数 / 缺值）一律当 0 —— 0 永远小于阈值 ⇒ 新判据不触发
 *   ⇒ 空转哨兵保持 fail-open（判不出来就不拦）。
 */
function normalizeNoProgressRounds(value) {
    const raw = Number(value);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.floor(raw));
}

// ── ★★★ t57：「先提示后停」的策略层 ──────────────────────────────────────────
//
// ★ 抄 unwedge（用户 2026-12-05 拍板「直接抄这个成熟的方案」）：
//   · 最多提示 2 次（原文 "Two hints at most"）；
//   · 两次提示之间有冷却间隔；
//   · 提示用完后升级（escalate），**最多每 8 轮重复一次**；
//   · 停止要**同时**满足四个条件：① 用户开了 stop 模式 ② 提示已用完
//     ③ 判定被确认 ④ 代码层面有证据。
//
// ★ ★ stop 模式**默认开启**（用户要的是「能拦住」）—— 不是照抄 unwedge 的默认关闭。
// ★ ★ 「不许削弱拦截」：判定逻辑一个字没改；改的只是「命中之后先做什么」。

/** 最多提示几次（unwedge 原文：Two hints at most）。 */
export const IDLE_MAX_HINTS = 2;
/**
 * 两次提示之间的最小间隔（以「连续判定次数」计）。
 *
 * ★★★ 2026-12-06 用户拍板：「第三轮和第四轮都提示，**不冷却**」⇒ 这里从 2 改成 0。
 *   0 的意思：上一次提示之后，**下一次判定就可以再提示**（不再隔一轮）。
 * ★ 只改**节奏**、不改**判定**：谁被判空转、判据是什么，一个字都没动。
 */
export const IDLE_HINT_COOLDOWN_ROUNDS = 0;
/** 升级文案最多每几轮重复一次。 */
export const IDLE_ESCALATE_REPEAT_ROUNDS = 8;

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 空转哨兵的「节奏档位」（设置页「强制打断」组里的下拉框）
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 用户原话（2026-12-06）：「第三轮和第四轮都提示，不冷却，第五轮直接拦截。
//   然后下拉框就按照轮次写清楚"第3/4轮提示，第5轮拦截"」。
//
// ★★ 只改**节奏**，不改**判定**（这一段是本单的红线，逐条记在这里）：
//   · IDLE_STOP_MESSAGE 原文、fail-open、disarm 语义 —— 全没动；
//   · 升级后每 8 轮最多再拦一次（IDLE_ESCALATE_REPEAT_ROUNDS = 8）—— **四档共用，没动**；
//   · 一个检测器、一个拦截都没关掉、没削弱（第 4 档「不拦截」只是**能被选到**，默认不选它）。
//   ★★ t35：判定口径那一层（老引擎）已随 t34 下架 ⇒ 现在**判据只有新判定**
//     （`src/detect-runtime.js`）；这一段只管「判成之后怎么提示/第几轮拦截」。
//
// ★ 档位怎么变成「第 N 轮」（这是本单最关键的一段推导）：
//   档位只给三件事：
//     ① detectFrom —— 连续没进展到第几轮**才开始判空转**（默认 3 = 与现状一致）；
//     ② maxHints —— 提示几次（默认 2）；
//     ③ hintCooldownRounds —— 两次提示之间隔几轮（默认 0 = 不冷却）；+ stopEnabled。
//   提示轮与拦截轮是**推出来的**：判定从 detectFrom 那轮开始成立 ⇒
//   第 1 次判定落在第 detectFrom 轮 ⇒ 提示① = 第 detectFrom 轮、
//   提示② = 第 detectFrom+1 轮、提示用完后的那一轮 = 拦截轮
//   ⇒ 正好就是选项文案里写的那一轮（detectFrom=3 ⇒ 第3/4轮提示、第5轮拦截）。
//
// ★ 为什么不把「第几轮提示/第几轮拦截」直接存进档位：
//   那样要同时存 4 个数字（detectFrom / hint1 / hint2 / stop），
//   任何一档写错都会让界面文案和真实行为对不上。
//   现在只存 1 个数（detectFrom）+ 三个行为开关 ⇒ 界面文案是**算出来的**，不可能漂。

/** 节奏档位清单（设置页下拉框的四个选项；文案由用户 2026-12-06 逐字定稿）。 */
export const IDLE_RHYTHM_PROFILES = Object.freeze([
    Object.freeze({
        // ★★ 2026-12-15 用户拍板：第一个档位改成「第3轮提示，第4轮拦截」。
        //   行为按**同一把推导规则**算出来（不手写「第几轮」）：
        //     detectFrom=3 ⇒ 判定从**第 3 轮**开始成立 ⇒ 第 3 轮给第一次提示；
        //     maxHints=1   ⇒ 提示只用一次 ⇒ 用完后的下一轮（第 4 轮）就是拦截轮。
        //   ★ 为什么必须改：老档位（第2/3轮提示）的第一次提示落在**第 2 轮**，
        //     而「第 2 轮固定注入的 ask 卡提示」也落在第 2 轮 ⇒ 两句在同一轮撞车。
        //     现在四个档位的 detectFrom 都 ≥ 3 ⇒ 第 2 轮永远是「空轮」⇒ 不撞车。
        id: 'r3-hint1-stop4',
        label: '第3轮提示，第4轮拦截',
        detectFrom: 3,
        maxHints: 1,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: true,
    }),
    Object.freeze({
        id: 'r3-hint2-stop5',
        label: '第3/4轮提示，第5轮拦截',
        detectFrom: 3,
        maxHints: IDLE_MAX_HINTS,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: true,
    }),
    Object.freeze({
        id: 'r4-hint2-stop6',
        label: '第4/5轮提示，第6轮拦截',
        detectFrom: 4,
        maxHints: IDLE_MAX_HINTS,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: true,
    }),
    Object.freeze({
        id: 'r3-hint-every-no-stop',
        label: '第3轮起每轮提示，不拦截',
        detectFrom: 3,
        // ★ 提示次数不限 ⇒ 从第 3 轮起**每一轮**都提醒。
        // ★ stopEnabled=false ⇒ 这一档**永不拦截**（等于关掉空转哨兵的拦截）。
        //   这类开关只有用户本人能选；默认档不是它（见 IDLE_DEFAULT_RHYTHM_ID）。
        maxHints: Number.POSITIVE_INFINITY,
        hintCooldownRounds: IDLE_HINT_COOLDOWN_ROUNDS,
        stopEnabled: false,
    }),
]);

/** 默认档（用户拍板的那一档）：第3/4轮提示，第5轮拦截。 */
export const IDLE_DEFAULT_RHYTHM_ID = 'r3-hint2-stop5';

/**
 * ★ 旧档位 id 的**读取别名**（2026-12-15 第一个档位改名时留的）。
 *
 * ★ 为什么必须留：老用户机器上的 `idle-rhythm.json` 里存的是**老 id**
 *   （`r2-hint2-stop4`）。认不出来 ⇒ `idleRhythmProfileById` 会**回落默认档**
 *   （第3/4轮提示，第5轮拦截）⇒ 用户明明选的是「早一点拦」那一档，
 *   升级后却被悄悄换成另一档（行为变了，用户自己都不知道）。
 *   ⇒ 旧 id **读回来仍然是第一个档位**（只是它改名叫 `r3-hint1-stop4` 了）。
 * ★ 写回去时落的是**新 id**（`writeIdleRhythmProfile` 写 `profile.id`）⇒ 顺带迁移。
 * ★ 别的三个档位 id 没改 ⇒ 不需要别名。
 */
export const IDLE_RHYTHM_ID_ALIASES = Object.freeze({
    'r2-hint2-stop4': 'r3-hint1-stop4',
});

/**
 * 按 id 找档位；**认不出来 ⇒ 默认档**（fail-open：宁可回到用户拍板的那一档，也不要瞎猜一档）。
 *
 * ★ 认不出来之前先查**旧 id 别名**（`IDLE_RHYTHM_ID_ALIASES`）——
 *   档位改名不许让老存档「静默落错档」。
 *
 * @param {unknown} id 档位 id。
 * @returns {object} 档位对象（冻结的）。
 */
export function idleRhythmProfileById(id) {
    const key = typeof id === 'string' ? id.trim() : '';
    for (const one of IDLE_RHYTHM_PROFILES) {
        if (one.id === key) return one;
    }
    // ★ 旧 id 别名：读回来仍然是它当年对应的那一档（改名不落错档）。
    const alias = IDLE_RHYTHM_ID_ALIASES[key];
    if (typeof alias === 'string' && alias !== '') {
        for (const one of IDLE_RHYTHM_PROFILES) {
            if (one.id === alias) return one;
        }
    }
    for (const one of IDLE_RHYTHM_PROFILES) {
        if (one.id === IDLE_DEFAULT_RHYTHM_ID) return one;
    }
    return IDLE_RHYTHM_PROFILES[0];
}

/**
 * 归一化：给 id / 给档位对象 ⇒ 档位对象；认不出来 ⇒ 默认档。
 * @param {unknown} value id 字符串，或带 id 的对象。
 * @returns {object} 档位对象。
 */
export function normalizeIdleRhythm(value) {
    if (value && typeof value === 'object' && typeof value.id === 'string') {
        return idleRhythmProfileById(value.id);
    }
    return idleRhythmProfileById(value);
}

/** 节奏配置的文件名（放在插件状态目录里）。 */
export const IDLE_RHYTHM_FILE_NAME = 'idle-rhythm.json';

/**
 * 插件状态目录（默认那个）：`<DSH_HOME 或 ~/.dsh>/storages/dsh-goal-contract`。
 *
 * ★ 与 src/index.js 的 `resolveStateDir('')` **同一个算法**（DSH_HOME → ~/.dsh）。
 *   刻意**不跟随**组合层自定义的 stateDir：这一份配置是**哨兵自己**读的，
 *   哨兵拿不到那个自定义目录 ⇒ 跟着跑就会「改了不生效、重启回到默认档」。
 * @returns {string}
 */
function defaultIdleStateDir() {
    const env = typeof process.env?.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
    const home = env !== '' ? env : join(homedir(), '.dsh');
    return join(home, 'storages', 'dsh-goal-contract');
}

/**
 * 节奏配置的完整路径。
 * ★ 两侧（面板写 / 哨兵读）**必须用同一个函数** —— 否则改了不生效。
 * @param {string} [stateDir] 状态目录（不给就用默认那个）。
 * @returns {string}
 */
export function idleRhythmConfigPath(stateDir = '') {
    const dir = typeof stateDir === 'string' && stateDir.trim() !== ''
        ? stateDir.trim()
        : defaultIdleStateDir();
    return join(dir, IDLE_RHYTHM_FILE_NAME);
}

/** 内存里当前生效的档位（写回成功时顺带更新 ⇒ 哨兵下一轮立刻用新的）。 */
let currentRhythmId = '';

/**
 * 空转拦截「自己的开关」的默认值：**开着**。
 *
 * ★ 为什么默认开：这一行是**新增**的开关（用户 2026-12-06 拍板「要自己的勾选框」），
 *   缺省必须是「开」—— 否则老用户升级后空转拦截静默失效（那比多拦一次危险得多）。
 * ★ 文件里**没有**这个键 ⇒ 也按「开」算（老配置 = 现在的行为，一个字没变）。
 */
export const IDLE_ENABLED_DEFAULT = true;

/** 内存里当前生效的「空转拦截开不开」（null = 还没读过盘）。 */
let currentIdleEnabled = null;

/**
 * 设置内存里当前生效的档位（不落盘；落盘走 writeIdleRhythmProfile）。
 * @param {unknown} id 档位 id。
 * @returns {object} 真正生效的档位。
 */
export function setIdleRhythmProfile(id) {
    const profile = idleRhythmProfileById(id);
    currentRhythmId = profile.id;
    return profile;
}

/**
 * 设置内存里当前生效的「空转拦截开不开」（不落盘；落盘走 writeIdleEnabled）。
 * @param {boolean} enabled true = 开。
 * @returns {boolean} 真正生效的那一个。
 */
export function setIdleEnabled(enabled) {
    currentIdleEnabled = enabled !== false;
    return currentIdleEnabled;
}

/**
 * 读整份「空转哨兵配置」（**fail-open**：读不到 / 形状不对 ⇒ 默认档 + 默认开着）。
 * @param {string} [stateDir] 状态目录。
 * @returns {{rhythm: string, enabled: boolean}}
 */
function readIdleConfigFile(stateDir = '') {
    try {
        const raw = readFileSync(idleRhythmConfigPath(stateDir), 'utf8');
        const parsed = JSON.parse(raw);
        const id = typeof parsed?.rhythm === 'string' ? parsed.rhythm : '';
        return {
            rhythm: idleRhythmProfileById(id).id,
            // ★ 文件里**没有** enabled 这个键 ⇒ 默认开（老配置 = 现在的行为）。
            enabled: parsed?.enabled !== false,
        };
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return { rhythm: IDLE_DEFAULT_RHYTHM_ID, enabled: IDLE_ENABLED_DEFAULT };
    }
}

/**
 * 读回当前生效的档位（**fail-open**：读不到 / 形状不对 ⇒ 默认档，绝不因此不拦）。
 * @param {string} [stateDir] 状态目录。
 * @returns {object} 档位对象。
 */
export function readIdleRhythmProfile(stateDir = '') {
    return idleRhythmProfileById(readIdleConfigFile(stateDir).rhythm);
}

/**
 * 读回「空转拦截开不开」（**fail-open**：读不到 ⇒ 开，绝不因此不拦）。
 * @param {string} [stateDir] 状态目录。
 * @returns {boolean} true = 开（参与提示与拦截）。
 */
export function readIdleEnabled(stateDir = '') {
    return readIdleConfigFile(stateDir).enabled;
}

/**
 * 写整份配置（**先落盘、再改内存**；落盘失败 ⇒ 返回 null，调用方按「没改」处理）。
 *
 * ★ 两个字段**一次写齐**（rhythm + enabled）⇒ 改节奏**不会**把 enabled 抹掉，
 *   改开关也**不会**把节奏抹掉（各写各的会互相覆盖 —— 这是这一层必须合并的原因）。
 *
 * @param {{rhythm?: string, enabled?: boolean}} next 只写要改的那几个（不给的沿用现值）。
 * @param {{stateDir?: string, logger?: any}} [options]
 * @returns {{rhythm: string, enabled: boolean}|null} 真正写进去的那一份；写盘失败 ⇒ null。
 */
function writeIdleConfigFile(next, { stateDir = '', logger = console } = {}) {
    const file = idleRhythmConfigPath(stateDir);
    const current = readIdleConfigFile(stateDir);
    const rhythm = next?.rhythm === undefined ? current.rhythm : String(next.rhythm);
    const enabled = next?.enabled === undefined ? current.enabled : next.enabled !== false;
    try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, `${JSON.stringify({ rhythm, enabled }, null, 2)}\n`, 'utf8');
        renameSync(tmp, file);
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        logger?.warn?.('[dsh-goal-contract] 空转哨兵配置写盘失败（按没改处理）: ' + String(error?.message ?? error));
        return null;
    }
    setIdleRhythmProfile(rhythm);
    setIdleEnabled(enabled);
    return { rhythm, enabled };
}

/**
 * 写回档位（**先落盘、再改内存**；落盘失败 ⇒ 返回 null，调用方按「没改」处理）。
 * @param {unknown} id 档位 id。
 * @param {{stateDir?: string, logger?: any}} [options]
 * @returns {object|null} 真正写进去的档位；写盘失败 ⇒ null。
 */
export function writeIdleRhythmProfile(id, { stateDir = '', logger = console } = {}) {
    const profile = idleRhythmProfileById(id);
    const written = writeIdleConfigFile({ rhythm: profile.id }, { stateDir, logger });
    if (written === null) return null;
    return profile;
}

/**
 * 写回「空转拦截开不开」（**先落盘、再改内存**；落盘失败 ⇒ 返回 null，调用方按「没改」处理）。
 * @param {boolean} enabled true = 开。
 * @param {{stateDir?: string, logger?: any}} [options]
 * @returns {boolean|null} 真正写进去的那一个；写盘失败 ⇒ null。
 */
export function writeIdleEnabled(enabled, { stateDir = '', logger = console } = {}) {
    const written = writeIdleConfigFile({ enabled: enabled !== false }, { stateDir, logger });
    if (written === null) return null;
    return written.enabled;
}

/**
 * 当前生效的档位：内存里有就用内存的（面板刚改过的）；没有就**读一次盘**并记下来。
 * @param {string} [stateDir] 状态目录。
 * @returns {object} 档位对象。
 */
export function getIdleRhythmProfile(stateDir = '') {
    if (currentRhythmId !== '') return idleRhythmProfileById(currentRhythmId);
    const profile = readIdleRhythmProfile(stateDir);
    currentRhythmId = profile.id;
    return profile;
}

/**
 * 当前生效的「空转拦截开不开」：内存里有就用内存的（面板刚改过的）；没有就**读一次盘**并记下来。
 * @param {string} [stateDir] 状态目录。
 * @returns {boolean} true = 开。
 */
export function getIdleEnabled(stateDir = '') {
    if (currentIdleEnabled !== null) return currentIdleEnabled;
    currentIdleEnabled = readIdleEnabled(stateDir);
    return currentIdleEnabled;
}

/** 判定「被确认」的三种来源。 */
export const IDLE_CONFIRM_MODEL = 'model';
/** 模型不可用（没机会问）⇒ 结构判据独自成立。 */
export const IDLE_CONFIRM_STRUCTURAL = 'structural';
/** 没确认。 */
export const IDLE_CONFIRM_NONE = 'none';

/** 策略层的四种动作。 */
export const IDLE_ACTION_CONTINUE = 'continue';
export const IDLE_ACTION_HINT = 'hint';
export const IDLE_ACTION_ESCALATE = 'escalate';
export const IDLE_ACTION_STOP = 'stop';

/**
 * 提示文案（第几次）。
 *
 * ★ 是**引导**不是威胁（AGENTS §14）：说清「现在在做什么、接下来该做什么」，
 *   不写「否则会被停掉」这类拒绝式规则。
 *
 * @param {number} n 1 = 第一次提示；2 = 第二次提示；≥3 = 升级。
 * @param {{unlimited?: boolean}} [options] unlimited = 「提示次数不限」那一档
 *   （第 3 次起还在一直提醒 ⇒ 不能说「两次提醒也用完了」）。
 * @returns {string}
 */
export function idleHintText(n, { unlimited = false } = {}) {
    const index = Number(n) || 1;
    if (index <= 1) {
        return '【空转提醒】最近几轮看起来在重复同一件事，没有产生新的进展。'
            + '换个做法试试：做一件不一样的事，或者直接说清楚你在等什么、需要谁来拍板。';
    }
    if (index === 2) {
        return '【空转提醒·第二次】已经提醒过一次，最近几轮仍然没有新的进展。'
            + '如果确实没有能做的事，请明确列出需要用户拍板的具体事项；'
            + '如果还有能做的事，请换一个动作继续。';
    }
    // ★ 「提示次数不限、不拦截」那一档：第 3 次起**还在一直提醒**，不换成升级文案。
    if (unlimited) {
        return '【空转提醒】还在重复同一件事，仍然没有新的进展。'
            + '换个做法试试：做一件不一样的事，或者直接说清楚你在等什么、需要谁来拍板。';
    }
    return '【空转升级】已经连续多轮没有新的产出，两次提醒也用完了。'
        + '请立刻给出下一步：要么做一件能推进的事，要么明确说明需要用户拍板的具体事项。';
}

// ════════════════════════════════════════════════════════════════════════════
// ★★★ 2026-12-15 用户拍板：**第 2 轮固定注入**的 ask 卡提示（**加**出来的一条）
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 它是**加**的，不是**改**的：
//   · 现有三条提示（第 1 次 / 第 2 次 / 升级）与 IDLE_STOP_MESSAGE **一个字都没动**；
//   · 它**不占** hintsUsed、**不改变**任何档位的提示轮次/升级/拦截四条件；
//   · 它**独立**于档位：不论用户选哪一档（含「不拦截」那一档）都在第 2 轮给一次。
//
// ★ 为什么要在第 2 轮就提醒：空转的**根因**是「需要用户拍板 ⇒ 在正文里干问 ⇒ 干等」。
//   早一步告诉模型「要拍板就用 goal_ask 挂问题卡」，它就不会停在正文里等。

/**
 * ★ 第 2 轮固定注入的那条提示（**用户 2026-12-15 逐字定稿**，一个字都不许改）。
 */
export const IDLE_ASK_CARD_PROMPT = '【空转提醒】还在正常推进就忽略本条。需要用户拍板 → 用 goal_ask(action:"ask") 挂问题卡（别在正文里干问），先做其它不用拍板的事；没别的可做就停手等回复，别把目标标成完成。';

/**
 * 这一条固定提示在**第几轮**给（= 设置页档位文案「第N轮提示」那把「轮」的尺子）。
 *
 * ★ 那把尺子是什么：档位文案里的「第N轮」= **连续没进展的第 N 回合**
 *   （`detectFrom` 就是拿「连续无进展轮数」跟它比的）⇒ 第 2 轮 = 连续第二个没进展的回合。
 * ★ **两种判定模式都是「回合级」**（2026-12-15 t5 修）：
 *   · 老判定（legacy）：`measureIdleNoProgress` **每回合量一次** ⇒ 数的就是回合；
 *   · 新判定（active）：数「**整回合都没推进**」的末尾连续回合
 *     （`src/detect-runtime.js` 的 `idleNoAdvanceTurnStreak`）⇒ 也是回合。
 *   ⇒ 同一个「第2轮」在两种模式、设置页文案里是**同一件事**（不是子轮级）。
 * ★ 为什么不与现有提示撞车：四个档位的 `detectFrom` 都 ≥ 3
 *   ⇒ 现有提示最早也得到**第 3 回合**才给 ⇒ 第 2 回合是「空轮」⇒ 两句不会在同一轮撞车。
 *   ★ 这也是第一个档位必须从「第2/3轮提示，第4轮拦截」改成「第3轮提示，第4轮拦截」的原因：
 *   老档位的第一次提示就落在第 2 回合 ⇒ 两句会在同一轮撞车。
 */
export const IDLE_ASK_CARD_ROUND = 2;

/**
 * 这一轮要不要给那条固定的 ask 卡提示（**纯函数**：本段给没给过由调用方传进来）。
 *
 * ★ 口径：**连续没进展的回合数 ≥ 第 2 回合**，且**本段还没给过** ⇒ 给一次。
 *   · 「本段」= 这一串连续没进展的回合（中间一有进展就断了 ⇒ 下一段重新给）。
 *   · 「给过没有」这个标记由**调用方**存（每个会话一份）——
 *     策略状态（`createIdlePolicyState`）在「不是空转」那一轮会被清零 ⇒ 放不住它。
 *   · 那个标记**只在真的注入出去之后**才置位（t5 修）：
 *     槽位被现有提示 / 消息提醒 / 暂停提示占住时**不置位** ⇒ 同一段后续轮次仍能补上。
 *
 * @param {{noProgressRounds?: number, given?: boolean}} input
 *   noProgressRounds = **连续没进展的回合数**（两种模式都是回合级；与 `detectFrom` 同一层）；
 *   given = 本段里是不是已经给过。
 * @returns {boolean} true = 这一轮该给。
 */
export function idleAskCardDue({ noProgressRounds = 0, given = false } = {}) {
    const rounds = normalizeNoProgressRounds(noProgressRounds);
    if (rounds < IDLE_ASK_CARD_ROUND) return false;  // 还没到第 2 回合
    if (given === true) return false;                 // 本段给过了 ⇒ 不再给
    return true;
}

/**
 * 这一轮那条固定提示的**正文**（不给就是空串）。
 *
 * @param {{noProgressRounds?: number, given?: boolean}} input 同 {@link idleAskCardDue}。
 * @returns {string}
 */
export function idleAskCardText(input = {}) {
    return idleAskCardDue(input) ? IDLE_ASK_CARD_PROMPT : '';
}

/**
 * 新建一份策略状态（每个会话一份）。
 *
 * @returns {{consecutive: number, hintsUsed: number, lastHintAt: number, lastEscalateAt: number}}
 */
export function createIdlePolicyState() {
    return { consecutive: 0, hintsUsed: 0, lastHintAt: -Infinity, lastEscalateAt: -Infinity };
}

/**
 * ★★★ 决定这一轮「命中空转之后做什么」。
 *
 * ★★ 2026-12-15：多带出来一个字段 `askCardText` —— **第 2 轮固定注入的 ask 卡提示**。
 *   · 它是**加**出来的一条：现有三条提示（第1次/第2次/升级）、升级冷却、停止四条件
 *     **一个字都没改**；它**不占** hintsUsed、**不影响**任何档位的逐轮行为。
 *   · 调用方喂两样进来：`noProgressRounds`（**连续没进展的回合数** = 档位文案那把「轮」的尺子；
 *     两种模式都是**回合级**）与 `askCardGiven`（本段给没给过 —— 状态机放不住它，
 *     由调用方每个会话存一份；**只在真的注入出去之后**才置位）。
 *   · 判据与文案都在本模块（**唯一出处**）：{@link idleAskCardDue} / {@link IDLE_ASK_CARD_PROMPT}。
 *
 * @param {{verdict?: object, state?: object|null, stopEnabled?: boolean, rhythm?: object|string|null,
 *          enabled?: boolean, noProgressRounds?: number, askCardGiven?: boolean, askCardAllowed?: boolean}} input
 *   askCardGiven = 本段（这一串连续判空转）给没给过；
 *   askCardAllowed = 这一轮允不允许给（补记 / 用户打断那一轮 ⇒ 不给）。
 * @returns {{action: string, hintText: string, askCardText: string, reason: string, state: object, conditions?: object}}
 */
export function decideIdleAction({ verdict = null, state = null, stopEnabled = true, rhythm = null, enabled = undefined, noProgressRounds = 0, askCardGiven = false, askCardAllowed = true } = {}) {
    const base = createIdlePolicyState();
    const st = { ...base, ...(state && typeof state === 'object' ? state : {}) };
    // ★ 空转拦截「自己的开关」（用户 2026-12-06 拍板「要自己的勾选框」）：
    //   调用方不传 ⇒ 用**当前生效**的那一个（读盘/内存，与 rhythm 同一套路）。
    //   关掉 ⇒ 提示与拦截**一律不参与**；状态清零（重新勾上以后从第 1 次提示重新算）。
    //   默认是「开」⇒ 默认行为与加这个开关之前逐字一致。
    const idleOn = enabled === undefined ? getIdleEnabled() : enabled !== false;
    // ★★ 第 2 轮固定那条提示（开关关着 ⇒ **一律不给**：整个「空转拦截」不参与）。
    // ★★ 2026-12-15（t10）：到期判据改成**与现有提示同一把尺子** —— 两条并列，任一成立即到期：
    //   ① 「连续没进展回合数」≥ 第 2 回合（老判定那一侧用的就是这条尺子）；
    //   ② 「连续第 2 次判空转」（`st.consecutive`）—— **与现有提示同一把尺子**。
    //   ★ 为什么加②：真机上「新判定」把「第一次读到新内容」算成**有推进** ⇒ 连续没推进回合数
    //     要到第 3 个回合才够 2 ⇒ 那时提示已用完（进拦截轮）⇒ 那句提示**一次都没送出**。
    //     改成②之后，它与第 2 条现有提示**同一回合**到期 ⇒ 一定送达。
    //   ★ legacy 侧**不受影响**：老判定自己算那条提示（只用①这条尺子，见 src/index.js）。
    // ★★ t13：**等待态（waiting）⇒ 那条固定提示一律不给**。
    //   · 等待态自己的语义就是「不判空转、**不提示、不拦截**」（idle-v2 层1 的 reason 原文）——
    //     那句 ask 卡提示是**给模型的空转提醒**，在等待期给它既自相矛盾，
    //     又会把「本段给过了」的额度**白白吃掉**（t12 复审 G-A）。
    //   · 机制层直接挡住 ⇒ 无论调用方怎么传参，等待态都不会产出那句。
    const waitingVerdict = String(verdict?.verdict ?? '') === IDLE_V2_VERDICT_WAITING;
    const askCardBase = idleOn
        && askCardAllowed !== false
        && askCardGiven !== true
        && !waitingVerdict;
    const askCardRounds = normalizeNoProgressRounds(noProgressRounds);
    if (!idleOn) {
        return {
            action: IDLE_ACTION_CONTINUE,
            hintText: '',
            askCardText: '',
            reason: '空转拦截已关掉（设置页那一行没勾）',
            state: createIdlePolicyState(),
        };
    }
    // ★ 节奏档位（设置页下拉框）：调用方不传 ⇒ 用**当前生效**的那一档（读盘/内存）。
    //   传了就用传的（测试与自测可以直接钉某一档）。
    const profile = rhythm === null || rhythm === undefined
        ? getIdleRhythmProfile()
        : normalizeIdleRhythm(rhythm);
    const maxHints = profile.maxHints;
    const hintCooldown = profile.hintCooldownRounds;
    // ★ 不是空转 ⇒ 循环断了 ⇒ 提示计数归零（下一次循环重新给两次机会）。
    if (verdict?.idle !== true) {
        // ★ 这一轮**不是空转** ⇒ 「连续判空转」那条尺子不适用（空转段断了）⇒
        //   只看「连续没进展回合数」那条（**老判定那一侧用的就是它**）。
        return {
            action: IDLE_ACTION_CONTINUE,
            hintText: '',
            askCardText: askCardBase && askCardRounds >= IDLE_ASK_CARD_ROUND ? IDLE_ASK_CARD_PROMPT : '',
            reason: '不是空转',
            state: createIdlePolicyState(),
        };
    }
    st.consecutive = (Number(st.consecutive) || 0) + 1;
    const n = st.consecutive;
    // ★ 到期 = **两条并列，任一成立即可**：
    //   ① 「**连续第 2 次判空转**」（`n` = 现有提示用的那把尺子 —— 与现有提示同一把尺子）；
    //   ② 「连续没进展回合数 ≥ 2」（**老判定那一侧用的就是它** ⇒ legacy 行为不回归）。
    const askCardText = askCardBase
        && (n >= IDLE_ASK_CARD_ROUND || askCardRounds >= IDLE_ASK_CARD_ROUND)
        ? IDLE_ASK_CARD_PROMPT
        : '';
    const hintsUsed = Math.max(0, Number(st.hintsUsed) || 0);
    const lastHintAt = Number.isFinite(st.lastHintAt) ? st.lastHintAt : -Infinity;
    const lastEscalateAt = Number.isFinite(st.lastEscalateAt) ? st.lastEscalateAt : -Infinity;
    // ── ① 提示阶段：提示几次、两次之间隔几轮 —— **由档位决定** ──
    //   ★ 默认档：提示 2 次、**两次之间不冷却**（冷却 0）⇒ 第 3、4 轮各提示一次。
    if (hintsUsed < maxHints) {
        if (n - lastHintAt < hintCooldown) {
            return { action: IDLE_ACTION_CONTINUE, hintText: '', askCardText, reason: '提示冷却中', state: st };
        }
        st.hintsUsed = hintsUsed + 1;
        st.lastHintAt = n;
        return {
            action: IDLE_ACTION_HINT,
            // ★ 「提示次数不限」那一档（每轮都提醒）不能套用「两次提醒也用完了」那句升级文案
            //   ⇒ unlimited=true 时给「还在重复」的提醒文案。
            hintText: idleHintText(st.hintsUsed, { unlimited: maxHints === Number.POSITIVE_INFINITY }),
            askCardText,
            reason: '第 ' + st.hintsUsed + ' 次提示（连续判定 ' + n + ' 次）',
            state: st,
        };
    }
    // ── ② 提示用完 ⇒ 升级（最多每 8 轮重复一次）──
    //   ★ IDLE_ESCALATE_REPEAT_ROUNDS **四档共用、没改**（用户没要求改这一条）。
    if (n - lastEscalateAt < IDLE_ESCALATE_REPEAT_ROUNDS) {
        return { action: IDLE_ACTION_CONTINUE, hintText: '', askCardText, reason: '升级冷却中（每 ' + IDLE_ESCALATE_REPEAT_ROUNDS + ' 轮最多一次）', state: st };
    }
    st.lastEscalateAt = n;
    // ── ③ 停止的四个条件（**必须同时**成立）──
    //   ★ 「被确认」这一格的口径：`confirmation` 取三个值之一
    //     （`model` = 模型确认、`structural` = 结构判据确认、`none` = 没确认）
    //     —— 判据是运行层给的（`src/idle-v2.js`：判不出 ⇒ 'none'）。
    const confirmation = String(verdict?.confirmation ?? IDLE_CONFIRM_NONE);
    const conditions = {
        // ★ 「提示次数不限、不拦截」那一档 ⇒ 这一档的 stopMode 直接为 false
        //   （用户自己选的那一档才这样；默认档 stopEnabled=true，不受影响）。
        stopMode: stopEnabled !== false && profile.stopEnabled !== false,
        hintsUsed: st.hintsUsed >= maxHints,
        confirmed: confirmation === IDLE_CONFIRM_MODEL || confirmation === IDLE_CONFIRM_STRUCTURAL,
        evidence: verdict?.codeEvidence?.hasEvidence === true,
    };
    const all = conditions.stopMode && conditions.hintsUsed && conditions.confirmed && conditions.evidence;
    const why = 'stopMode=' + conditions.stopMode
        + ',hintsUsed=' + conditions.hintsUsed
        + ',confirmed=' + conditions.confirmed
        + ',evidence=' + conditions.evidence;
    if (all) {
        return { action: IDLE_ACTION_STOP, hintText: '', askCardText, reason: '四个条件全中（' + why + '）', state: st, conditions };
    }
    return {
        action: IDLE_ACTION_ESCALATE,
        hintText: idleHintText(3),
        askCardText,
        reason: '升级（未满足停止条件：' + why + '）',
        state: st,
        conditions,
    };
}
