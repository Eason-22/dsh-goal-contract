/**
 * 检测运行层（施工总纲 §6.3 / §7 / §8 的**接线层**）—— 把三个判定内核接成**一个可注入的检测器**。
 *
 * ★ 它是什么：
 *   `src/activity.js`（采活动）、`src/message-state.js`（消息生命周期）、
 *   `src/idle-v2.js`（四层空转）都是**纯判定内核** —— 它们自己不往会话里注入、
 *   不决定什么时候提示、也不管状态写在哪儿。本文件是**把它们接起来的那一层**：
 *   收事件 → 跑判定 → 按模式决定要不要注入 → 每次判定留一行审计。
 *
 * ── 六条硬约束（违反就算做错）─────────────────────────────────────────────
 *   ① **状态只写自己的目录**：本文件只写 `<stateDir>/sentinel/audit.jsonl`；
 *      消息状态机写 `<stateDir>/sentinel/messages/<会话id>.jsonl` 与 `seen.json`。
 *      **绝不写老账本目录**（`<stateDir>/ledger/`）—— 本文件**不 import `src/ledger.js`**，
 *      连读都不读（施工总纲 §2 红线：两边同时写必坏）。
 *   ② **fail-open**：所有 IO 与判定都包在 try/catch 里 —— 读不出来按空处理、
 *      写失败只 `warn` 一句、判定崩了就当「不判定、不注入」。
 *      **绝不能让宿主这一轮崩掉**（施工总纲 §6.3 原话）。
 *   ③ **注入权唯一**：本层**只产出注入文本**，注入动作由接线层（`src/index.js`）执行；
 *      并且通过**注入门**保证「同一时刻最多一个来源注入」（见下）。
 *   ④ **只有一种判定**：老判定（legacy）已下架（2026-12-16 用户拍板）——
 *      本层**就是**唯一那套判定，**没有模式开关、没有第二档**。
 *   ⑤ **节奏用老口径**：注入节奏一律走**老** `decideIdleAction` + 用户现有的
 *      `idle-rhythm.json`（默认档 = 第 3/4 轮提示、第 5 轮拦截）。
 *      **不**用 `decideIdleV2Action` 再算一遍（否则提示会算两遍）。
 *      `idle-v2` 在这里**只提供 verdict**。
 *   ⑥ **不落原文**：活动对象里只有指纹（`src/activity.js` 的硬约束），
 *      本层也**不**把原文写进审计（审计里只有指纹编成的稳定 token 与计数）。
 *
 * ── 只有一种判定（老判定 legacy 已下架 · 2026-12-16 用户拍板）────────────────
 *   · **新判定注入**；接线层（`src/index.js`）注入别的东西时必须让路。
 *   · 老判定那一侧**已经整个删掉了**（引擎、设置开关、模式路由、界面入口都没了）——
 *     现在**只剩这一套判定**。
 *   ⇒ 同一时刻最多一个来源注入（注入门保证）。
 *
 * ── 注入门（同一时刻最多一个来源注入）────────────────────────────────────
 *   门按**会话**记一个「本回合的注入归属」（`sessionId` → `{source, turnId}`）。
 *   · 本层要注入时先 `claim('sentinel')`；
 *   · 接线层要注入**别的**文本时，先问 `noteInjection(sessionId, source)`，
 *     返回 `false` 就**不许注入**（已经有人注入了）。
 *   · 归属按**回合**（turnId）算：换回合就换人 —— 上一回合是谁注入的不影响这一回合。
 *   ⇒ 不管谁先注入，都不会出现两条提醒同时插进会话。
 *
 *   ★★ **回合绑定规则**（t54 复审 F2 修 —— 这一层**自己**兜住，不靠接线兜）：
 *     归属一律按**运行层自己知道的当前回合**算；调用方说的回合号对不上就**拒绝**：
 *     · 不给回合号 ⇒ 用当前回合；
 *     · 给了回合号、与当前回合**对不上**、且本层不认识那个回合 ⇒ **拒绝**
 *       （认领的回合对不上 ⇒ 无法保证这次注入不会和别人的撞在一起）；
 *     · 给了回合号、本层也认识那个回合（真的是另一个回合）⇒ 认领，但**归属仍按
 *       当前回合记**（门的判重口径只有一个 ⇒ 两边才不会各说各的）；
 *     · **回合外认领**（运行层还认不出当前回合）⇒ 归属记成**空串**，
 *       并**挡住下一个回合的别来源**（它「可能就落在那个回合上」⇒ 宁可少一条
 *       老提醒，也绝不容忍两头注入）；换回合就重新开。
 *   ★★ **硬前提**：`noteInjection` 必须在 `onUserMessage` **之后**问，
 *     且回合号要和运行层对得上 —— 门是按回合判重的，认不出回合就没法判。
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
 *     （正文回答 ⇒ 已处理）；「没用户输入只有正文」= 自说自话，**不算**推进，
 *     否则层3-③「连续自说自话」永远不会命中。
 *   ★★ t84（F2）改了一条：**写类工具不再「一票通过」**。
 *     采集层的 `wrote` 只说「这个工具**能**写东西」（`ops_bash` 也在内），
 *     它**不说明写成了** —— 真机上「连着跑四次同一条失败命令」每一次都算「有推进」
 *     ⇒ 层4 的燃烧率**恒为 0**（层4 等于没接线）。现在写类**落地**才算推进
 *     （= 那次调用成功），与总纲 §8.4「没有新写入 ⇒ 无推进轮」一致。
 *
 * ── 回合 → 多轮（**用户轮分组**，t84 F2）─────────────────────────────────────
 *   `idle-v2` 的层3 是「**同一用户轮内**、按**不同轮次**计」的证据式重复，
 *   而采集层的「一个回合」= **一个用户回合**（同一用户回合的多个模型步共享一个回合号）。
 *   ⇒ 一回合只成一轮的话，真机那「4 次同一失败动作」全挤在一轮里 ⇒ 只能算 1 次
 *     ⇒ 层3/层4 在真机上**永远打不中**（t63 实测：layer 恒为 0、燃烧率恒为 0）。
 *   ⇒ 本层把**一个活动回合拆成多轮**：每个工具调用一轮 + 一轮正文，
 *     同一活动回合拆出来的轮**共用一个 `userTurn`**（用户轮 id）。
 *     用户轮 id 的口径：**有真人用户消息 ⇒ 新开一个**；**没有 ⇒ 沿用上一个**
 *     （宿主自动续跑的那几轮本来就是同一个用户轮的后续）。
 *   ★ `userInput` 在同一活动回合的每一轮上都取同一个值 ——
 *     否则模型在同一个用户回合里连做三件不同的事会被误判成「连续自说自话」。
 *
 * ── 打断补记（t84 F3）──────────────────────────────────────────────────────
 *   宿主在「用户打断模型」那条路径上**不发** `agent/turn-stopping`
 *   ⇒ 那一轮既不进审计、也不进消息状态 —— 而它恰恰是**最该提醒**的一轮。
 *   ⇒ 本层记着「开过、还没收尾」的回合；**下一回合开始前**发现它还没收尾
 *     ⇒ 按回合结束的口径**补判一次**（审计 + 消息状态 + 提醒都照常出，
 *     审计行标 `interrupted:true`）。补记走的是**同一条判定路径**，不是另写一份判定。
 *
 * ── ★★ t102：层3 的判据**与参照方 OpenHands Stuck Detector 对齐** ────────────
 *   参照方的口径（已核过原文）：
 *     · **动作** = 工具名 + 动作内容 + 思考，**ID/指标不算**
 *       （⇒ 我们的「动作」= 工具名 + args 指纹；args 指纹**键序无关**、
 *         且**忽略 ≥10 位的数字 ID**（时间戳/uuid/hash）—— 与本仓老轮次控制
 *         `src/interrupt.js` 的 `stableArgs` + `normalizeVolatile` 同一把尺）；
 *     · **观察** = 观察内容 + 工具名（⇒ 我们的观察 = 结果的稳定指纹；
 *         工具名已经在「动作」里，配对键里不会出现「同观察不同工具」被误并）；
 *     · **报错** = 错误消息（⇒ 我们的报错签名 = **报错消息**的稳定指纹，
 *       工具名不进签名 —— 配对键里已经有动作，不会跨工具误并）；
 *     · 阈值：**同一动作→同一观察 4 次** / **同一动作→同一报错 3 次**。
 *   ★★ **真机上以「3 次同一报错」为准** —— 4 次同一观察**不可达**：
 *   本地老轮次控制（`src/interrupt.js` 的 `DEFAULT_LOOP_MAX = 3`）在
 *   「最近 3 次**调用参数 + 结果**完全一样」时会把**第 4 次**调用拦下
 *   ⇒ 层3-①「同一动作→同一观察反复 **4** 次」在真机上永远凑不满；
 *   而层3-②「同一动作→同一报错反复 **3** 次」的阈值本来就是 3，前 3 次已经发生，够判。
 *   ★ **不擅自降阈值**：4 次与 3 次都是判定内核（`src/idle-v2.js`）的判据，本单**不动**；
 *     也**不动**老 loop 闸（它拦得对：同样的动作再跑一遍不会有新结果）。
 *     这里只是把「真机上以哪条为准」**如实写下来**。
 *
 * ── 审计（`<stateDir>/sentinel/audit.jsonl`，**每次判定一行**）──────────────
 *   行形状（字段名固定，方便离线回放直接读）：
 *   ```json
 *   {"at":1730000000000,"sessionId":"...","turnNo":7,"kind":"message","layer":0,
 *    "verdict":"reminder","evidence":["body"],"action":"inject",
 *    "reason":"……"}
 *   ```
 *   · `kind` —— `message`（消息生命周期判定）/ `idle`（空转判定）；**一次回合两行**。
 *   · `turnNo` —— 这一行的回合号（离线回放按回合对齐用；原来只能靠 `at` 猜）。
 *   · `action` —— `message` 行：`inject`（提醒被注入）/ `skip`（有提醒但注入门被占）/
 *     `none`（没有提醒）；`idle` 行：老节奏的动作（`continue`/`hint`/`escalate`/`stop`）。
 *   · `evidence` —— 命中的证据键（`message` 行）/ 证据描述（`idle` 行）。
 *   ★ **「已注入」只写在真正注入的那一行**（t54 复审 F1）：一次回合**只注入一条**
 *     （消息提醒优先于空转提示），所以另一行必须写清「本回合注入的是另一条」——
 *     否则审计分不出「这一回合到底是谁在提醒」（总纲 §9 影子模式差异清单靠它）。
 *   ★ 写失败只 `warn` 一句，**不抛**、不影响本回合的判定结果。
 *   ★★ **写入时序（t84 F4，离线对齐用）**：审计行在 `agent/turn-stopping` 里
 *     **当回合追加**（走唯一写入口 `appendBoundedLine` —— 异步、不排队、不批量），
 *     行的 `at` = **回合结束时刻**
 *     ⇒ 离线对齐**按 `at`**（不按文件末尾）；接线层保证账本读**有上限**，
 *     审计不会被「账本已写、审计长期缺失」的窗口拖住。
 *
 * ── 接线契约（`src/index.js` 照抄就能接上）────────────────────────────────
 *   ★ **真实接线长这样**（`src/index.js` 里就是这么接的，别照着旧例子写）：
 *     · **pre-step**（每个模型步）：先 `onUserMessage`（开回合 + 记用户原话），
 *       之后别的来源要注入时**先问门** `noteInjection(sessionId, source)`；
 *     · **turn-stopping**（回合结束）：`onTurnEnd` 跑判定，产出一条待注入文本；
 *     · **pre-step 的下一步**：把上一回合判出来的文本注入进去。
 *   ⇒ 别的来源问门发生在 **pre-step**，而运行层的回合号是在 **pre-step** 开的
 *     ⇒ 门问得到回合号 ⇒ 归属绑得住（见下面「注入门」的硬前提）。
 *
 * ```js
 * import { createDetectRuntime } from './detect-runtime.js';
 *
 * const runtime = createDetectRuntime({
 *     stateDir: resolveStateDir(''),   // ← 插件状态目录（~/.dsh/storages/dsh-goal-contract）
 *     logger: ctx.logger,
 *     ledgerRead: () => readLedgerDelta(),  // ← 可选：只读的本回合账本增量
 * });
 *
 * ctx.on('agent/pre-step', async (payload, next) => {
 *     const decision = await next();
 *     // ★★ t17：若 runtime.willBackfillInterruptedTurn({ ...payload, decision }) === true，
 *     //   接线层先用与正常收尾同一个 readRunningSubagents 口径/超时/根限制读取，再
 *     //   await runtime.onUserMessage({ ...payload, decision }, { runningSubagents })；
 *     //   普通 pre-step 不预读（onUserMessage 本身仍同步返回补记判定或 null）。
 *     runtime.onUserMessage({ ...payload, decision });  // ← 用户消息 + 开回合
 *     // 别的来源要注入 ⇒ **先问门**，返回 false 就不许注入
 *     if (otherText !== '' && runtime.noteInjection(sessionId, 'waiting-human')) {
 *         decision.messages.push(injectedSessionMessage(otherText));
 *     }
 *     return decision;
 * });
 * ctx.on('tools/pre-execute', async (execution, next) => {
 *     runtime.onToolCall(execution);         // ← 工具调用开始
 *     return next();
 * });
 * ctx.on('tools/result', (execution, result) => {
 *     runtime.onToolCall(execution, result); // ← 工具调用结果
 * });
 * ctx.on('session/event', (session, event) => {
 *     runtime.onAssistantText(session, event); // ← 模型正文
 * });
 * ctx.on('agent/turn-stopping', async (payload) => {
 *     const decision = runtime.onTurnEnd(payload, {
 *         pendingQuestions: readPendingQuestions(),  // ← 可选：待答清单（不注入 ⇒ 反问即挂起）
 *         pendingTasks: readPendingTasks(),          // ← 可选：在跑的团队任务
 *     });
 *     // 本层只出文本；**注入由接线层在下一个 pre-step 做**
 *     if (decision.injected) pendingNotice.set(sessionId, decision.text);
 * });
 * ```
 * ★ **两道锁**（缺一道就会双注入）：
 *   ① **步级锁**（接线层自己那把）：同一个模型步里只许一个来源注入；
 *   ② **回合级门**（本层 `noteInjection`）：本回合只许一个来源注入。
 * ★ **顺序硬前提**：`noteInjection` 必须在 `onUserMessage` **之后**问
 *   （否则运行层还认不出当前回合 ⇒ 门会拒 —— 这是故意的，宁可少一条老提醒）。
 *
 * ── 已知口径损失（**如实写在这里，别当成没有**）───────────────────────────
 *   `idle-v2` 的动作/观察指纹是在**原文**上算的（数字归一化成 `#`），
 *   而 `activity.js` 的硬约束是**只留指纹**。本层把指纹编成稳定 token 喂给它，
 *   于是：
 *   · 「同一动作→同一观察」只在**归一化后相同**时命中 —— 「形状相同、数字不同」
 *     （如「共 12 处」vs「共 34 处」）**判不出来**（少判，不误判）。
 *   · 「乒乓」在**参数只有数字不同**时可能算成两种动作（多判的边缘）。
 *   ★★ t101：**「输出逐字相同」这条已经放宽了** —— 归一化**下沉到采集层**
 *     （`activity.js` 的 `stableResultFingerprint` / `stableErrorSignature`：
 *     耗时、临时路径、时间戳、地址、uuid 都在**哈希之前**被归一化掉）⇒
 *     同一条失败命令跑四次（每次的耗时/临时路径/时间戳都不同）**指纹相同**
 *     ⇒ 层3 的「同一动作→同一观察/同一报错反复」在真机上**真的能凑齐**。
 *     ★ 归一化后的文本**不落盘、也不喂回内核**（活动对象里只有指纹；本层喂的是字母 token）。
 *   ⇒ 结论：本层仍偏**保守**（宁可少判，不制造假空转）——
 *     这与本轮重构的目标（消灭假空转）方向一致。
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
import { createIdleV2State, detectIdleV2, idleV2WindowAdvance, IDLE_V2_VERDICT_WAITING } from './idle-v2.js';
// ★★ t12：stop 分支要用**老口径**的两个现成事实（不新造阈值）：
//   · `IDLE_ACTION_STOP` —— 老节奏 `decideIdleAction` 的四种动作之一（'stop'）；
//   · `IDLE_STOP_MESSAGE` —— 老路径**同一句**暂停提示（不另写一句文案）。
// ★★ 2026-12-15：第 2 轮固定注入的 ask 卡提示 —— 文案与「该不该给」的判据都在 idle-guard.js
//   （**唯一出处**；这里只负责把本模式的「连续无进展轮数」喂给它）。
import {
    decideIdleAction,
    IDLE_ACTION_STOP,
    IDLE_STOP_MESSAGE,
    IDLE_ASK_CARD_ROUND,
} from './idle-guard.js';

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
/** 审计 action：有提醒但注入门被占（没注入）。 */
export const DETECT_ACTION_SKIP = 'skip';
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
 * 把指纹编成「只有字母」的稳定 token —— 给 `idle-v2` 当比较键用。
 *
 * ★ 为什么要编而不是直接塞指纹：
 *   `idle-v2` 会在比较键上做「数字归一化」（`\d+` → `#`）。直接塞哈希的话，
 *   两个**不同**的哈希可能因为归一化撞成同一个键 ⇒ 假的「同一动作→同一观察」。
 *   这里把每个字符编成**两个字母**（26×26 = 676 ≥ ASCII 码）⇒
 *   ① 编码**对 ASCII 指纹是单射的**（不同指纹不会撞）；② 结果里**没有数字**
 *   ⇒ 归一化不会碰它。
 *
 * ★ **「单射」的适用范围（t54 复审 F6，别当成无条件成立）**：
 *   编码是 `charCode % 676` ⇒ **码点相差 676 的倍数的两个字符会撞**
 *   （例：`一` 与 `傤` 编码相同）。活动指纹全部是 ASCII
 *   （`activity.js` 生成的是 `u-`/`h-`/`a-`/`r-` 开头的十六进制串）⇒ 实际不受影响。
 *   非 ASCII 输入撞出来的后果是「把两个不同动作看成同一个」⇒ 假空转，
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
 * ── ★★★ t84（F2）：**一个活动回合拆成多轮**（同一用户轮内的多个模型步）──────
 *   真机实测（t63）发现的接线缺口：
 *     ① `activity.js` 的「一个回合」= **一个用户回合**（同一用户回合的多个模型步
 *        共享同一个回合号 ⇒ 采集层只留一份）；
 *     ② 而 `idle-v2` 的层3 判据是「**同一用户轮内**、按**不同轮次**计：
 *        同一动作→同一观察 4 次 / 同一动作→同一报错 3 次」——
 *        **一轮只算一次**（`idleV2RepeatEvidence` 内部按轮去重）。
 *     ⇒ 以前「一回合 = 一轮」⇒ 真机那 4 次失败调用**全挤在一轮里** ⇒ 只能算 1 次
 *        ⇒ 层3 在真机上**永远打不中**；层4 的燃烧率也恒为 0（每轮都算「有推进」）。
 *   ⇒ 现在：**一个活动回合 → 每个工具调用一轮 + 一轮正文**，
 *     同一活动回合的这些轮**共享同一个 `userTurn`（用户轮 id）** ⇒ 层3 的分组窗口
 *     真正成立（4 次同一失败动作 = 同一用户轮内的 4 轮 ⇒ 命中层3）。
 *
 * ── `userTurn`（用户轮 id）怎么算 ──────────────────────────────────────────
 *   · **这一回合有真人用户消息** ⇒ 开一个**新的**用户轮（id = 活动回合的 turnId）。
 *   · **这一回合没有真人用户消息**（宿主自动续跑 / 自说自话）⇒ **沿用上一个用户轮**
 *     （它本来就是同一个用户轮的后续 —— 用户只说了一次，模型自己接着干）。
 *   ⇒ 这条口径与 `idle-v2` 自己的兜底口径（「`userInput:true` 另起一组，
 *     否则沿用上一组」）**逐条一致**，但这里**显式**写出来 ——
 *     因为拆成多轮之后，兜底口径会按**轮**算（拆出来的第 2 轮起就没有 userInput 了）
 *     ⇒ 必须显式给每轮同一个 `userTurn`，分组才不会散。
 *
 * ── `userInput` 为什么每一轮都填同一个值 ──────────────────────────────────
 *   层3-③「连续自说自话」的口径是「**这一轮没有用户输入**且没有实质推进」。
 *   一个用户回合里的第 2、3 轮（工具步）**也是**在回应用户那句话 ——
 *   若把它们标成「没有用户输入」，模型在同一个用户回合里连做三件不同的事
 *   就会被误判成「自说自话」⇒ 假空转。
 *   ⇒ **只要这个活动回合有真人用户消息，它拆出来的每一轮都标 `userInput:true`**；
 *     自说自话只可能出现在**整个活动回合都没有真人消息**的那些轮上（自动续跑轮）。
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
                    //   在**哈希之前**就归一化掉了）—— 同一条失败命令跑四次，喂进去的是同一个键
                    //   ⇒ 层3 的「同一动作→同一观察/同一报错反复」真机上才凑得齐。
                    // ★★ t102：**失败的那次喂「报错签名」**（不是结果指纹）——
                    //   层3-②「同一动作 → **同一报错**」比的就是它（阈值 3 次）。
                    //   成功的那次喂结果指纹（层3-①「同一观察」比它）。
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
                // ★ 用户轮 id（层3 的分组键）：同一活动回合的这些轮共用一个。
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
 * 「连续没有推进的**回合**数」—— 末尾连续几个回合**整回合都没有推进**。
 *
 * ★ 口径（**回合级**）：
 *   · 一个回合（一次用户回合 = 宿主的一次 turn）里**只要有任何一个**子轮推进了，
 *     这回合就算「有推进」；
 *   · 一个回合里**一个子轮都没推进** ⇒ 这回合算「没推进」；
 *   · 数**末尾连续几个**这样的回合。
 * ★ 为什么必须是回合级（2026-12-15 t5 修）：设置页写的是「第2轮」，
 *   若数**子轮**（idle-v2 把一个回合拆成「每个工具调用一轮 + 一轮正文」），
 *   同一个「第2轮」就跟设置页那句话对不上（一个回合里连着两次失败调用
 *   就会数成 2 轮）⇒ 用户看到的「第2轮」和实际触发点对不上。
 * ★ 推进标记的**口径**仍然用判定内核自己的（`idleV2WindowAdvance`：没有新里程碑、
 *   没有新写入、没有新派活、没有新读数）—— 这里只把它**升到回合级**。
 *
 * @param {Array<object>} turns `collector.listTurns(sessionId)` 的结果（**按时间正序**）。
 * @param {object} [options] 判定内核的选项（与 `detectIdleV2` 同一份）。
 * @returns {number} 末尾连续「整回合都没推进」的回合数（0 = 上一回合有推进）。
 */
