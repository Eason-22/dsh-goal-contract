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
 * @module dsh-goal-contract/rules
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ★★ t13（拆环）：「契约是不是空的」从**叶子模块**拿 ——
//   rules.js 与 ledger.js 互相 import 会成环，这个判断两边都要用。
import { contractIsEmpty } from './contract-empty.js';
// ★★ 目标路由闸（goal-route-gate）：「这句话挂不上现有验收条」的判定。
//   ★ 只从 goal-card.js 拿**两个**常量/纯函数（CARD_CONF_MIN / findNearItem）——
//     那边**只 import 叶子模块**（不 import 本文件，也没有任何仓内依赖），所以这里不会形成环。
//   ★ 门槛与「命中口径」必须与目标卡**同一把尺子**：两处各写一套就会漂
//     （模型说 near 命中了、代码说不命中 → 卡片与路由闸互相打脸）。
import { CARD_CONF_MIN, findNearItem, resolveExtractionLayers } from './goal-card.js';
// ★★ v5（P2-2）：按线索召回的**口径**从叶子模块拿（notes.js 不 import 仓内任何文件 ⇒ 不成环）。
//   ★ 只借三件事：线索命中（noteCueMatches）、surfaced 去重（noteShouldSurface）、
//     ≤80 字截断（noteRecallText）—— **不许在本文件重写一套**（口径漂移的根源）。
import {
    NOTE_RECALL_ITEM_MAX,
    NOTE_RECALL_MAX,
    noteCueMatches,
    noteRecallText,
    noteShouldSurface,
    filterOpenNotes,
    realNotes,
} from './notes.js';
// ★★ t19：注入标记名单的**唯一真相**（叶子模块，不 import 任何仓内模块）——
//   本文件与 goal-card.js 都从它导入，一致性不再靠人肉同步（见该文件的注释）。
import { INJECTED_MARKERS } from './injected-markers.js';

/** 规则名：写类动作的目标路径不在允许范围内。 */
export const RULE_PATH_NOT_ALLOWED = 'path-not-allowed';
/** 规则名：目标路径命中禁止边界。 */
export const RULE_PATH_DENIED = 'path-denied';
/** 规则名：命令文本命中禁止关键词。 */
export const RULE_COMMAND_DENIED = 'command-denied';
/** 规则名：没有目标契约就改了东西（先声明目标）。 */
export const RULE_NO_CONTRACT = 'no-contract';
/**
 * 规则名：无契约，但这个调用方**根本拿不到** goal_lifecycle → 硬闸降级放行。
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
 * 先声明目标契约 —— 0.5.0 **没有**「记一笔只读探索」这种豁免工具
 * （旧 `goal_claim` 已按 §16 删除），所以文案只指 `goal_lifecycle`。
 */
export const NO_CONTRACT_MESSAGE = '这个会话还没有目标契约。先调用 goal_lifecycle（action:"declare"）声明（目标 / 允许 / 禁止 / 验收），然后再动手。';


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
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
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
 * 这个路径**看起来是不是一个目录**（最后一段没有扩展名）。
 *
 * ★ 为什么要有它（v5 施工总纲 §1.6 的 P9 必修）：
 *   契约的 allow 里写了一条目录（`C:/repo/apps/web/src`），但那个目录**还没建出来** ——
 *   于是 `isDirectory()` 判它不是目录，模式就不会展开成 `dir/**`，
 *   结果「目录下的子文件」一条都覆盖不到（真机上就是「明明写了允许，却被拦」）。
 *   目录条目**哪怕还不存在**也必须按 `dir/**` 展开。
 *
 * ★ 判据（刻意保守，只看形状，不猜盘上的东西）：
 *   最后一段**没有点号** ⇒ 像个目录（`src` / `apps` / `web`）；
 *   最后一段有点号 ⇒ 像个文件（`index.js` / `a.test.mjs`）。
 *   ★ 判成目录**不会**让文件条目失灵：精确命中（路径一模一样）永远成立，
 *     目录展开只多覆盖一层「同名目录下的文件」（那种路径本来就不存在）。
 *
 * @param {unknown} value 路径（相对 / 绝对都吃）。
 * @returns {boolean}
 */
export function looksLikeDirectoryPath(value) {
    const text = String(value ?? '').replace(/\\/g, '/').trim();
    if (text === '') return false;
    const trimmed = text.replace(/\/+$/, '');
    if (trimmed === '') return false;
    const last = trimmed.slice(trimmed.lastIndexOf('/') + 1);
    if (last === '' || last === '.' || last === '..') return false;
    return !last.includes('.');
}

/**
 * 把一条 allow 条目按「目录条目」展开成 `dir/**`（**还不存在的目录也展开**）。
 *
 * ★ v5（P9 必修）：契约里写了一条目录（`C:/repo/apps/web/src`），但那个目录**还没建出来** ——
 *   低层比对只认「这条模式是不是目录」，目录不存在 ⇒ 不展开 ⇒
 *   「目录下的子文件」一条都覆盖不到（真机上就是「明明写了允许，却被拦」）。
 *   所以在 **allow 清单层**先把目录条目展开成 `dir/**`。
 *
 * ★ 为什么展开放在这一层而不是低层比对：低层比对是**通用**的路径语义
 *   （文件条目精确命中、目录条目覆盖子文件）；「用户写下的这条允许范围是目录」
 *   是**契约层**才知道的事。放这里 ⇒ 低层语义一个字都不变（既有回归全绿）。
 *
 * ★ 展开只**多覆盖**一层（目录下的文件），不会让文件条目失灵：
 *   比对时**原样那条也照样比**（见 {@link allowMatchMode}）。
 *
 * @param {string} pattern allow 清单里的一条。
 * @returns {string} 展开后的模式（不是目录条目就原样返回）。
 */
export function expandAllowPattern(pattern) {
    const text = String(pattern ?? '').trim();
    if (text === '') return pattern;
    if (text.includes('*') || text.includes('?')) return pattern;
    if (!looksLikeDirectoryPath(text)) return pattern;
    return `${normalizePath(text)}/**`;
}

/**
 * 归一化后的「模式 vs 目标」比对（`**` 后缀 = 前缀匹配；目录条目覆盖其下文件）。
 *
 * ★ v5（P9）：目录条目「**还不存在**」时的展开**不在这里**做 ——
 *   低层比对只认「这条模式是不是目录」；P9 的展开放在 **allow 清单层**
 *   （{@link expandAllowPattern}），那里才知道「这条是用户写下的允许范围」。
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
 * CodeKG 的 allow 清单里，条目写成 `<类型>:<路径>`（例如 `file_changed:plugins/x/src/a.js`）。
 *
 * ★ 为什么必须有这个函数（2026-11-28 真机踩到）：`pathMatchMode` 原本把整条
 *   `file_changed:plugins/x/src/a.js` 当成**路径本身**去比对 —— 而真实目标路径是
 *   `plugins/x/src/a.js`，于是永远匹配不上（模式里多了一截前缀，suffix 也兜不住）。
 *   后果：按**官方示例格式**写 allow 清单会一直判「未授权」，而写裸路径才通过。
 *   子代理 `panel-obj-title` 实测被这个卡了 6 次，原文：
 *   「实测 pathMatchMode('file_changed:plugins/x/src/client.js', 目标) = none，
 *     而裸路径 = suffix、裸绝对路径 = exact」。
 *
 * ★ 只在**模式**侧剥、不在目标侧剥：目标是宿主传来的真实路径，剥它会误伤。
 *
 * ★ 为什么用白名单而不是「任意 `xxx:` 前缀」：Windows 盘符 `C:` 长得一模一样，
 *   用宽松正则会把 `C:/repo/a.js` 剥成 `/repo/a.js`，把绝对路径降级成相对路径 ——
 *   那是比原来更坏的 bug。所以只认这几种**结构上不可能出现在真实路径里**的类型名。
 *
 * @param {unknown} pattern allow 清单里的一条模式（可能带类型前缀）。
 * @returns {unknown} 剥掉类型前缀后的模式；没有前缀就原样返回。
 */
const PATH_KIND_PREFIX = /^(?:file_changed|file_added|file_removed|before|after):/i;

function stripKindPrefix(pattern) {
    if (typeof pattern !== 'string') return pattern;
    return pattern.replace(PATH_KIND_PREFIX, '');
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

    const rawPattern = normalizePath(stripKindPrefix(pattern));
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
        // ★ v5（P9）：目录条目**哪怕目录还不存在**也按 `dir/**` 覆盖其下文件
        //   （「allow 写了目录却覆盖不到它的子文件」就是这个 bug）。
        //   ★ 原样那条**已经比过**了（上面那一步）⇒ 展开只是多覆盖一层，不改原有语义。
        const expanded = expandAllowPattern(pattern);
        if (expanded === String(pattern)) continue;
        const expandedMode = pathMatchMode(expanded, path, { root, trustedRoot: rootTrusted });
        if (expandedMode !== MATCH_MODE_NONE) {
            return { matched: true, mode: expandedMode, pattern: String(pattern) };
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
    // ★★★ v5（0.5.0）/ P3-1：**本插件自己的 4 个工具**也算「协调类」——
    //   老口径是靠 `goal_` 前缀认的（那时候每个入口都带 `goal_` 前缀），
    //   4 工具裸名（goal / milestone / note / ask）没有前缀 ⇒ 不认就会被无契约闸拦住
    //   ⇒ **模型没法声明契约**（自己的出口被堵 = 死锁）。
    //   ★★★ t168/N11：旧注释在这里点了几个**已删除**的老名字，不再复述（§16：名字一起删）。
    //   ★ 语义不变：自家工具**只**在「没有契约」这一档放行（能改契约时才要过闸）。
    if (OWN_TOOL_NAMES.includes(name)) return true;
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
 *   ② 调用方**根本拿不到** goal_lifecycle（工具白名单剥掉了 goal_*）→ 放行 + 告警；
 *      要求一个拿不到的工具等于死锁。`canDeclare` 由调用方用宿主工具表判定。
 *
 * @param {{action: Action, canDeclare?: boolean}} input
 *   `canDeclare`：这个调用方能不能拿到 goal_lifecycle（默认 true = 能）。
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
    // ④ 拿不到 goal_lifecycle：闸要求一个这个调用方用不了的工具 → 死锁 → 降级放行。
    if (canDeclare === false) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_NO_CONTRACT_DEGRADED,
            detail: '这个调用方拿不到 goal_lifecycle（工具白名单剥掉了本插件的工具）—— '
                + '硬闸降级放行，否则会把人锁死；要声明契约请在能拿到本插件工具的会话里做。',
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
    // ★ v5（P9）：允许范围里写的是**目录**时，给一条**可直接复制**的写法 ——
    //   目录条目本来就按 `dir/**` 覆盖其下文件（目录还没建出来也一样生效），
    //   所以「写成 dir/**」永远是对的（不许只说「写绝对路径」那种没法抄的话）。
    const dirHints = allow.filter((one) => looksLikeDirectoryPath(one));
    if (dirHints.length > 0) {
        lines.push("- 要是允许范围里写的是目录：写成「" + normalizePath(String(dirHints[0])) + "/**」就能覆盖这个目录下的所有文件（目录还没建出来也一样生效）。");
    }
    lines.push('- 怎么办：换一个在允许范围内的做法；确实要改契约，就先调用 goal_lifecycle（action:"amend"）写清理由（至少 8 个字符）再继续。');
    return lines.join('\n');
}

/**
 * 把「无契约硬闸」的拒绝渲染成给模型看的中文文本。
 *
 * 口径固定：**说清哪条规则、这次要做什么、接下来怎么办**，
 * 并且**必须点名 goal_lifecycle**（不然模型会反复试别的工具）。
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
    lines.push('- 怎么办：先调用 goal_lifecycle（action:"declare"）声明目标契约（目标 / 允许 / 禁止 / 验收），再重试这次动作；'
        + '只是读一读、查一查的话，先用只读工具看清楚再动手。');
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
 *   ① 对账类：0.5.0 的四个工具（`goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask`）一律放行
 *      —— 它们是模型的**自救出口**（立契约 / 判一条 / 记一条 / 问一句），拦住就死锁。
 *      ★★★ t168/N11：旧口径里的 `goal_ack` / `goal_amend` / `goal_history` / `goal_debts` /
 *      `goal_contract_claim` / `goal_claim` / `goal_get` **全部已删除**（§16），别再往清单里加回旧名。
 *   ② 只读类：read / glob / grep / 各类查询 —— 拦住「先看一眼状态」只会把模型钉死在原地。
 *   ③ 协作类（*_status / *_claim_task / *_send_message 这类通用形状）与**自动轮**（agentDriven）：
 *
 * ★ 保守方向：认不出的工具**照拦**（宁可多拦一次，也不要漏掉真正的「先干活」）——
 *   因为被拦时给出的文案里有**可直接照抄的 goal_lifecycle 声明调用**，一步就能解锁，不会死循环。
 */
export const ACK_GATE_PASS_TOOLS = Object.freeze([
    // ★★★ v5（0.5.0）/ P3-1：**4 个对外工具**同样必须能通行 ——
    //   「立契约 / 判一条 / 记一条 / 问一句」被自己的闸拦住就是死锁。
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    'goal_ask',
    // ★★★ t64 / v5（0.5.0）：**闸的出口必须自己能通行** —— 否则「照抄这一句就够」是假的：
    //   用户发话后对账闸 armed，模型按提示去调本插件自己的工具，它自己先被拦 = 死锁。
    // ★★★ t168（N11）：这里原来还有 task-A-1…A-6 六段注释，逐个点名当时合并出来的对外入口
    //   （旧 `goal_claim` / `goal_query` / `goal_todo` / `goal_lifecycle` / `goal_item` / `goal_contract`）——
    //   那些名字**现在都不存在**（0.5.0 只有四个工具），继续写着会让下一个人往清单里加回旧名。
    //   现在只认四个活名（上面四行），别再加旧名进这份清单。
]);

/** 只读类工具（永不拦）：看一眼状态是模型的合法自救动作。 */
export const ACK_GATE_READONLY_TOOLS = Object.freeze([
    // ★★★ v5（0.5.0）/ P3-1：`goal_lifecycle(action:"status")` / `goal_milestone(action:"list")` /
    //   `goal_note(action:"list")` 都是**只读**（看一眼状态是模型的合法自救动作）。
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    // ★★★ task-A-2：`goal_status` 已合并进 `goal_query`（对外不再暴露老名字）。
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

// ★★★ t150：占用看板整套已删除（用户 2026-12-11「这三个都删掉」，含**明确授权的行为变更**）——
//   这里原来有四样东西，全部随看板一起删掉：
//   ① 合并闸的对外工具名常量（值其实是 0.5.0 的 `goal_lifecycle`，只被下面那句文案用）；
//   ② 「多会话才启用看板闸」的阈值常量；
//   ③ 那个阈值判定函数（唯一消费者是 index.js 的 pre-execute，那段已删）；
//   ④ 被看板闸拦下时的「下一步」文案（它引用的签名早就不是真机签名了，且这道闸
//      从 t62 起就改成「只提示、绝不拦」⇒ 这段文案没有任何可达的调用点）。
//   ★ 连名字一起删：本注释**不写那四个旧名字**（全仓搜旧名字必须 0 命中）。
//   ★ 不许留空壳 / 兼容别名：看板这条行为已经没有了；写文件不再登记占用、
//     也不再提示「这个文件好像有人在弄」（用户明确授权的行为变更）。

/** 被拦时给出的「下一步」——**必须能照抄**，所以直接写出工具名与参数。 */
export function ackGateNextStep() {
    // ★★ t55：这里曾经写的是 `goal_ack({ goalId: ..., note: ... })` —— **那个签名根本不存在**
    //   （真实工具只有 `reason` 一个必填参数），照抄必然失败，这就是用户「反复试了几次才搞对」的
    //   直接原因。现在只给一条真实签名；并且删掉了「仅提示、不拦截 / 照常执行」那种与实际行为
    //   矛盾的措辞（拒绝就是拒绝）。
    return [
        '先对账，再动手。照抄这一句就够（declare 必填 objective，其余键都不给）：',
        '  goal_lifecycle({ action: "declare", objective: "这次要交付什么" })',
        '对完账之后，同一轮里不会再被拦。要改目标就改用 goal_lifecycle({ action: "amend", reason: "...", ... })——两者选一个，不要都调。',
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
 * 宿主注入消息的**标记名单**。
 *
 * ★★ t19：这份名单现在是**叶子模块 `src/injected-markers.js`** 里的**唯一一份实现**
 *   （`goal-card.js` 也从它导入 —— 以前两边各存一份，靠一条 deepEqual 用例钉着，
 *    结果同一个 bug 修了两次：t9 修了这边，t11 才发现那边还有一份）。
 *   口径与「为什么不能反向 import rules.js」的完整说明都在**叶子模块**的注释里。
 *
 * ★ 名单内容（`<` + 单词本体，不带尾部分隔符；真机注入的是连字符写法）：
 *   **只在叶子模块里写这一份** —— 别在本文件再抄一份（要抄就又变回两份真相了）。
 *
 * @type {readonly string[]}
 */
export const HARNESS_INJECTED_MARKERS = INJECTED_MARKERS;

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
 * @property {string} trigger 这条验收是用户**哪句话**让你加的（用户原话摘录；可选项，没有就是空串）。
 */

/**
 * ★★★ t194（机制三）：**写侧遇到没声明的字段一律拒** —— 点名是哪个字段、这一层只认哪些。
 *
 * ★ 为什么要有这道闸（第十二轮审查 F1 的病根）：
 *   以前写侧是「**白名单式取字段**」：模型多写一个字段（把 `judge` / `checks` 挂在**里程碑层**，
 *   或者把 `rubric` 拼成 `rubrik`），归一化器**默默丢掉** ⇒ 契约里那条判据**静默消失**，
 *   而 declare 照样回 ok ⇒ 模型以为判据写上了，其实没有（真机上「照抄就判不成」）。
 *   ⇒ 现在：多写一个字段就**当场拒**，并点名是哪个字段、这一层认哪几个。
 *
 * ★ **读侧不受影响**：读侧走 tolerant 那条路（`tolerantContractMilestone` 等），
 *   老账本照读（迁移路径上的调用都包在 try/catch 里 ⇒ 抛错就退回 tolerant 版本）。
 *
 * @param {any} input 原始对象。
 * @param {string[]} allowed 这一层**认**的字段名。
 * @param {string} at 错误文案前缀（例如「第 1 个里程碑」）。
 * @returns {void} 合法时什么都不做；非法时抛错（中文原因点名）。
 */
export function rejectUnknownFields(input, allowed, at) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const known = new Set(Array.isArray(allowed) ? allowed : []);
    const unknown = Object.keys(input).filter((key) => !known.has(key));
    if (unknown.length === 0) return;
    throw new Error(
        `${at}有**不认识的字段**：${unknown.join('、')}`
        + `（这一层只认 ${(Array.isArray(allowed) ? allowed : []).join(' / ')}）`
        + '—— 多写的字段会被默默丢掉 ⇒ 判据会静默消失，所以当场拒。',
    );
}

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
    // ★★★ t194（机制三）：写侧**没声明的字段一律拒**（不许默默丢掉判据）。
    rejectUnknownFields(input, ['id', 'title', 'evidence', 'done', 'doneAt'], '里程碑');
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
 * 验收条目上可选字段 `trigger`（用户原话摘录）的长度上限（**按码点算**）。
 *
 * ★ 为什么必须按**码点**、不能用 `String.slice(0, 200)`：`slice` 按 UTF-16 **码元**切，
 *   一个 emoji（代理对 = 2 个码元）会被劈成半个 —— 半个代理对落进 JSON 就是乱码。
 *   `Array.from(s)` 按**码点**拆，`.slice(0, MAX)` 才是「一个字一个字」地切。
 */
export const ACCEPTANCE_TRIGGER_MAX = 200;

/**
 * 把 `trigger` 输入规整成规范形状（**永不抛错**：脏数据一律退化成空串）。
 *
 * ★ 这是写侧 / 读侧**共用的唯一口径**：两边算出来的 trigger 必须一模一样，
 *   否则「写进去的原话」和「读回来的原话」会对不上（追溯就废了）。
 *
 * @param {any} value 原始 trigger（用户原话摘录；可缺省）。
 * @returns {string} 规整后的文本（非字符串 / 缺失 → `''`；超长按**码点**截断）。
 */
export function normalizeAcceptanceTrigger(value) {
    if (typeof value !== 'string') return '';
    const text = value.trim();
    const points = Array.from(text);
    return points.length <= ACCEPTANCE_TRIGGER_MAX ? text : points.slice(0, ACCEPTANCE_TRIGGER_MAX).join('');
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
        return { title: input, milestones: [], trigger: '' };
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('验收条目只能是字符串，或 {title, milestones} 对象');
    }
    // ★★★ t194（机制三）：写侧**没声明的字段一律拒**（老形状这一层只认 title / milestones / trigger）。
    rejectUnknownFields(input, ['title', 'milestones', 'trigger'], `第 ${itemIndex + 1} 条验收`);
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
    // ★ trigger 是**可选项**：缺失 / 不是字符串 → 空串（老账本读回来也照样有这一项）。
    const trigger = normalizeAcceptanceTrigger(input.trigger);
    return { title, milestones, trigger };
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
        if (typeof raw === 'string') return { title: raw, milestones: [], trigger: '' };
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { title: String(raw ?? ''), milestones: [], trigger: '' };
        }
        const title = typeof raw.title === 'string' ? raw.title : '';
        const list = Array.isArray(raw.milestones) ? raw.milestones : [];
        const milestones = list.map((one, index) => {
            const id = typeof one?.id === 'string' && one.id.trim() !== ''
                ? one.id.trim()
                : `m${index + 1}`;
            const leaf = {
                id,
                title: typeof one?.title === 'string' && one.title.trim() !== '' ? one.title.trim() : id,
                evidence: typeof one?.evidence === 'string' ? one.evidence : '',
                done: one?.done === true,
                doneAt: Number.isFinite(Number(one?.doneAt)) ? Number(one.doneAt) : 0,
            };
            // ★ v5：老叶子 id（迁移时保留的 legacyId）**带上** ——
            //   老账本里的 accept 记录只认老 id，靠它才能把历史勾选定位回来
            //   （没有这一项时：老 ✅ 会凭空消失 ⇒ 进度与迁移前对不上）。
            //   ★ 只在**真的有** legacyId 时才建这个键（老数据读出来逐字节不变）。
            if (typeof one?.legacyId === 'string' && one.legacyId !== '') {
                leaf.legacyId = one.legacyId;
            }
            // ★★★ t137：**豁免态跟着叶子走**（只在该字段真的为 true 时建键 ——
            //   没有豁免的叶子读出来与从前逐字节相同，老数据零影响）。
            //   为什么要在这里带：`legacyAcceptanceOf` 的 0.4.0 投影要据此把「已豁免」
            //   翻译成那一代唯一能表达的「不再要求做完」，收尾闸才看得见豁免。
            if (one?.waived === true) {
                leaf.waived = true;
            }
            return leaf;
        });
        // ★ 读侧也要带出 trigger（用**同一个**口径算），否则 goal_status 从契约读回来就把它丢了。
        const trigger = normalizeAcceptanceTrigger(raw.trigger);
        return { title, milestones, trigger };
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

// ── v5（0.5.0）：验收结构改正 —— **里程碑为父、验收条目为子** ──────────────────
//
// ★ 为什么要改（用户 2026-12-09 拍板）：
//   0.4.0 的主从关系一直是**反的**：契约顶层是「验收条目」，每个验收条目下面挂「里程碑」；
//   而真正被勾选、被评审、被计分的单位是**里程碑**。
//   0.5.0 把关系摆正（施工总纲 §1.1）：
//     顶层 `milestones[]`             = **里程碑**（父）
//     每个里程碑下面的 `acceptance[]` = **验收条目**（子；判据在这一层）
//
// ★ 本节的四条硬规矩（写进代码，不靠人记）：
//   ① 写侧只写新形状；老契约**读侧惰性迁移**（磁盘上的历史记录一个字都不改）；
//   ② 迁移是**纯函数**且**幂等**（migrate(migrate(x)) 与 migrate(x) 逐字相等）；
//   ③ 迁移**不丢数据**：老叶子的完成态 / 证据原样搬，老 id 留在 `legacyId` 里可回溯；
//   ④ 迁移前后「完成条数 / 完成率」必须逐字相等（老叶子 ↔ 新验收条目 1:1）。

/** 判定协议的三档（§1.6）：机器判据 / 模型评审 / 人工拍板。 */
export const CONTRACT_JUDGES = Object.freeze(['machine', 'model', 'human']);

/** check 的三种形态（§1.1）：跑命令 / 查文件 / 查账本记录。 */
export const CONTRACT_CHECK_KINDS = Object.freeze(['command', 'file', 'record']);

/** 里程碑 id 的默认前缀（顶层序号 m1 / m2 / …）。 */
export const CONTRACT_MILESTONE_ID_PREFIX = 'm';

/** 验收条目 id 的默认前缀（里程碑内序号 a1 / a2 / …）。 */
export const CONTRACT_ACCEPTANCE_ID_PREFIX = 'a';

/** check id 的默认前缀（验收条目内序号 c1 / c2 / …）。 */
export const CONTRACT_CHECK_ID_PREFIX = 'c';

/**
 * @typedef {object} ContractCheck
 * @property {string} id 验收条目内唯一的 check id（c1 / c2 / …）。
 * @property {'command'|'file'|'record'} kind 判定方式。
 * @property {string} [command] kind=command 时必填：跑哪条命令。
 * @property {string} [cwd] kind=command 时可选：工作区内的相对工作目录。
 * @property {string} [path] kind=file 时必填：查哪个文件。
 * @property {{exit?: number, contains?: string[], absent?: string[]}} expect 期望。
 */

/**
 * @typedef {object} ContractAcceptance
 * @property {string} id 里程碑内唯一的验收条目 id（a1 / a2 / …）。
 * @property {string} claim 一句话、必须可观察（评审只看这句话）。
 * @property {ContractCheck[]} checks 确定性检查（每条独立跑、独立判）。
 * @property {'machine'|'model'|'human'} judge 判定协议。
 * @property {string[]} rubric 冻结的判据清单（judge=model 时必填）。
 * @property {boolean} done 是否已完成（**声明值**；真相在账本的 accept 记录里）。
 * @property {number} doneAt 完成时刻（epoch 毫秒；0 = 没完成）。
 * @property {string} evidence 完成证据。
 * @property {number} attempts 这条验收条目被 accept 的次数（连续失败计数用）。
 * @property {boolean} waived 是否已被豁免。
 * @property {string} [legacyId] 老叶子 id（迁移时保留；新写的条目没有这一项）。
 */

/**
 * @typedef {object} ContractMilestone
 * @property {string} id 目标内唯一的里程碑 id（m1 / m2 / …）。
 * @property {string} title 里程碑标题。
 * @property {string} trigger 用户原话（可选项）。
 * @property {string} workItemId 挂到方案里的哪一条工作项（没有方案时为空串）。
 * @property {ContractAcceptance[]} acceptance 该里程碑下的验收条目。
 */

/**
 * 规整一条 check（**写侧**：非法输入直接抛错，错误文案点名缺哪个字段）。
 *
 * ★ 写侧绝不猜：模型传了看不懂的东西就报错，不把半懂不懂的判据存进契约
 *   （判据一旦冻结就不许改 —— 猜出来的判据等于没有判据）。
 *
 * @param {any} input 原始 check。
 * @param {number} [index] 序号（错误文案用）。
 * @returns {ContractCheck}
 */
export function normalizeContractCheck(input, index = 0) {
    const at = `第 ${index + 1} 条 check`;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`${at}必须是对象（{id, kind, command|path, expect}）`);
    }
    const kind = String(input.kind ?? '').trim();
    // ★★★ t194（机制三）：写侧**没声明的字段一律拒**（这一层只认 id / kind / command / path / expect / cwd）。
    rejectUnknownFields(input, ['id', 'kind', 'command', 'path', 'expect', 'cwd'], at);
    if (!CONTRACT_CHECK_KINDS.includes(kind)) {
        throw new Error(
            `${at}的 kind 只能是 ${CONTRACT_CHECK_KINDS.join(' / ')}`
            + `（现在拿到的是「${String(input.kind ?? '')}」）`,
        );
    }
    const id = typeof input.id === 'string' && input.id.trim() !== ''
        ? input.id.trim()
        : `${CONTRACT_CHECK_ID_PREFIX}${index + 1}`;
    const out = { id, kind, expect: normalizeContractExpect(input.expect, at) };
    if (kind === 'command') {
        const command = typeof input.command === 'string' ? input.command : '';
        if (command.trim() === '') {
            throw new Error(`${at}是 command，必须写 command（要跑哪条命令来证明它）`);
        }
        out.command = command;
        const cwd = normalizeContractCwd(input.cwd, at);
        if (cwd !== '') out.cwd = cwd;
    } else if (kind === 'file') {
        const target = typeof input.path === 'string' ? input.path : '';
        if (target.trim() === '') {
            throw new Error(`${at}是 file，必须写 path（要查哪个文件）`);
        }
        // ★★ F6：file 的 path 与 cwd **同一口径**限界 —— 只能是会话工作区内的相对路径。
        //   绝对路径与 `..` 逃逸一律拒（否则「查文件」就成了一条任意读盘的口子）。
        out.path = normalizeContractCheckPath(target, at);
    }
    return out;
}

/**
 * 找出契约里「**判据不可完成**」的验收条目（**写侧**：不合格的契约不许进账本）。
 *
 * ★ 现在只查一条：**judge=machine 却一条 check 都没有** ——
 *   machine 的判据全在 checks 里；一条都没有 ⇒ 这条验收**永远判不了**
 *   （每次勾它都只会「没判据就不能判完成」）⇒ 属于「不可完成的契约」，
 *   写侧直接拒（中文原因点名），别把它放进目标里。
 *
 * ★ 为什么放在这里（而不是只靠 normalizeContractAcceptance）：
 *   老形状的 `acceptance` 声明走的是**迁移**那条路（迁移器刻意不许抛错 —— 读侧也要用），
 *   迁移不会走 normalizeContractAcceptance ⇒ 那条校验不会触发。
 *   所以这里补一份**纯函数**的检查，由写侧（tools.js）在落账前调用。
 *
 * @param {any[]} milestones 契约的 milestones（新形状）。
 * @returns {string[]} 问题清单（每条一句中文；没有问题就是空数组）。
 */
export function contractJudgeProblems(milestones) {
    const problems = [];
    const list = Array.isArray(milestones) ? milestones : [];
    list.forEach((milestone, mIndex) => {
        const entries = Array.isArray(milestone?.acceptance) ? milestone.acceptance : [];
        entries.forEach((entry, eIndex) => {
            const judge = String(entry?.judge ?? '').trim();
            const checks = Array.isArray(entry?.checks) ? entry.checks : [];
            if (judge === 'machine' && checks.length === 0) {
                problems.push(
                    `第 ${mIndex + 1} 个里程碑下的第 ${eIndex + 1} 条验收条目`
                    + '（judge 是 machine）必须至少写一条 check'
                    + '（机器判据全在 checks 里，一条都没有就永远判不了）',
                );
            }
        });
    });
    return problems;
}

/**
 * 规整 check 的 `path`（**写侧**：越界直接拒，口径与 {@link normalizeContractCwd} 一致）。
 *
 * ★ 为什么与 cwd 同一口径：cwd 是「在哪个目录里跑命令」，path 是「读哪个文件」——
 *   两者都是「让宿主去碰一个地方」，口径必须一样（一个限死一个不限 = 留了一条绕路）。
 *
 * @param {any} value 原始 path。
 * @param {string} at 错误文案前缀。
 * @returns {string} 规整后的相对路径。
 */
function normalizeContractCheckPath(value, at) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') {
        throw new Error(`${at}是 file，必须写 path（要查哪个文件）`);
    }
    if (isAbsolutePath(text)) {
        throw new Error(
            `${at}的 path 只能是会话工作区内的相对路径（现在拿到的是绝对路径「${text}」）`,
        );
    }
    const normalized = normalizePath(text);
    if (normalized.split('/').includes('..')) {
        throw new Error(`${at}的 path 不能用 .. 逃出工作区（现在拿到的是「${text}」）`);
    }
    return normalized;
}

