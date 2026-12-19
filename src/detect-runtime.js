/**
 * 检测运行层（2026-12-19 v4：空转只提醒、不拦不停）—— 把活动采集 / 消息结算 / 空转判定接成一个运行层。
 *
 * ★ 它是什么：
 *   `src/activity.js`（采活动）、`src/message-state.js`（消息生命周期）、
 *   `src/idle-v2.js`（空转判定：等待/终态豁免 + 多窗口燃烧率）都是**纯判定内核**。
 *   本文件收事件 → 跑判定 → 在「同一段连续 idle 第一次为真」时给出 `idleReminder`（空转软提示原文）
 *   → 每次判定写审计（`<stateDir>/sentinel/audit.jsonl`）。
 *
 * ── v4 硬约束（2026-12-19 合流契约）──────────────────────────────────────────
 *   ① **状态只写自己的目录**：本文件只写 `<stateDir>/sentinel/audit.jsonl` 与
 *      `<stateDir>/sentinel/messages/` 的消息状态；**绝不写老账本目录**（本文件不 import `src/ledger.js`）。
 *   ② **fail-open**：所有 IO 与判定都包在 try/catch 里 —— 读不出来按空处理、写失败只 `warn` 一句、
 *      判定崩了就当「不判定、不注入」，**绝不能让宿主这一轮崩掉**。
 *   ③ **只产信号，不注入**：注入动作由接线层（`src/index.js`）在下一个 pre-step 做，并由接线层按
 *      `soft.idle.enabled` 决定注不注入；本层**不再有注入门**（旧的按回合归属表已删除）。
 *   ④ **只有一种判定**：空转 = 层1 等待（宿主报 running 子代理 > 0）/ 层2 终态 豁免 +
 *      层4 多窗口燃烧率（长窗 8 轮燃烧率 > 0.6 且短窗最近 1 轮仍无推进，恢复阈值 0.3）+ 迟滞。
 *   ⑤ **同一段连续 idle 只产一次提醒**：`idleReminder` 非空只出现在这一段第一次判 `idle` 的那一回合；
 *      一旦判定不再是 idle（恢复 / 等待 / 终态）立即复位，下一新段重新一次。
 *      **没有** stop / escalate / 提示次数 / 冷却 / 节奏档位。
 *   ⑥ **消息提醒不再注入**：消息生命周期照常结算并写审计，但 v4 不再产出「未处理消息」提醒文本。
 *   ⑦ **不落原文**：活动对象里只有指纹（`src/activity.js` 的硬约束），本层不把原文写进审计。
 *
 * ── 推进标记（`idle-v2` 的 `advance` 口径）────────────────────────────────
 *   `idle-v2` 的窗口推进表自己算不出「写落地 / 新读数」——因为活动对象里只有指纹，
 *   没有路径、没有原文。所以本层**显式给每一轮打推进标记**（`idle-v2` 文件头说：
 *   「采集层已经算好推进标记时，**以它为准**」）。口径：
 *   | 情形                                    | 算推进吗 |
 *   |-----------------------------------------|----------|
 *   | 工具调用**成功**（含写类**落地**）       | ✅       |
 *   | 写类工具调用**没落地**（失败/被拦）     | ❌       |
 *   | 派活类工具调用                          | ✅       |
 *   | 提问类工具调用                          | ✅       |
 *   | 本回合**有用户输入**且给出了非空正文    | ✅       |
 *   | 只有正文、**没有**用户输入（自说自话）  | ❌       |
 *   ★ 「有用户输入 + 正文」算推进，是因为那正是消息生命周期的 ① 号证据
 *     （正文回答 ⇒ 已处理）；「没用户输入只有正文」= 自说自话，**不算**推进
 *     （否则燃烧率少算这一类无推进轮）。
 *   ★★ t84（F2）改了一条：**写类工具不再「一票通过」**。
 *     采集层的 `wrote` 只说「这个工具**能**写东西」（`ops_bash` 也在内），
 *     它**不说明写成了** —— 真机上「连着跑四次同一条失败命令」每一次都算「有推进」
 *     ⇒ 层4 的燃烧率**恒为 0**（层4 等于没接线）。现在写类**落地**才算推进
 *     （= 那次调用成功），与总纲 §8.4「没有新写入 ⇒ 无推进轮」一致。
 *
 * ── 回合 → 多轮（t84 F2；2026-12-19 起只服务层4 多窗口燃烧率）────────────────
 *   采集层的「一个回合」= **一个用户回合**（同一用户回合的多个模型步共享一个回合号）。
 *   ⇒ 一回合只成一轮的话，真机那「4 次同一失败动作」全挤在一轮里 ⇒ 只能算 1 个无推进轮
 *     ⇒ 层4 的燃烧率在真机上**永远打不中**（t63 实测：燃烧率恒为 0）。
 *   ⇒ 本层把**一个活动回合拆成多轮**：每个工具调用一轮 + 一轮正文。
 *   ★ `userTurn` / `userInput` 字段仍保留在 round 形状里（供采集/回放读取）；
 *     判定内核现在只按推进标记与结果指纹算燃烧率（层3 已于 2026-12-19 删除）。
 *   ★ `userInput` 在同一活动回合的每一轮上都取同一个值（保持 round 形状口径一致）。
 *
 * ── 打断补记（t84 F3）──────────────────────────────────────────────────────
 *   宿主在「用户打断模型」那条路径上不发 `agent/turn-stopping` ⇒ 下一回合开始前补判一次
 *   （审计行标 `interrupted:true`，走同一条判定路径）。
 *
 * ── 与其他检测器的分工（2026-12-19 v4）──────────────────────────────────────
 *   工具连续同错 / 循环检测由 `src/interrupt.js` 的记录器实现（只提醒不拦）；
 *   文本重复由 `src/stream-breaker.js` 实现（硬截断是唯一会停的项）；
 *   空转软文案与文本重复两句都来自 `src/round-control-soft.js`。本层与它们互不读配置。
 *
 * ── 审计（`<stateDir>/sentinel/audit.jsonl`，一次回合两行）────────────────────
 *   · `kind`：`message`（消息生命周期）/ `idle`（空转判定）；只作诊断，不控制注入。
 *   · `action`：`message` 行恒 `none`（v4 不再注入消息提醒）；`idle` 行 `inject` = 本次产出了
 *     `idleReminder` 信号（由接线层按 `soft.idle.enabled` 决定注不注入），否则 `none`。
 *   · `reason` / `evidence` / `at` / `turnNo`：离线对齐用；写失败只 warn、不抛。
 *
 * ── 接线契约（v4）──────────────────────────────────────────────────────────
 *   · **pre-step**：`runtime.onUserMessage(payload, { runningSubagents })` 开回合 / 补记。
 *   · **tools/pre-execute、tools/result、session/event**：`onToolCall` / `onAssistantText` 采集。
 *   · **turn-stopping**：`const decision = runtime.onTurnEnd(payload, { runningSubagents, pendingQuestions, pendingTasks })`；
 *     `decision.idleReminder` 非空 ⇒ 这一段连续空转第一次要提醒；接线层按 `soft.idle.enabled`
 *     决定是否在下一个 pre-step 以 `round-control` 注入（**不经步级/回合级注入门**，
 *     否则会丢掉这一段唯一的一次提醒）。
 *   · 本层不再有回合级/步级注入门，也没有注入归属表。
 *
 * ── 已知口径（**如实写在这里**）────────────────────────────────────────────
 *   `activity.js` 的硬约束是**只留指纹**；本层把指纹编成稳定 token 放进
 *   round.calls/results.text 喂给 `idle-v2`。推进口径只依赖：
 *   · 采集层给的 `advance / newDispatch / newQuestion`（来自 tool.ok / dispatched / questioned）；
 *   · 结构信号（新里程碑、新写入落地、新派活、向用户提问）；
 *   · 结果文本里的「新读数 token」（字母 token；工具结果指纹在采集层已稳定化）。
 *   ★★ t101：稳定化在采集层已经做了（`activity.js` 的 `stableResultFingerprint` /
 *     `stableErrorSignature`：耗时、临时路径、时间戳、地址、uuid 在哈希前归一化）。
 *     归一化后的文本不落盘、也不喂回内核。
 *   ⇒ 结论：本层仍偏**保守**（宁可少判，不制造假空转）。
 */

