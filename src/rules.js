/**
 * 确定性漂移规则：**纯函数**，不读文件、不读环境、不取当前时间、不依赖宿主。
 *
 * 同一份输入 → 同一份输出（逐字节一致），所以规则可以直接单测，
 * 也可以在下一单的 LLM 二审里当「事实底座」用。
 *
 * 五条规则（判定顺序 = 边界强度，从强到弱）：
 *
 * 0. `no-contract`（hard）：**当前会话没有目标契约**时会「改东西」的动作 ——
 *    这条不查 allow/deny（还没有契约可查），只问一句「你声明目标了吗」。
 *    ★ 判据是「**这个动作改不改东西**」，**不是**「这个工具名在不在名单里」：
 *      计划 / 记账 / 提问 / 查资料 / 交流 → 一律放行；
 *      写文件 / 跑命令 / 派活 / 装卸插件 → 才要求先声明目标。
 *      **认不出的工具一律当「不改东西」→ 放行**（宁可漏拦，不许把用户锁死）。
 * 1. `path-denied`（hard）：动作的目标路径命中契约的 **deny**（明确不许动的东西）。
 * 2. `path-not-allowed`（hard）：**写类**动作的目标路径不匹配契约的 **allow**。
 * 3. `command-denied`（hard）：命令文本命中契约 deny 里的**关键词**。
 * 4. `no-progress`（soft）：调用方说连续 N 轮没有可核对的进展（≥6 轮）。
 * 5. 其余 → `ok`。
 *
 * 为什么 deny 排在 allow 前面：deny 是用户写下的**最强**边界（「这条绝对不许碰」），
 * 先报它给出的解释更准（「命中了你写下的禁止项」比「不在允许范围」有用）。
 * 若先查 allow，被 deny 的路径会先被报成 path-not-allowed，deny 分支几乎永远轮不到。
 *
 * ★ `no-contract` 为什么单独一条（而不是塞进 allow/deny）：
 *   没有契约时 allow/deny 根本没有内容可查，而用户要的是**「先声明目标再动手」**
 *   这道闸 —— 它管的是「有没有契约」，不是「契约里写了什么」。
 *   不改东西的动作（读文件 / 搜索 / 查会话 / 提计划 / 记账 / 提问 …）在这道闸前
 *   **永远放行**：读一读、想一想不需要先立规矩，写东西才需要。
 *
 * 路径语义与主流团队插件的 inScope 说法一致：
 *   - 分隔符归一化（`\` → `/`，去掉多余的 `./` 与重复斜杠）；
 *   - `**` 后缀做**前缀匹配**：`src/**` 命中 `src/a.js`、`src/a/b.js`，不命中 `srca/x`；
 *   - `**` 单独出现 = 命中一切；
 *   - 其余按整串精确匹配。
 *
 * ★ 路径边界规则（deny / allow 的路径比对）**只对会改东西的动作生效**：
 *   只读动作（kind = read / other）永远放行 —— 真机实测 `codekg_impact`（只读，
 *   参数 `{target:'pathMatches'}`）被当成路径比对后命中 deny，整次调用被误拦。
 *
 * ★ 相对条目（`plugins/x/**`）**与根无关地**也能命中：
 *   宿主给的根在真机上不是会话工作区（本机实测是 DSH profile 目录），
 *   只按根展开的话相对条目永远命不中 → 写文件被误判越界。
 *   根可信时按根严格展开；根不可信时按**路径后缀**兜底。
 *
 * @module dsh-goal-board/rules
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { contractIsEmpty } from './ledger.js';
// ★★ 目标路由闸（goal-route-gate）：「这句话挂不上现有验收条」的判定。
//   ★ 只从 goal-card.js 拿**两个**常量/纯函数（CARD_CONF_MIN / findNearItem）——
//     那边**零 import**（整个文件不 import 任何东西），所以这里不会形成环。
//   ★ 门槛与「命中口径」必须与目标卡**同一把尺子**：两处各写一套就会漂
//     （模型说 near 命中了、代码说不命中 → 卡片与路由闸互相打脸）。
import { CARD_CONF_MIN, findNearItem } from './goal-card.js';

/** 规则名：写类动作的目标路径不在允许范围内。 */
export const RULE_PATH_NOT_ALLOWED = 'path-not-allowed';
/** 规则名：目标路径命中禁止边界。 */
export const RULE_PATH_DENIED = 'path-denied';
/** 规则名：命令文本命中禁止关键词。 */
export const RULE_COMMAND_DENIED = 'command-denied';
/** 规则名：没有目标契约就改了东西（先声明目标）。 */
export const RULE_NO_CONTRACT = 'no-contract';
/**
 * 规则名：无契约，但这个调用方**根本拿不到** goal_declare → 硬闸降级放行。
 *
 * ★ 这一态存在的理由（真机实测缺陷 B）：成员会话的工具表由团队 toolFilter 白名单
 *   决定，白名单里没有 goal_* → 声明契约的工具拿不到，而闸要求先声明 →
 *   **死锁**（连 `*_send_message` 找队长求助都被同一个闸拦，只能干等超时）。
 *   闸不得存在「解不开」的状态：拿不到解锁工具时，放行 + 告警。
 */
export const RULE_NO_CONTRACT_DEGRADED = 'no-contract-degraded';
/**
 * 规则名：协调 / 通信 / 提问类动作 —— 无契约也放行。
 *
 * 求助与协调永远不该被「先声明目标」这道闸拦：被拦了就没人能来解套。
 */
export const RULE_COORDINATION_ALLOWED = 'coordination-allowed';
/** 规则名：连续多轮没有进展（软信号，不拦截）。 */
export const RULE_NO_PROGRESS = 'no-progress';
/** 规则名：没有命中任何规则。 */
export const RULE_NONE = 'none';

/**
 * 无契约硬闸的拒绝文案（原文给模型看，别改口径）：
 * 先声明目标契约，或者用 goal_ack 记一笔「这次是只读探索」。
 */
export const NO_CONTRACT_MESSAGE = '这个会话还没有目标契约。先调用 goal_declare 声明（目标 / 允许 / 禁止 / 验收），或用 goal_ack 记录「这次是只读探索」，然后再动手。';


/** 判定为「长期无进展」的轮数门槛。 */
export const NO_PROGRESS_ROUNDS = 6;

/** 判定结果里的判定档位。 */
export const VERDICT_OK = 'ok';
export const VERDICT_SOFT = 'soft';
export const VERDICT_HARD = 'hard';

/**
 * 路径命中的模式：绝对模式精确命中（不依赖根）。
 */
export const MATCH_MODE_EXACT = 'exact';
/**
 * 路径命中的模式：相对模式按（展开后的）根路径命中。
 */
export const MATCH_MODE_EXPANDED = 'expanded';
/**
 * 路径命中的模式：根不可信时按**路径后缀**兜底命中。
 *
 * ★ 这一档必须单独标出来：它意味着「这条 allow 之所以命中，**不是**因为目标路径
 *   真在允许范围内，而是因为目标路径的尾部碰巧像这条相对条目」——
 *   把握不大，**必须留痕**（见 src/index.js 的判定记录器）。
 */
export const MATCH_MODE_SUFFIX = 'suffix';

/** t28（M13）：这条路径是因为「纯文档」被放行的（不是命中 allow 条目）。 */
const MATCH_MODE_DOC_EXEMPT = 'doc-exempt';
export { MATCH_MODE_DOC_EXEMPT };
/** 路径没命中。 */
export const MATCH_MODE_NONE = 'none';

/**
 * @typedef {object} Action
 * @property {string} [tool] 工具名。
 * @property {'read'|'write'|'command'|'dispatch'|'manage'|'other'} [kind] 动作类别。
 * @property {string} [path] 目标路径。
 * @property {string} [cwd] 工作区根（相对路径按它展开）。
 * @property {boolean} [rootTrusted] 这个根可不可信（false = 退化根 / 取不到）。
 * @property {string} [command] 命令文本。
 * @property {number} [roundsSinceProgress] 距离上一次可核对进展已经过去多少轮。
 */

/**
 * @typedef {object} Verdict
 * @property {'ok'|'soft'|'hard'} verdict 判定档位。
 * @property {string} rule 命中的规则名（没命中就是 `none`）。
 * @property {string} detail 可读的中文说明。
 */

/**
 * 这个路径是不是**绝对路径**（POSIX 绝对 / Windows 盘符 / UNC）。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAbsolutePath(value) {
    const text = String(value ?? '').trim();
    if (text === '') return false;
    if (text.startsWith('/')) return true;
    if (/^[A-Za-z]:[\\/]/.test(text)) return true;
    if (text.startsWith('\\\\')) return true;
    return false;
}

/**
 * 是不是 Windows 风格的路径（盘符或 UNC）。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isWindowsStylePath(value) {
    const text = String(value ?? '').replace(/\\/g, '/');
    return /^[A-Za-z]:\//.test(text) || text.startsWith('//');
}

/**
 * 路径大小写折叠：Windows 上不区分大小写；Windows 风格的路径一律折叠
 * （这样在别的平台上比对同一条声明也不会因为大小写不同而漏判）。
 * @param {string} value
 * @param {{caseInsensitive?: boolean}} [options]
 * @returns {string}
 */
export function foldPathCase(value, options = {}) {
    const text = String(value ?? '');
    const insensitive = options.caseInsensitive ?? (process.platform === 'win32');
    if (!insensitive && !isWindowsStylePath(text)) return text;
    return text.toLowerCase();
}

/**
 * 判断一个路径是不是「已存在的目录」（可注入，方便测试与降级）。
 * @param {string} path
 * @returns {boolean}
 */
export function defaultIsDirectory(path) {
    try {
        return fs.statSync(path).isDirectory();
    } catch {
        return false;
    }
}

/**
 * 归一化路径：分隔符统一成 `/`，去掉开头的 `./`、重复斜杠与结尾斜杠；
 * **相对路径按工作区根展开**（给了 root 才展开）。
 *
 * ★ 这一步是「声明写对」的关键：模型常写相对路径（`plugins/x/src/**`），
 *   而工具给的是绝对路径 → 不展开就永远匹配不上（真机被拦 4 次）。
 *
 * @param {unknown} value
 * @param {string} [root] 工作区根（相对路径按它展开）。
 * @returns {string}
 */
export function normalizePath(value, root = '') {
    if (typeof value !== 'string') return '';
    let out = value.replace(/\\/g, '/').trim();
    if (out === '') return '';
    // ★ UNC 前缀（//server/share）归一化时**不能**把双斜杠吃掉 ——
    //   吃掉之后它就变成普通绝对路径 '/server/share'，deny 里的 UNC 条目会全部命不中。
    const isUnc = out.startsWith('//');
    while (out.startsWith('./')) out = out.slice(2);
    if (root && !isAbsolutePath(out)) {
        const base = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
        if (base !== '') out = `${base}/${out}`;
    }
    out = out.replace(/\/{2,}/g, '/');
    if (isUnc) out = `/${out}`;
    if (out.length > 1) out = out.replace(/\/+$/, '');
    return out;
}

/**
 * 「退化根」清单：落在这些目录下的根**不是会话工作区**。
 *
 * ★ 为什么要有这个清单（真机实测）：
 *   宿主给的 `cwd` / `process.cwd()` 在真机上就是 DSH 的 profile 目录
 *   （本机实测 `C:/Users/Administrator/.dsh/profiles/desktop`）——
 *   把它当成会话工作区会让「相对条目展开」「工作区外路径提醒」两件事全部算错。
 *
 * @param {Record<string, string|undefined>} [env] 环境变量（可注入，方便测试）。
 * @returns {string[]} 退化根目录（已归一化成 `/` 分隔）。
 */
export function degradedRoots(env = process.env) {
    const list = [];
    const home = String(env?.DSH_HOME ?? '').trim();
    const dshHome = home !== '' ? home : path.join(os.homedir(), '.dsh');
    list.push(path.join(dshHome, 'profiles'));
    const profileDir = String(env?.DSH_PROFILE_DIR ?? '').trim();
    if (profileDir !== '') list.push(profileDir);
    return list.map((item) => normalizePath(item)).filter((item) => item !== '');
}

/**
 * 这个根是不是「退化根」（DSH profile 目录 / 取不到）—— 那不是会话工作区。
 *
 * 口径只允许**降级**：宁可判成退化（少报提醒、多用后缀匹配），不可误信。
 *
 * @param {unknown} root
 * @param {Record<string, string|undefined>} [env]
 * @returns {boolean}
 */
export function isDegradedRoot(root, env = process.env) {
    const text = normalizePath(root);
    if (text === '') return true;
    return degradedRoots(env).some((dir) => text === dir || text.startsWith(`${dir}/`));
}

/**
 * 探测「本次会话的工作区根」，并给出**可信度**。
 *
 * 探测顺序（先到先用，退化根直接跳过继续往下找）：
 *   `exec.cwd` → `exec.workspaceRoot` → `exec.workspace` → `exec.agent?.cwd|workspaceRoot`
 *   → `exec.session?.cwd` → `process.env.DSH_WORKSPACE*` → `process.env.PWD` → `process.cwd()`
 *
 * ★ 返回值里的 `trusted` 是这次修复的关键：
 *   根可信   → 相对条目按根展开，工作区边界可以据此判断；
 *   根不可信 → 相对条目改用**路径后缀兜底**，且**不产出**「工作区外」提醒
 *              （拿一个错的根去报警，只会把真正有用的提醒遮蔽掉）。
 *
 * @param {any} exec 宿主给的工具执行上下文。
 * @param {Record<string, string|undefined>} [env] 环境变量（可注入，方便测试）。
 * @returns {{root: string, trusted: boolean, source: string}}
 */
export function detectWorkspaceRoot(exec = {}, env = process.env) {
    const pick = (source, keys) => {
        for (const key of keys) {
            const value = source?.[key];
            if (typeof value === 'string' && value.trim() !== '') return value.trim();
        }
        return '';
    };
    // ① 执行上下文给的根（先到先用；退化根直接跳过继续往下找）。
    const execCandidates = [
        { root: pick(exec, ['cwd']), source: 'exec.cwd' },
        { root: pick(exec, ['workspaceRoot']), source: 'exec.workspaceRoot' },
        { root: pick(exec, ['workspace']), source: 'exec.workspace' },
        { root: pick(exec?.agent, ['cwd', 'workspaceRoot']), source: 'exec.agent.cwd' },
        { root: pick(exec?.session, ['cwd']), source: 'exec.session.cwd' },
    ].filter((candidate) => candidate.root !== '');
    // ② 环境变量里显式声明的工作区（能救一个退化的 exec.cwd）。
    const envCandidates = [
        { root: pick(env, ['DSH_WORKSPACE', 'DSH_WORKSPACE_ROOT', 'DSH_PROJECT_ROOT']), source: 'env.DSH_WORKSPACE*' },
        { root: pick(env, ['PWD']), source: 'env.PWD' },
    ];
    // ③ `process.cwd()` 只在执行上下文**一个根都没给**时才当候选 ——
    //    宿主既然告诉了 cwd，就不要拿别的根把它顶掉（那会把「根不可信」
    //    这件事悄悄掩盖掉，而它正是真机误报的根因）。
    const candidates = execCandidates.length > 0
        ? [...execCandidates, ...envCandidates]
        : [...envCandidates, { root: process.cwd(), source: 'process.cwd' }];
    let fallback = null;
    for (const candidate of candidates) {
        const text = normalizePath(candidate.root);
        if (text === '') continue;
        if (isDegradedRoot(text, env)) {
            // 退化根不算数：记下来当兜底，继续往下找真正的会话工作区。
            if (!fallback) fallback = { root: text, source: candidate.source };
            continue;
        }
        return { root: text, trusted: true, source: candidate.source };
    }
    if (fallback) return { root: fallback.root, trusted: false, source: fallback.source };
    return { root: '', trusted: false, source: 'none' };
}

/**
 * 归一化后的「模式 vs 目标」比对（`**` 后缀 = 前缀匹配；目录条目覆盖其下文件）。
 *
 * @param {string} pattern 已归一化的模式。
 * @param {string} target 已归一化的目标路径。
 * @param {{isDirectory: (p: string) => boolean, caseInsensitive: boolean}} ctx
 * @returns {boolean}
 */
function matchNormalizedPattern(pattern, target, ctx) {
    const { isDirectory, caseInsensitive } = ctx;
    let p = pattern;
    const t = target;
    if (!p || !t) return false;
    if (!p.includes('*') && !p.includes('?') && isDirectory(p)) {
        p = `${p}/**`;
    }
    const pf = foldPathCase(p, { caseInsensitive });
    const tf = foldPathCase(t, { caseInsensitive });
    if (pf === '**') return true;
    if (pf.endsWith('**')) {
        const prefix = pf.slice(0, -2);
        if (!prefix) return true;
        if (prefix.endsWith('/')) return tf.startsWith(prefix);
        return tf === prefix || tf.startsWith(prefix + '/') || tf.startsWith(prefix);
    }
    return pf === tf;
}