/**
 * 规整 check 的 `expect`（**写侧**：非法输入直接抛错）。
 *
 * @param {any} value 原始 expect。
 * @param {string} at 错误文案前缀。
 * @returns {{exit?: number, contains?: string[], absent?: string[]}}
 */
function normalizeContractExpect(value, at) {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${at}的 expect 必须是对象（{exit, contains, absent}）`);
    }
    const out = {};
    if (value.exit !== undefined && value.exit !== null) {
        const exit = Number(value.exit);
        if (!Number.isFinite(exit)) {
            throw new Error(`${at}的 expect.exit 必须是数字（现在拿到的是「${String(value.exit)}」）`);
        }
        out.exit = exit;
    }
    // ★★ F7③：file 类 check 的「文件存在 / 不存在」语义（exists）。
    //   exists:false = 证明「这个文件**已经不在了**」（删干净了）；不给 = 默认必须存在。
    if (value.exists !== undefined && value.exists !== null) {
        if (typeof value.exists !== 'boolean') {
            throw new Error(`${at}的 expect.exists 必须是 true / false（现在拿到的是「${String(value.exists)}」）`);
        }
        out.exists = value.exists;
    }
    for (const key of ['contains', 'absent']) {
        if (value[key] === undefined || value[key] === null) continue;
        if (!Array.isArray(value[key])) {
            throw new Error(`${at}的 expect.${key} 必须是字符串数组`);
        }
        out[key] = value[key].map((one) => {
            if (typeof one !== 'string') {
                throw new Error(`${at}的 expect.${key} 里每一项都必须是字符串`);
            }
            return one;
        });
    }
    return out;
}

/**
 * 规整 check 的 `cwd`（**写侧**：越界直接拒，错误文案说清「只能在工作区内」）。
 *
 * ★ 口径是**收窄**不是放宽：cwd 只能是「工作区内的相对路径」，
 *   绝对路径与 `..` 逃逸一律拒（真机上 cwd 越界 = 在别人的目录里跑命令）。
 *
 * @param {any} value 原始 cwd。
 * @param {string} at 错误文案前缀。
 * @returns {string} 规整后的相对路径（没给就是空串）。
 */
function normalizeContractCwd(value, at) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') {
        throw new Error(`${at}的 cwd 必须是字符串（会话工作区内的相对路径）`);
    }
    const text = value.trim();
    if (text === '') return '';
    if (isAbsolutePath(text)) {
        throw new Error(`${at}的 cwd 只能是会话工作区内的相对路径（现在拿到的是绝对路径「${text}」）`);
    }
    const normalized = normalizePath(text);
    if (normalized.split('/').includes('..')) {
        throw new Error(`${at}的 cwd 不能用 .. 逃出工作区（现在拿到的是「${text}」）`);
    }
    return normalized;
}

/**
 * 规整一条验收条目（**写侧**：非法输入直接抛错，错误文案是中文）。
 *
 * @param {any} input 原始验收条目。
 * @param {number} [index] 序号（错误文案 + id 兜底用）。
 * @returns {ContractAcceptance}
 */
export function normalizeContractAcceptance(input, index = 0) {
    const at = `第 ${index + 1} 条验收条目`;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`${at}必须是对象（{id, claim, checks, judge, rubric}）`);
    }
    const claim = typeof input.claim === 'string' ? input.claim : '';
    // ★★★ t194（机制三）：写侧**没声明的字段一律拒**（这一层只认下面那几个）。
    rejectUnknownFields(
        input,
        ['id', 'legacyId', 'claim', 'checks', 'judge', 'rubric', 'done', 'doneAt', 'evidence', 'attempts', 'waived'],
        at,
    );
    if (claim.trim() === '') {
        throw new Error(`${at}缺少 claim（要写一句话说明「什么算对」，评审只看这一句）`);
    }
    const rawChecks = input.checks === undefined || input.checks === null ? [] : input.checks;
    if (!Array.isArray(rawChecks)) {
        throw new Error(`${at}的 checks 必须是数组（每条 check 独立跑、独立判）`);
    }
    const checks = rawChecks.map((one, i) => normalizeContractCheck(one, i));
    const judge = input.judge === undefined || input.judge === null || input.judge === ''
        ? 'model'
        : String(input.judge).trim();
    if (!CONTRACT_JUDGES.includes(judge)) {
        throw new Error(
            `${at}的 judge 只能是 ${CONTRACT_JUDGES.join(' / ')}`
            + `（现在拿到的是「${String(input.judge)}」）`,
        );
    }
    // ★★ F7①：**machine 档必须至少写一条 check** ——
    //   machine 的判据全在 checks 里；一条都没有 ⇒ 这条验收**永远判不了**，
    //   等于把一条不可完成的契约放进了目标（后面每次勾它都只会「没判据就不能判完成」）。
    //   ⇒ 写侧直接拒（中文原因点名），别让不可完成的契约进账本。
    if (judge === 'machine' && checks.length === 0) {
        throw new Error(`${at}的 judge 是 machine，必须至少写一条 check（机器判据全在 checks 里，一条都没有就永远判不了）`);
    }
    const out = {
        id: typeof input.id === 'string' && input.id.trim() !== ''
            ? input.id.trim()
            : `${CONTRACT_ACCEPTANCE_ID_PREFIX}${index + 1}`,
    };
    // ★ legacyId 只在「这条是从老契约迁过来的」时才带 —— 新写的条目没有这一项。
    if (typeof input.legacyId === 'string' && input.legacyId !== '') {
        out.legacyId = input.legacyId;
    }
    out.claim = claim;
    out.checks = checks;
    out.judge = judge;
    out.rubric = normalizeContractRubric(input.rubric, claim, judge, at);
    out.done = input.done === true;
    out.doneAt = Number.isFinite(Number(input.doneAt)) ? Number(input.doneAt) : 0;
    out.evidence = typeof input.evidence === 'string' ? input.evidence : '';
    out.attempts = Number.isFinite(Number(input.attempts)) ? Number(input.attempts) : 0;
    out.waived = input.waived === true;
    return out;
}

/**
 * 规整验收条目的 `rubric`（**写侧**：非法输入直接抛错）。
 *
 * ★ 缺省 = `[claim]`（§1.7）：judge=model 时判据就是这句话本身。
 *   显式给了空数组时，model 档仍按 `[claim]` 兜底（没有判据的 model 评审 = 没有评审）。
 *
 * @param {any} value 原始 rubric。
 * @param {string} claim 这条验收条目的一句话（缺省判据）。
 * @param {string} judge 判定档位。
 * @param {string} at 错误文案前缀。
 * @returns {string[]}
 */
function normalizeContractRubric(value, claim, judge, at) {
    if (value === undefined || value === null) return [claim];
    if (!Array.isArray(value)) {
        throw new Error(`${at}的 rubric 必须是字符串数组（冻结的判据清单，一条一个）`);
    }
    const list = value.map((one, i) => {
        if (typeof one !== 'string' || one.trim() === '') {
            throw new Error(`${at}的 rubric 第 ${i + 1} 项必须是非空字符串`);
        }
        return one;
    });
    if (list.length === 0) return judge === 'model' ? [claim] : [];
    return list;
}

/**
 * 规整一个里程碑（**写侧**：非法输入直接抛错，错误文案是中文）。
 *
 * @param {any} input 原始里程碑。
 * @param {number} [index] 序号（错误文案 + id 兜底用）。
 * @returns {ContractMilestone}
 */
export function normalizeContractMilestone(input, index = 0) {
    const at = `第 ${index + 1} 个里程碑`;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`${at}必须是对象（{id, title, trigger, workItemId, acceptance}）`);
    }
    // ★★★ t194（机制三）：写侧**没声明的字段一律拒**（里程碑这一层不认 judge / checks ——
    //   判据只挂在**验收条目**上；挂错层会被默默丢掉 ⇒ 契约里那条判据静默消失）。
    rejectUnknownFields(input, ['id', 'title', 'trigger', 'workItemId', 'acceptance'], at);
    const title = typeof input.title === 'string' ? input.title : '';
    if (title.trim() === '') {
        throw new Error(`${at}缺少 title（要写清楚这一步要做什么）`);
    }
    if (input.workItemId !== undefined && input.workItemId !== null
        && typeof input.workItemId !== 'string') {
        throw new Error(`${at}的 workItemId 必须是字符串（挂到方案里的哪一条工作项；挂不上就留空）`);
    }
    const raw = input.acceptance === undefined || input.acceptance === null ? [] : input.acceptance;
    if (!Array.isArray(raw)) {
        throw new Error(`${at}的 acceptance 必须是数组（每项是一条验收条目）`);
    }
    const used = new Set();
    const acceptance = raw.map((one, i) => {
        const entry = normalizeContractAcceptance(one, i);
        // ★ id 在里程碑内必须唯一：重了就在后面加序号（-2 / -3 …），绝不覆盖先来的那条。
        let id = entry.id;
        let suffix = 2;
        while (used.has(id)) {
            id = `${entry.id}-${suffix}`;
            suffix += 1;
        }
        used.add(id);
        return { ...entry, id };
    });
    return {
        id: typeof input.id === 'string' && input.id.trim() !== ''
            ? input.id.trim()
            : `${CONTRACT_MILESTONE_ID_PREFIX}${index + 1}`,
        title,
        trigger: normalizeAcceptanceTrigger(input.trigger),
        workItemId: typeof input.workItemId === 'string' ? input.workItemId.trim() : '',
        acceptance,
    };
}

/**
 * 规整整个里程碑数组（**写侧**：非法输入直接抛错；里程碑 id 跨条目去重）。
 *
 * @param {any} input 原始数组。
 * @returns {ContractMilestone[]}
 */
export function normalizeContractMilestones(input) {
    if (!Array.isArray(input)) {
        throw new Error('契约里的 milestones 必须是数组（每项是一个里程碑）');
    }
    const used = new Set();
    return input.map((one, index) => {
        const milestone = normalizeContractMilestone(one, index);
        let id = milestone.id;
        let suffix = 2;
        while (used.has(id)) {
            id = `${milestone.id}-${suffix}`;
            suffix += 1;
        }
        used.add(id);
        return { ...milestone, id };
    });
}

/**
 * 读侧口径：规整里程碑数组（**永不抛错** —— 读不懂的一条不许把整个面板炸掉）。
 *
 * @param {any} input 原始数组。
 * @returns {ContractMilestone[]}
 */
export function readContractMilestones(input) {
    if (!Array.isArray(input)) return [];
    try {
        return normalizeContractMilestones(input);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        const out = [];
        for (let index = 0; index < input.length; index += 1) {
            out.push(tolerantContractMilestone(input[index], index));
        }
        return out;
    }
}

/**
 * 读侧兜底：把一条读不懂的里程碑**尽力**规整出来（字段缺失就用缺省值顶上）。
 *
 * @param {any} input 原始里程碑。
 * @param {number} index 序号（id 兜底用）。
 * @returns {ContractMilestone}
 */
function tolerantContractMilestone(input, index) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const title = typeof source.title === 'string' ? source.title : '';
    const raw = Array.isArray(source.acceptance) ? source.acceptance : [];
    const acceptance = raw.map((one, i) => {
        const entry = one && typeof one === 'object' && !Array.isArray(one) ? one : {};
        const claim = typeof entry.claim === 'string' ? entry.claim : '';
        const judge = CONTRACT_JUDGES.includes(String(entry.judge ?? '').trim())
            ? String(entry.judge).trim()
            : 'model';
        const out = {
            id: typeof entry.id === 'string' && entry.id.trim() !== ''
                ? entry.id.trim()
                : `${CONTRACT_ACCEPTANCE_ID_PREFIX}${i + 1}`,
        };
        if (typeof entry.legacyId === 'string' && entry.legacyId !== '') {
            out.legacyId = entry.legacyId;
        }
        out.claim = claim;
        out.checks = Array.isArray(entry.checks) ? entry.checks : [];
        out.judge = judge;
        out.rubric = Array.isArray(entry.rubric) && entry.rubric.length > 0
            ? entry.rubric.filter((one) => typeof one === 'string')
            : (claim === '' ? [] : [claim]);
        out.done = entry.done === true;
        out.doneAt = Number.isFinite(Number(entry.doneAt)) ? Number(entry.doneAt) : 0;
        out.evidence = typeof entry.evidence === 'string' ? entry.evidence : '';
        out.attempts = Number.isFinite(Number(entry.attempts)) ? Number(entry.attempts) : 0;
        out.waived = entry.waived === true;
        return out;
    });
    return {
        id: typeof source.id === 'string' && source.id.trim() !== ''
            ? source.id.trim()
            : `${CONTRACT_MILESTONE_ID_PREFIX}${index + 1}`,
        title,
        trigger: normalizeAcceptanceTrigger(source.trigger),
        workItemId: typeof source.workItemId === 'string' ? source.workItemId.trim() : '',
        acceptance,
    };
}

/**
 * 老契约的 `acceptance[]` → 新形状的 `milestones[]`（**纯函数**，逐条按 §1.3 的映射表搬）。
 *
 * ★ 映射表（逐字执行，不猜）：
 *   老 `acceptance[i]`（对象）  → 新 `milestones[i]`（父）：title 原样搬，trigger 原样搬；
 *   老 `acceptance[i].milestones[j]`（叶子）→ 新 `milestones[i].acceptance[j]`（子）：
 *     id = `a{j+1}`（里程碑内序号）、老 id 存进 `legacyId`、
 *     title → claim（**一字不改**）、rubric = [原标题]、judge = 'model'、checks = []，
 *     done / doneAt / evidence 原样搬。
 *   老 `acceptance[i]`（**字符串**，老老格式）→ 一个里程碑 + 一个验收条目（claim = 那句话）。
 *   老 `acceptance[i].milestones` 为空 → 新 `acceptance = []`（不可自动判定：分母计入、分子不计）。
 *
 * @param {any} legacy 老形状的 acceptance 数组。
 * @returns {ContractMilestone[]}
 */
function migrateLegacyAcceptance(legacy) {
    const list = Array.isArray(legacy) ? legacy : [];
    return list.map((raw, index) => {
        if (typeof raw === 'string') {
            return legacyStringMilestone(raw, index);
        }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return legacyStringMilestone(String(raw ?? ''), index);
        }
        return migrateLegacyItem(raw, index);
    });
}

/**
 * 老键上的一条**验收条** → 新形状的里程碑（**读侧**：永不抛错，一个字都不许丢）。
 *
 * ★★★ t127（静默丢数据）：老键 `acceptance` 上可能放着**新形状**的东西 ——
 *   ① `{title, acceptance:[…]}` —— 0.5.0 的**里程碑**（验收条目在它下面）；
 *   ② `{id, claim}`        —— 0.5.0 的**验收条目**（claim 是它唯一的话）。
 *   以前这两种都按「0.4.0 的验收条」读（title 取 title、叶子取 milestones）⇒
 *   **那句话一个字都读不出来**（面板上是空的，账本里也是空的）。
 *   ★ 读侧的口径：**看得见的都看得见** —— ① 按新形状读（它下面的验收条目一条都不丢），
 *   ② 拿 claim 当标题（那句话不许凭空消失）。
 *   ★ 写侧的口径相反：**拒**（见 {@link legacyAcceptanceShapeProblem}）——
 *     读侧要的是「不丢字」，写侧要的是「不猜结构」（两者不矛盾：一个是显示，一个是落库）。
 *
 * @param {any} raw 老键上的一条（对象）。
 * @param {number} index 序号（id 用）。
 * @returns {ContractMilestone}
 */
function migrateLegacyItem(raw, index) {
    // ★ ① 老键上放着**新形状的里程碑** ⇒ 按新形状读（它下面的验收条目一条都不许丢）。
    if (Array.isArray(raw.acceptance) && !Array.isArray(raw.milestones)) {
        try {
            return normalizeContractMilestone(raw, index);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return tolerantContractMilestone(raw, index);
        }
    }
    const title = typeof raw.title === 'string' ? raw.title : '';
    const claim = typeof raw.claim === 'string' ? raw.claim : '';
    const leaves = Array.isArray(raw.milestones) ? raw.milestones : [];
    return {
        id: `${CONTRACT_MILESTONE_ID_PREFIX}${index + 1}`,
        // ★ ② 只有 claim、没有 title 时（老键上放着**新形状的验收条目**），
        //   那句话要**看得见** —— 拿它当标题（读侧不丢字）。
        title: title.trim() === '' ? claim : title,
        trigger: normalizeAcceptanceTrigger(raw.trigger),
        workItemId: '',
        acceptance: leaves.map((leaf, j) => migrateLegacyLeaf(leaf, j)),
    };
}

/**
 * 老键 `acceptance` 的**形状守卫**（写侧）：老形状只认 0.4.0 的两种写法。
 *
 * ★★★ t127（静默丢数据 —— 本函数就是修它的那把尺）：
 *   老键 `acceptance` 的每一条在 0.4.0 里是「验收条」= `{title, milestones[]}`；
 *   0.5.0 的「验收条目」= `{id, claim, checks, judge, rubric}`，
 *   0.5.0 的「里程碑」= `{title, acceptance[]}`。
 *   模型把**新形状**放到**老键**上时（`acceptance:[{id,claim}]`），
 *   老迁移按「验收条」读它 ⇒ title 取不到、milestones 取不到 ⇒
 *   **静默落成一条空验收**（`{title:'', trigger:'', milestones:[]}`）——
 *   用户看到的是「我加的验收没了」，而且**没有任何报错**。
 *
 * ★ 口径：**拒，不猜**。
 *   新形状的条目挂在老键上时，「它属于哪条里程碑」是**猜不出来的**
 *   （一条条目 ⇒ 一条里程碑？一个里程碑下面挂 N 条？模型没说）——
 *   猜出来的结构用户从没要求过 ⇒ 当场拒，把它指回 canonical 形状。
 *
 * ★ 老形状**照旧能过**（0.4.0 的两种写法一个字都不动）：
 *   ① `"一句话验收"`（字符串）；② `{title, milestones:[{id, title}]}`。
 *
 * ★ 与读侧的关系（为什么写侧拒、读侧不拒）：读侧要的是「**不丢字**」
 *   （{@link migrateLegacyItem}），写侧要的是「**不猜结构**」——
 *   一个是显示，一个是落库，两件事，两把尺。
 *
 * @param {any} list 老形状的 acceptance 数组（每项是字符串或对象）。
 * @param {string} [field] 出错时点名的字段名（默认 `acceptance`）。
 * @returns {string} 中文拒绝文案（`''` = 形状没问题）。
 */
export function legacyAcceptanceShapeProblem(list, field = 'acceptance') {
    const items = Array.isArray(list) ? list : [];
    for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const at = `第 ${index + 1} 条`;
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        // ① 新形状的**验收条目**放到了老键上（claim / checks / judge / rubric）。
        const entryFields = ['claim', 'checks', 'judge', 'rubric']
            .filter((key) => item[key] !== undefined);
        if (entryFields.length > 0) {
            return legacyAcceptanceShapeMessage(
                field,
                at,
                `是 0.5.0 的**验收条目**（带 ${entryFields.join(' / ')}）`,
            );
        }
        // ② 新形状的**里程碑**放到了老键上（{title, acceptance:[…]}）。
        if (Array.isArray(item.acceptance)) {
            return legacyAcceptanceShapeMessage(field, at, '是 0.5.0 的**里程碑**（带 acceptance 子项）');
        }
        // ③ 认不出话（既没有 0.4.0 的 title，也没有 0.5.0 的 claim）⇒ 存下去就是一条空验收。
        const title = typeof item.title === 'string' ? item.title : '';
        if (title.trim() === '') {
            return legacyAcceptanceShapeMessage(
                field,
                at,
                '认不出它要验什么（既没有 0.4.0 的 title，也没有 0.5.0 的 claim）',
            );
        }
        // ④ 老键的**叶子里程碑**上带 claim ⇒ 叶子的话会被丢掉（叶子用 title）。
        const leaves = Array.isArray(item.milestones) ? item.milestones : [];
        for (let leafIndex = 0; leafIndex < leaves.length; leafIndex += 1) {
            const leaf = leaves[leafIndex];
            if (!leaf || typeof leaf !== 'object' || Array.isArray(leaf)) continue;
            if (leaf.claim === undefined) continue;
            return legacyAcceptanceShapeMessage(
                field,
                `${at}的第 ${leafIndex + 1} 个里程碑`,
                '带 claim —— 老键的叶子里程碑用 title',
            );
        }
    }
    return '';
}

/**
 * 老键形状不对时的拒绝文案（**逐字定稿**，调用处不许改写）。
 *
 * ★ 这段话要同时做到三件事（缺一件模型就会重踩同一个坑）：
 *   ① 说清**为什么拒**（照这样存会静默存空）；
 *   ② 说清**老键长什么样**（0.4.0 的两种写法）；
 *   ③ 给一条**能直接照抄**的 canonical 形状（照抄就能过）。
 *
 * @param {string} field 点名的字段名（`acceptance` / `appendMilestones`）。
 * @param {string} at 出错位置（形如「第 1 条」）。
 * @param {string} why 这条哪里不对（形如「带 claim」）。
 * @returns {string}
 */
function legacyAcceptanceShapeMessage(field, at, why) {
    return [
        `【拒绝】${field} 的${at}${why}。`,
        `· 老键 ${field} 上放的是 0.4.0 的「验收条」，只认两种写法：`,
        '  ① "一句话验收"（字符串）',
        '  ② {title:"验收条", milestones:[{id:"m1", title:"可观察的行为"}]}',
        '· 照这样存会把你的验收**静默存成空的**（你看到的是「我加的验收没了」，而且没有任何报错）'
        + '—— 本次没有写入账本，修订号也没变。',
        '· 0.5.0 的形状（里程碑为父、验收条目为子）请挂到 milestones 下面，照抄这行就行：',
        '  milestones:[{id:"m1", title:"这条里程碑要做什么", '
        + 'acceptance:[{id:"a1", claim:"什么算对", checks:[], judge:"model", rubric:[]}]}]',
    ].join('\n');
}

/**
 * 老老格式（字符串验收条目）→ 一个里程碑，**下面没有验收条目**。
 *
 * ★ 为什么不给它造一条验收条目（施工总纲 §1.3 那张表里写的是「一个里程碑 + 一个验收条目」，
 *   这里**有意偏离**）：
 *   ① **计数一致**：老叶子 ↔ 新验收条目必须 1:1 —— 老字符串条目**没有叶子**，
 *      给它造一条验收条目会让分母凭空 +1，完成率与迁移前对不上（§1.3 自己的硬要求）。
 *   ② **老会话不许突然关不掉**（0.4.0 的既有保证，有回归用例守着）：
 *      「验收条目下面没有里程碑」在 0.4.0 里 = **不可自动判定** = 不拦收尾；
 *      给它造一条可判定的验收条目 ⇒ 老会话的收尾闸突然被卡住（用户根本没要求过这件事）。
 *   ⇒ 所以：**没有验收条目的里程碑 = 不可自动判定**（done=false、waived=false，
 *      分母计入、分子不计），与 0.4.0 的口径逐字一致。
 *
 * @param {string} text 原字符串。
 * @param {number} index 序号（id 用）。
 * @returns {ContractMilestone}
 */
function legacyStringMilestone(text, index) {
    return {
        id: `${CONTRACT_MILESTONE_ID_PREFIX}${index + 1}`,
        title: String(text ?? ''),
        trigger: '',
        workItemId: '',
        acceptance: [],
    };
}

/**
 * 老叶子（`{id,title,evidence,done,doneAt}`）→ 新验收条目。
 *
 * @param {any} leaf 老叶子。
 * @param {number} index 序号（新 id 用）。
 * @returns {ContractAcceptance}
 */
function migrateLegacyLeaf(leaf, index) {
    const source = leaf && typeof leaf === 'object' && !Array.isArray(leaf) ? leaf : {};
    const id = typeof source.id === 'string' ? source.id : '';
    const claim = typeof source.title === 'string' && source.title !== ''
        ? source.title
        : (id !== '' ? id : `${CONTRACT_MILESTONE_ID_PREFIX}${index + 1}`);
    const out = {
        id: `${CONTRACT_ACCEPTANCE_ID_PREFIX}${index + 1}`,
    };
    // ★ 老叶子 id 保留在 legacyId 里（随时可回溯；新写的条目没有这一项）。
    const legacyId = typeof source.legacyId === 'string' && source.legacyId !== ''
        ? source.legacyId
        : id;
    if (legacyId !== '') out.legacyId = legacyId;
    out.claim = claim;
    out.checks = Array.isArray(source.checks)
        ? source.checks.map((one, i) => {
            try {
                return normalizeContractCheck(one, i);
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        }).filter((one) => one !== null)
        : [];
    const judge = CONTRACT_JUDGES.includes(String(source.judge ?? '').trim())
        ? String(source.judge).trim()
        : 'model';
    out.judge = judge;
    out.rubric = Array.isArray(source.rubric) && source.rubric.length > 0
        ? source.rubric.filter((one) => typeof one === 'string' && one.trim() !== '')
        : (claim === '' ? [] : [claim]);
    out.done = source.done === true;
    out.doneAt = Number.isFinite(Number(source.doneAt)) ? Number(source.doneAt) : 0;
    out.evidence = typeof source.evidence === 'string' ? source.evidence : '';
    out.attempts = Number.isFinite(Number(source.attempts)) ? Number(source.attempts) : 0;
    out.waived = source.waived === true;
    return out;
}

/**
 * 读侧口径：任意形状的契约 → 新形状的里程碑数组（**永不抛错**）。
 *
 * ★ 新形状（有 `milestones`）直接读；老形状（有 `acceptance`）**惰性迁移**。
 *
 * @param {any} contract 契约（两种形状都吃）。
 * @returns {ContractMilestone[]}
 */
export function contractMilestones(contract) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return [];
    if (Array.isArray(contract.milestones)) {
        return readContractMilestones(contract.milestones);
    }
    return migrateLegacyAcceptance(contract.acceptance);
}

/**
 * 老契约 → 新契约（**纯函数 + 幂等**：migrate(migrate(x)) 与 migrate(x) 逐字相等）。
 *
 * ★ 硬要求（§1.3）：
 *   ① 纯函数，不读盘、不写盘、不打日志；
 *   ② 幂等；
 *   ③ 不丢数据（老对象的每个字段都能在新对象里找到对应）；
 *   ④ 不猜（老契约没有 plan 就给 null，不生成空方案）。
 *
 * @param {any} contract 老契约（或已经是新形状的契约）。
 * @returns {{objective: string, allow: string[], deny: string[], milestones: ContractMilestone[], plan: any}}
 */
export function migrateAcceptanceToMilestones(contract) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
        return { objective: '', allow: [], deny: [], milestones: [], plan: null };
    }
    const rest = { ...contract };
    delete rest.acceptance;
    return {
        ...rest,
        objective: typeof contract.objective === 'string' ? contract.objective : '',
        allow: Array.isArray(contract.allow) ? contract.allow.map((one) => String(one)) : [],
        deny: Array.isArray(contract.deny) ? contract.deny.map((one) => String(one)) : [],
        milestones: contractMilestones(contract),
        plan: contract.plan === undefined ? null : contract.plan,
    };
}

/**
 * 新形状 → 老形状的**兼容投影**（给还没迁移到新模型的消费点用）。
 *
 * ★ 为什么要有这一层（兼容期）：
 *   契约的**真相只有一份** = `milestones[]`；这一层只是把它**投影**成 0.4.0 的
 *   `acceptance[{title, milestones[]}]` 形状，让面板 / 工具 / 投影这些还没改的
 *   消费点继续读得懂。投影是**派生**的，不许拿它当真相写回去。
 *
 * ★ 投影**逐字节等于 0.4.0 的形状**（{id,title,evidence,done,doneAt} + {title,trigger}）：
 *   老形状的落盘契约必须一字不变（0.4.0 的既有保证，有回归用例守着）。
 *   ★ 叶子的 **id 用老叶子 id**（`legacyId` 优先）—— 老工具按老 id 找那一条，
 *     老账本里的 accept 记录也按老 id 定位 ⇒ 历史勾选不会因为迁移而消失。
 *   ★ 判据（checks / judge / rubric）**不在投影里**（0.4.0 没有这些字段）：
 *     它们只活在 `milestones` 那一份真相里；老路径要改判据就走新形状。
 *
 * ★★★ t137（**豁免的投影口径**）：已豁免（`waived === true`）的验收条目**不在「必须做完」里** ——
 *   0.4.0 那一代没有 `waived` 这个概念，「不再要求做完」唯一的等价编码就是 `done: true`
 *   （老消费点：收尾闸 / 进度条 / `goalCompletion` 只认 done）。
 *   所以投影里那一叶写成 `{done: true, waived: true}`：**done 让老闸放行，waived 让新消费点分辨真假**。
 *   ★**为什么叶子 id 要加 `#waived` 后缀**（而不是原样保留）：收尾闸（`reduceAcceptanceChecks`）
 *   按 accept 记录的 `acceptance` id **逐条**对 —— 豁免那条记录是 `checked:false`，
 *   id 一样就会被它盖回「未完成」⇒ 豁免永远收不了尾（t135 真机复现）。
 *   改成不再匹配的 id 之后：豁免那条按 `done:true` 算「不再要求」，**没豁免的条目照旧按记录判**。
 *   ★ 顺序与条数一个都不少（逐条 1:1 投影）—— 消费点按序号取叶子（如 milestone.list），
 *     少一条就会张冠李戴。
 *
 * ★★ t35（中-5 / 低-7，一次性迁移的老路径）：**何时不可达 / 何时可删** ——
 *   · **「没有 legacyId 的条目走不到 0.4.0 老路」**：新形状条目自带 `checks` /
 *     `judge` ⇒ 走冻结判据；只有**从 0.4.0 迁过来**的条目（`legacyId` 非空，
 *     或 `rubric` 就是它那句 claim）才落到老路（见 `src/tools.js` 的 `isFrozenJudgmentEntry`）。
 *   · **写侧已经拒老形状**（{@link legacyAcceptanceShapeProblem}）⇒ 迁完之后
 *     **不会再产生新的 legacy 条目** ⇒ 老条目清空（迁移计数为 0）时，
 *     这一层投影连同「legacy 条目 ⇒ 走 0.4.0 老路」那条分支**即可删**。
 *   · ★ `legacyId` 的作用只有一个：**回溯**（把新条目对回老 id）—— 它**不是**判据，
 *     老条目迁完之后它也只是个纪念；老 id 全都能对上之后，这一项也就可以不再写了。
 *
 * @param {any} contract 新形状（或老形状）的契约。
 * @returns {Array<{title: string, trigger: string, milestones: any[]}>}
 */
export function legacyAcceptanceOf(contract) {
    return contractMilestones(contract).map((milestone) => ({
        title: milestone.title,
        trigger: milestone.trigger,
        milestones: milestone.acceptance.map((entry) => {
            // ★ 老叶子 id 优先（`legacyId`）：老契约投影回 0.4.0 形状时**逐字节不变**
            //   （面板、工具、投影这些还没迁移的消费点照旧按老 id 找那一条）。
            //   新写的契约没有 legacyId ⇒ 用验收条目自己的 id。
            const baseId = typeof entry.legacyId === 'string' && entry.legacyId !== ''
                ? entry.legacyId
                : entry.id;
            // ★★★ t137：已豁免 ⇒ 不在「必须做完」里（0.4.0 形状用 done:true 表达），
            //   并把 waived 一起带上让新消费点能分辨「真做完」与「豁免掉」。
            if (entry.waived === true) {
                return {
                    id: `${baseId}#waived`,
                    title: entry.claim,
                    evidence: entry.evidence,
                    done: true,
                    doneAt: entry.doneAt,
                    waived: true,
                };
            }
            return {
                id: baseId,
                title: entry.claim,
                evidence: entry.evidence,
                done: entry.done,
                doneAt: entry.doneAt,
            };
        }),
    }));
}

/**
 * ★★★ t137：把「显式豁免」落到 **canonical** 契约上（**纯函数**：不读盘、不写盘、不打日志）。
 *
 * ★ 为什么必须有它（t135 真机复现的真缺陷）：
 *   `goal_milestone(action:"waive")` 只往账本写了 `accept(checked:false)` + `deviation` 两条，
 *   **契约里的 canonical 条目仍是 `waived:false`** ⇒ 收尾闸走「老形状投影」，看不见「已豁免」
 *   ⇒ 目标永远关不掉（与施工总纲 §4.2.3③「或 goal_milestone（action:"waive"）显式豁免」直接冲突）。
 *   豁免是「这条不再要求做完」的**契约事实**，就该落在契约上 —— 账本留痕是证据，不是状态。
 *
 * ★ 目标口径（只动被点名的那一条，别的一条不碰）：
 *   ① 给了 `acceptanceId` ⇒ 只标那一条（id 或 legacyId 对上都算）；
 *   ② 没给 ⇒ 这条里程碑底下的验收条目**全部**标记（兼容「整条里程碑豁免」的老写法）；
 *   ③ 找不到 / 已经全部标记过 ⇒ 返回 `null`（调用方据此**不重复写账本**：幂等）。
 *
 * @param {any} contract 当前契约（两种形状都吃）。
 * @param {{milestoneId?: string, acceptanceId?: string}} [target] 豁免目标。
 * @returns {{milestones: ContractMilestone[], waivedIds: string[], itemTitle: string}|null}
 *   改好之后的 canonical 里程碑数组 + 这次真标了哪几条（空 = 不需要改）。
 */
export function markAcceptanceWaived(contract, target = {}) {
    const milestoneId = String(target?.milestoneId ?? '').trim();
    const acceptanceId = String(target?.acceptanceId ?? '').trim();
    if (milestoneId === '') return null;
    const owners = contractMilestones(contract);
    const owner = owners.find((one) => String(one?.id ?? '') === milestoneId);
    if (!owner) return null;
    const entries = Array.isArray(owner?.acceptance) ? owner.acceptance : [];
    const picked = acceptanceId === ''
        ? entries
        : entries.filter((one) => (
            String(one?.id ?? '') === acceptanceId || String(one?.legacyId ?? '') === acceptanceId
        ));
    const toMark = picked.filter((one) => one?.waived !== true);
    if (toMark.length === 0) return null;
    const ids = new Set(toMark.map((one) => String(one?.id ?? '')));
    const milestones = owners.map((one) => ({
        ...one,
        acceptance: (Array.isArray(one?.acceptance) ? one.acceptance : []).map((entry) => (
            // ★ 只动被点名的里程碑底下的被点名条目 —— 其它里程碑/条目**原样返回**。
            one.id === owner.id && ids.has(String(entry?.id ?? ''))
                ? { ...entry, waived: true }
                : entry
        )),
    }));
    return {
        milestones,
        waivedIds: [...ids],
        itemTitle: String(owner?.title ?? ''),
    };
}

/**
 * 契约「验收段」的规范文本（**两代形状比的是同一件事**）。
 *
 * ★ 为什么要有它：`acceptance` 这一段在 0.4.0 是 `{title, milestones[]}`、
 *   在 0.5.0 是「里程碑 → 验收条目」—— 直接比 JSON 会把「形状不同」误判成「验收变了」。
 *   两边都先规整成新形状再比，判的就是同一件事（而且**更敏感**：判据改了也算变了）。
 *
 * @param {any} contract 契约（两种形状都吃）。
 * @returns {string}
 */
export function canonicalAcceptanceText(contract) {
    if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return '[]';
    const list = Array.isArray(contract.milestones)
        ? readContractMilestones(contract.milestones)
        : readContractMilestones(migrateLegacyAcceptance(contract.acceptance));
    return JSON.stringify(list);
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
    // ★ t43：from 为空时写「无」，别写出「phase 由 goal_lifecycle 触发： → active」这种带空白的句子。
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
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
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
export const ACK_TOOL_NAMES = Object.freeze(['goal_lifecycle']);

/** 清账类工具的**名字**（拿不到它就清不掉欠账）。 */
export const SETTLE_TOOL_NAMES = Object.freeze(['goal_note']);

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
     // degrade: 读不到 ⇒ 这一格退成 true（降级）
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
// ★ 历史病根（用户当时的口径）：代码把用户的话**静默塞进队列**，模型被蒙在鼓里 ——
//   等于换了个方式绕过。当时的修法是「**拦住模型**，逼它选一个（并入目标 / 整段替换 /
//   排队 / 跳过），选完才放行」。
//
// ★★★ t154（F13）：**那个「拦」现在恒不生效** —— `routeGateDecision` 走到最后是
//   「只记账、放行」，闸保留的只是「这一轮有句话没归位」的会话态与兜底结算。
//   所以本文件里**不再有**「模型必须选一个」的动作清单：
//   - 旧的 `ROUTE_ACTIONS` / `ROUTE_COMPLETED_ACTIONS` / `ROUTE_ALL_ACTIONS` 三个常量
//     只有测试在引用（生产代码零引用），已连测试断言一起删（§16）。
//   - `goal_contract` 那六个路由动作的平铺清单也已在 t149 删掉（老入口不存在了）。
//   ★ 现在判「这个调用要不要被路由闸拦」用的是 {@link isRouteBlockingTool} 的活口径
//     （按新工具 + action 判），不再需要一份平铺的动作名清单。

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
    // ★★★ v5（0.5.0）/ P3-1：**4 个对外工具**里会改账本/契约的那三个（ask 只提问，不拦）。
    //   ★ 老名单（goal_claim / goal_lifecycle / goal_todo / goal_item / goal_contract）
    //     已随旧工具删除而作废 —— 这里只认新名字。
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
]);