import fs from 'node:fs';
import path from 'node:path';

import {
    createActivityCollector,
    fingerprintText,
    isQuestionTool,
    latestUserTextOf,
    sessionIdOfPayload,
    turnIdOfPayload,
} from './activity.js';
import { createMessageStateStore } from './message-state.js';
import { createIdleV2State, detectIdleV2 } from './idle-v2.js';
import { idleSoftText } from './round-control-soft.js';

// ════════════════════════════════════════════════════════════════════════════
// 常量
// ════════════════════════════════════════════════════════════════════════════

/** 状态子目录名（与 message-state.js 同一个约定）。 */
export const DETECT_STATE_DIR_NAME = 'sentinel';
/** 审计文件名。 */
export const DETECT_AUDIT_FILE_NAME = 'audit.jsonl';
/** 注入来源：本层（新判定）。 */
export const INJECT_SOURCE_SENTINEL = 'sentinel';
/** 审计 kind：消息生命周期。 */
export const DETECT_KIND_MESSAGE = 'message';
/** 审计 kind：空转判定。 */
export const DETECT_KIND_IDLE = 'idle';
/** 审计 action：没有提醒。 */
export const DETECT_ACTION_NONE = 'none';
/** 审计 action：提醒被注入。 */
export const DETECT_ACTION_INJECT = 'inject';
/** 检测器配置文件名（放在 `<stateDir>/sentinel/` 下面）。 */
export const DETECT_CONFIG_FILE_NAME = 'config.json';

/**
 * 检测器配置文件的完整路径（`<stateDir>/sentinel/config.json`）。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @returns {string} 路径（没有状态目录 ⇒ 空串）。
 */
export function detectConfigPath(stateDir) {
    const dir = String(stateDir ?? '').trim();
    if (dir === '') return '';
    return path.join(dir, DETECT_STATE_DIR_NAME, DETECT_CONFIG_FILE_NAME);
}

/**
 * ★★ t34：**老判定（legacy）已下架** ⇒ 旧配置文件自动迁到新判定。
 *
 * ★ 这份配置以前装的是「检测模式」（`active` / `legacy`）——
 *   模式开关已删（用户 2026-12-16 拍板「A 下架老判定」）⇒ 那份配置里的 `mode`
 *   **再没有对应的开关** ⇒ 留着它只会让下一个人以为「还能切回去」。
 *   ⇒ 读到带 `mode` 的旧配置 ⇒ **就地重写、去掉 `mode`**（其余字段原样保留）。
 *
 * ★ 三条硬要求：
 *   ① **幂等**：迁过一次之后再迁 ⇒ 不动文件（`migrated:false`）。
 *   ② **不读坏**：文件不存在 / 坏 JSON / 不是对象 ⇒ **原样不动**，只如实回报原因。
 *   ③ **不抛**：任何异常都降级成回报（不许把插件挂起来的过程弄崩）。
 *
 * @param {string} [stateDir] 插件状态目录。
 * @param {{logger?: any}} [options] 可选 logger。
 * @returns {{migrated: boolean, file: string, reason: string, removedMode: string}} 迁移结果。
 */
export function migrateDetectConfig(stateDir, { logger = console } = {}) {
    const file = detectConfigPath(stateDir);
    if (file === '') return { migrated: false, file: '', reason: 'no-state-dir', removedMode: '' };
    let text = '';
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）。文件不存在是**正常**的（从没切过模式的老用户）。
        if (error?.code !== 'ENOENT') {
            logger?.warn?.(`[dsh-goal-contract] 检测器配置读不出来（保持原样）: ${error?.message ?? error}`);
            return { migrated: false, file, reason: 'unreadable', removedMode: '' };
        }
        return { migrated: false, file, reason: 'absent', removedMode: '' };
    }
    let parsed = null;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        // degrade: 坏 JSON ⇒ **不动它**（坏文件不许被迁移顺手抹掉）。
        logger?.warn?.(`[dsh-goal-contract] 检测器配置不是合法 JSON（保持原样）: ${error?.message ?? error}`);
        return { migrated: false, file, reason: 'invalid-json', removedMode: '' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { migrated: false, file, reason: 'not-object', removedMode: '' };
    }
    if (!Object.prototype.hasOwnProperty.call(parsed, 'mode')) {
        // ★ 幂等：没有 `mode` ⇒ 已经是新格式（或本来就没有这份配置）⇒ 什么都不做。
        return { migrated: false, file, reason: 'already-migrated', removedMode: '' };
    }
    const removedMode = String(parsed.mode ?? '');
    const next = { ...parsed };
    delete next.mode;
    const payload = JSON.stringify(next, null, 2);
    const temporary = `${file}.tmp`;
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(temporary, payload, 'utf8');
        fs.renameSync(temporary, file);
    } catch (error) {
        // degrade: 临时文件路线失败 ⇒ 退回直写（Windows 上 rename 到已存在的文件偶尔会失败）。
        try {
            fs.unlinkSync(temporary);
        } catch {
            // degrade: 临时文件删不掉不算事（直写那条路照样能走）。
        }
        try {
            fs.writeFileSync(file, payload, 'utf8');
        } catch (directError) {
            // degrade: 写不进去 ⇒ 保持原样（老配置原封不动，用户下次还能看见它）。
            logger?.warn?.(`[dsh-goal-contract] 检测器配置迁移写不进去（保持原样）: ${directError?.message ?? directError}`);
            return { migrated: false, file, reason: 'write-failed', removedMode: '' };
        }
    }
    logger?.info?.(
        `[dsh-goal-contract] 检测器的旧配置已迁到现行判定（去掉 mode「${removedMode}」）: ${file}`,
    );
    return { migrated: true, file, reason: 'migrated', removedMode };
}

