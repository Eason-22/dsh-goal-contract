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
 */
const COMMAND_TOOL_PATTERN = /^(pwsh|bash|shell|sh|zsh|cmd|powershell|terminal_open|terminal_send|terminal_signal)$/;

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
    const command = planIntent
        ? ''
        : (pick(args, ['command', 'cmd', 'shell', 'script'])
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