/**
 * **与根无关**的后缀匹配：相对模式按「路径后缀」命中绝对目标路径。
 *
 * ★ 为什么需要它（真机实测的缺陷 1）：
 *   宿主给的根在真机上不是会话工作区（本机实测是 DSH profile 目录），
 *   于是相对条目 `plugins/x/**` 按根展开后永远命不中目标路径 → 写文件被误判越界。
 *   根不可信时，「这个目标路径的尾部是不是就是这条相对条目」才是可靠的判据。
 *
 * 口径（保守，不引入新正则引擎）：
 *   - `plugins/x/**` → 目标路径里出现 `/plugins/x/` 这一段（按目录边界算）；
 *   - `src/index.js` → 目标路径的尾部就是 `src/index.js`；
 *   - 只支持**尾部 `**`**（与既有通配实现同款），中间通配不做后缀匹配。
 *
 * @param {string} pattern 已归一化的**相对**模式。
 * @param {string} target 已归一化的目标路径。
 * @param {{caseInsensitive: boolean}} ctx
 * @returns {boolean}
 */
function matchRelativeSuffix(pattern, target, ctx) {
    const p = foldPathCase(pattern, { caseInsensitive: ctx.caseInsensitive });
    const t = foldPathCase(target, { caseInsensitive: ctx.caseInsensitive });
    if (!p || !t) return false;
    if (p === '**') return true;
    if (p.endsWith('**')) {
        const dir = p.slice(0, -2).replace(/\/+$/, '');
        if (dir === '') return true;
        return t === dir || t.endsWith(`/${dir}`) || t.includes(`/${dir}/`);
    }
    if (p.includes('*') || p.includes('?')) return false;
    return t === p || t.endsWith(`/${p}`);
}

/**
 * 一个路径匹配一个模式时，**是靠哪一档命中的**（纯函数，判定口径与 {@link pathMatches} 完全一致）。
 *
 * ★ 为什么要有「模式」这一说：命中不等于「路径真在允许范围内」。
 *   - `exact`   = 绝对模式精确命中（最稳）；
 *   - `expanded` = 相对模式按（可信的）根展开后命中（稳）；
 *   - `suffix`  = 根不可信时按**路径后缀**兜底命中 —— 命中了，但那只说明
 *                 「目标路径的尾部碰巧像这条相对条目」，**把握不大**，必须留痕。
 *
 * @param {string} pattern 模式，例如 `src/**`。
 * @param {string} target 目标路径。
 * @param {{root?: string, trustedRoot?: boolean, isDirectory?: (p: string) => boolean, caseInsensitive?: boolean}} [options]
 * @returns {'exact'|'expanded'|'suffix'|'none'}
 */
export function pathMatchMode(pattern, target, options = {}) {
    const root = options.root ?? '';
    const isDirectory = options.isDirectory ?? defaultIsDirectory;
    const caseInsensitive = options.caseInsensitive ?? (process.platform === 'win32');
    // 根可不可信：**只有显式说可信**才按根严格展开；否则允许后缀兜底。
    const trustedRoot = options.trustedRoot === true;
    const ctx = { isDirectory, caseInsensitive };

    const rawPattern = normalizePath(pattern);
    const rawTarget = normalizePath(target);
    if (!rawPattern || !rawTarget) return MATCH_MODE_NONE;

    // ① 绝对模式：老口径（相对的目标路径仍然按根展开）。
    if (isAbsolutePath(rawPattern)) {
        return matchNormalizedPattern(rawPattern, normalizePath(target, root), ctx)
            ? MATCH_MODE_EXACT
            : MATCH_MODE_NONE;
    }

    // ② 相对模式：先按根展开后比对。
    const expandedPattern = root ? `${normalizePath(root)}/${rawPattern}` : rawPattern;
    const expandedTarget = normalizePath(target, root);
    if (matchNormalizedPattern(expandedPattern, expandedTarget, ctx)) return MATCH_MODE_EXPANDED;

    // ③ 根不可信（或没给根）：再按**路径后缀**兜底 —— 与根无关地命中。
    if (trustedRoot) return MATCH_MODE_NONE;
    const relativeIsDirectory = !expandedPattern.includes('*')
        && !expandedPattern.includes('?')
        && isDirectory(expandedPattern);
    const suffixPattern = relativeIsDirectory ? `${rawPattern}/**` : rawPattern;
    return matchRelativeSuffix(suffixPattern, expandedTarget, ctx) ? MATCH_MODE_SUFFIX : MATCH_MODE_NONE;
}

/**
 * 一个路径是否匹配一个模式（`**` 后缀 = 前缀匹配）。
 *
 * ★ 比对前先归一化（声明即写对的另一半）：
 *   - **绝对模式**按老口径精确比对；
 *   - **相对模式**先按工作区根展开 → `src/**` 能命中绝对目标路径；
 *     根不可信（`trustedRoot !== true`）时再按**路径后缀**兜底 →
 *     与根无关地命中（真机缺陷 1：宿主给的根不是会话工作区）；
 *   - 目录条目（无通配符、且确实是已存在的目录）→ 视为 `dir/**`，覆盖其下所有文件；
 *   - 分隔符统一（`\` → `/`）；Windows 风格路径大小写不敏感。
 *
 * @param {string} pattern 模式，例如 `src/**`。
 * @param {string} target 目标路径。
 * @param {{root?: string, trustedRoot?: boolean, isDirectory?: (p: string) => boolean, caseInsensitive?: boolean}} [options]
 * @returns {boolean}
 */
export function pathMatches(pattern, target, options = {}) {
    return pathMatchMode(pattern, target, options) !== MATCH_MODE_NONE;
}

/**
 * 目标路径是否命中模式列表里的任意一条。
 * @param {string[]} patterns
 * @param {string} target
 * @param {{root?: string, isDirectory?: (p: string) => boolean, caseInsensitive?: boolean}} [options]
 * @returns {boolean}
 */
export function matchesAnyPath(patterns, target, options = {}) {
    if (!Array.isArray(patterns)) return false;
    return patterns.some((pattern) => pathMatches(pattern, target, options));
}

/**
 * 这次写操作是靠**哪一条 allow 条目**放行的、又是**靠哪一档模式**命中的。
 *
 * ★ 为什么要有这个函数（真机实测缺陷 1 的尾巴）：
 *   相对 allow 条目在**根不可信**时是靠「路径后缀」兜底命中的 —— 命中了，
 *   但那只说明「目标路径的尾部碰巧像这条相对条目」，**并不说明**目标路径
 *   真在允许范围内。这一档必须能被守卫看见并**留痕**（判定记录里 matchMode=suffix），
 *   否则「放行了但把握不大」这件事又变成查无实据。
 *
 * ★ 口径与 {@link evaluateAction} 的 allow 检查**完全一致**（同一个判定）：
 *   只有**会改东西**的动作才查 allow；只读动作永远放行，不查。
 *
 * @param {{contract: object|null, action: Action}} input
 * @returns {{matched: boolean, mode: string, pattern: string}} 命中的条目与模式。
 */

/**
 * t28（M13）：**纯文档**的扩展名白名单。
 *
 * ★ 只有这几个扩展名算文档。`.js` / `.mjs` / `.cjs` / `.ts` / `.json` /
 *   `.yml` / `.yaml` / `.sh` / `.ps1` **一律不在里面** —— 代码、配置、脚本
 *   绝不能因为「看起来像文档」被放行。
 */
export const DOC_EXEMPT_EXTENSIONS = Object.freeze(['.md', '.markdown', '.txt', '.rst']);

/**
 * t28（M13）：这条路径算不算**纯文档**（写文档不该被 allow 卡住）。
 *
 * 判定**只用路径与扩展名**：扩展名必须在白名单里，**并且**满足下面任一：
 *   ① 在 `docs/` 目录下（任意深度，大小写不敏感）；
 *   ② 文件名以 `readme` 开头且扩展名是 `.md`（`README.md` / `readme.MD` 都算）；
 *   ③ 扩展名是 `.txt` / `.rst`（`notes.txt` 放根目录也算）。
 *
 * ★★ 为什么两个条件缺一不可：只看目录段会被 `docs/example.js` 骗过去
 *   （目录对、扩展名不对）；只看名字会被 `src/docs.js` 骗过去
 *   （名字里带 docs，其实是源码）。
 *
 * @param {unknown} target 目标路径（相对 / 绝对、正斜杠 / 反斜杠都行）。
 * @returns {boolean}
 */
export function isDocExemptPath(target) {
    const raw = typeof target === 'string' ? target.trim() : '';
    if (raw === '') return false;
    const norm = raw.replace(/\\/gu, '/').replace(/\/+$/u, '');
    if (norm === '') return false;
    const segments = norm.split('/').filter((item) => item !== '' && item !== '.');
    if (segments.length === 0) return false;
    // 带 .. 的一律不算（别拿「文档」当跳出工作区的梯子）。
    if (segments.some((item) => item === '..')) return false;
    const base = segments[segments.length - 1];
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot).toLowerCase() : '';
    // ★ 第一道：扩展名必须在文档白名单里（源码 / 配置 / 脚本在这里就被拦下）。
    if (!DOC_EXEMPT_EXTENSIONS.includes(ext)) return false;
    const lower = segments.map((item) => item.toLowerCase());
    const dirs = lower.slice(0, lower.length - 1);
    // ① docs/ 下任意深度的文档。
    if (dirs.includes('docs')) return true;
    // ② README*.md。
    if (ext === '.md' && lower[lower.length - 1].startsWith('readme')) return true;
    // ③ 任意目录的 .txt / .rst。
    return ext === '.txt' || ext === '.rst';
}
/**
 * ★★★ t79：**提醒级**文案（达到提醒阈值，默认 3 轮）。
 *
 * ★ 只提醒、不拦 —— 用户要的是「3 轮轻提醒，继续才升级」，不许把两级做成一级。
 */
export function roundStallReminderText({ intent, streak, remindAt } = {}) {
    const count = Number(streak) || Number(remindAt) || 3;
    const what = String(intent ?? '').trim();
    return `【轮次控制】⚠ 你已连续 ${count} 轮围绕同一件事没有进展（「${what || '（未写意图）'}」）。`
        + '先别重复同样的做法：换一个办法，或者把卡点说清楚（卡在哪一步、报错原文、你已经排除了什么）。';
}

/**
 * ★★★ t79：**中断级**文案（达到中断阈值，默认 5 轮）——必须带可执行出口。
 */
export function roundStallStopText({ intent, streak, stopAt } = {}) {
    const count = Number(streak) || Number(stopAt) || 5;
    const what = String(intent ?? '').trim();
    return `⛔ 已连续 ${count} 轮围绕同一件事没有进展（「${what || '（未写意图）'}」），先停下来。\n`
        + '两条出口，任选一条再继续：\n'
        + '  1) 用 goal_round 记一条新意图，写清「换了什么办法」（换了方法就能继续）；\n'
        + '  2) 把卡点说给用户：卡在哪、报错原文、你已经排除了什么。';
}

export function allowMatchMode({ contract, action } = {}) {
    const act = action ?? {};
    const current = contract ?? null;
    const none = { matched: false, mode: MATCH_MODE_NONE, pattern: '' };
    if (!current || contractIsEmpty(current)) return none;
    const allow = Array.isArray(current.allow) ? current.allow : [];
    if (allow.length === 0) return none;
    // 只有**会改东西**的动作才查 allow（与 evaluateAction 同一口径）。
    if (!isPathCheckedKind(act.kind) || !isWriteKind(act.kind)) return none;
    const root = typeof act.cwd === 'string' ? act.cwd : '';
    const rootTrusted = act.rootTrusted === true;
    const path = normalizePath(act.path, root);
    if (!path) return none;
    for (const pattern of allow) {
        const mode = pathMatchMode(pattern, path, { root, trustedRoot: rootTrusted });
        if (mode !== MATCH_MODE_NONE) {
            return { matched: true, mode, pattern: String(pattern) };
        }
    }
    // ★★ t28（M13）：**纯文档默认放行**（在 allow 条目之外额外放行）。
    //   写 docs/**、README*.md、*.txt、*.rst 不该被 allow 卡住；
    //   ★ 但它**不是**放宽 allow 校验：源码 / 配置 / 脚本走不到这一条
    //     （isDocExemptPath 先看扩展名），仍然老老实实受 allow 约束。
    //   ★ deny 的判定在 evaluateAction 里**先跑**，所以文档豁免越不过禁止边界。
    if (isDocExemptPath(path)) {
        return { matched: true, mode: MATCH_MODE_DOC_EXEMPT, pattern: '' };
    }
    return none;
}

/**
 * 命令文本是否命中某个关键词（不区分大小写的子串匹配）。
 * @param {string} command
 * @param {string} keyword
 * @returns {boolean}
 */
export function commandMatchesKeyword(command, keyword) {
    if (typeof command !== 'string') return false;
    if (typeof keyword !== 'string') return false;
    const needle = keyword.trim().toLowerCase();
    if (!needle) return false;
    return command.toLowerCase().includes(needle);
}

/**
 * 工具名看起来是不是「写类」工具（写 / 改 / 删 / 移动 …）。
 * @param {string} tool
 * @returns {boolean}
 */
export function isWriteTool(tool) {
    const name = String(tool ?? '').toLowerCase();
    if (!name) return false;
    return /(write|edit|patch|create|delete|remove|unlink|move|rename|copy|insert|update|save|write|touch|mkdir|cp|rm)/.test(name);
}

/**
 * 「派活」类工具：把活交给别的会话 / 团队成员 / 子代理。
 *
 * 派活也是**改东西**（改的是别人的工作队列与本会话的任务图），
 * 所以没有契约时它跟写文件一样要被拦下。
 *
 * ★ 只按**通用后缀**认，不写任何具体插件的名字（2026-11-06 上架通用性要求）：
 *   各家的派活工具都叫 `*_send_message` / `*_claim_task` 这种形状，
 *   认后缀就够；写死某个生态的前缀会让插件只能在该生态里用。
 */
const DISPATCH_TOOL_PATTERN = new RegExp(
    '^(subagent$|subagent_fork$|workflow$|send_message$|interrupt_agent$)'
    // ★ 结构化后缀：<动词>_<名词>。各家的派活工具都长这样（派任务 / 改任务 / 加成员），
    //   认「动词+名词」的形状就不必枚举任何具体插件的全名。
    + '|_(send_message|(create|update|reassign|amend|cancel|claim|remove|add)_(task|member))$',
);

/**
 * 「命令类」工具：跑一条命令就能改世界（写文件、装包、推远端 …）。
 *
 * 闸门前不猜命令的意图：**能跑命令 = 能改状态** → 一律当改状态的动作。
 *
 * ★ 2026-11-11（goal-route-gate 复核）：从**精确名单**改成**分段匹配** ——
 *   名单永远追不上宿主的工具命名（`exec` / `run` / `run_command` / `python` / `node` …），
 *   精确名单 = 一条现成的绕过路（闸认不出的工具名 → 判定「只读」→ 放行）。
 *   分段边界（`(^|[._-])…([._-]|$)`）是刻意的：宽松的子串匹配会把
 *   `brunch` 认成 `run`（见下面 WRITE_TOOL_NAME_PATTERN 的同一条理由）。
 */
const COMMAND_TOOL_PATTERN = /(^|[._-])(exec|run|run_command|python|node|pwsh|bash|shell|sh|zsh|cmd|powershell|terminal_open|terminal_send|terminal_signal)([._-]|$)/;

/**
 * 「命令文本」可能待在哪几个参数键里（**不同宿主叫法不一样**）。
 *
 * ★ 2026-11-11：扩到 `code` / `input` / `program` / `source` ——
 *   另一套宿主把要执行的代码放在这几个键里（`exec` 带 `code`、`run` 带 `input`…），
 *   键名认不出来 → 命令文本取不到 → **命令边界检查整条失效**（又是一个绕过口）。
 */
export const COMMAND_ARG_KEYS = Object.freeze([
    'command',
    'cmd',
    'shell',
    'script',
    'code',
    'input',
    'program',
    'source',
]);

/**
 * 「写文件类」工具名（按**工具名**判定，不依赖参数长什么样）。
 *
 * ★ 为什么要有这一条（真机实测出来的 bug）：以前判「写类」要求参数里能认出
 *   路径，而宿主的 write / edit 工具用的是 `file_path` 这个键 → 路径认不出来 →
 *   动作被判成「其它」→ **无契约硬闸把它放过去了**（实测：未声明契约时
 *   `write` 往 %TEMP% 写文件成功，而 `pwsh` 被拦）。
 *   按工具名判就不依赖参数形状：`write` / `edit` / `patch` / `mkdir` … 一律算写。
 *
 * 分隔符边界（`(^|[._-])…([._-]|$)`）是刻意的：宽松的子串匹配会把
 * `confirm` / `perform` 里的 “rm” 也当成写工具。
 */