/**
 * 把指纹编成「只有字母」的稳定 token —— 给 `idle-v2` 当结果文本/读数 token 的来源。
 *
 * ★ 为什么要编而不是直接塞指纹：
 *   结果文本会被 `idle-v2` 的读数分词（`idleV2ReadingTokens`）按「≥2 位数字 / 文件路径 /
 *   标识符 / 哈希」抽 token；直接塞哈希可能因字符形状被误当作路径/哈希。
 *   这里把每个字符编成**两个字母**（26×26 = 676 ≥ ASCII 码）⇒
 *   ① 编码**对 ASCII 指纹是单射的**（不同指纹不会撞）；② 结果里**没有数字**
 *   ⇒ 读 token 口径不受哈希内容干扰。
 *
 * ★ **「单射」的适用范围（t54 复审 F6，别当成无条件成立）**：
 *   编码是 `charCode % 676` ⇒ **码点相差 676 的倍数的两个字符会撞**
 *   （例：`一` 与 `傤` 编码相同）。活动指纹全部是 ASCII
 *   （`activity.js` 生成的是 `u-`/`h-`/`a-`/`r-` 开头的十六进制串）⇒ 实际不受影响。
 *   非 ASCII 输入撞出来的后果是「两个不同结果被看成同一读数」⇒ 少算一次新读数，
 *   方向与本轮目标一致（宁可少判，不制造假空转），但**不构成单射**。
 *
 * @param {unknown} value 任意值（一般是 `activity.js` 的指纹串）。
 * @returns {string} 只有小写字母的稳定 token。
 */
export function encodeFingerprintToken(value) {
    const source = String(value ?? '');
    let out = '';
    for (let i = 0; i < source.length; i += 1) {
        const code = source.charCodeAt(i) % 676;
        out += String.fromCharCode(97 + Math.floor(code / 26));
        out += String.fromCharCode(97 + (code % 26));
    }
    return out;
}

/**
 * 活动回合 → `idle-v2` 的 round 形状（纯函数，可单测）。
 *
 * ★ 这一步是本层的**适配器**：`activity.js` 的回合对象与 `idle-v2` 期望的 round
 *   形状不是一回事（前者是「指纹 + 计数」，后者要 `calls`/`results`/`text`）。
 *
 * ── ★★★ t84（F2）：**一个活动回合拆成多轮**（服务层4 多窗口燃烧率）──────────
 *   真机实测（t63）发现的接线缺口：
 *     ① `activity.js` 的「一个回合」= **一个用户回合**（同一用户回合的多个模型步
 *        共享同一个回合号 ⇒ 采集层只留一份）；
 *     ② 层4 的燃烧率按「轮」统计无推进轮占比（长窗 8 轮、短窗 1 轮）。
 *     ⇒ 以前「一回合 = 一轮」⇒ 真机上一次回合里的多次失败调用**全挤在一轮里**
 *        ⇒ 只能算 1 个无推进轮 ⇒ 层4 的燃烧率恒为 0（每轮都算「有推进」）。
 *   ⇒ 现在：**一个活动回合 → 每个工具调用一轮 + 一轮正文**（无正文时不额外造轮）。
 *   ★ 层3 已于 2026-12-19 整条删除；`userTurn` / `userInput` 字段仍保留在 round 形状里，
 *     但判定内核现在只使用推进标记与结果指纹（不再按用户轮分组做重复统计）。
 *
 * ── `userTurn`（用户轮 id）怎么算 ──────────────────────────────────────────
 *   · **这一回合有真人用户消息** ⇒ 开一个**新的**用户轮（id = 活动回合的 turnId）。
 *   · **这一回合没有真人用户消息**（宿主自动续跑 / 自说自话）⇒ **沿用上一个用户轮**。
 *
 * ── `userInput` 为什么每一轮都填同一个值 ──────────────────────────────────
 *   `userInput` 在同一活动回合的每一轮上都取同一个值（保持 round 形状口径一致，
 *   `activity` 采集层/回放仍可读取）。
 *
 * @param {object[]} turns `collector.listTurns(sessionId)` 的结果。
 * @returns {object[]} `idle-v2` 的 round 列表。
 */
export function buildIdleV2Rounds(turns) {
    const list = Array.isArray(turns) ? turns : [];
    const out = [];
    /** 上一个用户轮 id（没有用户输入的回合沿用它）。 */
    let lastUserTurn = '';
    for (let index = 0; index < list.length; index += 1) {
        const turn = list[index] ?? {};
        const tools = Array.isArray(turn?.tools) ? turn.tools : [];
        const userInput = (Array.isArray(turn?.userMessages) ? turn.userMessages.length : 0) > 0;
        const hasBody = Number(turn?.bodyChars ?? 0) > 0 && turn?.bodyInjected !== true;
        const turnNo = Number.isFinite(Number(turn?.turnNo)) ? Number(turn.turnNo) : -1;
        const startedAt = Number.isFinite(Number(turn?.startedAt)) ? Number(turn.startedAt) : 0;
        // ★ 用户轮 id：有用户输入 ⇒ 新开一个；没有 ⇒ 沿用上一个（见文件头）。
        const own = String(turn?.turnId ?? '').trim() !== ''
            ? String(turn.turnId)
            : ('n' + turnNo + '#' + index);
        const userTurn = userInput ? own : (lastUserTurn !== '' ? lastUserTurn : own);
        lastUserTurn = userTurn;

        // ── ① 工具轮：每次工具调用一轮（同一用户轮内的多个模型步）────────────
        for (let i = 0; i < tools.length; i += 1) {
            const tool = tools[i] ?? {};
            const callId = 'c' + i;
            const calls = [{
                name: String(tool.tool ?? ''),
                args: encodeFingerprintToken(tool.argsFingerprint),
                callId,
            }];
            const results = [];
            if (tool.ok !== null && tool.ok !== undefined) {
                const failed = tool.ok === false;
                results.push({
                    callId,
                    // ★★ t101：喂的是采集层算好的**稳定指纹**（耗时/临时路径/时间戳
                    //   在**哈希之前**就归一化掉了）—— 同一条命令重复跑，喂进去的是同一个键
                    //   ⇒ 层4 的「新读数」不会因为易变内容反复算成推进。
                    // ★★ t102：失败的那次喂「报错签名」（不是结果指纹），成功的那次喂结果指纹。
                    //   ★ 喂进去的是**字母 token**（不是原文）：原文一个字都不出采集层。
                    text: encodeFingerprintToken(failed
                        ? (tool.errorSignature || tool.resultFingerprint || '')
                        : (tool.resultFingerprint || '')),
                    isError: failed,
                });
            }
            const dispatched = tool.dispatched === true;
            const toolOk = tool.ok === true;
            const questioned = isQuestionTool(tool?.tool);
            const toolAt = Number.isFinite(Number(tool.at)) && Number(tool.at) !== 0
                ? Number(tool.at)
                : startedAt;
            out.push({
                turn: turnNo,
                at: toolAt,
                // ★ 用户轮 id（round 形状字段；同一活动回合的这些轮共用一个）。
                userTurn,
                userInput,
                text: '',
                calls,
                results,
                // ★ 推进标记：见文件头「推进标记」一节（**按这一次调用**算，不是按整个回合）。
                //   ★★ t84（F2）：**写类工具要「落地」才算推进** —— 采集层的 `wrote`
                //     只说「这个工具**能**写东西」（`ops_bash` 也在内），它**不说明写成了**。
                //     以前 `wrote` 一票通过 ⇒ 真机上「连着跑 4 次同一条失败命令」每一次都算
                //     「有推进」⇒ 层4 的燃烧率**恒为 0**（层4 在真机上等于没接线）。
                //     现在按文件头的表：写类**落地** = 调用成功 ⇒ 与「工具调用成功」同一条。
                advance: toolOk || dispatched || questioned,
                newDispatch: dispatched,
                newQuestion: questioned,
            });
        }

        // ── ② 正文轮：模型这一回合说的话 ───────────────────────────────────
        //   ★ 没有工具调用时它就是这一回合的**唯一**一轮（与从前「一回合一轮」同形）。
        //   ★ 有工具调用但**没有正文**（被打断 / 只调了工具）⇒ **不额外造一轮**
        //     （空轮会被算成「无推进轮」，白拉低燃烧率）。
        if (tools.length === 0 || hasBody) {
            const bodyAt = Number.isFinite(Number(turn?.bodyAt)) && Number(turn.bodyAt) !== 0
                ? Number(turn.bodyAt)
                : startedAt;
            out.push({
                turn: turnNo,
                at: bodyAt,
                userTurn,
                userInput,
                text: encodeFingerprintToken(turn?.bodyFingerprint),
                calls: [],
                results: [],
                // ★ 推进标记：见文件头「推进标记」一节。
                advance: userInput && hasBody,
                newDispatch: false,
                newQuestion: false,
            });
        }
    }
    return out;
}