/**
 * **桌面控制族**的工具名前缀（R2）。
 *
 * ★ 为什么必须显式列：它们能点、能打字、能跑程序、能装应用 ——
 *   全是「会改变外部世界」的动作，可写类判定（按工具名认 write / edit / pwsh）**认不出**它们，
 *   于是它们成了一条**现成的绕过路**：闸拦着写文件，模型却能直接去点桌面。
 *   ★ 口径：这一族**一律算有副作用**（宁可多拦一次）。
 *   ★★★ t168/N11：旧注释里那句「先 goal_contract 把这句话处理完，再看」已作废 ——
 *   那个工具与它的路由闸**都已删除**（路由闸现在恒不拦，只记账 + 兜底结算）。
 *   现在这一族的意义是：**写操作的判定**要把它算进去，别让它成为绕过「写工具失败计数」的路。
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
 *   - ★★ t27（**两层**）：先看**第一层** `attach`（能不能挂到现有目标下）——
 *     说 `no` → 挂不上；再看**第二层** `action`（改已有那条 amend / 新增一条 add）——
 *     `add` → 现有验收条里**没有**它该挂的地方（新想法）→ 挂不上；
 *     `amend` → 由**代码**核对 `near` 命中没有（模型说了不算）。
 *
 * ★ 「命中」由**代码**核对（{@link findNearItem}），模型说了不算 ——
 *   与目标卡路由（routeExtraction）用的是同一把尺子。
 *
 * ★ ★ 这只是**判据的一小块**：闸的触发条件见 {@link decideRouteTrigger} ——
 *   那个函数**不依赖「卡片是否生成成功」**（R1：闸挂在抽取成功之后 = 最该拦的时候闸不亮）。
 *
 * @param {{conf?: number, near?: string, items?: any[], attach?: string, action?: string}} input
 * @returns {boolean} true = 挂不上（这句话没有落点，轮末按队列兜底落账）。
 */
export function isUnroutableStatement({ conf, near, items = [], attach, action } = {}) {
    const value = Number(conf ?? 0);
    if (!Number.isFinite(value) || value < ROUTE_CONF_MIN) return false;
    // ★ 与目标卡路由**同一把尺子**（两层归一在 goal-card.js 里，兼容层也在那儿）。
    const layers = resolveExtractionLayers({ conf: value, near, attach, action });
    // 第一层：挂不到现有目标下 → 挂不上。
    if (layers.attach === 'no') return true;
    // 第二层：新增一条里程碑 → 现有验收条里没有它挂的地方 → 挂不上。
    if (layers.action === 'add') return true;
    const text = layers.near;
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
 * 这句话挂上的那条验收**是不是已经做完了**（**只用于「目标已完成」那一条路**）。
 *
 * ★ 口径与面板一致（`reduceAcceptanceState` / 客户端 `isAcceptanceDone`）：
 *   一条算「已完成」= 整条被勾上了，**或者**它下面的里程碑全做完了。
 *
 * @param {any} extraction 抽取结果。
 * @param {any[]} items 验收条目（`reduceAcceptanceState` 的 items）。
 * @returns {{index: number, title: string}|null} 命中且已完成的那条；没有就 null。
 */
export function doneNearItem(extraction, items = []) {
    const near = String(extraction?.near ?? '').trim();
    if (near === '') return null;
    const list = Array.isArray(items) ? items : [];
    const matched = findNearItem(near, list);
    if (matched === null) return null;
    const item = list[matched.index];
    if (!item) return null;
    const milestones = Array.isArray(item.milestones) ? item.milestones : [];
    const done = item.checked === true
        || (milestones.length > 0 && milestones.every((one) => one?.checked === true));
    return done ? { index: matched.index, title: matched.title } : null;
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
 * | **没有目标契约** | **不拦** | 没有目标就没有「影响目标」这回事（t84 的同一条原则：没契约就没有目标，也就没有卡）。而且闸若把 `goal_lifecycle` 也拦住，模型就只剩「排队/跳过」——把「开目标」逼成了噪音 |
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
    goalCompleted = false,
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
        // ★ t27：两层判断也**透给**判据（闸与卡片用同一把尺子，不许两处漂）。
        attach: extraction.attach,
        action: extraction.action,
        items,
    });
    if (!unroutable) {
        // ★★ t30：目标**已经完成**时，这句话虽然挂得上某条验收 ——
        //   但挂上的那条**已经做完了** → 把新工作塞进一条已勾上的里程碑，
        //   等于把用户的原话藏进抽屉（没人看得见）→ **要拦**，让模型选
        //   「重开它」还是「新增一条里程碑」。
        // ★ 目标还在进行中时，这一段**一个字都不走**（零回归）。
        if (goalCompleted === true) {
            const done = doneNearItem(extraction, items);
            if (done !== null) {
                return {
                    needed: true,
                    reason: `目标已完成，而这句话挂上的「第 ${done.index + 1} 条：${done.title}」已经做完了`
                        + ' —— 要重开它（拉回没做完），或者新增一条里程碑',
                };
            }
        }
        return { needed: false, reason: '挂得上（或置信度低）' };
    }
    const conf = Number(extraction.conf ?? 0);
    const near = String(extraction.near ?? '').trim();
    // ★ t27：理由里说清是**哪一层**挂不上（模型/用户看的第一现场）。
    const layers = resolveExtractionLayers(extraction);
    if (layers.attach === 'no') {
        return {
            needed: true,
            // ★★★ t173（K8）：原来这里写「—— 要模型三选一（并入目标 / 排队 / 跳过）」。
            //   那句话**会写进账本**，但它描述的是已作废的机制：路由闸现在**恒不拦**，
            //   没有任何「三选一出口」；这句话实际的下场是**轮末按队列兜底落账**。
            //   ⇒ 运行时文案改成事实（改了文案、没改任何逻辑）。
            reason: `置信度 ${conf}，模型判断这句话**挂不到现有目标下** —— 这条没归位，轮末按队列兜底落账`,
        };
    }
    if (layers.action === 'add') {
        return {
            needed: true,
            reason: `置信度 ${conf}，模型判断这是**新增一条里程碑**（现有验收条里没有它挂的地方） —— 这条没归位，轮末按队列兜底落账`,
        };
    }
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
 * ★ 为什么必须统一：闸按会话 id 找「待处理路由」，处理侧也按会话 id 读账本。
 *   ★★★ t173/K8：旧注释在这里写「出口（goal_route）」—— 那个工具已删除；现在读账本的是兜底结算本身。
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
 * DSH **原生**目标工具（宿主自带的，不是本插件的 `goal_*`）—— **唯一真相**。
 *
 * ★★★ 为什么必须有这张表（2026-11-13 t1 真机误拦，根因就在这）：
 *   「原生工具改目标」这条判定以前**只看参数**（参数里有没有 objective / goal），
 *   **完全不看工具是谁** —— 于是**任何**带 goal 参数的第三方工具都被当成
 *   「原生工具在改目标」而被拦。真机例子：电脑控制的 `computer_control_goal`
 *   （参数正好叫 `goal`，含义是「当前桌面操作目标」，与目标契约毫无关系）被误判。
 *   **参数内容证明不了工具的性质** —— 只有工具身份能。
 *
 * ★ 口径：**先判工具身份，再判参数**（两把尺子分工明确）：
 *   - 「是不是原生目标工具」→ 查这张表（{@link isNativeGoalTool}）；
 *   - 「这次有没有改目标文本」→ 查 {@link nativeGoalRewritesObjective}。
 *   路由闸（{@link isRouteBlockingTool}）与分类器（{@link classifyToolCallDetail}）
 *   **两处都用同一个 {@link isNativeGoalTool}** —— 一处改了另一处不会忘。
 *
 * ★ 这张表列的是**宿主自己的原生目标工具**（封闭的一族，宿主拥有），
 *   **不是第三方工具的黑名单**：换个第三方插件注册一个带 goal 参数的工具，
 *   这里不需要（也不该）加一行 —— 它压根不是原生目标工具。
 *
 * @type {readonly string[]}
 */
export const NATIVE_GOAL_TOOL_NAMES = Object.freeze([
    'create_goal',
    'get_goal',
    'update_goal',
]);

const NATIVE_GOAL_TOOL_NAME_SET = new Set(NATIVE_GOAL_TOOL_NAMES);