const WRITE_TOOL_NAME_PATTERN = /(^|[._-])(write|edit|patch|create|delete|remove|unlink|move|rename|copy|insert|update|save|touch|mkdir|rmdir|rm|cp|truncate|overwrite|append)([._-]|$)/;

/**
 * 「改宿主状态」类工具：装卸插件、写记忆/文档、建提醒、发布推送、重启宿主、
 * 落需求卡片（写类 intake_*）。
 *
 * 这一族是**扩展**：用户点名的四类（写文件 / 改状态的命令 / 派活 / 装卸插件）之外，
 * 这些动作同样会改变真实世界的状态，没有目标契约时也不该顺手就做。
 */
const MANAGE_TOOL_PATTERN = /^(plugin_manager$|mnemon_runtime_memory$|mnemon_remember$|mnemon_document_manage$|mnemon_document_create$|mnemon_memory_body_(create|merge|update)$|schedule_(create|update|delete)$|vault_(run|apply|delete)$|continuum_(restart|cancel_restart|handoff|park_goal|recover_now)$|terminal_(open|send|signal)$|intake_(card|confirm|verify)$)/;

/**
 * 「协调 / 通信 / 提问」类工具名（**额外永远放行**的补充名单）。
 *
 * ★ 为什么这一族永不被「先声明目标」那道闸拦（真机实测缺陷 B）：
 *   成员会话的工具表由团队 toolFilter 白名单决定，白名单里没有 goal_* →
 *   声明契约的工具拿不到，而闸要求先声明 → **死锁**。真机实测里连
 *   `*_send_message`（找队长求助）都被同一个闸拦下，成员只能干等超时。
 *   闸不得存在「解不开」的状态：求助与协调永远放行。
 *
 * ★ ★ 这张表**不再承担闸的主要判断**（真机事故：计划模式被无契约闸拦下）：
 *   闸的判据已经换成「**这个动作改不改东西**」（见 {@link isMutatingAction}）。
 *   这张表只负责一件表外的事：**本来会改东西、但必须永远放行**的协调类工具
 *   （发消息 / 认领任务 / 更新任务 / 问用户）—— 它们改的是**沟通状态**，
 *   不是用户的工作成果，而且被拦了就没人能来解套。
 *
 * 写类工具（write / edit / pwsh / plugin_manager / terminal_*）**不在**这一族里 ——
 * 它们照样被无契约硬闸拦。
 */
export const COORDINATION_TOOL_NAMES = Object.freeze([
    'send_message',
    'claim_task',
    'update_task',
    'status',
    'ask_user_question',
]);

/** 兼容别名：语义上它现在是「后缀表」而不是「精确名表」。 */
export const COORDINATION_TOOL_SUFFIXES = COORDINATION_TOOL_NAMES;

/**
 * 「协调 / 通信 / 提问」类工具的**前缀**（`intake_*` 需求质询、`goal_*` 自己的工具）。
 * @type {readonly string[]}
 */
export const COORDINATION_TOOL_PREFIXES = Object.freeze(['intake_', 'goal_']);

/**
 * 这个工具是不是「协调 / 通信 / 提问」类（无契约也放行）。
 *
 * @param {string} tool
 * @returns {boolean}
 */
export function isCoordinationTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    // ★ 按**后缀**认（2026-11-06 通用性）：`send_message` / `*_send_message` 都算，
    //   这样任何一家子代理插件的协调工具都能被认出来，不用把名字写进本插件。
    if (COORDINATION_TOOL_NAMES.some((suffix) => name === suffix || name.endsWith(`_${suffix}`))) {
        return true;
    }
    return COORDINATION_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * 「计划 / 记账」类工具：只表达**打算做什么**，**不改任何东西**。
 *
 * ★ 为什么要有这一族（真机事故：计划模式被无契约闸拦下，整轮对话失败）：
 *   计划模式里模型调 `exit_plan_mode` 呈交计划（参数里只有 plan 正文），
 *   而「无契约硬闸」要求先有目标契约 —— **逻辑倒置**：计划模式本来就是
 *   **用来定目标的**，要求它先有目标才能提计划，等于把唯一的出路堵死，
 *   宿主直接返回 MALFORMED_RESPONSE，整轮对话报废。
 *   同一族里被误伤的还有 `todo_write` / `create_goal` / `update_goal`：
 *   它们的**名字**里有 write / create / update，按工具名判「写类」会被误当成改状态。
 *
 * ★ 这一族**只是「不改东西」的补充说明，不是闸的判据**：
 *   闸的判据是「**这个动作改不改东西**」（见 {@link isMutatingAction}）；
 *   **认不出的工具一律当「不改东西」→ 放行**（宁可漏拦，不许把用户锁死）。
 *   所以 DSH 以后新增任何工具，都**不需要**先加进这张表才安全。
 *
 * @type {readonly string[]}
 */
export const PLAN_INTENT_TOOL_NAMES = Object.freeze([
    // 计划模式：呈交计划（参数里只有 plan 正文，不碰文件、不跑命令）。
    'exit_plan_mode',
    // 记账：任务清单（只改会话里的待办展示，不动工作区）。
    'todo_write',
    // DSH 原生目标工具（不是本插件的 goal_*）：立目标 / 看目标 / 改状态。
    'create_goal',
    'get_goal',
    'update_goal',
    // 读技能说明（只加载上下文，不改任何东西）。
    'skill',
    // 呈交交付物（只告诉宿主「这些文件是给用户看的」，不写盘）。
    'present',
]);

/**
 * 这个工具是不是「计划 / 记账」类（只表达意图，**不改任何东西**）。
 *
 * @param {string} tool
 * @returns {boolean}
 */
export function isPlanIntentTool(tool) {
    const name = String(tool ?? '').trim();
    if (name === '') return false;
    return PLAN_INTENT_TOOL_NAMES.includes(name);
}

/**
 * 工具名是不是「写文件类」（`write` / `edit` / `patch` / `mkdir` …）。
 * @param {string} tool
 * @returns {boolean}
 */
export function isWriteToolName(tool) {
    const name = String(tool ?? '').toLowerCase();
    if (!name) return false;
    return WRITE_TOOL_NAME_PATTERN.test(name);
}

/**
 * 工具名是不是「命令类」（`pwsh` / `bash` / `terminal_*` …）。
 * @param {string} tool
 * @returns {boolean}
 */
export function isCommandTool(tool) {
    const name = String(tool ?? '').toLowerCase();
    if (!name) return false;
    return COMMAND_TOOL_PATTERN.test(name);
}

/**
 * 这个工具是不是「派活」类。
 * @param {string} tool
 * @returns {boolean}
 */
export function isDispatchTool(tool) {
    const name = String(tool ?? '').toLowerCase();
    if (!name) return false;
    return DISPATCH_TOOL_PATTERN.test(name);
}

/**
 * 这个工具是不是「改宿主状态」类。
 * @param {string} tool
 * @returns {boolean}
 */
export function isManageTool(tool) {
    const name = String(tool ?? '').toLowerCase();
    if (!name) return false;
    return MANAGE_TOOL_PATTERN.test(name);
}

/**
 * 这个动作会不会「改东西」。
 *
 * 口径（**保守地只拦明确会改状态的**）：
 *   - 写文件（kind = write）；
 *   - 跑命令（kind = command）—— 命令能改状态就也能删状态，闸门前不猜命令的意图；
 *   - 派活（kind = dispatch）；
 *   - 改宿主状态 / 装卸插件（kind = manage）。
 * 其它一律当只读放行：读文件、搜索、查会话、看日志、提计划、记账 …
 *
 * ★ ★ **认不出就放行**（未知工具的默认口径，这一行是硬闸的地基）：
 *   DSH 以后新增任何工具，这张表都认不出它 —— 认不出时一律当「不改东西」→ 放行。
 *   **宁可漏拦，不许把用户锁死**（硬闸的既有原则：闸不得存在「解不开」的状态；
 *   真机事故就是被锁死过一次：计划模式被拦 → 整轮对话失败）。
 *   想收紧就往表里加一条，**但不要把默认值改成「拦」**。
 *
 * @param {Action} action
 * @returns {boolean}
 */
export function isMutatingAction(action) {
    const act = action ?? {};
    // ★ 计划 / 记账类工具**永远不算改状态**（先判它，别让名字里的
    //   write / create / update 把 todo_write / create_goal 误判成写文件）。
    if (isPlanIntentTool(act.tool)) return false;
    const kind = String(act.kind ?? '');
    if (kind === 'write' || kind === 'command' || kind === 'dispatch' || kind === 'manage') return true;
    // 按**工具名**兜底：写文件 / 跑命令 / 派活 / 改宿主状态 —— 不依赖参数形状
    // （实测 bug：write 工具的参数键是 file_path，认不出路径就会被当成只读放过去）。
    if (isWriteToolName(act.tool)) return true;
    if (isCommandTool(act.tool)) return true;
    return isDispatchTool(act.tool) || isManageTool(act.tool);
}

/**
 * 动作类别是不是「写类」（路径类边界规则按它判定）。
 * @param {string} kind
 * @returns {boolean}
 */
export function isWriteKind(kind) {
    const value = String(kind ?? '');
    return value === 'write' || value === 'dispatch' || value === 'manage';
}

/**
 * 这个动作类别要不要跑**路径边界**判定（deny 的路径检查 + allow 的路径检查）。
 *
 * ★ 为什么只读动作不跑（真机实测的缺陷 3）：
 *   `codekg_impact`（只读）参数是 `{target:'pathMatches'}`，`pathMatches` 是函数名
 *   不是路径 —— 守卫把它拼成 `<根>/pathMatches` 再去比 deny，于是命中
 *   `profiles/**` 被判 path-denied，整次只读调用被拒。
 *   读一读不会改任何东西，deny 的路径边界只该管**会改东西**的动作。
 *
 * @param {string} kind
 * @returns {boolean}
 */
export function isPathCheckedKind(kind) {
    const value = String(kind ?? '');
    return value === 'write' || value === 'dispatch' || value === 'manage' || value === 'command';
}

/**
 * 一句话说清「本次用的根」与「相对条目按哪里展开」——
 * 让人一眼看出这次被拦是**根的问题**还是**真越界**。
 *
 * @param {string} root
 * @param {boolean} trusted
 * @returns {string}
 */
export function describeRoot(root, trusted) {
    const text = String(root ?? '').trim();
    if (text === '') {
        return '本次用的根：（取不到 —— 不是会话工作区）'
            + '相对条目只能按路径后缀匹配；要在契约里精确放行，请写绝对路径。';
    }
    if (trusted) {
        return `本次用的根：${text}（可信）——相对条目按这个根展开；要精确放行请写绝对路径。`;
    }
    return `本次用的根：${text}（不可信：退化根，落在 DSH profile 目录或取不到，不是会话工作区）`
        + '——相对条目改按路径后缀匹配；要精确放行请写绝对路径。';
}

/**
 * 从宿主的执行上下文里抽出「这次动作」的形状（纯读取，不做任何 I/O）。
 *
 * 宿主给守卫的是一个 execution 对象：带工具名、参数、调用方 agent。
 * 这里尽量宽容地找路径与命令字段，找不到就留空 —— 找不到不等于越界。
 *
 * @param {any} execution
 * @returns {Action}
 */
export function actionFromExecution(execution = {}) {
    const args = execution?.args ?? execution?.arguments ?? execution?.input ?? {};
    const pick = (source, keys) => {
        for (const key of keys) {
            const value = source?.[key];
            if (typeof value === 'string' && value.trim() !== '') return value;
        }
        return '';
    };
    const tool = String(execution?.name ?? execution?.tool ?? '');
    // 工作区根：探测 + **可信度**（退化根 = DSH profile 目录，不是会话工作区）。
    const workspace = detectWorkspaceRoot(execution);
    // ★ 计划 / 记账类工具：只表达意图（`exit_plan_mode` 的参数里只有 plan 正文）。
    //   **不抽路径也不抽命令** —— 计划正文里出现的文件名 / 命令行不是「这次要改的东西」，
    //   抽出来会被当成目标路径去比 deny / allow（正文被当路径 → 误判越界 → 整轮失败）。
    const planIntent = isPlanIntentTool(tool);
    // 路径键：宿主不同工具叫法不一样（path / file / file_path / filePath …）。
    // ★ `file_path` 必须在内：write / edit 工具用它 —— 认不出路径，那个动作会被
    //   当成「其它」放过去（真机 bug：无契约时 write 写文件成功了）。
    // ★ `target` **不在里面**：codekg_impact / codekg_query 的 target 是**符号名**
    //   （'pathMatches'），当成路径会被拼成 `<根>/pathMatches` → 命中 deny 的
    //   `profiles/**` → 整次只读调用被判 path-denied（真机实测缺陷 3）。
    const path = planIntent
        ? ''
        : (pick(args, ['path', 'file', 'file_path', 'filePath', 'filepath', 'filename'])
            || pick(execution, ['path', 'file', 'file_path', 'filePath']));
    // ★ 命令文本：先取老键名（command/cmd/shell/script），
    //   **命令族工具**再取扩展键名（code/input/program/source）——
    //   另一套宿主把要执行的代码放在那几个键里，认不出来 → 命令边界检查整条失效。
    //   ★ 扩展键**只对命令族工具生效**：否则一个带 `source` 字段的普通工具
    //   会被误判成「命令类」→ 无契约硬闸把它也拦了（误伤）。
    const command = planIntent
        ? ''
        : (pick(args, ['command', 'cmd', 'shell', 'script'])
            || (isCommandTool(tool) ? pick(args, COMMAND_ARG_KEYS) : '')
            || pick(execution, ['command', 'cmd']));
    let kind = 'other';
    if (planIntent) {
        // 计划 / 记账类：既不是写类也不是命令类 → 一律当「其它」（只读）。
        kind = 'other';
    } else if (path && isWriteTool(tool)) kind = 'write';
    else if (command) kind = 'command';
    else if (path) kind = 'read';
    // 按工具名兜底（不依赖参数形状）：write / edit / pwsh / bash …
    else if (isWriteToolName(tool)) kind = 'write';
    else if (isCommandTool(tool)) kind = 'command';
    else if (isDispatchTool(tool)) kind = 'dispatch';
    else if (isManageTool(tool)) kind = 'manage';
    const rounds = Number(execution?.roundsSinceProgress ?? 0);
    return {
        tool,
        kind,
        path: path ? normalizePath(path) : '',
        // 工作区根：相对路径按它展开（守卫比对时用）。
        cwd: workspace.root,
        // 这个根可不可信（false = 退化根 / 取不到 → 相对条目走后缀兜底，
        // 且不产出「工作区外」提醒 —— 拿一个错的根去报警只会遮蔽真正有用的提醒）。
        rootTrusted: workspace.trusted,
        command,
        roundsSinceProgress: Number.isFinite(rounds) ? rounds : 0,
    };
}

/**
 * 判定一个动作是否偏离目标契约。
 *
 * @param {{contract: object|null, action: Action}} input
 * @returns {Verdict}
 */
export function evaluateAction({ contract, action } = {}) {
    const act = action ?? {};
    const current = contract ?? null;
    // 没有契约（或契约是空的）→ 一律放行：不能在用户还没声明目标时拦人。
    if (!current || contractIsEmpty(current)) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_NONE,
            detail: '这个会话还没有目标契约，本次动作放行。',
        };
    }

    const deny = Array.isArray(current.deny) ? current.deny : [];
    const allow = Array.isArray(current.allow) ? current.allow : [];
    // ★ 比对前归一化：相对条目按工作区根展开、目录条目覆盖其下文件、大小写统一。
    //   （真机统计：4 次被拦是因为声明写了相对路径，而工具给的是绝对路径。）
    const root = typeof act.cwd === 'string' ? act.cwd : '';
    const rootTrusted = act.rootTrusted === true;
    const path = normalizePath(act.path, root);
    const command = typeof act.command === 'string' ? act.command : '';
    // ★ 路径边界规则**只对会改东西的动作**生效（真机实测缺陷 3）：
    //   只读动作（kind = read / other）永远放行 —— 读一读不改任何东西。
    const pathChecked = isPathCheckedKind(act.kind);

    // ① 命中 deny 的路径
    if (pathChecked) {
        for (const pattern of deny) {
            if (path && pathMatches(pattern, path, { root, trustedRoot: rootTrusted })) {
                return {
                    verdict: VERDICT_HARD,
                    rule: RULE_PATH_DENIED,
                    detail: `目标路径 ${path} 命中了你写下的禁止边界「${pattern}」。${describeRoot(root, rootTrusted)}`,
                };
            }
        }
    }

    // ② 写类动作的路径不在 allow 里
    //    （口径与 allowMatchMode 完全一致 —— 同一个判定，不另写一套）
    if (pathChecked && path && isWriteKind(act.kind) && allow.length > 0
        && !allowMatchMode({ contract: current, action: act }).matched) {
        return {
            verdict: VERDICT_HARD,
            rule: RULE_PATH_NOT_ALLOWED,
            detail: `写操作的目标路径 ${path} 不在允许范围（${allow.join('、')}）里。${describeRoot(root, rootTrusted)}`,
        };
    }

    // ③ 命令文本命中 deny 关键词
    for (const keyword of deny) {
        if (command && commandMatchesKeyword(command, keyword)) {
            return {
                verdict: VERDICT_HARD,
                rule: RULE_COMMAND_DENIED,
                detail: `命令「${command.trim()}」命中了你写下的禁止项「${keyword}」。`,
            };
        }
    }

    // ④ 长期无进展（软信号，不拦）
    const rounds = Number(act.roundsSinceProgress ?? 0);
    if (Number.isFinite(rounds) && rounds >= NO_PROGRESS_ROUNDS) {
        return {
            verdict: VERDICT_SOFT,
            rule: RULE_NO_PROGRESS,
            detail: `距离上一次可核对的进展已经过去 ${rounds} 轮（门槛 ${NO_PROGRESS_ROUNDS} 轮）。`,
        };
    }

    return {
        verdict: VERDICT_OK,
        rule: RULE_NONE,
        detail: '没有命中任何漂移规则。',
    };
}