export function idleNoAdvanceTurnStreak(turns = [], options = {}) {
    const list = Array.isArray(turns) ? turns : [];
    if (list.length === 0) return 0;
    // ① 逐子轮的推进标记（口径 = 内核的 `idleV2WindowAdvance`，整段一起算，
    //    这样「新读数」那套跨回合的去重口径与内核完全一致）。
    const allRounds = buildIdleV2Rounds(list);
    const marks = idleV2WindowAdvance(allRounds, options);
    // ② 把子轮按回合切开（`buildIdleV2Rounds` 是**逐回合**吐子轮的，
    //    每个回合贡献的子轮数 = 单独跑一遍那个回合得到的条数）。
    let index = 0;
    const turnAdvance = list.map((turn) => {
        const count = buildIdleV2Rounds([turn]).length;
        const own = marks.slice(index, index + count);
        index += count;
        return own.some((one) => one?.advance === true);
    });
    // ③ 数末尾连续几个「整回合都没推进」的回合。
    let streak = 0;
    for (let i = turnAdvance.length - 1; i >= 0; i -= 1) {
        if (turnAdvance[i] === true) break;
        streak += 1;
    }
    return streak;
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
 *   rhythm?: any,
 *   idleEnabled?: boolean,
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
    rhythm = undefined,
    idleEnabled = undefined,
    stopEnabled = undefined,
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
    const idleStates = new Map();    /** @type {Map<string, object>} sessionId → 老节奏（decideIdleAction）的策略状态。 */
    const policyStates = new Map();
    /**
     * sessionId → 「第 2 轮固定 ask 卡提示**本段给过了**」的标记。
     *
     * ★ 为什么不放策略状态里：策略状态在「不是空转」那一轮会被清零
     *   （`decideIdleAction` 的既有语义：提示计数归零）⇒ 放不住「本段给过了」这个标记。
     * ★ 「本段」= 一串**连续无推进**的轮次；中间一有推进 ⇒ 标记清掉 ⇒ 下一段重新给一次。
     * @type {Map<string, boolean>}
     */
    const askCardGivenStates = new Map();
    /** @type {Map<string, {source: string, turnId: string, at: number}>} 注入门：会话 → 本回合的注入归属。 */
    const injectOwners = new Map();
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
     * 最近一次**注入门拒绝**的理由（空串 = 没拒绝过）。
     *
     * ★ 为什么要留痕：拒绝的原因有三种（回合外认领 / 回合号对不上 / 本回合已有人注入），
     *   审计与返回值要能说清**到底为什么没注入** —— 否则离线上看到「没注入」，
     *   分不清是「门被占」还是「认领不可信」。
     * @type {string}
     */
    let gateRefusal = '';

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
     * 取某会话**当前**回合的 id（注入门比「同一回合」用）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {string} 回合 id（取不到给空串）。
     */
    function currentTurnIdOf(sessionId) {
        try {
            const turn = collector.getTurn(String(sessionId ?? ''));
            return String(turn?.turnId ?? '');
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
            return '';
        }
    }

    /**
     * 这个回合 id 运行层**认不认识**（采集层记着的回合）。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} turnId 回合 id。
     * @returns {string} 认得的回合 id（不认得给空串）。
     */
    function knownTurnIdOf(sessionId, turnId) {
        try {
            const id = String(turnId ?? '');
            if (id === '') return '';
            const turn = collector.getTurn(String(sessionId ?? ''), id);
            return turn ? id : '';
        } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
            return '';
        }
    }

    /**
     * 注入门：认领「本回合的注入权」。
     *
     * ★ 回合绑定规则（t54 复审 F2 —— 这一层**自己**兜住，不靠接线兜）：
     *   · **归属一律绑「运行层自己知道的当前回合」**（采集层的口径）——
     *     调用方说的回合号只用来**校验**，不作为归属键（否则两方各说各的，
     *     同一个回合会被当成两个回合 ⇒ 两头注入）。
     *   · **给了回合号** ⇒ 必须**对得上**：要么就是当前回合，要么是采集层记着的
     *     那个回合；**对不上就拒绝**（认领的回合运行层不认 ⇒ 无法保证这次注入
     *     不会和别人的撞在一起 ⇒ 宁可少一条老提醒也不双注入）。
     *   · **回合外认领**（当前回合还不存在）⇒ 归属记成**空串**；此时它
     *     「可能落在接下来这个回合上」⇒ **下一个回合的别来源认领一律被拒**
     *     （归属在那一回合被「消费」掉 ⇒ 换回合就重新开）。
     *   ⇒ 同一个回合里，两个来源不可能同时拿到注入权。
     *
     * @param {string} sessionId 会话 id。
     * @param {string} source 来源（`sentinel` / 别的来源自己起的名字）。
     * @param {string} [turnId] 回合 id（不给就用当前回合）。
     * @returns {boolean} true = 允许注入；false = 已有别的来源注入过（或这次认领不可信）。
     */
    function claimInjection(sessionId, source, turnId = '') {
        const key = String(sessionId ?? '');
        const current = currentTurnIdOf(key);
        const requested = String(turnId ?? '').trim();
        gateRefusal = '';
        if (requested !== ''
            && requested !== current
            && knownTurnIdOf(key, requested) === '') {
            gateRefusal = '注入门：回合号「' + requested + '」对不上（当前回合是「' + current + '」）'
                + ' ⇒ 拒绝「' + source + '」注入';
            warn(gateRefusal);
            return false;
        }
        const owner = injectOwners.get(key);
        if (owner && owner.source !== source) {
            // ★ 上一家的归属回合：**空串** = 它是「回合外认领」的 ⇒ 它可能就落在
            //   **当前**这个回合上 ⇒ 视为占用当前回合（并且在这一回合被消费掉，
            //   换回合就重新开 —— 见下面那行 owner.turnId = current）。
            let ownerTurn = owner.turnId;
            if (ownerTurn === '' && current !== '') {
                ownerTurn = current;
                owner.turnId = current;
            }
            if (ownerTurn === current) {
                gateRefusal = '注入门：这一回合「' + owner.source + '」已经注入 ⇒ 拒绝「' + source + '」注入';
                warn(gateRefusal);
                return false;
            }
        }
        injectOwners.set(key, { source: String(source ?? ''), turnId: current, at: clock() });
        return true;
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
         * 回合结束 → 判定 → 出注入文本 + 写审计（**主入口**）。
         *
         * ★ `context.interrupted === true` = 这一轮是**补记**的（t84 F3：
         *   用户把模型打断了，宿主没发 turn-stopping ⇒ 下一回合开始前补判）。
         *
         * @param {any} payload 宿主事件负载。
         * @param {{pendingQuestions?: any, pendingTasks?: any, interrupted?: boolean, runningSubagents?: number|null}} [context] 本回合的上下文
         *   （`runningSubagents` = 接线层用 `readRunningSubagents` 读到的运行中子代理数；
         *   正常收尾与 t17 的打断补记都经这里传入，是空转层1 等待态唯一来源）。
         * @returns {object} 判定结果（形状见文件头）。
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
                // ★ 补记那一轮的时刻 = **那一轮最后的活动时刻**（不是补记的时刻）：
                //   审计的 `at` 要能对齐「那一轮什么时候结束的」（t84 F4）。
                const at = interrupted
                    ? lastActivityAtOf(ended.turn) || clock()
                    : clock();
                const quotes = collector.takeTurnQuotes(sessionId);
                // ★ 补记时账本增量取空（那一轮的增量从来没算过 ⇒ 拿别的回合的证据判是错的）。
                const ledgerDelta = interrupted ? null : readLedgerDelta();

                // ① 消息生命周期（判定内核 A · 后半段）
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
                const reminderText = String(settled?.reminder?.text ?? '');

                // ② 四层空转（判定内核 B）—— 只取 verdict，节奏交给老 decideIdleAction
                const turns = collector.listTurns(sessionId);
                const rounds = buildIdleV2Rounds(turns);
                const idleState = idleStates.get(sessionId) ?? createIdleV2State();
                // ★★ t10：这个会话名下**还有几个子代理正在跑**？
                //   · 口径 = 宿主子代理树 + 每个成员的**实时 running 状态**（不认任何生态名）。
                //   · 这一路是**异步**的（子代理树异步列出来）⇒ 由**接线层** await 之后
                //     通过 context 传进来（onTurnEnd 本身是同步的）；读不到 ⇒ null ⇒ 不冒充等待。
                const runningSubagentCount = Number(context?.runningSubagents);
                const idleVerdict = detectIdleV2({
                    now: at,
                    rounds,
                    milestones: readProvider(milestones, sessionId),
                    ownTasks: readProvider(ownTasks, sessionId),
                    // ★★ 2026-12-16（t28）：层1 等待态**唯一来源** = 宿主子代理运行状态接口读到的
                    //   running 子代理数（接线层 await 后经 context 传进来；读不到 / 失败 ⇒ 0 ⇒ 不等待）。
                    runningSubagents: Number.isFinite(Number(runningSubagentCount))
                        ? Number(runningSubagentCount)
                        : 0,
                    state: idleState,
                    options: idleOptions ?? undefined,
                });
                if (idleVerdict?.state) idleStates.set(sessionId, idleVerdict.state);

                // ★★ 2026-12-15：**第 2 轮固定注入的 ask 卡提示**（加出来的一条，不改别的）。
                //   「轮」的口径 = **连续没推进的回合数**（**回合级**：一个回合里一个子轮都没推进
                //   才算这回合没推进）—— 与设置页「第2轮」这句话是同一件事。
                //   见 {@link idleNoAdvanceTurnStreak}。
                //   ★ **独立于档位**：不论用户选哪一档（含「不拦截」那一档）都给一次。
                //   ★ 本段（这一串连续没推进的回合）只给一次；一有推进 ⇒ 标记清掉 ⇒ 下一段重新给。
                const noProgressRounds = idleNoAdvanceTurnStreak(
                    turns,
                    idleOptions ?? undefined,
                );
                // ★★ t10：「本段给过了」这个标记的**清零**跟着**段**走 —— 而那条提示有**两条尺子**：
                //   ① 「连续第 2 次判空转」（现有提示那把尺子 ⇒ 段 = 一串连续判空转的回合）；
                //   ② 「连续没进展回合数 ≥ 2」（本层算的那把尺子 ⇒ 段 = 一串连续没推进的回合）。
                //   ★ **两条尺子都断了**才清（否则会重复给 / 该清不清）：
                //     · ① 断了 = 这一轮判的不是空转；
                //     · ② 断了 = 连续没推进回合数 < 2（这一串已经断了或从没到过 2）。
                //   ★ 只在①断了就清 ⇒ ②还活着 ⇒ 同一串里会重复给（这是 t5 之前的坑）。
                let askCardGiven = askCardGivenStates.get(sessionId) === true;
                const idleSegmentBroke = idleVerdict.idle !== true;
                const noProgressSegmentBroke = noProgressRounds < IDLE_ASK_CARD_ROUND;
                if (idleSegmentBroke && noProgressSegmentBroke) {
                    askCardGivenStates.delete(sessionId);
                    askCardGiven = false;
                }
                // ★★ t13（G-A）：**等待态（waiting）⇒ 那条固定提示一律不给、也不消耗额度**。
                //   · 等待态自己的语义就是「不判空转、**不提示、不拦截**」（idle-v2 层1 的 reason 原文）。
                //   · 以前等待期照样会算出那句 ask 卡提示并注入（还被记成「给过了」）
                //     ⇒ 等真正空转起来时额度已经被吃掉 ⇒ 那句永远送不出去。
                //   · 现在：等待期**不产、不注、不记** ⇒ 等待结束后的真正空转段仍能拿到那句。
                const waitingVerdict = String(idleVerdict?.verdict ?? '') === IDLE_V2_VERDICT_WAITING;
                if (waitingVerdict) {
                    askCardGivenStates.delete(sessionId);
                    askCardGiven = false;
                }
                // ★ 用户把模型打断了（这一轮是**补记**）⇒ **不给**那条固定提示：
                //   那一轮不是「模型自己在原地转」，而是**人**把它叫停的；
                //   而且补记这一轮本来就可能带「用户那句话没处理」的提醒 ⇒ 不叠第二句。
                const askCardAllowed = interrupted !== true;

                // ③ 节奏：老 decideIdleAction + 用户现有 idle-rhythm.json（不传 rhythm 就是用用户的）
                const policyInput = { verdict: idleVerdict, state: policyStates.get(sessionId) ?? null };
                if (rhythm !== undefined) policyInput.rhythm = rhythm;
                if (idleEnabled !== undefined) policyInput.enabled = idleEnabled;
                // ★★ t12：**stop 开关**（配置项 `idle.stop`）也照老路径那样传进来 ——
                //   否则这个旋钮在默认模式（active）下就失灵了（同一个决定只留一条路：
                //   「用户关掉拦截」在两种模式下必须是同一个意思）。
                if (stopEnabled !== undefined) policyInput.stopEnabled = stopEnabled;
                // ★★ 2026-12-15：把「第 2 轮固定 ask 卡提示」要用的两样喂给策略层
                //   （连续无推进轮数 + 本段给没给过）—— **判据与文案都在 idle-guard.js**。
                //   ★ 补记（用户打断）那一轮 ⇒ 传 0 ⇒ 策略层不给那条提示（见上面那段注释）。
                policyInput.noProgressRounds = interrupted ? 0 : noProgressRounds;
                policyInput.askCardGiven = askCardGiven;
                // ★★ t13（G-A）：等待态 ⇒ 不给那条提示（连策略层那一层都不让它算）。
                policyInput.askCardAllowed = askCardAllowed && !waitingVerdict;
                const policy = decideIdleAction(policyInput);
                if (policy?.state) policyStates.set(sessionId, policy.state);
                // ★★ 注入哪一条：**现有提示优先**（hint / escalate 的文案一个字都不许变），
                //   这一轮没有别的可说时，才给那条固定的 ask 卡提示。
                //   ★ 两句**不会在同一轮撞车**：四个档位的 detectFrom 都 ≥ 3
                //     ⇒ 第 2 回合现有提示还没开始给（见 IDLE_ASK_CARD_ROUND 的注释）。
                // ★★ t10：到期判据 = **与现有提示同一把尺子**（连续第 2 次判空转 ⇒ 到期）
                //   + 「连续没进展回合数 ≥ 2」那条并列条件（老路径用的就是它 ⇒ 不回归）。
                // ★★ t13（G-A）：等待态 ⇒ 那句固定提示**不产也不注**（等其它层判）。
                const askCardText = waitingVerdict ? '' : String(policy?.askCardText ?? '');
                const isHintText = policy?.action === 'hint' || policy?.action === 'escalate';
                // ★★ t8：到期的那一回合**与现有提示共用同一个注入槽位** ——
                //   现有提示的原文**一字不改**（放前面），ask 卡提示**接在后面** ⇒ 两句都送达模型。
                //   ★ 以前是「现有提示优先、ask 卡提示让路」⇒ 它会被顺延，甚至在拦截那一回合
                //     被暂停提示顶掉（那句就被白白消耗掉了）⇒ 现在不消耗了。
                //   ★ **拦截那一回合不带它**（暂停提示优先）⇒ 「给过了」的标记不会被吃掉
                //     ⇒ 同一段的后续轮次仍能补上那句。
                const idleText = isHintText
                    ? (askCardText !== ''
                        ? String(policy.hintText ?? '') + '\n' + askCardText
                        : String(policy.hintText ?? ''))
                    : (policy?.action === IDLE_ACTION_STOP ? '' : askCardText);
                // ★★ t12：**stop 分支**（总纲 §8.4 的四个条件）。
                //   判据**一个字都没新造**：还是老 `decideIdleAction` 那四个条件
                //   （stopMode ∧ hintsUsed≥上限 ∧ confirmed ∧ evidence），
                //   这里只把「它判成 stop 了」这件事**报给接线层**（本层不自己 disarm ——
                //   注入与 disarm 都是接线层的动作，见文件头第③条约束）。
                const idleStop = policy?.action === IDLE_ACTION_STOP;

                // ④ 注入门：决定这一回合谁注入
                //   ★ 同一回合只注入一条：消息提醒优先于空转提示。
                const wanted = reminderText !== '' ? reminderText : idleText;
                let injected = false;
                let source = '';
                let skipReason = '';
                if (wanted !== '') {
                    if (claimInjection(sessionId, INJECT_SOURCE_SENTINEL, turnId)) {
                        injected = true;
                        source = INJECT_SOURCE_SENTINEL;
                    } else {
                        skipReason = gateRefusal !== ''
                            ? gateRefusal
                            : '注入门被占（已有别的来源注入）';
                    }
                }
                // ★★ **两条路各自有没有真的注入**（t54 复审 F1）：
                //   一次回合**只注入一条** ⇒ 「已注入」只能挂在**那一条**上。
                //   以前两行都看全局 `injected` ⇒ 两行都写「已注入」⇒
                //   审计分不出「这一回合到底是谁在提醒」（总纲 §9 影子模式差异清单靠它）。
                const messageInjected = injected && reminderText !== '';
                const idleInjected = injected && reminderText === '' && idleText !== '';

                // ★★ t5/t8：「本段给过了」这个标记**只在真的注入时**才置位。
                //   以前是「该给就记上」（不等注入）⇒ 那一轮如果槽位被占
                //   （消息提醒先到），这条固定提示就**永远丢了**：
                //   标记已经记了 ⇒ 同一段的后续轮次不会再给。
                //   ⇒ 现在：**真的把那句注入出去了**才记；没注入就**不记**
                //     ⇒ 同一段的后续轮次仍能补上那条固定提示。
                //   ★ t8：现在那句可以**跟现有提示同一条**送出去（见上面 idleText 的拼法）⇒
                //     「送出去了」的判据 = 注入文本里含那句原文。
                if (askCardText !== '' && idleInjected && idleText.includes(askCardText)) {
                    askCardGivenStates.set(sessionId, true);
                }

                // ⑤ 审计：一次回合两行（消息 + 空转）
                const messageEvidence = [];
                if (settled?.handled?.length) messageEvidence.push('handled');
                if (settled?.noAction?.length) messageEvidence.push('no_action');
                if (settled?.continued?.length) messageEvidence.push('continued');
                if (settled?.escalated?.length) messageEvidence.push('escalated');
                if (settled?.reminder) messageEvidence.push('reminder');
                const messageVerdict = settled?.reminder
                    ? 'reminder'
                    : (settled?.escalated?.length ? 'escalated' : (settled?.handled?.length ? 'handled' : 'none'));
                const messageAction = messageInjected
                    ? DETECT_ACTION_INJECT
                    : (reminderText !== '' && skipReason !== '' ? DETECT_ACTION_SKIP : DETECT_ACTION_NONE);
                appendAudit({
                    at,
                    sessionId,
                    turnNo,
                    kind: DETECT_KIND_MESSAGE,
                    layer: 0,
                    verdict: messageVerdict,
                    evidence: messageEvidence,
                    action: messageAction,
                    reason: messageReason(settled, skipReason, messageInjected, idleInjected, interrupted),
                    // ★ 补记的那一轮要标出来（t84 F3/F4）：离线对齐时一眼看出「这一行是补的」。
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
                    action: String(policy?.action ?? DETECT_ACTION_NONE),
                    reason: idleReason(policy, idleVerdict, skipReason, idleInjected, messageInjected, idleText !== ''),
                    ...(interrupted ? { interrupted: true } : {}),
                });

                return {
                    sessionId,
                    turnId,
                    turnNo,
                    at,
                    injected,
                    source,
                    text: injected ? wanted : '',
                    kind: injected
                        ? (reminderText !== '' ? DETECT_KIND_MESSAGE : DETECT_KIND_IDLE)
                        : (messageVerdict !== 'none' ? DETECT_KIND_MESSAGE : DETECT_KIND_IDLE),
                    verdict: injected
                        ? (reminderText !== '' ? messageVerdict : String(idleVerdict?.verdict ?? ''))
                        : messageVerdict,
                    layer: Number.isFinite(Number(idleVerdict?.layer)) ? Number(idleVerdict.layer) : 0,
                    action: injected ? DETECT_ACTION_INJECT : (policy?.action ?? DETECT_ACTION_NONE),
                    reason: skipReason !== '' ? skipReason : String(policy?.reason ?? ''),
                    evidence: messageEvidence,
                    message: settled,
                    idle: {
                        verdict: idleVerdict,
                        action: policy?.action ?? DETECT_ACTION_NONE,
                        // ★ `hintText` = **现有那三条提示**（第1次/第2次/升级）——
                        //   语义与改之前逐字一致（这里只放策略层给的提示，不放固定那条）。
                        hintText: (policy?.action === 'hint' || policy?.action === 'escalate')
                            ? String(policy.hintText ?? '')
                            : '',
                        // ★★ 2026-12-15：那条**第 2 轮固定注入**的 ask 卡提示（单独一个字段）。
                        askCardText: String(policy?.askCardText ?? ''),
                        // ★★ t12：**stop 分支的事实**（接线层据此 disarm 原生目标）。
                        //   · `stop`     —— 四个条件全中（判据见 `policy.conditions`）；
                        //   · `stopText` —— 老路径**同一句**暂停提示（不另写文案）；
                        //   · `conditions` —— 四个条件各自成立与否（审计/排障要能一眼看清是哪条没中）。
                        stop: idleStop,
                        stopText: idleStop ? String(IDLE_STOP_MESSAGE) : '',
                        conditions: policy?.conditions ?? null,
                        reason: String(policy?.reason ?? ''),
                    },
                };
            } catch (err) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                warn('判定失败（fail-open：不判定、不注入）：' + String(err?.message ?? err));
                return emptyDecision(sessionId);
            }
        },

        // ── 注入门（给接线层问）────────────────────────────────────────

        /**
         * 接线层要注入**别的**来源的文本时，先问这一句。
         *
         * @param {string} sessionId 会话 id。
         * @param {string} [source] 来源（不给就当本层自己：`sentinel`）。
         * @param {string} [turnId] 回合 id（不给就用当前回合）。
         * @returns {boolean} true = 允许注入；false = 本回合已有别的来源注入。
         */
        noteInjection(sessionId, source = INJECT_SOURCE_SENTINEL, turnId = '') {
            try {
                return claimInjection(sessionId, String(source ?? INJECT_SOURCE_SENTINEL), turnId);
            } catch (err) {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
                warn('注入门问失败（按「不许注入」处理）：' + String(err?.message ?? err));
                return false;
            }
        },

        /**
         * 看一眼这个会话本回合的注入归属（调试 / 面板用）。
         *
         * @param {string} sessionId 会话 id。
         * @returns {string} 来源（没有给空串）。
         */
        injectionOwner(sessionId) {
            try {
                return String(injectOwners.get(String(sessionId ?? ''))?.source ?? '');
            } catch {
     // degrade: 读不到 ⇒ 这一格退成空串（降级）
                return '';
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
            policyStates.clear();
            injectOwners.clear();
            pendingTurns.clear();
        },
    };
    return api;
}