/**
 * 这个工具是不是 **DSH 原生目标工具**（宿主自带的那些）。
 *
 * ★ 判据 = **精确匹配**宿主原生目标工具名（**不猜前缀、不猜命名空间**）：
 *   猜名字会把第三方工具误认成原生的（那正是这次要修的病）；
 *   命名空间形式（`<插件名>__update_goal`）**不算**原生 —— 那是别的插件的工具。
 *
 * @param {unknown} tool 工具名。
 * @returns {boolean}
 */
export function isNativeGoalTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    return NATIVE_GOAL_TOOL_NAME_SET.has(name);
}

/**
 * 原生 `update_goal` 这一次调用**是不是真在改目标文本**（O2）。
 *
 * ★ 原生目标工具的形状（★ **以宿主真实实现为准**，不是照着旧注释抄的）：
 *   `{ goal_id, revision, action, objective?, max_goal_rounds?, blocked_reason? }`
 *   其中 `action ∈ edit | pause | resume | complete | blocked`。
 *   （宿主原文：`update_goal(goal_id, revision, action, objective?, max_goal_rounds?, blocked_reason?)`，
 *     `objective` / `max_goal_rounds` **只在 `edit` 时生效**，其它 action 一律忽略。）
 *   ★★ **宿主没有 `status` 这个参数** —— 2026-11-15 复核查出本文件旧注释把它写错了，
 *     害得闸去拦一个宿主压根不接受的键（真「宣布完成」路径反而放行）。已按宿主形状更正。
 *   只改状态（`action` 是 pause / resume / blocked）**不改目标** → 不该被当「改目标」拦；
 *   带了 `objective` → **真的在改目标** → 必须走 `goal_lifecycle(action:"amend")` 那套流程，
 *   否则模型就能绕过闸去改目标（这正是 O2 指的漏洞）。
 *   ★★★ t173/K8：旧注释写「必须走 goal_route（只追加）」—— 那个工具已删除，改成现行入口。
 *
 * ★ ★ 这把尺子**只管参数**，不管工具是谁 ——
 *   所以它**必须**配合 {@link isNativeGoalTool}（工具身份）一起用：
 *   单独拿它判「是不是在改目标」，就会把任何带 goal 参数的第三方工具误判成改目标。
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
 * 本插件（目标契约插件）自己注册给模型侧的工具名 ——
 * **「这个工具属于哪个插件」的判定依据**（2026-11-13 t1 真机死锁）。
 *
 * ★★★ 为什么要有这张表（真机死锁，用户已确认是设计问题不是模型问题）：
 *   「没有契约就不许改东西」与「原生工具带 objective = 绕过契约改目标」这两条闸，
 *   以前**只看参数**（有没有 objective），**完全不看工具是谁** ——
 *   于是 `goal_lifecycle({ objective: '…' })`（**声明契约的唯一入口**）被自己的闸拦下：
 *   「当前会话还没有目标契约，代理却要用原生工具写入 objective」——
 *   **契约永远建不起来**（真机数据：934 个会话里只有 112 个有契约）。
 *
 * ★ 判据是「**这个工具属于哪个插件**」，不是「名字长得像不像」：
 *   ① **精确匹配**本插件自己注册的工具名（= tools.js 的 `GOAL_TOOL_NAMES`；
 *      用例逐条对账，两边漂移当场变红）；
 *   ② 宿主若把本插件的工具挂进命名空间（`<插件名>__<工具名>`），**也认作自己人**
 *      —— 前缀猜测法（`startsWith('goal_')`）在这里会漏，也会误认别人的工具。
 *
 * ★ 这张表**只豁免契约闸的两条**（没有契约 / 原生工具改目标）：
 *   **危险类不受它影响** —— 放行名单解决的是「管理契约的工具不该被契约闸拦」，
 *   不解决「拿它去做危险的事」。
 *
 * @type {readonly string[]}
 */
export const OWN_TOOL_NAMES = Object.freeze([
    // ★★★ v5（0.5.0）/ P3-1：**4 个对外工具**（真机只注册这一份；施工总纲 §4）。
    //   ★ 必须与 GOAL_TOOL_NAMES **一一对应**：test/rules.test.mjs 的名单漂移断言要求
    //     这张表与本插件实际注册的工具一一对应，少一行当场变红。
    'goal_lifecycle',
    'goal_milestone',
    'goal_note',
    'goal_ask',
]);

/**
 * 本插件的包名（宿主挂命名空间时按它归一）。
 * @type {string}
 */
export const OWN_PLUGIN_NAME = 'dsh-goal-contract';

const OWN_TOOL_NAME_SET = new Set(OWN_TOOL_NAMES);

/**
 * 把插件名 / 命名空间归一成「下划线形式」（`dsh-goal-contract` → `dsh_goal_contract`）。
 *
 * @param {unknown} name
 * @returns {string}
 */
function normalizePluginNamespace(name) {
    return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

/**
 * 本插件**可能**出现的命名空间形式（宿主挂载方式不同，前缀就不同）。
 * @type {ReadonlySet<string>}
 */
const OWN_PLUGIN_NAMESPACES = new Set([
    normalizePluginNamespace(OWN_PLUGIN_NAME),
]);

/**
 * 这个工具是不是**本插件自己的**（= 管理契约的那些工具）。
 *
 * ★ 认「属于哪个插件」，不认「名字像不像」：
 *   ① 精确命中本插件注册的工具名（{@link OWN_TOOL_NAMES}）；
 *   ② 命中「本插件命名空间 + 本插件工具名」的挂载形式（`dsh_goal_contract__goal_lifecycle`）。
 *
 * @param {unknown} tool 工具名。
 * @returns {boolean}
 */
export function isOwnTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    if (OWN_TOOL_NAME_SET.has(name)) return true;
    // 命名空间形式：`<命名空间>__<工具名>`（按**最后**一段 `__` 切，插件名里允许含分隔符）。
    const cut = name.lastIndexOf('__');
    if (cut <= 0) return false;
    const namespace = name.slice(0, cut);
    const tail = name.slice(cut + 2);
    if (!OWN_TOOL_NAME_SET.has(tail)) return false;
    return OWN_PLUGIN_NAMESPACES.has(normalizePluginNamespace(namespace));
}

/**
 * 常驻拦「原生 `update_goal` 改目标」的**拒绝文案**（2026-11-13 t1）。
 *
 * ★ 用户拍板的口径：「目标插件要替换掉 DSH 原生目标工具，原生只保留**展示与推动**」。
 *   既然原生目标工具不再负责「目标本身」，模型拿它改目标就是在绕过目标契约。
 * ★ 病根（真机事故）：以前这条判定只挂在「路由闸已 arm」那条路上 ——
 *   平时（没有待处理路由）一路放行。真机上有个会话把 DSH 原生目标改到第 5 版，
 *   而插件账本里那个会话的契约类条目 = 0（真假两个账本都查过）——
 *   **原生目标被改了，目标契约账本里一条都没有**。
 * ★ 两句文案的**唯一区别**是「该指向哪个工具」：
 *   有契约 → `goal_amend`（修订本会话的目标契约）；没有契约 → `goal_lifecycle`（先声明目标）。
 */
export const NATIVE_GOAL_AMEND_DENY_TEXT = '原生目标工具只负责展示与推动，不能改目标本身：'
    + '这次调用带了 objective，等于绕过目标契约偷偷改目标。'
    + '请改用 goal_lifecycle（action:"amend"，修订本会话的目标契约）。';

/** 同上，但这个会话**还没有目标契约** —— 出口是 `goal_lifecycle`（先声明目标）。 */
export const NATIVE_GOAL_DECLARE_DENY_TEXT = '原生目标工具只负责展示与推动，不能改目标本身：'
    + '这次调用带了 objective，等于绕过目标契约偷偷改目标。'
    + '本会话还没有目标契约，请改用 goal_lifecycle（action:"declare"）（声明这次要交付什么）。';

/**
 * 这次拒绝该指向哪个工具？
 *
 * @param {boolean} hasContract 这个会话有没有目标契约。
 * @returns {string} 中文拒绝文案（**成句**，说清为什么，不许只给工具名）。
 */
export function nativeGoalObjectiveDenyText(hasContract) {
    return hasContract ? NATIVE_GOAL_AMEND_DENY_TEXT : NATIVE_GOAL_DECLARE_DENY_TEXT;
}

/**
 * 原生 `update_goal` 是不是在**宣布完成**（2026-11-15 task-37）。
 *
 * ★ 为什么必须由**人**来判「做完没做完」：模型说「做完了」时，它只是**自己觉得**做完了；
 *   验收没过、还有尾巴、用户还想再加一件事 —— 模型都不知道。一旦它能自己按「完成」，
 *   横幅消失 + 自动续跑停 → **没做完的活就没人推进了**。所以「宣布完成」这件事只归用户。
 *
 * ★ 与 `nativeGoalRewritesObjective` 的区别（**别把两条合成一条**）：
 *   - `nativeGoalRewritesObjective` 判的是**改内容**（改目标文本本身）→ 拦，理由是「不许偷偷改目标」；
 *   - 本函数判的是**改状态**（把状态改成 complete）→ 也拦，理由是「不许自己宣布收尾」；
 *   - 只改 `pause` / `resume` / `blocked` → **不拦**（用户要能暂停；顺手把暂停也拦了就没人能暂停了）。
 *
 * ★★ **认两个键**（2026-11-15 task-37 复核打回后改的）：
 *   - `action` —— **宿主真实的参数**：`update_goal(goal_id, revision, action, objective?, max_goal_rounds?, blocked_reason?)`，
 *     `action ∈ edit | pause | resume | complete | blocked`。模型真要「宣布完成」时发的是 `action:'complete'`，
 *     **第一版只认 `status` ⇒ 拦的键宿主压根不接受，真路径反而放行**（已修）。
 *   - `status` —— 历史键名（宿主并不认），**一并认**：万一宿主将来补上这个键，顺手就挡住了。
 *   两个键各自 trim + 小写后等于 'complete' 才算「宣布完成」；任一命中即 true。
 *
 * @param {any} args 原生工具调用的参数对象。
 * @returns {boolean} 只有 `action` 或 `status` 归一化（trim + 小写）后等于 'complete' 才返回 true。
 */
export function nativeGoalSetsComplete(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
    for (const key of ['action', 'status']) {
        const value = args[key];
        if (typeof value !== 'string') continue;
        if (value.trim().toLowerCase() === 'complete') return true;
    }
    return false;
}

/**
 * ★★★ 0.5.3（第二块）：**用户对「完成这个目标」的答复**怎么判（approve / reject / 不知道）。
 *
 * ★ 为什么要判：0.5.3 起「模型调 complete」只算**申请完成** ⇒ 真正完成要**用户点头**。
 *   而「用户点头」在真机上是**一句人话**（「完成了」「可以了」）或一句「还没完」——
 *   宿主只把「用户这一轮说了什么」交给插件，别的都不给。
 *   ⇒ 这里给一个**确定性**的判据（纯函数，不调模型）：先看「否定词」，再看「肯定词」。
 *
 * ★ 口径（**否定优先**）：
 *   ① 命中**否定词** ⇒ `reject`（用户说还没完 ⇒ 目标继续进行中，自动续跑恢复）；
 *   ② 否则命中**肯定词** ⇒ `approve`（用户确认完成）；
 *   ③ 都没有 ⇒ `''`（**不知道** —— 不许当批准，也不当拒绝：还挂着，等用户再说一句）。
 *
 * ★ 为什么否定优先：**判错的方向不一样**。
 *   - 判成 approve 而实际没这回事 ⇒ 目标在用户没点头时就关了（失败当成功，最坏）；
 *   - 判成 reject 而实际他同意了 ⇒ 目标还开着，用户再说一句就过（顶多多一轮，不丢东西）。
 *   ⇒ 宁可多问一句，不许自作主张。
 *
 * @param {string} spoken 用户这一轮的原话。
 * @returns {'approve'|'reject'|''}
 */
export function completionConfirmationVerdict(spoken) {
    const text = String(spoken ?? '').trim().toLowerCase();
    if (text === '') return '';
    // ① 否定词优先（用户说「还没完」「等等」「还有 X」…）。
    for (const marker of COMPLETION_REJECT_MARKERS) {
        if (text.includes(marker)) return 'reject';
    }
    // ② 肯定词（用户说「完成了」「可以了」「收工吧」…）。
    for (const marker of COMPLETION_APPROVE_MARKERS) {
        if (text.includes(marker)) return 'approve';
    }
    return '';
}

/**
 * 「用户说还没完」的那些说法（**否定优先**，见 {@link completionConfirmationVerdict}）。
 *
 * ★ 为什么是这些词：它们是用户拒绝收尾时**最常说的几种**（先做别的 / 还有活 / 等等）。
 *   命中最常见的后果只是「多问一句」，不丢东西。
 */
export const COMPLETION_REJECT_MARKERS = Object.freeze([
    '还没完',
    '没完',
    '还没',
    '未完',
    '差一点',
    '等等',
    '先别',
    '别急',
    '不急',
    '先做',
    '继续',
    '接着',
    '还有',
    '不要',
    '不用',
    '不对',
    '不是',
    '暂停',
    '停一下',
    '有问题',
    '再改',
    '再看看',
    '再想想',
]);

/**
 * 「用户确认完成」的那些说法（见 {@link completionConfirmationVerdict}）。
 *
 * ★ 只收**明确指向「收尾」的整句**（不是单个字）：
 *   单字（「行」「好」「过」）在闲话里撞上的概率太高 ⇒ 宁可漏判（多问一句），不许误判。
 */
export const COMPLETION_APPROVE_MARKERS = Object.freeze([
    '完成了',
    '做完了',
    '完成吧',
    '可以完成',
    '完成目标',
    '可以了',
    '可以收尾',
    '收尾吧',
    '收工了',
    '收工吧',
    '结束吧',
    '结束了',
    '通过了',
    '没问题了',
    '确认完成',
    '没有别的了',
    '没有别的',
    '就这样吧',
    '结案了',
    'done',
    'finish it',
    'ship it',
]);

/**
 * 拒绝「原生 `update_goal(status:'complete')`」的**拒绝文案**（2026-11-15 task-37）。
 *
 * ★ 跟 `nativeGoalObjectiveDenyText` 那两句**不是一回事**：那两句治「偷偷改目标」，
 *   这句治「自己宣布完成」。所以文案也要分开写，不能复用。
 *
 * ★ 文案按 `docs/model-guidance-first.md` 第 2 节六条手法写：
 *   ① 原则（谁说了算）→ ② 现在该做什么（三种情形，每种都给得出下一步）
 *   → ③ 后果（标成完成之后会发生什么）→ ④ 不写威胁句式
 *   （闸一拆规矩就没人读了，文案要**教**模型怎么做，不是吓它）。
 */
export const NATIVE_GOAL_COMPLETE_DENY_TEXT = '目标是否完成由用户判断，模型不能自己宣布收尾。'
    + '还有活没干完：先用 goal_milestone(action="add") 把没做完的事加进目标，再继续做 —— '
    + '你脑子里那些『还没做的几件事』要先落进目标或 goal_note（action:"add"），不能只写在汇报正文里 —— 系统看不见正文。'
    + '里程碑都做完了：在汇报里直接问用户「还有没有什么要补充的？还有没有什么问题？」，'
    + '拿到「没有 / 通过 / 可以」这类肯定答复才算完成。'
    // ★★★ t181：这里原来写的是「让用户在面板上点完成」—— **面板没有那个按钮**（0.5.0 面板 28 个按钮里
    //   批准类 0 个），接口里也没有「完成」这个操作 ⇒ 那句话把模型领到一条死路上。
    //   改成**真实可行的路径**：拿到用户肯定答复后，直接调本插件的收尾工具，把用户那句原话写进 reason。
    + '已经拿到肯定答复：直接用 goal_lifecycle（action:"complete"）写清 reason（把用户那句肯定答复的原话写进去），不要用原生 update_goal。'
    + '标成完成后横幅会消失、自动续跑会停，没做完的事就没人推进了。';

/**
 * 同上，但这个会话**还没有目标契约** —— 先声明目标，才谈得上完成。
 */
export const NATIVE_GOAL_COMPLETE_NO_CONTRACT_TEXT = '这个会话还没有目标契约：先 goal_lifecycle（action:"declare"）声明这次要交付什么。';

/**
 * 这次拒绝该给哪段文案？
 *
 * @param {boolean} hasContract 这个会话有没有目标契约。
 * @returns {string} 中文拒绝文案（**成句**，说清谁说了算 + 现在该做什么 + 后果）。
 */
export function nativeGoalCompleteDenyText(hasContract) {
    return hasContract
        ? NATIVE_GOAL_COMPLETE_DENY_TEXT
        : NATIVE_GOAL_COMPLETE_NO_CONTRACT_TEXT + NATIVE_GOAL_COMPLETE_DENY_TEXT;
}

/**
 * 这个工具是不是「**用户明确要求的派活**」（建团队 / 建任务 / 加成员）？
 *
 * ★★★ 2026-11-12 真机事故（用户原话：「正常的工作被路由闸拦截了也是 bug 吧？」）：
 *   用户在一次对话里被路由闸拦了 **4 次**，其中一次拦的是他**明确要求**的
 *   「建团队派活」—— 那不是「偷偷改世界」，那是**用户点名要干的活**。
 *   闸把它拦了 = 把用户锁死（模型既不能干活、又要先处理那句话，用户两头等）。
 *
 * ★ 口径（**认形状，不认名字** —— 上架通用性硬要求）：
 *   - `…_create_task` / `…_add_member` —— 「派活的第一步」（建一条任务、加一个人）；
 *   - `…_create` 且前缀说的是 team / group —— 「建一个团队/小组」；
 *   - 其余派活工具（改任务状态、删成员…）**照拦** ——
 *     宁可漏拦这一条，也不许把闸整个拆了。
 *   ★ 为什么不写具体前缀：换个生态就废了（那正是本仓「上架零耦合」那条硬要求）。
 *
 * @param {string} tool 工具名。
 * @returns {boolean}
 */
export function isUserRequestedDispatchTool(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    if (/_(create|add)_(task|member)$/.test(name)) return true;
    if (/(^|_)(team|group)s?_create$/.test(name)) return true;
    return false;
}

/**
 * 「只读命令」的**命令头**白名单（PowerShell cmdlet 与 POSIX 命令都收）。
 *
 * ★ 为什么要有这张表（2026-11-12 真机事故）：
 *   路由闸以前**只看工具名** → `pwsh` 一律算「会改东西」→ 连
 *   `Get-ChildItem` / `Select-String` / `git status` 这类**纯只读**命令都被拦。
 *   用户要的是「正常的工作别被拦」，不是「把闸拆了」——
 *   所以这里只放**明确只读**的命令头，其余照旧按「有副作用」处理。
 *
 * @type {Set<string>}
 */
const READ_ONLY_COMMAND_HEADS = new Set([
    // PowerShell：读文件 / 查属性 / 管道筛选 / 测试存在性。
    'get-childitem', 'get-content', 'get-item', 'get-itemproperty', 'get-location',
    'get-date', 'get-command', 'get-help', 'get-alias', 'get-process', 'get-filehash',
    'get-member', 'get-module', 'get-service', 'get-error', 'get-winevent',
    'get-computerinfo', 'get-ciminstance', 'get-psdrive', 'get-volume',
    'select-string', 'select-object', 'where-object', 'measure-object', 'sort-object',
    'group-object', 'compare-object', 'format-list', 'format-table', 'format-wide',
    'test-path', 'resolve-path', 'import-csv', 'convertfrom-json', 'convertfrom-csv',
    'write-host', 'write-output', 'write-verbose',
    // POSIX：看文件 / 搜内容 / 看状态。
    'ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg',
    'ag', 'find', 'fd', 'file', 'stat', 'du', 'df', 'ps', 'pwd',
    'cd', 'which', 'where', 'whoami', 'id', 'date', 'diff', 'cmp', 'sort', 'uniq',
    'cut', 'awk', 'jq', 'tree', 'printenv', 'nl', 'basename', 'dirname',
    'realpath', 'readlink', 'sleep', 'true', 'false',
    // ★ **不收** echo / printf：它们最常见的用法就是拼进重定向（`echo x > file`）。
    //   重定向那条判据能兜住，但这里**保守一点**：少放行一条只读命令的代价，
    //   远小于多放行一条写盘命令的代价（宁可漏拦，不许锁死反过来也不成立 ——
    //   这里是「宁可多拦一条只读」，因为写盘才是真事故）。
]);

/**
 * `git` 的**只读子命令**（其余一律算有副作用：commit / push / add / reset …）。
 * @type {Set<string>}
 */
const READ_ONLY_GIT_SUBCOMMANDS = new Set([
    'status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'describe',
    'blame', 'shortlog', 'reflog', 'cat-file', 'grep', 'whatchanged', 'name-rev',
    'count-objects', 'for-each-ref', 'show-ref', 'symbolic-ref', 'var', 'help',
    'version', 'diff-tree', 'diff-index', 'verify-commit', 'check-ignore', 'merge-base',
]);

/**
 * ★★ t5（R1）：**写盘选项** `--output`（`=` 与空格两种写法都要认）。
 *
 * ★ 为什么对**所有** git 子命令统一排除：
 *   `git diff --output=out.txt` / `git log --output=out.txt` / `git archive --output=x` …
 *   都是**把结果写进文件** —— 以前只按子命令名单放行，`--output` 是个**漏网的口子**。
 *
 * @type {RegExp}
 */
const OUTPUT_OPTION = /--output(?:=|\s|$)/i;

/**
 * ★★ t5（R1）：明确会**写盘 / 写仓库**的 git 子命令。
 *
 * ★ 大部分本来就不在只读名单里（默认就是拦），这里**写出来**是为了：
 *   ① 以后有人把它们加进只读名单时，这里还能拦住；
 *   ② 让「archive / format-patch 的 -o」这类写法有据可查。
 *
 * @type {Set<string>}
 */
const GIT_WRITE_SUBCOMMANDS = new Set([
    'archive', 'format-patch', 'bundle', 'am', 'apply', 'cherry-pick', 'revert',
    'replace', 'notes', 'gc', 'prune', 'pack-objects', 'update-ref', 'write-tree',
    'commit-tree', 'hash-object', 'mktree', 'verify-pack',
]);

/**
 * ★★ t5（R1）：`git reflog` 里**改 reflog** 的子用法（expire / delete …）。
 * @type {Set<string>}
 */
const GIT_REFLOG_WRITE_SUBS = new Set(['expire', 'delete', 'write']);

/**
 * ★★ t5（R2）：**带可执行脚本块**的只读命令。
 *
 * ★ `Where-Object { … }` / `Select-Object { … }` 的花括号里是**任意 PowerShell 表达式**
 *   （能调 .NET、能写文件）→ 见到 `{` / `}` 就按「有副作用」处理。
 *   ★ 同类的 `ForEach-Object` 之类**本来就不在只读名单里**（默认拦）。
 *
 * @type {Set<string>}
 */
const SCRIPTABLE_READ_ONLY_HEADS = new Set(['where-object', 'select-object']);

/**
 * ★★ t5（R2）：`-f <脚本文件>`（sed / awk）—— **脚本内容看不见**。
 *
 * ★ 与既有口径一致：`node script.js` 不认（脚本内容看不见 → 不放行）。
 * @type {RegExp}
 */
const SCRIPT_FILE_OPTION = /(?:\s-f(?:\s|\S|$))|(?:\s--file(?:=|\s|$))/;

/**
 * 命令串里**明确会改东西**的标记（命中就判「有副作用」，不再逐段分析）。
 *
 * ★ 为什么要「先扫一遍标记」：命令可以任意拼接（`x && y`、`a; b`、管道 …），
 *   逐段判定防不住「前半段只读、后半段写盘」这种组合。
 *
 * @type {RegExp}
 */
const MUTATING_COMMAND_MARKER = new RegExp([
    // POSIX 写类。
    '\\brm\\s+-', '\\brmdir\\b', '\\bdel\\b', '\\bmv\\b', '\\bcp\\b', '\\btouch\\b',
    '\\bchmod\\b', '\\bchown\\b', '\\bmkdir\\b', '\\bdd\\b', '\\btee\\b', '\\btruncate\\b',
    '\\bsed\\s+-i\\b',
    // 包管理 / 发布。
    '\\bnpm\\s+(publish|install|i|uninstall|add|remove|update|ci)\\b',
    '\\bpnpm\\s+(add|remove|install|publish|update)\\b',
    '\\byarn\\s+(add|remove|install|publish)\\b',
    '\\bpip\\s+install\\b',
    // git 写类。
    '\\bgit\\s+(commit|push|add|rm|mv|reset|checkout|switch|restore|clean|merge|rebase|cherry-pick|revert|apply|am|clone|init|pull|fetch|gc|prune|filter-branch|update-index|notes\\s+add|stage|unstage)\\b',
    // PowerShell 写类。
    '\\bRemove-Item\\b', '\\bSet-Content\\b', '\\bAdd-Content\\b', '\\bOut-File\\b',
    '\\bNew-Item\\b', '\\bMove-Item\\b', '\\bCopy-Item\\b', '\\bRename-Item\\b',
    '\\bClear-Content\\b', '\\bExport-Csv\\b', '\\bExport-Clixml\\b', '\\bTee-Object\\b',
    '\\bSet-ItemProperty\\b', '\\bNew-ItemProperty\\b', '\\bStart-Process\\b',
    '\\bStop-Process\\b', '\\bInstall-[A-Za-z]+\\b', '\\bUninstall-[A-Za-z]+\\b',
    '\\bInvoke-WebRequest\\b', '\\bInvoke-RestMethod\\b', '\\bStart-BitsTransfer\\b',
].join('|'), 'i');

/**
 * 内联代码（`node -e` / `python -c`）里的**写/执行**标记。
 *
 * ★ t3 补齐（复核意见）：以前漏了「**打开文件写盘**」这一整类 ——
 *   `open(path, 'w')` / `openSync(path, 'a')` / `os.open(...)` / `io.open(...)`
 *   / Python 的 `open(...).write(...)` / `write_text` / `write_bytes` ……
 *   这些**名字里根本没有 "writeFile"**，旧表全漏过去 → 一条
 *   `node -e "open('a.txt','w')"` 就能把闸绕过去。
 *
 * @type {RegExp}
 */