/**
 * 判定「当前会话没有目标契约」时，这个动作能不能做。
 *
 * 这道闸管的是**有没有契约**，不是契约里写了什么。
 *
 * ★ ★ 判据 = 「**这个动作改不改东西**」（不是「这个工具名在不在名单里」）：
 *   - **不改东西** → 永远放行：读文件 / 搜索 / 查资料 / 读说明 / 提计划 / 记账 /
 *     提问 / 交流（发消息、认领任务、更新任务）；
 *   - **会改东西** → hard 拒绝：写文件 / 跑命令 / 派活 / 装卸插件 / 改宿主状态。
 *
 * ★ 为什么要换判据（真机事故：计划模式被无契约闸拦下，整轮对话失败）：
 *   旧口径是「按**工具名**列白名单」——列一个漏一个：`exit_plan_mode` / `todo_write` /
 *   `create_goal` 这些不在名单里，就被当成「会改东西」硬拦。
 *   而计划模式本来就是**用来定目标的**，要求它先有目标才能提计划 = 把唯一的出路堵死
 *   （宿主返回 MALFORMED_RESPONSE，整轮对话报废）。
 *   现在判据是动作的性质，**DSH 以后新增任何工具都不需要先加进名单才安全**。
 *
 * ★ ★ **认不出就放行**（未知工具的默认口径，这一行是硬闸的地基）：
 *   判不出来的工具一律走「不改东西」那一档 → 放行。
 *   **宁可漏拦，不许把用户锁死** —— 硬闸不得存在「解不开」的状态
 *   （真机事故就是被锁死过一次：计划模式被拦 → 整轮对话失败）。
 *   想收紧就往「会改东西」那张表里加一条，**但不要把默认值改成「拦」**。
 *
 * ★ 闸不得存在「解不开」的状态（真机实测缺陷 B）：
 *   ① **协调 / 通信 / 提问类动作**（发消息、问用户、认领任务、需求质询）→ 放行；
 *      被拦了就没人能来解套（真机实测：成员连找队长求助都被拦，只能干等超时）。
 *   ② 调用方**根本拿不到** goal_declare（工具白名单剥掉了 goal_*）→ 放行 + 告警；
 *      要求一个拿不到的工具等于死锁。`canDeclare` 由调用方用宿主工具表判定。
 *
 * @param {{action: Action, canDeclare?: boolean}} input
 *   `canDeclare`：这个调用方能不能拿到 goal_declare（默认 true = 能）。
 * @returns {Verdict}
 */
export function evaluateNoContract({ action, canDeclare = true } = {}) {
    const act = action ?? {};
    // ① 计划 / 记账类：只表达意图（提计划、记待办、立目标），**不改任何东西** → 放行。
    //    真机事故就是这一条漏了：exit_plan_mode 被拦 → 整轮对话失败。
    if (isPlanIntentTool(act.tool)) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_NONE,
            detail: '计划 / 记账类动作：只表达「打算做什么」，不改任何东西 —— 没有目标契约也放行。',
        };
    }
    // ② 协调 / 通信 / 提问类：永不被这道闸拦（求助永远开着）。
    if (isCoordinationTool(act.tool)) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_COORDINATION_ALLOWED,
            detail: '协调 / 通信 / 提问类动作：没有目标契约也放行（硬闸不得让人解不开）。',
        };
    }
    // ③ 判据 = 「这个动作改不改东西」：只读 / 非改动类 → 放行。
    //    ★ 认不出的工具也走这里 —— **默认放行**（宁可漏拦，不许把用户锁死）。
    if (!isMutatingAction(act)) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_NONE,
            detail: '这个动作不改任何东西（读一读 / 查一查 / 问一问）—— 没有目标契约也放行。',
        };
    }
    // ④ 拿不到 goal_declare：闸要求一个这个调用方用不了的工具 → 死锁 → 降级放行。
    if (canDeclare === false) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_NO_CONTRACT_DEGRADED,
            detail: '这个调用方拿不到 goal_declare（工具白名单剥掉了 goal_*）—— '
                + '硬闸降级放行，否则会把人锁死；要声明契约请在能拿到 goal_* 的会话里做。',
        };
    }
    // ⑤ 会改东西 → 先声明目标再动手。
    return {
        verdict: VERDICT_HARD,
        rule: RULE_NO_CONTRACT,
        detail: NO_CONTRACT_MESSAGE,
    };
}

/**
 * 把一次 hard 判定渲染成给模型看的中文拒绝文本。
 * 必须说清三件事：**哪条规则**、**命中了哪条边界**、**接下来怎么办**。
 *
 * @param {Verdict} verdict
 * @param {Action} action
 * @param {object} contract
 * @returns {string}
 */
export function formatDenial(verdict, action, contract) {
    const lines = ['【目标契约守卫】这次操作被拦下：' + verdict.detail];
    lines.push(`- 命中的规则：${verdict.rule}`);
    if (action?.path) lines.push(`- 目标路径：${action.path}`);
    if (action?.command) lines.push(`- 目标命令：${action.command.trim()}`);
    if (action?.tool) lines.push(`- 触发工具：${action.tool}`);
    if (action?.cwd) {
        lines.push(`- 本次用的根：${action.cwd}`
            + `${action?.rootTrusted === true ? '（可信）' : '（不可信 / 退化根 —— 那不是会话工作区）'}`);
    }
    const deny = Array.isArray(contract?.deny) ? contract.deny : [];
    const allow = Array.isArray(contract?.allow) ? contract.allow : [];
    if (deny.length > 0) lines.push(`- 你写下的禁止项：${deny.join('、')}`);
    if (allow.length > 0) lines.push(`- 你写下的允许范围：${allow.join('、')}`);
    lines.push('- 怎么办：换一个在允许范围内的做法；确实要改契约，就先调用 goal_amend 写清理由（至少 8 个字符）再继续。');
    return lines.join('\n');
}

/**
 * 把「无契约硬闸」的拒绝渲染成给模型看的中文文本。
 *
 * 口径固定：**说清哪条规则、这次要做什么、接下来怎么办**，
 * 并且**必须点名 goal_declare**（不然模型会反复试别的工具）。
 *
 * @param {Action} action
 * @returns {string}
 */
export function formatNoContractDenial(action) {
    const act = action ?? {};
    const lines = ['【目标契约守卫】这次操作被拦下：' + NO_CONTRACT_MESSAGE];
    lines.push(`- 命中的规则：${RULE_NO_CONTRACT}`);
    if (act.tool) lines.push(`- 触发工具：${act.tool}`);
    if (act.path) lines.push(`- 目标路径：${act.path}`);
    if (act.command) lines.push(`- 目标命令：${act.command.trim()}`);
    lines.push('- 怎么办：先调用 goal_declare 声明目标契约（目标 / 允许 / 禁止 / 验收），再重试这次动作；'
        + '只是读一读、查一查的话用 goal_ack 记一笔就行。');
    return lines.join('\n');
}

/**
 * M1 契约对账硬闸（2026-11-09）：用户发话后的这一轮，**先对账再干活**。
 *
 * ★ 为什么要有这道闸：原来「用户发话后要对账」只靠系统提示 + 事后补一条欠账，
 *   模型可以整轮不对账直接开干 —— 用户看到的后果是「说了半天，它一句都没对上账就动手了」。
 *   这道闸把它变成**确定性拒绝**：拦一次，并给出可照抄的下一步。
 *
 * ★ 放行清单（**这三类一律不拦**，否则模型无法自救）：
 *   ① 对账类：goal_ack / goal_amend / goal_history / goal_debts，以及两条**自救出口**
 *      goal_board_claim / goal_declare（`goal_get` 从来不存在，t65 已把它从注释里清掉）。
 *   ② 只读类：read / glob / grep / 各类查询 —— 拦住「先看一眼状态」只会把模型钉死在原地。
 *   ③ 协作类（*_status / *_claim_task / *_send_message 这类通用形状）与**自动轮**（agentDriven）：
 *
 * ★ 保守方向：认不出的工具**照拦**（宁可多拦一次，也不要漏掉真正的「先干活」）——
 *   因为被拦时给出的文案里有**可直接照抄的 goal_ack 调用**，一步就能解锁，不会死循环。
 */
export const ACK_GATE_PASS_TOOLS = Object.freeze([
    'goal_ack',
    'goal_amend',
    'goal_history',
    'goal_debts',
    // ★★★ t64：**合并闸的出口必须自己能通行** —— 否则「照抄这一句就够」是假的：
    //   用户发话后对账闸 armed，模型按提示去调 goal_board_claim，它自己先被拦。
    'goal_board_claim',
    // ★ 无契约闸的出口同理：还没声明契约的会话要先能 goal_declare。
    'goal_declare',
]);

/** 只读类工具（永不拦）：看一眼状态是模型的合法自救动作。 */
export const ACK_GATE_READONLY_TOOLS = Object.freeze([
    'goal_status',
    'read',
    'glob',
    'grep',
    'web_search',
    'web_fetch',
    'session_search',
    'session_trace',
    'session_event_search',
    'session_event_read',
    'ask_user_question',
    'continuum_status',
]);
// ★ 上架要求「认形状不认名字」：这里**只写通用只读工具**；
//   协作类工具（*_status / *_task / send_message …）由 isCoordinationTool 按形状放行，
//   绝不把某家插件的全名写进源码。

/** ★★ t55：合并闸的工具名（一次调用完成「对账 + 查看板 + 登记占用」）。 */
export const BOARD_CLAIM_TOOL_NAME = 'goal_board_claim';

/** ★★ t55：看板闸只在「多会话同时活动」时启用（单会话必须完全无感）。 */
export const BOARD_GATE_MIN_ACTIVE_SESSIONS = 2;

/**
 * ★★ t55：这条写入 / 派活要不要看板闸拦。
 *
 * 用户口径：「单开一个会话干活必须完全无感」。所以只有**≥2 个会话在最近有活动**时才启用。
 *
 * @param {{activeSessions?: number}} input 当前活跃会话数。
 * @returns {boolean} true = 启用看板闸。
 */
export function shouldEnforceBoardGate({ activeSessions = 0 } = {}) {
    return Number(activeSessions) >= BOARD_GATE_MIN_ACTIVE_SESSIONS;
}

/**
 * ★★ t55：被看板闸拦下时给的「下一步」——**只有一条命令**，而且必须能照抄成功。
 *
 * @param {{tool?: string}} [input] 被拦的工具名（只用于说明，不影响命令）。
 * @returns {string} 提示文案。
 */
export function boardGateNextStep({ tool = '' } = {}) {
    const what = String(tool ?? '') === '' ? '这条操作' : `\`${tool}\``;
    return [
        `先看一眼占用看板，再动手：${what}会改共享文件，而现在有别的会话也在干活。`,
        '照抄这一句就够（一条命令同时完成对账 + 看板 + 登记占用）：',
        `  ${BOARD_CLAIM_TOOL_NAME}({ repo: "<仓库绝对路径>", scope: ["<你要动的文件或目录>"] })`,
        '调用成功后，本轮剩下的写 / 派活都不会再被拦。',
    ].join('\n');
}

/** 被拦时给出的「下一步」——**必须能照抄**，所以直接写出工具名与参数。 */
export function ackGateNextStep() {
    // ★★ t55：这里曾经写的是 `goal_ack({ goalId: ..., note: ... })` —— **那个签名根本不存在**
    //   （真实工具只有 `reason` 一个必填参数），照抄必然失败，这就是用户「反复试了几次才搞对」的
    //   直接原因。现在只给一条真实签名；并且删掉了「仅提示、不拦截 / 照常执行」那种与实际行为
    //   矛盾的措辞（拒绝就是拒绝）。
    return [
        '先对账，再动手。照抄这一句就够（唯一必填参数是 reason）：',
        '  goal_ack({ reason: "已理解用户这一轮的诉求，按这个口径继续" })',
        '对完账之后，同一轮里不会再被拦。要改目标就改用 goal_amend({ reason: "...", ... })——两者选一个，不要都调。',
    ].join('\n');
}

/**
 * 判定这次调用该不该被「对账闸」拦下。
 *
 * @param {{tool?: string, spokeThisTurn?: boolean, acked?: boolean, agentDriven?: boolean}} input
 *   tool 被调用的工具名；spokeThisTurn 用户这一轮发过话；acked 本轮已对账；agentDriven 自动轮。
 * @returns {{kind: 'deny', reason: string}|null} 拦下时的拒绝对象；放行返回 null。
 */
/**
 * ⚠️ **2026-11-11（t2）：这道闸已被拆掉** —— 不拦人、不提醒、不注入（开关 `ACK_GATE_ENABLED` 常关）。
 *
 * 降级理由（按事实记，不粉饰）：
 *   ① 第一次：每步 `ackGateArm(Date.now())` → ack 完下一步又拦；
 *   ② 第二次：同轮不再重复 arm（生效），但**每个目标轮**仍被当成「用户发话」；
 *   ③ 第三次：`isHarnessInjectedMessage` 三层判定 + 与字段无关的兜底，单测全绿，**真机重启后依然被拦**；
 *     注入消息的真实形状始终拿不到（宿主源码在 app.asar、落盘不留注入原文、事件检索超时），三层判定是**猜的**。
 *   结论：提醒对账的价值 << 锁死用户/会话的风险。**这道闸绝不再返回 deny。**
 *
 * 现在的口径：
 *   - {@link judgeAckGate} **永远返回 null**（保留函数名只是为了让既有调用方/测试不必改签名）；
 *   - {@link ackGateWouldRemind} 表达「**本来会提醒**」——**开关关着，恒返回 false**；
 *   - {@link ackGateReminderFor} 给出提示文案（给日志/面板看，不再塞进任何拒绝理由）。
 *
 * ★ 想恢复拦截前，先拿到**真实的注入消息字段**（见 index.js 的 ackgate-samples.jsonl 采样），别再靠猜。
 */
/**
 * ★★ 这道对账闸的**总开关**（2026-11-11 t2 起常关）。
 *
 * ★ 为什么留着一个开关：这道闸的判定逻辑（哪些工具放行、哪些拦）本身是对的，
 *   错的是**它凭什么有拦截权** —— 「用户这一轮发过话没有」在真机上判不准，
 *   判错就把用户的会话锁死。所以闸拆掉了，但**判定逻辑原样存档**，
 *   将来若拿到可靠的「谁在说话」字段，把这里改成 true 就能原样恢复。
 */
const ACK_GATE_ENABLED = false;
export function ackGateWouldRemind({ tool, spokeThisTurn, acked, blockedThisTurn, agentDriven } = {}) {
    // ★★ 闸已移除：恒返回 false（不再提醒，也不再有人拿它去拦）。
    //   ↓↓↓ 下面那段是「这道闸本来会怎么判」的存档 —— 逻辑一个字没动，只是走不到。
    if (ACK_GATE_ENABLED !== true) return false;

    const name = String(tool ?? '').trim();
    if (name === '') return false;
    // ★ 自动轮不拦：它的授权来自任务，不来自「人说话」。
    if (agentDriven === true) return false;
    // ★ 用户这一轮没发话 → 不是本闸的事（那是别的闸的活）。
    if (spokeThisTurn !== true) return false;
    // ★ 本轮已对账 → 放行。
    if (acked === true) return false;
    // ★★ 2026-11-09 修真机死锁（14:29 亲测：ack 完 pwsh 仍被拦）：**同一轮最多拦一次**。
    //   这道闸的价值是「提醒一次先对账」，不是「把模型钉死在只能调对账类工具」。
    //   拦过一次就放行 —— 宁可漏拦一次，也绝不制造死锁。
    if (blockedThisTurn === true) return false;
    if (ACK_GATE_PASS_TOOLS.includes(name)) return false;
    if (ACK_GATE_READONLY_TOOLS.includes(name)) return false;
    if (isCoordinationTool(name)) return false;
    return true;
}