/**
 * 给一个 Promise 加**超时**（超时返回兜底值，不抛）。
 *
 * ★ 为什么需要它（t84 F4）：新检测器在回合收尾时要读老账本（算验收完成度、
 *   算本轮增量）。真机上老账本读起来可能很慢（几百毫秒到几十秒），
 *   而**审计必须在这一轮里落盘** —— 不许出现「账本已写、审计长期缺失」。
 *   ⇒ 账本读最多等 `ms` 毫秒；等不到就用调用方给的兜底值（上一轮的缓存），
 *   **审计照写**（宁可判定用旧一点的数据，也不让审计长期缺失）。
 *
 * @param {Promise<any>} promise 要等的 Promise。
 * @param {number} ms 超时毫秒数（<= 0 = 不限时）。
 * @param {any} [fallback] 超时/失败时的兜底值。
 * @returns {Promise<any>} 拿到值（正常）或兜底值（超时/失败）。
 */
export async function withSentinelTimeout(promise, ms, fallback = null) {
    const limit = Number(ms);
    if (!Number.isFinite(limit) || limit <= 0) {
        try {
            return await promise;
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            return fallback;
        }
    }
    let timer = null;
    try {
        const guarded = Promise.resolve(promise).then(
            (value) => ({ ok: true, value }),
            () => ({ ok: false, value: fallback }),
        );
        const timed = new Promise((resolve) => {
            timer = setTimeout(() => resolve({ ok: false, value: fallback }), limit);
            // ★ 不许把宿主进程吊住（定时器只是「等到这一刻为止」的哨兵）。
            if (typeof timer?.unref === 'function') timer.unref();
        });
        const winner = await Promise.race([guarded, timed]);
        return winner?.ok === true ? winner.value : fallback;
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return fallback;
    } finally {
        if (timer !== null) {
            try {
                clearTimeout(timer);
            } catch {
     // degrade: 忽略（清理失败不影响判定）。
                // 忽略（清理失败不影响判定）。
            }
        }
    }
}

// ════════════════════════════════════════════════════════════════════════════
// 运行层
// ════════════════════════════════════════════════════════════════════════════

/**
 * ★★★ t76〈诊断日志封顶〉：`state-route.js`（审计日志的唯一写入口）懒加载用的模块 promise。
 *
 * ★ 为什么是**动态** import：`state-route.js` 反过来 import 本文件（读模式常量），
 *   静态 import 会成环 ⇒ 环一旦成，`state-route.js` 顶层读本文件的常量当场炸（TDZ）。
 *   动态 import 不进静态依赖图 ⇒ 运行期加载时两个模块都已就绪。
 *
 * @type {Promise<any>|null}
 */
let boundedAuditModulePromise = null;

/**
 * 生产路径的写入口加载器（固定同一个函数 —— 缓存按它分格）。
 * @returns {Promise<any>} state-route.js 的模块。
 */
const defaultAuditModuleLoader = () => import('./state-route.js');

/**
 * 加载写入口模块（**缓存为空才加载**；落定后清掉 ⇒ 失败的那次不会被缓存住）。
 *
 * ★ 与 `src/idle-guard.js` 的 `loadLogModuleOnce` **同一口径**（t96）：
 *   注入路径与生产路径都从这里走 ⇒ 「加载器被调用了 N 次」那条断言才是**真断言**。
 *
 * @param {() => Promise<any>} loader 加载器。
 * @returns {Promise<any>} 模块 promise。
 */
function loadAuditModuleOnce(loader) {
    if (boundedAuditModulePromise !== null) return boundedAuditModulePromise;
    const promise = loader();
    boundedAuditModulePromise = promise;
    void promise.then(
        () => { if (boundedAuditModulePromise === promise) boundedAuditModulePromise = null; },
        () => { if (boundedAuditModulePromise === promise) boundedAuditModulePromise = null; },
    );
    return promise;
}

/**
 * 造一个检测运行层。
 *
 * @param {{
 *   stateDir?: string,
 *   now?: () => number,
 *   logger?: any,
 *   ledgerRead?: (() => any)|null,
 *   idleOptions?: object|null,
 *   maxTurns?: number,
 *   milestones?: (() => any)|null,
 *   ownTasks?: (() => any)|null,
 * }} [options] 配置。
 *   ★★ 2026-12-16（t28）：不再有「团队任务 / 团队派活调用」的 provider ——
 *   层1 等待态只认 context.runningSubagents（宿主子代理运行状态接口读到的 running 数）。
 * @returns {object} 运行层（见文件头的接线契约）。
 */
