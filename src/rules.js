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
 *   只读动作（读文件 / 搜索 / 查会话 / goal_history …）在这道闸前**永远放行**：
 *   读一读不需要先立规矩，写东西才需要。
 *
 * 路径语义与 AgentTeams 的 inScope 同款：
 *   - 分隔符归一化（`\` → `/`，去掉多余的 `./` 与重复斜杠）；
 *   - `**` 后缀做**前缀匹配**：`src/**` 命中 `src/a.js`、`src/a/b.js`，不命中 `srca/x`；
 *   - `**` 单独出现 = 命中一切；
 *   - 其余按整串精确匹配。
 *
 * @module dsh-goal-board/rules
 */

import { contractIsEmpty } from './ledger.js';

/** 规则名：写类动作的目标路径不在允许范围内。 */
export const RULE_PATH_NOT_ALLOWED = 'path-not-allowed';
/** 规则名：目标路径命中禁止边界。 */
export const RULE_PATH_DENIED = 'path-denied';
/** 规则名：命令文本命中禁止关键词。 */
export const RULE_COMMAND_DENIED = 'command-denied';
/** 规则名：没有目标契约就改了东西（先声明目标）。 */
export const RULE_NO_CONTRACT = 'no-contract';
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
 * @typedef {object} Action
 * @property {string} [tool] 工具名。
 * @property {'read'|'write'|'command'|'dispatch'|'manage'|'other'} [kind] 动作类别。
 * @property {string} [path] 目标路径。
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
 * 归一化路径：分隔符统一成 `/`，去掉开头的 `./`、重复斜杠与结尾斜杠。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizePath(value) {
    if (typeof value !== 'string') return '';
    let out = value.replace(/\\/g, '/').trim();
    while (out.startsWith('./')) out = out.slice(2);
    out = out.replace(/\/{2,}/g, '/');
    if (out.length > 1) out = out.replace(/\/+$/, '');
    return out;
}

/**
 * 一个路径是否匹配一个模式（`**` 后缀 = 前缀匹配）。
 * @param {string} pattern 模式，例如 `src/**`。
 * @param {string} target 目标路径。
 * @returns {boolean}
 */
export function pathMatches(pattern, target) {
    const p = normalizePath(pattern);
    const t = normalizePath(target);
    if (!p || !t) return false;
    if (p === '**') return true;
    if (p.endsWith('**')) {
        const prefix = p.slice(0, -2);
        if (!prefix) return true;
        if (prefix.endsWith('/')) return t.startsWith(prefix);
        return t === prefix || t.startsWith(prefix + '/') || t.startsWith(prefix);
    }
    return p === t;
}

/**
 * 目标路径是否命中模式列表里的任意一条。
 * @param {string[]} patterns
 * @param {string} target
 * @returns {boolean}
 */
export function matchesAnyPath(patterns, target) {
    if (!Array.isArray(patterns)) return false;
    return patterns.some((pattern) => pathMatches(pattern, target));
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
 */
const DISPATCH_TOOL_PATTERN = /^(agent_teams_|subagent$|subagent_fork$|workflow$|send_message$|interrupt_agent$)/;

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
 * 其它一律当只读放行：读文件、搜索、查会话、看日志、goal_history …
 *
 * @param {Action} action
 * @returns {boolean}
 */
export function isMutatingAction(action) {
    const act = action ?? {};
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
    // 路径键：宿主不同工具叫法不一样（path / file / file_path / filePath …）。
    // ★ `file_path` 必须在内：write / edit 工具用它 —— 认不出路径，那个动作会被
    //   当成「其它」放过去（真机 bug：无契约时 write 写文件成功了）。
    const path = pick(args, ['path', 'file', 'file_path', 'filePath', 'filepath', 'filename', 'target'])
        || pick(execution, ['path', 'file', 'file_path', 'filePath']);
    const command = pick(args, ['command', 'cmd', 'shell', 'script'])
        || pick(execution, ['command', 'cmd']);
    let kind = 'other';
    if (path && isWriteTool(tool)) kind = 'write';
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
    const path = normalizePath(act.path);
    const command = typeof act.command === 'string' ? act.command : '';

    // ① 命中 deny 的路径
    for (const pattern of deny) {
        if (path && pathMatches(pattern, path)) {
            return {
                verdict: VERDICT_HARD,
                rule: RULE_PATH_DENIED,
                detail: `目标路径 ${path} 命中了你写下的禁止边界「${pattern}」。`,
            };
        }
    }

    // ② 写类动作的路径不在 allow 里
    if (path && isWriteKind(act.kind) && allow.length > 0 && !matchesAnyPath(allow, path)) {
        return {
            verdict: VERDICT_HARD,
            rule: RULE_PATH_NOT_ALLOWED,
            detail: `写操作的目标路径 ${path} 不在允许范围（${allow.join('、')}）里。`,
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
 * 这道闸管的是**有没有契约**，不是契约里写了什么：
 *   - 会改东西的动作（写文件 / 跑命令 / 派活 / 装卸插件 / 改宿主状态）→ **hard 拒绝**；
 *   - 只读动作 → **永远放行**（读一读不需要先立规矩）。
 *
 * @param {{action: Action}} input
 * @returns {Verdict}
 */
export function evaluateNoContract({ action } = {}) {
    const act = action ?? {};
    if (!isMutatingAction(act)) {
        return {
            verdict: VERDICT_OK,
            rule: RULE_NONE,
            detail: '只读动作：没有目标契约也放行。',
        };
    }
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