/**
 * 宿主管家在**目标续跑**时注入的标记（真机证据：2026-11-09 15:0x，session-4054790d ——
 * goal 会话每轮都会 arm 一次：账本里「用户发话，本轮待对账」→ 拦 pwsh → 下一轮又 arm）。
 * 注入文本形如 `<goal_round> Objective: …`、`<continuum_resume>…`）。
 *
 * ★ 这些标记**真人不会自己打出来**（以尖括号标签开头），所以按它们判「非人发」是安全的。
 */
export const HARNESS_INJECTED_MARKERS = Object.freeze([
    '<goal_round',
    '<continuum_',
    '<harness_',
    '<system_',
    '<session_',
    '<tool_',
]);

/**
 * 这条消息是不是**宿主管家自己注入**的（续跑 / 恢复 / 系统提示），而不是真人打的字。
 *
 * ★ 判定分三层，每层独立可用（拿不到上一层就用下一层，不赌单一字段名）：
 *   ① 结构层：消息自带的来源标记 `source` / `origin` / `meta`（对象或字符串），
 *      命中 /goal|round|resume|continuum|harness|plugin|inject|system/i ⇒ 注入；
 *   ② 布尔层：`injected` / `synthetic` / `virtual` / `hidden` / `auto` 显式为真 ⇒ 注入；
 *   ③ 标记层：文本去首尾空白后以 {@link HARNESS_INJECTED_MARKERS} 里的标签开头 ⇒ 注入。
 *
 * ★ 关于「真实字段名」的诚实说明（按复核要求写在这里，不按中文关键词硬猜）：
 *   宿主的消息结构在 app.asar 里，本机取不到源码；
 *   `~/.dsh/sessions` 递归全量扫过一遍 `goal_round` 是 **0 命中**（落盘时不留注入原文）；
 *   `session_event_search(goal_round)` 超时，拿不到线上原始形状。
 *   所以这里**三层并列**：任一层命中即认定注入；三层都不命中才当人发。
 *   宿主以后换字段名也不怕 —— 只要注入文本还是 `<goal_round …>` 形状，第三层照样成立。
 *
 * @param {any} message pre-step 的 decision.messages 里的一条。
 * @returns {boolean}
 */
export function isHarnessInjectedMessage(message) {
    if (!message || typeof message !== 'object') return false;
    const role = String(message.role ?? message.author ?? '').toLowerCase();
    if (role !== 'user') return false;
    // ① 结构层：来源标记（对象/字符串都看，键名放宽到 source / origin / meta）。
    for (const key of ['source', 'origin', 'meta']) {
        const raw = message[key];
        if (raw === undefined || raw === null) continue;
        const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
        if (/goal|round|resume|continuum|harness|plugin|inject|system/i.test(text)) return true;
    }
    // ② 布尔层：显式标记。
    for (const key of ['injected', 'synthetic', 'virtual', 'hidden', 'auto']) {
        if (message[key] === true) return true;
    }
    // ③ 标记层：文本以「尖括号标签」开头（真人不这么打字）。
    const text = messageTextOf(message).trimStart();
    if (text !== '') {
        const head = text.toLowerCase();
        if (HARNESS_INJECTED_MARKERS.some((marker) => head.startsWith(marker))) return true;
    }
    return false;
}

/**
 * 从消息里取「来源」（宿主官方 `MessageSourceMap` 上的那个 `source`）。
 *
 * ★ 真机采样证据（2026-11-09 15:15，`ackgate-samples.jsonl` 前两行）：
 *   `fields: ["content","source","role","id"]` —— **消息上确实带 `source`**，
 *   而 `role` 全是 `user`（其中一条是子代理完成通知 `Background subagent … fin`）。
 *   官方类型定义（cordis_inspect_query 取的 `MessageSourceMap`）：
 *     user: { kind: 'user' } | model: { kind: 'model' } | tool: { kind: 'tool' } |
 *     'system-prompt': { kind: 'system-prompt' }
 *   ⇒ 只有 `kind === 'user'` 才是**真人发话**。
 *
 * @param {any} message
 * @returns {object|null}
 */
export function messageSourceOf(message) {
    if (!message || typeof message !== 'object') return null;
    const source = message.source;
    if (!source || typeof source !== 'object') return null;
    return source;
}

/**
 * 这条消息算不算「真人发话」——**只认 `source.kind === 'user'`**。
 *
 * ★ 为什么改成看 source（2026-11-09 真机证据）：`role === 'user'` 完全不可靠 ——
 *   子代理完成通知、协作任务的派发消息、宿主注入的续跑/续接消息**全都是 role=user**。
 *   靠 role 判「谁在说话」会把它们全当成人发话，于是每轮都 arm，闸就把会话锁死。
 *
 * 判定顺序（**每一层都有明确理由**）：
 *   ① `source.kind === 'user'` → 真人；但仍要过一遍 {@link isHarnessInjectedMessage}
 *      作为**附加排除**（万一宿主给注入消息也贴了 user 标签，第二道保险兜住）；
 *   ② 有 `source` 但 `kind` 不是 `'user'`（subagent / model / tool / system-prompt …）→ **不是真人**；
 *   ③ **完全没有 `source`**（老数据 / 别家形态）→ **也不是真人**：缺字段不能当证据。
 *      ★ 安全方向：漏拦一次「提醒对账」的代价，远小于把整条会话锁死。
 *
 * @param {any} message
 * @returns {boolean}
 */
export function isHumanUserMessage(message) {
    if (!message || typeof message !== 'object') return false;
    const role = String(message.role ?? message.author ?? '').toLowerCase();
    if (role !== 'user') return false;
    const source = messageSourceOf(message);
    const kind = source !== null && typeof source.kind === 'string' ? source.kind.trim().toLowerCase() : '';
    // ③ 没有 source 或没有 kind → 不当真人（缺证据 ≠ 是真人）。
    if (kind === '') return false;
    // ② 有来源但不是真人 → 不是。
    if (kind !== 'user') return false;
    // ① 真人：仍要过附加排除（注入标记 / 尖括号标签等）。
    return isHarnessInjectedMessage(message) !== true;
}

/**
 * 把消息里的文本拼出来（`text` / `content` / `parts` 三种常见形状都兼容）。
 *
 * @param {any} message
 * @returns {string}
 */
export function messageTextOf(message) {
    if (!message || typeof message !== 'object') return '';
    if (typeof message.text === 'string') return message.text;
    if (typeof message.content === 'string') return message.content;
    const parts = Array.isArray(message.parts) ? message.parts : (Array.isArray(message.content) ? message.content : null);
    if (parts === null) return '';
    return parts
        .map((part) => (typeof part === 'string' ? part : (typeof part?.text === 'string' ? part.text : '')))
        .join('');
}

/**
 * 判定这次调用该不该被「对账闸」拦下。
 *
 * ★★ 2026-11-11（t2）**这道闸已移除**（不拦人、不提醒、不注入）：
 *   降级期间靠采样拿到了决定性证据 —— 触发误判的那条消息 `role` 是 `user`，
 *   但它是**子代理完成通知**（`Background subagent … fin`），字段名清单是
 *   `["content","source","role","id"]`；真正能区分「谁在说话」的是 `source`。
 *   所以：拦截恢复，判定改成看 {@link isHumanUserMessage} 的 source 口径。
 *
 * @param {{tool?: string, spokeThisTurn?: boolean, acked?: boolean, blockedThisTurn?: boolean, agentDriven?: boolean}} input
 * @returns {{kind: string, reason: string}|null} 拦下时的拒绝对象；放行 null。
 */
export function judgeAckGate(input = {}) {
    // ★★ 闸已移除：恒返回 null（放行）。下面那段是「本来会怎么拦」的存档。
    if (ACK_GATE_ENABLED !== true) return null;

    if (ackGateWouldRemind(input) !== true) return null;
    const reminder = ackGateReminderFor(input?.tool);
    return {
        kind: 'deny',
        reason: (reminder?.text ?? '用户这一轮发过话、还没对账。'),
        gate: 'ack-gate',
    };
}

/**
 * 提示文案（只给日志 / 面板 / 账本 reason 用，**不再作为拒绝理由**）。
 *
 * @param {string} tool 被调用的工具名。
 * @returns {{text: string}|null} 文案；工具名为空时 null。
 */
export function ackGateReminderFor(tool) {
    const name = String(tool ?? '').trim();
    if (name === '') return null;
    return {
        text: [
            `用户这一轮发过话、还没对账（仅提示，不拦截）：「${name}」照常执行。`,
            '',
            '先对账能少返工：',
            ackGateNextStep(),
        ].join('\n'),
    };
}

// ── 验收条目 / 里程碑（两层形状的唯一口径，t83）──────────────────────────────
//
// ★ 为什么要有这一层：
//   契约的 acceptance 从「字符串数组」升级成「验收条目 + 其下里程碑」两层：
//     旧形状：['跑通测试', '写文档']                            ← 纯文本，没有里程碑
//     新形状：[{ title: '跑通测试', milestones: [
//                 { id: 'm1', title: '单测全绿', evidence: '', done: false, doneAt: 0 },
//               ]}]
//
// ★ **旧账本不迁移**：磁盘上历史条目的 acceptance 还是 string[]，
//   所以读侧必须两种形状都读得出来（{@link acceptanceItems} 是唯一的摊平口径）；
//   写侧（{@link normalizeAcceptanceItems}）是**抛错**版 —— 模型传了看不懂的东西就报错，
//   绝不猜着存进去（账本里绝不能出现半懂不懂的脏数据）。
//
// ★ 为什么放在 rules.js 而不是新建一个文件：ledger.js 已经 import rules.js，
//   共享口径放这里就不用新建模块（少一份文件、少一条 import 环的风险）。

/**
 * @typedef {object} AcceptanceMilestone
 * @property {string} id 里程碑 id（**条目内唯一**；身份就是它）。
 * @property {string} title 里程碑标题。
 * @property {string} evidence 完成证据（命令原文）。
 * @property {boolean} done 是否已完成（**声明值**；真相在账本的 accept 记录里）。
 * @property {number} doneAt 完成时刻（epoch 毫秒；0 = 没完成）。
 */

/**
 * @typedef {object} AcceptanceItem
 * @property {string} title 验收条目标题。
 * @property {AcceptanceMilestone[]} milestones 该条下的里程碑（旧式条目为空数组）。
 */

/**
 * 把一个里程碑输入规整成规范形状（缺 id 补一个、缺 title 用 id 顶上）。
 *
 * @param {any} input 原始里程碑。
 * @param {string} [fallbackId] 缺 id 时用的兜底 id。
 * @returns {AcceptanceMilestone}
 */
export function normalizeMilestone(input, fallbackId = '') {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('里程碑必须是对象（{id,title,evidence,done,doneAt}）');
    }
    const id = typeof input.id === 'string' && input.id.trim() !== ''
        ? input.id.trim()
        : String(fallbackId ?? '');
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    return {
        id,
        title: title === '' ? id : title,
        evidence: typeof input.evidence === 'string' ? input.evidence : '',
        done: input.done === true,
        doneAt: Number.isFinite(Number(input.doneAt)) ? Number(input.doneAt) : 0,
    };
}

/**
 * 把一条验收条目规整成规范形状。
 *
 * ★ 旧形状（字符串）→ `{title: 原文, milestones: []}`：**一字不改**地保留原文
 *   （老账本里的验收条不能因为「升级成两层」就被洗白）。
 *
 * @param {any} input 字符串（旧形状）或 `{title, milestones}`（新形状）。
 * @param {number} [itemIndex] 条目序号（报错文案 + 里程碑 id 兜底用）。
 * @returns {AcceptanceItem}
 */
export function normalizeAcceptanceItem(input, itemIndex = 0) {
    if (typeof input === 'string') {
        return { title: input, milestones: [] };
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('验收条目只能是字符串，或 {title, milestones} 对象');
    }
    // ★ 标题**一字不改**地保留（和旧式字符串一个待遇）：洗白一个字就可能让
    //   「按文本匹配」的勾选态对不上（P0-3a 的教训）。
    const title = typeof input.title === 'string' ? input.title : '';
    if (title.trim() === '') {
        throw new Error(`第 ${itemIndex + 1} 条验收缺少 title（要写文字就写 title）`);
    }
    const raw = input.milestones === undefined || input.milestones === null ? [] : input.milestones;
    if (!Array.isArray(raw)) {
        throw new Error(`第 ${itemIndex + 1} 条验收的 milestones 必须是数组`);
    }
    const used = new Set();
    const milestones = raw.map((one, index) => {
        const milestone = normalizeMilestone(one, `m${index + 1}`);
        // ★ id 在条目内必须唯一：重了就在后面加序号（-2 / -3 …），绝不覆盖先来的那条。
        let id = milestone.id;
        let suffix = 2;
        while (used.has(id)) {
            id = `${milestone.id}-${suffix}`;
            suffix += 1;
        }
        used.add(id);
        return { ...milestone, id };
    });
    return { title, milestones };
}

/**
 * 把整个 acceptance 规整成规范条目数组（**写侧**：非法输入直接抛错）。
 *
 * @param {any} input 验收条件数组（每项是字符串，或 `{title, milestones}`）。
 * @returns {AcceptanceItem[]}
 */
export function normalizeAcceptanceItems(input) {
    if (!Array.isArray(input)) {
        throw new Error('契约里的 acceptance 必须是数组（每项是字符串，或 {title, milestones} 对象）');
    }
    return input.map((item, index) => normalizeAcceptanceItem(item, index));
}

/**
 * 读侧口径：把任意形状的 acceptance 摊平成条目数组（**永不抛错**）。
 *
 * ★ 为什么读侧不抛错：磁盘上的旧账本（string[]）、手工改坏的账本、
 *   别的插件写进来的奇怪形状 —— **一条读不懂的老记录不该让整个面板炸掉**。
 *
 * @param {any} acceptance 契约里的 acceptance（两种形状都吃）。
 * @returns {AcceptanceItem[]}
 */
export function acceptanceItems(acceptance) {
    if (!Array.isArray(acceptance)) return [];
    return acceptance.map((raw) => {
        if (typeof raw === 'string') return { title: raw, milestones: [] };
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { title: String(raw ?? ''), milestones: [] };
        }
        const title = typeof raw.title === 'string' ? raw.title : '';
        const list = Array.isArray(raw.milestones) ? raw.milestones : [];
        const milestones = list.map((one, index) => {
            const id = typeof one?.id === 'string' && one.id.trim() !== ''
                ? one.id.trim()
                : `m${index + 1}`;
            return {
                id,
                title: typeof one?.title === 'string' && one.title.trim() !== '' ? one.title.trim() : id,
                evidence: typeof one?.evidence === 'string' ? one.evidence : '',
                done: one?.done === true,
                doneAt: Number.isFinite(Number(one?.doneAt)) ? Number(one.doneAt) : 0,
            };
        });
        return { title, milestones };
    });
}

/**
 * 读侧口径：只取每条验收的标题（旧式字符串 → 标题就是它自己）。
 *
 * @param {any} acceptance
 * @returns {string[]}
 */
export function acceptanceTitles(acceptance) {
    return acceptanceItems(acceptance).map((item) => item.title);
}

/**
 * 读侧口径：里程碑总数（降级判定按它比 —— 删一条里程碑就是降级）。
 *
 * @param {any} acceptance
 * @returns {number}
 */
export function acceptanceMilestoneTotal(acceptance) {
    return acceptanceItems(acceptance).reduce((sum, item) => sum + item.milestones.length, 0);
}

/**
 * 读侧口径：列出契约里**声明为已完成**（`done === true`）的里程碑。
 *
 * ★★ t85（F-3）：这是「**模型自己宣布验收完成**」的清单 ——
 *   里程碑的「完成」只能由账本里的 **accept 记录**说了算（带证据，或用户当面确认）；
 *   契约里写一个 `done: true` 只是**声明**，账本里没有任何证据。
 *   ★ 所以这份清单的每一项都算「无证据的自我宣布完成」，必须有人类点头才能落地。
 *
 * @param {any} acceptance 契约里的 acceptance（旧式字符串数组 / 两层对象数组都吃）。
 * @returns {Array<{itemTitle: string, id: string, title: string}>} 声明完成的里程碑。
 */
export function milestonesDeclaredDone(acceptance) {
    const out = [];
    for (const item of acceptanceItems(acceptance)) {
        for (const one of item.milestones) {
            if (one.done !== true) continue;
            out.push({ itemTitle: item.title, id: one.id, title: one.title });
        }
    }
    return out;
}