/**
 * 消息生命周期的审计理由（人话）。
 *
 * ★ 「已注入」**只挂在消息提醒这一条路上**（t54 复审 F1）：
 *   一次回合只注入一条 ⇒ 消息这一行没注入时，要说清「这一回合注入的是哪条」。
 *
 * @param {object} settled `settleTurn` 的结果。
 * @param {string} skipReason 没注入的原因（空 = 注入成功或本来就没提醒）。
 * @param {boolean} messageInjected 消息提醒这一条**真的**注入了吗。
 * @param {boolean} idleInjected 空转提示这一条**真的**注入了吗。
 * @param {boolean} [interrupted] 这一轮是不是**补记**的（用户打断了模型，t84 F3）。
 * @returns {string} 理由文本。
 */
function messageReason(settled, skipReason, messageInjected, idleInjected, interrupted = false) {
    const parts = [];
    const handled = settled?.handled?.length ?? 0;
    const noAction = settled?.noAction?.length ?? 0;
    const escalated = settled?.escalated?.length ?? 0;
    if (handled) parts.push('已处理 ' + handled + ' 条');
    if (noAction) parts.push('无需处理 ' + noAction + ' 条');
    if (escalated) parts.push('升级为未完结 ' + escalated + ' 条');
    if (settled?.reminder) parts.push('要提醒 ' + (settled.reminder.items?.length ?? 1) + ' 条');
    if (parts.length === 0) parts.push('本回合没有待处理的消息');
    if (messageInjected) parts.push('已注入');
    else if (idleInjected) parts.push('本回合注入的是空转提示（这一条没注入）');
    else if (skipReason !== '') parts.push(skipReason);
    if (interrupted === true) {
        parts.push('这一轮被用户打断（宿主没发回合结束事件），在下一回合开始前补记');
    }
    return parts.join('；');
}