export function createDetectRuntime({
    stateDir = '',
    now = Date.now,
    logger = console,
    ledgerRead = null,
    idleOptions = null,
    maxTurns = 12,
    milestones = null,
    ownTasks = null,
    logModuleLoader = null,
} = {}) {
    const clock = typeof now === 'function' ? now : Date.now;
    const log = logger && typeof logger === 'object' ? logger : console;
    const rootDir = String(stateDir ?? '');
    const sentinelDir = path.join(rootDir, DETECT_STATE_DIR_NAME);
    const auditFile = path.join(sentinelDir, DETECT_AUDIT_FILE_NAME);

    const collector = createActivityCollector({ maxTurns, now: clock });
    const store = createMessageStateStore({ stateDir: rootDir, logger: log, now: clock });

    /**
     * 最近一次审计写的**落地 promise**（t76〈诊断日志封顶〉的显式 flush 暴露点用）。
     *
     * ★ 为什么要有：审计走唯一写入口 `appendBoundedLine`（**异步**）——
     *   「这一行被接受」不代表「已经落盘」。谁要「写完立刻读同一个文件」，
     *   必须先 `await runtime.flushAudit()`（见运行层公开的那个方法）。
     *
     * @type {Promise<void>}
     */
    let pendingAuditWrite = Promise.resolve();

    /**
     * 审计写失败**只报第一次**的闸（t91 F1）。
     *
     * ★ 为什么要有：一回合要写**两行**审计（message + idle）⇒
     *   不加闸的话「写不进去」时**每回合刷 2 条 warn**（实测：第一回合 2 条、第二回合又 2 条）。
     * ★ 口径与 `src/idle-guard.js` 的 `boundedLogModuleWarned` **完全一致**：
     *   只报第一次；**写成功一次就复位**（下次再坏可以再报一句）。
     * ★★ 为什么与 idle-guard 那边**刻意不同**（那边「写不进去」不 warn）：
     *   这边是**正式审计**（一回合两行）⇒ 写不进去要留一句痕迹；
     *   那边是**每回合都写的旁路诊断** ⇒ 每回合 warn 就是刷屏。
     *   但「写入口模块不可用 ⇒ 只报第一次 + 成功后复位」这条口径两边一致。
     * ★★ **作用域：实例级**（每个运行层一份）—— 与 idle-guard 的**模块级**闸（全进程一份）
     *   刻意不同（t96 写清，别让人以为两边一样）：
     *   · idle-guard 的诊断写入口是**模块级函数**（没有实例概念）⇒ 闸只能挂在模块上；
     *   · 这边的审计属于**运行层实例**（每个 stateDir 一份）⇒ 闸挂在实例上，
     *     **多会话/多实例时每个实例各报一次**（各自的听众与生命周期不同）。
     * @type {boolean}
     */
    let auditWriteWarned = false;

    /** @type {Map<string, object>} sessionId → idle-v2 的判定状态。 */
    const idleStates = new Map();
    /**
     * 已经为「当前这段连续 idle」产过软提醒的会话。
     * ★ v4：同一连续 idle 段只产一次 `idleReminder`；一旦判定不再是 idle（恢复 / 等待 / 终态）就删掉，下一新段重新一次。
     * @type {Set<string>}
     */
    const idleStreakReminded = new Set();
    /**
     * 会话 → **还没结算**的回合（`{turnId}`）。
     *
     * ★ 为什么要有（t84 F3）：宿主在「用户打断模型」那条路径上**不发**
     *   `agent/turn-stopping` ⇒ 那一轮既不进审计、也不进消息状态 ——
     *   而它恰恰是**最该提醒**的一轮（模型一声不吭）。
     *   ⇒ 这里记着「开过、但还没收尾」的回合；**下一回合开始前**发现它还没收尾
     *     ⇒ 判定它「被用户打断了」⇒ 按回合结束的口径**补记**一次。
     * @type {Map<string, {turnId: string}>}
     */
    const pendingTurns = new Map();
    /**
     * 记一条 warn（**绝不抛**：logger 自己出问题也不能带崩宿主）。
     *
     * @param {string} text 警告文本。
     * @returns {void}
     */
    function warn(text) {
        try {
            log?.warn?.('[dsh-goal-contract][detect-runtime] ' + String(text ?? ''));
        } catch {
     // degrade: logger 自己也坏了 ⇒ 什么都不做（fail-open 的最后一道）。
            // logger 自己也坏了 ⇒ 什么都不做（fail-open 的最后一道）。
        }
    }

    /**
     * 写一行审计（**写失败只 warn**、绝不抛、绝不影响本回合的判定）。
     *
     * ★★★ t76〈诊断日志封顶〉：改走 `src/state-route.js` 的**唯一写入口** `appendBoundedLine`
     *   （异步追加 + 单文件 10MB × 保留 3 份轮转）—— 以前是**无上限**的同步追加，
     *   每回合两行，真机上跑几天就能把磁盘写满（实测百 MB 级）。
     *   ★ 为什么用**动态** import：`state-route.js` 反过来 import 本文件（读模式常量），
     *     静态 import 会成环 ⇒ 环一旦成，`state-route.js` 顶层读本文件的常量当场炸（TDZ）。
     *     动态 import 不进静态依赖图 ⇒ 运行期加载时两个模块都已就绪。
     *   ★ 写失败只 warn 一句（不抛、不连累这一轮）—— 口径与 `src/idle-guard.js` 一致：
     *     「不许一边警告一边静默」。
     *
     * @param {object} line 审计行（字段齐全由调用方保证）。
     * @returns {boolean} 这一行有没有被接受（落盘是异步的）。
     */
    function appendAudit(line) {
        try {
            const text = JSON.stringify(line);
            // ★ 目录建不出来 ⇒ 跟从前一个口径：warn 一句、不写、不影响本回合的判定。
            //   （写入口自己也会建目录；这里先建一次，是为了把「建不出来」这件事
            //     **当场**看见并 warn —— 异步写入口把写失败吞掉了，调用方看不到。）
            fs.mkdirSync(sentinelDir, { recursive: true });
            // ★★★ t96：注入路径与生产路径**同一个口径**（缓存为空才加载）——
            //   这样「加载器被调用了 N 次」才是**真断言**（t92 复审的覆盖缺口就是这条）。
            const loader = typeof logModuleLoader === 'function' ? logModuleLoader : defaultAuditModuleLoader;
            const loading = loadAuditModuleOnce(loader);
            // ★★★ t76〈诊断日志封顶〉：**显式 flush 暴露点** —— 记住「这一行什么时候真正落盘」。
            //   「这一行被接受」≠「已经落盘」；凡是「写完马上读同一个文件」的地方
            //   （接线层 / 面板 / 离线回放 / 测试）都要先 await `flushAudit()`。
            pendingAuditWrite = loading
                .then(async (mod) => {
                    mod.appendBoundedLine(auditFile, text);
                    // ★ 等它落盘：审计行要在这一轮收尾后尽快在盘上（离线按 `at` 对齐）。
                    await mod.flushBoundedAppends();
                    // ★ 写成功 ⇒ 复位（下次再坏可以再报一句 —— 别一直哑巴）。
                    auditWriteWarned = false;
                })
                .catch((err) => {
                    // ★★ t91 F1：写失败**只报第一次**（一回合写两行审计 ⇒ 不加闸每回合刷 2 条）。
                    //   口径与 `src/idle-guard.js` 的 `boundedLogModuleWarned` 一致。
                    if (auditWriteWarned) return;
                    auditWriteWarned = true;
                    // ★ 写失败只 warn 一句（**不抛、不影响本回合的判定**）——
                    //   原来的同步写也是这个口径：审计写不进去只留一句 warn。
                    warn('审计写失败（不抛、不影响判定）：' + String(err?.message ?? err));
                });
            return true;
        } catch (err) {
     // degrade: ★★ 同一个闸：目录建不出来（写不进去）也只报第一次。
            // ★★ 同一个闸：目录建不出来（写不进去）也只报第一次。
            if (!auditWriteWarned) {
                auditWriteWarned = true;
                warn('审计写失败（不抛、不影响判定）：' + String(err?.message ?? err));
            }
            return false;
        }
    }

    /**
     * 读本回合的账本增量（**只读**；读失败按空处理）。
     *
     * @returns {any} 账本增量（没有就 null）。
     */
    function readLedgerDelta() {
        if (typeof ledgerRead !== 'function') return null;
        try {
            return ledgerRead() ?? null;
        } catch (err) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            warn('账本增量读取失败（按空处理）：' + String(err?.message ?? err));
            return null;
        }
    }

    /**
     * 读一个可选的上下文提供器（失败按空处理）。
     *
     * @param {Function|null} provider 提供器。
     * @param {string} [sessionId] 本回合的会话 id。
     * @returns {any} 读到的值（没有就 null）。
     */
    function readProvider(provider, sessionId = '') {
        if (typeof provider !== 'function') return null;
        try {
            return provider(sessionId) ?? null;
        } catch (err) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            warn('上下文读取失败（按空处理）：' + String(err?.message ?? err));
            return null;
        }
    }


    /**
     * 这一轮**会不会开新回合**？（用来判断上一轮是不是被用户打断了。）
     *
     * ★ 口径与采集层**同一把尺**（`activity.js` 的 `onPreStep`）：
     *   ① 宿主给了回合号 ⇒ 回合号变了就是新回合；
     *   ② 宿主没给回合号 ⇒ 按「有没有**新的真人**用户消息」判
     *     （注入消息不算 —— 采集层用 `latestUserTextOf`，它跳过注入消息）。
     *
     * @param {any} payload 宿主事件负载（pre-step）。
     * @param {string} sessionId 会话 id。
     * @param {{turnId: string}} pending 上一轮（还没结算的那一轮）。
     * @returns {boolean} true = 这一轮会开新回合（⇒ 上一轮没收到 turn-stopping）。
     */
    function willStartNewTurn(payload, sessionId, pending) {
        try {
            const explicit = turnIdOfPayload(payload);
            if (explicit !== '') return explicit !== pending.turnId;
            const turn = collector.getTurn(sessionId, pending.turnId);
            const known = new Set((Array.isArray(turn?.userMessages) ? turn.userMessages : [])
                .map((one) => String(one?.fingerprint ?? '')));
            const latest = latestUserTextOf(payload?.decision?.messages ?? payload?.messages);
            return latest !== '' && !known.has(fingerprintText(latest, 'u'));
        } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
            return false;
        }
    }

    /**
     * 补记**被用户打断**的那一轮（t84 F3）。
     *
     * ★ 病根（t63 真机实测）：网页上点「停止生成」打断一轮 ⇒ 宿主**不发**
     *   `agent/turn-stopping` ⇒ 那一轮既没有审计、也没有消息状态 ——
     *   而它恰恰是最该提醒的一轮（模型一声不吭 ⇒ 用户那句话没人处理）。
     *   ⇒ 办法：**下一回合开始前**发现「上一轮还开着（没结算过）」⇒ 按回合结束
     *     的口径**补判一次**（审计 + 消息状态 + 提醒都照常出）。
     *   ★ 补记走的是**同一条判定路径**（`onTurnEnd`），不是另写一份判定 ——
     *     否则两套口径迟早漂。
     *   ★ 补记时**账本增量取空**：那一轮的增量从来没算过（增量是按回合结算时算的），
     *     拿上一轮的增量来判就是**拿别的回合的证据判这一轮** ⇒ 宁可少一条证据。
     *
     * ★★ t17：补记回合与正常收尾回合使**同一份**「正在运行的子代理数」——
     *   接线层在确实要补记时（先问 `api.willBackfillInterruptedTurn`）用与正常收尾
     *   同一个 `readRunningSubagents` 口径/超时/树根限制读取，再通过 `context.runningSubagents`
     *   传进来；本函数原样转交给 `api.onTurnEnd` 的 `interrupted: true` 上下文。
     *   不传 / 读不到 / 超时 ⇒ `undefined`/`null` ⇒ 由 onTurnEnd 归 0（不冒充等待；旧行为不变）。
     *
     * @param {any} payload 宿主事件负载（pre-step）。
     * @param {{runningSubagents?: number|null}} [context] 补记回合的上下文（可选）。
     * @returns {object|null} 补记的判定结果（没补记给 null）。
     */
    function backfillInterruptedTurn(payload, context = {}) {
        try {
            const sessionId = sessionIdOfPayload(payload);
            if (sessionId === '') return null;
            const pending = pendingTurns.get(sessionId);
            if (!pending) return null;
            if (!willStartNewTurn(payload, sessionId, pending)) return null;
            pendingTurns.delete(sessionId);
            // ★ 按回合结束的口径补判那一轮（`turnId` 指名要补哪一轮）。
            // ★★ t17：runningSubagents 随 context 传给 onTurnEnd 的空转判定（层1 等待态唯一来源）；
            //   缺省 undefined ⇒ 与旧行为一致（按 0 处理、不冒充等待）。
            return api.onTurnEnd({ sessionId, turnId: pending.turnId }, {
                interrupted: true,
                runningSubagents: context?.runningSubagents,
            });
        } catch (err) {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
            warn('打断补记失败（忽略，不影响这一轮）：' + String(err?.message ?? err));
            return null;
        }
    }

    /**
     * 空判定结果（fail-open 的返回值形状）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {object} 空判定结果。
     */
    function emptyDecision(sessionId = '') {
        return {
            sessionId: String(sessionId ?? ''),
            turnId: '',
            turnNo: 0,
            at: 0,
            injected: false,
            source: '',
            text: '',
            kind: '',
            idleReminder: '',
            verdict: '',
            layer: 0,
            action: DETECT_ACTION_NONE,
            reason: '',
            evidence: [],
            message: { handled: [], noAction: [], continued: [], reminder: null, escalated: [] },
            idle: null,
        };
    }

    /**
     * 运行层的公开接口（接线层按宿主事件调）。
     *
     * ★ 为什么是 `const api = {...}` 而不是直接 `return {...}`：
     *   「打断补记」（t84 F3）要**回头调**本层的 `onTurnEnd` ——
     *   用 `api.onTurnEnd(...)` 调，不依赖 `this`（谁把方法解构出来都不会出事）。
     * @type {object}
     */
    const api = {
        // ── 事件入口（接线层按宿主事件调）──────────────────────────────

        /**
         * ★★ t17：这次 `onUserMessage(payload)` 会不会补记上一轮（被打断的那一轮）？
         *
         * 接线层在 pre-step 里**先问这一句**：只有返回 true 才按需读取运行中子代理数
         * （见 {@link readRunningSubagents} 的同一口径/超时），普通 pre-step 不做无谓查询。
         * 纯只读：不改 pendingTurns、不开新回合、不消费任何状态。
         *
         * @param {any} payload 宿主事件负载（pre-step）。
         * @returns {boolean} true = 这一次 onUserMessage 会触发补记。
         */
        willBackfillInterruptedTurn(payload) {
            try {
                const sessionId = sessionIdOfPayload(payload);
                if (sessionId === '') return false;
                const pending = pendingTurns.get(sessionId);
                if (!pending) return false;
                return willStartNewTurn(payload, sessionId, pending);
            } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                return false;
            }
        },

        /**
         * 用户消息进来（`agent/pre-step` 之后）。
         *
         * ★ t84 F3：**先补记上一轮**（被打断的那一轮），再开新回合 ——
         *   顺序不能反：补记要拿上一轮的用户原话（采集层在开新回合时会把原话清掉）。
         * ★★ t17：可选第二参数 `context` 只在**确实补记**时转交给 `onTurnEnd`：
         *   `{ runningSubagents?: number|null }` —— 接线层（src/index.js 的 pre-step）先用
         *   {@link api.willBackfillInterruptedTurn} 判断会不会补记，会补记才用与正常收尾
         *   **同一个** `readRunningSubagents` 口径/超时/树根限制读取，再把 running 数传进来，
         *   使补记回合同样命中空转层1 等待态（子代理活跃时不判空转、不提示、不拦截）。
         *   不传 context 的旧调用（测试 / 回放 / 脚本）完全向后兼容：runningSubagents 缺失
         *   ⇒ onTurnEnd 按 0 处理（不冒充等待）。本方法仍**同步**返回补记判定结果或 null。
         *
         * @param {any} payload 宿主事件负载。
         * @param {{runningSubagents?: number|null}} [context] 补记上下文（可选）。
         * @returns {object|null} 补记的判定结果（这一轮没补记就给 null）。
         */
        onUserMessage(payload, context = {}) {
            let backfilled = null;
            try {
                backfilled = backfillInterruptedTurn(payload, context);
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn('打断补记失败（忽略）：' + String(error?.message ?? error));
                backfilled = null;
            }
            try {
                const opened = collector.onPreStep(payload);
                // ★ 记下「这一轮开着」—— 回合结束时会被清掉；
                //   下一回合开始时它还在 ⇒ 说明上一轮被用户打断了（t84 F3）。
                if (opened && opened.turnId) {
                    pendingTurns.set(String(opened.sessionId ?? ''), { turnId: String(opened.turnId) });
                }
            } catch (err) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn('用户消息采集失败（忽略）：' + String(err?.message ?? err));
            }
            return backfilled;
        },

        /**
         * 工具调用（开始 / 结果）。
         *
         * @param {any} execution 工具执行对象。
         * @param {any} [result] 工具结果（不给就只记开始）。
         * @returns {void}
         */
        onToolCall(execution, result) {
            try {
                collector.onToolPreExecute(execution);
                if (result !== undefined) collector.onToolResult(execution, result);
            } catch (err) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn('工具调用采集失败（忽略）：' + String(err?.message ?? err));
            }
        },

        /**
         * 模型正文（`session/event`）。
         *
         * @param {any} session 会话对象。
         * @param {any} event 事件对象。
         * @returns {void}
         */
        onAssistantText(session, event) {
            try {
                collector.onSessionEvent(session, event);
            } catch (err) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn('正文采集失败（忽略）：' + String(err?.message ?? err));
            }
        },

        /**
         * 回合结束 → 判定 → 出软提醒信号 + 写审计（**主入口**）。
         *
         * ★ v4（2026-12-20）：本层不再产出「消息未处理」提醒、不再有 stop/escalate/节奏档；
         *   只判断空转，并在**同一段连续 idle 第一次为真**时给出 `idleReminder`（空转软提示原文）。
         *   注入由接线层在下一个 pre-step 做（`soft.idle.enabled` 由接线层判）。
         *
         * @param {any} payload 宿主事件负载。
         * @param {{pendingQuestions?: any, pendingTasks?: any, interrupted?: boolean, runningSubagents?: number|null}} [context] 本回合的上下文
         *   （`runningSubagents` = 接线层读到的运行中子代理数；正常收尾与打断补记都经这里传入，是空转层1 等待态唯一来源）。
         * @returns {object} 判定结果（`idleReminder` 非空 = 这一段连续空转第一次要提醒）。
         */
        onTurnEnd(payload, context = {}) {
            let sessionId = '';
            try {
                const ended = collector.onTurnStopping(payload);
                if (ended === null) return emptyDecision('');
                sessionId = String(ended.sessionId ?? '');
                // ★ 这一轮已经收尾 ⇒ 它不再是「待补记」的回合（t84 F3）。
                pendingTurns.delete(sessionId);
                const turnId = String(ended.turnId ?? '');
                const turnNo = Number.isFinite(Number(ended.turn?.turnNo)) ? Number(ended.turn.turnNo) : 0;
                const interrupted = context?.interrupted === true;
                // ★ 补记那一轮的时刻 = **那一轮最后的活动时刻**（不是补记的时刻）：审计的 at 要能对齐。
                const at = interrupted
                    ? lastActivityAtOf(ended.turn) || clock()
                    : clock();
                const quotes = collector.takeTurnQuotes(sessionId);
                // ★ 补记时账本增量取空（那一轮的增量从来没算过 ⇒ 拿别的回合的证据判是错的）。
                const ledgerDelta = interrupted ? null : readLedgerDelta();

                // ① 消息生命周期：仍结算并写审计（状态照旧），但 v4 起**不再产出消息提醒**。
                const settled = store.settleTurn({
                    sessionId,
                    turnNo,
                    at,
                    quotes,
                    activity: ended.turn,
                    ledgerDelta,
                    pendingQuestions: context?.pendingQuestions ?? null,
                    pendingTasks: context?.pendingTasks ?? null,
                });

                // ② 空转判定（只判 verdict，不再出节奏动作）
                const turns = collector.listTurns(sessionId);
                const rounds = buildIdleV2Rounds(turns);
                const idleState = idleStates.get(sessionId) ?? createIdleV2State();
                const runningSubagentCount = Number(context?.runningSubagents);
                const idleVerdict = detectIdleV2({
                    now: at,
                    rounds,
                    milestones: readProvider(milestones, sessionId),
                    ownTasks: readProvider(ownTasks, sessionId),
                    runningSubagents: Number.isFinite(Number(runningSubagentCount))
                        ? Number(runningSubagentCount)
                        : 0,
                    state: idleState,
                    options: idleOptions ?? undefined,
                });
                if (idleVerdict?.state) idleStates.set(sessionId, idleVerdict.state);

                // ③ 空转软提醒：**同一段连续 idle 只产一次**；恢复 non-idle（含等待 / 终态）立即复位。
                let idleReminder = '';
                let idleAlreadyReminded = false;
                if (idleVerdict?.idle === true) {
                    if (idleStreakReminded.has(sessionId)) {
                        idleAlreadyReminded = true;
                    } else {
                        idleStreakReminded.add(sessionId);
                        idleReminder = idleSoftText();
                    }
                } else {
                    idleStreakReminded.delete(sessionId);
                }

                // ④ 审计：一次回合两行（message / idle）只作诊断记录，不再控制注入。
                const messageEvidence = [];
                if (settled?.handled?.length) messageEvidence.push('handled');
                if (settled?.noAction?.length) messageEvidence.push('no_action');
                if (settled?.continued?.length) messageEvidence.push('continued');
                if (settled?.escalated?.length) messageEvidence.push('escalated');
                if (settled?.reminder) messageEvidence.push('reminder');
                const messageVerdict = settled?.reminder
                    ? 'reminder'
                    : (settled?.escalated?.length ? 'escalated' : (settled?.handled?.length ? 'handled' : 'none'));
                appendAudit({
                    at,
                    sessionId,
                    turnNo,
                    kind: DETECT_KIND_MESSAGE,
                    layer: 0,
                    verdict: messageVerdict,
                    evidence: messageEvidence,
                    action: DETECT_ACTION_NONE,
                    reason: messageAuditReason(settled, interrupted),
                    ...(interrupted ? { interrupted: true } : {}),
                });
                appendAudit({
                    at,
                    sessionId,
                    turnNo,
                    kind: DETECT_KIND_IDLE,
                    layer: Number.isFinite(Number(idleVerdict?.layer)) ? Number(idleVerdict.layer) : 0,
                    verdict: String(idleVerdict?.verdict ?? ''),
                    evidence: Array.isArray(idleVerdict?.evidence) ? idleVerdict.evidence : [],
                    action: idleReminder !== '' ? DETECT_ACTION_INJECT : DETECT_ACTION_NONE,
                    reason: idleAuditReason(idleVerdict, idleReminder !== '', idleAlreadyReminded, interrupted),
                    ...(interrupted ? { interrupted: true } : {}),
                });

                return {
                    sessionId,
                    turnId,
                    turnNo,
                    at,
                    injected: idleReminder !== '',
                    source: idleReminder !== '' ? INJECT_SOURCE_SENTINEL : '',
                    text: idleReminder,
                    kind: idleReminder !== '' ? DETECT_KIND_IDLE : '',
                    idleReminder,
                    verdict: String(idleVerdict?.verdict ?? ''),
                    layer: Number.isFinite(Number(idleVerdict?.layer)) ? Number(idleVerdict.layer) : 0,
                    action: idleReminder !== '' ? DETECT_ACTION_INJECT : DETECT_ACTION_NONE,
                    reason: String(idleVerdict?.reason ?? ''),
                    evidence: Array.isArray(idleVerdict?.evidence) ? idleVerdict.evidence : [],
                    message: settled,
                    idle: {
                        verdict: idleVerdict,
                        action: idleReminder !== '' ? 'remind' : 'continue',
                        hintText: idleReminder,
                        reminder: idleReminder,
                        stop: false,
                        stopText: '',
                        conditions: null,
                        reason: String(idleVerdict?.reason ?? ''),
                    },
                };
            } catch (err) {
                // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn('判定失败（fail-open：不判定、不注入）：' + String(err?.message ?? err));
                return emptyDecision(sessionId);
            }
        },


        // ── 只读接口 ──────────────────────────────────────────────────

        /** @returns {string} 审计文件绝对路径。 */
        auditPath() {
            return auditFile;
        },

        /**
         * **显式 flush 暴露点**：等审计行真正落盘。
         *
         * ★★★ t76〈诊断日志封顶〉：审计改成**异步**写（唯一写入口 `appendBoundedLine` ——
         *   异步追加 + 单文件 10MB × 保留 3 份轮转）。
         *   ⇒ 「这一行被接受」**不等于**「已经落盘」；凡是「写完马上读同一个文件」
         *   的地方（接线层收尾、面板看「审计在不在」、离线回放、测试），
         *   都必须先 `await runtime.flushAudit()`，否则读到的是 0 行。
         *   ★ 写失败静默（审计不许连累判定）。
         *
         * @returns {Promise<void>}
         */
        async flushAudit() {
            try {
                await pendingAuditWrite;
            } catch {
     // degrade: 写失败静默（审计不许连累判定）。
                // 写失败静默（审计不许连累判定）。
            }
        },

        /**
         * @returns {string} 状态子目录（`<stateDir>/sentinel`）绝对路径。
         * ★ 名字刻意**不叫** `stateDirPath` —— 那个名字 `src/index.js` 已经导出了，
         *   全仓接线守卫（test/stuck-wiring.test.mjs 的 t39）会把同名调用
         *   当成「调了别人的导出却没 import」。换个名字就不撞。
         */
        sentinelDirPath() {
            return sentinelDir;
        },

        /** @returns {object[]} 这个会话的活动回合（调试 / 回放用）。 */
        listTurns(sessionId) {
            try {
                return collector.listTurns(String(sessionId ?? ''));
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
                return [];
            }
        },

        // ── 回放 / 自测用（与宿主接线走同一条路）───────────────────────

        /**
         * 直接塞一条用户消息（回放脚本与自测用；宿主接线走 `onUserMessage`）。
         *
         * @param {string} sessionId 会话 id。
         * @param {{quote?: string, at?: number, turnId?: string}} input 用户原话。
         * @returns {object|null} 回合活动对象。
         */
        recordUserMessage(sessionId, input = {}) {
            try {
                return collector.recordUserMessage(sessionId, input);
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 直接塞一段模型正文（回放脚本与自测用）。
         *
         * @param {string} sessionId 会话 id。
         * @param {{text?: string, at?: number}} input 正文。
         * @returns {object|null} 回合活动对象。
         */
        recordAssistantText(sessionId, input = {}) {
            try {
                return collector.recordAssistantText(sessionId, input);
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 直接塞一次工具调用结果（回放脚本与自测用）。
         *
         * @param {string} sessionId 会话 id。
         * @param {{tool?: string, args?: any, isError?: boolean, result?: any, at?: number}} input 调用。
         * @returns {object|null} 回合活动对象。
         */
        recordToolResult(sessionId, input = {}) {
            try {
                return collector.recordToolResult(sessionId, input);
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
                return null;
            }
        },

        /**
         * 清空内存（会话结束 / 插件卸载时调）。
         *
         * @returns {void}
         */
        reset() {
            try {
                collector.reset();
            } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                // 忽略。
            }
            idleStates.clear();
            idleStreakReminded.clear();
            pendingTurns.clear();
        },
    };
    return api;
}

/**
 * 消息生命周期的审计理由（只写审计，v4 起不再驱动任何注入）。
 *
 * @param {object} settled `settleTurn` 的结果。
 * @param {boolean} [interrupted] 这一轮是不是补记的（用户打断模型，t84 F3）。
 * @returns {string}
 */
function messageAuditReason(settled, interrupted = false) {
    const parts = [];
    const handled = settled?.handled?.length ?? 0;
    const noAction = settled?.noAction?.length ?? 0;
    const escalated = settled?.escalated?.length ?? 0;
    if (handled) parts.push('已处理 ' + handled + ' 条');
    if (noAction) parts.push('无需处理 ' + noAction + ' 条');
    if (escalated) parts.push('升级为未完结 ' + escalated + ' 条');
    if (settled?.reminder) parts.push('要提醒 ' + (settled.reminder.items?.length ?? 1) + ' 条');
    if (parts.length === 0) parts.push('本回合没有待处理的消息');
    parts.push('v4：消息提醒不再注入（只留状态结算与审计）');
    if (interrupted === true) {
        parts.push('这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记');
    }
    return parts.join('；');
}

/**
 * 一个回合**最后的活动时刻**（工具调用 / 正文的时刻里最晚的那个）。
 *
 * @param {any} turn 采集层的回合活动对象。
 * @returns {number} 毫秒时间戳（取不到给 0）。
 */
function lastActivityAtOf(turn) {
    try {
        let latest = 0;
        const tools = Array.isArray(turn?.tools) ? turn.tools : [];
        for (const tool of tools) {
            const at = Number(tool?.at);
            if (Number.isFinite(at) && at > latest) latest = at;
        }
        const bodyAt = Number(turn?.bodyAt);
        if (Number.isFinite(bodyAt) && bodyAt > latest) latest = bodyAt;
        const started = Number(turn?.startedAt);
        if (latest === 0 && Number.isFinite(started)) latest = started;
        return latest;
    } catch {
        // degrade: 读不到 ⇒ 这一格退成 0（降级）
        return 0;
    }
}

/**
 * 空转判定的审计理由（人话；只写审计，不决定注入）。
 *
 * @param {object} idleVerdict `idle-v2` 的 verdict。
 * @param {boolean} emitted 这次是不是产出了 idleReminder。
 * @param {boolean} alreadyReminded 这一连续 idle 段此前是否已经提醒过。
 * @param {boolean} interrupted 是不是补记的回合。
 * @returns {string}
 */
function idleAuditReason(idleVerdict, emitted, alreadyReminded, interrupted) {
    const parts = [String(idleVerdict?.reason ?? '')];
    const layer = Number.isFinite(Number(idleVerdict?.layer)) ? Number(idleVerdict.layer) : 0;
    if (layer > 0) parts.push('命中第 ' + layer + ' 层');
    if (emitted) parts.push('连续空转首次提醒（软提示，只提醒不拦）');
    else if (alreadyReminded) parts.push('同一连续空转段已提醒过（不重复）');
    if (interrupted === true) parts.push('补记回合');
    return parts.filter((x) => x !== '').join('｜');
}