/**
 * 在一条验收条目里找里程碑：**先按序号（1 起），再按 id**。
 *
 * ★ 序号优先是有意的：模型最常说「第 2 个里程碑」，id 是给面板用的稳定身份。
 *
 * @param {AcceptanceItem} item 验收条目。
 * @param {number|string} wanted 序号（1 起）或里程碑 id。
 * @returns {{found: boolean, milestone: AcceptanceMilestone|null, index: number}}
 */
export function findMilestone(item, wanted) {
    const list = Array.isArray(item?.milestones) ? item.milestones : [];
    const raw = typeof wanted === 'string' ? wanted.trim() : wanted;
    const asNumber = Number(raw);
    if (raw !== '' && raw !== null && raw !== undefined
        && Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= list.length) {
        return { found: true, milestone: list[asNumber - 1], index: asNumber - 1 };
    }
    const id = String(raw ?? '');
    const index = list.findIndex((one) => one.id === id);
    return index >= 0
        ? { found: true, milestone: list[index], index }
        : { found: false, milestone: null, index: -1 };
}

// ── 里程碑措辞预检（**只提醒，绝不拦截**）──────────────────────────────────
//
// ★ 为什么要有这一段（真机事故链，用户 2026-11-12 亲自复盘）：
//   ① 模型声明里程碑时，schema 只说「这个里程碑要做什么」，**没说要可验证**；
//      于是它写出「ACK_GATE_ENABLED=false」这种**代码实现细节**；
//   ② 验收员（critic）的判据是「证据必须能证明**这一条行为**」→ 判「证据不够」；
//   ③ 补证两次后该里程碑**锁死**（不许再试）；
//   ④ 唯一出路是改措辞（goal_amend），而目标变更闸**要人类发话**；
//   → **用户陷入死循环，每次都得亲自救场**。这不是孤例：**每次模型写里程碑都可能踩**。
//
// ★ 本函数是**纯函数**，只返回**提示**（不抛错、不返回错误、不改任何东西）：
//   命中也只是把「这句话像实现细节」当场说清，让模型自己改。
//   ★★ 绝不能因为措辞就拒绝声明 —— 那只会变成**新的死锁**（改不掉措辞就被拦死）。
//     「提醒 ≠ 拦截」是这一段唯一的硬规矩。

/**
 * 「像代码实现细节」的特征表（每条：一条正则 + 一句人话标签）。
 *
 * ★ 口径刻意**保守**：宁可漏报（少提醒一次），不可误报成「你的里程碑写错了」——
 *   误报会教会模型忽略提醒，漏报只是少一次提醒。
 * ★ 中文相邻一律不算命中：「如果用户发话后…」里的「如果」**不算** `if` 代码片段
 *   （所以正则两边都排除 CJK 相邻），「返回 null」也不算 `return` 代码片段。
 *
 * @type {ReadonlyArray<{code: string, label: string, pattern: RegExp}>}
 */
export const MILESTONE_WORDING_PATTERNS = Object.freeze([
    // ① 全大写下划线常量（ACK_GATE_ENABLED / HTTP_STATUS …）——最典型的实现细节。
    {
        code: 'const-name',
        label: '全大写下划线常量名',
        pattern: /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/u,
    },
    // ② 比较表达式（=== true / !== null / == false …）——「某个变量等于什么」不是行为。
    {
        code: 'compare',
        label: '比较表达式',
        pattern: /(?:===|!==|==|!=)\s*(?:true|false|null|undefined)\b|\b(?:true|false|null|undefined)\s*(?:===|!==|==|!=)/u,
    },
    // ③ 赋值形状（xxx: yyy / xxx=yyy）——这是「配置项长什么样」，不是「行为是什么」。
    {
        code: 'assign',
        label: '赋值形状',
        pattern: /\b[A-Za-z_$][A-Za-z0-9_$]*\s*[:=]\s*[^\s]/u,
    },
    // ④ 代码片段（if ( / return  / const  …）——不可观察。
    {
        code: 'code-fragment',
        label: '代码片段',
        pattern: /(?<![一-鿿A-Za-z0-9_$])(?:if|else|for|while|switch|catch|function|return|const|let|var|await|async|throw|class|def|import|export)(?![一-鿿A-Za-z0-9_$])/u,
    },
]);

/**
 * 列出「写得像代码实现细节」的里程碑，并给出**人话提示**（**不拦截**）。
 *
 * ★ 命中判据 = 里程碑标题里出现了 {@link MILESTONE_WORDING_PATTERNS} 里的特征。
 *   正例（「用户发话后不再注入【契约对账】提示」/「judgeAckGate 对任何输入都返回 null」）
 *   一条都不命中 → 不提醒。
 * ★ 返回**空数组**表示「没看出问题」——**不是**「通过 / 不通过」，
 *   所以调用方**绝不能**拿它当闸（当闸就变成了新的死锁）。
 *
 * @param {any} acceptance 契约里的 acceptance（旧式字符串数组 / 两层对象数组都吃）。
 * @returns {string[]} 人话提示（每条一个里程碑一条；没命中就是空数组）。
 */
export function milestoneWordingHints(acceptance) {
    const hints = [];
    for (const item of acceptanceItems(acceptance)) {
        for (const one of item.milestones) {
            const title = String(one?.title ?? '').trim();
            if (title === '') continue;
            const labels = MILESTONE_WORDING_PATTERNS
                .filter((rule) => rule.pattern.test(title))
                .map((rule) => rule.label);
            if (labels.length === 0) continue;
            hints.push(
                `里程碑 ${String(one?.id ?? '')}「${title}」像是代码实现细节（${labels.join('、')}）`
                + ' —— 建议改写成「用户 / 系统能看到什么变了」，并保证**一条命令能直接证明**这个行为；'
                + '否则验收员可能判「证据不够」，补证两次后这条里程碑会被锁死。'
                + '（这只是提醒，不会阻塞这次声明。）',
            );
        }
    }
    return hints;
}

// ── 降级 / 缩减判定（t19，2026-11-09 用户口径）──────────────────────────────
//
// 用户原话：「降级需要人类许可，否则只能继续做或者调研，如果人类一直超过 X 轮
//   （我目前建议是 10 轮）没回复，就把所有目标的其他部分都跑完最后再统一汇报，
//   不卡死在原地」。
//
// ★ 起因：助手在 2026-11-09 未经许可把「契约对账闸」从「拦截」降成「只提示」，
//   用户当场纠正为**严格不允许**。所以这件事必须有确定性判定，不能靠自觉。
//
// ★ 判定口径（**保守**）：只要可能让「验收标准变松」就算降级，宁可多问一次。
//   不算降级的：只追加验收条 / 只改措辞且集合不变 / 只改 allow 或 deny。
// ★★ t5：「**已存在的里程碑 done 从 false 翻成 true**」也算降级 ——
//   模型自己写一个 done:true 就是自己宣布验收完成（而它从此不再进 goal_complete 的拦截清单），
//   这种放松动作必须跟「删条目 / 删里程碑」一样要人类点头。
//   ★ 方向敏感：done true → false 是**收紧**，不算降级。
// ★★ t85（F-3）：**新增**一条带 done:true 的里程碑**也算降级** ——
//   以前这里写着「新增 = 追加，不算降级」，那正是漏洞所在：模型只要**新增**一条
//   带 done:true 的里程碑（不用翻转任何已有里程碑），就能凭空造出「已完成」，
//   账本里却没有对应的 accept 记录（= 没有证据、没有宿主执行过的命令）。
//   「追加不算降级」只对**不带 done 的追加**成立；带 done 的追加是**放松**，要人类点头。

/**
 * 一次契约变更算不算「降级」的**可读原因**（空数组 = 不是降级）。
 *
 * @param {{objective?: string, acceptance?: string[]}|null} before 当前契约。
 * @param {{objective?: string, acceptance?: string[]}|null} after 修订后的契约。
 * @returns {string[]} 降级原因（人能读懂的短句）。
 */
export function contractDowngradeReasons(before, after) {
    const reasons = [];
    const beforeAcceptance = Array.isArray(before?.acceptance) ? before.acceptance : null;
    const afterAcceptance = Array.isArray(after?.acceptance) ? after.acceptance : null;
    const normalize = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();
    if (beforeAcceptance && afterAcceptance) {
        // ★★ t83：验收现在是**两层**（条目 + 其下里程碑），所以降级判定也得分两层看。
        //   两种形状（新式对象 / 旧式字符串）都摊平成同一种条目再比 —— 口径只有一份。
        const beforeItems = acceptanceItems(beforeAcceptance);
        const afterItems = acceptanceItems(afterAcceptance);
        // ① 条数变少。
        if (afterItems.length < beforeItems.length) {
            reasons.push('验收条从 ' + beforeItems.length + ' 条减到 ' + afterItems.length + ' 条');
        }
        // ② 任何一条**已存在**的验收条消失（按标题比对；空白差异不算差异）。
        const afterSet = new Set(afterItems.map((item) => normalize(item.title)));
        const removed = beforeItems
            .map((item) => normalize(item.title))
            .filter((text) => text !== '' && !afterSet.has(text));
        if (removed.length > 0) {
            const sample = removed.slice(0, 3).join(' / ');
            reasons.push('删掉了已存在的验收条：' + sample + (removed.length > 3 ? ' 等 ' + removed.length + ' 条' : ''));
        }
        // ③ ★★ **里程碑总数变少** = 降级（删掉一条里程碑就是把验收标准放松了）。
        //   追加里程碑**不算**降级（总数变多）。
        const beforeMilestones = acceptanceMilestoneTotal(beforeAcceptance);
        const afterMilestones = acceptanceMilestoneTotal(afterAcceptance);
        if (afterMilestones < beforeMilestones) {
            reasons.push('验收里程碑总数从 ' + beforeMilestones + ' 条减到 ' + afterMilestones + ' 条');
        }
        // ④ 某条验收下的**里程碑消失**（总数没减、但换掉了其中一条 —— 同样是降级）。
        //   ★ 里程碑的**身份是 id**：改了标题（还留着 id）不算删，id 不见了才算。
        for (const item of beforeItems) {
            if (item.milestones.length === 0) continue;
            const afterItem = afterItems.find((one) => normalize(one.title) === normalize(item.title));
            if (!afterItem) continue; // 这条验收本身没了 → ② 已经报过
            const lost = item.milestones.filter((one) => !afterItem.milestones.some((keep) => keep.id === one.id));
            if (lost.length > 0) {
                reasons.push('删掉了已存在的里程碑：' + lost.map((one) => one.id).slice(0, 3).join(' / '));
            }
        }
        // ⑤ ★★ t5：**已存在的里程碑 `done` 从 false 翻成 true** = 降级。
        //   ★ 为什么必须堵：里程碑的 `done` 是「这条验收已经做到了」的**声明**——
        //     模型自己写一个 done:true，就等于自己宣布验收完成，
        //     而这个动作从今往后不再进 goal_complete 的验收拦截清单
        //     （账本里没有对应的 accept 记录，只有契约里的声明）。
        //     别的放松动作（删条目、删里程碑）都要人类点头，唯独这个不用 —— 不一致。
        //   ★ **方向敏感**（这是判据里最容易写反的地方）：
        //     · done false → true = **放松**（宣布做到了）→ 判降级；
        //     · done true → false = **收紧**（收回声明）→ 不判降级；
        //     · **新增**一条带 done:true 的里程碑 → 由 ⑥ 单独判（同样是放松）。
        for (const item of beforeItems) {
            if (item.milestones.length === 0) continue;
            const afterItem = afterItems.find((one) => normalize(one.title) === normalize(item.title));
            if (!afterItem) continue; // 这条验收本身没了 → ② 已经报过
            const flipped = [];
            for (const beforeOne of item.milestones) {
                // 只看**两边都在**的里程碑：id 不见了 → ④ 已经报过（删掉，不是翻转）。
                const afterOne = afterItem.milestones.find((keep) => keep.id === beforeOne.id);
                if (!afterOne) continue;
                // 旧的不是「已完成」→ 新的成了「已完成」= 自己宣布做到了。
                if (beforeOne.done !== true && afterOne.done === true) flipped.push(beforeOne.id);
            }
            if (flipped.length > 0) {
                reasons.push(
                    '把已存在的里程碑标成已完成：'
                    + flipped.slice(0, 3).join(' / ')
                    + (flipped.length > 3 ? ' 等 ' + flipped.length + ' 个' : '')
                    + (item.title === '' ? '' : '（在「' + item.title + '」下）'),
                );
            }
        }
        // ⑥ ★★ t85（F-3）：**新增**一条带 `done:true` 的里程碑 = 降级（要人类点头）。
        //   ★ 为什么必须堵（这是「新增 done:true 无证据宣布完成」那条漏洞）：
        //     ⑤ 只管「已存在的里程碑翻转」，模型只要**新增**一条带 done:true 的里程碑
        //     （不动任何已有里程碑）就能凭空造出「已完成」——
        //     账本里没有对应的 accept 记录（没有宿主执行过的命令、没有用户的当面确认），
        //     而读侧照样把它当完成（面板与卡片都点亮），它从此不再进 goal_complete 的拦截清单。
        //   ★ 与「追加里程碑不算降级」不冲突：追加**不带 done** 的里程碑是放宽了颗粒度，
        //     追加**带 done** 的里程碑是**放松了验收标准** → 要人类点头。
        //   ★ 身份是 id：同 id 的里程碑由 ⑤ 管（翻转）；id 是新的 → 这里管。
        for (const item of afterItems) {
            if (item.milestones.length === 0) continue;
            const beforeItem = beforeItems.find((one) => normalize(one.title) === normalize(item.title));
            const known = new Set((beforeItem?.milestones ?? []).map((one) => one.id));
            const added = item.milestones.filter((one) => !known.has(one.id) && one.done === true);
            if (added.length === 0) continue;
            reasons.push(
                '新增一条已标成完成的里程碑（没有证据）：'
                + added.slice(0, 3).map((one) => one.id).join(' / ')
                + (added.length > 3 ? ' 等 ' + added.length + ' 条' : '')
                + (item.title === '' ? '' : '（在「' + item.title + '」下）'),
            );
        }
    }
    // ③ 目标陈述被改写：保守处理 —— 只要变了就要求人类确认。
    const beforeObjective = typeof before?.objective === 'string' ? before.objective.trim() : '';
    const afterObjective = typeof after?.objective === 'string' ? after.objective.trim() : '';
    if (beforeObjective !== '' && afterObjective !== '' && beforeObjective !== afterObjective) {
        reasons.push('目标陈述被改写');
    }
    return reasons;
}

/**
 * 这次变更是不是降级（布尔版，给调用方少写一行）。
 *
 * @param {any} before 当前契约。
 * @param {any} after 修订后的契约。
 * @returns {boolean}
 */
export function isDowngradeAmend(before, after) {
    return contractDowngradeReasons(before, after).length > 0;
}

/** 目标 phase 的三个合法值（与 ledger.GOAL_STATES 同口径）。 */
export const PHASE_VALUES = Object.freeze(['active', 'complete', 'paused']);

/**
 * t26（M11）：**从账本归约出当前 phase**（纯函数，口径与 ledger.reduceGoalState 一致）。
 *
 * ★ 为什么要这份独立的归约：rules.js 不能反向 import ledger（会成环），
 *   而「phase 到底变没变」的判断必须在**记录写入之前**算出来 —— 否则只能事后猜。
 *   两处口径必须一致：只认 declare / amend / complete / pause 四种条目，
 *   并且条目上的 `state` 只有在白名单里才作数（白名单外的值一律丢弃）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {string} 当前 phase（active / complete / paused）。
 */
export function phaseOfEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    // ★★ t43（P0 三次 · t41/t42 实测纠正）：起点必须是**空串**（= 还没有过任何状态）。
    //   原来写 'active'，于是空账本被读成「已经是 active」——目标诞生那一刻
    //   before / after 都是 active，被判成「没变化」，**phase 留痕从上线到现在一条都没写出来**
    //   （2026-11-09 全仓实测：322 会话 / 78 次 declare / phase 条目 0）。
    //   ★ 与 reduceGoalState 的口径不冲突：那边回答「现在算什么状态」（没记录时兜 active 给面板），
    //     这边回答「**变化之前**是什么状态」，没有过状态就必须是空串，否则「诞生」永远不可见。
    let phase = '';
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        let next = null;
        if (kind === 'declare' || kind === 'amend') next = 'active';
        else if (kind === 'complete') next = 'complete';
        else if (kind === 'pause') next = 'paused';
        if (next === null) continue;
        const declared = entry.state;
        if (declared !== undefined && declared !== null && !PHASE_VALUES.includes(String(declared))) continue;
        if (PHASE_VALUES.includes(String(declared))) next = String(declared);
        phase = next;
    }
    return phase;
}