/**
 * 一个回合**最后的活动时刻**（工具调用 / 正文的时刻里最晚的那个）。
 *
 * ★ 用途（t84 F3/F4）：补记被打断的那一轮时，审计的 `at` 要写「那一轮结束的时刻」，
 *   而不是「补记的时刻」—— 否则离线按 `at` 对齐回合时，这一轮会被对到后面去。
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
 * 空转判定的审计理由（人话）。
 *
 * ★ 「已注入」**只挂在空转提示这一条路上**（t54 复审 F1）：
 *   提醒与空转提示同时存在时，实际注入的是**提醒** ⇒ 这一行必须说清。
 *
 * @param {object} policy 老节奏的判定结果。
 * @param {object} idleVerdict `idle-v2` 的 verdict。
 * @param {string} skipReason 没注入的原因。
 * @param {boolean} idleInjected 空转提示这一条**真的**注入了吗。
 * @param {boolean} messageInjected 消息提醒这一条**真的**注入了吗。
 * @param {boolean} hadHint 这一回合有没有空转提示文案。
 * @returns {string} 理由文本。
 */
function idleReason(policy, idleVerdict, skipReason, idleInjected, messageInjected, hadHint) {
    const parts = [String(policy?.reason ?? '')];
    const layer = Number.isFinite(Number(idleVerdict?.layer)) ? Number(idleVerdict.layer) : 0;
    if (layer > 0) parts.push('命中第 ' + layer + ' 层');
    if (idleInjected && hadHint) parts.push('已注入');
    else if (messageInjected) parts.push('本回合注入的是消息提醒（这一条没注入）');
    else if (skipReason !== '') parts.push(skipReason);
    return parts.filter((x) => x !== '').join('｜');
}