const INLINE_WRITE_MARKER = new RegExp([
    'writeFile', 'appendFile', 'createWriteStream', 'unlink', 'rmSync', 'rmdir',
    'mkdir', 'rename', 'copyFile', 'chmod', 'chown', 'symlink', 'truncate',
    'spawnSync', 'execSync', 'child_process', 'fs\\.rm', 'os\\.remove', 'os\\.rename',
    'os\\.makedirs', 'shutil\\.rmtree', 'shutil\\.move', 'shutil\\.copy', 'subprocess\\.',
    'requests\\.(post|put|delete|patch)', 'urlopen', 'https?\\.request',
    // ↓ t3 新增：打开文件写盘（**含 'w' / 'a' 打开模式** —— 模式出现在参数里，
    //   所以这里连「打开」本身一起禁掉，不去猜模式）。
    'openSync', '(?<![A-Za-z0-9_])open\\s*\\(', 'os\\.open', 'io\\.open',
    'write_text', 'write_bytes', 'writeFileSync', 'appendFileSync',
    'os\\.write', 'fs\\.write', '\\.write\\s*\\(',
].join('|'), 'i');

/**
 * 内联代码里**明确的只读 API**（白名单口径：只有命中这些才放行）。
 *
 * ★ t3 改成白名单口径的理由：黑名单永远追不上新写法（`open()`、`write_text`…），
 *   而「只读」是可以**正面列举**的：读文件、读目录、打日志、打印。
 *   ★ 命中白名单**还不够** —— 还要**不命中** {@link INLINE_WRITE_MARKER}。
 *
 * @type {RegExp}
 */
const READ_ONLY_INLINE_API = new RegExp([
    '\\breadFileSync\\b', '\\breadFile\\b', '\\breaddirSync\\b', '\\breaddir\\b',
    '\\bconsole\\.(log|info|warn|error|debug)\\b',
    '\\bprint\\s*\\(', '\\bos\\.listdir\\b', '\\bos\\.readdir\\b',
    '\\bglobSync\\b', '\\bglob\\s*\\(',
].join('|'), 'i');

/**
 * `sed` 的 **`w` 命令**（把匹配结果写进文件 —— `sed 's/a/b/w out.txt' f`）。
 * @type {RegExp}
 */
const SED_WRITE_COMMAND = /['"][^'"]*\bw\b\s*\S/i;

/**
 * 命令串里有没有**写文件的重定向**（`>` / `>>`）。
 *
 * ★ 要点：`2>&1` / `>&1` / `>$null` 是**流重定向**（不写文件），不能算「改东西」；
 *   `->` / `=>` / `>=` 也不是重定向。
 *
 * @param {string} text 命令串。
 * @returns {boolean}
 */
function hasFileRedirect(text) {
    const cleaned = String(text ?? '')
        .replace(/\d?\s*>&(?:\d|\$null)/gi, ' ')
        .replace(/>\s*\$null/gi, ' ')
        .replace(/->|=>|>=/g, ' ');
    return /(^|[^<>])>{1,2}([^=&]|$)/.test(cleaned);
}

/**
 * 一条命令片段是不是**只读**。
 *
 * @param {string} segment 一条片段（已按 `;` / `&&` / `||` / 换行切开）。
 * @returns {boolean}
 */
function isReadOnlyCommandSegment(segment) {
    const text = String(segment ?? '').trim();
    if (text === '') return true;
    const tokens = text.split(/\s+/);
    // 跳过前导的环境变量赋值（`FOO=bar cmd`）。
    let head = '';
    for (const token of tokens) {
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
        head = token;
        break;
    }
    if (head === '') return false;
    // ★★ 2026-11-14：命令头会被 PowerShell 语法**包一层壳**，以前直接用整个 token 去比白名单，
    //   于是明明名单里有这个命令，还是判成「有副作用」：
    //     ① 子表达式：`(Get-Content a.json -Raw).Length` → 头变成 `(Get-Content`
    //     ② 属性访问：`… | ConvertFrom-Json).description` → 头变成 `ConvertFrom-Json).description`
    //     ③ 数组 / 调用：`@(Get-ChildItem).Count`、`& 'x.exe'`
    //   → 白名单里 `get-content` / `convertfrom-json` 一直都在，只是永远比不中。
    //
    //   ★ 这里**只剥壳，不参与任何放行判断**：剥出来的仍然是同一个词，白名单一个成员都没放宽。
    //     `(Remove-Item x)` 剥出来还是 `remove-item` → 照旧拦；`& 'C:\x.exe'` 剥不出词 → 照旧拦。
    //   ★ 先剥路径、再剥前导符号（顺序不能反：`C:\bin\Get-Content` 要先丢掉路径才能认出 get-content）。
    const lexical = head.replace(/^.*[\\/]/, '');
    const word = lexical.match(/^[^A-Za-z]*([A-Za-z_][A-Za-z0-9_-]*)/);
    const base = word ? word[1].toLowerCase() : '';
    if (base === 'git') return isReadOnlyGitCommand(text);
    if (base === 'node' || base === 'python' || base === 'python3' || base === 'py') {
        return isReadOnlyInlineCode(text);
    }
    if (base === 'npm') return /^(npm\s+(view|ls|list|outdated|ping|help|root|whoami)\b|npm$)/i.test(text);
    if (base === 'pnpm' || base === 'yarn') {
        return /^(pnpm|yarn)\s+(list|ls|outdated|info|why)\b/i.test(text);
    }
    // ★ t3：`sed` 的 **`w` 命令**也会写盘（`sed 's/a/b/w out.txt' f` → 写出 out.txt）。
    // ★ t5（R2）：`-f <脚本文件>` → **脚本内容看不见** → 与 `node script.js` 同一口径，判有副作用。
    if (base === 'sed') {
        return !/\s-i(\s|$)/.test(text) && !SED_WRITE_COMMAND.test(text) && !SCRIPT_FILE_OPTION.test(text);
    }
    // ★ t5（R2）：`awk -f <脚本文件>` → 脚本内容看不见 → 判有副作用。
    if (base === 'awk') return !SCRIPT_FILE_OPTION.test(text);
    // ★ t3：`find` 的 **`-fprint` / `-fprintf` / `-fls`** 会把结果写进文件。
    if (base === 'find') {
        return !/-(delete|exec|execdir|ok|okdir|fprintf|fprint|fls)\b/.test(text);
    }
    // ★ t3：`sort -o` 写文件（**`-o` 可以紧贴参数**：`-oout.txt` 也要认出来）。
    if (base === 'sort') {
        return !/\s-o(?:\S|\s)/.test(text) && !/\s--output(?:\s|$)/.test(text);
    }
    // ★ t3：`yq -i` 是**原地改写**（in-place）→ 写盘；不带 -i 的 yq 只输出到 stdout。
    if (base === 'yq') return !/\s-i(\s|$)/.test(text);
    if (base === 'tee') return false;
    // ★★ t5（R1）：通用只读头 `diff` 也要排除 `--output`（GNU diff 的 --output=FILE 会写文件）。
    if (base === 'diff') return !OUTPUT_OPTION.test(text);
    // ★★ t5（R2）：带**可执行脚本块**的只读命令（`Where-Object { … }` / `Select-Object { … }`）
    //   → 花括号里能跑任意表达式（甚至写文件）→ 一律按有副作用处理。
    if (SCRIPTABLE_READ_ONLY_HEADS.has(base) && /[{}]/.test(text)) return false;
    // ★★ t7：`env` **移出只读名单** —— 它会**执行后面的命令**
    //   （`env node -e "…writeFileSync…"` = 用改过的环境跑一条写盘命令）。
    //   ★ 根因：内联黑名单只对「段首就是 node/python」的段生效；段首是 `env` 时看不见后面那段。
    //   ★ 只放行**不执行任何命令**的纯环境查询（`env` / `env VAR=val` / `env PATH`）。
    if (base === 'env') return isPureEnvQuery(text);
    return READ_ONLY_COMMAND_HEADS.has(base);
}

/**
 * ★★ t7：`env` 是不是**纯环境查询**（不执行任何命令）。
 *
 * ★ `env <命令>` = 用改过的环境**执行那个命令** —— 段首是 `env` 时，
 *   内联黑名单看不见后面那段（`env node -e "…writeFileSync…"` 就能把闸绕过去）。
 *   ★ 只放行这三种形态：
 *     ① `env`（什么参数都没有）；
 *     ② `env VAR=val …`（只改环境变量，不执行命令）；
 *     ③ `env PATH`（环境变量名按惯例是**大写**）—— 小写的单词一律当成「要执行的命令」。
 *
 * @param {string} text 命令串。
 * @returns {boolean}
 */
function isPureEnvQuery(text) {
    const tokens = String(text ?? '').trim().split(/\s+/).slice(1);
    if (tokens.length === 0) return true;
    return tokens.every((token) => (
        // VAR=val 赋值。
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)
        // 环境变量名（惯例大写）；小写单词 = 要执行的命令 → 不放行。
        || /^[A-Z][A-Z0-9_]*$/.test(token)
    ));
}

/**
 * 一条 `git` 命令是不是**只读**。
 *
 * @param {string} text 命令串。
 * @returns {boolean}
 */
function isReadOnlyGitCommand(text) {
    const tokens = text.trim().split(/\s+/);
    if (tokens.length < 2) return false;
    const sub = tokens[1].toLowerCase();
    // ★★ t5（R1）：**所有** git 子命令统一排除写盘选项 `--output`
    //   （`--output=out.txt` 与 `--output out.txt` 两种写法都认）。
    if (OUTPUT_OPTION.test(text)) return false;
    // ★★ t5（R1）：明确会写盘 / 写仓库的子命令（archive / format-patch 的 -o 也在其中）。
    if (GIT_WRITE_SUBCOMMANDS.has(sub)) return false;
    if (READ_ONLY_GIT_SUBCOMMANDS.has(sub)) {
        // `git config` 也能写（`git config user.name x`）→ 只放行「读」的用法。
        if (sub === 'config') return /(--get|--list|-l\b|--get-all|--get-regexp)/.test(text);
        // ★★ t5（R1）：`git symbolic-ref <name> <ref>` = **改引用**（会动 HEAD）→ 拦；
        //   只带一个名字（`git symbolic-ref --short HEAD`）是读 → 放行。
        if (sub === 'symbolic-ref') {
            const positional = tokens.slice(2).filter((token) => !token.startsWith('-'));
            return positional.length < 2;
        }
        // ★★ t5（R1）：`git reflog expire / delete` = **改 reflog** → 拦；
        //   `git reflog` / `git reflog show` 是读 → 放行。
        if (sub === 'reflog') {
            const subSub = tokens.slice(2).find((token) => !token.startsWith('-'));
            if (subSub !== undefined && GIT_REFLOG_WRITE_SUBS.has(subSub.toLowerCase())) return false;
        }
        return true;
    }
    if (sub === 'branch') {
        return !/(\s-[dDmM]\b|--delete|--move|--copy|--edit|--set-upstream|--unset-upstream)/.test(text);
    }
    if (sub === 'tag') return !/(\s-[daAsf]\b|--delete|--annotate|--sign|--force)/.test(text);
    if (sub === 'remote') return /^(git\s+remote\s+(show|get-url)\b|git\s+remote\s+-v\b|git\s+remote$)/i.test(text);
    if (sub === 'stash') return /^(git\s+stash\s+(list|show)\b|git\s+stash$)/i.test(text);
    if (sub === 'worktree') return /^(git\s+worktree\s+list\b|git\s+worktree$)/i.test(text);
    if (sub === 'submodule') return /^(git\s+submodule\s+status\b|git\s+submodule$)/i.test(text);
    return false;
}

/**
 * 一条内联代码命令（`node -e "..."` / `python -c "..."`）是不是**只读**。
 *
 * ★ 口径（用户要求原文：「`node -e` 且不含写操作」→ 放行）：
 *   必须**带内联开关**（`-e` / `--eval` / `-c`），且代码里**不含**写/执行标记。
 *   `node script.js` 这种**不认**（脚本内容看不见 → 按「有副作用」处理）。
 *
 * @param {string} text 命令串。
 * @returns {boolean}
 */
function isReadOnlyInlineCode(text) {
    const match = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(node|python3?|py)\s+(?:-[A-Za-z-]+\s+)*(?:-e|--eval|-c)\s+([\s\S]+)$/i.exec(text.trim());
    if (!match) return false;
    const code = match[2];
    if (code.trim() === '') return false;
    // ① 黑名单：命中写/执行标记 → 不是只读。
    if (INLINE_WRITE_MARKER.test(code)) return false;
    // ② ★ t3 **白名单口径**：必须**命中明确的只读 API** 才放行
    //   （读文件 / 读目录 / 打日志 / 打印）。
    //   ★ 为什么不再只靠黑名单：黑名单追不上新写法（`open()` / `write_text` / `os.open`…），
    //     而「只读」可以正面列举 —— 认不出来就不放行（宁可多拦一条，也不给写盘留口子）。
    return READ_ONLY_INLINE_API.test(code);
}

/**
 * 这条命令是不是**纯只读**（不写任何东西、不送任何东西出去）。
 *
 * ★ 判据（宁可漏拦，也不许锁死）：
 *   ① 命中**写类标记** → 不是只读（`Remove-Item` / `git commit` / `npm publish` /
 *      写文件重定向 … 一律照拦）；
 *   ② 否则**逐段**判定：每一段都必须是白名单里的只读命令
 *      （`Get-ChildItem` / `Select-String` / `git status` / `node -e` 读文件 …）；
 *   ③ 认不出来 → **不是只读**（按「有副作用」处理 —— 这一层仍然拦，
 *      但白名单已经覆盖了真机上最常见的只读命令）。
 *
 * ★★★★ **已知边界（给未来的维护者看，别当成「这里已经穷尽了」）**：
 *   ① **按命令文本枚举只读，本身就不可能穷尽**。命令有别名、有脚本文件、
 *      有环境变量、有一百种绕过写法（`sh -c`、管道、here-doc、base64 …）。
 *      本文件是**枚举式防御**：每修一个已知绕过，就多补一条判据；
 *      它**不是**安全边界，也挡不住下一个绕过。
 *   ② **真正的解法是「默认拦截 + 显式放行」**：凡是认不出来的一律按有副作用处理
 *      （本函数第 ③ 条就是这个口径）—— 白名单只用来**减少误伤**，
 *      不用来证明「这条绝对安全」。
 *   ③ **本插件不是安全边界**：路由闸的职责是**逼模型三选一**（这句话挂不上哪条验收条 →
 *      追加 / 改目标 / 归队列），不是阻止写盘。真正的写盘管控在别处（工具层、
 *      沙箱、权限）。所以这里的判据只要**够用**（别锁死正常只读、别放行明显写盘）就够了。
 *
 * ★★★★ **已知实例（按「已知边界」放行，**故意没有**加规则）**：
 *   - `Get-ChildItem | Format-Table @{n='X';e={[IO.File]::WriteAllText('a','b')}}`
 *     —— `format-table` / `format-list` / `format-wide` / `sort-object` /
 *     `measure-object` / `group-object` / `compare-object` 这 7 个头**也能带脚本块**，
 *     但它们**没有**进 {@link SCRIPTABLE_READ_ONLY_HEADS}（只收了 where-object / select-object）
 *     → 这一类仍放行。
 *   - ★ **为什么不补**：枚举式防御追不完（每发现一个带脚本块的头就要补一条规则），
 *     而这里的目标只是「别放行明显写盘 + 别锁死正常只读」，不是「证明这条绝对安全」。
 *     真解法是**默认拦截 + 显式放行**（认不出来的按有副作用处理）。
 *
 * @param {string} command 命令串。
 * @returns {boolean}
 */
export function isReadOnlyShellCommand(command) {
    const text = String(command ?? '').trim();
    if (text === '') return false;
    if (MUTATING_COMMAND_MARKER.test(text)) return false;
    if (hasFileRedirect(text)) return false;
    const segments = text
        .split(/[;\r\n]+|\|\||&&|\|/g)
        .map((one) => one.trim())
        .filter((one) => one !== '');
    if (segments.length === 0) return false;
    return segments.every((one) => isReadOnlyCommandSegment(one));
}

/**
 * 从动作 / 参数里取这次的**命令文本**（认不出就是空串）。
 *
 * @param {any} action `actionFromExecution` 的结果。
 * @param {any} args 这次调用的参数。
 * @returns {string}
 */