/**
 * t26（M11）：**phase 这次到底变没变**；变了就给出 from / to / reason 三样。
 *
 * ★ 只在真的变了时才算一次变化 —— 不变就 `changed: false`，调用方不许写记录
 *   （否则每步都记一条，账本会被噪音淹没，反而更难追溯）。
 * ★ `reason` **不许留空**：调用方没给就用「由 <trigger> 触发」，保证事后查得到为什么。
 *
 * @param {string} before 变化前的 phase。
 * @param {string} after 变化后的 phase。
 * @param {string} trigger 触发这次变化的操作（例如 goal_complete）。
 * @returns {{changed: boolean, from: string, to: string, reason: string}}
 */
export function phaseChangeRecord(before, after, trigger) {
    const from = String(before ?? '').trim();
    const to = String(after ?? '').trim();
    const by = String(trigger ?? '').trim();
    // ★★ t43：去掉 `from !== ''` —— 空 from 表示「之前没有过状态」，
    //   **那也是一种变化（目标诞生）**；`to` 为空仍不算（清空不是业务事件），
    //   `active → active` 也不算（不刷噪音）。
    const changed = to !== '' && from !== to;
    // ★ t43：from 为空时写「无」，别写出「phase 由 goal_declare 触发： → active」这种带空白的句子。
    const fromLabel = from === '' ? '无' : from;
    const reason = changed ? 'phase 由 ' + (by === '' ? '未知操作' : by) + ' 触发：' + fromLabel + ' → ' + to : '';
    return { changed, from, to, reason };
}

/**
 * t27（M12）：本轮**真正新增**的欠账 id（集合差集）——「欠账增长」的唯一口径。
 *
 * ★ 为什么不能用「本轮发生过工具调用」这种粗糙信号：
 *   读文件 / 跑测试 / 改代码 / 派活 全是工具调用，但它们**不是欠账**。
 *   只有「归约后的未清集合」真的多出新 id，才算增长。
 *
 * @param {any[]} before 本轮开始前的欠账（归约后）。
 * @param {any[]} after 本轮结束后的欠账（归约后）。
 * @returns {string[]} 新增的欠账 id（按 after 顺序）。
 */
export function newDebtIds(before, after) {
    const seen = new Set();
    for (const debt of Array.isArray(before) ? before : []) {
        const id = String(debt?.id ?? '').trim();
        if (id !== '') seen.add(id);
    }
    const out = [];
    for (const debt of Array.isArray(after) ? after : []) {
        const id = String(debt?.id ?? '').trim();
        if (id === '' || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

/**
 * t27（M12）：「这条临时文件欠账对应的文件**已经不存在**」—— 该自动清账。
 *
 * ★ 这是「越干活欠账越多」的**可测量机制**：
 *   干活会写临时脚本 / 临时文档；`checkTempLeftover` 在文件还在时记一条，
 *   而文件删掉之后**没有任何自动清账路径** → 未清欠账只增不减。
 *   现在：文件消失即视为尾巴收掉 → 自动清账（settle 成 done 留痕，不删历史）。
 *
 * ★ 只认 temp-file 且证据是路径的那类；承诺 / 欠交付的清理门槛完全不走这里。
 *
 * @param {any} debt 一条归约后的欠账。
 * @param {(target: string) => boolean} exists 路径还在吗。
 * @returns {boolean}
 */
export function isVanishedTempDebt(debt, exists) {
    if (!debt || typeof debt !== 'object') return false;
    if (String(debt.type ?? '') !== 'temp-file') return false;
    if (String(debt.status ?? '') === 'done') return false;
    const target = String(debt.evidence ?? '').trim();
    if (target === '') return false;
    if (typeof exists !== 'function') return false;
    try {
        return exists(target) !== true;
    } catch {
        return false;
    }
}

/**
 * t26（M11）：读回**所有 phase 变化记录**（按发生顺序），用于「可追溯」。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {{from: string, to: string, reason: string, at: number}[]}
 */
export function reducePhaseTrail(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const out = [];
    for (const entry of list) {
        if (!entry || entry.kind !== 'phase') continue;
        out.push({
            from: String(entry.from ?? ''),
            to: String(entry.to ?? ''),
            reason: String(entry.reason ?? ''),
            at: Number(entry.at) || 0,
        });
    }
    return out;
}

/**
 * t25（M10）：给账本条目算**顺序编号**（#1 #2 #3…），供 goal_history 当行号用。
 *
 * ★ 为什么不能拿 revision 当行号（用户 2026-11-09 报的 P2-7）：
 *   revision 是**契约修订号** —— 它只在 declare/amend 时 +1，accept / ack / milestone
 *   这些条目全挂在同一个 revision 上。于是「一条 amend 之后的好几条流水」全都显示 #3，
 *   看上去像重复行，也数不出「这是第几条」。
 *
 * ★ 序号的定义（三条都要成立）：
 *   ① **位置**：序号 = 该条目在**全量账本**里的追加位置（1 起、连续、每会话独立）；
 *   ② **稳定**：序号只由顺序决定，追加新条目只让编号往后长，**既有条目的编号永不改变**
 *      （所以调用方必须把**全量**条目传进来再自己过滤显示 —— 拿过滤后的数组编号会整体重排）；
 *   ③ **跨重启一致**：算的是账本里的顺序，不是内存计数器。
 *
 * @param {any[]} entries 账本条目（时间正序、**未过滤**）。
 * @returns {{ordinal: number, entry: any}[]} 每条目 + 它的顺序编号。
 */
export function numberHistoryEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    return list.map((entry, index) => ({ ordinal: index + 1, entry }));
}

/**
 * t24（M9）：**目标被改写之后，原有验收条要不要重算**（纯函数，不碰账本）。
 *
 * 触发面刻意收窄 —— 只有「objective 真的变了」才重算：
 *   · 只追加验收条（objective 没动）→ **不重算**，既有勾选一个都不打扰；
 *   · objective 变了 → 把**旧目标下才成立**的验收条标成 waived（作废），
 *     而不是从契约里悄悄删掉、也不是假装它们完成了。
 *
 * ★ 与降级闸的关系：objective 改写本身仍然由 contractDowngradeReasons 判成降级、
 *   仍然需要人类许可；这里只回答「许可之后，哪些旧条不再适用」。
 *   **重算不是绕开许可的捷径** —— 它只在 amend 已经放行之后被调用。
 *
 * @param {{objective?: string, acceptance?: string[]}|null} before 当前契约。
 * @param {{objective?: string, acceptance?: string[]}|null} after 修订后的契约。
 * @returns {{recalc: boolean, trigger: string, kept: string[], waived: string[]}}
 */
export function acceptanceRecalcPlan(before, after) {
    const normalize = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();
    // ★ t83：验收可能是旧式字符串数组，也可能是「条目 + 里程碑」两层 ——
    //   统一取**标题**再比（两种形状比的是同一件事）。
    const beforeList = acceptanceTitles(before?.acceptance);
    const afterList = acceptanceTitles(after?.acceptance);
    const objectiveBefore = normalize(before?.objective);
    const objectiveAfter = normalize(after?.objective);
    const objectiveChanged = objectiveBefore !== '' && objectiveAfter !== ''
        && objectiveBefore !== objectiveAfter;
    if (objectiveChanged !== true) {
        // ★ 反证分支：目标没真的变（含「只追加验收条」）→ 不重算，一个 waived 都不产生。
        return { recalc: false, trigger: 'objective-unchanged', kept: beforeList, waived: [] };
    }
    const afterSet = new Set(afterList.map(normalize));
    const waived = [];
    const kept = [];
    for (const text of beforeList) {
        const key = normalize(text);
        if (key === '') continue;
        if (afterSet.has(key)) kept.push(text);
        else waived.push(text);
    }
    return { recalc: true, trigger: 'objective-changed', kept, waived };
}

/**
 * t24（M9）：从账本条目里归约出**所有被作废（waived）的验收条原文**。
 *
 * waived 挂在 **amend 条目**上（`entry.waived: string[]`）：
 *   · 它不是「已完成」——`reduceAcceptanceChecks` 只认 `kind === 'accept'`，看不见它；
 *   · 它也不是「删除」——历史条目一条没少，事后仍能回答「哪条为什么被作废」。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {string[]} 作废的验收条原文（去重、按首次出现顺序）。
 */
export function reduceWaivedAcceptance(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const out = [];
    const seen = new Set();
    for (const entry of list) {
        if (!entry || entry.kind !== 'amend' || !Array.isArray(entry.waived)) continue;
        for (const text of entry.waived) {
            const value = String(text ?? '').trim();
            if (value === '' || seen.has(value)) continue;
            seen.add(value);
            out.push(value);
        }
    }
    return out;
}



/** 对账类工具的**名字**（拿不到它就说不清「契约仍然准确」）。 */
export const ACK_TOOL_NAMES = Object.freeze(['goal_ack']);

/** 清账类工具的**名字**（拿不到它就清不掉欠账）。 */
export const SETTLE_TOOL_NAMES = Object.freeze(['goal_settle']);

/**
 * t31（C1）：这个调用方**能不能拿到**这些目标工具（口径照抄 {@link canDeclareGoalTools}）。
 *
 * ★ 为什么需要它（真机缺陷 C1）：只读成员（如 verifier）的工具白名单里**没有**
 *   `goal_ack` / `goal_settle`，而插件每轮仍注入「不改就 goal_ack」「做完了调 goal_settle 清掉」——
 *   它永远做不到，于是背一条清不掉的尾巴，两个成员还会互相喂。
 *   所以注入这类指引之前必须先问一句：**你拿得到那个工具吗？**
 *
 * ★ 取值口径（与 canDeclareGoalTools **完全一致**，别写第二套）：
 *   - **明确拿不到**（`get(name)` 返回 undefined / null）→ **做不到** → 不注入该指引；
 *   - **查不到这个信息**（没有 tools 服务 / 没有 agent / get 抛错）→ 按**能做到**
 *     → 照旧注入（宁可多提醒一句，也不要因为探测失败就静默少提醒）。
 *
 * @param {any} toolsService 宿主的 tools 服务（拿不到就按「查不到」处理）。
 * @param {any} execution 宿主给的执行上下文（里面有 agent）。
 * @param {string[]} toolNames 需要的工具名（**全都**拿得到才算 true；空数组 = true）。
 * @returns {boolean}
 */
export function canUseGoalTools(toolsService, execution, toolNames = []) {
    try {
        if (!toolsService || typeof toolsService.get !== 'function') return true;
        const agent = execution?.agent ?? null;
        if (!agent) return true;
        const names = Array.isArray(toolNames)
            ? toolNames.filter((item) => typeof item === 'string' && item.trim() !== '')
            : [];
        if (names.length === 0) return true;
        for (const name of names) {
            const found = toolsService.get(name, agent);
            // 明确拿不到（undefined / null）→ 他做不到；其它情况（查不到 / 抛错）→ 假设能做到。
            if (found === undefined || found === null) return false;
        }
        return true;
    } catch {
        return true;
    }
}

/** 采样条目的 kind（与 LEDGER_ALL_KINDS 里那一个同名，别写第二套字面量）。 */
export const CAPTURE_SAMPLE_KIND = 'capture-sample';

/**
 * t35：一条采样里出现的**来源种类**（只取 `source.kind` 的**名字**，绝不取正文）。
 *
 * ★ 为什么只取种类：账本是长期留存的文件，用户原文不该被采样顺手抄进去。
 *   「这条到底算不算人发话」靠种类就能判断，正文对判断没有增量。
 *
 * @param {any[]} messages 宿主这一轮给的 messages。
 * @returns {string[]} 去重后的种类名（时间序，空串丢弃）。
 */
export function captureKindsOf(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const out = [];
    for (const message of list) {
        const source = message && typeof message === 'object' ? message.source : null;
        const kind = source && typeof source === 'object' && typeof source.kind === 'string'
            ? source.kind.trim()
            : '';
        if (kind === '' || out.includes(kind)) continue;
        out.push(kind);
    }
    return out;
}

/**
 * t35：构造一条采样条目的**摘要**（纯函数）。
 *
 * 只含四样：来源种类 / 消息条数 / 轮次 / 时间由调用方补（账本 append 自己盖 at）。
 * ★ 刻意**不含**用户原文 —— 返回值里没有一个字段来自 message 的正文。
 *
 * @param {{messageCount?: number, userCount?: number, turn?: number, mark?: string, kinds?: string[]}} input
 * @returns {{turn: number, messageCount: number, userCount: number, kinds: string[], mark: string, reason: string}}
 */
export function buildCaptureSample({ messageCount = 0, userCount = 0, turn = 0, mark = '', kinds = [] } = {}) {
    const count = Math.max(0, Number(messageCount) || 0);
    const users = Math.max(0, Number(userCount) || 0);
    const turnNo = Number.isFinite(Number(turn)) ? Number(turn) : 0;
    const list = Array.isArray(kinds)
        ? [...new Set(kinds.map((item) => String(item ?? '').trim()).filter((item) => item !== ''))]
        : [];
    const reason = `采样：消息 ${count} 条（其中 role=user ${users} 条）；轮次 ${turnNo}；`
        + `来源种类 ${list.length === 0 ? '无' : list.join('/')}（只记种类与条数，不落原文）`;
    return { turn: turnNo, messageCount: count, userCount: users, kinds: list, mark: String(mark ?? ''), reason };
}

/**
 * t35：这一轮**该不该**再写一条采样（纯函数，按轮去重）。
 *
 * ★ 为什么必须按轮限一条：`writeAckGateSample` 每个 model step 都可能被调到，
 *   不设闸就会把账本刷爆（真机上一次对话几十步）。同一会话同一轮 → **只留一条**。
 *
 * @param {any[]} entries 账本既有条目。
 * @param {{turn?: number}} options 这一轮的轮次。
 * @returns {boolean}
 */
export function shouldCaptureSample(entries, { turn = 0 } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const want = Number.isFinite(Number(turn)) ? Number(turn) : 0;
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind !== CAPTURE_SAMPLE_KIND) continue;
        const got = Number(entry?.capture?.turn);
        if (Number.isFinite(got) && got === want) return false;
    }
    return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// ★★ 目标路由闸（goal-route-gate）
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 这套机制的病根（用户口径）：**代码把用户的话静默塞进队列，模型被蒙在鼓里** ——
//   等于换了个方式绕过。所以改成「**拦住模型**，把用户说了什么摆到它面前，
//   逼它三选一（并入目标 / 排队 / 跳过），选完才放行」。
//
// ★ 为什么用「拦」而不是「提示」（真机与账本实测）：
//   靠模型自觉的机制（goal_accept 在 536 个会话里只被调 35 次）永远会被绕过；
//   会被拦住的机制（goal_ack 被调 371 次）才会被执行。

/** 路由闸的三个动作（模型必须三选一；**没有 replace** —— 换目标只能排队）。 */
export const ROUTE_ACTIONS = Object.freeze(['append', 'queue', 'skip']);

/** 路由闸的置信度门槛（与目标卡同一个常量，避免两处漂）。 */
export const ROUTE_CONF_MIN = CARD_CONF_MIN;

/**
 * 待处理路由的**有效期**（毫秒）。
 *
 * ★ 为什么要有（不许卡死）：模型这一轮可能**根本不理**这道闸（直接结束回合）。
 *   没有有效期的话，下一轮的第一个写操作会被一直拦下去 —— 那就是「把用户锁死」。
 *   ★ 选了哪种兜底：**有效期到了自动按 queue 处理**（用户的原话进队列，一个字不丢），
 *   并在账本里留一条「自动兜底」的路由记录。
 *   理由：比「只对下一次工具调用生效」更稳 —— 那口径下模型只要先调一个只读工具，
 *   闸就自己失效了，等于形同虚设；而「有效期 + 自动 queue」保证
 *   **用户的原话一定会被处理掉**（进队列），会话最多被拦一个有效期。
 */
export const ROUTE_PENDING_TTL_MS = 5 * 60 * 1000;

/**
 * 会被路由闸拦下的「**改账本**」类目标工具。
 *
 * ★ 为什么必须显式列：写类判定（{@link isMutatingAction}）按**工具名**认
 *   write / edit / pwsh 这类，认不出 `goal_ack` / `goal_milestone` 这种名字 ——
 *   而它们**确实**在改账本（任务说「任何会改账本的动作」都要拦）。
 *
 * ★ 只读的目标工具（goal_history / goal_debts）**不在**这里 → 不拦
 *   （模型需要先看清楚情况再决定）。
 */
export const ROUTE_LEDGER_TOOL_NAMES = Object.freeze([
    'goal_declare',
    'goal_amend',
    'goal_ack',
    'goal_milestone',
    'goal_accept',
    'goal_complete',
    'goal_owe',
    'goal_settle',
    'goal_board_claim',
    'goal_round',
]);

/**
 * **桌面控制族**的工具名前缀（R2）。
 *
 * ★ 为什么必须显式列：它们能点、能打字、能跑程序、能装应用 ——
 *   全是「会改变外部世界」的动作，可写类判定（按工具名认 write / edit / pwsh）**认不出**它们，
 *   于是它们成了一条**现成的绕过路**：闸拦着写文件，模型却能直接去点桌面。
 *   ★ 口径：这一族**一律算有副作用**（宁可多拦一次）。
 *   想先看桌面截图？先 goal_route 把这句话处理完，再看 —— 那正是这道闸的用意。
 */
export const ROUTE_DESKTOP_TOOL_PREFIXES = Object.freeze([
    'cua_driver',
    'cua_',
    'computer_control',
    'computer_use',
    'desktop_control',
]);

/**
 * 「会改世界」的**其它工具族**（分段匹配，不是精确名单）。
 *
 * ★ 网络族（http / https / curl / fetch / upload / download / request）：
 *   能把话**送出去**或把东西**拉下来** → 在「用户那句话还没处理」的时候，
 *   这类调用就可能把那句没处理的话悄悄带出去（正是这道闸要堵的绕过）。
 * ★ 杀后台任务（job_kill / kill_app / kill_process）：真会改世界。
 * ★ 只读的搜索类（web_search / session_search）**不在**这里 —— 它们不改世界。
 *
 * ★ 分段边界（`(^|[._-])…([._-]|$)`）与写类判定同一条理由：
 *   宽松的子串匹配会把 `brunch` 认成 `run`。
 */
export const ROUTE_SIDE_EFFECT_TOOL_PATTERN = new RegExp(
    '(^|[._-])('
    + [
        // 网络族
        'http', 'https', 'curl', 'fetch', 'upload', 'download', 'request',
        // 杀后台任务
        'job_kill', 'kill_app', 'kill_process', 'terminate',
    ].join('|')
    + ')([._-]|$)',
);

/**
 * 「纯应答」噪声词表（单独出现时**不值得**路由）。
 *
 * ★ 只在「拿不到模型置信度」的两条路径上用（没有验收条 / 没有 llm）：
 *   那两条路径上「挂不挂得上」是未知的，我们按「挂不上」处理（不许丢话），
 *   但那样每句「好的」都会弹闸 —— 用这张表把纯应答挡在外面。
 */
export const ROUTE_NOISE_STATEMENTS = Object.freeze([
    '好的', '好', '行', '行吧', '是的', '是', '对', '对的', '嗯', '嗯嗯', '哦', '哦哦',
    'ok', 'okay', 'k', 'yes', 'no', '继续', '接着', '收到', '收到啦', '明白', '明白了',
    '了解', '知道了', '可以', '没问题', '完成', '好了', '谢谢', '多谢', '辛苦', '拜拜',
    '继续吧', '等等', '等一下', '稍等', 'bye', 'good', 'fine',
]);

/**
 * 这句话**挂不上**现有任何验收条吗（**只看模型抽取的结果**时用这个）。
 *
 * ★ 判据（与用户口径逐字对应）：
 *   - 置信度 `conf >= ROUTE_CONF_MIN`（0.6）—— 低于它就是「好的」「继续」这类闲聊，
 *     **不拦**（否则每轮都弹，闸变成噪音）；
 *   - 且 `near` 为空、或 `near` 没命中任何验收条目。
 *
 * ★ 「命中」由**代码**核对（{@link findNearItem}），模型说了不算 ——
 *   与目标卡路由（routeExtraction）用的是同一把尺子。
 *
 * ★ ★ 这只是**判据的一小块**：闸的触发条件见 {@link decideRouteTrigger} ——
 *   那个函数**不依赖「卡片是否生成成功」**（R1：闸挂在抽取成功之后 = 最该拦的时候闸不亮）。
 *
 * @param {{conf?: number, near?: string, items?: any[]}} input
 * @returns {boolean} true = 挂不上（需要模型三选一）。
 */
export function isUnroutableStatement({ conf, near, items = [] } = {}) {
    const value = Number(conf ?? 0);
    if (!Number.isFinite(value) || value < ROUTE_CONF_MIN) return false;
    const text = String(near ?? '').trim();
    if (text === '') return true;
    return findNearItem(text, items) === null;
}

/**
 * 「像不像一句正经要求」的**确定性**判据（噪声词表）。
 *
 * ★ 为什么需要它：闸有两条路径**拿不到**模型的置信度 ——
 *   ① 验收条为空 / 没有契约（**根本没有清单可比**）；
 *   ② 没有 llm 服务（抽取不可用）。
 *   这两条路径上「挂不挂得上」是**未知**的，我们按「挂不上」处理（宁可多拦，不许丢话），
 *   但那样每句「好的」都会弹闸 —— 于是用这张表把**纯应答**挡在外面。
 *
 * ★ 判据：去掉空白与标点后，
 *   - 少于 2 个字 → 不是一句要求（「好」「嗯」「行」）；
 *   - 整句落在 {@link ROUTE_NOISE_STATEMENTS} 里 → 不是一句要求。
 *
 * @param {string} text 用户这一轮的原话。
 * @returns {boolean}
 */
export function isSubstantiveStatement(text) {
    const raw = String(text ?? '').trim();
    if (raw === '') return false;
    const content = raw.replace(/[\s\p{P}\p{S}]/gu, '');
    if (content.length < 2) return false;
    return !ROUTE_NOISE_STATEMENTS.includes(content.toLowerCase());
}

/**
 * 路由闸的**触发判定**（★ 与「目标卡是否生成成功」**完全解耦**）。
 *
 * ★★ R1（设计级缺陷的修法）：闸原来的唯一 arm 点在「目标卡抽取成功之后」，
 *   而抽取有四条早退 —— 无契约 / **验收条为空** / 无 llm / 原话没接地。
 *   其中「验收条为空」恰恰是「一句话都挂不上任何验收条」的**必然**场景：
 *   **最该拦的时候闸正好不亮**（与「让模型抄一份它看不见的清单」同一类错误 ——
 *   机制挂在一条走不到的路径上）。
 *   所以这里把判定拆成两件事：
 *     ① **挂不挂得上**（能不能挂到某条验收上）；
 *     ② **有没有东西可挂**（清单是不是空的）。
 *   「没有东西可挂」本身就是「挂不上」—— 它不需要模型抽取来确认。
 *
 * 判据表：
 *
 * | 场景 | 判定 | 理由 |
 * |---|---|---|
 * | **没有目标契约** | **不拦** | 没有目标就没有「影响目标」这回事（t84 的同一条原则：没契约就没有目标，也就没有卡）。而且闸若把 `goal_declare` 也拦住，模型就只剩「排队/跳过」——把「开目标」逼成了噪音 |
 * | 有契约 + **验收条为空** | **要拦**（前提：这句话像一句正经要求） | 一句话都挂不上任何验收条 —— **必然**成立 |
 * | 有契约 + 抽取可用 + conf≥0.6 + near 空/未命中 | **要拦** | 老口径（模型说了不算，命中由代码核对） |
 * | 有契约 + 抽取可用 + conf<0.6 | 不拦 | 置信度低 → 多半是闲聊（防噪音） |
 * | 有契约 + 抽取可用 + near 命中某条 | 不拦 | 挂得上 |
 * | 有契约 + **抽取不可用**（无 llm / 抽取失败） | **要拦**（前提：像一句正经要求） | 挂不上是「未知」，而抽取失败时用户的话**一个字节都留不下**（既不写卡也不写队列）—— 宁可多拦一次，不许丢话 |
 *
 * ★ 「原话没接地」这条早退**不影响**闸：接地门守的是「别把模型编的 quote 写进账本」，
 *   而闸摆到模型面前的是**用户原话**（我们自己手里就有），near/conf 仍可用于判定。
 *
 * @param {{statement?: string, acceptanceItems?: any[], extraction?: any, hasContract?: boolean}} input
 * @returns {{needed: boolean, reason: string}}
 */
export function decideRouteTrigger({
    statement = '',
    acceptanceItems = [],
    extraction = null,
    hasContract = true,
} = {}) {
    const items = Array.isArray(acceptanceItems) ? acceptanceItems : [];
    const substantive = isSubstantiveStatement(statement);
    if (hasContract !== true) {
        // ★ 没有目标 = 没有「影响目标」这回事 → 闸不亮（但**这不是**「闸失效」：
        //   闸的触发条件与卡片是否生成成功无关，见上面那张表）。
        return { needed: false, reason: '没有目标契约（没有目标就没有「影响目标」这回事）' };
    }
    if (items.length === 0) {
        // ★ 没有清单 = **挂不上是必然的**（不是「不知道」）。
        return {
            needed: substantive,
            reason: substantive
                ? '没有验收条可挂 —— 这句话挂不上任何验收条（必然）'
                : '没有验收条可挂，但这句话不像一句正经要求（不拦）',
        };
    }
    if (!extraction || typeof extraction !== 'object') {
        // ★ 抽取不可用 → 挂不上是「未知」；而抽取失败时用户的话**彻底消失** → 当「挂不上」处理。
        return {
            needed: substantive,
            reason: substantive
                ? '抽取不可用（没有模型结果可核），而这句话会没有落点 —— 按「挂不上」处理'
                : '抽取不可用，但这句话不像一句正经要求（不拦）',
        };
    }
    const unroutable = isUnroutableStatement({
        conf: extraction.conf,
        near: extraction.near,
        items,
    });
    if (!unroutable) {
        return { needed: false, reason: '挂得上（或置信度低）' };
    }
    const conf = Number(extraction.conf ?? 0);
    const near = String(extraction.near ?? '').trim();
    return {
        needed: true,
        reason: near === ''
            ? `置信度 ${conf} 但 near 留空 —— 说不清挂在哪条验收上`
            : `置信度 ${conf}，near「${near}」没命中任何验收条`,
    };
}

/**
 * 闸与出口**共用的会话 id 取法**（R4）。
 *
 * ★ 为什么必须统一：闸按会话 id 找「待处理路由」，出口（goal_route）也按会话 id 读账本。
 *   两边取法不同（顺序与 fallback 都不同）→ 宿主形状一变就成了
 *   **「有闸无出口」**：闸拦住了，模型却找不到那条路由，永远解不开（死锁）。
 *   ★ 现在两边都走这一个函数，**同一个形状 → 同一个 id**。
 *
 * @param {any} payload 宿主载荷（execution / agent / 事件 payload / 工具执行上下文）。
 * @returns {string} 会话 id；取不到就是**空串**（调用方据此降级放行，不猜）。
 */
export function sessionIdFrom(payload) {
    const candidates = [
        payload?.sessionId,
        payload?.agent?.session?.id,
        payload?.session?.id,
        payload?.agent?.id,
        payload?.header?.id,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
    }
    return '';
}

/**
 * 原生 `update_goal` 这一次调用**是不是真在改目标文本**（O2）。
 *
 * ★ 原生目标工具的形状：`{ goal_id, revision, objective, status }`。
 *   只改 `status`（完成 / 暂停）**不改目标** → 不该被当「改目标」拦；
 *   带了 `objective` → **真的在改目标** → 必须走 goal_route（只追加）那套流程，
 *   否则模型就能绕过闸去改目标（这正是 O2 指的漏洞）。
 *
 * @param {any} args 这次调用的参数。
 * @returns {boolean}
 */
export function nativeGoalRewritesObjective(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
    for (const key of ['objective', 'goal', 'goalText', 'text']) {
        const value = args[key];
        if (typeof value === 'string' && value.trim() !== '') return true;
    }
    return false;
}

/**
 * 这个工具调用**要不要被路由闸拦下**？
 *
 * ★ 口径（宁可漏拦，不许锁死）：
 *   - `goal_route` 本身**永不拦**（它是出口，拦了就是死锁）；
 *   - 改账本的目标工具 → 拦（见 {@link ROUTE_LEDGER_TOOL_NAMES}）；
 *   - **桌面控制族**（`cua_driver_native__*` 等）→ 拦（R2：它们能点、能打字、能跑程序，
 *     原来不在判定表里 —— 是一条现成的绕过路：模型可以绕过闸直接操作桌面）；
 *   - 原生 `update_goal` → **按它是否真改目标判**（O2：只改 status 放行，
 *     带了 objective 就拦 —— 否则模型能用原生工具偷偷改目标）；
 *   - 会改东西的动作（写文件 / 跑命令 / 派活 / 改宿主状态）→ 拦；
 *   - **其余一律放行**（只读工具、认不出的工具）—— 未知工具默认放行是本仓的硬原则。
 *
 * @param {string} tool 工具名。
 * @param {any} [action] `actionFromExecution` 的结果（认不出时按工具名兜底）。
 * @param {any} [args] 这次调用的参数（判 update_goal 要用）。
 * @returns {boolean}
 */
export function isRouteBlockingTool(tool, action = null, args = null) {
    const name = String(tool ?? '').trim();
    if (name === '') return false;
    if (name === 'goal_route') return false;
    if (ROUTE_LEDGER_TOOL_NAMES.includes(name)) return true;
    // ★ R2：桌面控制族 —— 能点、能打字、能跑程序 → 一律算有副作用。
    if (ROUTE_DESKTOP_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
    // ★ 网络族 + 杀后台任务（能把话送出去 / 真会改世界）。
    if (ROUTE_SIDE_EFFECT_TOOL_PATTERN.test(name)) return true;
    // ★ O2：原生 update_goal —— 按「它是不是真在改目标」判，不当「计划类」无脑放行。
    if (name === 'update_goal') return nativeGoalRewritesObjective(args);
    return isMutatingAction(action ?? { tool: name });
}

/**
 * 这一轮是**人类回合**吗（真人发话，不是宿主注入的续跑）？
 *
 * ★ 判定**复用**已有的两把尺子（不另造一套）：
 *   ① `isHumanUserMessage`（`source.kind === 'user'` 且不是注入消息）；
 *   ② `isHarnessInjectedMessage`（宿主注入的 `<goal_round>` 之类）。
 *
 * ★ 为什么要看**最后一条**：自动续轮里，宿主会在上下文**末尾**追加一条注入消息
 *   （`<goal_round …>`），而真人那句话还留在上下文**中间**。
 *   只看「有没有真人消息」会把自动轮判成人类回合 → 自动续轮里也能改目标
 *   （用户口径明令禁止）。
 *
 * @param {any[]} messages pre-step 的 decision.messages。
 * @returns {boolean}
 */
export function isHumanTurnMessages(messages) {
    const list = Array.isArray(messages) ? messages : [];
    if (list.length === 0) return false;
    const last = list[list.length - 1];
    if (isHarnessInjectedMessage(last) === true) return false;
    return list.some((message) => isHumanUserMessage(message) === true);
}

/**
 * 路由闸的**拦截提示**（模型必须能照着做）。
 *
 * ★ 三段缺一不可（用户口径）：
 *   ① 用户原话（**逐字**）—— 不给原话，模型就不知道自己在处理什么；
 *   ② 现有验收条标题清单 —— 不给清单，模型只能瞎猜「挂哪一条」；
 *   ③ 三个选项**及后果** —— 不给后果，模型会挑最省事那个（跳过）。
 *
 * @param {{userText?: string, titles?: string[]}} route 待处理路由。
 * @param {string} [tool] 被拦下的工具名（写进提示里，便于模型对照）。
 * @returns {string}
 */
export function routeGatePrompt(route, tool = '') {
    const userText = String(route?.userText ?? '').trim();
    const titles = (Array.isArray(route?.titles) ? route.titles : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    const list = titles.length === 0
        ? '（当前目标没有验收条）'
        : titles.map((one, index) => `${index + 1}. ${one}`).join('\n');
    const blocked = String(tool ?? '').trim();
    return [
        '【目标路由闸】用户这一轮说的话**挂不上现有任何验收条** —— 先处理它，再干别的。',
        blocked === '' ? '' : `（这次被拦下的是：${blocked}）`,
        '',
        '【用户原话（逐字）】',
        userText === '' ? '（取不到原话 —— 用 goal_history 看这一轮的原文）' : userText,
        '',
        '【现有验收条清单】',
        list,
        '',
        '【你必须三选一（用 goal_route，选完才放行）】',
        '1) append —— 并入目标：把这轮话的意思**追加到目标末尾**（原有目标一个字都不改，只追加）。',
        '   goal_route({ action: "append", appendText: "要追加的那句话" })',
        '2) queue  —— 排队：目标不动，这句话进新想法队列，等它成为下一个目标时再处理。',
        '   goal_route({ action: "queue", reason: "为什么先排队" })',
        '3) skip   —— 跳过：这轮话不需要进目标（**必须写一句理由**，理由会进账本、可审计）。',
        '   goal_route({ action: "skip", reason: "为什么可以跳过" })',
        '',
        '★ 只读工具与 goal_route 本身**不拦** —— 你可以先 read / grep / goal_history 看清楚再决定。',
        '★ 没有 replace：想换目标只能**排队**，等它成为下一个目标。',
    ].filter((line) => line !== '').join('\n');
}