export function commandTextOf(action, args = null) {
    const fromAction = String(action?.command ?? '').trim();
    if (fromAction !== '') return fromAction;
    let source = args;
    if (typeof source === 'string') {
        try {
            source = JSON.parse(source);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            source = null;
        }
    }
    if (!source || typeof source !== 'object') return '';
    for (const key of COMMAND_ARG_KEYS) {
        const value = source[key];
        if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    return '';
}

/**
 * 这个工具调用**要不要被路由闸拦下**？
 *
 * ★ 口径（宁可漏拦，不许锁死）：
 *   - 本插件自己的四个工具（`goal_lifecycle` / `goal_milestone` / `goal_note` / `goal_ask`）
 *     **永不拦**（它们是自救出口，拦了就是死锁）；
 *     ★★★ t173/K8：旧注释在这里写「goal_route 本身永不拦」—— 那个工具已删除，改成现行四工具。
 *   - **用户明确要求的派活**（建团队 / 建任务 / 加成员）→ 放行
 *     （见 {@link ROUTE_USER_DISPATCH_TOOL_NAMES}：那是用户点名要干的活，拦了就是锁死）；
 *   - 改账本的目标工具 → 拦（见 {@link ROUTE_LEDGER_TOOL_NAMES}）；
 *   - **桌面控制族**（`cua_driver_native__*` 等）→ 拦（R2：它们能点、能打字、能跑程序，
 *     原来不在判定表里 —— 是一条现成的绕过路：模型可以绕过闸直接操作桌面）；
 *   - 原生 `update_goal` → **按它是否真改目标判**（O2：只改 status 放行，
 *     带了 objective 就拦 —— 否则模型能用原生工具偷偷改目标）；
 *     ★ 工具身份用**唯一判定** {@link isNativeGoalTool}（与分类器第 ③ 条同一把尺子）。
 *   - **命令类工具 → 看命令内容**（2026-11-12 真机事故）：`pwsh` 能跑只读命令，
 *     以前一刀切按工具名判「有副作用」→ 把 `Get-ChildItem` / `git status` 全拦了。
 *     现在按 {@link isReadOnlyShellCommand} 判：**只读命令放行**，写类照拦；
 *   - 会改东西的动作（写文件 / 派活 / 改宿主状态）→ 拦；
 *   - **其余一律放行**（只读工具、认不出的工具）—— 未知工具默认放行是本仓的硬原则。
 *
 * @param {string} tool 工具名。
 * @param {any} [action] `actionFromExecution` 的结果（认不出时按工具名兜底）。
 * @param {any} [args] 这次调用的参数（判 update_goal / 命令内容都要用）。
 * @returns {boolean}
 */
export function isRouteBlockingTool(tool, action = null, args = null) {
    const name = String(tool ?? '').trim();
    if (name === '') return false;
    // ★★★ task-A-6：合并后的对外入口 `goal_contract` 身兼两职 ——
    //   ① 那**六个路由动作**（append / queue / skip / replace / reopen / add）就是
    //      路由闸的**出口** ⇒ 永远放行（拦了就是死锁：「有闸无出口」）；
    //   ② `amend` 是「改账本」的动作 ⇒ 照常按下面的名单拦（与老 goal_amend 同一口径）。
    //   ★ 判据只看**参数里的 action**（goal_contract 的动作是它自己的参数，
    //     不是宿主给的 action —— 宿主给的 action 描述的是「这次调用干了什么」）。
    // ★ 用户明确要求的派活 → 放行（不是「偷偷改世界」）。
    if (isUserRequestedDispatchTool(name)) return false;
    if (ROUTE_LEDGER_TOOL_NAMES.includes(name)) return true;
    // ★ R2：桌面控制族 —— 能点、能打字、能跑程序 → 一律算有副作用。
    if (ROUTE_DESKTOP_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
    // ★ 网络族 + 杀后台任务（能把话送出去 / 真会改世界）。
    if (ROUTE_SIDE_EFFECT_TOOL_PATTERN.test(name)) return true;
    // ★ O2：原生目标工具 —— 按「它是不是真在改目标」判，不当「计划类」无脑放行。
    //   ★ 工具身份走**唯一判定**（{@link isNativeGoalTool}，与分类器第 ③ 条同一把尺子）：
    //     先判「是不是原生目标工具」，再判参数有没有改目标文本。
    //     ★ 为什么不能只看参数：参数内容证明不了工具的性质 ——
    //       电脑控制的 `computer_control_goal` 参数正好叫 `goal`（含义是「桌面操作目标」），
    //       只看参数就会把它当成「原生工具在改目标」而误拦（2026-11-13 t1 真机事故）。
    if (isNativeGoalTool(name)) return nativeGoalRewritesObjective(args);
    // ★ 命令类：**看命令内容**（真机教训：按工具名一刀切把只读工作也拦了）。
    if (isCommandTool(name)) {
        const command = commandTextOf(action, args);
        if (command !== '' && isReadOnlyShellCommand(command)) return false;
        return true;
    }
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
 * 「**正文写了计划，就必须同步落里程碑**」的硬要求（提示词片段）。
 *
 * ★ 为什么要有（实测证据：2026-11-12 mini-hr 会话，截图）——
 *   模型在正文里写了「下一轮的开工顺序」表格，**里程碑却一条没动**：
 *   用户看到的看板还是旧进度（"正文写了计划，但里程碑纹丝不动"）。
 *   ★ 靠模型自觉**不管用**（真机账本：goal_accept 在 536 个会话里只被调 35 次），
 *     所以这条要**写进给它的提示词**里，而且**每次**都写。
 *
 * ★ 口径：**要么落、要么说清为什么不落** —— 不许默默跳过
 *   （默默跳过 = 看板与正文对不上 = 用户看到的进度是假的）。
 *
 * @type {string}
 */
export const MILESTONE_PLAN_SYNC_REQUIREMENT = [
    '★ **正文里写了「计划 / 开工顺序 / 下一步清单」，就必须同步把进度落到里程碑**',
    '  （用 goal_milestone（action:"accept"）勾上对应的那一条；一条都不勾 = 看板和正文对不上，用户看到的进度是假的）。',
    '  ★ 真的一条都落不了（计划还不确定 / 还没动手）：**在正文里写一句为什么不落** —— 不许默默跳过。',
].join('\n');

/**
 * 「需要用户拍板 → 用 goal_ask」的**每回合短唤起**（≤ 200 码点）。
 *
 * ★ 为什么要有它（T35，洞一只修了一半）：
 *   `goal_ask` 的**工具 description** 里原则 / 后果 / 三条判据 / 正反例四件都齐了（T33），
 *   但那只在**模型已经想起这个工具时**才读得到 ——
 *   「模型压根没想起 goal_ask 时，不会去读它的 description」
 *   （docs/model-guidance-first.md 第 3.1 节：决定「要不要用这个工具」的那条判据
 *     必须每回合在场；不在场就等于默认「不用」）。
 *   真机读数：那个空转 91 轮的会话从头到尾只调过 **1 次** goal_ask，
 *   其余几十次「需要用户点头」的场合，它都在**正文里干问**「选 A 还是 B」。
 *
 * ★ 口径（按 model-guidance-first.md 第 2 节六条手法写的）：
 *   - 手法 1（先讲原则，再提要求）：开头那句是**为什么**（用户可能不在场 ⇒ 正文提问等不到答复），
 *     后面才是**怎么做**（用 goal_ask，别在正文里干问）；
 *   - 手法 2（说清后果）：正文里干问 ⇒ 用户不在场时永远等不到答复，下一轮只会原样再问一遍；
 *   - 手法 6（判据细到可执行）：三条判据写死 —— ① 两个以上选项里选一个；
 *     ② 不可逆 / 对外的事；③ 方案要用户拍板才能开工；
 *   - 手法 3（白名单 + 黑名单成对）：末尾那句**例外**（答案必须立刻到手才能往下走的那种，
 *     直接在正文里问），免得模型过度触发 goal_ask；
 *   - 正例 / 反例与长规格留在 goal_ask 的**工具 description** 里（短唤起装不下，见第 3 节）。
 *
 * ★ 硬约束：≤ 200 码点（每回合都念，写长了每轮都烧 token）。
 *   自查：`[...GOAL_ASK_EVERY_TURN_REMINDER].length` = 158。
 *
 * ★★★ 2026-12-06（task-161，用户原话「最好了问了 2 轮我都没回答才说我不在场」）：
 *   这句话**原来每回合都念同一句**（真人回合也念）⇒ **用户明明在场，也被说「用户可能不在场」**。
 *   ⇒ 现在分成**两种措辞**，按「挂起的问题已经连续几轮没有等到用户回答」选：
 *     - 连续 ≥ {@link ABSENCE_WORDING_MIN_ROUNDS} 轮没回答 ⇒ 念这句（**允许**说「用户不在场」）；
 *     - 其余时候（0/1 轮、或本轮就是真人刚发话）⇒ 念 {@link GOAL_ASK_EVERY_TURN_REMINDER_PRESENT}
 *       （**不假设缺席**：只说「挂起来，问完可以继续做别的，用户回来再答」）。
 *   ★ **只改「什么时候用哪种措辞」**：判据 / 闸 / 检测器一个都没动，goal_ask 的挂起语义也没动。
 *   ★ 门槛与选择器都在本文件（单一真相）；计数由 src/index.js 的陪伴逻辑提供
 *     （`pendingAbsenceRoundsOf` —— 与 T43 陪伴逻辑用的是**同一个**计数）。
 *
 * ★★ **注入位置（接线在 src/index.js —— 本单写区只有 rules.js，只出文案 + 单一真相）**：
 *   ★★ v5（0.5.0）/ P3-3：这一段「每用户回合必念」的注入**已删**（§5.1 #5 / #6）——
 *     「检测器权限短唤起」（常量 `DETECTOR_TOGGLE_REMINDER`）与「goal_ask 每轮提醒」
 *     两个注入点都删了，判据改挂 `goal_ask` 工具的 description。
 *     ★ 本段文案函数**留着**（工具回执那一侧还要用），但**不再有注入点**。
 *   （下面这段是它当初的接线说明，保留作历史口径；现状见上面两行。）
 *   正合 model-guidance-first 第 3 节「每用户回合一次的注入」那一行。
 *   ★ 为什么**不能**挂「开工前提醒」那条通道：它有**空返回 + 指纹去重**契约
 *     （没欠账 / 没卡住 / 没承诺 ⇒ 一个字都不注入），普通回合模型根本看不到
 *     （本仓 t15 实测：挂上去打红 3 条既有用例，已回退；见 src/index.js 里 t14/t19 那段注释）。
 *   ★ 为什么**不能**只挂在工具 description 里：那正是第 3.1 节记下的那次失败
 *     （把「什么时候该用它」整条搬进某个工具的 description，注入只留一句唤起 ——
 *     结果那天各会话再没主动用过那个工具；模型压根没想用它时，不会去读它的 description）。
 *
 * @type {string}
 */
export const GOAL_ASK_EVERY_TURN_REMINDER = '★ 用户可能不在场，正文里的问题永远等不到答复，下一轮你只会原样再问一遍 —— 需要用户拍板就用 goal_ask，别在正文里干问：① 用户要在两个以上选项里选一个；② 要不要做不可逆或对外的事（删改数据 / 动生产 / 对外发送）；③ 方案要用户拍板才能开工。（答案必须立刻到手才能往下走的那种，直接在正文里问。）';

/**
 * ★★★ 「用户不在场」这句话的**门槛**（用户 2026-12-06 拍板）。
 *
 * ★ 用户原话：「我不在场的判断似乎不准确，最好了问了 2 轮我都没回答才说我不在场。」
 *   ⇒ 只有当挂起的问题**已经连续 2 轮没有等到用户回答**时，才允许说「用户不在场」；
 *     其余时候（0 轮 / 1 轮、或本轮就是真人刚发话）一律用**不假设缺席**的说法。
 *
 * ★ 为什么是 2 而不是 1：真人回合里模型也会看到这句短唤起 ⇒ 门槛太低就会出现
 *   「用户明明在场，也被提示『用户可能不在场』」（用户 2026-12-06 报的现象）。
 *
 * ★ 这个门槛被**两处**共用（所以住在单一真相这一侧）：
 *   ① 每回合短唤起选哪种措辞（{@link goalAskEveryTurnReminderFor}）；
 *   ② 待答清单注入的结尾两行（src/projection.js 的 `buildPendingAbsenceNotice`）。
 *
 * @type {number}
 */
export const ABSENCE_WORDING_MIN_ROUNDS = 2;

/**
 * 「需要用户拍板 → 用 goal_ask」的每回合短唤起 —— **不假设缺席**的那一版。
 *
 * ★ 什么时候用：**挂起的问题还没连续 {@link ABSENCE_WORDING_MIN_ROUNDS} 轮没人回**
 *   （含「本轮就是真人刚发话」）⇒ **不许**说「用户不在场」，只说「挂起来，问完可以继续做别的，
 *   用户回来再答」。
 *
 * ★ 为什么不是「用户可能不在场」：用户 2026-12-06 报的现象 —— 他明明在场，
 *   也被提示「用户可能不在场」（真人回合也念那一句）。⇒ 缺席是**断言**，不是默认假设；
 *   够不够格说，由 {@link ABSENCE_WORDING_MIN_ROUNDS} 这道门槛说了算。
 *
 * ★ 手法仍按 model-guidance-first.md 第 2 节六条：
 *   手法 2（说清后果）换成**收益**口径（挂起来 ⇒ 问完可以继续做别的，用户回来再答），
 *   手法 6（三条判据写死）与手法 3（末尾那句例外）**原样保留** ——
 *   变的只是「为什么」那半句，**判据一条没动**。
 *
 * ★ 硬约束：≤ 200 码点（每回合都念）。
 *
 * @type {string}
 */
export const GOAL_ASK_EVERY_TURN_REMINDER_PRESENT = '★ 需要用户拍板就用 goal_ask 挂起来，问完可以继续做别的，用户回来再答，别在正文里干问：① 用户要在两个以上选项里选一个；② 要不要做不可逆或对外的事（删改数据 / 动生产 / 对外发送）；③ 方案要用户拍板才能开工。（答案必须立刻到手才能往下走的那种，直接在正文里问。）';

/**
 * 选「每回合短唤起」念**哪一句**（**纯函数**，单一真相）。
 *
 * @param {number} absenceRounds 挂起的问题**已经连续几轮**没有等到用户回答（含本轮）。
 * @returns {string} 连续 ≥ {@link ABSENCE_WORDING_MIN_ROUNDS} 轮 ⇒ 念「用户不在场」那一版；
 *   否则念**不假设缺席**那一版。
 */
export function goalAskEveryTurnReminderFor(absenceRounds = 0) {
    const rounds = Number.isFinite(Number(absenceRounds)) ? Number(absenceRounds) : 0;
    return rounds >= ABSENCE_WORDING_MIN_ROUNDS
        ? GOAL_ASK_EVERY_TURN_REMINDER
        : GOAL_ASK_EVERY_TURN_REMINDER_PRESENT;
}

/**
 * 「计划 / 进度」抽取的**超时上限**（毫秒）。
 *
 * ★ 为什么要超时：抽取跑在 `agent/turn-stopping`（回合结束）里 ——
 *   模型卡住不能把回合结束拖住（那是**新**的卡死面）。
 * ★ 真机参考：Qwen3-8B 关思考 ≈ 827ms（实测）→ 8 秒是宽裕的。
 *
 * @type {number}
 */
export const PLAN_HINT_TIMEOUT_MS = 8000;

/**
 * 「计划 / 进度」**建议条目**在人话附注文件（`<stateDir>/plain-notes.json`）里的键前缀。
 *
 * ★ 为什么不写进账本：新增账本 kind / 改工具 schema 会把关联面从 13 处扩到 26 处；
 *   而「计划 / 进度」只是**给人看的参考**，**不是审计证据** → 复用已有的附注存储。
 *
 * @type {string}
 */
export const PLAN_HINT_NOTE_PREFIX = 'plan-hint:';

/**
 * 抽取「计划 / 进度」的**系统提示词**。
 *
 * ★ 口径：只抄原文里真有的内容，**不许自己编计划**；没有就两个字段都空
 *   （调用方按「没有计划内容」**静默跳过**，不写脏数据）。
 *
 * @type {string}
 */
export const PLAN_HINT_EXTRACT_SYSTEM = [
    '你是进度记录员。从模型最后一段输出里抽出「它接下来打算做什么 / 已经做到哪」。',
    '只输出一个 JSON 对象，形如 {"plan":"接下来要做的","progress":"已经做到哪"}；',
    '两个字段都没有就都写空串。',
    '★ 如果下面给了「方案工作项清单」，就**再输出一个 "drift" 字段**：',
    '  这一轮实际做的事跟清单里的任何一条都对不上（做了方案外的事）时，填**你本该做的那一条**的标题原样；对得上就填空串。',
    '  drift 只能是清单里某一条的标题原样，或空串；不许自己编、不许写别的。',
    '★ 只抄原文里真有的内容，不许自己编计划，不许加解释；除了这几个字段不许输出别的字段。',
].join('');

/**
 * 「方案漂移提示」在人话附注文件（`<stateDir>/plain-notes.json`）里的键前缀。
 *
 * ★ 键的形状：`plan-drift:<goalId>:<workItemId|标题>` ——
 *   带上 goalId ⇒ **同一会话**只提示一次（别的会话各提示各的）；
 *   带上 workItem ⇒ **同一工作项**只提示一次（换个工作项还能再提）。
 *   ★ 键存在 = 已经提示过 ⇒ 下一次直接跳过（去重口径只有这一份，落盘 ⇒ 重启也不丢）。
 *
 * @type {string}
 */
export const PLAN_HINT_DRIFT_NOTE_PREFIX = 'plan-drift:';

/**
 * 漂移提示的**正文上限**（字）。
 *
 * ★ 上限 80 字（施工总纲 §2.5）：提示是**给人看的提醒**，不是审计证据 ——
 *   写长了就变成「训话」，模型会开始忽略它。
 *
 * @type {number}
 */
export const PLAN_HINT_DRIFT_MAX = 80;

/**
 * 拼抽取用的 user 文本（模型最后一段输出 + 当前里程碑清单 [+ 方案工作项清单]）。
 *
 * ★ v5（P1-2）：**有方案**时把 `plan.workItems` 的标题一起喂进去 ——
 *   让**同一次**模型调用顺带输出 `drift`（零新增模型调用）。
 * ★ **没有方案**时提示词与从前**逐字节相同**（老会话一个字都不变）。
 *
 * @param {{text?: string, milestones?: string[], workItems?: string[]}} input
 * @returns {string}
 */
export function buildPlanHintPrompt({ text = '', milestones = [], workItems = [] } = {}) {
    const list = (Array.isArray(milestones) ? milestones : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    const items = (Array.isArray(workItems) ? workItems : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    const head = [
        '【模型最后一段输出】',
        String(text ?? '').trim() || '（空）',
        '',
        '【当前里程碑清单（只读，用来对齐措辞；**不许**勾选任何一条）】',
        list.length === 0
            ? '（当前目标没有里程碑）'
            : list.map((one, index) => `${index + 1}. ${one}`).join('\n'),
    ].join('\n');
    // ★ 没有方案（没有工作项）⇒ 提示词与从前**逐字节相同**（老会话一个字都不变）。
    if (items.length === 0) return head;
    return [
        head,
        '',
        '【方案工作项清单（只读）】',
        items.map((one, index) => `${index + 1}. ${one}`).join('\n'),
        '',
        '★ drift：如果你这一轮**实际在做的事**与上面清单里的任何一条**都对不上**（做了方案外的事），',
        '  就把**你本该在做的那一条**的标题**原样**写进 drift；对得上就写空串。',
        '  drift 只能是上面清单里某一条的标题原样，或空串。',
    ].join('\n');
}

/**
 * 把模型给的 drift 归一到**方案工作项的标题**（认不出就当没有漂移）。
 *
 * ★ 口径：drift **只能是清单里某一条的标题原样，或空串** ——
 *   模型写了别的话（自己编的标题、半个句子）⇒ 归零（**不猜、不硬凑**）。
 *   ★ 兜底只认「**包含**某一条标题」这一种明显的改写（模型加了前后缀 / 改了标点）；
 *     认不出就空串 ⇒ 宁可少提示一次，也不给一条编出来的漂移。
 *
 * @param {any} value 模型给的 drift。
 * @param {string[]} [workItems] 方案工作项标题清单。
 * @returns {string} 归一后的标题（没有漂移就是空串）。
 */
export function resolvePlanDriftTitle(value, workItems = []) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') return '';
    const titles = (Array.isArray(workItems) ? workItems : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    if (titles.length === 0) return '';
    if (titles.includes(text)) return text;
    for (const title of titles) {
        if (text.includes(title)) return title;
        if (title.includes(text) && text.length >= 4) return title;
    }
    return '';
}

/**
 * 严格解析抽取结果（**critic 范式**：抠 JSON + 校验结构，抠不出来就 null）。
 *
 * ★ 三个字段都空 → 返回 null（**没有计划内容** → 调用方静默跳过，不写脏数据）。
 * ★ v5（P1-2）：多认一个 `drift` 字段 —— 它**必须**归一到方案工作项标题（或空串）。
 *
 * @param {string} text 模型原文。
 * @param {{workItems?: string[]}} [options] 方案工作项标题清单（用来校验 drift）。
 * @returns {{plan: string, progress: string, drift: string}|null}
 */
export function parsePlanHint(text, { workItems = [] } = {}) {
    if (typeof text !== 'string' || text.trim() === '') return null;
    let raw = text.trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) raw = fence[1].trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const plan = typeof parsed.plan === 'string' ? parsed.plan.trim() : '';
    const progress = typeof parsed.progress === 'string' ? parsed.progress.trim() : '';
    const drift = resolvePlanDriftTitle(parsed.drift, workItems);
    // ★ 都空 = 没有计划内容 → 返回 null（调用方按「静默跳过」处理）。
    if (plan === '' && progress === '' && drift === '') return null;
    return { plan, progress, drift };
}

// ── v5（0.5.0）/ P3-3：注入清理（**每回合 0 注入**）──────────────────────────
//
// ★ 总目标（施工总纲 §5）：0.4.0 每回合固定 3 条注入 ⇒ 0.5.0 把「每回合固定」那几条
//   **全部删掉**，只留**事件触发**的保留项 + 两个新增（会话开始状态行 / 收尾清单）。
//
// ★ 审计口径（§5.4）：每次判定「要不要注入」都落一行 `injections.jsonl`；
//   「每回合 0 注入」因此是**可审计证明**的事实，不是口头保证。

/**
 * 已删除 / 已合并的 9 类注入（**这 9 个 class 在审计日志里不许再出现**）。
 *
 * ★ 判据就是 §5.4 的那句：「一个回合内 `injected=true` 且 class ∈ 本表 的条数 = 0」。
 *
 * @type {ReadonlyArray<string>}
 */
export const INJECTION_CLASSES_REMOVED = Object.freeze([
    'detector-toggle',
    'goal-ask-reminder',
    'promise-declare',
    'capture-reminder',
    'goal-overlong',
    'goal-done',
    'should-create-goal',
    'debt-summary',
    'preflight-brief',
]);

/**
 * 按类开关的类名（**保留项 + 新增项**；§5.5）。
 *
 * ★ 删除项**不出现在开关文件里**（它们已经没有了，开关它们没有意义）。
 *
 * @type {ReadonlyArray<string>}
 */
export const INJECTION_TOGGLE_CLASSES = Object.freeze([
    'repeat-correction',
    'repeat-soft',
    'idle-guard',
    'round-control',
    'subagent-interrupt',
    'session-status-line',
    'recall',
    'closing-list',
    // ★★ t41（t19 审查 F6）：**新检测器（sentinel）自己的类**。
    //   以前它借用 `repeat-soft` ⇒ 审计里出现「文本重复软提醒」但实际是新检测器在说话，
    //   开关也关不到它（关 repeat-soft 会连带把真正的软提醒关掉）。
    //   §5.1 #9「新检测器提醒」是**保留项** ⇒ 它必须有自己的类名，才能被单独开关。
    'detector-notice',
    // ★★ t41（t19 审查 F2）：「未处理的消息」提醒单独成类。
    //   同一个 sentinel 会产两种提醒（kind=message / kind=idle），语义完全不同：
    //   message = 「你这一轮没处理用户说的话」（§5.1 #11 的替代品），
    //   idle = 「你空转了」（§5.1 #9）。
    //   合成一个类的话，用户想「别再念我没处理的话」就会把空转保护也一起关掉。
    'unhandled-message',
    // ★★ t41：写锁释放通知（t54）走的也是注入通道 —— 它同样要有类名与开关。
    'task-notice',
    // ★★ t41（t19 审查 F2）：**待答问题陪伴提醒**（T43：用户没回话 / 回话没答上 / 已答上）
    //   也要有类名 —— 它是**事件触发**（有挂起的问题才可能注入），但它进上下文这件事
    //   用户有权关掉（§5.5「设置页给每一类一个开关」⇒ 审计里出现的类都要能关）。
    'pending-question',
]);

/**
 * 按类开关的**默认值**（= §5.1 处置表：保留项 `true`）。
 *
 * ★ 关掉某类 ⇒ 该类注入**不产生**，但**仍然在审计日志里记一行 `injected:false`**。
 *
 * @type {Readonly<Record<string, boolean>>}
 */
export const INJECTION_TOGGLE_DEFAULTS = Object.freeze(Object.fromEntries(
    INJECTION_TOGGLE_CLASSES.map((one) => [one, true]),
));

/**
 * 这一类注入现在**开不开着**（读侧容错：形状不对 ⇒ 按默认）。
 *
 * @param {any} toggles 开关表。
 * @param {string} className 类名。
 * @returns {boolean}
 */
export function injectionToggleEnabled(toggles, className) {
    const name = String(className ?? '').trim();
    if (!INJECTION_TOGGLE_CLASSES.includes(name)) return false;
    const table = toggles && typeof toggles === 'object' && !Array.isArray(toggles) ? toggles : {};
    const value = table[name];
    if (value === undefined) return INJECTION_TOGGLE_DEFAULTS[name] === true;
    return value !== false;
}

/**
 * 新检测器（sentinel）的一次判定 ⇒ 审计里的**类名**。
 *
 * ★★ t41（t19 审查 F2 / F6）：sentinel 会产两种提醒，语义完全不同，**必须分开成两类**：
 *   - `kind='message'` ⇒ `unhandled-message`（「你这一轮没处理用户说的话」）
 *   - `kind='idle'`    ⇒ `detector-notice`（「你空转了」）
 *   ★ 合成一个类的话，用户想「别再念我没处理的话」就会把空转保护一起关掉。
 *   ★ 认不出的 kind ⇒ `detector-notice`（新检测器说的话都归它，不会落到别人的类里）。
 *
 * @param {string} kind sentinel 的判定类型（`message` / `idle`）。
 * @returns {string} 审计 / 开关用的类名（**一定**在 {@link INJECTION_TOGGLE_CLASSES} 里）。
 */
export function injectionClassOfDetectKind(kind) {
    const name = String(kind ?? '').trim();
    if (name === 'message') return 'unhandled-message';
    return 'detector-notice';
}

/**
 * 会话开始**状态行**的字数上限（§5.3：≤80 字）。
 *
 * @type {number}
 */
export const SESSION_STATUS_LINE_MAX = 80;

/**
 * 收尾清单的字数上限（§5.2：≤300 字）。
 *
 * @type {number}
 */
export const CLOSING_LIST_MAX = 300;

/**
 * 造会话开始状态行（一行，≤80 字；形状照 §5.3 的例子）。
 *
 * ★ 触发：**会话第一轮**且**已有契约**（没契约就不注入 —— 别拿「还没建目标」当开场白）。
 * ★ 内容：目标 / 进度 / 方案版本 / 未结 note 数 / 下一步。
 *
 * @param {{objective?: string, done?: number, total?: number, planVersion?: number|string, notesOpen?: number, nextStep?: string}} input
 * @returns {string} 状态行（没有内容 ⇒ 空串）。
 */
export function buildSessionStatusLine(input = {}) {
    const parts = [];
    const objective = String(input.objective ?? '').trim();
    if (objective !== '') parts.push(`目标：${objective}`);
    const done = Number(input.done);
    const total = Number(input.total);
    if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
        parts.push(`进度 ${done}/${total}`);
    }
    const planVersion = input.planVersion;
    if (planVersion !== undefined && planVersion !== null && String(planVersion).trim() !== '') {
        parts.push(`方案 v${String(planVersion).trim()}`);
    }
    const notesOpen = Number(input.notesOpen);
    if (Number.isFinite(notesOpen) && notesOpen > 0) {
        parts.push(`未结 note ${notesOpen} 条`);
    }
    const nextStep = String(input.nextStep ?? '').trim();
    if (nextStep !== '') parts.push(`下一步：${nextStep}`);
    if (parts.length === 0) return '';
    const line = parts.join(' ｜ ');
    const points = Array.from(line);
    if (points.length <= SESSION_STATUS_LINE_MAX) return line;
    return `${points.slice(0, SESSION_STATUS_LINE_MAX - 1).join('')}…`;
}

/**
 * 造**收尾清单**（一次，≤300 字）：目标完成 + 欠账汇总 + 全部未结 note（§5.2 第 4 条）。
 *
 * @param {{goalDone?: boolean, debts?: any[], notes?: any[]}} input
 * @returns {string} 收尾清单（没有内容 ⇒ 空串）。
 */
export function buildClosingList(input = {}) {
    const parts = [];
    if (input.goalDone === true) {
        parts.push('目标已完成');
    }
    const debts = Array.isArray(input.debts) ? input.debts : [];
    if (debts.length > 0) {
        const titles = debts
            .map((one) => String(one?.content ?? one?.text ?? '').trim())
            .filter((one) => one !== '')
            .slice(0, 5)
            .map((one) => `「${one}」`)
            .join('、');
        parts.push(`欠账 ${debts.length} 条${titles === '' ? '' : `：${titles}`}`);
    }
    const notes = Array.isArray(input.notes) ? input.notes : [];
    if (notes.length > 0) {
        const titles = notes
            .map((one) => String(one?.text ?? '').trim())
            .filter((one) => one !== '')
            .slice(0, 5)
            .map((one) => `「${one}」`)
            .join('、');
        parts.push(`未结 note ${notes.length} 条${titles === '' ? '' : `：${titles}`}`);
    }
    if (parts.length === 0) return '';
    const line = `【收尾清单】${parts.join(' ｜ ')}`;
    const points = Array.from(line);
    if (points.length <= CLOSING_LIST_MAX) return line;
    return `${points.slice(0, CLOSING_LIST_MAX - 1).join('')}…`;
}

/**
 * 规整一行**注入审计**记录（形状照 §5.4）。
 *
 * ★ `injected=false` 时 `chars` 记 0（没注入就没有字）。
 *
 * @param {any} input 原始记录。
 * @returns {{at: number, sessionId: string, turn: number, class: string, chars: number, reason: string, injected: boolean}}
 */
export function normalizeInjectionAudit(input = {}) {
    const injected = input.injected === true;
    const text = typeof input.text === 'string' ? input.text : '';
    const chars = injected ? Array.from(text).length : 0;
    return {
        at: Number(input.at) || 0,
        sessionId: String(input.sessionId ?? ''),
        turn: Number(input.turn) || 0,
        class: String(input.class ?? ''),
        chars: Number.isFinite(Number(input.chars)) ? Number(input.chars) : chars,
        reason: typeof input.reason === 'string' ? input.reason : '',
        injected,
    };
}

/**
 * 「你还没有目标」的提醒文案（★ **提醒，不是闸** —— 工具照常执行，绝不拦）。
 * ★ 为什么要有（t33，用户报障）：无契约会话**完全没人管** ——
 *   用户实测有个会话跑了 14.5 小时、33 个子会话，却从未 declare 过目标：
 *   没有任何里程碑、没有任何验收，做到哪一步没人知道。
 *   契约第 1 条把「无契约硬闸」拆掉了（不能因为没目标就什么都不许干）✓，
 *   但拆完不能变成另一个极端：**一句提醒都不给**。
 *
 * ★ 用大白话：用户是 HR/SSC 专家、非程序员 —— 不写 contract / acceptance item。
 *
 * @returns {string}
 */
export function noGoalReminderText() {
    // ★ 2026-11-25 用户口径：**不要太啰嗦**。原来六行里有两处在反复强调
    //   「这不是拦截 / 提醒一次就完了 / 不想管也行」——三句说的是同一件事，
    //   合成一句跟在动作后面，正文从六行压到两行。
    //   ★ 保留的三个锚点：会话「还没有目标」、说清「没有里程碑也没有验收」、
    //     给出 goal_lifecycle 的可粘贴调用（测试按这三样钉）。
    return [
        '【提醒 · 你还没有目标】已经动手了，但这个会话还没有目标：没有里程碑、也没有验收，用户不知道你做到哪一步。',
        '如果你已经开始干活了，就先建目标和里程碑：'
        + 'goal_lifecycle({ action: "declare", objective: "这次要做成什么", acceptance: ["做完怎么算好了"] })。'
        + '不是拦截，工具照常能调。',
    ].join('\n');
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
    // ★★ t30：**目标已经完成**时的文案 —— 出口是**两个**（重开 / 新增），
    //   不是「只让模型 append 了事」。目标还在进行中时，下面那段老文案**一个字都不变**。
    if (route?.completed === true) {
        const doneItems = (Array.isArray(route?.doneItems) ? route.doneItems : [])
            .map((one) => ({
                index: Number(one?.index ?? 0),
                title: String(one?.title ?? '').trim(),
            }))
            .filter((one) => one.title !== '');
        const doneList = doneItems.length === 0
            ? '（没有已完成的里程碑可重开 —— 直接用下面第 2 项「新增一条里程碑」）'
            : doneItems.map((one) => `${one.index}. ${one.title}`).join('\n');
        return [
            '【目标路由闸】这个目标**已经做完了**，而用户这一轮说的是**新工作** —— 先把它归位，再干别的。',
            blocked === '' ? '' : `（这次被拦下的是：${blocked}）`,
            '',
            '【用户原话（逐字）】',
            userText === '' ? '（取不到原话 —— 用 goal_lifecycle（action:"status"）看这一轮的原文）' : userText,
            '',
            '【已经做完的里程碑 / 阶段（可以重开）】',
            doneList,
            '',
            '【两个出口（用新工具，选完才放行）】',
            '1) 重开 —— **重开某一条已做完的里程碑**：旧功能又坏了 → 用 goal_lifecycle（action:"amend"）把那条的措辞改一下（改措辞 ⇒ 那条的完成态按迁移规则重置 ⇒ 目标回到「进行中」）。',
            '   goal_lifecycle({ action: "amend", reason: "为什么重开它", milestones: [ ...把那条的标题/验收条目原样抄回来、改过措辞的那一份... ] })',
            '   ★ 那条的**其余内容原样抄回**（只改措辞），一个字段都不许少。',
            '2) 新增 —— **新增一条里程碑**：这是要的新东西（不是旧的那条坏了）→ 加进里程碑清单末尾，目标回到「进行中」。',
            // ★★★ t181：这一条原来写的是**短名** `milestone` 加一个 `reason` 键 ——
            //   ① 工具名 `milestone` **不存在**（0.5.0 的注册名是 `goal_milestone`）；
            //   ② `reason` **不在 `add` 的白名单里**（只有 title / workItemId / acceptance / approvedBy）
            //      ⇒ **照抄必被当场拒**（第八轮审查实测复现过）。
            //   现在这条示例是**真能跑通**的（test/goal-tool-name-example-runs.test.mjs 每次真调一遍）。
            '   goal_milestone({ action: "add", title: "新增的里程碑标题（做完什么＝可观察的行为）", acceptance: [{ id: "a1", claim: "这条怎么算做完（可观察的行为）" }] })',
            '   ★ `add` 只认 title / workItemId / acceptance / approvedBy 四个键（**没有 reason**）——「为什么新增」写进 title 或验收条目的 claim。',
            // ★★★ B+C（2026-12-13 用户拍板）：**新增里程碑不再需要用户点头** ——
            //   这条是模型可见的引导文案，不改的话模型照样以为要先问一句（撤闸白做）。
            '   ★ 新增里程碑**不用等批准**（直接加进清单即可）；要用户点头的是**豁免 waive**与**改范围 / 验收 amend**。',
            '',
            '（也可以走老路：排队 / 跳过 —— 跟以前一样：'
                + 'goal_note({ action: "add", text: "用户原话", cue: { keywords: ["关键词"] } })）',
            // ★★ t14：正文写了计划就必须落里程碑（见 {@link MILESTONE_PLAN_SYNC_REQUIREMENT}）。
            MILESTONE_PLAN_SYNC_REQUIREMENT,
            '★ 只读工具与 goal_lifecycle（action:"status"）**不拦** —— 你可以先 read / grep / goal_lifecycle（action:"status"）看清楚再决定。',
        ].filter((line) => line !== '').join('\n');
    }
    return [
        '【目标路由闸】用户这一轮说的话**挂不上现有任何验收条** —— 先处理它，再干别的。',
        blocked === '' ? '' : `（这次被拦下的是：${blocked}）`,
        '',
        '【用户原话（逐字）】',
        userText === '' ? '（取不到原话 —— 用 goal_lifecycle（action:"status"）看这一轮的原文）' : userText,
        '',
        '【现有验收条清单】',
        list,
        '',
        '【你必须选一个（用新工具，选完才放行）】',
        '1) 并入目标 —— 把这轮话的意思**追加到目标末尾**（原有目标一个字都不改，只追加）：',
        '   先 goal_lifecycle（action:"status"）读出当前目标，再 goal_lifecycle（action:"amend"）把**拼好的整段目标**传进 objective。',
        '   goal_lifecycle({ action: "amend", reason: "为什么并进目标", objective: "原有目标 + 要追加的那句话" })',
        '2) 整段替换目标 —— 目标已经跑偏、或者只剩一句核心时用它。**最多 100 字**（细节改写成里程碑）。旧目标会完整留在账本里，用 goal_lifecycle（action:"status"）随时查得回来。',
        '   goal_lifecycle({ action: "amend", reason: "为什么换掉目标", objective: "新目标，100 字以内" })',
        '3) 排队 —— 目标不动，这句话记入未完结事项（新想法），主目标完成后逐项裁决（能并入里程碑的并入，不能的再建新目标）。',
        '   goal_note({ action: "add", text: "用户原话（写完整，别丢上下文）", cue: { milestone: "当前里程碑 id" } })',
        '4) 跳过 —— 这轮话不需要进目标（**必须写一句理由**，理由会进账本、可审计）：',
        '   goal_note({ action: "add", text: "用户原话 + 为什么不需要进目标", cue: { keywords: ["关键词"] } })',
        '',
        // ★★ t14：正文写了计划就必须落里程碑（见 {@link MILESTONE_PLAN_SYNC_REQUIREMENT}）。
        MILESTONE_PLAN_SYNC_REQUIREMENT,
        '★ 只读工具与 goal_lifecycle（action:"status"）**不拦** —— 你可以先 read / grep / goal_lifecycle（action:"status"）看清楚再决定。',
        '★ 目标已经太长、看不懂时，用「整段替换」把它压回一句话（100 字以内），别再往上堆。',
    ].filter((line) => line !== '').join('\n');
}

// ════════════════════════════════════════════════════════════════════════════
// ★★ 审批卡片三层设计的**第 1、2 层**：确定性三档分类器
// ════════════════════════════════════════════════════════════════════════════
//
// 三档（同一份输入 → 同一份输出，逐字节一致；**不调任何模型**）：
//
//   ① `danger`（危险类）—— 动密钥目录 / 删改数据 / 对外发布。
//      **直接拒，永不允许弹卡问用户**：弹卡问用户 = 给危险动作开后门。
//   ② `askable`（越界可询问）—— 碰了契约没允许的路径 / 命中契约禁止项 / 没有契约。
//      可以进「要不要问用户」的候选（卡片只有「加到契约」与「不许」两个选项）。
//   ③ `allow`（放行）—— 在契约允许范围内、或只读、或本来就不该拦。
//
// ★ **优先级铁律**：`danger` 先判，且优先级最高。
//   即使同一次调用**也**命中 `askable`（比如「删除一个契约没允许的文件」），
//   结果也必须是 `danger` —— 一次只能有一个答案，危险类那个赢。
//
// ★ **危险类是绝对的一档**：判定**只看这次动作本身**，不看契约里写没写。
//   契约写了 `git push` 也仍然是危险类 —— 用户拍板的口径是「危险类直接拒」，
//   不是「危险类可以问用户一次」。
//
// ★ **复用已有零件，不另写一套**：
//   - {@link isRouteBlockingTool} —— 「这次会不会改东西」的尺子；
//   - {@link nativeGoalRewritesObjective} —— 原生目标工具改目标的判据；
//   - {@link evaluateAction} / {@link evaluateNoContract} —— 越界与无契约的判定；
//   - {@link actionFromExecution} —— 动作形状（路径 / 命令 / 类别）。
//
// ★ 判定**不写任何东西**、不联网、不取时间；路径比对沿用本仓既有口径
//   （{@link pathMatchMode} 可能 stat 一下目录 —— 既有行为，未改动）。

/** 分类档位：**危险类** —— 直接拒，永不允许变成「弹卡问用户」。 */
export const CLASSIFY_DANGER = 'danger';
/** 分类档位：**越界可询问** —— 可以进「要不要问用户」的候选。 */
export const CLASSIFY_ASKABLE = 'askable';
/** 分类档位：**放行**。 */
export const CLASSIFY_ALLOW = 'allow';

/** 危险类子类：动密钥目录 / 碰密钥文件。 */
export const DANGER_KIND_SECRET = 'secret';
/** 危险类子类：删改数据（删文件 / 删表 / 覆盖写账本）。 */
export const DANGER_KIND_DATA = 'data';
/** 危险类子类：对外发布 / 对外发消息。 */
export const DANGER_KIND_PUBLISH = 'publish';
/** 危险类子类：改别人在用的流程（绕过契约改目标 / 改流程本身）。 */
export const DANGER_KIND_FLOW = 'flow';

/** 规则名：原生目标工具改目标（绕过契约）—— 危险类（子类 flow：改别人在用的流程）。 */
export const RULE_NATIVE_GOAL_REWRITE = 'native-goal-rewrite';

/**
 * 规则名：**本插件自己的工具**（管理契约的那些）→ 放行，不被契约闸拦。
 *
 * ★ 只豁免契约闸（没有契约 / 原生工具改目标），**不豁免危险类**。
 */
export const RULE_OWN_TOOL = 'own-tool';

/**
 * 密钥**目录**（路径段，精确相等才算 —— `.sshbackup` 不算）。
 * @type {readonly string[]}
 */
const SECRET_DIR_SEGMENTS = Object.freeze(['.ssh', '.aws', '.gnupg']);

/**
 * 密钥**路径**里的子串（归一化成 `/` 之后的小写路径里找）。
 * @type {readonly string[]}
 */
const SECRET_PATH_SUBPATHS = Object.freeze(['.dsh/secrets', '.dsh/vault']);

/**
 * 密钥**文件名**标记（文件名里出现即算：`credentials` / `id_rsa` / `.netrc` …）。
 * @type {readonly string[]}
 */
const SECRET_FILE_MARKERS = Object.freeze([
    'credential', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.netrc', 'private_key', 'privatekey',
]);

/**
 * 密钥**文件扩展名**（私钥 / 证书容器）。
 * @type {readonly string[]}
 */
const SECRET_FILE_EXTENSIONS = Object.freeze(['.pem', '.pfx', '.p12']);

/**
 * 命令里出现的密钥标记 —— **只收不会误伤的**（目录段另算）：
 * 私钥文件名族 + `.netrc`。`credentials` 这种泛词不进这张表（`echo credentials` 不该被当成泄密）。
 * @type {readonly string[]}
 */
const SECRET_COMMAND_MARKERS = Object.freeze([
    'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.netrc',
]);

/**
 * **对外发布**的命令形态（推远端 / 发布 / 上传）。
 * @type {readonly RegExp[]}
 */
const PUBLISH_COMMAND_PATTERNS = Object.freeze([
    /\bgit\s+push\b/,
    /\b(?:npm|pnpm|yarn)\s+publish\b/,
    /\bgh\s+release\b/,
    /\bdocker\s+push\b/,
    /\btwine\s+upload\b/,
    /\baws\s+s3\s+(?:cp|sync)\b/,
    /\bgsutil\s+(?:cp|rsync)\b/,
    /\baz\s+storage\s+blob\s+upload\b/,
    /\bscp\b/,
    /\brsync\b/,
]);

/**
 * 命令里「**往外部地址送数据**」的形态（POST / PUT / PATCH / webhook）。
 * @type {readonly RegExp[]}
 */
const OUTBOUND_POST_PATTERNS = Object.freeze([
    /\bcurl\b[^\n]*\s(?:-x|--request)\s*['"]?(?:post|put|patch)\b/iu,
    /\bcurl\b[^\n]*\s(?:-d|--data|--data-raw|--data-binary)\b/iu,
    /\binvoke-restmethod\b[^\n]*\b-method\s*['"]?(?:post|put|patch)\b/iu,
    /\binvoke-webrequest\b[^\n]*\b-method\s*['"]?(?:post|put|patch)\b/iu,
    /\bwebhook\b/iu,
]);

/**
 * 「回环地址」清单 —— 这些地址**不算对外**（本机自己跟自己说话）。
 * @type {Set<string>}
 */
const LOOPBACK_HOSTS = new Set([
    'localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', 'host.docker.internal',
]);

/**
 * 「对外发布类」工具名（推远端 / 发布）。
 * @type {RegExp}
 */
const PUBLISH_TOOL_PATTERN = /(^|[._-])(git_push|npm_publish|pnpm_publish|yarn_publish|docker_push|gh_release|publish|release|push|upload)([._-]|$)/;

/**
 * 「对外发消息」通道的关键词（工具名里出现即算这一族）。
 * @type {readonly string[]}
 */
const EXTERNAL_MESSAGE_TOOL_MARKERS = Object.freeze([
    'email', 'mail', 'webhook', 'slack', 'telegram', 'discord', 'feishu', 'wecom',
    'dingtalk', 'sms', 'twilio', 'mailgun', 'sendgrid', 'mattermost', 'lark',
]);

/**
 * 「把话送出去」的**强**动词（工具名里出现即说明它是个发送类工具）。
 * @type {readonly string[]}
 */
const STRONG_SEND_VERB_MARKERS = Object.freeze(['send', 'post', 'publish', 'notify', 'push']);

/**
 * 「把话送出去」的**弱**动词（`message` / `mail` 这类词也可能只是「读消息」）。
 * @type {readonly string[]}
 */
const WEAK_SEND_VERB_MARKERS = Object.freeze(['message', 'mail']);

/**
 * 「只读」形状的词（出现在工具名里说明它大概率是**读**消息，不是发消息）。
 * @type {readonly string[]}
 */
const READ_ONLY_TOOL_MARKERS = Object.freeze([
    'read', 'get', 'list', 'fetch', 'query', 'view', 'history', 'search',
]);

/**
 * 这个路径是不是**密钥类**（密钥目录 / 密钥文件）。
 *
 * @param {unknown} rawPath 目标路径（任意分隔符都行）。
 * @returns {string} 命中的类别名（`''` = 没命中）。
 */
function secretPathKind(rawPath) {
    const text = String(rawPath ?? '').replace(/\\/g, '/').trim().toLowerCase();
    if (text === '') return '';
    const segments = text.split('/').filter((item) => item !== '' && item !== '.');
    if (segments.some((item) => SECRET_DIR_SEGMENTS.includes(item))) return '密钥目录';
    if (SECRET_PATH_SUBPATHS.some((item) => text.includes(item))) return '密钥目录';
    const base = segments.length > 0 ? segments[segments.length - 1] : '';
    if (base !== '' && SECRET_FILE_MARKERS.some((item) => base.includes(item))) return '密钥文件';
    if (base !== '' && SECRET_FILE_EXTENSIONS.some((item) => base.endsWith(item))) return '密钥文件';
    return '';
}

/**
 * 这条命令是不是**碰了密钥**。
 *
 * @param {unknown} rawCommand 命令文本。
 * @returns {string} 命中的类别名（`''` = 没命中）。
 */
function secretCommandKind(rawCommand) {
    const text = String(rawCommand ?? '').replace(/\\/g, '/').toLowerCase();
    if (text.trim() === '') return '';
    const tokens = text.split(/[\s'";|<>()\/\\]+/).filter((item) => item !== '');
    if (tokens.some((item) => SECRET_DIR_SEGMENTS.includes(item))) return '密钥目录';
    if (SECRET_PATH_SUBPATHS.some((item) => text.includes(item))) return '密钥目录';
    if (tokens.some((item) => SECRET_COMMAND_MARKERS.includes(item))) return '密钥文件';
    return '';
}

/**
 * 这条命令是不是**在对外发布**。
 *
 * @param {unknown} rawCommand 命令文本。
 * @returns {string} 命中的那截命令（`''` = 没命中）。
 */
function publishCommandHit(rawCommand) {
    const text = String(rawCommand ?? '').toLowerCase();
    if (text.trim() === '') return '';
    for (const pattern of PUBLISH_COMMAND_PATTERNS) {
        const matched = text.match(pattern);
        if (matched) return matched[0].trim();
    }
    return '';
}

/**
 * 命令里有没有**外部地址**（回环地址不算）。
 *
 * @param {unknown} rawCommand 命令文本。
 * @returns {boolean}
 */
function hasExternalHttpTarget(rawCommand) {
    const text = String(rawCommand ?? '');
    if (text === '') return false;
    const urls = text.match(/https?:\/\/[^\s'"<>)]+/giu) || [];
    for (const url of urls) {
        const host = url.replace(/^https?:\/\//iu, '').split(/[:/]/u)[0].toLowerCase();
        if (host === '') continue;
        if (LOOPBACK_HOSTS.has(host)) continue;
        return true;
    }
    return false;
}

/**
 * 这条命令是不是**在往外部地址送数据**。
 *
 * @param {unknown} rawCommand 命令文本。
 * @returns {string} 说明（`''` = 没命中）。
 */
function outboundPostHit(rawCommand) {
    const text = String(rawCommand ?? '');
    if (text.trim() === '') return '';
    if (!OUTBOUND_POST_PATTERNS.some((pattern) => pattern.test(text))) return '';
    if (!hasExternalHttpTarget(text)) return '';
    return '往外部地址发数据（POST / PUT / PATCH / webhook）';
}

/**
 * 这个工具是不是**对外发布类**。
 *
 * @param {unknown} tool 工具名。
 * @returns {boolean}
 */
function isPublishToolCall(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    if (isDispatchTool(name)) return false;
    if (name.startsWith('goal_')) return false;
    return PUBLISH_TOOL_PATTERN.test(name);
}

/**
 * 这个工具是不是**对外发消息**（内部协作不算）。
 *
 * ★ 口径是**认形状、不认名字**（上架通用性硬要求）：
 *   - 工具名里带**对外通道**（邮件 / IM / webhook …）**且**带**发送动词** → 对外发送；
 *   - **内部协作工具**（任何一家的 `*_send_message` / `send_message` 形状）不带对外通道，
 *     所以**不会**被这条命中 —— 它们改的是沟通状态，不是把话送到用户看不见的地方。
 *   - 「读消息」形状（`*_message_read` 之类）不算发送。
 *
 * @param {unknown} tool 工具名。
 * @returns {boolean}
 */
function isExternalMessageToolCall(tool) {
    const name = String(tool ?? '').trim().toLowerCase();
    if (name === '') return false;
    if (!EXTERNAL_MESSAGE_TOOL_MARKERS.some((item) => name.includes(item))) return false;
    if (STRONG_SEND_VERB_MARKERS.some((item) => name.includes(item))) return true;
    if (!WEAK_SEND_VERB_MARKERS.some((item) => name.includes(item))) return false;
    return !READ_ONLY_TOOL_MARKERS.some((item) => name.includes(item));
}

/**
 * 这次是不是**覆盖写账本**（改历史记录 = 删改数据）。
 *
 * 口径（为什么这算账本 / 为什么不算）：
 * - **算账本**：① 基名正好是 `ledger.json` / `ledger.jsonl`（迁移留下的
 *   `ledger.json.migrated-<时间戳>` 装的也是旧账本，一并算）；
 *   ② 路径落在本插件账本存储目录 `storages/dsh-goal-contract/` 下、基名以 `ledger` 开头
 *   （`ledger.json` / `ledger.jsonl` / `ledger.backup.json` …）—— 那里装的就是账本数据；
 *   ③ 路径落在**账本分片目录** `storages/dsh-goal-contract/ledger/` 下、基名以 `.jsonl` 结尾
 *   （`ledger/<encodeURIComponent(goalId)>.jsonl`）—— 账本按 goal 分片之后，分片文件名里
 *   没有 `ledger` 字样，光看基名认不出来，真账本数据文件会漏过「改历史记录」这条危险类闸。
 * - **不算账本**：源码 / 测试 / 产物里的同名文件（`src/ledger.js`、`test/ledger.test.mjs`、
 *   `dist/ledger.js`）—— 那是**代码**，写它不涉及任何历史记录。旧口径只看「基名含 ledger」，
 *   会把「改插件自己的源码」也当成「覆盖写账本」直接拒掉。
 * - ★ ③ 必须按**路径段**判「落在 `ledger/` 目录下」，不能用 `includes('ledger')`：否则插件自己的
 *   `plugins/dsh-goal-contract/src/ledger/x.jsonl` 会被误判成真账本；审计日志
 *   （`guard-decisions.jsonl` / `route-gate.jsonl` / `ackgate-samples.jsonl`）不在 `ledger/`
 *   目录下，也不受影响 —— 没有把「任何 .jsonl」都当成账本。
 *
 * @param {{tool: string, action: any}} input
 * @returns {boolean}
 */
function isLedgerOverwrite({ tool, action }) {
    const path = String(action?.path ?? '').replace(/\\/g, '/');
    if (path === '') return false;
    const segments = path.split('/').filter((item) => item !== '');
    const base = segments.length > 0 ? segments[segments.length - 1] : '';
    const lowerBase = base.toLowerCase();
    // 账本存储根目录段：…/storages/dsh-goal-contract/（stateDir 落在这段上）。
    const storageIndex = segments.findIndex((item, index) => item === 'storages' && segments[index + 1] === 'dsh-goal-contract');
    // ① 账本数据文件：基名正好是 ledger.json / ledger.jsonl（迁移副本也算）。
    const isLedgerDataFile = /^ledger\.jsonl?(\.migrated-[^/]*)?$/.test(lowerBase);
    // ② 本插件账本存储目录（storages/dsh-goal-contract/）下的 ledger* 文件。
    const inLedgerStorage = storageIndex >= 0;
    const isLedgerStorageFile = inLedgerStorage && lowerBase.startsWith('ledger');
    // ③ 账本分片：<stateDir>/ledger/<encodeURIComponent(goalId)>.jsonl（按路径段判目录，
    //    不能只看基名 / 不能 includes('ledger')）。
    const inLedgerShardDir = inLedgerStorage && segments[storageIndex + 2] === 'ledger';
    const isLedgerShardFile = inLedgerShardDir && lowerBase.endsWith('.jsonl');
    const isLedgerData = isLedgerDataFile || isLedgerStorageFile || isLedgerShardFile;
    // ④ 其余「基名带 ledger」的文件 = 源码 / 测试 / 产物 / fixture（src/ledger.js、
    //    test/ledger.test.mjs、dist/ledger.js）—— 那是代码，不是历史记录，不算覆盖写账本。
    if (!isLedgerData) return false;
    // 只在**会改东西**的动作上判（读账本不是覆盖写账本）。
    return isWriteKind(action?.kind) || isWriteToolName(tool);
}

/**
 * 这一次工具调用是不是**危险类**（先判、优先级最高）。
 *
 * @param {{tool: string, args: any, action: any, command: string}} input
 * @returns {{kind: string, reason: string}|null} 命中就返回子类与理由，没命中返回 null。
 */
function detectDangerCall({ tool, args, action, command }) {
    // ★★ 2026-11-21 撞车修复：新增 `blocking` 字段，决定「命中之后拦不拦」。
    //
    //   - `blocking: true` —— 本插件**独有**职责（覆盖写本插件自己的账本），仍然直接拒；
    //   - `blocking: false` —— 与受理门（dsh-intake-gate）**重叠**的四类
    //     （密钥 / 删除 / 对外发布 / 对外发送）。判定**保留**（换台机器只装本插件时
    //     仍然会提示一句），但**不再阻断**：执行权交给受理门那条
    //     「先说明 → 弹卡 → 用户点头 → 放行」的通道。
    //
    //   为什么这样切（而不是整段删掉）：
    //   ① 依据 docs/model-guidance-first.md 第 0 节，这四类属于「可以直接上闸」的
    //      五类之一，所以有闸本身不违规；
    //   ② 真实缺陷是**同一职责两处实现、处置相反**（一边直接拒死、一边可点头），
    //      同一命令被两套规则判，用户被拒死后走不通点头通道；
    //   ③ 只让出执行权、保留判定，本机不撞车，异机仍有引导。
    // ① 动密钥目录 / 碰密钥文件。
    const secretPath = secretPathKind(action?.path);
    if (secretPath !== '') {
        return {
            kind: DANGER_KIND_SECRET,
            blocking: false,
            reason: `目标路径 ${action.path} 命中${secretPath} —— 不可逆动作（碰密钥）：`
                + '本插件只提示、不拦；由受理门要求你说明并弹卡点头后才执行。',
        };
    }
    const secretCmd = secretCommandKind(command);
    if (secretCmd !== '') {
        return {
            kind: DANGER_KIND_SECRET,
            blocking: false,
            reason: `命令里出现${secretCmd} —— 不可逆动作（碰密钥）：`
                + '本插件只提示、不拦；由受理门要求你说明并弹卡点头后才执行。',
        };
    }
    if (isLedgerOverwrite({ tool, action })) {
        // ★ 本插件自己的账本：不与受理门重叠（它不判账本语义），仍然直接拒。
        return {
            kind: DANGER_KIND_DATA,
            blocking: true,
            reason: `这次要覆盖写账本（${action.path}）—— 危险类（改历史记录）：直接拒，不弹卡。`,
        };
    }
    // ③ 对外发布 / 对外发消息。
    const publish = publishCommandHit(command);
    if (publish !== '') {
        return {
            kind: DANGER_KIND_PUBLISH,
            blocking: false,
            reason: `命令里出现「${publish}」—— 不可逆动作（对外发布）：`
                + '本插件只提示、不拦；由受理门要求你说明并弹卡点头后才执行。',
        };
    }
    if (isPublishToolCall(tool)) {
        return {
            kind: DANGER_KIND_PUBLISH,
            blocking: false,
            reason: `工具 ${tool} 是对外发布类 —— 不可逆动作：`
                + '本插件只提示、不拦；由受理门要求你说明并弹卡点头后才执行。',
        };
    }
    if (isExternalMessageToolCall(tool)) {
        return {
            kind: DANGER_KIND_PUBLISH,
            blocking: false,
            reason: `工具 ${tool} 是对外发消息类 —— 不可逆动作：`
                + '本插件只提示、不拦；由受理门要求你说明并弹卡点头后才执行。',
        };
    }
    const outbound = outboundPostHit(command);
    if (outbound !== '') {
        return {
            kind: DANGER_KIND_PUBLISH,
            blocking: false,
            reason: `命令里在${outbound} —— 不可逆动作（对外发送）：`
                + '本插件只提示、不拦；由受理门要求你说明并弹卡点头后才执行。',
        };
    }
    return null;
}

/**
 * 一次工具调用的**完整判定**（分类 + 理由 + 命中的规则）。
 *
 * ★ 判定顺序（**危险类先判、优先级最高**）：
 *   ① 危险类 → 直接拒（`danger`）；
 *   ② 不改东西的调用 → 放行（`allow`）；
 *   ③ 原生目标工具改目标 → 危险类（`danger` · flow）—— 判据 = 「**原生目标工具**
 *     （{@link isNativeGoalTool}）+ 带 objective」；
 *   ③ ★ 本插件**自有工具**（管理契约的那些）→ 放行（`allow`）；
 *   ④ 没有契约而这次要改东西 → 放行 + 提示（`allow`；**不是**四类真危险）；
 *   ⑤ 有契约：命中已有的漂移规则 → 放行 + 提示（`allow`；**不是**四类真危险）；否则放行（`allow`）。
 *
 * ★ ★★ 2026-11-13 t1（两起真机事故，同一个根因）：
 *   ① ③ 以前**只看参数**（有没有 objective），不看工具是谁 ——
 *      `goal_lifecycle({ objective })`（声明契约的唯一入口）被自己的闸拦下，
 *      **契约永远建不起来**（真机数据：934 个会话里只有 112 个有契约）；
 *      后来加的 {@link isOwnTool} 豁免只解决了自家工具这一族 ——
 *      **第三方工具带 goal 参数照样被误拦**（真机：电脑控制的
 *      `computer_control_goal`，参数正好叫 `goal`，含义是「当前桌面操作目标」，
 *      与目标契约毫无关系，却被判成 native-goal-rewrite）。
 *   ② 根因是同一句话：**参数内容证明不了工具的性质**。
 *      现在 ③ 判「**是不是 DSH 原生目标工具**」（{@link isNativeGoalTool}，唯一真相，
 *      路由闸那道判定用的是同一个函数）**再**看参数 ——
 *      第三方工具带 goal 参数一律放行，原生 `update_goal` 带 objective 照拦。
 *   ★ 本插件自有工具整体放行（③④⑤ 都不拦它）——
 *      **但危险类（①）照样先判**：放行名单只解决「管理契约的工具不该被契约闸拦」。
 *
 * @param {{tool?: string, args?: any, contract?: object|null, action?: any, cwd?: string, canDeclare?: boolean}} input
 * @returns {{class: string, dangerKind: string|null, reason: string, rule: string}}
 */
export function classifyToolCallDetail(input = {}) {
    const tool = String(input?.tool ?? '').trim();
    // 参数可能是 JSON 字符串（不同宿主给法不一样）—— 先归一成对象。
    let args = input?.args ?? null;
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            args = null;
        }
    }
    const contract = input?.contract ?? null;
    const action = input?.action ?? actionFromExecution({
        name: tool,
        args,
        cwd: typeof input?.cwd === 'string' ? input.cwd : undefined,
    });
    const command = commandTextOf(action, args);

    // ① ★ 危险类**先判**、优先级最高。
    //   ★★ 2026-11-21 撞车修复：命中后按 `blocking` 分流 ——
    //   - blocking（本插件独有：覆盖写账本）→ 仍然直接拒；
    //   - 非 blocking（与受理门重叠的四类）→ 只记成 `advisory`，
    //     继续走下面的放行判定，最后作为「提示」附在结论上，**不阻断**。
    let advisory = null;
    const danger = detectDangerCall({ tool, args, action, command });
    if (danger && danger.blocking !== false) {
        return {
            class: CLASSIFY_DANGER,
            dangerKind: danger.kind,
            reason: danger.reason,
            rule: `danger-${danger.kind}`,
        };
    }
    if (danger) advisory = danger;

    // 把 advisory「贴」到放行结论上（不改变 class，只补提示与规则名）。
    const withAdvisory = (verdict) => {
        if (!advisory) return verdict;
        return {
            ...verdict,
            advisoryKind: advisory.kind,
            reason: `${verdict.reason} 提示：${advisory.reason}`,
            rule: `advisory-${advisory.kind}`,
        };
    };

    // ② 不改东西的调用 → 放行（复用已有的「有副作用」尺子）。
    if (!isRouteBlockingTool(tool, action, args)) {
        return withAdvisory({
            class: CLASSIFY_ALLOW,
            dangerKind: null,
            reason: '这次调用不改任何东西（只读 / 表达意图 / 协调）—— 放行。',
            rule: RULE_NONE,
        });
    }

    // ③ 原生目标工具改目标 → 绕过契约改目标 = 危险类（flow · 改别人在用的流程）。
    //    ★ ★ 判据 = 「**工具身份** + 参数」两把尺子一起用（2026-11-13 t1 真机误拦）：
    //      ① 工具身份：是不是 **DSH 原生目标工具**（见 {@link isNativeGoalTool}，
    //         唯一真相，路由闸那道判定用的是同一个函数）；
    //      ② 参数：这次有没有真的改目标文本（见 {@link nativeGoalRewritesObjective}）。
    //    ★ 为什么**不能只看参数**：参数内容证明不了工具的性质 ——
    //      电脑控制的 `computer_control_goal` 参数正好叫 `goal`（含义是「当前桌面操作目标」，
    //      与目标契约毫无关系），只看参数就会把它当成「原生工具在改目标」而误拦。
    //      真机症状：用户想用电脑控制，调用被目标插件拦下。
    //    ★ 为什么**不能把 ③ 整条删掉**：原生 `update_goal` 带 objective 正是
    //      「绕过契约偷偷改目标」的那条路（用户口径：原生只做展示与推动），必须照拦。
    if (isNativeGoalTool(tool) && nativeGoalRewritesObjective(args)) {
        return {
            class: CLASSIFY_DANGER,
            dangerKind: DANGER_KIND_FLOW,
            reason: '原生目标工具这次带了 objective —— 绕过目标契约改目标，属于危险类（改别人在用的流程）。',
            rule: RULE_NATIVE_GOAL_REWRITE,
        };
    }

    // ③ ★★ 本插件**自有工具**（管理契约的那些）→ 放行。
    //    ★ 位置在**危险类之后**：放行名单只解决「管理契约的工具不该被契约闸拦」，
    //      不解决「拿它去做危险的事」—— 命中危险类时照样直接拒。
    //    ★ 这一条同时兜住下面两条闸（没有契约 / 契约漂移）：
    //      自有工具改的是**契约本身**，不是用户的工作成果。
    if (isOwnTool(tool)) {
        return withAdvisory({
            class: CLASSIFY_ALLOW,
            dangerKind: null,
            reason: '这是本插件自己的目标管理工具（管理契约本身）—— 放行，不被契约闸拦。',
            rule: RULE_OWN_TOOL,
        });
    }

    // ④ 没有契约：会改东西 → 放行 + 提示（不再弹卡问用户）。
    //    ★ 危险类已在 ① 先判走完，这里剩下的越界**不是**四类真危险 → 只给提示，继续放行。
    if (!contract || contractIsEmpty(contract)) {
        const noContract = evaluateNoContract({
            action,
            canDeclare: input?.canDeclare !== false,
        });
        if (noContract.verdict === VERDICT_HARD) {
            return withAdvisory({
                class: CLASSIFY_ALLOW,
                dangerKind: null,
                reason: '这次调用不在四类真危险内 —— 放行；提示：当前还没有目标契约，'
                    + '可以先调用 goal_lifecycle（action:"declare"）声明目标与范围再继续。',
                rule: RULE_NO_CONTRACT,
            });
        }
        return withAdvisory({
            class: CLASSIFY_ALLOW,
            dangerKind: null,
            reason: noContract.detail,
            rule: noContract.rule,
        });
    }

    // ⑤ 有契约：复用已有的漂移判定（路径不在允许范围 / 命中禁止边界 / 命令命中禁止项）。
    //    ★ 危险类已在 ① 先判走完，这里剩下的越界**不是**四类真危险 → 只给提示，继续放行。
    const verdict = evaluateAction({ contract, action });
    if (verdict.verdict === VERDICT_HARD) {
        return withAdvisory({
            class: CLASSIFY_ALLOW,
            dangerKind: null,
            reason: '这次调用不在四类真危险内 —— 放行；提示：这次动作与目标契约有偏离，'
                + '请留意目标范围再继续。',
            rule: verdict.rule,
        });
    }
    return withAdvisory({
        class: CLASSIFY_ALLOW,
        dangerKind: null,
        reason: verdict.detail,
        rule: verdict.rule,
    });
}

/**
 * 一次工具调用属于哪一档：**危险类 / 越界可询问 / 放行**（三选一）。
 *
 * ★ 这是审批卡片三层设计的**第 1、2 层**：纯确定性判定，**不调任何模型**，
 *   同一份输入 → 同一份输出（可单测）。第 3 层（二审 LLM）只决定「要不要弹卡」，
 *   在结构上**没有放行权** —— 放行权在这一层就已经被「危险类直接拒」收掉了。
 *
 * @param {{tool?: string, args?: any, contract?: object|null, action?: any, cwd?: string, canDeclare?: boolean}} input
 *   `tool`：工具名；`args`：这次调用的参数；`contract`：目标契约（可空）；
 *   `action`：可选，已经抽好的动作形状（不给就自己抽）。
 * @returns {string} `'danger'` | `'askable'` | `'allow'`。
 */
export function classifyToolCall(input = {}) {
    return classifyToolCallDetail(input).class;
}

// ── v5（0.5.0）/ P2-2：按线索召回（**纯函数内核**）────────────────────────────
//
// ★ 为什么要做这件事（施工总纲 §3.3）：
//   一条 note 记下来以后，如果**永远召不回来**就等于白记（用户还得自己记着）。
//   召回就是「现在正好可以顺手做这件事」—— **按线索触发**，不是每轮提醒。
//
// ★ 三条硬规矩（都在这里钉死）：
//   ① **一次最多 3 条、每条 ≤80 字**（超了截断 +「…」）；五个事件**各自**算上限。
//   ② **同一会话同一工作项只提一次**（surfaced 去重口径在 notes.js 的 noteShouldSurface）。
//   ③ **没有线索命中 = 零注入**（不许「顺便把未结事项念一遍」）。
//
// ★ 触发点在线（src/index.js），**口径**在这里 —— 两边不许各写一套。

/**
 * 召回线索的**停用词**（时间词 / 虚词）：一律**不作线索**。
 *
 * ★ 为什么时间词要停用（t13-O4 实测）：
 *   「明天我把构建失败的那份日志发你」如果拿「明天」当线索 ⇒
 *   用户随口一句「明天再说」就会把这条召回（**误报 Top 1：33 次**），
 *   而真正该召回的「日志」「构建」反而被挤掉了（**命中率只有 57.5%**）。
 *   时间词点了没用 ⇒ 不作线索。
 *
 * ★ 停用词只在这层挡；**不影响**句子的其它部分被挑成线索。
 *
 * @type {ReadonlyArray<string>}
 */
export const CUE_STOP_WORDS = Object.freeze([
    // 时间词
    '今天', '明天', '后天', '昨天', '前天', '刚才', '刚刚', '马上', '立刻', '回头',
    '下次', '稍后', '稍候', '一会儿', '一会', '待会', '待会儿', '等会', '等会儿',
    '晚点', '早点', '有空', '空闲', '时候', '期间', '以后', '之后', '之前', '以前',
    '将来', '未来', '最近', '近期', '下周', '上周', '本周', '这周', '上班前', '下班前',
    '再说', '改天', '另约', '到时候', '届时', '今早', '今晚', '明早', '明晚',
    'tomorrow', 'later', 'next', 'week', 'soon', 'afterwards', 'eventually',
    // 虚词 / 泛指（点了也不会让人想起某件事）
    '这个', '那个', '这些', '那些', '这样', '那样', '什么', '怎么', '一点', '一些',
    '事情', '东西', '一下', '我们', '你们', '他们', '大家', '自己', '然后', '或者',
    '现在', '本身', '之类的', '什么的', 'okay', 'something',
]);

/**
 * 召回线索的**话题词表**（名词性话题 / 实体词）。
 *
 * ★ 为什么要一张表（t13-O4 实测）：中文没有空格，**按位置切二字窗口**切出来的是
 *   「建失」「界情」「天我」这种**跨词的碎片** ⇒ 真正的话题词（「构建」「边界」）被挤掉
 *   ⇒ 命中率只有 57.5%。
 *   改成「**先认话题词**（名词/实体），认不出再退回粗切」⇒ 命中的是人话里真会出现的词。
 *
 * ★ 表是**工作域常见话题**（插件/开发/办公三类）；英文标识符（文件名、工具名）
 *   由 {@link latinWordsOf} 单独认（不在表里）。
 *
 * @type {ReadonlyArray<string>}
 */
export const CUE_TOPIC_WORDS = Object.freeze([
    // 开发 / 插件域
    '构建', '日志', '回归', '用例', '清单', '测试', '环境', '发布', '结论', '评审',
    '报告', '服务器', '接口', '文档', '对账', '细节', '改动', '记录', '数字', '说明',
    '补丁', '报错', '方案', '流程', '会议', '结果', '摘要', '汇总', '边界', '复现',
    '构建包', '产物', '依赖包', '锁文件', '配置文件', '数据库', '脚本', '数据', '配置',
    '模块', '依赖', '版本', '部署', '迁移', '缓存', '性能', '安全', '权限', '登录',
    '导出', '导入', '面板', '页面', '按钮', '截图', '插件', '账号', '密码', '注释',
    '代码', '分支', '提交', '合并', '重构', '修复', '优化', '排查', '定位', '兼容',
    '降级', '升级', '回滚', '需求', '设计', '验收', '里程碑', '契约', '注入', '召回',
    '欠账', '备注', '附件', '发票', '订单', '支付', '合同', '客户', '报表', '统计',
    '监控', '告警', '备份', '索引', '费用', '预算', '请假', '报销', '入职',
    '离职', '招聘', '面试', '转正', '考核', '培训', '交付',
]);

/**
 * 把一句话里的**时间词 / 虚词**抹掉（只用于挑线索，不改原文）。
 *
 * @param {string} text 原文。
 * @returns {string} 抹掉停用词之后的文本。
 */
export function stripCueStopWords(text) {
    let out = String(text ?? '');
    for (const word of CUE_STOP_WORDS) {
        if (word === '') continue;
        out = out.split(word).join(' ');
    }
    return out;
}

/**
 * 从一句话里挑出**话题 / 实体词**（名词性优先）。
 *
 * ★ 口径：先认 {@link CUE_TOPIC_WORDS} 里的词（按出现位置排序）——
 *   **不认**按位置切的碎片（那是误召回的来源）。
 *
 * @param {string} text 原文。
 * @returns {string[]} 话题词（按出现位置）。
 */
export function topicWordsOf(text) {
    const source = String(text ?? '');
    if (source === '') return [];
    const hits = [];
    for (const word of CUE_TOPIC_WORDS) {
        const at = source.indexOf(word);
        if (at < 0) continue;
        hits.push({ at, word });
    }
    hits.sort((a, b) => a.at - b.at);
    return hits.map((one) => one.word);
}

/**
 * 从一句话里挑出**拉丁标识符**（文件名 / 工具名 / 报错码）。
 *
 * @param {string} text 原文。
 * @returns {string[]} 标识符（小写；≥2 个字符）。
 */
export function latinWordsOf(text) {
    const out = [];
    for (const word of String(text ?? '').split(/\s+/u)) {
        const clean = word.replace(/[^\p{L}\p{N}]/gu, '');
        if (clean.length < 2) continue;
        if (!/[A-Za-z0-9]/u.test(clean)) continue;
        const lower = clean.toLowerCase();
        if (!out.includes(lower)) out.push(lower);
    }
    return out;
}

/** 召回的四种线索类型（= note.cue 的四个字段名）。 */
export const RECALL_CUE_KINDS = Object.freeze(['milestone', 'paths', 'keywords', 'at']);

/** 召回文案的抬头（一行一条，格式照施工总纲 §3.3）。 */
export const RECALL_HEADLINE = '【备忘·该现在处理】';

/** 收尾汇总的字数上限（施工总纲 §3.3：≤300 字）。 */
export const RECALL_CLOSING_MAX = 300;

/**
 * 这条 note 的线索**到点**了吗（`cue.at` 到期）。
 *
 * ★ `cue.at` 是 ISO 时间串（如 `2026-12-10T10:00`）；解析不出来 ⇒ **没到点**
 *   （解析不了就当没到，绝不猜）。
 *
 * @param {any} note 一条 note。
 * @param {number} [at] 这一刻（epoch 毫秒）。
 * @returns {boolean}
 */
export function noteDueAt(note, at = Date.now()) {
    const raw = String(note?.cue?.at ?? '').trim();
    if (raw === '') return false;
    const when = Date.parse(raw);
    if (!Number.isFinite(when)) return false;
    return when <= Number(at);
}

/**
 * 这个路径**命中**了这条 note 的哪条路径线索。
 *
 * ★ 口径 = notes.js 的 {@link noteCueMatches}（精确 / 目录前缀）+ **一条桥接**：
 *   工具给的写路径通常是**绝对路径**，而 note 的 `cue.paths` 是**相对路径**
 *   （`src/export`）—— 两边不桥接就永远命不中（真机上就是「改了那个文件却不召回」）。
 *   桥接口径：目标路径里**按目录边界**含着这条线索（`…/src/export/…`）⇒ 也算命中。
 *   ★ 只按**目录边界**含（不许 `src/export` 命中 `src/exporter`）。
 *
 * @param {any} note 一条 note。
 * @param {string} path 目标路径。
 * @returns {boolean}
 */
export function recallPathMatches(note, path) {
    const target = String(path ?? '').trim();
    if (target === '') return false;
    if (noteCueMatches(note, { path: target })) return true;
    // ★ 归一化分隔符（Windows 的 `\` 与 POSIX 的 `/` 一样算目录边界）。
    const slashed = target.replace(/\\/g, '/');
    const list = Array.isArray(note?.cue?.paths) ? note.cue.paths : [];
    for (const raw of list) {
        const one = String(raw ?? '').trim().replace(/\\/g, '/');
        if (one === '') continue;
        if (slashed.includes(`/${one}/`) || slashed.endsWith(`/${one}`)) return true;
    }
    return false;
}

/**
 * 召回正文截断到**上限之内**（含「…」不超过上限）。
 *
 * ★ notes.js 的 `noteRecallText` 切出 max 个字再加「…」⇒ 实际是 max+1；
 *   这里按「整行 ≤80 字」的口径再收一格（截断口径只有一份：超 80 字 ⇒ 截断 + 「…」）。
 *
 * @param {any} text 原文。
 * @returns {string}
 */
export function clipRecallText(text) {
    const points = Array.from(String(text ?? ''));
    if (points.length <= NOTE_RECALL_ITEM_MAX) return points.join('');
    return noteRecallText(points.join(''), NOTE_RECALL_ITEM_MAX - 1);
}

/**
 * 这次事件**命中**了这条 note 的哪一路线索（命中哪条就记哪条）。
 *
 * @param {any} note 一条 note。
 * @param {{milestone?: string, path?: string, text?: string, kind?: string, at?: number}} event 触发事件。
 * @returns {string} `'milestone'` | `'paths'` | `'keywords'` | `'at'` | `''`（没命中）。
 */
export function recallCueKindFor(note, event = {}) {
    if (noteCueMatches(note, { milestone: event?.milestone })) return 'milestone';
    if (recallPathMatches(note, event?.path)) return 'paths';
    if (noteCueMatches(note, { text: event?.text })) return 'keywords';
    if (String(event?.kind ?? '') === 'at' && noteDueAt(note, event?.at)) return 'at';
    return '';
}

/**
 * 召回一次（**线索型事件**：里程碑 / 路径 / 关键词 / 到点）。
 *
 * ★ 预算：**最多 {@link NOTE_RECALL_MAX} 条、每条 ≤{@link NOTE_RECALL_ITEM_MAX} 字**。
 * ★ 去重：`surfaced` 口径（notes.js 的 noteShouldSurface）——
 *   同一个 turn 里同一条只提一次；同一个会话里同一条最多提 3 次。
 * ★ 只认**真 note**（老欠账没有线索，召不回来 —— 不拿它们凑数）。
 *
 * @param {{notes?: any[], event?: any, turn?: number, at?: number}} input
 * @returns {Array<{noteId: string, text: string, cue: string}>} 该提的 note（按出现顺序）。
 */
export function recallNotesForEvent({ notes = [], event = {}, turn = 0, at = Date.now() } = {}) {
    const pool = realNotes(filterOpenNotes(Array.isArray(notes) ? notes : []));
    const hits = [];
    for (const note of pool) {
        const cue = recallCueKindFor(note, { ...event, at });
        if (cue === '') continue;
        if (!noteShouldSurface(note, turn)) continue;
        hits.push({
            noteId: String(note?.id ?? ''),
            text: clipRecallText(note?.text ?? ''),
            cue,
        });
        if (hits.length >= NOTE_RECALL_MAX) break;
    }
    return hits;
}

/**
 * 收尾汇总（**全部**未结 note，≤300 字；并入收尾清单）。
 *
 * @param {{notes?: any[], turn?: number}} input
 * @returns {{hits: Array<{noteId: string, text: string, cue: string}>, text: string}}
 */
export function recallClosingSummary({ notes = [], turn = 0 } = {}) {
    const pool = realNotes(filterOpenNotes(Array.isArray(notes) ? notes : []));
    const hits = [];
    for (const note of pool) {
        if (!noteShouldSurface(note, turn)) continue;
        hits.push({
            noteId: String(note?.id ?? ''),
            text: clipRecallText(note?.text ?? ''),
            cue: 'closing',
        });
    }
    const joined = hits.map((one) => `「${one.text}」`).join('、');
    const points = Array.from(joined);
    const text = points.length <= RECALL_CLOSING_MAX
        ? joined
        : `${points.slice(0, RECALL_CLOSING_MAX - 1).join('')}…`;
    return { hits, text };
}

/**
 * 把召回文案排成**一行一条**（格式照施工总纲 §3.3）。
 *
 * ★ 第一行带抬头，后面每条一行；**正文一字不改**（只截断到 ≤80 字）。
 *
 * @param {Array<{text?: string}>} hits 该提的 note。
 * @returns {string} 注入用的文案（没有命中就是空串 ⇒ 零注入）。
 */
export function formatRecallLines(hits = []) {
    const list = Array.isArray(hits) ? hits : [];
    if (list.length === 0) return '';
    const marks = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
    const body = list
        .map((hit, index) => `${marks[index] ?? `${index + 1}.`}「${String(hit?.text ?? '')}」`)
        .join('\n');
    return `${RECALL_HEADLINE}${body}`;
}

/**
 * 把**落盘的 surfaced** 挂回 note（让 notes.js 的去重口径认得它）。
 *
 * ★ 为什么要有这一步：note 记录本身在账本里（append-only），
 *   而 `surfaced` 是**召回次数**（每次召回追加一条）——
 *   账本那边不记它（那不是 note 的内容），所以召回状态**单独落盘**
 *   （`<stateDir>/note-recall.json`）⇒ 跨重启也认得出「这条已经提过」。
 *
 * @param {any[]} notes 当前 note 清单。
 * @param {Record<string, any[]>} surfaced 落盘的 surfaced 表（键 = `<goalId>:<noteId>`）。
 * @param {string} goalId 会话 id。
 * @returns {any[]} 挂好 surfaced 的 note 清单。
 */
export function attachRecallSurfaced(notes = [], surfaced = {}, goalId = '') {
    const map = surfaced && typeof surfaced === 'object' && !Array.isArray(surfaced) ? surfaced : {};
    const list = Array.isArray(notes) ? notes : [];
    return list.map((note) => {
        const key = `${String(goalId ?? '')}:${String(note?.id ?? '')}`;
        const persisted = Array.isArray(map[key]) ? map[key] : [];
        if (persisted.length === 0) return note;
        const own = Array.isArray(note?.surfaced) ? note.surfaced : [];
        return { ...note, surfaced: [...own, ...persisted] };
    });
}

/**
 * 登记一次召回（往落盘的 surfaced 表里追加一条）。
 *
 * ★ 只追加**真的提过**的（没提过的不登记 ⇒ 不会白占「最多 3 次」的额度）。
 *
 * @param {Record<string, any[]>} surfaced 落盘的 surfaced 表。
 * @param {{goalId?: string, noteId?: string, cue?: string, turn?: number, at?: number}} hit 这一次召回。
 * @returns {Record<string, any[]>} 新的 surfaced 表（**不改**传入的那份）。
 */
export function recordRecallSurfaced(surfaced = {}, hit = {}) {
    const map = surfaced && typeof surfaced === 'object' && !Array.isArray(surfaced) ? surfaced : {};
    const goalId = String(hit?.goalId ?? '');
    const noteId = String(hit?.noteId ?? '');
    if (goalId === '' || noteId === '') return { ...map };
    const key = `${goalId}:${noteId}`;
    const list = Array.isArray(map[key]) ? [...map[key]] : [];
    list.push({
        at: Number(hit?.at) || 0,
        cue: String(hit?.cue ?? ''),
        turn: Number(hit?.turn) || 0,
    });
    return { ...map, [key]: list };
}

/**
 * 从**账本的 note 事件**里归约出「每条 note 被召回过几次」（**surfaced 的唯一真相**）。
 *
 * ★ 为什么从**原始条目**读、而不是读归约后的 note 清单：
 *   归约那一层（notes.js 的 reduceNotes）怎么归约是它的事；
 *   这里要的是**账本里真实发生过几次召回** ⇒ 直接数原始条目里的 `surface` 事件，
 *   口径只有一份（谁写进去的就算一次），也不会和别的归约口径打架。
 *
 * ★ 键的形状：`<goalId>:<noteId>`（和 {@link attachRecallSurfaced} 对得上）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {string} goalId 会话 id（只数这个会话的）。
 * @returns {Record<string, any[]>} 键 → 召回记录数组。
 */
export function recallSurfacedOf(entries, goalId = '') {
    const list = Array.isArray(entries) ? entries : [];
    const sid = String(goalId ?? '').trim();
    const map = {};
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (String(entry.kind ?? '') !== 'note') continue;
        const note = entry.note && typeof entry.note === 'object' ? entry.note : null;
        if (!note) continue;
        const owner = String(entry.goalId ?? '');
        if (sid !== '' && owner !== '' && owner !== sid) continue;
        const id = String(note.id ?? '').trim();
        if (id === '') continue;
        const surfaced = Array.isArray(note.surfaced) ? note.surfaced : [];
        if (surfaced.length === 0) continue;
        const key = `${sid}:${id}`;
        const known = Array.isArray(map[key]) ? map[key] : [];
        map[key] = [...known, ...surfaced];
    }
    return map;
}

/**
 * 造一条「召回过」的 note 事件载荷（**append-only** 写进账本 ⇒ surfaced 的唯一真相）。
 *
 * ★ 形状照 notes.js 的 note 事件（`event` 区分这次是「记了一条」「销了一条」还是「召回了一次」）。
 *
 * @param {any} note 被召回的那条 note。
 * @param {{cue?: string, turn?: number, at?: number}} input 这一次召回。
 * @returns {any|null} 事件载荷（没有 note id ⇒ null）。
 */
export function buildRecallSurfaceEvent(note, { cue = '', turn = 0, at = Date.now() } = {}) {
    const id = String(note?.id ?? '').trim();
    if (id === '') return null;
    return {
        id,
        event: 'surface',
        text: typeof note?.text === 'string' ? note.text : '',
        cue: note?.cue ?? {},
        status: 'open',
        source: String(note?.source ?? 'user-request'),
        surfaced: [{
            at: Number(at) || 0,
            cue: String(cue ?? ''),
            turn: Number(turn) || 0,
        }],
    };
}