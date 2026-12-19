/**
 * 目标契约账本：**append-only** 的变更台账。
 *
 * 一个会话一份「宪法」（四段：objective / allow / deny / acceptance）。
 * 账本只追加、不改写：每次声明、修订、放行都留一条记录，
 * 事后能完整回答「谁在什么时候把契约改成了什么、依据是什么」。
 *
 * 三条硬规矩：
 *   1. **只追加**：旧条目永远不被覆盖（端口只提供 append，没有 update）。
 *   2. **修订必须有理由**：`goal_amend` 的 reason 少于 {@link REASON_MIN_LENGTH}
 *      个字符就当没发生过（工具直接拒绝，不写账本）。
 *   3. **不静默丢数据**：生产端口优先走宿主的 storage-domain；拿不到就退化成
 *      stateDir 下的 JSON 文件，并**大声 warn** —— 绝不假装写成功了。
 *
 * 存储走**端口**（port）：本文件只认这三个方法
 *   - `load(goalId) → Promise<entries[]>`（正序）
 *   - `append(goalId, entry) → Promise<void>`
 *   - `listGoalIds() → Promise<string[] | null>`（列出账本里所有目标的 id；
 *     **返回 null = 这个端口不支持枚举** —— 不是空账本，也不是出错）
 * 换存储只换端口，账本语义不变。
 *
 * 与 `src/upstream/` 的关系：上游内核（requirements-alignment 0.4.2）的基线分类是
 * goal / explicitConstraints / mustPreserve / allowedScope / userDecisions，
 * 与本插件的**四段契约不是同一套 taxonomy**（本插件多了 `deny` 与 `acceptance`），
 * 所以这里保持本插件自己的形状、不做有损映射；上游内核留给漂移状态机那一单用。
 *
 * @module dsh-goal-contract/ledger
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findDuplicateDebt, collectClosedDebtContents } from './debts.js';
// ★★ v5（0.5.0）/ P2-1：未完结事项（note）—— 纯函数（叶子模块，不 import 仓内任何文件）。
import { NOTE_EVENTS, notesFromEntries } from './notes.js';
// ★ t84：新想法队列的条目形状（纯函数模块，账本这边只借它的口径）。
import { normalizeQueueEntry, reduceQueueEntries } from './queue.js';

import {
    DEBT_KINDS,
    DEBT_SETTLE_ACTIONS,
    DEBT_STATES,
    LEDGER_DEBT_KINDS,
    isDebtKind,
    isDebtState,
    normalizeAnchor,
    reduceDebts,
} from './debts.js';

import { numberHistoryEntries } from './rules.js';
import { reducePhaseTrail } from './rules.js';
// ★★ t83：验收「条目 + 里程碑」两层的共享口径（规则的**唯一真相**在 rules.js）。
//   账本这边只做「读旧账本 / 写新契约」两件事，口径本身不重写一份。
import {
    acceptanceItems,
    acceptanceMilestoneTotal,
    acceptanceTitles,
    findMilestone,
    // ★★ t85（F-3）：契约里「自带 done:true」的里程碑清单（= 无证据的自我宣布完成）。
    milestonesDeclaredDone,
    normalizeAcceptanceItems,
    normalizeMilestone,
    // ★★ v5（0.5.0）：验收结构改正 —— 里程碑为父、验收条目为子。
    //   canonicalAcceptanceText：验收段的「规范文本」（两代形状比的是同一件事）；
    //   contractMilestones：读侧把任一形状摊平成新形状的里程碑数组;
    //   legacyAcceptanceOf：新形状 → 0.4.0 形状的**派生投影**（兼容还没迁移的消费点）;
    //   migrateAcceptanceToMilestones：老契约 → 新契约（纯函数 + 幂等）;
    //   normalizeContractMilestones：写侧校验（非法输入抛中文错）。
    canonicalAcceptanceText,
    contractMilestones,
    legacyAcceptanceOf,
    migrateAcceptanceToMilestones,
    normalizeContractMilestones,
    readContractMilestones,
} from './rules.js';

// ★★ t13（拆环）：契约「是不是空的」判断搬到**叶子模块** contract-empty.js ——
//   本文件与 rules.js 互相 import 会成环，而 rules.js 那边也要用同一个判断，
//   所以真身放叶子模块，本文件与 rules.js 都从它拿（环就断了）。
import { CONTRACT_COMPARE_FIELDS, CONTRACT_FIELDS, contractIsEmpty } from './contract-empty.js';

export { reducePhaseTrail };

// ★★ t13（拆环）：这两个符号的**真身**在 contract-empty.js，本文件继续转出 ——
//   对外入口一个都不变（src/index.js / src/tools.js 一个字都不用改）。
export { CONTRACT_COMPARE_FIELDS, CONTRACT_FIELDS, contractIsEmpty };

// ★★ v5（0.5.0）：验收结构改正 —— 对外一个入口，免得各处 import 路径写错。
export {
    acceptanceItems,
    acceptanceMilestoneTotal,
    acceptanceTitles,
    findMilestone,
    milestonesDeclaredDone,
    normalizeAcceptanceItems,
    normalizeMilestone,
    canonicalAcceptanceText,
    contractMilestones,
    legacyAcceptanceOf,
    migrateAcceptanceToMilestones,
    normalizeContractMilestones,
    readContractMilestones,
};

export {
    DEBT_KINDS,
    DEBT_SETTLE_ACTIONS,
    DEBT_STATES,
    LEDGER_DEBT_KINDS,
    isDebtKind,
    isDebtState,
    normalizeAnchor,
    reduceDebts,
};

export { numberHistoryEntries };

/**
 * 账本条目的类型（**唯一真相**：别处一律从这里派生，别再各写一份）。
 *
 * - `declare` / `amend`：契约变更（占修订号）。
 * - `ack`：一次被允许的探索（不改契约、不占修订号）。
 * - `milestone`：一次进展（**记「干成了什么」**，不改契约、不占修订号）。
 * - `card`：一张**自动目标卡**（模型只抽取四个字段，objective 来自契约）。
 * - `queue`：一条**新想法队列**条目（代码路由过来的新想法）。
 * - `route`：一次**目标路由**的决定（append / queue / skip）——
 *   「用户这句话挂不上任何验收条」时，模型必须三选一；选了什么、为什么，
 *   都记在这一条里（跳过也要记理由 —— 没有理由的跳过等于默认放行）。
 *
 * ★ 为什么「里程碑」也算账本条目：账本以前只记目标变更，用户干了两天
 *   回来看进度，只看到一堆「目标改过几次」——**干了什么没处可查**。
 *   里程碑补的就是这一段：台账从此也是任务日记。
 *
 * ★ card / queue **不是契约变更**：它们不改契约、不占修订号
 *   （`contractOfEntries` 只认 declare/amend），也不进变更台账列表
 *   （面板的 `LEDGER_HIDDEN_KINDS` 把它们藏起来 —— 台账只记目标）。
 */
export const LEDGER_KINDS = Object.freeze(['declare', 'amend', 'ack', 'milestone', 'card', 'queue', 'route']);

/**
 * 账本条目的**状态事件**类型（与上面那四种「契约变更」分开列）。
 *
 * ★ 为什么单独一个数组（不并进 {@link LEDGER_KINDS}）：
 *   那四种是「契约变更」家族 —— 声明 / 修订 / 放行 / 进展；
 *   状态事件是另一个家族 —— 它**不改契约**，只改「这个目标现在处于什么状态」。
 *   分开列，读侧就能一眼分清「这条改了契约」与「这条只改了状态」。
 *
 * - `complete`：目标完成（带完成时刻与原因）。
 * - `pause`：目标暂停（带时刻与原因）。
 *
 * ★ 契约四段（objective / allow / deny / acceptance）在这两种事件里**一个字都不改**
 *   —— 状态归约是**另算的**（见 {@link reduceGoalState}）。
 */
export const LEDGER_STATE_KINDS = Object.freeze(['complete', 'pause']);

/**
 * 账本条目的**完成申请 / 恢复**类型（0.5.3 第二块新增；与状态事件分开列）。
 *
 * ★ 为什么单独一个数组（不并进 {@link LEDGER_STATE_KINDS}）：
 *   状态事件是「**已经**发生的状态变化」（完成 / 暂停）；
 *   这两条是「**流程**的两步」——「申请完成（还没确认）」与「恢复（重新激活）」。
 *   分开列，读侧就能一眼分清「目标真的完成了」与「只是在等用户点头」。
 *
 * - `complete-requested`：模型**申请**完成（用户还没确认）⇒ 状态仍是「进行中」。
 * - `restart`：已完成的目标被**重新激活**为「进行中」（恢复**不需要**用户确认）。
 *
 * ★ 两条都**不改契约**（contractOfEntries 只认 declare / amend）——
 *   契约四段一个字都不动，动的只是「这个目标现在处于什么状态」。
 */
export const LEDGER_LIFECYCLE_KINDS = Object.freeze(['complete-requested', 'restart']);

/** `complete-requested` 的**申请状态**取值（写在条目的 `request.status` 里）。 */
export const COMPLETION_REQUEST_STATUSES = Object.freeze(['pending', 'declined']);

/**
 * 账本条目的**验收勾选**类型（`accept`）。
 *
 * ★ 为什么是账本条目、而不是另存一份状态文件：
 *   勾选/取消勾选是**历史**（谁在什么时候勾了哪一条）→ 必须**只追加**，
 *   绝不许改写或删除旧记录（账本是 append-only 的）。
 *   当前勾选态 = **最后一条** accept 记录说了算（见 {@link reduceAcceptanceChecks}）。
 */
export const LEDGER_ACCEPT_KINDS = Object.freeze(['accept']);

/**
 * 账本条目的**未完结事项（note）**类型（`note`）。
 *
 * ★ v5（0.5.0）/ P2-1：未完结事项收成「**一条 note，不分类型**」（施工总纲 §3）。
 *   落盘是 **append-only**：每次 add / settle 追加一条 note 事件，
 *   当前状态 = **最后一条**同 id 的事件说了算（见 notes.js 的 reduceNotes）。
 *   ★ 它**不参与**任何既有归约（契约 / 验收勾选 / 补证计数）——
 *     老账本语义一个字不变，老账（kind='owe'）照旧照旧。
 */
export const LEDGER_NOTE_KINDS = Object.freeze(['note']);

/**
 * 账本条目的**验收结案**类型（`acceptance-closed`）。
 *
 * ★ 要解决的真 bug（2026-11-24 用户拍板）：
 *   **替换目标陈述**（`goal_lifecycle(action:"amend")` 带 objective；旧 `goal_route` 的 replace 已删除）
 *   **只换目标陈述（objective）**，不碰验收条目（acceptance）——
 *   换完目标后，旧目标的验收原样留着标「进行中」，账本里**没有任何一条记录说明它们怎么了**：
 *   目标和验收对不上，但没人知道。
 *   用户拍板的修法（方案 A）：**能自动判断的自动做，判断不了的才拦** ——
 *   旧验收**全勾完** → 自动结案归档；旧验收**没勾完** → 拒绝这次 replace。
 *
 * ★ 为什么必须是**账本条目**（而不是另存一份状态文件）：
 *   这个插件的状态一律从账本事件**算出来**（见 {@link reduceAcceptanceState}）——
 *   另存一份状态就是第二份真相，两份一漂移就说不清「这条到底算不算数」。
 *   所以「结案」本身就是一条 append-only 事件：历史改不了、事后查得到、能抗重启。
 *
 * ★ 载荷形状（写在条目的 `closed` 字段里，见 {@link normalizeAcceptanceClosedPayload}）：
 *   - `closedAcceptanceTitles: string[]` —— 哪几条验收被结案（**标题原文**）；
 *   - `reason` —— `'goal-replaced' | 'goal-completed' | 'explicit'`（白名单外一律当 `explicit`）；
 *   - `at` —— 结案时刻（与条目时刻一致；freezeEntry 会补时间戳）。
 *
 * ★ 身份口径：**标题**（不是序号）——
 *   序号会随插入位移；标题也可能被改写，但结案事件记的就是「当时契约里那几条的原文」，
 *   读侧拿**当前契约的标题**去对（与 {@link reduceAcceptanceChecks} 的「文本是身份」同一把尺）：
 *   对得上 → 这条已结案；对不上（契约后来把验收改了）→ 那已经是**新条目**了，不该继承结案态。
 */
export const LEDGER_ACCEPTANCE_CLOSED_KINDS = Object.freeze(['acceptance-closed']);

/**
 * 验收结案的**原因**白名单。
 *
 * - `goal-replaced`：目标被换掉，旧验收随之结案归档。
 * - `goal-completed`：目标收尾，旧验收随之结案归档。
 * - `explicit`：手工 / 其它原因结案（白名单外的值一律归到这一档 —— 宁可说「手工」，
 *   也不许编一个不存在的原因）。
 */
export const ACCEPTANCE_CLOSED_REASONS = Object.freeze(['goal-replaced', 'goal-completed', 'explicit']);

/**
 * 账本条目的**里程碑被拒**类型（`reject`）。
 *
 * ★ 为什么失败也要记账（2026-11-06 用户契约第④条）：
 *   契约原话是「补证 2 次仍不过则升级给用户拍板，**模型不许自己放过**」。
 *   要能数出「补证了几次」，就必须把**每一次被拒**都留下记录 ——
 *   以前失败什么都不写，于是模型可以无限重试，那句「不许自己放过」等于空话。
 *
 * ★ 它**不算完成**：`reduceAcceptanceChecks` 只认 `kind === 'accept'`，
 *   所以 reject 记录不会把里程碑点亮（这是故意的）。
 */
export const LEDGER_REJECT_KINDS = Object.freeze(['reject']);

/**
 * 账本条目的**正式偏差单**类型（`deviation`）。
 *
 * ★ 为什么要有它（施工总纲 §15.5「把补证锁死的三条出路升级成正式偏差单」）：
 *   有些验收条目**标准本身就写错了**（不可证、实现细节、容器环境永远跑不通）——
 *   让模型一遍遍补证是把标准的问题算到模型头上。质量管理体系里这有一条正式出口：
 *   提出偏差 → 评估影响 → 责任人批准 → 限定范围与期限 → **到期复审**（ISO 9001 8.7）。
 *   这里就是那条出口的账本留痕：**原因 + 补偿证据 + 期限 + 到期复审**，一个字段不少。
 *
 * ★ 它**不改契约、不算完成、也不算补证失败**：
 *   `contractOfEntries` 只认 declare / amend，`reduceAcceptanceChecks` 只认 accept，
 *   `countRejections` 只认 reject —— 所以它**不影响**任何既有读数（老账本语义一个字不变）。
 *
 * ★ 载荷（写入端只管形状：现行是 `goal_note(action:"add")` 的偏差单；旧 `goal_todo{action:"owe"}`
 *   已随工具删除）：
 *   reason（为什么走偏差）/ compensation（补偿证据）/ dueAt（到期复审时刻）
 *   / status（open | reviewed | closed）/ createdAt（提出时刻）。
 *   ★ 这些字段已登记在 freezeEntry 的 deviation 分支里；读侧用 {@link reduceDeviations}。
 */
export const LEDGER_DEVIATION_KINDS = Object.freeze(['deviation']);

/**
 * 插件自己写的**记账类**记录（每轮都在写，**不是**「有人介入」）。
 *
 * ★ t93（F2）：`countRejections` 数「连续被拒」时**跳过**这些记录 ——
 *   它们是插件的**自动留痕**（动作轨迹 / 捕获自动流转 / 抽样 / 阶段变化），
 *   把 reject 链打断会让真机上的补证锁死**永远够不到**（t89 实测：第 3 次仍是「第 1 次」）。
 *   ★ 真正算「有人介入」的（declare / amend / accept / complete / pause …）**仍然断链** ——
 *     用户改了目标或别的动作插进来，之前那次被拒就该重新算。
 *
 * ★ `deviation`（偏差单）不在这里：它有自己的一条跳过规则（见 countRejections）。
 */
export const LEDGER_BOOKKEEPING_KINDS = Object.freeze(['action', 'route', 'capture-sample', 'phase']);

/**
 * ★★★ 面板回包瘦身（T1）：状态回包**默认只发最近多少条**账本条目。
 *
 * ★ 为什么要有这个上限：账本条数随会话时长线性增长（真机一次状态构建就是
 *   1200+ 条 / 5MB 回包）—— 面板真正显示的只有最近那几十条，
 *   把全量塞进回包既拖慢又撑爆网络。**全量走分页**，面板要历史自己翻页。
 *
 * ★ 这是**唯一一份**口径：state-route.js 那边也从这里 import（不许另写一个 200）。
 *
 * @type {number}
 */
export const PANEL_ENTRY_LIMIT = 200;

/**
 * ★★★ 面板「可见变更」的**排除项**（记账类 = 插件自己的自动留痕）。
 *
 * ★ 口径（本仓唯一一份）：`action` / `route` / `capture-sample` 这三种是
 *   插件每轮都在写的**记账留痕**（动作轨迹 / 捕获自动流转 / 抽样），
 *   它们**不改变面板上用户看得见的东西** ⇒ 不算「可见变更」。
 *   ★ 其余 kind（declare / amend / accept / milestone / owe / note …）
 *     **都算可见变更** —— 面板上的东西真的变了。
 *
 * ★ 注意：这里与 {@link LEDGER_BOOKKEEPING_KINDS} **不是同一份** ——
 *   那一份还含 `phase`（阶段变化，用于「连续被拒」计数），是**另一条用途**；
 *   这一份只管「要不要刷新面板」。
 *
 * @type {readonly string[]}
 */
export const BOOKKEEPING_LEDGER_KINDS = Object.freeze(['action', 'route', 'capture-sample']);

/**
 * 这一条账本条目算不算「面板可见变更」。
 *
 * ★ 只认 {@link BOOKKEEPING_LEDGER_KINDS} 里那几种是「记账留痕」（不算可见变更），
 *   **其余 kind 一律算可见**（包括将来才有的新 kind —— 宁可多刷一次，不许漏刷）。
 *
 * @param {unknown} kind 账本条目的 kind。
 * @returns {boolean} 算可见变更 ⇒ true。
 */
export function isVisibleLedgerKind(kind) {
    return !BOOKKEEPING_LEDGER_KINDS.includes(String(kind ?? ''));
}

/**
 * 偏差单的三个状态（**白名单**：白名单外的值一律丢弃，不许瞎显示）。
 *
 * - `open`：已提出，等复审（未到期 / 已到期都还是这一档，到期由 dueAt 判）。
 * - `reviewed`：已复审过（人看过，结论另记）。
 * - `closed`：已关闭（这件事不再追）。
 */
export const DEVIATION_STATUSES = Object.freeze(['open', 'reviewed', 'closed']);

/**
 * 账本条目的**目标变更被拒**类型（`deny`）。
 *
 * ★ 为什么拒绝也要记账（t22 验收第 5 条原话）：
 *   「拒绝改目标的场景要留痕（写台账，说明被拒原因与轮次来源），便于事后核查」。
 *   以前只在 apply-error.log 里写一行诊断 —— 那个文件**不进面板、不随账本走**，
 *   事后想查「哪个会话在哪一轮想改目标、被哪条规则拒了」基本查不到。
 *
 * ★ 它**不算变更**：`contractOfEntries` 只认 declare/amend，
 *   所以 deny 记录不会改当前契约（这是故意的）。
 * ★ 面板的变更台账**不渲染它**（client.js 的 LEDGER_HIDDEN_KINDS 里有 'deny'）：
 *   用户明确要求台账「只记录目标」，拒绝记录是给核查用的。
 */
export const LEDGER_DENY_KINDS = Object.freeze(['deny']);

/**
 * M1 契约对账硬闸的三种留痕（2026-11-09）。
 *
 * ★ 为什么必须进账本（而不是只存内存）：闸要**抗重启** —— 重启之后
 *   「这一轮用户发过话没有」「这一轮对过账没有」必须还能重建出来，
 *   否则重启一次闸就失效（或反过来把模型锁死）。
 *
 * armed   —— 用户发话，本轮开始「待对账」；
 * acked   —— 对账类工具被调用过（goal_ack / goal_amend / goal_history / goal_debts /
 *            goal_contract_claim / goal_lifecycle；`goal_get` 从来不存在，t65 已清掉）；
 * blocked —— 被闸拦了一次（含被拦工具名）。
 */
export const ACK_GATE_KINDS = Object.freeze(['ack-gate-armed', 'ack-gate-acked', 'ack-gate-blocked']);

/**
 * 从账本条目里归约出「对账闸」需要的时间线（抗重启的唯一真相来源）。
 *
 * ★ 陌生 kind 一律忽略（历史账本里可能有以后才有的类型）—— **绝不许抛**，
 *   一条读不懂的老记录不该让整道闸失效。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {{armedAt: number, ackedAt: number, blockedAt: number, blockedTool: string}}
 */
/**
 * 「这一轮已经拦过一次了吗」——喂给 judgeAckGate 的 blockedThisTurn。
 *
 * ★ 2026-11-09 真机死锁的兜底：ackGateTimesFrom 把 blockedAt 带回来之后，
 *   判定就能知道「同一轮已经拦过一次」，从而放行 —— 每轮最多拦一次，绝不锁死模型。
 *
 * @param {{armedAt?: number, blockedAt?: number}} times ackGateTimesFrom 的结果（或内存态）。
 * @returns {boolean} 本轮（armedAt 之后）已经拦过一次 → true。
 */
export function ackGateBlockedThisTurn(times) {
    const armedAt = Number(times?.armedAt ?? 0);
    const blockedAt = Number(times?.blockedAt ?? 0);
    if (!Number.isFinite(armedAt) || !Number.isFinite(blockedAt)) return false;
    if (blockedAt <= 0) return false;
    return blockedAt >= armedAt;
}

export function ackGateTimesFrom(entries = []) {
    const out = { armedAt: 0, ackedAt: 0, blockedAt: 0, blockedTool: '', ackedTool: '' };
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || typeof entry !== 'object') continue;
        const at = Number(entry.at ?? 0);
        if (!Number.isFinite(at)) continue;
        // ★ 字段口径：`freezeEntry` 只保留白名单字段，所以「被拦的是哪个工具」写在 `from` 上
        //   （`entry.tool` 只是兼容更早的写法，读取时优先用它），会话 id 就是 `goalId`。
        const tool = String(entry.tool ?? entry.from ?? '').trim();
        if (entry.kind === 'ack-gate-armed' && at > out.armedAt) out.armedAt = at;
        if (entry.kind === 'ack-gate-acked' && at > out.ackedAt) {
            out.ackedAt = at;
            out.ackedTool = tool;
        }
        if (entry.kind === 'ack-gate-blocked' && at > out.blockedAt) {
            out.blockedAt = at;
            out.blockedTool = tool;
        }
    }
    return out;
}

/**
 * 同一个里程碑「补证几次仍不过就该升级给用户」的上限。
 *
 * ★ 2 = 用户契约写的数字，不要随手调大：调大等于放宽「不许自己放过」。
 */
export const MAX_ACCEPT_ATTEMPTS = 2;

/**
 * 数某条验收条件**连续**被拒了几次（从账本末尾往回数，遇到别的记录就停）。
 *
 * ★ 为什么是「连续」而不是「累计」（2026-11-06 自己抓到的设计缺陷）：
 *   累计计数会**把人永久锁死** —— 一条里程碑被拒满 2 次之后，
 *   哪怕后来找到了正确证据也永远标不上，这跟「升级给用户拍板」正好相反：
 *   用户拍板了，就该能继续。
 *   改成连续计数后，语义变成**「这一轮连试了几次都不行」**：
 *   中间只要发生任何别的记账（用户撤销、重新标记、用户发话后的新动作），
 *   计数自然归零，等于「用户已经介入过了」。
 *
 * ★ 撤销（checked:false 的 accept）不算拒绝，所以「撤销再来」不会累计。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {number} index 验收项序号（0 基）。
 * @param {string} [milestoneId] 里程碑 id（t83 两层：补证次数**按里程碑各算各的**）。
 *   不给 = 数「整条验收」的次数（与从前一致）。
 * @returns {number} 连续被拒次数。
 */
export function countRejections(entries, index, milestoneId = '') {
    const wanted = Number(index);
    if (!Number.isFinite(wanted)) return 0;
    const wantedMilestone = String(milestoneId ?? '').trim();
    const list = Array.isArray(entries) ? entries : [];
    let count = 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const entry = list[i];
        if (!entry || typeof entry !== 'object') continue;
        // ★★★ t29：**插件自己写的偏差单不算「有人介入」** —— 它恰恰是「这条还在连着被拒」
        //   的自动留痕（补证锁死时登记）。跳过它继续往前数，否则「连续被拒」会在锁死那一刻
        //   归零 → 下一轮不再 escalate → 出路/欠账/偏差单全都不再出现（真机刚踩到）。
        if (LEDGER_DEVIATION_KINDS.includes(entry.kind)) continue;
        // ★★★ t93（F2）：插件自己写的**记账类**记录同样**跳过**，不许把 reject 链打断。
        //   为什么：这些记录**每轮都在写**（`action` = 「第 N 轮动了 1 种工具调用」、
        //   `route` = 「捕获未裁决自动流转…」、`capture-sample` = 抽样、`phase` = 阶段变化），
        //   它们不是「有人介入」——是插件自己在记账。打断链 ⇒ 真机上连续被拒永远数不到
        //   MAX_ACCEPT_ATTEMPTS ⇒ 既不 escalate、也不登记偏差单（t89 实测：第 3 次仍是「第 1 次」）。
        //   ★ 真正算「有人介入」的（declare / amend / accept / complete / pause …）**仍然断链**。
        if (LEDGER_BOOKKEEPING_KINDS.includes(entry.kind)) continue;
        // 遇到任何其它非 reject 的记录就断开：说明那之后有人（用户或别的动作）介入过。
        if (entry.kind !== 'reject') break;
        const info = entry.accept;
        if (!info || typeof info !== 'object') break;
        // 别的里程碑的 reject 也算断开（这是「这一条」连试几次）。
        if (Number(info.index) !== wanted) break;
        // ★★ t83：里程碑级拒绝与「整条验收」的拒绝**分开计数** ——
        //   勾第 2 个里程碑不该被第 1 个里程碑的失败次数挡住。
        if (String(info.milestone ?? '').trim() !== wantedMilestone) break;
        count += 1;
    }
    return count;
}

/**
 * 取「验收段」的数组形状（**两代契约都吃**）。
 *
 * ★ v5（0.5.0）：调用方可以直接把**整个契约**传进来 ——
 *   新形状（`milestones`）与老形状（`acceptance`）都取得到验收段，
 *   内部再摊平成 0.4.0 的两层条目（读侧唯一口径）。
 *
 * @param {any} input 验收数组 / 契约 / null。
 * @returns {any[]}
 */
function acceptanceArrayOf(input) {
    if (Array.isArray(input)) return input;
    if (input && typeof input === 'object') return legacyAcceptanceOf(input);
    return [];
}

/**
 * 一条 accept 记录里「被勾的那一条」的标题。
 *
 * ★ v5：新记录用 `acceptanceText`（验收条目的话），老记录用 `milestoneText`。
 *
 * @param {any} info accept 记录载荷。
 * @returns {string}
 */
function leafTextOf(info) {
    const text = typeof info?.acceptanceText === 'string' ? info.acceptanceText.trim() : '';
    if (text !== '') return text;
    const legacy = typeof info?.milestoneText === 'string' ? info.milestoneText.trim() : '';
    return legacy;
}

/**
 * 归约「验收条件」的勾选态（**append-only**：同一条验收项最后一条记录说了算）。
 *
 * ★ 2026-11-09 修 P0-3a：`accept.text` 是「标这条时契约里的原文」，文本对不上就不认
 *   （否则 amend 一改文本，旧 ✅ 会凭空长回来；当晚实测 amend 两次面板冒出 10 条 ✅）。
 *   空 text 也**不认**（老记录无法证明标的是哪一条，宁可漏认不可误认）。
 *
 * ★★ 2026-11-09 修 A4（真机实测：amend 中间插入一条 → 勾选全丢；交换顺序 → 勾选全丢）：
 *   P0-3a 那一版是「index + 文本都要对上」—— 序号一位移，未改动的条目就全对不上了。
 *   可**文本没变就说明还是同一条验收项**，凭什么丢？所以匹配口径改成：
 *     ① 有当前契约时，**文本是身份**，序号只用来消歧「同一段文本出现多次」；
 *     ② 按当前 `acceptance` 建「文本 → 出现序号队列」，历史 accept 记录按时间正序遍历，
 *        每条用自己的 `text` 取队列里的**下一个**同文本位置 → 落勾选态；
 *     ③ 队列空了（同文本记录比契约里的出现次数还多）→ 落到该文本**上一次命中的位置**，
 *        这样「先勾后取消」仍成立（最后一条说了算），而不是把取消记录丢掉；
 *     ④ 文本在当前契约里**根本不存在** → 丢弃（P0-3a 不回退：旧 ✅ 不跟到新文本上）。
 *   结果：原样 / 中间插入 / 交换顺序 / 末尾追加 都保勾选；只有**文本真的变了**才重置。
 *   ★ 没给 `acceptance` 的老调用方保持旧行为（只按 index 落，不做文本校验）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {string[]} [acceptance] 当前契约的验收条件原文（**匹配基准**）。
 * @returns {Map<number, {checked: boolean, text: string}>} 验收项序号 → 勾选态。
 */
export function reduceAcceptanceChecks(entries, acceptance = null) {
    // ★★ t83：验收可能是旧式字符串数组、也可能是「条目 + 里程碑」两层 ——
    //   统一摊平成条目（{title, milestones}）再算：**两种形状同一套口径**。
    // ★★ v5：也能直接吃**整个契约**（新形状 / 老形状都吃）—— 内部取它的验收段。
    const list = acceptanceArrayOf(acceptance);
    const items = acceptanceItems(list);
    const current = acceptance === null ? null : items.map((item) => item.title);
    const result = new Map();
    // ★ 文本 → 「当前契约里还没被占用的出现序号」队列（重复文本按出现顺序一一对应）。
    const slots = new Map();
    // ★ 文本 → 上一次命中的序号：队列空了以后，同文本的后续记录仍落回这个位置，
    //   否则「先勾后取消」里的取消那一条会被丢掉 —— 等于勾选永远取消不掉。
    const lastSlot = new Map();
    if (current !== null) {
        for (let i = 0; i < current.length; i += 1) {
            const text = current[i];
            if (text === '') continue;
            const queue = slots.get(text);
            if (queue) queue.push(i);
            else slots.set(text, [i]);
        }
    }
    // ★★ t83：里程碑的勾选态（条目序号 → 里程碑 id → 状态；最后一条记录说了算）。
    const milestoneChecks = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind !== 'accept') continue;
        const info = entry.accept;
        if (!info || typeof info !== 'object') continue;
        // ★★ v5：两代 accept 记录 —— 老记录带 `index` + `milestone`（老叶子 id），
        //   新记录带 `milestone`（里程碑 id）+ `acceptance`（验收条目 id）。
        //   条目（父）的身份统一按**标题**认：新记录没有 `text`，用 `milestoneText` 顶上。
        const acceptanceId = String(info.acceptance ?? '').trim();
        const isNewShape = acceptanceId !== '';
        const text = typeof info.text === 'string' && info.text !== ''
            ? info.text
            : (typeof info.milestoneText === 'string' ? info.milestoneText : '');
        // 老调用方（没给当前契约）：保持旧行为，只按 index 落，不做文本校验。
        if (current === null) {
            const index = Number(info.index);
            if (!Number.isFinite(index) || index < 0) continue;
            result.set(index, { checked: info.checked === true, text });
            continue;
        }
        if (text === '') continue;
        const queue = slots.get(text);
        let index;
        if (Array.isArray(queue) && queue.length > 0) {
            index = queue.shift();
            lastSlot.set(text, index);
        } else if (lastSlot.has(text)) {
            // 同文本的记录比契约里的出现次数还多：仍落回同一个序号，最后一条说了算。
            index = lastSlot.get(text);
        } else {
            // 文本在当前契约里根本不存在 → 丢弃（P0-3a：旧 ✅ 绝不跟到新文本上）。
            continue;
        }
        // ★★ t83：**里程碑级**记录（带 milestone id）只管那一个里程碑，
        //   **不把整条验收算成已勾上**（否则「勾了第 1 个里程碑」会点亮整条）。
        const milestoneId = String(info.milestone ?? '').trim();
        if (milestoneId === '') {
            result.set(index, { checked: info.checked === true, text });
            continue;
        }
        // 条目本身要在场（面板要看得见它下面那些里程碑），但**不算被勾上**。
        if (!result.has(index)) result.set(index, { checked: false, text });
        // ★ 里程碑的**身份是 id**（不是序号、也不是标题 ——
        //   序号会随插入位移，标题会被改写，id 才是稳定的那个）。
        //   契约里已经没有这个 id → 丢弃（旧 ✅ 不跟到新里程碑上，同 P0-3a 的口径）。
        // ★★ v5：老记录的 `milestone` 是**老叶子 id**，迁移后落在 `legacyId` 里 ——
        //   认它就等于「历史勾选定位回新验收条目」（进度与迁移前一致）。
        const hit = (items[index]?.milestones ?? []).find((one) => (
            (isNewShape && one.id === acceptanceId)
            || (!isNewShape && one.id === milestoneId)
            || (!isNewShape && one.legacyId !== undefined && one.legacyId === milestoneId)
            || (!isNewShape && leafTextOf(info) !== '' && one.title === leafTextOf(info))
        ));
        if (!hit) continue;
        const bucket = milestoneChecks.get(index) ?? new Map();
        bucket.set(hit.id, {
            checked: info.checked === true,
            text: hit.title,
            evidence: typeof info.evidence === 'string' ? info.evidence : '',
            exitCode: Number.isFinite(Number(info.exitCode)) ? Number(info.exitCode) : -1,
        });
        milestoneChecks.set(index, bucket);
    }
    // 把里程碑状态挂回每个条目：**条目本身勾上了 → 它的里程碑全部算完成**
    //   （「勾整条」与「勾其中一条里程碑」是同一种「这条做到了」的两种说法）。
    for (const [index, value] of result) {
        const own = milestoneChecks.get(index);
        value.milestones = (items[index]?.milestones ?? []).map((one) => {
            const found = own?.get(one.id);
            return {
                id: one.id,
                title: one.title,
                // ★★ t3：契约里写的 `milestones[].done` 是**声明的初始状态** ——
                //   以前这个字段**完全没人读**（能写、写了无效、还不提示），
                //   现在它当「初始勾上」用；**有 accept 记录时以记录为准**
                //   （含 checked:false 的撤销 —— 不能被初始值盖回去）。
                checked: value.checked === true
                    || (found ? found.checked === true : one.done === true),
                evidence: found?.evidence ?? '',
                exitCode: found?.exitCode ?? -1,
            };
        });
    }
    return result;
}

/**
 * 从一条账本条目里取出「验收结案」载荷（**两条入口，同一个归一化结果**）。
 *
 * ★ 为什么有两条入口：
 *   - **正典**：嵌套载荷 `entry.closed = { closedAcceptanceTitles, reason, at }`
 *     （与 accept / card / queue / debt 同一套载荷模式，见 {@link normalizeAcceptanceClosedPayload}）；
 *   - **兼容**：顶层字段 `entry.closedAcceptanceTitles` + `entry.closedReason`。
 *   两条入口**归一化成同一个形状**再往下走 —— 归约层只认这一个形状，
 *   所以「同一件事两个真相」的风险没有出现（写侧用哪种写法都不会丢内容）。
 *
 * @param {any} entry 账本条目。
 * @returns {{closedAcceptanceTitles: string[], reason: string, at: number}|null}
 */
export function acceptanceClosedPayloadOf(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const nested = normalizeAcceptanceClosedPayload(entry.closed);
    if (nested !== null) return nested;
    if (!Array.isArray(entry.closedAcceptanceTitles)) return null;
    return normalizeAcceptanceClosedPayload({
        closedAcceptanceTitles: entry.closedAcceptanceTitles,
        reason: entry.closedReason,
        at: entry.at,
    });
}

/**
 * 归约「验收结案」事件（`kind='acceptance-closed'`）→ 验收标题 → 结案信息。
 *
 * ★ 口径：**最后一条**结案记录说了算（append-only 账本的通用口径，与 accept 记录一致）。
 * ★ 只认 `kind === 'acceptance-closed'` 的条目 —— 别的 kind 就算带了同样的字段也不认
 *   （账本里出现没见过的 kind 时要**跳过**，绝不让面板炸掉）。
 * ★ 载荷读不出来（形状不对 / 一条都没说）的条目**直接跳过**：
 *   一条「结案了什么都没说」的记录比没有记录更坏 —— 它会让读侧以为「没结案任何东西」。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {Map<string, {reason: string, at: number}>} 验收标题（trim 后） → 结案信息。
 */
export function reduceAcceptanceClosed(entries = []) {
    const out = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || typeof entry !== 'object') continue;
        if (String(entry.kind ?? '') !== 'acceptance-closed') continue;
        const payload = acceptanceClosedPayloadOf(entry);
        if (payload === null) continue;
        // ★ 时刻以**条目时刻**为准（条目才是账本上的事实）；条目没时刻才用载荷里的。
        const stamp = Number(entry.at);
        const at = Number.isFinite(stamp) ? stamp : payload.at;
        for (const title of payload.closedAcceptanceTitles) {
            out.set(title, { reason: payload.reason, at });
        }
    }
    return out;
}

/**
 * 验收两层的**完整视图**（每条验收 + 每条里程碑 + 各自的勾选态）。
 *
 * ★ 为什么要有它：{@link reduceAcceptanceChecks} 只覆盖「有 accept 记录」的条目；
 *   面板与 goal_complete 需要**每一条**验收、**每一个**里程碑都在场
 *   （没标过就是未完成 —— 少一条就等于把「还差什么」说漏了）。
 *
 * ★★ t3（2026-11-11 真机修）：契约里写的 `milestones[].done` 现在**真的生效** ——
 *   它是**声明的初始状态**（以前没人读 → 能写、写了无效、还不提示），
 *   账本里的 accept 记录**覆盖**它（包括 checked:false 的撤销）。
 *   `done` 数与客户端 isAcceptanceDone **同一口径**（整条勾了 **或** 里程碑全做完）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {any} [acceptance] 当前契约的 acceptance（旧式字符串数组 / 两层对象数组都吃）。
 * @returns {{items: Array<{index: number, title: string, checked: boolean, milestones: Array<{id: string, title: string, checked: boolean, evidence: string, exitCode: number}>}>, done: number, total: number, milestoneDone: number, milestoneTotal: number}}
 */
export function reduceAcceptanceState(entries, acceptance = null) {
    // ★★ v5：也能直接吃**整个契约**（新旧两代形状都吃）。
    const items = acceptanceItems(acceptanceArrayOf(acceptance));
    const checks = reduceAcceptanceChecks(entries, acceptance);
    // ★★ task-19：**验收结案**（kind='acceptance-closed'）——
    //   「这几条随旧目标结案了，不再作数」。不认这一层，旧验收会永远挂着标「进行中」。
    const closedMap = reduceAcceptanceClosed(entries);
    const list = items.map((item, index) => {
        const found = checks.get(index);
        const itemChecked = found?.checked === true;
        // ★ 身份口径：**标题**（trim 后）——与 reduceAcceptanceChecks 的「文本是身份」同一把尺。
        //   契约后来把验收改了（标题对不上）→ 那已经是**新条目**了，不该继承结案态。
        const closed = closedMap.get(String(item.title ?? '').trim()) ?? null;
        return {
            index: index + 1,
            title: item.title,
            checked: itemChecked,
            milestones: item.milestones.map((one) => {
                const hit = (found?.milestones ?? []).find((m) => m.id === one.id);
                return {
                    id: one.id,
                    title: one.title,
                    // ★★ t3：契约里写的 `milestones[].done` 是**声明的初始状态**
                    //   （以前没人读它 → 写了完全无效）。这里当「初始勾上」用；
                    //   **有 accept 记录时以记录为准** —— 包括 checked:false 的撤销，
                    //   不能被契约里的初始值盖回去。
                    checked: itemChecked
                        || (hit ? hit.checked === true : one.done === true),
                    evidence: hit?.evidence ?? '',
                    exitCode: hit?.exitCode ?? -1,
                };
            }),
            // ★★ task-19：已结案的条目 —— 状态是「**已结案**」而不是「进行中」。
            //   ★ 「没有就不建字段」：没结案时条目与从前**逐字节相同**（回归保护，
            //     见 test/acceptance-closed.test.mjs）。
            ...(closed === null ? {} : {
                closed: true,
                closedReason: closed.reason,
                closedAt: closed.at,
            }),
        };
    });
    // ★★ task-19：已结案的条目**不再计入「进行中」** —— 分母（total）与分子（done）
    //   都只算**有效**条目。这正是要修的那个现象：「旧目标的验收原样留着标进行中」。
    //   没结案时 active === list，下面四个数字与从前**逐字节相同**。
    const active = list.filter((one) => one.closed !== true);
    const closedCount = list.length - active.length;
    return {
        items: list,
        // ★★ t3：done 数与**客户端 isAcceptanceDone 同一口径** ——
        //   一条验收算「已完成」= 整条被勾上了，**或者**它下面的里程碑全做完了。
        //   （以前服务端只数「整条勾了」，客户端数两种 → 同一份数据两个数字对不上。）
        done: active.filter((one) => one.checked
            || (one.milestones.length > 0 && one.milestones.every((m) => m.checked))).length,
        total: active.length,
        milestoneDone: active.reduce((sum, one) => sum + one.milestones.filter((m) => m.checked).length, 0),
        milestoneTotal: active.reduce((sum, one) => sum + one.milestones.length, 0),
        // ★ 已结案条数 —— **没有就不建字段**（没结案时返回值与从前逐字节相同）。
        ...(closedCount > 0 ? { closedCount } : {}),
    };
}

/**
 * 修订 acceptance 时把旧里程碑的**完成态**（done / doneAt）迁移到新里程碑上（★ B层★★★-1）。
 *
 * ★ 要修的真 bug（用户 2026-11-22 拍板按方案 B 执行）：
 *   `goal_amend` 全量替换 acceptance 数组时，旧里程碑的完成态被整段冲掉 ——
 *   真机实测：契约修订前面板 6/6，修订后掉成 0/6（用户看着像白干了一遍）。
 *   根因：写侧只认「新数组」，旧数组里的 done / doneAt 直接丢掉。
 *
 * ★ 身份口径（**里程碑 id 才是稳定身份**：序号会随插入位移、标题会被改写）：
 *   ① **同 id** → 迁移（id 不变、只改了标题也迁移）；
 *   ② id 对不上 → **按标题兜底**（id 换了但标题没换 → 迁移）；
 *   ③ 两者都对不上 → 这个旧勾选**作废**，由调用方在返回值里明示「作废 N 个勾」（不许静默丢）。
 *
 * ★ 「旧勾选」= 旧里程碑的**有效完成态**（口径与读侧 {@link reduceAcceptanceChecks} 逐字一致）：
 *   · 契约里写的 `milestones[].done`（声明的初始状态）；
 *   · 账本里的 accept 记录（`accept.milestone` = 里程碑 id + `accept.text` = 条目标题）；
 *   · 条目本身被勾上 → 它下面的里程碑全算完成（读侧同一把尺）。
 *   ★ 只看契约里的 done 不够：真机上多数勾是 `goal_accept` 记在账本里的，
 *     契约里的 done 常年是 false —— 只迁声明值 = 勾照样丢。
 *   ★ 账本里的**撤销**（checked:false）同样算数 → 撤销过的那条**不迁**（别把取消又勾回来）。
 *
 * ★ 新条目自己写了 `done: true` → 尊重它（本来就是完成的）。
 *   新条目写 `done: false` → **仍然迁移**：契约里的 done 只是「声明的初始状态」，
 *   模型改契约时通常会把整份清单重抄一遍（抄出来的 done 多半是 false），
 *   照着它就等于把已经挣来的勾又抹掉 —— 正是这次要修的 bug。
 *   ★ 想取消某个里程碑的完成态，正确做法是 `goal_accept` 的 reopen
 *   （账本里落一条 checked:false 的记录，读侧以账本为准），不是「修订里写 done:false」。
 *
 * @param {any} beforeAcceptance 旧契约的 acceptance（两种形状都吃）。
 * @param {any} rawAfterAcceptance 模型这次给的 acceptance **原始输入**（字符串数组 / {title,milestones} 都吃）。
 * @param {{entries?: any[]}} [options] 账本条目（时间正序）—— 用来认「账本里勾过的那几条」。
 * @returns {{acceptance: any[], kept: number, voided: number, voidedItems: string[]}}
 */
export function migrateAcceptanceMilestones(beforeAcceptance, rawAfterAcceptance, options = {}) {
    const entries = Array.isArray(options.entries) ? options.entries : [];
    const rawList = Array.isArray(rawAfterAcceptance) ? rawAfterAcceptance : [];
    const oldItems = acceptanceItems(beforeAcceptance);
    if (oldItems.length === 0 || rawList.length === 0) {
        return { acceptance: rawList, kept: 0, voided: 0, voidedItems: [] };
    }
    // ── ① 旧里程碑池：每条带「有效完成态」+「完成时刻」 ──────────────────────
    const oldChecks = reduceAcceptanceChecks(entries, beforeAcceptance);
    const pool = [];
    oldItems.forEach((item, itemIndex) => {
        const found = oldChecks.get(itemIndex);
        const itemChecked = found?.checked === true;
        for (const ms of item.milestones) {
            const hit = (found?.milestones ?? []).find((one) => one.id === ms.id);
            // ★ 与读侧同一把尺：条目勾上了 → 它下面的里程碑全算完成；
            //   否则看这条里程碑自己的记录（账本里的撤销也在这个记录里）；
            //   没有记录才看契约里声明的 done。
            const done = itemChecked || (hit ? hit.checked === true : ms.done === true);
            pool.push({
                index: pool.length,
                itemIndex,
                itemTitle: item.title,
                id: ms.id,
                title: ms.title,
                done,
                doneAt: Number.isFinite(Number(ms.doneAt)) ? Number(ms.doneAt) : 0,
                claimed: false,
            });
        }
    });
    if (pool.length === 0) {
        return { acceptance: rawList, kept: 0, voided: 0, voidedItems: [] };
    }
    // ── ② 验收条目按**标题**配对（同名的按出现顺序一一对应，与账本「文本即身份」同口径） ──
    const oldByTitle = new Map();
    oldItems.forEach((item, index) => {
        const queue = oldByTitle.get(item.title);
        if (queue) queue.push(index);
        else oldByTitle.set(item.title, [index]);
    });
    const itemPair = rawList.map((raw) => {
        const title = typeof raw === 'string' ? raw : String(raw?.title ?? '');
        const queue = oldByTitle.get(title);
        if (Array.isArray(queue) && queue.length > 0) return queue.shift();
        return -1;
    });
    // ── ②b ★★★ v5（0.5.0）/ P3-1：**父级（里程碑）改了措辞** ⇒ 按**子项（验收条目）的 id** 配对。
    //   ★ 这是「**重开**」在新协议下的样子（施工总纲 §4.6：goal_route(action:"reopen") 归位到
    //     goal_lifecycle(action:"amend") 改措辞；队长的口径「done 状态按迁移规则重置」）：
    //     里程碑（父）换了句话，但它底下的**验收条目（子）还是同一条** ⇒
    //     ① 那是**故意重开**（不是「进度被误删」）⇒ **不拦这次修订**；
    //     ② 那条的**完成态要重置**（重开完还是「做完」，重开就没意义了）。
    //   ★ 认不认得出来：**子项 id 集合完全一致且唯一命中**才认（不唯一 ⇒ 不认，宁可漏判不误判）。
    const rewordedItems = new Set();
    rawList.forEach((raw, index) => {
        if (itemPair[index] !== -1) return;
        const rawIds = new Set(
            (Array.isArray(raw?.milestones) ? raw.milestones : [])
                .map((one) => String(one?.id ?? '').trim())
                .filter((id) => id !== ''),
        );
        if (rawIds.size === 0) return;
        const candidates = oldItems
            .map((item, oldIndex) => ({
                oldIndex,
                ids: new Set(
                    (Array.isArray(item?.milestones) ? item.milestones : [])
                        .map((one) => String(one?.id ?? '').trim())
                        .filter((id) => id !== ''),
                ),
            }))
            .filter((one) => one.ids.size === rawIds.size && [...rawIds].every((id) => one.ids.has(id)));
        if (candidates.length !== 1) return;
        itemPair[index] = candidates[0].oldIndex;
        rewordedItems.add(index);
    });
    // ── ③ 一条条对：新里程碑找它的「旧同一条」 ────────────────────────────────
    let kept = 0;
    // ★★★ v5（0.5.0）/ P3-1：**重开（reopen）** —— 旧动作 goal_route(action:"reopen") 已下线，
    //   现在「重开某条已做完的里程碑」= **用 goal_lifecycle(action:"amend") 把那条的措辞改一下**
    //   （施工总纲 §4.6 的归位表 + 队长的口径「done 状态按迁移规则重置」）。
    //   ★ 口径：**按 id 配上了、但标题（措辞）变了** ⇒ 那是**故意重开** ⇒
    //     ① **不把那个勾搬过去**（搬过去就等于「重开完还是做完了」，重开就没意义）；
    //     ② **不算「进度被冲掉」**（它是故意的，不是误伤）⇒ 不拦这次修订。
    //   ★ 只改措辞、id 没变 ⇒ 命中「同 id」这条配对 ⇒ 走上面这两条。
    const reopenedItems = [];
    const acceptance = rawList.map((raw, itemIndex) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
        const rawMilestones = Array.isArray(raw.milestones) ? raw.milestones : [];
        if (rawMilestones.length === 0) return raw;
        const oldItemIndex = itemPair[itemIndex];
        const milestones = rawMilestones.map((one, msIndex) => {
            if (!one || typeof one !== 'object' || Array.isArray(one)) return one;
            const explicitId = typeof one.id === 'string' && one.id.trim() !== '';
            const id = explicitId ? one.id.trim() : '';
            const title = typeof one.title === 'string' ? one.title.trim() : '';
            const hit = matchOldMilestone(pool, oldItemIndex, id, title, explicitId);
            if (!hit) return one;
            hit.claimed = true;
            if (!hit.done) return one;              // 旧的没完成 / 撤销过 → 不迁
            if (one.done === true) return one;      // 新条目自己写了 done:true → 尊重
            // ★★★ v5 / P3-1：**重开** —— 父级（里程碑）改了措辞（子项还是同一条）⇒
            //   **不搬那个勾**（搬过去就等于「重开完还是做完了」）⇒ 那条回到「没做完」。
            if (rewordedItems.has(itemIndex)) {
                reopenedItems.push(`${hit.itemTitle}（id: ${hit.id} → 措辞改成「${title}」）`);
                return { ...one, done: false, doneAt: 0 };
            }
            // ★ 重开判定：**配上了同一条，但措辞变了** ⇒ 故意重开 ⇒ 不搬勾（重置为没做完）。
            if (title !== '' && hit.title !== '' && title !== hit.title) {
                reopenedItems.push(`${hit.itemTitle} / ${hit.title}（id: ${hit.id} → 措辞改成「${title}」）`);
                return { ...one, done: false, doneAt: 0 };
            }
            kept += 1;
            return { ...one, done: true, doneAt: hit.doneAt };
        });
        return { ...raw, milestones };
    });
    // ── ④ 对不上的旧勾选 = 作废（必须报出来，不许静默丢） ──────────────────────
    const voidedItems = [];
    for (const p of pool) {
        if (p.claimed || !p.done) continue;
        voidedItems.push(`${p.itemTitle} / ${p.title}（id: ${p.id}）`);
    }
    return { acceptance, kept, voided: voidedItems.length, voidedItems, reopened: reopenedItems.length, reopenedItems };
}

/**
 * 给一条新里程碑找它的「旧同一条」（**id 优先，标题兜底**）。
 *
 * ★ 为什么跨验收的兜底要求「唯一命中」：里程碑 id 只在**条目内**唯一
 *   （m1 在每条验收下面都有一份）⇒ 跨条目按 id 认人必须唯一命中才敢认。
 *
 * @param {any[]} pool 旧里程碑池。
 * @param {number} oldItemIndex 配对上的旧验收条目序号（-1 = 没配上）。
 * @param {string} id 新里程碑**显式**写的 id（没写就是空串）。
 * @param {string} title 新里程碑的标题。
 * @param {boolean} explicitId 新里程碑有没有显式写 id。
 * @returns {any|null} 命中的旧里程碑（没命中返回 null）。
 */
function matchOldMilestone(pool, oldItemIndex, id, title, explicitId) {
    const free = (p) => !p.claimed;
    // ① 同一条验收里、同 id（只认**显式** id：缺 id 时那个 id 是按位置补的 m1/m2，位置一移就认错人）。
    if (explicitId) {
        const hit = pool.find((p) => free(p) && p.itemIndex === oldItemIndex && p.id === id);
        if (hit) return hit;
    }
    // ② 同一条验收里、同标题。
    if (oldItemIndex >= 0) {
        const hit = pool.find((p) => free(p) && p.itemIndex === oldItemIndex && p.title === title);
        if (hit) return hit;
    }
    // ③ 跨验收：同 id **且**同标题（唯一命中才认）。
    if (explicitId && title !== '') {
        const hits = pool.filter((p) => free(p) && p.id === id && p.title === title);
        if (hits.length === 1) return hits[0];
    }
    // ④ 跨验收：同标题（同样要求唯一命中）。
    if (title !== '') {
        const hits = pool.filter((p) => free(p) && p.title === title);
        if (hits.length === 1) return hits[0];
    }
    return null;
}

/**
 * 账本条目的**全部**类型（契约变更 + 状态事件 + 欠账事件）。
 *
 * ★ 为什么要单独派生一份：工具的输出契约里 `kind` 的 enum 必须**逐字**等于
 *   「宿主认得的所有 kind」—— 少一个，宿主校验工具返回值时就会报
 *   「X is not a declared property」（真机踩过的坑）。
 *   所以这里**从常量派生**，不许各处手写一份数组（手写迟早漂）。
 */
export const LEDGER_ALL_KINDS = Object.freeze([
    ...LEDGER_KINDS,
    ...LEDGER_STATE_KINDS,
    ...LEDGER_DEBT_KINDS,
    ...LEDGER_ACCEPT_KINDS,
    ...LEDGER_REJECT_KINDS,
    // ★★ v5（0.5.0）/ P2-1：**未完结事项（note）**的留痕（kind='note'）。
    //   未完结事项收成「一条 note，不分类型」⇒ 它跟「欠账」是**两件事**：
    //     · note  = 目标和里程碑之外的小事（带线索、按线索召回、收尾闸看它）；
    //     · debt  = 0.4.0 的四类欠账（承诺 / 欠交付 / 尾巴 / 临时文件）。
    //   ★ 它**不参与**任何既有归约（契约 / 验收勾选 / 补证计数 / 偏差）——
    //     老账本语义一个字不变，老账（kind='owe'）照旧照旧（读侧兼容见 notes.js）。
    ...LEDGER_NOTE_KINDS,
    // ★ 2026-11-24（task-19）：**验收结案**的留痕（kind='acceptance-closed'）。
    //   目标被换掉时，旧验收随之结案归档 —— 不记这一条，账本里就没人说得清
    //   「那几条旧验收到底怎么了」（这正是本次要修的真 bug）。
    ...LEDGER_ACCEPTANCE_CLOSED_KINDS,
    // ★★★ t29（施工总纲 §15.5）：**正式偏差单**（kind='deviation'）。
    //   标准写错时有一个体面的出口：原因 + 补偿证据 + 期限 + 到期复审，全部留痕。
    //   ★ 常量声明在文件前部（与 LEDGER_REJECT_KINDS 同一区），所以这里可以直接展开，
    //     不用像 'round' 那样写字面量绕开 TDZ。
    //   ★ 它**不参与**任何既有归约（契约 / 验收勾选 / 补证计数），老账本语义一个字不变。
    ...LEDGER_DEVIATION_KINDS,
    // ★★ task-16：**验收被替换**的留痕（kind='acceptance-replaced'）。
    //   场景：goal_amend 整段替换 acceptance，冲掉了已被勾选的里程碑 ——
    //   不记这一条，账本里就没人说得清「那几条勾过的进度是怎么没的」。
    //   ★ 位置：紧挨 acceptance-closed（同属「验收相关的留痕」这一组）。本数组是
    //     **按语义分组**排的，不是字母序 —— 新 kind 按语义落在对应分组里。
    //   ★ append() 对这个 kind **没有额外必填字段**：kind 在白名单里就能落账
    //     （'owe' 的 temp-doc 绝对路径校验、'accept' 的退出码校验都不适用于它）。
    //   ★ 载荷口径（写入端 src/tools.js 的 goal_amend 写这三个字段）：
    //     lostCount（冲掉了几条）/ lostTitles（标题数组）/ lostItems（{index,title} 数组）。
    //     ★★ 这三个字段已登记在文件末尾的 LEDGER_KIND_EXTRA_FIELDS 里（task-19 补的），
    //       且冻结逻辑已改成「数组按数组冻结」→ 落账后 lostTitles / lostItems **仍是数组**。
    //       （以前：字段没登记 → 全被丢掉；就算登记了，`{...value}` 展开也会把数组
    //         摊成带数字键的对象 —— 读回来是 `{"0":"A","1":"B"}`，不是数组。）
    'acceptance-replaced',
    // ★ 2026-11-11（t22）：目标变更**被拒**的留痕（不进契约归约、不进变更台账）。
    ...LEDGER_DENY_KINDS,
    // ★ M1 契约对账硬闸的三种留痕（见 ACK_GATE_KINDS 的说明）。
    ...ACK_GATE_KINDS,
    // ★ 2026-11-07 新增：**动作轨迹**（每轮调了哪些工具）。
    //
    //   为什么需要它：用户实测发现「同一个问题修了三四轮也没被轮次控制拦住」，
    //   查下来是因为原来的判据只看「工具报错」，而那个会话工具几乎没失败。
    //   调研了 LoopFuse / AgentLoopGuard / LoopBrake / loop-gate / AgentDiff 五个方案，
    //   它们的判据全是「(工具, 参数) 签名重复」——而**账本里根本没有这个数据**。
    //
    //   所以这一版**只采集不判断**：先把轨迹攒下来，攒够真实数据再定判据和阈值。
    //   ★ 只记**指纹**（sha256 前 8 位），不记参数原文。
    'action',
    // ★ t19：降级闸留痕 —— 被拒一次记一条 blocked（同时充当「人类没回应」的轮次计数），
    //   人类点头放行记一条 approved（把计数清掉）。
    'downgrade-blocked',
    'downgrade-approved',
    'downgrade-pending',
    // ★★ t26（M11）：**phase 变化留痕**（kind=phase，from/to 是 phase 值，reason 必填）。
    //   有了它，「状态什么时候变的、为什么变、谁触发的」才查得到；
    //   ★ 它**不参与** reduceGoalState 的状态归约（那边只认 declare/amend/complete/pause），
    //     所以新增这个 kind 不会改变任何现有 phase 的计算结果。
    'phase',
    // ★★ task-17：**原生目标重同步留痕**（kind='native-resync'）。
    //   目标从「已完成」被 `goal_milestone` 的 add / `goal_lifecycle` 的 amend 拉回「进行中」时
    //   （旧 `goal_route` 的 reopen / add 已删除），
    //   DSH 原生目标也得跟着重建 —— **成功与降级都**留一条，
    //   from/to 是**原生目标**的 phase（看板那边的 phase 变化由上面那条 'phase' 记，
    //   两条各说各的，不重复也不打架）。
    //   ★ 同样**不参与** reduceGoalState 的状态归约（那边只认 declare/amend/complete/pause），
    //     所以新增这个 kind 不会改变任何现有 phase 的计算结果。
    'native-resync',
    // ★★ t30（M14）：**采集器四类事件**（第五维 phase 见上，已存在，不重复造）。
    //      · `contract`      —— 契约声明/修订事件（revision + 理由）；
    //      · `debt-lifecycle`—— 欠账生命周期迁移（create → settle/waive，from/to）；
    //      · `capture-sample`—— 采样（**只采集不判断**；与 ackgate-samples.jsonl 的分工：
    //         那份 jsonl 是给诊断用的原文样本、不进账本；这条进账本只记摘要，重启后读得到）。
    //   ★ 为什么 `contract` / `debt-lifecycle` **默认不另写一条**：
    //     契约事件本身已由 `declare` / `amend` 承载（带 revision 与理由），
    //     欠账迁移已由 `owe` / `settle` 承载（带 action 与理由）——
    //     再复制一份只会让账本翻倍，并且把「一条事实两个事实源」的隐患引进来。
    //     所以这两维在 {@link collectLedgerDimensions} 里**由事实条目投影**；
    //     同时仍接受这一对同名字面 kind（外部/测试直接写也不报错）。
    'contract',
    'debt-lifecycle',
    'capture-sample',
    // ★★★ t72：**一轮**（goal_round 写的结构化轮次记录）。
    //   ★ 这里写字面量而不是展开 `LEDGER_ROUND_KINDS`：那个常量声明在文件末尾，
    //     在模块求值阶段展开会踩 TDZ（`Cannot access before initialization`，实测踩过）。
    //     唯一真相仍是常量本身（枚举 schema、测试都引用它），这里只是同一份取值。
    'round',
    // ★★★ 0.5.3（第二块）：**完成申请 / 恢复**这两条生命周期留痕。
    //   · `complete-requested` —— 模型调用 goal_lifecycle(action:"complete") 但**用户还没确认**：
    //     目标状态**保持「进行中」**，只是标成「等你确认完成」并暂停自动续跑。
    //     ★ 它**不是完成**：不写完成记录、不结原生目标（否则「没确认就完成」＝失败当成功）。
    //   · `restart` —— 已完成的目标被**重新激活**为「进行中」（恢复**不需要**用户确认）。
    //   ★ 两条都**不参与**契约归约（contractOfEntries 只认 declare / amend），
    //     所以老账本语义一个字不变。
    ...LEDGER_LIFECYCLE_KINDS,
]);


/**
 * 看板目标的三个状态（**白名单**：白名单外的值一律丢弃，不许瞎显示）。
 *
 * - `active`：进行中（默认）。
 * - `complete`：已完成。
 * - `paused`：已暂停。
 */
export const GOAL_STATES = Object.freeze(['active', 'complete', 'paused']);

/** 没有任何状态事件时的默认状态。 */
export const DEFAULT_GOAL_STATE = 'active';

/**
 * 「等你拍板」标记 —— 写进 pause 事件 `reason` 开头的**固定前缀**。
 *
 * ★ 为什么**不用新 kind**（这是本设计的核心，别擅自改）：
 *   账本的 kind 与目标状态都有白名单（{@link LEDGER_ALL_KINDS} / {@link GOAL_STATES}），
 *   加一个新 kind 会连累 client.js 的渲染、state-route 的状态合并、输出 schema 一整套改动 ——
 *   风险远大于收益。
 *   而「等你拍板」本质上**就是一次 pause**（目标停在那儿等人），
 *   所以复用 pause + 一个固定前缀标记就够了：**白名单不变、既有行为不变**。
 *
 * ★ 为什么写进 reason 就**一定存得住**：reason 是既有字段，归一化时
 *   `reason: String(entry.reason ?? '')` 原样保留、不会被丢掉 —— 这正是本设计成立的前提。
 *
 * ★ 读侧靠这个标记把「等你拍板」从普通暂停里认出来（见 {@link waitingHumanReasonOf}）。
 */
export const WAITING_HUMAN_MARK = '等你拍板';

/**
 * 这个 kind 是不是账本认识的类型（契约变更 + 状态事件 + 欠账事件都算）。
 *
 * ★ 读侧用它是**为了收陌生值**：账本里出现没见过的 kind（老版本写的、
 *   别的插件写的、手工改坏的）时，**当「陌生类型」跳过**，绝不让面板炸掉。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isLedgerKind(value) {
    return LEDGER_ALL_KINDS.includes(value);
}

/**
 * 这个值是不是看板认识的**目标状态**（白名单）。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isGoalState(value) {
    return GOAL_STATES.includes(value);
}

/**
 * 归约看板目标的**状态**（**纯函数**：只读，不改任何东西）。
 *
 * ★ 口径：**事件流归约** —— 最后一条「状态事件」说了算，历史条目一个字都不改
 *   （账本是 append-only，状态是**算出来的**，不是改出来的）。
 *
 *   - `declare` / `amend` → `active`（**重新开工** = 回到进行中）；
 *   - `complete` → `complete`；
 *   - `pause` → `paused`；
 *   - `ack` / `milestone` → **不改状态**（记一笔进展 ≠ 目标变了）；
 *   - `restart` → `active`（**恢复**一个已完成的目标 = 重新激活；0.5.3 起免用户确认）；
 *   - `complete-requested` → **不改状态**（用户还没点头 ⇒ 目标仍是「进行中」）。
 *
 * ★ 脏数据口径（白名单外的值一律丢弃，**不许炸**）：
 *   - 未知 kind → 跳过（不改状态）；
 *   - 条目上的 `state` 不在白名单里 → **这一条的状态变更整个丢掉**
 *     （条目本身还留在历史里 —— 账本一个字都不许改写）。
 *
 * @param {any[]} entries 账本条目（正序）。
 * @returns {{state: string, at: number|null, reason: string, by: string}}
 */
export function reduceGoalState(entries) {
    const list = Array.isArray(entries) ? entries : [];
    let state = DEFAULT_GOAL_STATE;
    let at = null;
    let reason = '';
    let by = '';
    // ★★ 2026-11-25（用户报障：session-0f49fc3a「又完全没建目标和里程碑」）：
    //   **「有没有声明过目标」必须是一个独立的事实，不能靠 state 反推。**
    //   真机读数：那个会话 130 条台账（action 52 / brief 45 / capture-sample 16 /
    //   ack-gate-armed 15 / owe 1 / settle 1），**declare 条数 = 0** —— 但下面这个循环
    //   对这六种 kind 全部 `continue` 跳过，于是 state 一直停在 DEFAULT_GOAL_STATE='active'，
    //   面板就显示「进行中」。**「没有」被兜底成了「有」。**
    //   ⇒ 新增 started：只在见过 declare / amend（真正把契约写进账本的那两条）时才为 true。
    //     它与 state 正交：started=false 时 state 毫无意义，调用方必须据此判「还没建」。
    let started = false;
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        let next = null;
        if (kind === 'declare' || kind === 'amend') next = 'active';
        else if (kind === 'complete') next = 'complete';
        else if (kind === 'pause') next = 'paused';
        // ★★★ 0.5.3（第二块）：**恢复**（kind='restart'）⇒ 状态回到「进行中」。
        //   ★ 用户原话（2026-12-15）：「目标的恢复不需要用户确认」——
        //     所以恢复是一条**状态事件**（重新激活），不是契约变更。
        //   ★ `complete-requested`（申请完成）**不参与**这里的归约 ——
        //     用户还没点头时目标**仍是「进行中」**（只是标成「等你确认完成」）。
        else if (kind === 'restart') next = 'active';
        if (next === null) continue;
        // ★ 走到这里说明见到了一条「能定义目标」的条目（declare/amend/complete/pause）。
        //   只认 declare/amend 为「建过目标」：complete/pause 理论上不会先于 declare 出现，
        //   万一历史账本有这种脏数据，也不该被当成「建过」。
        if (kind === 'declare' || kind === 'amend') started = true;
        const declared = entry.state;
        if (declared !== undefined && declared !== null && !isGoalState(declared)) {
            // 白名单外的状态值 → 这一条**不改状态**（丢弃，不许瞎显示）。
            continue;
        }
        if (isGoalState(declared)) next = declared;
        state = next;
        const stamp = Number(entry.at);
        if (Number.isFinite(stamp)) at = stamp;
        if (typeof entry.reason === 'string') reason = entry.reason;
        if (typeof entry.by === 'string' && entry.by.trim() !== '') by = entry.by;
    }
    return { state, at, reason, by, started };
}

/**
 * 读侧：这条账本条目是不是一次「等你拍板」的暂停？—— 是的话返回**去掉标记后的正文**。
 *
 * ★ 口径：当且仅当 `entry.kind === 'pause'` 且 reason（trim 后）以
 *   {@link WAITING_HUMAN_MARK} 开头才算。其余一切情况（普通暂停 / 不是 pause /
 *   reason 不是字符串 / 根本没有条目）都返回 `''`。
 *
 * ★ 纯函数：不读写盘、不调模型、不改入参、**绝不抛错**（畸形入参一律返回 `''`）。
 *
 * @param {any} entry 一条账本条目。
 * @returns {string} 去掉标记后的正文；不是「等你拍板」则返回 `''`。
 */
export function waitingHumanReasonOf(entry) {
    try {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return '';
        if (String(entry.kind ?? '') !== 'pause') return '';
        const reason = String(entry.reason ?? '').trim();
        if (!reason.startsWith(WAITING_HUMAN_MARK)) return '';
        // ★★ 剥离标记**连同后面那个分隔冒号一起剥**（2026-12-03 真机端到端抓到的瑕疵）：
        //   写入端写的是 `等你拍板：<理由>`，只按标记长度切会留下一个孤零零的「：」，
        //   读侧拿到「：界面好不好看只能人来定」—— 单测只断言「不含标记」所以照样绿。
        //   这里把紧跟标记的一串分隔符（中文冒号 / 英文冒号 / 破折号 / 空白）一起吃掉。
        //   ★ 用「吃掉可选分隔符」而不是「写死切一个冒号」：将来写入端改成分号也不会漏。
        return reason.slice(WAITING_HUMAN_MARK.length).replace(/^[：:\s—–-]+/u, '').trim();
    } catch {
     // degrade: ★ 读侧**绝不许炸**：reason 是脏数据（toString 抛错等）时当「不是等你拍板」。
        // ★ 读侧**绝不许炸**：reason 是脏数据（toString 抛错等）时当「不是等你拍板」。
        return '';
    }
}

/**
 * 读侧：这个目标**现在还在等你拍板**吗？
 *
 * ★ 口径（**从后往前扫，先遇到谁算谁** —— 这个顺序是行为的一部分）：
 *   - 先遇到 `complete-requested`（且申请仍是 pending）
 *     ⇒ **在等你确认完成**（waiting:true；0.5.3 新增 —— 自动续跑因此暂停）；
 *   - 先遇到 `declare` / `amend` / `accept` / `complete` 中任意一条
 *     ⇒ 有人重新开工或已经收尾 ⇒ **不算还在等你拍板**（waiting:false）；
 *   - 先遇到带 {@link WAITING_HUMAN_MARK} 的 pause ⇒ **正在等你拍板**（waiting:true）；
 *   - 其它条目（普通 pause、ack、milestone…）→ 跳过，继续往前扫。
 *
 * ★ 纯函数：不读写盘、不调模型、不改入参、**绝不抛错**（畸形入参一律 waiting:false）。
 *
 * @param {any[]} entries 账本条目（正序）。
 * @returns {{at: number|null, reason: string, waiting: boolean}}
 */
export function waitingHumanOf(entries) {
    try {
        const list = Array.isArray(entries) ? entries : [];
        for (let i = list.length - 1; i >= 0; i -= 1) {
            const entry = list[i];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            const kind = String(entry.kind ?? '');
            // ★★★ 0.5.3（第二块）：**「等你确认完成」也是一种「等你拍板」** ——
            //   模型申请完成（用户还没点头）⇒ 目标停在这里、**自动续跑暂停**（不烧 token），
            //   跟「二审说这条得你来定」走的是**同一条**停机机制（同一个 WAITING_HUMAN_MARK 家族）。
            //
            // ★★★ **遇到第一条 complete-requested 就按它的 request.status 决定，并立刻停止扫描**
            //   （0.5.3 第二轮修复）：`declined`（用户说还没完）⇒ **waiting:false + 立刻 return**。
            //   ★ 以前这里对非 pending 一律 `continue` ⇒ 扫描会**继续往前找**，
            //     于是「先申请（pending）→ 用户说还没完（declined）」这条真实序列里，
            //     会翻到**更早那条 pending** ⇒ 判成「还在等你」⇒ **用户拒绝了目标却还停着**
            //     （自动续跑不恢复 = 目标卡死）。现在按**最新那一条**说话。
            if (kind === 'complete-requested') {
                const request = entry.request && typeof entry.request === 'object' ? entry.request : null;
                if (String(request?.status ?? '') === 'pending') {
                    const rawAt = entry.at;
                    const stamp = typeof rawAt === 'number'
                        ? rawAt
                        : (typeof rawAt === 'string' && rawAt.trim() !== '' ? Number(rawAt) : NaN);
                    return {
                        at: Number.isFinite(stamp) ? stamp : null,
                        reason: String(entry.reason ?? '').trim(),
                        waiting: true,
                    };
                }
                // ★ 不是 pending（declined / 脏数据）⇒ 不等了，**立刻 return**（不再往前找）。
                return { at: null, reason: '', waiting: false };
            }
            // ★ 先遇到「后来者」就是后来者说了算 —— 直接判「不用等了」。
            if (kind === 'declare' || kind === 'amend' || kind === 'accept' || kind === 'complete') {
                return { at: null, reason: '', waiting: false };
            }
            // ★★★ 0.5.3：**恢复**（restart）= 重新开工 ⇒ 也不再等（跟 declare / amend 同一口径）。
            if (kind === 'restart') {
                return { at: null, reason: '', waiting: false };
            }
            if (kind !== 'pause') continue;
            // ★ 判「这条 pause 带标记」用的是与 waitingHumanReasonOf 同一把尺（kind + reason 前缀）。
            //   这里**故意不拿 waitingHumanReasonOf 的返回值**来判断 ——
            //   标记后面正文为空时它返回的也是 ''，那样就分不出「没标记」与「标记了但没正文」。
            if (!String(entry.reason ?? '').trim().startsWith(WAITING_HUMAN_MARK)) continue;
            const rawAt = entry.at;
            const stamp = typeof rawAt === 'number'
                ? rawAt
                : (typeof rawAt === 'string' && rawAt.trim() !== '' ? Number(rawAt) : NaN);
            return {
                at: Number.isFinite(stamp) ? stamp : null,
                reason: waitingHumanReasonOf(entry),
                waiting: true,
            };
        }
        return { at: null, reason: '', waiting: false };
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return { at: null, reason: '', waiting: false };
    }
}

/**
 * 读侧：这个目标**现在还在等用户确认完成**吗？（0.5.3 新增）
 *
 * ★ 口径（**从后往前扫，先遇到谁算谁** —— 与 {@link waitingHumanOf} 同一把尺）：
 *   - 先遇到 `complete` ⇒ 已经真的完成了 ⇒ 没有待确认的申请；
 *   - 先遇到 `restart` ⇒ 目标被恢复了 ⇒ 之前的申请作废；
 *   - 先遇到 `amend` / `declare` ⇒ 契约已修订 / 新目标已写入账本，旧目标上的申请作废
 *     （`status: 'superseded'`，不 pending —— 与 {@link waitingHumanOf} 在 amend/declare 判 waiting:false 对齐）；
 *   - 先遇到 `complete-requested` ⇒ 看它的 `request.status`：
 *     `pending` ⇒ **还在等**（自动续跑暂停中）；`declined` ⇒ 用户说还没完 ⇒ 不等了。
 *   - 一条都没有 ⇒ 从来没申请过完成。
 *
 * ★ 纯函数：不读写盘、不调模型、不改入参、**绝不抛错**。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {{pending: boolean, status: string, at: number, reason: string, by: string, requestReason: string, requestSummary: string}}
 */
export function completionRequestOf(entries) {
    const empty = {
        pending: false,
        status: '',
        at: 0,
        reason: '',
        by: '',
        requestReason: '',
        requestSummary: '',
    };
    try {
        const list = Array.isArray(entries) ? entries : [];
        for (let i = list.length - 1; i >= 0; i -= 1) {
            const entry = list[i];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            const kind = String(entry.kind ?? '');
            if (kind === 'complete') return { ...empty, status: 'confirmed' };
            if (kind === 'restart') return { ...empty, status: 'restarted' };
            // ★★ 2026-12-18 修复②：遇到 amend / declare（新目标或修订已写入账本）⇒
            //   旧目标上的完成申请作废（status='superseded'，pending=false）。
            //   与 waitingHumanOf 在 amend/declare 判 waiting:false 同一口径；
            //   否则会翻到更早那条 pending，导致 amend 换新目标后
            //   isMilestoneReminderEligible 永远 false（里程碑提醒被旧申请永久锁死）。
            if (kind === 'amend' || kind === 'declare') return { ...empty, status: 'superseded' };
            if (kind !== 'complete-requested') continue;
            const request = entry.request && typeof entry.request === 'object' && !Array.isArray(entry.request)
                ? entry.request
                : {};
            const status = String(request.status ?? 'pending');
            const stamp = Number(entry.at);
            return {
                pending: status === 'pending',
                status,
                at: Number.isFinite(stamp) ? stamp : 0,
                reason: String(entry.reason ?? '').trim(),
                by: String(entry.by ?? '').trim(),
                requestReason: String(request.reason ?? '').trim(),
                requestSummary: String(request.summary ?? '').trim(),
            };
        }
        return empty;
    } catch {
        // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return empty;
    }
}

/**
 * 这个目标**完成了吗**（**全仓唯一的判据**：别在三处各写一套）。
 *
 * ★ 口径（两条都算完成）：
 *   ① **状态是 complete**（账本里有人写过「完成」）；
 *   ② **所有验收条都勾完了**（条条做完，只是没人点「完成」）。
 *   只看 ① 会漏掉「活干完了但忘了点完成」；只看 ② 会漏掉「验收条为空、状态被人标成完成」。
 *
 * ★ 顺带给出**已经做完的那几条**（重开要用）—— 面板上的称呼是「里程碑 / 阶段」。
 *
 * @param {any[]} entries 账本条目（正序）。
 * @param {any} [acceptance] 当前契约的验收条（用来判 ②）。
 * @returns {{completed: boolean, state: string, done: number, total: number, doneItems: Array<{index: number, title: string, milestones: Array<{id: string, title: string, checked: boolean}>}>}}
 */
export function goalCompletion(entries, acceptance = null) {
    const state = reduceGoalState(entries);
    const acc = reduceAcceptanceState(entries, acceptance);
    const doneItems = acc.items
        // ★★ task-19：**已结案**的条目不进「已完成」清单 ——
        //   它随旧目标归档了，不再是「做完了可以重开」的那一条（口径与 done / total 一致）。
        .filter((item) => item.closed !== true
            && (item.checked === true
                || (item.milestones.length > 0 && item.milestones.every((one) => one.checked === true))))
        .map((item) => ({
            index: item.index,
            title: item.title,
            milestones: item.milestones.map((one) => ({
                id: one.id,
                title: one.title,
                checked: one.checked,
            })),
        }));
    const allDone = acc.total > 0 && acc.done >= acc.total;
    return {
        completed: state.state === 'complete' || allDone,
        state: state.state,
        done: acc.done,
        total: acc.total,
        doneItems,
    };
}

/** 修订理由的最短长度（少于这个长度 = 没有理由 = 不算一次修订）。 */
export const REASON_MIN_LENGTH = 8;

/** 没有会话上下文时的兜底 goal id。 */
export const DEFAULT_GOAL_ID = 'default';

/** storage-domain 里的域名（宿主已打开同名域时直接用它）。 */
export const DOMAIN_NAME = 'dsh-goal-contract';

/**
 * @typedef {object} Contract
 * @property {string} objective 这次要交付什么。
 * @property {string[]} allow 允许动的东西。
 * @property {string[]} deny 明确不许动的东西。
 * @property {any[]} milestones 怎么算做对了（**里程碑为父**：每个里程碑下面挂自己的验收条目）。
 * @property {any[]} [acceptance] **派生投影**：0.4.0 形状的验收段（兼容还没迁移的消费点；
 *   真相只有 `milestones` 一份）。
 */

/**
 * @typedef {object} LedgerEntry
 * @property {number} revision 契约修订号（ack / milestone 不改它）。
 * @property {number} at 记录时刻（epoch 毫秒）。
 * @property {'declare'|'amend'|'ack'|'milestone'} kind 这条记录是什么。
 * @property {Contract|null} from 变更前的契约（首次声明为 null）。
 * @property {Contract} to 变更后的契约。
 * @property {string} reason 为什么（ack = 这次探索被允许的理由；milestone = 干成了什么）。
 * @property {string} by 谁记的（'model' = 模型代用户记录；用户拍板由后续单记）。
 * @property {string} [plain] **人话一句**（给非程序员看）：模型改目标时顺手写的白话说明。
 *   没有这一句时**这个字段根本不存在**（老记录原样兼容，不补空串）。
 * @property {string} [what] **干成了什么**（只出现在里程碑条目上）。
 * @property {string} [state] 这条记录确立的**目标状态**
 *   （`'active'` / `'complete'` / `'paused'`；不在白名单里的值**不写进去**）。
 * @property {string} [summary] 一句话收尾说明（只出现在完成条目上）。
 * @property {{at: number, question: string}} [userApproved] 系统**证明**问句卡弹过
 *   （时刻 + 问题原文）。它不代表用户选了哪个选项 —— 那部分由模型转述进 reason。
 * @property {boolean} [missingCard] 目标改了却没找到问句卡（只标记，不拦截）。
 * @property {string} [approvedBy] ★★★ t125 F2：**这次改动是谁批的**（宿主记录的那一份批准来源，
 *   例如 `user-approved`）。空串不建字段 —— 没有批准的历史条目原样兼容。
 * @property {{source: string, at: number, question: string}} [approval] ★★★ t125 F2：
 *   批准**凭据**（来源 / 时刻 / 当时问用户的那句原文）。没有就不建字段。
 */

/**
 * @typedef {object} LedgerPort
 * @property {string} kind 端口种类（'memory' / 'domain-global' / 'domain-table' / 'file'）。
 * @property {(goalId: string) => Promise<LedgerEntry[]>} load 读出某个目标的全部条目（正序）。
 * @property {(goalId: string, entry: LedgerEntry) => Promise<void>} append 追加一条（不许改旧条目）。
 * @property {() => Promise<string[]|null>} [listGoalIds] 列出账本里所有目标的 id。
 *   **返回 null 表示「这个端口不支持枚举」**（当前只有 domain-table 形态如此 ——
 *   域的表没有「列出所有键」的能力）；它既不是空账本，也不是出错，调用方要能区分。
 * @property {() => Record<string, LedgerEntry[]>|null} [snapshotSync] **同步**读出整本账本
 *   （goalId → 条目数组）。返回 null 表示「这个端口不支持枚举」（与 listGoalIds 同义）。
 *   ★ 为什么要同步这一条：插件的「启动预热」必须在 apply 的**同步执行期**内做完 ——
 *   Cordis 4 里 apply 一返回 fiber 就 inactive，之后再 `ctx.inject` 会抛
 *   「cannot create effect on inactive context」（真机实测：热重载后四个目标工具与
 *   硬闸全部没注册，体感就是「拦截时灵时不灵」）。异步预热 + 同步注册 = 半挂载。
 */

/**
 * 空契约（四段都在，值为空）。
 *
 * ★ v5（0.5.0）：顶层段名换成 `milestones`（里程碑为父、验收条目为子）；
 *   `acceptance` 是**派生**出来的兼容投影（0.4.0 形状），空契约里两者都空。
 *
 * @returns {Contract}
 */
export function emptyContract() {
    return { objective: '', allow: [], deny: [], milestones: [], acceptance: [] };
}

/**
 * 取一个契约（两种形状都吃）的**规范形状**里程碑数组。
 *
 * @param {any} source 契约。
 * @returns {any[]}
 */
function sourceMilestones(source) {
    if (!source || typeof source !== 'object') return [];
    return contractMilestones(source);
}

/**
 * 这一轮要落的验收段是哪些里程碑。
 *
 * ★ 优先级（新形状优先，老形状迁过来）：
 *   ① `input.milestones` 给了 → 按**新形状**校验（非法输入直接抛中文错）；
 *   ② `input.acceptance` 给了 → 按**老形状**迁移（老叶子的完成态 / 证据原样搬），
 *      并把**判据**（checks / judge / rubric）从基线里**按身份继承**回来 ——
 *      老形状里没有判据这几个字段，不继承就等于「改一次契约判据就没了」；
 *   ③ 两样都没给 → 沿用基线（修订时「没提到的段不许被清空」）。
 *
 * @param {any} input 本次输入。
 * @param {any} source 基线契约。
 * @returns {any[]}
 */
function resolveContractMilestones(input, source) {
    const hasMilestones = input.milestones !== undefined && input.milestones !== null;
    const hasAcceptance = input.acceptance !== undefined && input.acceptance !== null;
    if (hasMilestones && hasAcceptance) {
        // ★★★ v5（0.5.0）/ P1-1：**两个都传 ⇒ 必须一致**。
        //   真相只有 `milestones` 一份，`acceptance` 是**派生只读投影**
        //   （见 rules.js 的 legacyAcceptanceOf）—— 不许 acceptance 覆盖 milestones。
        //   ★ 比对口径：**承诺面**（条数 / 标题 / 每条的话）——
        //     投影会丢掉判据（checks / judge / rubric）、id 也会换成老 id
        //     （那正是「投影 ≠ 真相但说的是同一件事」的正常形态），所以不比那些。
        const normalized = normalizeContractMilestones(input.milestones);
        const conflict = acceptanceInputsConflict(normalized, input.acceptance);
        if (conflict !== '') {
            throw new Error(
                `milestones 与 acceptance 说的不是同一件事（${conflict}）`
                + '—— 真相只有 milestones 一份，acceptance 只是派生只读投影；'
                + '两个都传时它们必须一致，或者只传其中一个。',
            );
        }
        return normalized;
    }
    if (hasMilestones) {
        return normalizeContractMilestones(input.milestones);
    }
    if (hasAcceptance) {
        const migrated = migrateAcceptanceToMilestones({ acceptance: input.acceptance }).milestones;
        return inheritJudgmentFields(migrated, sourceMilestones(source));
    }
    return sourceMilestones(source);
}

/**
 * 两份验收输入（canonical `milestones` 与老形状 `acceptance`）**是不是在说同一件事**。
 *
 * ★ 只比**承诺面**：里程碑条数、每条的标题、每条下面那些话（claim / 老形状的 title）。
 *   不比 id（投影用老 id）、不比判据（投影里没有 checks / judge / rubric）——
 *   那两样**本来就会不同**，比了就是误报。
 *
 * @param {any[]} milestones canonical 的里程碑数组。
 * @param {any} acceptance 老形状的验收数组。
 * @returns {string} 冲突描述（空串 = 不冲突）。
 */
function acceptanceInputsConflict(milestones, acceptance) {
    const migrated = migrateAcceptanceToMilestones({ acceptance }).milestones;
    const a = Array.isArray(milestones) ? milestones : [];
    const b = Array.isArray(migrated) ? migrated : [];
    if (a.length !== b.length) {
        return `milestones 有 ${a.length} 条，acceptance 迁出来是 ${b.length} 条`;
    }
    for (let index = 0; index < a.length; index += 1) {
        const left = a[index] ?? {};
        const right = b[index] ?? {};
        const leftTitle = String(left.title ?? '');
        const rightTitle = String(right.title ?? '');
        if (leftTitle !== rightTitle) {
            return `milestones[${index}].title（${leftTitle}）与 acceptance[${index}].title（${rightTitle}）不一致`;
        }
        const leftEntries = Array.isArray(left.acceptance) ? left.acceptance : [];
        const rightEntries = Array.isArray(right.acceptance) ? right.acceptance : [];
        if (leftEntries.length !== rightEntries.length) {
            return `milestones[${index}].acceptance 有 ${leftEntries.length} 条，`
                + `acceptance[${index}].milestones 有 ${rightEntries.length} 条`;
        }
        for (let entryIndex = 0; entryIndex < leftEntries.length; entryIndex += 1) {
            const leftClaim = String(leftEntries[entryIndex]?.claim ?? '');
            const rightClaim = String(rightEntries[entryIndex]?.claim ?? '');
            if (leftClaim !== rightClaim) {
                return `milestones[${index}].acceptance[${entryIndex}].claim（${leftClaim}）`
                    + `与 acceptance[${index}].milestones[${entryIndex}].title（${rightClaim}）不一致`;
            }
        }
    }
    return '';
}

/**
 * 把基线里的**判据**按身份继承到新迁出来的验收条目上。
 *
 * ★ 身份口径 = 「同一个里程碑标题 + 同一句话（claim）」——
 *   改了话就是**另一条**验收条目（不继承）；没改话就是同一条（判据留着）。
 *   ★ 完成态（done / doneAt / evidence）**不继承** —— 那由工具层的
 *     `migrateAcceptanceMilestones` 按「账本里的 accept 记录」来搬（口径只有一份）。
 *
 * @param {any[]} migrated 刚迁出来的里程碑数组。
 * @param {any[]} base 基线的里程碑数组。
 * @returns {any[]}
 */
function inheritJudgmentFields(migrated, base) {
    if (!Array.isArray(base) || base.length === 0) return migrated;
    return migrated.map((milestone) => {
        const before = base.find((one) => one?.title === milestone.title);
        if (!before) return milestone;
        return {
            ...milestone,
            acceptance: milestone.acceptance.map((entry) => {
                const old = (before.acceptance ?? []).find((one) => one?.claim === entry.claim);
                if (!old) return entry;
                return {
                    ...entry,
                    // ★ legacyId **不继承** —— 它来自本次输入（老叶子 id 变了就是变了，
                    //   那正是「改 id 算一次真变化」的判据；继承会把变化抹平 ⇒ 空修订闸误拒）。
                    checks: Array.isArray(old.checks) ? old.checks : entry.checks,
                    judge: typeof old.judge === 'string' && old.judge !== '' ? old.judge : entry.judge,
                    rubric: Array.isArray(old.rubric) ? old.rubric : entry.rubric,
                    attempts: Number.isFinite(Number(old.attempts)) ? Number(old.attempts) : entry.attempts,
                    waived: old.waived === true,
                };
            }),
        };
    });
}

/**
 * 把任意输入规整成契约（**新形状**：`objective / allow / deny / milestones`）。
 * 非法类型一律抛错（由调用方转成「可读错误文本」，不写账本）。
 *
 * ★ v5（0.5.0）：
 *   - **写侧只写新形状**：落进账本的 `to` / `from` 快照一律是「里程碑 → 验收条目」；
 *   - **老输入也收**：模型还按 0.4.0 传 `acceptance` 时，老形状会被**确定性迁移**；
 *   - 返回值额外带一份 `acceptance` **派生投影**（0.4.0 形状）——
 *     面板 / 工具 / 投影这些还没迁移的消费点照旧读得懂（真相只有 `milestones` 一份）。
 *
 * @param {Record<string, any>} input
 * @param {Contract} [base] 修订时的基线（未给出的字段沿用它）。
 * @returns {Contract}
 */
export function normalizeContract(input, base = null) {
    if (typeof input !== 'object' || input === null) {
        throw new Error('目标契约必须是一个对象');
    }
    const source = base ?? emptyContract();
    const objective = input.objective === undefined
        ? source.objective
        : String(input.objective);
    const listOf = (value, fallback) => {
        if (value === undefined) return [...(fallback ?? [])];
        if (!Array.isArray(value)) throw new Error('契约里的列表字段必须是字符串数组');
        return value.map((item) => String(item));
    };
    const milestones = resolveContractMilestones(input, source);
    return {
        objective,
        allow: listOf(input.allow, source.allow),
        deny: listOf(input.deny, source.deny),
        milestones,
        // ★ 派生投影（兼容期）：不是真相，是给还没迁移的消费点看的 0.4.0 形状。
        acceptance: legacyAcceptanceOf({ milestones }),
    };
}

/**
 * 两段的「值算不算一样」（**逐字比**）。
 *
 * ★ 验收段不走这里 —— 它在 {@link diffContracts} 里按**规范形状**比
 *   （`canonicalAcceptanceText`：两代形状比的是同一件事，且判据变了也算变了）。
 *
 * @param {string} field 契约段名。
 * @param {any} before 变更前的值。
 * @param {any} after 变更后的值。
 * @returns {boolean}
 */
function sameContractField(field, before, after) {
    return JSON.stringify(before ?? null) === JSON.stringify(after ?? null);
}

/**
 * 两个契约的差异（只列真正变了的段）。
 *
 * ★ v5（0.5.0）：验收段按**规范形状**比（`canonicalAcceptanceText`）——
 *   两代形状比的是同一件事，而且判据（checks / judge / rubric）变了也算「变了」。
 *
 * @param {Contract|null} from
 * @param {Contract|null} to
 * @returns {Record<string, {from: any, to: any}>}
 */
export function diffContracts(from, to) {
    const out = {};
    for (const field of CONTRACT_COMPARE_FIELDS) {
        const before = from?.[field];
        const after = to?.[field];
        if (field === 'acceptance') {
            if (canonicalAcceptanceText(from) === canonicalAcceptanceText(to)) continue;
            out.acceptance = { from: before ?? null, to: after ?? null };
            continue;
        }
        if (sameContractField(field, before, after)) continue;
        out[field] = { from: before ?? null, to: after ?? null };
    }
    return out;
}

/**
 * 把一条契约快照（`to` / `from`）**对齐成自洽的一份**。
 *
 * ★ 为什么要有这一步（v5）：
 *   契约的真相只有一份（`milestones`），但 0.4.0 的工具层有几处**直接改 `acceptance`**
 *   ／（例如 `goal_milestone` 的 add：`{...current, acceptance: [...]}`；旧 `goal_route` 的 add 已删除）—— 它不知道 `milestones`
 *   的存在，于是同一条记录里两份数据会**打架**（milestones 是旧的、acceptance 是新的）。
 *   落账前对齐一次 ⇒ 账本里永远只有一份真相（读侧不用猜）。
 *
 * ★ 冲突时以哪边为准：**`acceptance`（老形状）**。
 *   - 0.4.0 的工具层改的就是它（那时它就是唯一的真相）；
 *   - 新形状的写入一律走 `normalizeContract`（两份数据由同一份真相派生 ⇒ 天然一致）。
 *
 * @param {any} snapshot 契约快照（不是契约就原样返回）。
 * @returns {any} 对齐后的快照。
 */
function reconcileContractSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
    const hasAcceptance = Array.isArray(snapshot.acceptance);
    const hasMilestones = Array.isArray(snapshot.milestones);
    // ★ 老形状的记录（只有 acceptance[]）**一个字都不动** ——
    //   「历史记录一个字节都不改」是硬要求（读侧惰性迁移就够了，不必回写）。
    if (!hasMilestones) return snapshot;
    const fromCanonical = { ...snapshot, milestones: readContractMilestones(snapshot.milestones) };
    if (!hasAcceptance) return fromCanonical;
    // ★ 两边一致（normalizeContract 写出来的就是这样）⇒ 用规范形状那份。
    if (JSON.stringify(legacyAcceptanceOf(fromCanonical)) === JSON.stringify(snapshot.acceptance)) {
        return fromCanonical;
    }
    // ★ 两边打架（0.4.0 的工具层直接改了 acceptance）⇒ 以 acceptance（老形状）为准。
    const fromLegacy = migrateAcceptanceToMilestones({ acceptance: snapshot.acceptance });
    return { ...snapshot, milestones: fromLegacy.milestones };
}

/**
 * 冻结一个「按 kind 放行的额外字段」的值（唯一真相见文件末尾的 LEDGER_KIND_EXTRA_FIELDS）。
 *
 * ★ 为什么数组要单独一条：以前这里对**所有对象**一律 `{...value}` 展开 ——
 *   **数组会被摊成带数字键的对象**（`['A','B']` → `{0:'A',1:'B'}`），
 *   存进账本、JSON 序列化、再读回来，得到的还是对象（`{"0":"A","1":"B"}`）——
 *   「写入端写的是数组、读回来是对象」这种坑最难查（本文件 471/661 行记着同一族坑）。
 *   写入端的口径是「数组就是数组」（如 acceptance-replaced 的 lostTitles / lostItems），
 *   所以这里按三种形状分派：
 *     - 数组 → 复制一份再冻结（**数组还是数组**，元素逐个按同规则冻结）
 *     - 其它对象 → 原来的展开方式（`{...value}`），行为逐字节不变
 *     - 其它（字符串 / 数字 / 布尔）→ 原样
 *
 * ★ 向后兼容（逐个字段实测过）：现有已登记的 kind 里**没有任何一个字段在运行时会拿到数组** ——
 *   round.evidence 是普通对象（`{...计数, positive}`）、route.near 是字符串、
 *   ack / action / ack-gate-blocked 的字段全是标量 → 对它们**逐字节无影响**。
 *
 * @param {any} value
 * @returns {any}
 */
function freezeExtraFieldValue(value) {
    if (Array.isArray(value)) {
        return Object.freeze(value.map((item) => freezeExtraFieldValue(item)));
    }
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
        return Object.freeze({ ...value });
    }
    return value;
}

/**
 * 记一条账本记录（冻结，调用方改不动）。
 *
 * ★ 条目带**归属标记**（goalId）：这是跨会话隔离的底线证据 ——
 *   读的时候能核对「这条是不是这个会话的」，账本被写串了也能当场认出来。
 *
 * @param {Omit<LedgerEntry, 'revision'|'at'|'kind'|'from'|'to'|'reason'|'by'>} entry
 * @param {string} goalId 归一化后的会话 id（归属标记）。
 * @returns {LedgerEntry}
 */
function freezeEntry(entry, goalId) {
    // ★ `plain`（人话一句）是**可选**的：模型改目标时顺手写的白话说明，
    //   面板默认显示它（非程序员看得懂），技术原文照旧保留在 reason / to 里。
    //   没有它时**连字段都不建** —— 老记录原样兼容，账本结构其余部分一个字没动。
    const plain = typeof entry.plain === 'string' ? entry.plain.trim() : '';
    // ★ `what`（干成了什么）只出现在里程碑条目上；没有就不建字段。
    const what = typeof entry.what === 'string' ? entry.what.trim() : '';
    // ★ `state`（目标状态）：**白名单外的值直接丢掉**（不写进账本）。
    //   状态是**算出来的**（reduceGoalState 归约事件流），条目上带这个字段
    //   只是让「这条记录确立了哪个状态」在台账里**看得见**。
    const state = isGoalState(entry.state) ? entry.state : '';
    // ★ `summary`（一句话收尾说明）：只出现在完成条目上；空串就不建字段。
    const summary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
    // ★ `userApproved`（经用户同意）：系统**证明**问句卡弹过（时刻 + 问题原文）。
    //   它**不**代表用户选了哪个选项 —— 那部分仍由模型转述进 reason。
    const approval = entry.userApproved && typeof entry.userApproved === 'object'
        ? Object.freeze({
            at: Number(entry.userApproved.at) || 0,
            question: String(entry.userApproved.question ?? ''),
        })
        : null;
    // ★ `missingCard`：目标改了却没找到问句卡 —— **只标记，不拦截**（口头同意也合法）。
    const missingCard = entry.missingCard === true;
    // ★★★ t125 F2（队长 2026-12-10 批准的最小改动）：**批准凭据**。
    //   `approvedBy` = 宿主记录的那一份批准来源（user-approved / 卡片答复…）；
    //   `approval` = {source, at, question}（谁批的 / 什么时候 / 当时问的那句话）。
    //   ★ 为什么非加不可：写入端（src/tools.js 的 amend 分支）已经带上了这两个字段，
    //     但本文件的字段清单是**写死**的（同 471 / 1699 行记的那个坑）——
    //     不加这两行，它们会被静默吞掉 ⇒ 真机读回来是 `approvedBy: undefined / approval: null`，
    //     事后查不出「改验收是谁批的、问的是什么」。加的是**只读凭据**，不改落盘格式版本。
    const approvedBy = typeof entry.approvedBy === 'string' ? entry.approvedBy.trim() : '';
    const approvalCredential = entry.approval && typeof entry.approval === 'object' && !Array.isArray(entry.approval)
        ? Object.freeze({
            source: String(entry.approval.source ?? ''),
            at: Number(entry.approval.at) || 0,
            question: String(entry.approval.question ?? ''),
        })
        : null;
    // ★ `debt`（欠账载荷）：**只出现在欠账事件上**（owe / settle / archive-blocked / brief）。
    //   没有它时**连字段都不建** —— 老条目原样兼容，账本结构其余部分一个字没动。
    //   字段逐个严查：类型不在白名单 → 整条丢掉（宁可少一条，不许造一条假欠账）。
    // ★★ t20（2026-11-09）：降级 / 兜底留痕的**原因**（人话数组）。
    //   以前 freezeEntry 把它丢了，事后只能看到「被拒过一次」，查不出为什么被判成降级。
    const reasons = Array.isArray(entry.reasons)
        ? Object.freeze(entry.reasons.map((item) => String(item ?? '').trim()).filter((item) => item !== ''))
        : [];
    // ★★ t24（M9）：**被作废（waived）的验收条原文**，只出现在 amend 条目上。
    //   它既不是「完成」也不是「删除」：条目一条没少，只是把「这条随目标改写不再适用」
    //   明确记进账本 —— 事后能查、面板能显示，绝不偷偷丢。
    const waived = Array.isArray(entry.waived)
        ? Object.freeze(entry.waived.map((item) => String(item ?? '').trim()).filter((item) => item !== ''))
        : [];
    // ★★ t35：采样摘要（kind=`capture-sample`）。本文件的字段清单是**写死**的 ——
    //   不在这里加分支，写入端带了 capture 也读不回来（同一类坑见 471 行与 accept 那次）。
    const capture = entry.capture && typeof entry.capture === 'object'
        ? Object.freeze({
            turn: Number.isFinite(Number(entry.capture.turn)) ? Number(entry.capture.turn) : 0,
            messageCount: Math.max(0, Number(entry.capture.messageCount) || 0),
            userCount: Math.max(0, Number(entry.capture.userCount) || 0),
            kinds: Object.freeze(Array.isArray(entry.capture.kinds)
                ? entry.capture.kinds.map((item) => String(item ?? '')).filter((item) => item !== '')
                : []),
            mark: String(entry.capture.mark ?? ''),
        })
        : null;
    const debt = normalizeDebtPayload(entry.debt);
    // ★★ v5（0.5.0）/ P2-1：note 载荷（**只出现在 kind='note' 上**）——
    //   逐项严查，形状不对就不建字段（与 debt / accept 同一套路）。
    const note = normalizeNotePayload(entry.note);
    // ★ 验收勾选载荷（kind='accept'）。和 debt 一样**逐项严查**——
    //   白名单外的字段一律不进账本；index 不合法就整条丢掉（宁可少一条，不许造一条假的勾选）。
    const accept = normalizeAcceptPayload(entry.accept);
    // ★ 验收结案的载荷（kind='acceptance-closed'）——同样**逐项严查**：形状不对就不建字段
    //   （没有它时**连字段都不建** —— 老条目原样兼容，账本结构其余部分一个字没动）。
    const closed = normalizeAcceptanceClosedPayload(entry.closed);
    // ★★★ t29：正式偏差单的载荷（kind='deviation'）——同样**逐项严查**：
    //   reason 为空就整条丢掉（见 normalizeDeviationPayload 的说明）。
    //   没有它时**连字段都不建** —— 其它 kind 的条目形状一个字不变。
    const deviation = normalizeDeviationPayload(entry.deviation);
    // ★ t84：目标卡与新想法队列的载荷（同样**逐项严查**：形状不对就不建字段）。
    const card = normalizeCardPayload(entry.card);
    const queue = normalizeQueuePayload(entry.queue);
    // ★★★ t75：**按 kind 放行声明过的额外字段**（唯一真相见文件末尾的 LEDGER_KIND_EXTRA_FIELDS）。
    //   以前归一化的字段清单是写死的：写入端带了 intent/outcome 之类，读回来全是 undefined ——
    //   「返回 ok、账本多一条、但内容全空」，比直接报错更难发现（本文件 471/661 行记着同一个坑）。
    //   ★ 只加不减：其它 kind 不在表里 → extraFields 为空对象 → 行为逐字节不变。
    const extraFields = {};
    for (const field of LEDGER_KIND_EXTRA_FIELDS[String(entry.kind ?? '')] ?? []) {
        const value = entry[field];
        if (value === undefined || value === null) continue;
        // ★ 值的形状按三种分派（数组要**还是数组**）——见 freezeExtraFieldValue。
        extraFields[field] = freezeExtraFieldValue(value);
    }
    return Object.freeze({
        goalId: String(goalId ?? ''),
        revision: Number(entry.revision),
        // ★ 2026-11-06 真机回归：以前这里是 `Number(entry.at)`，调用方没传 at 时会变成 NaN，
        //   JSON 序列化成 null —— 账本里出现「at: null」的条目，按时间排序/按时间过滤全部失效。
        //   现在：没给或给了非法值 → **当场盖时间戳**（append-only 账本自己也要能自证时间）。
        at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : Date.now(),
        kind: entry.kind,
        from: entry.from === undefined ? null : reconcileContractSnapshot(entry.from),
        to: reconcileContractSnapshot(entry.to),
        ...(reasons.length > 0 ? { reasons } : {}),
        ...(waived.length > 0 ? { waived } : {}),
        reason: String(entry.reason ?? ''),
        by: String(entry.by ?? 'model'),
        ...(plain === '' ? {} : { plain }),
        ...(what === '' ? {} : { what }),
        ...(state === '' ? {} : { state }),
        ...(summary === '' ? {} : { summary }),
        ...(approval === null ? {} : { userApproved: approval }),
        ...(missingCard ? { missingCard: true } : {}),
        // ★★★ t125 F2：批准凭据（没有就不建字段，老账本原样兼容）。
        ...(approvedBy === '' ? {} : { approvedBy }),
        ...(approvalCredential === null ? {} : { approval: approvalCredential }),
        ...(debt === null ? {} : { debt }),
        ...(note === null ? {} : { note }),
        ...(accept === null ? {} : { accept }),
        ...(closed === null ? {} : { closed }),
        ...(deviation === null ? {} : { deviation }),
        ...(card === null ? {} : { card }),
        ...(queue === null ? {} : { queue }),
        ...(capture === null ? {} : { capture }),
        // ★ 2026-11-07：**动作轨迹**的两个字段（只在 kind='action' 上有）。
        //   加它们的时候又踩了本文件 471 行记着的那个坑 —— 字段清单写死，
        //   写入端带了 turn/tools 但这里没分支，读回来就是 undefined。
        //   所以同样是「没有就不建字段」，绝不污染其它 kind。
        ...(Number.isFinite(Number(entry.turn)) ? { turn: Number(entry.turn) } : {}),
        ...(Array.isArray(entry.tools) ? { tools: Object.freeze(entry.tools.map(String)) } : {}),
        // ★★★ t75：按 kind 放行的额外字段（表里没有的 kind → 空对象，行为不变）。
        ...extraFields,
    });
}

/**
 * 把「验收勾选」载荷规整成能进账本的形状（逐项严查，不合格整条丢掉）。
 *
 * ★ 为什么必须有这一步：2026-11-06 真机发现「勾了没反应」——
 *   写入端明明带了 `accept:{index,checked,text}`，但账本条目**只保留了 kind/reason/by**，
 *   于是读回来找不到「勾的是哪一条」→ 界面看起来毫无变化、重启后也不在。
 *   根因就是这里当时没有 accept 分支（字段清单是写死的）。
 *
 * ★ 2026-11-06 追加 `evidence` + `exitCode`（里程碑完成必须留证据）：
 *   - 面板手动勾选：`evidence: ''`、`exitCode: -1`（没有证据，是人的判断）
 *   - 模型声称完成：`evidence` = 命令原文、`exitCode` = **宿主亲自跑出来的退出码**
 *   两者在面板上必须能分开显示 —— 一个没有证据、一个有真实读数。
 *
 * @param {any} input 原始载荷。
 * @returns {{index: number, checked: boolean, text: string, evidence: string, exitCode: number}|null}
 */
export function normalizeAcceptPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const rawIndex = Number(input.index);
    const hasIndex = Number.isFinite(rawIndex) && rawIndex >= 0;
    const index = hasIndex ? Math.floor(rawIndex) : -1;
    // ★★ t83：里程碑级勾选是**可选**的 —— 不给就只勾整条验收，
    //   载荷形状与从前**逐字节相同**（老记录原样兼容，不多建字段）。
    const milestone = typeof input.milestone === 'string' ? input.milestone.trim() : '';
    const milestoneText = typeof input.milestoneText === 'string' ? input.milestoneText : '';
    // ★★ v5（0.5.0）：新形状的 accept 记录带 `acceptance`（验收条目 id）——
    //   定位靠 id / 文本，**不靠序号** ⇒ 序号可以不给（记 -1 = 「不是按序号落的」）。
    //   序号与 id 都没有 ⇒ 这条记录说清不了「勾的是哪一条」→ 整条丢掉（同老口径）。
    const acceptance = typeof input.acceptance === 'string' ? input.acceptance.trim() : '';
    const acceptanceText = typeof input.acceptanceText === 'string' ? input.acceptanceText : '';
    if (!hasIndex && milestone === '' && acceptance === '') return null;
    // ★★★ t93（F1）：**证据指纹必须能读回来**。
    //   以前这里是严格白名单（index / checked / text / evidence / exitCode / milestone / milestoneText），
    //   写入端 recordReject 放的 `evidenceSignature` 被**丢掉** ⇒ 读侧只剩「摘要串」，
    //   拿它重算出来的指纹与写入端的「原始载荷指纹」**永远不相等**
    //   ⇒「同一条证据原样重交」在真机上**永远不生效**（命令被重跑、又多写一条 reject），
    //   而这正是登记正式偏差单的两条路径之一。
    //   ⇒ 把它纳入白名单；老记录没有该字段时读侧本来就有回落逻辑（拿 evidence 重算）⇒ 兼容。
    const evidenceSignature = typeof input.evidenceSignature === 'string' ? input.evidenceSignature.trim() : '';
    return Object.freeze({
        index: Math.floor(index),
        checked: input.checked === true,
        text: typeof input.text === 'string' ? input.text : '',
        evidence: typeof input.evidence === 'string' ? input.evidence : '',
        exitCode: Number.isFinite(Number(input.exitCode)) ? Number(input.exitCode) : -1,
        ...(milestone === '' ? {} : { milestone }),
        ...(milestoneText === '' ? {} : { milestoneText }),
        // ★★ v5：新形状的三个字段（验收条目 id / 它的话 / 「未评审」标记）。
        ...(acceptance === '' ? {} : { acceptance }),
        ...(acceptanceText === '' ? {} : { acceptanceText }),
        ...(input.unreviewed === true ? { unreviewed: true } : {}),
        ...(input.byUser === true ? { byUser: true } : {}),
        ...(evidenceSignature === '' ? {} : { evidenceSignature }),
    });
}

/**
 * 把「验收结案」载荷规整成能进账本的形状（**逐项严查**，不合格整条丢掉）。
 *
 * ★ 与 {@link normalizeAcceptPayload} 同一套口径：白名单外的字段一律不进账本；
 *   形状不对就**整条丢掉**（宁可少一条，不许造一条假结案）。
 *   —— 理由同上：账本条目的字段清单是**写死**的，不在这里加分支，
 *   写入端带了 `closed` 而这里没分支，读回来就是 undefined（同一类坑见 471 行与 accept 那次）。
 *
 * @param {any} input 原始载荷。
 * @returns {{closedAcceptanceTitles: string[], reason: string, at: number}|null}
 */
export function normalizeAcceptanceClosedPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    // ★ 必填：得说清「哪几条被结案」。没给 / 不是数组 / 一条都没有 → 整条丢掉
    //   （一条「结案了什么都没说」的记录，比没有记录更坏：它会让读侧以为「没结案任何东西」）。
    if (!Array.isArray(input.closedAcceptanceTitles)) return null;
    const titles = input.closedAcceptanceTitles
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    if (titles.length === 0) return null;
    // ★ 原因走白名单：白名单外的值归到 'explicit'（宁可说「手工」，也不许编一个不存在的原因）。
    const rawReason = typeof input.reason === 'string' ? input.reason.trim() : '';
    const reason = ACCEPTANCE_CLOSED_REASONS.includes(rawReason) ? rawReason : 'explicit';
    const at = Number(input.at);
    return Object.freeze({
        closedAcceptanceTitles: Object.freeze(titles),
        reason,
        at: Number.isFinite(at) ? at : 0,
    });
}

/**
 * 把「正式偏差单」载荷规整成能进账本的形状（**逐项严查**，不合格整条丢掉）。
 *
 * ★ 为什么必须有这一步：账本的字段清单是**写死的** —— 写入端带了 deviation
 *   而 freezeEntry 里没有分支，读回来就是 undefined（本文件 471 / 661 行记着同一族坑）。
 *
 * ★ 严查口径（宁可少一条，不许造一条假偏差单）：
 *   - `reason` **必填**（为什么走偏差单）—— 空的一律整条丢掉：一条不写原因的
 *     「正式偏差」比没有更坏，它会让读侧以为「这件事有人评估过」。
 *   - `status` 走白名单（{@link DEVIATION_STATUSES}），白名单外归成 `open`
 *     （宁可说「还没复审」，也不许编一个不存在状态）。
 *   - `dueAt` / `createdAt` 必须是有限数字（拿不到就给 0 = 没记录，不瞎填时间）。
 *
 * @param {any} input 原始载荷。
 * @returns {{reason: string, compensation: string, dueAt: number, status: string, createdAt: number}|null}
 */
export function normalizeDeviationPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason === '') return null;
    const status = typeof input.status === 'string' && DEVIATION_STATUSES.includes(input.status)
        ? input.status
        : 'open';
    const dueAt = Number(input.dueAt);
    const createdAt = Number(input.createdAt);
    return Object.freeze({
        reason,
        compensation: typeof input.compensation === 'string' ? input.compensation.trim() : '',
        dueAt: Number.isFinite(dueAt) && dueAt > 0 ? dueAt : 0,
        status,
        createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0,
    });
}

/**
 * 归约「这个会话提过哪些正式偏差单」（**读侧**，给复审用）。
 *
 * ★ 纯函数：只读条目数组，不读盘、不取当前时间（到期与否由调用方传 `now` 决定）。
 * ★ 按时间正序返回，每条带上「到期没到期」——「到期复审」这件事才算真的能被看见。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {{now?: number}} [options] `now` 给了才算 overdue（不给一律 false，不可瞎判）。
 * @returns {Array<{at: number, revision: number, reason: string, compensation: string,
 *                  dueAt: number, status: string, createdAt: number, overdue: boolean}>}
 */
export function reduceDeviations(entries, options = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const now = Number(options?.now);
    const hasNow = Number.isFinite(now) && now > 0;
    const out = [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (!LEDGER_DEVIATION_KINDS.includes(entry.kind)) continue;
        const payload = normalizeDeviationPayload(entry.deviation);
        if (payload === null) continue;
        out.push({
            at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0,
            revision: Number.isFinite(Number(entry.revision)) ? Number(entry.revision) : 0,
            reason: payload.reason,
            compensation: payload.compensation,
            dueAt: payload.dueAt,
            status: payload.status,
            createdAt: payload.createdAt,
            overdue: hasNow && payload.dueAt > 0 && payload.status === 'open' && payload.dueAt <= now,
        });
    }
    return out;
}

/**
 * 把「目标卡」载荷规整成能进账本的形状（**逐项严查**）。
 *
 * ★ objective 只是**抄**进来的（调用方从契约取）—— 这里不做任何加工，
 *   更**没有**从模型输出取 objective 的路径（模型输出碰不到这张卡的目标）。
 *
 * @param {any} input 原始载荷。
 * @returns {{objective: string, doing: string[], done: string[], next: string, quote: string, hint: string, near: string, conf: number, notes: any[], at: number}|null}
 */
export function normalizeCardPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const list = (value) => (Array.isArray(value)
        ? value.map((one) => String(one ?? '')).filter((one) => one !== '')
        : []);
    const conf = Number(input.conf);
    const notes = Array.isArray(input.notes)
        ? Object.freeze(input.notes
            .filter((note) => note && typeof note === 'object' && !Array.isArray(note))
            .map((note) => Object.freeze({
                near: typeof note.near === 'string' ? note.near : '',
                title: typeof note.title === 'string' ? note.title : '',
                text: typeof note.text === 'string' ? note.text : '',
                at: Number.isFinite(Number(note.at)) ? Number(note.at) : 0,
            })))
        : Object.freeze([]);
    return Object.freeze({
        objective: typeof input.objective === 'string' ? input.objective : '',
        doing: Object.freeze(list(input.doing)),
        done: Object.freeze(list(input.done)),
        next: typeof input.next === 'string' ? input.next : '',
        quote: typeof input.quote === 'string' ? input.quote : '',
        hint: typeof input.hint === 'string' ? input.hint : '',
        near: typeof input.near === 'string' ? input.near : '',
        conf: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0,
        notes,
        at: Number.isFinite(Number(input.at)) ? Number(input.at) : 0,
    });
}

/**
 * 把「新想法队列」载荷规整成能进账本的形状（逐项严查，形状不对就丢）。
 *
 * @param {any} input 原始载荷。
 * @returns {object|null}
 */
export function normalizeQueuePayload(input) {
    return normalizeQueueEntry(input);
}

/**
 * 归约「**当前**目标卡」（最后一条 card 条目说了算 —— 同 accept 的口径）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {object|null} 卡片载荷（没有就 null）。
 */
export function reduceGoalCard(entries) {
    const list = Array.isArray(entries) ? entries : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const entry = list[i];
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind !== 'card') continue;
        const payload = normalizeCardPayload(entry.card);
        if (payload === null) continue;
        return payload;
    }
    return null;
}

/**
 * 归约「**当前**新想法队列」（按 id 取最后一条的状态）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {any[]} 队列条目（done / dropped 的不再显示）。
 */
export function reduceGoalQueue(entries) {
    return reduceQueueEntries(entries);
}

/**
 * 把欠账载荷**规整**成一条能进账本的形状（**逐项严查**，不合格就整条丢掉）。
 *
 * ★ 为什么单独收口：欠账载荷是**外部输入**（模型传的 / 面板传的），
 *   白名单外的值一律丢掉 —— 账本里绝不能出现「类型叫 promise2」这种脏数据。
 *
 * @param {any} input 原始载荷。
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, status: string, source: string, check: string, action: string, settleHow: string}|null}
 */
export function normalizeDebtPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (id === '') return null;
    const type = typeof input.type === 'string' ? input.type.trim() : '';
    const status = typeof input.status === 'string' && isDebtState(input.status) ? input.status : '';
    const action = typeof input.action === 'string' ? input.action.trim() : '';
    // 「欠」这一族（owe）必须有**合法类型 + 内容 + 证据**；缺一样就整条丢掉。
    const isOwe = type !== '';
    if (isOwe && !isDebtKind(type)) return null;
    return Object.freeze({
        id,
        type: isDebtKind(type) ? type : '',
        content: typeof input.content === 'string' ? input.content : '',
        evidence: typeof input.evidence === 'string' ? input.evidence : '',
        dueHint: typeof input.dueHint === 'string' ? input.dueHint : '',
        status: status === '' ? 'open' : status,
        source: typeof input.source === 'string' && input.source !== '' ? input.source : 'model',
        check: typeof input.check === 'string' ? input.check : '',
        action,
        settleHow: typeof input.settleHow === 'string' ? input.settleHow : '',
        // ★ 豁免留痕（谁 / 什么时候 / 为什么）。
        waivedBy: typeof input.waivedBy === 'string' ? input.waivedBy : '',
        waivedAt: Number.isFinite(Number(input.waivedAt)) ? Number(input.waivedAt) : 0,
        waiveReason: typeof input.waiveReason === 'string' ? input.waiveReason : '',
        // ★ 待用户确认（模型自己豁免的）—— 面板上要标出来，不与用户豁免混在一起。
        waivePending: input.waivePending === true,
        // ★ 出口被拦时，那几条欠账的 id + 中文说明（面板上要列出来）。
        items: Array.isArray(input.items)
            ? input.items
                .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
                .map((item) => Object.freeze({
                    id: typeof item.id === 'string' ? item.id : '',
                    label: typeof item.label === 'string' ? item.label : '',
                }))
            : [],
        count: Number.isFinite(Number(input.count)) ? Number(input.count) : 0,
        // ★ 检索锚点（拿它能搜回当时的上下文；白名单字段，别的都不进账本）。
        anchor: normalizeAnchor(input.anchor),
    });
}

/**
 * 把「未完结事项（note）」载荷规整成能进账本的形状（**逐项严查**，不合格整条丢掉）。
 *
 * ★ 与 {@link normalizeDebtPayload} 同一套路：字段清单**写死** ——
 *   写入端带了白名单外的值，读回来就是 undefined（2026-11-06 accept 那次事故的同款坑）。
 * ★ 载荷形状：note 事件有两类（add / settle），靠 `kind` 字段区分：
 *   - add   —— {id, text, cue, source, anchor, fingerprint, ttlMs, status:'open'}
 *   - settle—— {id, status:'done'|'dropped', reason, at}
 *
 * @param {any} input 输入。
 * @returns {any} 规整后的载荷；不合格 ⇒ null。
 */
export function normalizeNotePayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (id === '') return null;
    const status = typeof input.status === 'string' ? input.status.trim() : '';
    const text = typeof input.text === 'string' ? input.text : '';
    const cue = input.cue && typeof input.cue === 'object' && !Array.isArray(input.cue)
        ? Object.freeze({
            milestone: typeof input.cue.milestone === 'string' ? input.cue.milestone : '',
            paths: Object.freeze(Array.isArray(input.cue.paths) ? input.cue.paths.map((one) => String(one ?? '')) : []),
            keywords: Object.freeze(Array.isArray(input.cue.keywords) ? input.cue.keywords.map((one) => String(one ?? '')) : []),
            at: typeof input.cue.at === 'string' ? input.cue.at : '',
        })
        : null;
    const anchor = input.anchor && typeof input.anchor === 'object' && !Array.isArray(input.anchor)
        ? Object.freeze({
            turn: Number.isFinite(Number(input.anchor.turn)) ? Number(input.anchor.turn) : 0,
            messageId: typeof input.anchor.messageId === 'string' ? input.anchor.messageId : '',
        })
        : null;
    return Object.freeze({
        id,
        // ★ `event` 区分这次是「记了一条」/「提过一次」/「销了一条」/「带着未结收尾」。
        event: NOTE_EVENTS.includes(input.event) ? input.event : 'add',
        text,
        cue,
        status: status === '' ? 'open' : status,
        // ★ source 只做内部标签（不参与任何判定与召回）。
        source: typeof input.source === 'string' && input.source !== '' ? input.source : '',
        reason: typeof input.reason === 'string' ? input.reason : '',
        fingerprint: typeof input.fingerprint === 'string' ? input.fingerprint : '',
        anchor,
        // ★★ v5（0.5.0）/ P2-1：**surfaced 进账本**（唯一真相 = 账本里的 note 事件）。
        //   每条 {at, cue, turn}；只追加，不改 status。
        surfaced: Object.freeze(
            (Array.isArray(input.surfaced) ? input.surfaced : [])
                .filter((one) => one && typeof one === 'object' && !Array.isArray(one))
                .map((one) => Object.freeze({
                    at: Number(one.at) || 0,
                    cue: typeof one.cue === 'string' ? one.cue : '',
                    turn: Number(one.turn) || 0,
                })),
        ),
        ttlMs: Number.isFinite(Number(input.ttlMs)) ? Number(input.ttlMs) : 0,
    });
}

/**
 * 这次写入是不是「改已有那一条」（而不是新增一条）？
 *
 * ★★ task-145：去重（{@link findDuplicateDebt}）的判重键 = 类型 + 归一化内容 + 本子 + 时间窗，
 *   **不看 source**（source 只决定「哪一本」：'model' 与 'auto' 同属**用户**那一本）。
 *   于是「同一条欠账、内容一个字没变、只把来源升成 'auto'」这次补记会被判成重复 ⇒
 *   `append` 直接 return、**不写盘** ⇒ 面板上的来源标签永远变不了
 *   （真机读数：2026-12-06 判据 2「规则层真机生效」不过 —— 面板上那条还写着「我记的」）。
 *
 * ★ 口径（本地确定性、纯函数；不调模型、不发网络、不起异步）：
 *   **这次写下去，面板上那条会不会变？**
 *   · 会变（内容改了 / 来源升级了）⇒ 这是「改那一条」⇒ **必须落盘**
 *     （账本 append-only；同 id 的后一条由 reduceDebts 归并成同一条欠账，**不多出第二条**）。
 *   · 不会变（内容与来源都一样）⇒ 就是一次**完全重复**的写入 ⇒ 照旧判重
 *     （**防刷屏的去重一个字都不许削弱**：内容/来源/原话全都一样的重复写入仍然只留一条）。
 *
 * ★ 已清掉 / 已豁免的内容（`dup.closed`）⇒ **闭卷**，任何情况下都不许再写。
 * ★ 账本里没有这个 id ⇒ 这是**新增**一条（不是改）⇒ 照旧判重。
 * ★ 来源**只升不降**这条规矩由 reduceDebts 统一管：把 'auto' 降回 'model' 的写入
 *   在投影里**不产生变化** ⇒ 这里判成「没变」⇒ 不落盘（标签不会被改回去，账本也不会长）。
 *
 * @param {any} dup {@link findDuplicateDebt} 的命中结果。
 * @param {any[]} prior 账本已有条目（时间正序）。
 * @param {any} entry 这次要写的条目。
 * @returns {boolean} true = 这次是「改已有那一条」，不许被去重挡掉。
 */
function isDebtRevision(dup, prior, entry) {
    if (dup?.closed === true) return false;
    const id = String(entry?.debt?.id ?? '').trim();
    if (id === '') return false;
    const list = Array.isArray(prior) ? prior : [];
    const before = reduceDebts(list).find((item) => String(item?.id ?? '') === id);
    if (!before) return false;
    // ★ 用**归一化后的载荷**算「写下去之后那条长什么样」—— 落盘的就是它；
    //   不拿未归一化的入参去比（来源缺省会被补成 'model'，比出来的结论是假的）。
    const payload = normalizeDebtPayload(entry?.debt);
    if (!payload) return false;
    const after = reduceDebts([
        ...list,
        { kind: 'owe', at: Number(entry?.at) || Date.now(), debt: payload },
    ]).find((item) => String(item?.id ?? '') === id);
    if (!after) return false;
    return after.content !== before.content || after.source !== before.source;
}

/**
 * 内存端口（测试用）：进程内 Map，不落盘。
 * @returns {LedgerPort}
 */
export function memoryLedgerPort() {
    /** @type {Map<string, LedgerEntry[]>} */
    const store = new Map();
    return {
        kind: 'memory',
        async load(goalId) {
            return [...(store.get(goalId) ?? [])];
        },
        async append(goalId, entry) {
            const list = store.get(goalId) ?? [];
            list.push(entry);
            store.set(goalId, list);
        },
        /**
         * 列出内存里所有目标的 id（就是 store 的键）。
         * @returns {Promise<string[]>}
         */
        async listGoalIds() {
            return [...store.keys()];
        },
        /**
         * **同步**读出整本账本（给挂载期的同步预热用）。
         * @returns {Record<string, LedgerEntry[]>}
         */
        snapshotSync() {
            const out = {};
            for (const [goalId, list] of store) out[goalId] = [...list];
            return out;
        },
    };
}

/**
 * 宿主 DSH home（账本退化文件放在它下面）。
 * @returns {string}
 */
function defaultStateDir() {
    const home = process.env.DSH_HOME && process.env.DSH_HOME.trim()
        ? process.env.DSH_HOME.trim()
        : path.join(os.homedir(), '.dsh');
    return path.join(home, 'storages', 'dsh-goal-contract');
}

// ── 原子写 + 跨进程互斥（2026-11-09 修「里程碑更新不了」的账本那一环）────────
//
// ★ 这是**两个不同**的丢数据原因，必须分开修：
//   ① **单次 rename 在 Windows 上会失败**：目标文件被杀毒 / 索引器 / 另一个进程
//      短暂占着时，`fsp.rename` 抛 EPERM / EACCES / EBUSY。以前一次就放弃、
//      临时文件直接 rm 掉 —— 等于这条记录**静默消失**（调用方只看到一句 warn，
//      用户看到的就是「里程碑更新不了」）。
//      现在：退避 20 / 50 / 100ms 重试（最多 3 次）；仍失败就**抛错**，错误里带
//      原始 code / 目标路径 / 尝试次数 —— 任何路径都不得在写失败后返回成功。
//   ② **跨进程「读-改-写」交错**：本进程的 queue 只串行化**本进程**的写；另一个
//      node 进程（另一个会话 / 面板）同时 append 时，两边各拿一份旧快照 →
//      后写的覆盖先写的 = 丢记录。所以加一把**跨进程文件锁**：同目录
//      `<target>.lock`，`open(..., 'wx')` 原子创建；拿到锁才做 read-modify-write。

/** rename 失败时值得重试的错误码（Windows 上都是「文件被短暂占用」）。 */
export const RENAME_RETRY_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);

/**
 * ★★ t58：每次重试前的**基准**退避（毫秒）：30 / 80 / 200 / 500 / 1200 —— 累计约 2010ms。
 *
 * ★ 为什么从 `[20, 50, 100]`（累计只有 170ms）改掉：Windows 上杀毒 / 索引器占用文件通常
 *   持续 0.2–2 秒，原来 4 次重试全落在**同一次占用区间**里，所以真机上「已尝试 4 次」照样
 *   失败（欠账 d30 记录的原话）。同一份代码里抢锁愿意等 2 秒，改名却只肯等 170 毫秒 ——
 *   这个不对称就是 bug 本身。
 * ★ 实际等待还要乘抖动系数（见 `RENAME_JITTER_MIN/MAX`），避免多个会话同频重试一起撞。
 */
export const RENAME_RETRY_DELAYS_MS = Object.freeze([30, 80, 200, 500, 1200]);

/**
 * ★★ t58：抖动的下界 / 上界系数 —— 实际等待 = 基准 × [0.5, 1.5]。
 *
 * ★ 为什么必须抖动：多个会话同时撞同一个占用时，固定间隔会让它们**同频重试**、
 *   一起撞、一起失败；错开才有机会让其中一个先过。
 */
export const RENAME_JITTER_MIN = 0.5;
export const RENAME_JITTER_MAX = 1.5;

/** 跨进程锁的等待退避（毫秒）：合计约 2s，拿不到就抛（不降级成无锁写）。 */
export const LOCK_RETRY_DELAYS_MS = Object.freeze([10, 20, 40, 80, 120, 200, 300, 500, 730]);

/** 锁文件多久没动就当**陈旧锁**（持有者崩了）可以抢占：30 秒。 */
export const LOCK_STALE_MS = 30 * 1000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * **原子**把一份 JSON 写进目标文件：先写同目录临时文件，再同卷 rename。
 *
 * ★ 依赖可注入（`{fs, sleep}`）：测试要能确定性地造出「前两次 rename 抛 EPERM、
 *   第三次成功」，以及「一直 EPERM → 必须抛错」这两条真实路径，而不是靠碰运气。
 *
 * ★ 失败口径（用户定的规矩：**不许静默丢记录**）：
 *   - 拿到可重试的 code（EPERM / EACCES / EBUSY）→ 退避 20 / 50 / 100ms 重试，最多 3 次；
 *   - 临时文件**每次尝试都清理**（失败留垃圾 = 用户看得见的尾巴）；
 *   - 仍失败 → 抛 `Error`，message 里带 **原始 code / 目标路径 / 尝试次数**，
 *     并把 `code` / `target` / `attempts` / `cause` 挂到错误对象上。
 *   - **任何失败路径都不会返回成功值**（成功只有一条：`return` 在 rename 之后）。
 *
 * @param {string} target 目标文件（绝对路径最好）。
 * @param {any} data 要写入的数据（JSON.stringify 的入参）。
 * @param {{fs?: any, sleep?: (ms: number) => Promise<void>}} [options] 可注入依赖。
 * @returns {Promise<void>}
 */
/**
 * ★★ t52：写锁事件的**统一文案**（锁本身活在进程内存里，不新增账本 kind、不落条目）。
 *
 * 为什么只给文案：锁是「此刻谁在写」的瞬时状态，进程一没锁就该没（天然释放）；
 * 把它写进账本反而会留下「永远是最后一把锁」的假历史，与「不新增 kind」的约束也冲突。
 *
 * @param {{action?: string, holder?: {sessionId?: string, taskId?: string, member?: string}, path?: string, reason?: string}} event 事件。
 * @returns {string} 一行文案（工具层拒绝信息与面板共用）。
 */
export function buildLockEventNote({ action = '', holder = {}, path = '', reason = '' } = {}) {
    const who = String(holder?.member ?? '') !== ''
        ? `${holder.member}（会话 ${holder.sessionId ?? '?'} · 任务 ${holder.taskId ?? '?'}）`
        : `会话 ${holder?.sessionId ?? '?'} · 任务 ${holder?.taskId ?? '?'}`;
    const what = String(action ?? '');
    const target = String(path ?? '');
    const tail = String(reason ?? '') === '' ? '' : `（${reason}）`;
    return `写锁 ${what}：${target} ← ${who}${tail}`;
}

export async function writeJsonAtomic(target, data, { fs: fsImpl = fsp, sleep = defaultSleep, random = Math.random } = {}) {
    const where = String(target ?? '');
    if (where === '') throw new Error('writeJsonAtomic: 目标路径是空的');
    const body = JSON.stringify(data) + '\n';
    await fsImpl.mkdir(path.dirname(where), { recursive: true });
    const maxAttempts = RENAME_RETRY_DELAYS_MS.length + 1;
    let attemptsMade = 0;
    // ★★ t58：累计真正睡掉的毫秒数（失败时报出去，好一眼判断是「等得不够」还是「根本不是占用」）。
    let waitedMs = 0;
    let lastError = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        attemptsMade = attempt + 1;
        const tmp = `${where}.${process.pid}.${Date.now()}.${attempt}.tmp`;
        try {
            await fsImpl.writeFile(tmp, body, 'utf8');
            await fsImpl.rename(tmp, where);
            return;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            lastError = error;
            try {
                await fsImpl.rm(tmp, { force: true });
            } catch {
     // degrade: 清理失败不掩盖真正的错（真正要抛的是 rename / writeFile 那个）。
                // 清理失败不掩盖真正的错（真正要抛的是 rename / writeFile 那个）。
            }
            const code = typeof error?.code === 'string' ? error.code : '';
            const base = RENAME_RETRY_DELAYS_MS[attempt];
            if (!RENAME_RETRY_CODES.includes(code) || base === undefined) break;
            // ★ 抖动：基准 × [RENAME_JITTER_MIN, RENAME_JITTER_MAX]；随机源可注入（用例要确定性）。
            const factor = RENAME_JITTER_MIN + (random() * (RENAME_JITTER_MAX - RENAME_JITTER_MIN));
            const delay = Math.max(0, Math.round(base * factor));
            waitedMs += delay;
            await sleep(delay);
        }
    }
    const rawCode = typeof lastError?.code === 'string' ? lastError.code : String(lastError?.code ?? '');
    const wrapped = new Error(
        `账本写入失败（保留原始报错，不静默丢记录）：${lastError?.message ?? lastError}`
        + `｜原始 code=${rawCode || '(无)'}`
        + `｜目标路径=${where}`
        + `｜已尝试 ${attemptsMade} 次（最多 ${maxAttempts} 次）`
        // ★★ t58：这一条最关键 —— 下次真失败时，一眼看出是「等得不够」还是「不是占用问题」。
        + `｜累计等待 ${waitedMs}ms`,
    );
    wrapped.code = lastError?.code ?? 'EUNKNOWN';
    wrapped.target = where;
    wrapped.attempts = attemptsMade;
    wrapped.waitedMs = waitedMs;
    wrapped.cause = lastError;
    throw wrapped;
}

/**
 * 锁文件的**状态**（不再只是「是不是陈旧」）。
 *
 * ★ 为什么要三态：以前 `stat` 一失败就当「陈旧锁」→ 调用方直接 `rm` → Windows 上
 *   **别人正持有的活锁也能删掉** → 第二个进程立刻拿到锁 → 两个进程同时进临界区 →
 *   读-改-写互相覆盖 → **静默丢账本记录**（全程零报错）。
 *   「读不到」≠「不在了」：只有 ENOENT 才说明锁文件确实不在。
 *
 * - `'gone'`    = stat 报 ENOENT（锁文件确实不在）
 * - `'stale'`   = 文件在、mtime 超过 `staleMs`（持有者崩了，锁留下）
 * - `'fresh'`   = 文件在、mtime 新鲜（别人正拿着）
 * - `'unknown'` = stat 自己失败（EPERM/EACCES/EBUSY…）→ 调用方**当 fresh 处理，绝不删**
 *
 * @param {string} lockPath 锁文件。
 * @param {any} fsImpl 文件系统实现（可注入）。
 * @param {number} staleMs 超过多久算陈旧。
 * @returns {Promise<'gone'|'stale'|'fresh'|'unknown'>}
 */
async function lockFileState(lockPath, fsImpl, staleMs) {
    try {
        const info = await fsImpl.stat(lockPath);
        const mtime = Number(info?.mtimeMs);
        if (!Number.isFinite(mtime)) return 'unknown';
        return Date.now() - mtime > staleMs ? 'stale' : 'fresh';
    } catch (error) {
     // degrade: ★ 只有 ENOENT（锁文件确实不在）才算 'gone'；
        // ★ 只有 ENOENT（锁文件确实不在）才算 'gone'；
        //   其它错（EPERM/EACCES/EBUSY…）= 「读不到」而不是「不在了」→ 'unknown'
        //   （调用方按 'fresh' 处理：绝不因为一次 stat 失败就去抢别人的锁）。
        return error?.code === 'ENOENT' ? 'gone' : 'unknown';
    }
}

/**
 * 拿一把**跨进程**文件锁（`open 'wx'` 原子创建；同目录 `<target>.lock`）。
 *
 * ★ 三种情形分开处理（以前一条都没有，跨进程并发直接丢记录）：
 *   ① 拿到了 → 返回 `release()`（关句柄 + 删锁文件）；
 *   ② 别人拿着（EEXIST）→ 退避重试，合计约 2s；仍拿不到 → **抛错**；
 *   ③ 锁文件的 mtime 超过 `staleMs`（30s）→ 视为持有者已崩，**抢占**（删掉再试）。
 * ★ 除了 EEXIST 之外的错（比如目录不可写）**直接抛** —— 绝不允许「拿不到锁就无锁写」，
 *   那等于把这道闸自己拆了。
 * ★ 抢占前必须先判定锁文件状态（见 `lockFileState`）：只有**确认还是同一个陈旧文件**
 *   才删；锁文件已消失时**只重试 open、绝不 rm**（否则会删掉别人刚拿到手的活锁）。
 *
 * @param {string} lockPath 锁文件路径。
 * @param {{fs?: any, sleep?: (ms: number) => Promise<void>, staleMs?: number}} [options] 可注入依赖。
 * @returns {Promise<() => Promise<void>>} 释放函数。
 */
export async function acquireCrossProcessLock(
    lockPath,
    { fs: fsImpl = fsp, sleep = defaultSleep, staleMs = LOCK_STALE_MS } = {},
) {
    const where = String(lockPath ?? '');
    if (where === '') throw new Error('acquireCrossProcessLock: 锁文件路径是空的');
    await fsImpl.mkdir(path.dirname(where), { recursive: true });
    let waited = 0;
    for (let attempt = 0; ; attempt += 1) {
        try {
            const handle = await fsImpl.open(where, 'wx');
            try {
                await handle.writeFile(`${process.pid}\n`, 'utf8');
            } catch {
     // degrade: 写 pid 只为排查用；写不进去不影响锁本身。
                // 写 pid 只为排查用；写不进去不影响锁本身。
            }
            return async () => {
                try {
                    await handle.close();
                } catch {
     // degrade: 句柄已经关了 / 关了也就算了。
                    // 句柄已经关了 / 关了也就算了。
                }
                try {
                    await fsImpl.rm(where, { force: true });
                } catch {
     // degrade: 删不掉的话下次按 mtime 当陈旧锁抢占。
                    // 删不掉的话下次按 mtime 当陈旧锁抢占。
                }
            };
        } catch (error) {
            if (error?.code !== 'EEXIST') throw error;
            const state = await lockFileState(where, fsImpl, staleMs);
            if (state === 'gone') {
                // 锁文件确实不在了 → 直接重试 open。
                // ★ 这里**不能 rm**：从 stat 到 rm 之间，另一个进程可能刚拿到锁、
                //   刚建了新锁文件；我们那一下 rm 会把它删掉 → 两个进程同时进临界区
                //   → 读-改-写互相覆盖 → 静默丢账本记录。
                continue;
            }
            if (state === 'stale') {
                // 抢之前再确认一次还是同一个陈旧文件（mtime 没变）——
                // 否则删掉的是别人刚拿到手的活锁（Windows 上 rm 活锁是能成功的）。
                const again = await lockFileState(where, fsImpl, staleMs);
                if (again === 'stale') {
                    try {
                        await fsImpl.rm(where, { force: true });
                    } catch {
     // degrade: 抢不到就下一轮按 EEXIST 继续等。
                        // 抢不到就下一轮按 EEXIST 继续等。
                    }
                }
                continue;
            }
            // 'fresh' / 'unknown' → 别人正拿着（或状态读不到）→ 照旧退避等待，绝不抢。
            const delay = LOCK_RETRY_DELAYS_MS[attempt];
            if (delay === undefined) {
                throw new Error(`拿不到账本跨进程锁（已等约 ${waited}ms，锁文件 ${where}）`);
            }
            await sleep(delay);
            waited += delay;
        }
    }
}

/**
 * 文件端口：stateDir 下的 JSON 文件（`{ [goalId]: entries[] }`）。
 * 这是**退化路径** —— 只有拿不到宿主 storage-domain 时才会用。
 *
 * @param {{file?: string, logger?: any}} [options]
 * @returns {LedgerPort}
 */
export function fileLedgerPort({ file, logger = console } = {}) {
    const target = file ?? path.join(defaultStateDir(), 'ledger.json');
    // ---- ledger read cache: keyed by mtime + size + inode ----
    // Every tool call used to readFile()+JSON.parse() the whole ledger, even when
    // nothing had changed since the previous call. A cache hit costs one stat().
    // Only a SUCCESSFUL read is cached; a failed read drops the cache.
    let cache = null;
    const cacheKeyOf = (st) => st.mtimeMs + ":" + st.size + ":" + (st.ino ?? 0);
    const invalidateCache = () => { cache = null; };
    const readAll = async () => {
        try {
            // cache first: a hit costs one stat() and no JSON.parse.
            const st = await fsp.stat(target);
            const key = cacheKeyOf(st);
            if (cache && cache.key === key) return cache.data;
            const text = await fsp.readFile(target, 'utf8');
            const parsed = JSON.parse(text);
            const data = parsed && typeof parsed === "object" ? parsed : {};
            cache = { key, data };
            return data;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
            invalidateCache();
            // 文件不存在 → 空账本（正常起步，不吵）。
            // 存在但读不出来 / 坏了 → warn 一次（数据可能没读进来，不能静默当空）。
            if (error?.code !== 'ENOENT') {
                logger?.warn?.(
                    `[dsh-goal-contract] 账本文件读不出来（按空账本处理）: ${target} — ${error?.message ?? error}`,
                );
            }
            return {};
        }
    };
    /**
     * **同步**读出整本账本（挂载期的同步预热用）。
     *
     * ★ 为什么同步读是安全的：写入是**原子**的（临时文件 + 同卷 rename），
     *   所以任何时刻读到的都是完整的旧版本或完整的新版本 —— 不存在半截文件。
     *   容错口径与异步那条一致：读不出来 = 空账本 + 一行 warn，**不抛穿 apply**。
     *
     * @returns {Record<string, LedgerEntry[]>}
     */
    const readAllSync = () => {
        try {
            // same cache as readAll (the sync warm-up must not parse again).
            const st = fs.statSync(target);
            const key = cacheKeyOf(st);
            if (cache && cache.key === key) return cache.data;
            const text = fs.readFileSync(target, 'utf8');
            const parsed = JSON.parse(text);
            const data = parsed && typeof parsed === "object" ? parsed : {};
            cache = { key, data };
            return data;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
            invalidateCache();
            if (error?.code !== 'ENOENT') {
                logger?.warn?.(
                    `[dsh-goal-contract] 账本文件读不出来（同步预热按空账本处理）: ${target} — ${error?.message ?? error}`,
                );
            }
            return {};
        }
    };
    /**
     * **只读**的健康标记：账本文件读得到吗？
     *
     * ★ 为什么需要它：「账本读不出来」与「本来就没有欠账」在返回值上长得一样
     *   （都是 count=0），主代理没法区分 —— 于是会对用户说「没有欠账」，
     *   而实际上数据可能丢了。**说「查过了、没有」比报错更危险**。
     *
     * ★ **不改读写行为**：load 仍然「warn + 按空账本」（别的调用方不受影响）。
     *
     * @returns {Promise<'ok'|'missing'|'unreadable'>}
     */
    const readHealth = async () => {
        try {
            const text = await fsp.readFile(target, 'utf8');
            const parsed = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? 'ok' : 'unreadable';
        } catch (error) {
            if (error?.code === 'ENOENT') return 'missing';
            return 'unreadable';
        }
    };
    // ★ 写入必须**串行 + 原子**。
    //
    //   为什么：多个会话并发 append 时，「读-改-写」会交错 —— 两个写各拿一份旧
    //   快照，后写的把先写的覆盖掉（丢记录）；更糟的是 `writeFile` 是「截断 + 写」，
    //   两个写交错时可能写出**半截 JSON**，拼接处正好落在某个 key 的中间时，
    //   文件会变成「A 会话的 key 下挂着 B 会话的条目」——
    //   真机实测就是这样：面板用本会话 id 查，却读到了另一个会话的目标契约。
    //   串行（一条队列）+ 原子写（先写临时文件再 rename，同卷 rename 是原子的）之后，
    //   文件要么是旧版本、要么是新版本，不会有半截或串 key 的中间态。
    let queue = Promise.resolve();
    const enqueue = (task) => {
        const run = queue.then(() => task());
        queue = run.then(() => undefined, () => undefined);
        return run;
    };
    /**
     * 把这本账**原子**写回磁盘（临时文件 + 同卷 rename，带退避重试）。
     *
     * ★ 以前这里「一次 rename 不成就放弃」，Windows 上撞到文件被短暂占用就抛 ——
     *   调用方只看到一句 warn，记录静默消失。现在重试逻辑在 {@link writeJsonAtomic}，
     *   失败**一律抛错**（不许在写失败后返回成功）。
     */
    const writeAll = async (all) => writeJsonAtomic(target, all);
    /** 同目录跨进程锁文件（`<账本>.lock`）：read-modify-write 期间独占。 */
    const lockPath = `${target}.lock`;
    /**
     * 在**跨进程互斥**里跑一段读-改-写。
     *
     * ★ 为什么本进程的 queue 不够：queue 只串行化**本进程**的写。另一个 node 进程
     *   同时 append 时，两边各拿一份旧快照 → 后写的覆盖先写的（丢记录）。
     *   ★ 拿不到锁就**抛错**（绝不降级成无锁写）；finally 一定释放。
     *
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    const withLock = async (task) => {
        const release = await acquireCrossProcessLock(lockPath);
        try {
            return await task();
        } finally {
            await release();
        }
    };
    return {
        kind: 'file',
        readHealth,
        async load(goalId) {
            return enqueue(async () => {
                const all = await readAll();
                return Array.isArray(all[goalId]) ? [...all[goalId]] : [];
            });
        },
        async append(goalId, entry) {
            // ★ 读-改-写必须在**跨进程锁**里做：本进程 queue 管不到别的 node 进程。
            //   锁内失败**原样抛出**（调用方必须知道这条没写进去）。
            return enqueue(() => withLock(async () => {
                const all = await readAll();
                const list = Array.isArray(all[goalId]) ? all[goalId] : [];
                // Do NOT mutate in place: all may be the cached object, and mutating
                // it would corrupt the cache (reads would show unwritten entries).
                const next = { ...all, [goalId]: [...list, entry] };
                await writeAll(next);
                invalidateCache();
            }));
        },
        /**
         * 列出账本文件里所有目标的 id（文件顶层的键）。
         *
         * 走同一条串行队列 —— 与 load/append 共用「读-改-写」的那把锁，
         * 不会读到写了一半的文件。
         *
         * @returns {Promise<string[]>}
         */
        async listGoalIds() {
            return enqueue(async () => Object.keys(await readAll()));
        },
        /**
         * **同步**读出整本账本（挂载期的同步预热用）。
         *
         * 写入是原子的（临时文件 + rename），所以同步读到的永远是完整版本。
         *
         * @returns {Record<string, LedgerEntry[]>}
         */
        snapshotSync() {
            return readAllSync();
        },
    };
}

// ── 分片账本后端（S2a）──────────────────────────────────────────────────────────
//
// ★ 为什么要有它：现在的账本是**一本**大 JSON（`ledger.json`，实测约 17.9 MB /
//   1149 个目标 / 15239 条记录）。`fileLedgerPort.append` 每追加一条都要
//   「读整本 → 改 → 重新序列化整本 → 原子写回」—— 一次几百 KB 到 18 MB 的
//   读写，宿主 CPU 直接被拉满。
//
// ★ 分片账本：**一个目标一个文件**（`<dir>/<encodeGoalId(goalId)>.jsonl`），
//   一行一条记录。append 只往自己那个文件末尾追加一行 —— O(1)，
//   不读整本、不重写别人的记录。
//
// ★ 本单是**纯新增**：不改 `fileLedgerPort` / `domainLedgerPort`，不接线。
//   运行时行为完全不变（`domainLedgerPort` 仍然返回文件账本）。

/**
 * 目标 id → 分片文件名片段。
 *
 * ★ 用 `encodeURIComponent`：它把 `/` `\` `:` `%` 等路径敏感字符全部转义，
 *   所以 goalId 里带斜杠也不会逃出目录（写不到别的目标名下）。
 *
 * @param {string} goalId 目标 id。
 * @returns {string} 文件名片段（不含 `.jsonl` 后缀）。
 */
export function encodeGoalId(goalId) {
    return encodeURIComponent(String(goalId ?? ''));
}

/**
 * 分片文件名片段 → 目标 id（`encodeGoalId` 的逆运算）。
 *
 * ★ 解不出来（文件名不是我们编码出来的）时**原样返回**，绝不抛穿 ——
 *   一个坏文件名不该让整本账本读不出来。
 *
 * @param {string} encoded 文件名片段。
 * @returns {string} 目标 id。
 */
export function decodeGoalId(encoded) {
    const raw = String(encoded ?? '');
    try {
        return decodeURIComponent(raw);
    } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        return raw;
    }
}

/**
 * ★★★ t246：把一段 `.jsonl` 文本解析成记录 —— **坏行跳过、其余照常读出**。
 *
 * ★ 病根（2026-12-12 审计确认）：
 *   以前分片账本里**任何一行** JSON 解析不了 ⇒ 整份按「读不出来」处理（`return []`）
 *   ⇒ 这个目标的**整本历史**（契约 / 里程碑 / accept）读成「不存在」。
 *   而坏行只可能是**一次写崩了留下的半截行**（追加写没有临时文件 + rename）——
 *   为半截行丢掉另外几千行，是**用一行坏的代价换掉整本历史**。
 *
 * ★ 现在的口径（一条路，读取方只决定「怎么报」）：
 *   · 坏行**跳过**，其余记录照常读出；
 *   · 每一条坏行都**点名**（行号 + 原因）交给调用方 —— **不许静默**。
 *
 * @param {unknown} text `.jsonl` 全文。
 * @param {{onBadLine?: (info: {line: number, reason: string}) => void}} [options]
 *        onBadLine = 每遇到一条坏行就调一次（行号从 1 起）。
 * @returns {{entries: any[], badLines: Array<{line: number, reason: string}>}}
 *          entries = 读出来的记录（坏行不在其中）；badLines = 坏行的行号与原因。
 */
export function parseLedgerJsonl(text, { onBadLine = null } = {}) {
    const entries = [];
    const badLines = [];
    const lines = String(text ?? '').split('\n');
    for (let index = 0; index < lines.length; index += 1) {
        const trimmed = lines[index].trim();
        if (!trimmed) continue;
        try {
            entries.push(JSON.parse(trimmed));
        } catch (error) {
            // degrade: 这一行坏了解析不了 ⇒ 跳过它、记下它的行号与原因（其余行照常读出）
            const info = { line: index + 1, reason: String(error?.message ?? error) };
            badLines.push(info);
            if (onBadLine) onBadLine(info);
        }
    }
    return { entries, badLines };
}

/**
 * 坏行的一行告警（**读取的两条路共用同一句** —— 口径只有一处）。
 *
 * ★ 为什么单独抽出来：`load` 与 `snapshotSync` 读的是同一批分片，
 *   坏行的说法必须**逐字一致**（否则同一个坏行在两处日志里长得不一样，没人查得动）。
 *
 * @param {any} logger 日志出口。
 * @param {string} file 分片文件路径。
 * @param {{line: number, reason: string}} info 坏行的行号与原因。
 */
function warnBadLedgerLine(logger, file, info) {
    logger?.warn?.(
        `[dsh-goal-contract] 账本分片有一行解析不了（已跳过这一行，其余记录照常读出）：`
        + `${file} — 第 ${info.line} 行：${info.reason}`,
    );
}

/**
 * ★★★ t246：追加前先确认**上一行写完了**（文件末尾是换行）。
 *
 * ★ 为什么需要（t246 审计确认的根因）：
 *   分片账本的写入是**纯追加**（`appendFile`），没有「临时文件 + rename」⇒
 *   崩在写一半会留下**半截行**（没有行尾换行）。
 *   若不先补一个换行，下一条记录会**粘**在那半截行后面 ⇒ 两条一起变成坏行。
 *   （只读**最后一个字节** ⇒ O(1)；不读整本、不改写别人的记录。）
 *
 * ★ 为什么补换行也用 `appendFile`（而不是直接 `write`）：
 *   追加模式下的每次写都**原子地落在文件末尾** ⇒ 两个进程并发补换行时，
 *   最多多出一个**空行**（解析时按空行跳过），不会出现「半截行 + 别人的记录」被粘在一起。
 *
 * @param {string} file 分片文件路径。
 * @returns {Promise<void>} resolve = 这一格处理完了（读不到末字节时按「不补」继续）。
 */
async function ensureTrailingNewline(file) {
    let handle = null;
    try {
        // ★ 只读**最后一个字节**（不读整本）：'r' 读不到 ⇒ 文件还不存在 ⇒ 没什么可收尾的。
        handle = await fsp.open(file, 'r');
        const stat = await handle.stat();
        if (stat.size === 0) return;
        const buffer = Buffer.alloc(1);
        await handle.read(buffer, 0, 1, stat.size - 1);
        if (buffer[0] === 0x0a) return;
        await handle.close();
        handle = null;
        await fsp.appendFile(file, '\n');
    } catch (error) {
        // degrade: 末字节读不出来 ⇒ 这一格按「不补换行」继续（追加照常，不阻断账本写入）
    } finally {
        try {
            await handle?.close();
        } catch (error) {
            // degrade: 句柄关不掉 ⇒ 这一格按兜底值继续（文件已写完，不影响账本内容）
        }
    }
}

/**
 * 分片账本端口：一个目标一个 `.jsonl` 文件。
 *
 * ★ 与 {@link fileLedgerPort} **六个键一一对应**（`kind` / `readHealth` /
 *   `load` / `append` / `listGoalIds` / `snapshotSync`），调用方可以无缝替换。
 *
 * ★ 与文件端口的关键差别：
 *   - `append` 是 **O(1)**：只往目标自己的分片文件末尾追加一行，
 *     **绝不读整本文件、绝不重写别人的记录**（这正是本后端存在的意义）。
 *   - `append` **不用跨进程锁**：不同目标各写各的文件；同一目标的并发追加
 *     是「往末尾追加一行」，不涉及读-改-写交错。这里只保留**本进程**的
 *     串行队列，保证同一个进程里两次追加不会交错。
 *
 * @param {{dir?: string, logger?: any}} [options] dir=分片目录（缺省用状态目录下的 `ledger`）。
 * @returns {any} 与文件账本同形的账本端口。
 */
export function shardLedgerPort({ dir, logger = console } = {}) {
    const root = dir ?? path.join(defaultStateDir(), 'ledger');
    /**
     * 本进程的串行队列（写法照 `fileLedgerPort`）：追加必须一条一条来。
     */
    let queue = Promise.resolve();
    /**
     * ★★★ T1：**分片读缓存**（文件 → `{key, entries}`）。
     *
     * ★ 为什么需要：一次状态构建会连着读同一个分片**四次**
     *   （ledger.read / ledger.history / ledger.currentRevision / ledger.debts
     *   各自 `port.load` 一次）⇒ 同一本账本被**读盘 + 解析四遍**
     *   （真机读数：5.4MB 分片、4 次 load、127ms 解析时间）。
     *   有了这层缓存，第二次以后**只 stat 一次**（不 readFile、不 JSON.parse）。
     *
     * ★ 缓存键 = `mtimeMs:size:ino`：**外部改动**（别的进程追加、文件被替换）
     *   只要动了这三个里的任意一个 ⇒ key 变了 ⇒ 缓存自动失效（不会读到过期数据）。
     *
     * ★ 写后失效：`append()` 成功后**删掉**这一格的缓存 ——
     *   「读 → 写 → 再读」必须读到刚写进去的那条（append-only 账本最忌讳读后写不一致）。
     *   （key 变了本来也会失效，但删掉更直接：同一毫秒内的两次追加 size 变了、
     *   但 mtime 精度有限，删缓存是唯一可靠的那道保险。）
     *
     * @type {Map<string, {key: string, entries: any[]}>}
     */
    const shardCache = new Map();
    /**
     * 账本整体健在吗？
     *
     * ★ 分片账本的「整体」就是**目录**：目录在 = 账本在；目录不在 = 一条记录都没有。
     *   刻意**不**逐个分片校验内容 —— 那等于把整本账本读一遍，正是本后端要消灭的动作；
     *   某个分片内容坏了由 `load` 单独 warn 出来。
     *
     * @returns {Promise<'ok'|'missing'|'unreadable'>}
     */
    const readHealth = async () => {
        try {
            const st = await fsp.stat(root);
            return st.isDirectory() ? 'ok' : 'unreadable';
        } catch (error) {
            if (error?.code === 'ENOENT') return 'missing';
            return 'unreadable';
        }
    };
    return {
        kind: 'shard',
        readHealth,
        /**
         * 读一个目标的全部记录。
         *
         * 走同一条串行队列 —— 不会读到「正写到一半」的那一行。
         *
         * @param {string} goalId 目标 id。
         * @returns {Promise<any[]>} 记录数组；分片不存在 = 空数组。
         */
        async load(goalId) {
            const run = queue.then(async () => {
                const file = path.join(root, `${encodeGoalId(goalId)}.jsonl`);
                // ★★★ T1：**先 stat** —— 缓存命中与否全靠这三个读数（mtime/size/ino）。
                let stat = null;
                try {
                    stat = await fsp.stat(file);
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
                    if (error?.code === 'ENOENT') {
                        // ★ 分片没了 ⇒ 这一格也不该有缓存（文件没了 = 账本没了）。
                        shardCache.delete(file);
                        return [];
                    }
                    logger?.warn?.(`[dsh-goal-contract] 分片账本读不出来（按空账本处理）：${file} — ${error?.message ?? error}`);
                    return [];
                }
                const key = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
                const cached = shardCache.get(file);
                // ★★ 命中 ⇒ **直接给缓存里的数组**（不 readFile、不 JSON.parse）。
                //   ★ 返回的是**同一个数组引用** —— 调用方只许读、不许改
                //   （本仓所有消费点都是 filter / 拷贝，不改原数组）。
                if (cached && cached.key === key) return cached.entries;
                let text;
                try {
                    text = await fsp.readFile(file, 'utf8');
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
                    if (error?.code === 'ENOENT') return [];
                    logger?.warn?.(`[dsh-goal-contract] 分片账本读不出来（按空账本处理）：${file} — ${error?.message ?? error}`);
                    return [];
                }
                // ★★★ t246：**坏行跳过、其余照常读出**（以前是一行坏 ⇒ 整份读成「不存在」）。
                //   每条坏行都**点名**（行号 + 原因）—— 不许静默丢数据。
                const { entries } = parseLedgerJsonl(text, {
                    onBadLine: (info) => warnBadLedgerLine(logger, file, info),
                });
                // ★★★ T1：解析出来的结果**进缓存**（下一次同一个分片只 stat）。
                shardCache.set(file, { key, entries });
                return entries;
            });
            queue = run.then(() => undefined, () => undefined);
            return run;
        },
        /**
         * 追加一条记录 —— **O(1)**。
         *
         * ★ 只往目标自己的分片文件末尾追加一行。绝不读整本文件、绝不重写别人的记录。
         *
         * @param {string} goalId 目标 id。
         * @param {any} entry 要写入的记录。
         * @returns {Promise<void>} 写完即 resolve。
         */
        async append(goalId, entry) {
            const run = queue.then(async () => {
                await fsp.mkdir(root, { recursive: true });
                const file = path.join(root, `${encodeGoalId(goalId)}.jsonl`);
                // ★★★ t246：写之前先把**上一行收尾**（末尾没有换行就补一个）。
                //   追加写没有「临时文件 + rename」⇒ 崩在写一半会留下半截行；
                //   不收尾的话，下一条记录会粘在那半截行后面 ⇒ **两条一起坏**。
                await ensureTrailingNewline(file);
                await fsp.appendFile(file, JSON.stringify(entry) + '\n');
                // ★★★ T1：**写完立刻丢掉这一格的缓存** ——
                //   「读 → 写 → 再读」必须读到刚写进去的那条（读后写一致）。
                shardCache.delete(file);
            });
            queue = run.then(() => undefined, () => undefined);
            return run;
        },
        /**
         * 列出账本里所有目标的 id（= 分片文件名反解出来的）。
         *
         * ★ **不做缓存**：分片文件随时可能被别人删加，缓存会给出过期的 id 列表。
         *
         * @returns {Promise<string[]>}
         */
        async listGoalIds() {
            let names;
            try {
                names = await fsp.readdir(root);
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空数组（降级）
                if (error?.code === 'ENOENT') return [];
                logger?.warn?.(`[dsh-goal-contract] 分片账本目录读不出来（按空账本处理）：${root} — ${error?.message ?? error}`);
                return [];
            }
            const ids = [];
            for (const name of names) {
                if (!name.endsWith('.jsonl')) continue;
                ids.push(decodeGoalId(name.slice(0, -'.jsonl'.length)));
            }
            return ids;
        },
        /**
         * **同步**读出整本账本（挂载期的同步预热用）。
         *
         * ★ 逐个分片读、逐行 parse，坏行跳过（快照是「尽力而为」的预热，
         *   不该让一个坏分片把整本快照废掉）。
         *
         * @returns {Record<string, any[]>} 目标 id → 记录数组。
         */
        snapshotSync() {
            const out = {};
            let dirents;
            try {
                dirents = fs.readdirSync(root, { withFileTypes: true });
            } catch (error) {
     // degrade: 读不到 ⇒ 这一格退成空对象（降级）
                if (error?.code === 'ENOENT') return {};
                logger?.warn?.(`[dsh-goal-contract] 分片账本目录读不出来（快照按空处理）：${root} — ${error?.message ?? error}`);
                return {};
            }
            for (const dirent of dirents) {
                if (!dirent.isFile() || !dirent.name.endsWith('.jsonl')) continue;
                const file = path.join(root, dirent.name);
                let text;
                try {
                    text = fs.readFileSync(file, 'utf8');
                } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    logger?.warn?.(`[dsh-goal-contract] 分片账本读不出来（快照跳过这一个）：${file} — ${error?.message ?? error}`);
                    continue;
                }
                // ★★★ t246：与 `load` **同一套读法**（坏行跳过、其余照常读出）+ **同一句告警**。
                const { entries } = parseLedgerJsonl(text, {
                    onBadLine: (info) => warnBadLedgerLine(logger, file, info),
                });
                out[decodeGoalId(dirent.name.slice(0, -'.jsonl'.length))] = entries;
            }
            return out;
        },
    };
}

// ── 账本分片保留策略（t99：只保留最近 30 天）────────────────────────────────
//
// ★ 用户拍板：「账本历史只保留最近 30 天」。
//   真机实测：分片目录 3584 个分片 / 119MB，而且**只增不减** ⇒ 必须有清理机制。
//
// ★ 三条硬规矩（写错就会误删用户的东西）：
//   ① **只动分片目录这一层**、**只动 `.jsonl` 普通文件** —— 不递归、不碰子目录、
//      不碰符号链接、不碰 `ledger.json`（那是迁移前的**冻结快照**）、
//      更不碰任何其它状态文件（宿主会话目录之类一律不进来）；
//   ② 删不掉（被占用 / 权限）就**跳过这一个**并继续 —— 不许抛、不许中断其它文件；
//   ③ 删了要**看得见**（一行诊断），不许静默删。
//
// ★ 这一层只管「账本自己的分片」——它是**插件自己的账本**，不是会话数据。
//
// ★ 诊断那一行走**调用方的通道**（index.js 把它接到 `appendBoundedLine`
//   —— 本仓追加型日志的**唯一**写入口）；本文件不自己写盘。

/**
 * 账本分片的默认保留天数（**用户拍板：7 天**）。
 *
 * ★★ t102：这里是**生产默认值** —— `src/index.js` 的启动接线
 *   `runLedgerRetentionOnce(ledgerStateDir, { logger })` **不传 retentionDays**，
 *   所以真机上按的就是这个常量。
 *   ⚠ 改这里的值 = 改「真机上删多少历史」，不是改测试口径。
 *   （上一版写的 30 天没跟上用户的决定；测试当时自己传了参数 ⇒ 默认值错了也全绿。
 *     现在有守卫用例专门钉「**不传参**时就是 7」，不许再只测「传了 7 的时候对」。）
 *
 * @type {number}
 */
export const LEDGER_SHARD_RETENTION_DAYS = 7;

/**
 * 算出「哪些分片该删」（**只读，不删**）。
 *
 * ★ 判据只有一条：**mtime 早于「现在 - 保留天数」**。
 *   `ledger.json` 在**上一层**目录（迁移前的冻结快照）⇒ 它根本不会进候选。
 *
 * @param {string} dir 分片目录（`<stateDir>/ledger`）。
 * @param {{retentionDays?: number, now?: number}} [options] 保留天数（**不传就用生产默认值**
 *   `LEDGER_SHARD_RETENTION_DAYS`，现在是 7 天）/ 当前时刻。
 * @returns {{expired: Array<{file: string, name: string, size: number, mtimeMs: number}>, kept: number, failed: number, dir: string}}
 */
export function ledgerShardRetentionPlan(dir, {
    retentionDays = LEDGER_SHARD_RETENTION_DAYS,
    now = Date.now(),
} = {}) {
    const root = typeof dir === 'string' ? dir.trim() : '';
    const out = { expired: [], kept: 0, failed: 0, dir: root };
    if (root === '') return out;
    const days = Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0
        ? Number(retentionDays)
        : LEDGER_SHARD_RETENTION_DAYS;
    const cutoff = Number(now) - days * 24 * 60 * 60 * 1000;
    let entries = [];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
     // degrade: 目录不在 = 没有分片（正常起步，不吵）。
        // 目录不在 = 没有分片（正常起步，不吵）。
        return out;
    }
    for (const entry of entries) {
        // ★ 只认「这一层的普通文件」+ `.jsonl` 后缀：
        //   子目录（不递归）、符号链接（不跟着删）、其它后缀（ledger.json 之类）一律不碰。
        if (!entry?.isFile?.()) continue;
        const name = String(entry?.name ?? '');
        if (!name.endsWith('.jsonl')) continue;
        const file = path.join(root, name);
        let stat = null;
        try {
            stat = fs.statSync(file);
        } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            stat = null;
        }
        if (stat === null) {
            // 读不到大小/时间的（正被占用等）⇒ 跳过它，但**不中断**其它文件。
            out.failed += 1;
            continue;
        }
        if (Number(stat.mtimeMs) >= cutoff) {
            out.kept += 1;
            continue;
        }
        out.expired.push({
            file,
            name,
            size: Number(stat.size) || 0,
            mtimeMs: Number(stat.mtimeMs) || 0,
        });
    }
    return out;
}

/**
 * 按保留策略清理账本分片（**删不掉的逐个跳过：不抛、不中断**）。
 *
 * ★ 诊断：清理完写一行「保留策略（**实际用的天数**）：清理 N 个 / X 字节 / 保留 M 个」——
 *   **天数跟着实际值走**（不传就用生产默认值；传了就用传的），不许写死。
 *   写进**调用方给的通道**（index.js 接到 `appendBoundedLine` 那条封顶写入口）。
 *   一个都没删、也没删失败时**不写**（免得每次启动都多一行没用的日志）。
 *
 * @param {string} dir 分片目录（`<stateDir>/ledger`）。
 * @param {{retentionDays?: number, now?: number, removeFile?: (file: string) => void, writeDiagnostic?: (line: string) => void, logger?: any}} [options]
 * @returns {{removed: number, removedBytes: number, kept: number, failed: number, dir: string, retentionDays: number}}
 */
export function pruneLedgerShards(dir, {
    retentionDays = LEDGER_SHARD_RETENTION_DAYS,
    now = Date.now(),
    removeFile = (file) => { fs.rmSync(file, { force: true }); },
    writeDiagnostic = null,
    logger = console,
} = {}) {
    const plan = ledgerShardRetentionPlan(dir, { retentionDays, now });
    let removed = 0;
    let removedBytes = 0;
    let failed = plan.failed;
    for (const one of plan.expired) {
        try {
            removeFile(one.file);
            removed += 1;
            removedBytes += one.size;
        } catch (error) {
     // degrade: ★ 删不掉（占用 / 权限）⇒ 跳过**这一个**，继续删别的；不许抛、不许中断。
            // ★ 删不掉（占用 / 权限）⇒ 跳过**这一个**，继续删别的；不许抛、不许中断。
            failed += 1;
            logger?.warn?.(
                `[dsh-goal-contract] 账本分片删不掉（跳过这一个，继续删别的）：${one.file} — ${error?.message ?? error}`,
            );
        }
    }
    const days = Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0
        ? Number(retentionDays)
        : LEDGER_SHARD_RETENTION_DAYS;
    const summary = {
        removed,
        removedBytes,
        kept: plan.kept,
        failed,
        dir: plan.dir,
        retentionDays: days,
    };
    if (removed > 0 || failed > 0) {
        const line = `账本分片保留策略（${days} 天）：清理 ${removed} 个 / ${removedBytes} 字节 / 保留 ${plan.kept} 个`;
        try {
            writeDiagnostic?.(line);
        } catch {
     // degrade: 诊断写失败不影响清理本身。
            // 诊断写失败不影响清理本身。
        }
    }
    return summary;
}

/**
 * 安全地取一个宿主服务。
 *
 * ⚠ 不能直接写 `ctx.storage`：Cordis 4 里按属性取一个**没有声明 inject** 的服务会抛
 *   「cannot get property "storage" without inject」——而本插件不声明 storage 的 inject
 *   （声明了就等于「等一个可能永远不来的服务」，插件会一直挂不起来）。
 *   正确姿势是走 reflect 层：`ctx.reflect.get(name, false)`（strict=false 取不到就返回 undefined）。
 *
 * @param {any} ctx 宿主上下文。
 * @param {string} name 服务名。
 * @returns {any} 服务对象，取不到就是 null。
 */
export function serviceOf(ctx, name) {
    try {
        const reflect = ctx?.reflect;
        if (reflect && typeof reflect.get === 'function') {
            const found = reflect.get(name, false);
            if (found) return found;
        }
    } catch {
     // degrade: 取不到就当宿主没有这个服务（走退化路径）
        // 取不到就当宿主没有这个服务（走退化路径）
    }
    return null;
}

/**
 * 惰性解析一个宿主服务（**每次调用时重新取**，不缓存任何快照）。
 *
 * ★ 为什么需要它（真机实测缺陷 D —— 本插件踩过的最贵的一个坑）：
 *   插件 `apply` 挂载**那一刻**，`goals` / `agents` 服务往往**还没注册** ——
 *   `ctx.reflect.get(name, false)` 那一刻返回 undefined。早期的写法把这个
 *   「一次性快照」直接转成布尔 `available` 存进 native-sync store，于是
 *   `available` **永久**为 false → 面板按钮永远显示「无法同步」→
 *   整个原生目标同步功能等于不可用（而宿主服务目录里 goals 契约其实好好的）。
 *
 *   正确姿势：**只记「怎么取」，每次真要用的时候再取一次**。
 *   本函数就是这条「怎么取」的统一落点：
 *     - `source` 是**函数** → 每次调用它，重新解析（惰性）；
 *     - `source` 是**服务对象** → 直接用（老用法，兼容）；
 *     - 解析抛错 / 返回非对象 → 降级成 null（**绝不抛穿**调用方）。
 *
 * @param {any} source 服务对象，或返回服务对象的函数（惰性解析器）。
 * @returns {any} 服务对象；取不到就是 null。
 */
export function resolveService(source) {
    try {
        const value = typeof source === 'function' ? source() : source;
        if (!value || typeof value !== 'object') return null;
        return value;
    } catch {
     // degrade: 解析器抛错 → 当「宿主没有这个服务」（走退化路径，不抛穿）。
        // 解析器抛错 → 当「宿主没有这个服务」（走退化路径，不抛穿）。
        return null;
    }
}

/**
 * 这个路径是不是一个目录？（不存在 / 读不出来 / 不是目录 ⇒ false，**绝不抛穿**）
 *
 * @param {string} target 路径。
 * @returns {boolean} 是目录就是 true。
 */
function isDirectoryPath(target) {
    try {
        return fs.statSync(target).isDirectory();
    } catch {
     // degrade: 读不到 ⇒ 这一格退成 false（降级）
        return false;
    }
}

/**
 * 随机抽最多 `limit` 个目标 id（Fisher–Yates 洗牌取前 `limit` 个）。
 *
 * @param {string[]} goalIds 候选目标 id。
 * @param {number} limit 最多抽几个。
 * @returns {string[]} 抽出来的目标 id（不足 `limit` 就全给）。
 */
function sampleGoalIds(goalIds, limit) {
    const pool = [...goalIds];
    if (pool.length <= limit) return pool;
    for (let i = 0; i < limit; i += 1) {
        const j = i + Math.floor(Math.random() * (pool.length - i));
        const tmp = pool[i];
        pool[i] = pool[j];
        pool[j] = tmp;
    }
    return pool.slice(0, limit);
}

/**
 * 读一个 `.jsonl` 分片里的全部记录。
 *
 * ★ 解析不了就**抛**：迁移时抛 = 这份分片不可信 = 迁移失败（不许默默当空账本）。
 *   ★ 与运行期的读法**故意不同**（{@link parseLedgerJsonl} 跳过坏行）：
 *     这里读的是**迁移自己刚写出来的**文件 —— 有一行坏 ⇒ 写入坏了 ⇒ 必须中止迁移、
 *     回退文件账本；跳过坏行会把「写坏了」伪装成「迁移成功」。
 *     坏行的**行号与原因**在抛错里点名（不许静默）。
 *
 * @param {string} file 分片文件路径。
 * @returns {any[]} 记录数组。
 */
function readJsonlEntries(file) {
    const text = fs.readFileSync(file, 'utf8');
    const { entries, badLines } = parseLedgerJsonl(text);
    if (badLines.length > 0) {
        const first = badLines[0];
        throw new Error(`迁移后的分片有一行不是合法 JSON（${file} — 第 ${first.line} 行：${first.reason}）`);
    }
    return entries;
}

/**
 * 一次性迁移：把整本 `ledger.json` 拆成分片目录（**一个目标一个 `.jsonl`，一条 entry 一行**）。
 *
 * ★★ 幂等判据**只有一条**：「`<stateDir>/ledger/` 目录在不在」。
 *   - 不写标记文件、不改名 `ledger.json`、**不删原文件** —— 原文件留着当**迁移前的冻结快照**；
 *     ⚠ 但它**不是**回退办法：删掉 `ledger/` 目录后再拉起端口，会用这份旧快照重建分片目录，
 *       迁移后的写入会被旧快照覆盖（丢数据）—— 所以**不要删 `ledger/` 目录**；
 *   - 调用方只在「目录不在、整本 `ledger.json` 在」时才调本函数 ⇒ 天然不会重复迁移。
 *
 * ★★ 写盘顺序是「先写临时目录 → 逐条核对 → 整体改名成 `ledger/`」：
 *   这样「`ledger/` 目录存在」就等于「迁移**完整**成功」。
 *   中途崩了 / 写坏了 ⇒ 只留一个临时目录（下次启动会重试迁移），**绝不会**留半截账本
 *   （半截账本会让下一次启动误判成「已迁移」，那比迁移失败更危险）。
 *
 * ★★ t35（低-7）：**何时不可达 / 何时可删** ——
 *   · **不可达条件**：分片目录 `ledger/` 一旦存在 ⇒ 调用方**根本不会调**这一段
 *     （调用方只在「目录不在、整本 `ledger.json` 在」时才调）⇒ **新机器永远走不到**；
 *   · **何时可删**：等所有还在用单文件账本的机器都迁完（`ledger/` 已建好），
 *     这一段连同单文件读的兼容分支一起删；**老的 `ledger.json` 不要删**（它是冻结快照）。
 *
 * @param {{file: string, dir: string, logger?: any}} options
 *   file=整本账本 JSON 的路径；dir=分片目录（迁移成功后它才第一次出现）。
 * @returns {{goals: number, sampled: number}} 迁移统计（目标数、抽样核对数）。
 * @throws {Error} 任何一步失败都抛（调用方负责回退到文件账本 + warn）。
 */
function migrateLedgerFileToShards({ file, dir, logger }) {
    // ── ① 先把整本账本读出来并**验形状**（读不出 / 形状不对 ⇒ 迁移失败，一个字节都不写）──
    let raw = '';
    try {
        raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
        throw new Error(`读不出账本文件 ${file}：${error?.message ?? error}`);
    }
    let parsed = null;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`账本文件不是合法 JSON（${file}）：${error?.message ?? error}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`账本文件不是「目标 id → 记录数组」的对象（${file}）`);
    }
    /** @type {Map<string, any[]>} 目标 id → 记录数组 */
    const byGoal = new Map();
    for (const [goalId, list] of Object.entries(parsed)) {
        if (!Array.isArray(list)) {
            throw new Error(`账本文件里 ${goalId} 的记录不是数组（${file}）`);
        }
        byGoal.set(goalId, list);
    }

    // ── ② 写进临时目录 → 核对 → 整体改名（此刻 `ledger/` 才第一次出现）──
    const parentDir = path.dirname(dir);
    const tmpPrefix = `.${path.basename(dir)}.migrating-`;
    // ★ 先清掉**上次崩掉留下的孤儿临时目录**（反复崩会越积越多）。
    //   只删同前缀的目录，别的文件一个都不碰；清不掉就跳过
    //   （残留目录不参与判定：只有 `ledger/` 目录本身才算「已迁移」）。
    //   ⚠ 并发跑迁移时可能误删对方的临时目录 ⇒ 对方改名失败 ⇒ 回退文件账本 + warn（不丢数据）。
    let removedOrphans = 0;
    try {
        for (const name of fs.readdirSync(parentDir)) {
            if (!name.startsWith(tmpPrefix)) continue;
            const orphan = path.join(parentDir, name);
            try {
                if (fs.statSync(orphan).isDirectory()) {
                    fs.rmSync(orphan, { recursive: true, force: true });
                    removedOrphans += 1;
                }
            } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */ }
        }
    } catch {/* degrade: 父目录读不出来 ⇒ 没有孤儿可清 */ }
    const tmpDir = path.join(
        parentDir,
        `${tmpPrefix}${process.pid}-${Math.random().toString(36).slice(2, 10)}`,
    );
    try {
        fs.mkdirSync(tmpDir, { recursive: true });
        for (const [goalId, list] of byGoal) {
            // ★ 空数组也写文件（写空文件）：分片端口的 `listGoalIds()` 只认**存在的文件**，
            //   不写就会让「有条目的目标」在迁移后凭空消失（迁移前后目标数必须一致）。
            const text = list.map((entry) => `${JSON.stringify(entry)}\n`).join('');
            fs.writeFileSync(path.join(tmpDir, `${encodeGoalId(goalId)}.jsonl`), text, 'utf8');
        }

        // ── ③ 逐条核对：目标数一致 + 抽样比条目数与内容 ──
        const names = fs.readdirSync(tmpDir).filter((name) => name.endsWith('.jsonl'));
        if (names.length !== byGoal.size) {
            throw new Error(`迁移后分片数对不上（分片 ${names.length} 个，原账本 ${byGoal.size} 个目标）`);
        }
        const sample = sampleGoalIds([...byGoal.keys()], 20);
        for (const goalId of sample) {
            const got = readJsonlEntries(path.join(tmpDir, `${encodeGoalId(goalId)}.jsonl`));
            const want = byGoal.get(goalId);
            if (got.length !== want.length) {
                throw new Error(`迁移后 ${goalId} 的条目数对不上（分片 ${got.length} 条，原 ${want.length} 条）`);
            }
            for (let i = 0; i < want.length; i += 1) {
                if (JSON.stringify(got[i]) !== JSON.stringify(want[i])) {
                    throw new Error(`迁移后 ${goalId} 第 ${i + 1} 条记录与原账本不一致`);
                }
            }
        }

        // ── ④ 核对通过 ⇒ 整体改名（`ledger/` 目录此刻才出现 = 「已迁移」的唯一标记）──
        fs.renameSync(tmpDir, dir);
        return { goals: byGoal.size, sampled: sample.length, removedOrphans };
    } catch (error) {
        // 失败 ⇒ 清理临时目录（**原 `ledger.json` 一个字节都不动**）。
        let cleanupNote = '';
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (cleanupError) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            cleanupNote = `（另外临时目录没清掉，请手工删：${tmpDir}：${cleanupError?.message ?? cleanupError}）`;
        }
        throw new Error(`${error?.message ?? error}${cleanupNote}`);
    }
}

/**
 * 生产端口：优先用宿主的 storage-domain（`ctx.storage.domain`），
 * 拿不到就退化成 stateDir 下的 JSON 文件并 **warn**。
 *
 * 用到的 storage-domain 能力（只依赖它的公开形状，不 import 那个包）：
 *   - `ctx.storage.domain.get(name)` → 已打开的域（没有则是 undefined）；
 *   - 域的 `global`（{ get(), set(value) }）或 `table('entries')`（{ get(key), put(key, value) }）。
 *
 * ⚠ 想让本插件**自己**声明并打开一个域，需要 `defineDomain` + zod schema，
 *   那要 import `@deepseek-ai/dsh-storage-domain`（官方依赖）—— 本仓当前零依赖，
 *   所以这条路径留给后续单按需开启；现在先用「宿主已打开的域」这条路。
 *
 * @param {any} ctx 宿主上下文
 * @param {{stateDir?: string, logger?: any, domainName?: string}} [options]
 * @returns {LedgerPort}
 */
export function domainLedgerPort(ctx, { stateDir, logger = console, domainName = DOMAIN_NAME } = {}) {
    // ⚠ 读 storage 服务的 `.domain` 属性**本身可能抛**。
    //
    // 真机实测（2026-11-04，宿主把本插件的 fiber 判成 failed 的真根因）：
    //   StorageError: storage form 'domain' is not mounted
    //   （这个 profile 只挂了 storage 的其它形态，没挂 domain 形态）
    //
    // 这一句原来在 try/catch 之外 → 异常一路抛穿 apply → 插件 fiber failed →
    // 四个 goal_* 工具全都没进工具表。读不到就当「没有 storage-domain」，
    // 走下面已有的文件账本退化路径（退化时本来就会 warn，不静默丢数据）。
    let facility = null;
    try {
        facility = serviceOf(ctx, 'storage')?.domain ?? null;
    } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
        logger?.warn?.(
            `[dsh-goal-contract] 取 storage 的 domain 形态失败（按「没有 storage-domain」处理）: ${error?.message ?? error}`,
        );
        facility = null;
    }
    let domain = null;
    if (facility && typeof facility.get === 'function') {
        try {
            domain = facility.get(domainName) ?? null;
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(`[dsh-goal-contract] 取 storage-domain 失败：${error?.message ?? error}`);
            domain = null;
        }
    }

    // 路径 A：域的 global 单例（整本账本放一个值里）
    const global = domain?.global ?? null;
    if (global && typeof global.get === 'function' && typeof global.set === 'function') {
        return {
            kind: 'domain-global',
            async load(goalId) {
                const all = global.get() ?? {};
                return Array.isArray(all?.[goalId]) ? [...all[goalId]] : [];
            },
            async append(goalId, entry) {
                const all = global.get() ?? {};
                const list = Array.isArray(all?.[goalId]) ? [...all[goalId]] : [];
                list.push(entry);
                await global.set({ ...all, [goalId]: list });
            },
            /**
             * 列出域里所有目标的 id（global 单例的顶层键）。
             * @returns {Promise<string[]>}
             */
            async listGoalIds() {
                return Object.keys(global.get() ?? {});
            },
            /**
             * **同步**读出整本账本（global 单例的读本来就是同步的）。
             * @returns {Record<string, LedgerEntry[]>}
             */
            snapshotSync() {
                const all = global.get() ?? {};
                return all && typeof all === 'object' ? all : {};
            },
        };
    }

    // 路径 B：域里的表（每个 goal 一条记录）
    const table = typeof domain?.table === 'function' ? safeTable(domain, 'entries') : null;
    if (table && typeof table.get === 'function' && typeof table.put === 'function') {
        return {
            kind: 'domain-table',
            async load(goalId) {
                const record = table.get(goalId);
                return Array.isArray(record?.entries) ? [...record.entries] : [];
            },
            async append(goalId, entry) {
                const record = table.get(goalId);
                const list = Array.isArray(record?.entries) ? [...record.entries] : [];
                list.push(entry);
                await table.put(goalId, { goalId, entries: list });
            },
            /**
             * 表形态**不可枚举**：域的 table 只有 `get(key)` / `put(key, value)`，
             * 没有「列出所有键」的能力 —— 所以这里**显式返回 null**。
             *
             * ★ 返回 null 的意思是「这个端口不支持枚举」，**不是**「账本是空的」，
             *   也不是出错：调用方必须能把它与空数组区分开（空数组 = 真的没有目标）。
             *   绝不抛错 —— 抛错会让「预热」这一步把整个挂载拖垮。
             *
             * @returns {Promise<null>}
             */
            async listGoalIds() {
                return null;
            },
            /**
             * 表形态**同步**枚举同样不支持 → 返回 null（与 listGoalIds 同义）。
             * @returns {null}
             */
            snapshotSync() {
                return null;
            },
        };
    }

    // 路径 C：宿主没有 storage-domain → 退到 stateDir 下的本地账本（**必须 warn**，不让数据悄悄消失）
    //
    // ★★ S2b：这里按「分片优先」选后端，并做**一次性迁移**：
    //   ① `<stateDir>/ledger/` 目录在 ⇒ 已经迁移过（或本来就是分片账本）⇒ 直接用分片端口；
    //   ② 目录不在、但 `<stateDir>/ledger.json` 在 ⇒ 先把整本账本迁成分片，
    //      **全部写成功**才切端口；迁移中途任何一步失败 ⇒ 回退到文件账本（现状不动）+ warn；
    //   ③ 两个都不在 ⇒ 空分片账本（等价新装）。
    //
    // ★★ 幂等判据**只有一条**：「`ledger/` 目录在不在」——
    //   不写标记文件、不改名 `ledger.json`、不删原文件（原文件留着当**迁移前的冻结快照**）。
    //   ⚠ 原文件**不是**回退办法：删掉 `ledger/` 目录后再拉起端口，会用这份旧快照重建分片目录，
    //     迁移后的写入被旧快照覆盖（丢数据）—— 所以**不要删 `ledger/` 目录**。
    const stateRoot = stateDir ? stateDir : defaultStateDir();
    const legacyFile = path.join(stateRoot, 'ledger.json');
    const shardDir = path.join(stateRoot, 'ledger');
    const noDomain = `宿主没有可用的 storage-domain（ctx.storage.domain 不可用或没有已打开的 ${domainName} 域）`;

    // ① 分片目录已经在 ⇒ 幂等命中，**绝不重复迁移**
    if (isDirectoryPath(shardDir)) {
        // ★★ 目录在、但里面**一个 `.jsonl` 都没有**，而旧整本 `ledger.json` 还存在且非空
        //   ⇒ 账本可能被清空过（此时端口会安安静静返回一个空账本 = 静默丢数据）。
        //   **判据不变**（仍是「`ledger/` 目录在不在」）：这里只补一条告警，不改口径、不拿旧文件兜底。
        let shardFileCount = -1;
        try {
            shardFileCount = fs.readdirSync(shardDir).filter((name) => name.endsWith('.jsonl')).length;
        } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  shardFileCount = -1; }
        if (shardFileCount === 0 && fs.existsSync(legacyFile)) {
            let legacyHasEntries = false;
            try {
                const parsedLegacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
                legacyHasEntries = !!parsedLegacy && typeof parsedLegacy === 'object' && !Array.isArray(parsedLegacy)
                    && Object.keys(parsedLegacy).length > 0;
            } catch {/* degrade: 读不到 ⇒ 这一格按兜底值继续（降级） */  legacyHasEntries = true; }   // 旧文件读不出来 ⇒ 也当可疑，一并告警
            if (legacyHasEntries) {
                logger?.warn?.(
                    `[dsh-goal-contract] ⚠ 分片目录为空（${shardDir} 里 0 个 .jsonl），但旧账本文件 ${legacyFile} 仍存在且非空`
                    + `：账本可能被清空过。分片目录仍按「已迁移」处理（不拿旧文件兜底，以免旧快照覆盖现状），请检查账本是否被误删。`,
                );
            }
        }
        logger?.warn?.(
            `[dsh-goal-contract] ${noDomain} → 目标账本走 stateDir 下的分片账本：${shardDir}`,
        );
        return shardLedgerPort({ dir: shardDir, logger });
    }

    // ② 分片目录不在、整本 `ledger.json` 在 ⇒ 一次性迁移（成功才切端口，失败回退）
    if (fs.existsSync(legacyFile)) {
        try {
            const stat = migrateLedgerFileToShards({ file: legacyFile, dir: shardDir, logger });
            logger?.warn?.(
                `[dsh-goal-contract] ${noDomain} → 已把整本账本一次性迁移成分片账本：${legacyFile} → ${shardDir}`
                + `（${stat.goals} 个目标，抽样核对 ${stat.sampled} 个`
                + `${stat.removedOrphans > 0 ? `；另清理了 ${stat.removedOrphans} 个上次崩掉留下的临时目录` : ''}）。`
                + `⚠ 迁移后原 ledger.json 变成**迁移前的冻结快照、不再更新**；**不要删除 ledger/ 目录**`
                + ` —— 一旦删除，下次拉起端口会用这份旧快照重建分片目录，**迁移后的写入会被旧快照覆盖（丢数据）**。`,
            );
            return shardLedgerPort({ dir: shardDir, logger });
        } catch (error) {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
            logger?.warn?.(
                `[dsh-goal-contract] ${noDomain} → 账本迁移成分片失败（回退到 JSON 文件账本，现有数据不动）：${error?.message ?? error}`,
            );
            return fileLedgerPort({ file: legacyFile, logger });
        }
    }

    // ③ 两个都不在 ⇒ 空分片账本（等价新装）
    logger?.warn?.(
        `[dsh-goal-contract] ${noDomain} → 目标账本走 stateDir 下的分片账本（全新空账本）：${shardDir}`,
    );
    return shardLedgerPort({ dir: shardDir, logger });
}

/**
 * 取域里的表，失败返回 null（不抛）。
 * @param {any} domain
 * @param {string} name
 * @returns {any}
 */
function safeTable(domain, name) {
    try {
        return domain.table(name) ?? null;
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
}

/**
 * 建账本（绑定一个端口）。
 *
 * @param {LedgerPort} port 存储端口。
 * @param {{logger?: any}} [options]
 * @returns {{
 *   port: LedgerPort,
 *   append: (entry: LedgerEntry & {goalId?: string}) => Promise<LedgerEntry>,
 *   read: (goalId: string) => Promise<Contract|null>,
 *   history: (goalId: string, limit?: number) => Promise<LedgerEntry[]>,
 *   currentRevision: (goalId: string) => Promise<number>,
 *   lastVisibleAt: (goalId: string) => number,
 *   state: (goalId: string) => Promise<{state: string, at: number|null, reason: string, by: string}>,
 *   contractsSnapshot: () => Promise<Map<string, Contract>|null>,
 *   contractsSnapshotSync: () => Map<string, Contract>|null,
 * }}
 */
export function createLedger(port, { logger = console } = {}) {
    if (!port || typeof port.load !== 'function' || typeof port.append !== 'function') {
        throw new Error('账本端口必须实现 load(goalId) 与 append(goalId, entry)');
    }
    const goalIdOf = (value) => {
        const id = String(value ?? '').trim();
        return id === '' ? DEFAULT_GOAL_ID : id;
    };
    /**
     * ★★★ T1：**可见水位**（goalId → 最近一条「可见」账本条目的 `at`）。
     *
     * ★ 用途：面板「每轮结束要不要刷新」的判据 —— 面板上用户看得见的数据
     *   真的变了才刷新（原来的做法是**每轮都刷**，白刷一堆）。
     *
     * ★ **只在内存里**：不落盘、不做额外 I/O（读一次账本就够了 ——
     *   水位是「写的时候顺手记一下」得到的）。
     * ★ 进程重启后从 0 开始 ⇒ 第一轮 `turn/end` 会刷一次（fail-open：
     *   宁可多刷一次，不许漏刷）。
     *
     * @type {Map<string, number>}
     */
    const visibleAtMap = new Map();
    /**
     * 只留下**属于这个会话**的条目。
     *
     * ★ 为什么要过滤：账本被写串时（并发写的中间态、或者文件被手工改坏），
     *   某个 key 下可能挂着**别的会话**的条目 → 面板就会读到别人的目标
     *   （真机实测：session-a21e74b9 的 key 下出现了 session-b443e1c6 的条目）。
     *   条目带归属标记（goalId）后，这种串数据**当场就能认出来并挡住**。
     *   没有归属标记的旧条目按「存放在哪个 key 下就属于谁」处理（历史数据兼容）。
     *
     * @param {string} goalId 请求的会话 id。
     * @param {any[]} entries 端口读回来的原始条目。
     * @returns {any[]}
     */
    const ownedEntries = (goalId, entries) => entries.filter((entry) => {
        const owner = typeof entry?.goalId === 'string' ? entry.goalId.trim() : '';
        return owner === '' || owner === goalId;
    });
    /**
     * 从一串条目里取出「当前契约」（最后一条 declare/amend 的 `to`）。
     *
     * ★ 同步与异步两条快照路径**共用这一个函数** —— 不另写一套过滤逻辑，
     *   否则两边的口径迟早漂移（跨会话串数据就是这么漂出来的）。
     *
     * @param {string} goalId 归一化后的会话 id。
     * @param {any[]} entries 端口读回来的原始条目。
     * @returns {Contract|null}
     */
    const contractOfEntries = (goalId, entries) => {
        const owned = ownedEntries(goalId, Array.isArray(entries) ? entries : []);
        for (let index = owned.length - 1; index >= 0; index -= 1) {
            const entry = owned[index];
            if (entry?.kind === 'declare' || entry?.kind === 'amend') {
                const contract = entry.to ?? null;
                if (!contract || typeof contract !== 'object') return contract;
                // ★★ v5（0.5.0）：读侧**惰性迁移** —— 老记录（只有 0.4.0 的 acceptance[]）
                //   在内存里变成「里程碑 → 验收条目」；**磁盘上的原文一个字都不改**。
                //   迁移是纯函数且幂等 ⇒ 新记录读出来也逐字相同。
                //   `acceptance` 是**派生投影**（0.4.0 形状），给还没迁移的消费点读。
                const canonical = migrateAcceptanceToMilestones(contract);
                // 运行时 canonical 契约只保留承诺面字段；旧账本原始条目里的历史字段不带出来。
                const milestones = Array.isArray(canonical?.milestones) ? canonical.milestones : [];
                const clean = {
                    objective: String(canonical?.objective ?? ''),
                    allow: Array.isArray(canonical?.allow) ? canonical.allow.map((one) => String(one)) : [],
                    deny: Array.isArray(canonical?.deny) ? canonical.deny.map((one) => String(one)) : [],
                    milestones,
                };
                return { ...clean, acceptance: legacyAcceptanceOf(clean) };
            }
        }
        return null;
    };
    const ledger = {
        port,
        /**
         * 账本健康标记（**只读**）：'ok'（读到了）/ 'missing'（文件不存在）/
         * 'unreadable'（存在但读不出来或损坏）。
         *
         * ★ 端口没提供这个能力 → 按 'ok'（不猜、不乱报警）。
         * @returns {Promise<'ok'|'missing'|'unreadable'>}
         */
        async readHealth() {
            if (typeof port?.readHealth === 'function') {
                try {
                    const value = await port.readHealth();
                    return value === 'missing' || value === 'unreadable' ? value : 'ok';
                } catch {
                    return 'unreadable';
                }
            }
            return 'ok';
        },
        /**
         * ★★★ T1：**可见水位**（同步只读）—— 这个目标最近一条「可见」账本条目的时刻。
         *
         * ★ 用途：投影在 `turn/end` 时拿它当判据 ——
         *   `lastVisibleAt(goalId) > state.visibleAt` ⇒ 面板上看得见的数据真的变了 ⇒ 刷新；
         *   否则 ⇒ **原样返回同一个 state 引用**（零下游开销）。
         *
         * ★ **同步**（不是 Promise）：投影的 `apply` 必须是同步函数。
         * ★ **只读内存**：不落盘、不读盘（写的时候顺手记的）。
         * ★ 没有可见条目 ⇒ 0。
         *
         * @param {string} goalId 目标（会话）id。
         * @returns {number} 最近一条可见条目的时刻（没有 ⇒ 0）。
         */
        lastVisibleAt(goalId) {
            return visibleAtMap.get(goalIdOf(goalId)) ?? 0;
        },
        /**
         * 追加一条记录（只追加；旧条目不动）。
         * @param {LedgerEntry & {goalId?: string}} entry
         * @returns {Promise<LedgerEntry>}
         */
        async append(entry) {
            if (!entry || typeof entry !== 'object') {
                throw new Error('账本条目必须是一个对象');
            }
            if (!isLedgerKind(entry.kind)) {
                throw new Error(
                    `账本条目 kind 必须是 ${LEDGER_ALL_KINDS.join(' / ')}`,
                );
            }
            // ★★ M15（2026-11-09）：**temp-doc 欠账必须带绝对路径**。
            //   临时文档的「可清账」判定全靠这条路径去 filesystem 上核对 ——
            //   路径是相对的，换个 cwd 就会核错文件，账本变成一本假账。
            if (entry.kind === 'owe' && entry?.debt?.check === 'temp-doc') {
                const evidence = String(entry.debt.evidence ?? '').trim();
                if (evidence === '' || !path.isAbsolute(evidence)) {
                    throw new Error(
                        'temp-doc 欠账的证据必须是**绝对路径**（现在拿到的是 '
                        + JSON.stringify(evidence) + '）—— 相对路径在清账核对时会核错文件',
                    );
                }
            }
            // ★★ M5（2026-11-09）：**账本层兜底** —— 证据没通过就绝不许落成「已勾选」。
            //   工具层已经保证「先跑证据、非 0 就拒绝」，这条兜底挡的是另一类事故：
            //   将来谁再写一条 accept 分支（面板 / 别的插件 / 手工脚本）时忘了校验退出码，
            //   账本自己会拒 —— 里程碑的勾选权限不能被一行疏忽买走。
            //
            //   ★ 豁免只有两种，都不是「证据通过」而是别的合法权威：
            //     ① `by: 'user'`（用户当面确认 / 面板手点）—— 权威高于证据；
            //     ② 没有 `exitCode` 字段（老条目形状 / 面板写入）—— 不适用证据口径。
            if (entry.kind === 'accept' && entry?.accept?.checked === true) {
                const exitCode = entry.accept.exitCode;
                const byUser = entry.by === 'user';
                const hasExitCode = typeof exitCode === 'number' && Number.isFinite(exitCode);
                if (!byUser && hasExitCode && exitCode !== 0) {
                    throw new Error(
                        `账本拒绝记录「已完成的里程碑」：证据退出码是 ${exitCode}（非 0），`
                        + '没有通过的证据不许把验收条勾上（M5：证据必须真跑）',
                    );
                }
            }
            // ★★ t22（M7）：**欠账写入前去重**。
            //   同类型 + 归一化内容相同 + 时间窗内 → 不再新增一条，直接把既有那条回报给调用方
            //   （带 `deduped: true` 与 `mergedInto`）。
            //   ★ 只跳过新增，**绝不修改/删除既有条目** —— 账本永远是 append-only。
            if (entry.kind === 'owe') {
                let prior = [];
                try {
                    prior = (await port.load(goalIdOf(entry.goalId))) ?? [];
                } catch {
     // degrade: 读不到 ⇒ 这一格按兜底值继续（降级）
                    prior = [];
                }
                const dup = findDuplicateDebt(
                    prior.filter((item) => item?.kind === 'owe'),
                    {
                        type: entry?.debt?.type,
                        content: entry?.debt?.content,
                        at: Number(entry?.at),
                        source: entry?.debt?.source,
                    },
                    // ★ 2026-11-26（施工单 ①）：把「已终结 / 已豁免的内容」传进去 ——
                    //   否则同一指纹每轮都会重生一条（waive 只是改状态，不留指纹）。
                    { closedContents: collectClosedDebtContents(prior) },
                );
                // ★★ task-145：**「改已有那一条」不许被去重挡掉**（只改来源也要落盘）。
                //   去重判的是「这次要不要**新增**一条」；而规则层补记那条承诺时
                //   （模型先记过 ⇒ 来源从「我记的」升成「机器从你的话里抓到的承诺」）
                //   是**改那一条**—— 内容一模一样时会被判成重复、append 直接 return、
                //   **不写盘** ⇒ 面板上的来源标签永远不变（真机读数：2026-12-06 判据 2 不过）。
                //   ★ 去重机制一个字没削弱：内容 / 来源 / 原话全都一样的重复写入**仍然只留一条**，
                //     跨轮重复记账仍然挡着（见 isDebtRevision 的口径）。
                if (dup && !isDebtRevision(dup, prior, entry)) {
                    return Object.freeze({ ...dup, deduped: true, mergedInto: dup?.debt?.id ?? '' });
                }
            }
            const goalId = goalIdOf(entry.goalId);
            const frozen = freezeEntry(entry, goalId);
            await port.append(goalId, frozen);
            // ★★★ T1：**写成功后**更新可见水位（只有「可见变更」才动它）。
            //   记账类留痕（action / route / capture-sample）**不**动 ——
            //   它们不改变面板上用户看得见的东西。
            //   ★ 条目没带时刻 ⇒ 用现在（`Date.now()`），保证水位单调往前。
            if (isVisibleLedgerKind(frozen.kind)) {
                visibleAtMap.set(goalId, Number(frozen.at) || Date.now());
            }
            // ★★★ t75：round 这类条目没有 revision，原来会打成「#NaN」——看着像序号坏了。
                //   没有 revision 就不打这一段（不动 revision 语义，只改日志文案）。
                const revisionTag = Number.isFinite(Number(frozen.revision)) ? `#${frozen.revision}` : '#-';
                logger?.debug?.(`[dsh-goal-contract] 账本追加 ${goalId} ${revisionTag} ${frozen.kind}`);
            return frozen;
        },
        /**
         * 当前契约：最后一条 declare/amend 的 `to`（没有则 null）。
         * @param {string} goalId
         * @returns {Promise<Contract|null>}
         */
        async read(goalId) {
            const id = goalIdOf(goalId);
            return contractOfEntries(id, await port.load(id));
        },
        /**
         * 全部条目（按时间正序）。limit 只截「最近 N 条」，顺序仍是正序。
         * @param {string} goalId
         * @param {number} [limit]
         * @returns {Promise<LedgerEntry[]>}
         */
        async history(goalId, limit) {
            const id = goalIdOf(goalId);
            const entries = ownedEntries(id, await port.load(id));
            if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
                return entries.slice(-Math.floor(limit));
            }
            return [...entries];
        },
        /**
         * t25（M10）：带**顺序编号**的账本读取（序号 = 追加位置，1 起）。
         *
         * ★ 拉全量再编号：调用方自己决定显示哪几条（过滤 brief/ping、按 limit 截断），
         *   但编号必须由**全量顺序**决定 —— 否则一过滤编号就整体变了。
         * @param {string} goalId
         * @returns {Promise<{ordinal: number, entry: any}[]>}
         */
        async numberedHistory(goalId) {
            const id = goalIdOf(goalId);
            const entries = ownedEntries(id, await port.load(id));
            return numberHistoryEntries(entries);
        },
        /**
         * 当前修订号（没有 declare/amend 时为 0）。
         * @param {string} goalId
         * @returns {Promise<number>}
         */
        async currentRevision(goalId) {            const id = goalIdOf(goalId);
            const entries = ownedEntries(id, await port.load(id));
            for (let index = entries.length - 1; index >= 0; index -= 1) {
                const entry = entries[index];
                if (entry.kind === 'declare' || entry.kind === 'amend') {
                    return Number(entry.revision) || 0;
                }
            }
            return 0;
        },
        /**
         * **当前目标状态**（active / complete / paused）。
         *
         * ★ 口径：账本事件流**归约**（最后一条状态事件说了算）——
         *   历史条目一个字都不改（账本是 append-only，状态是算出来的）。
         * ★ 没有目标（账本里一条都没有）→ 也是 `active`（还没开始 ≠ 已完成）。
         *
         * @param {string} goalId
         * @returns {Promise<{state: string, at: number|null, reason: string, by: string}>}
         */
        async state(goalId) {
            const id = goalIdOf(goalId);
            return reduceGoalState(ownedEntries(id, await port.load(id)));
        },
        /**
         * **这个会话的欠账清单**（归约后的）。
         *
         * ★ 口径与目标状态**同一套**：事件流归约（owe 建、settle 改状态），
         *   历史条目一个字都不改。别的会话的条目由 ownedEntries 挡掉（不串）。
         *
         * @param {string} goalId
         * @returns {Promise<Array<object>>}
         */
        async debts(goalId) {
            const id = goalIdOf(goalId);
            return reduceDebts(ownedEntries(id, await port.load(id)));
        },
        /**
         * 这个目标的**未完结事项（note）**清单（**归约后**）。
         *
         * ★ v5（0.5.0）/ P2-1：note 是 append-only 的事件流（每次 add / settle 追加一条），
         *   当前状态 = 最后一条同 id 的事件说了算（reduceNotes）。
         * ★ **旧账兼容**：0.4.0 的欠账（kind='owe'）**也在这份清单里**（投影成 note）——
         *   老账不迁移、不改写，只是读侧看得见、能 settle（见 tools.js 的 note 工具）。
         *   老欠账的 `type`（promise / owed / loose-end / temp-file）只当**内部 source 标签**。
         *
         * @param {string} goalId
         * @returns {Promise<Array<object>>}
         */
        async notes(goalId) {
            const id = goalIdOf(goalId);
            const owned = ownedEntries(id, await port.load(id));
            // ★ 归约口径只有一份（notes.js 的 notesFromEntries）：老欠账也投影成 note。
            return notesFromEntries(owned, reduceDebts(owned));
        },
        /**
         * **所有会话的欠账清单**（左侧栏那页用）。
         *
         * ★ 端口不支持枚举时（domain-table 形态返回 null）→ 返回**空数组**，
         *   不抛错（调用方据此降级：只显示当前会话的欠账）。
         *
         * @returns {Promise<Array<object>>} 每条带 `sessionId`（它属于哪个会话）。
         */
        async allDebts() {
            const out = [];
            if (typeof port.listGoalIds !== 'function') return out;
            const listed = await port.listGoalIds();
            if (!Array.isArray(listed)) return out;
            for (const rawId of listed) {
                const id = goalIdOf(rawId);
                for (const debt of reduceDebts(ownedEntries(id, await port.load(id)))) {
                    out.push({ sessionId: id, ...debt });
                }
            }
            return out;
        },
        /**
         * **当前所有目标的契约快照**（goalId → 契约）。
         *
         * ★ 这是「启动预热」要用的那一步：宿主重启后，内存里的契约快照是空的，
         *   而守卫是**同步**的 → 第一个写操作会先吃一次「没有契约」的误拦。
         *   挂载时先把账本里已经存在的契约读进内存，守卫才守得住。
         *
         * 口径与 {@link ledger.read} 完全一致（**复用它**，不另写一套过滤逻辑）：
         *   - 每个目标取**最后一条 declare/amend** 的 `to`；
         *   - 别的会话的条目（goalId 不匹配）由 ownedEntries 挡掉，不串；
         *   - 没有契约（null）或**空契约**（四段都空）都不进快照 ——
         *     空契约等于「还没声明」，进了快照反而会让守卫以为「有契约但很空」。
         *
         * 端口不支持枚举时（domain-table 形态返回 null）→ 返回 **null**
         *   （=「这个账本枚举不了」，**不是**「账本里没有契约」），不抛错。
         *   ★ 与同步那条**同一个口径**（见 {@link ledger.contractsSnapshotSync}）。
         *
         * @returns {Promise<Map<string, Contract>|null>} null = 不可枚举（不是「没有契约」）。
         */
        async contractsSnapshot() {
            const snapshot = new Map();
            if (typeof port.listGoalIds !== 'function') return null;
            const ids = await port.listGoalIds();
            // null = 端口明说「不支持枚举」（domain-table 形态）⇒ 与「真的没有」不可区分 ⇒ null。
            if (!Array.isArray(ids)) return null;
            if (ids.length === 0) return snapshot;
            for (const rawId of ids) {
                const id = goalIdOf(rawId);
                const contract = await ledger.read(id);
                if (!contract) continue;
                if (contractIsEmpty(contract)) continue;
                snapshot.set(id, contract);
            }
            return snapshot;
        },
        /**
         * **当前所有目标的契约快照（同步）** —— 挂载期预热走这条。
         *
         * ★ 为什么必须有同步这一条（真机实测缺陷 A）：
         *   插件的 apply 一返回，Cordis 的 fiber 就 inactive —— 之后再 `ctx.inject`
         *   会抛「cannot create effect on inactive context」，于是**四个目标工具与
         *   硬闸全部没注册**（诊断日志里每次源码改动后都成对出现 stage=tools /
         *   stage=guard 的同一条错误）。所以「预热 → 注册」必须整段在**同步执行期**内
         *   做完：预热用同步读，注册用同步 inject，中间不许有 await。
         *
         * 口径与 {@link ledger.contractsSnapshot} 完全一致（**共用** contractOfEntries）：
         *   - 每个目标取**最后一条 declare/amend** 的 `to`；
         *   - 别的会话的条目（goalId 不匹配）由 ownedEntries 挡掉，不串；
         *   - 没有契约（null）或**空契约**（四段都空）都不进快照。
         *
         * ★★★ t31（F1）：**「枚举不了」与「真的没有」必须能分开** ——
         *   端口的 `snapshotSync()` 返回 null（domain-table 形态：域里的表只有 get/put，
         *   列不出所有键）⇒ 这个账本**枚举不了**。以前这里一律返回**空 Map**，
         *   调用方（目标变更闸）分不出「枚举不了」与「账本里确实没有契约」
         *   ⇒ 把它当成「首次 declare」⇒ 放行了一次本该被拒的重复 declare。
         *   现在按**账本已有的约定**（`listGoalIds()` 与 `port.snapshotSync()` 都用 null
         *   表示「这个端口不支持枚举」）返回 **null**；
         *   **空 Map 继续表示「枚举到了，确实没有契约」** —— 两者的区别由调用方必须自己认。
         *   （调用方三处：src/index.js 的 knownSessionIds / 挂载预热 / 目标变更闸。）
         *
         * @returns {Map<string, Contract>|null} null = 这个账本**不可枚举**（不是「没有契约」）。
         */
        contractsSnapshotSync() {
            // 端口压根没有同步枚举能力 ⇒ 与「枚举了但列不出键」同义 ⇒ null。
            if (typeof port.snapshotSync !== 'function') return null;
            const raw = port.snapshotSync();
            // null = 端口明说「不支持枚举」（domain-table 形态）⇒ 与「没有契约」不可区分 ⇒ null。
            if (raw === null || raw === undefined) return null;
            if (typeof raw !== 'object') return null;
            const snapshot = new Map();
            for (const [rawId, entries] of Object.entries(raw)) {
                const id = goalIdOf(rawId);
                const contract = contractOfEntries(id, entries);
                if (!contract) continue;
                if (contractIsEmpty(contract)) continue;
                snapshot.set(id, contract);
            }
            return snapshot;
        },
    };
    return ledger;
}

/**
 * 账本默认状态目录（给 UI / 运维看）。
 * @returns {string}
 */
export function defaultLedgerDir() {
    return defaultStateDir();
}

/**
 * 账本文件的绝对路径（退化端口用；domain 端口下不存在这个文件）。
 * @returns {string}
 */
export function defaultLedgerFile() {
    return path.join(defaultStateDir(), 'ledger.json');
}

/** 读一个 JSON 文件（给测试/运维用；读不到返回 null）。 */
export function readJsonFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
     // degrade: 读不到 ⇒ 这一格退成空值（降级）
        return null;
    }
}


/**
 * t30（M14）：**采集器的五个维度**（契约原文：contract / debt-lifecycle / phase / capture-sample）。
 *
 * ★ 为什么是「投影既有条目」而不是「另存一份内存采集」：
 *   账本是 append-only 的文件，重启后照样读得回来；内存里的采样表重启就没了。
 *   所以采集器 = 对账本条目的**只读投影**，它自己不持有任何状态。
 */
export const COLLECTOR_DIMENSIONS = Object.freeze(['contract', 'debt-lifecycle', 'phase', 'capture-sample']);

/** 每一维由**哪些账本 kind**投影而来（写清楚，免得以后有人以为多了一份数据）。 */
export const COLLECTOR_SOURCES = Object.freeze({
    contract: Object.freeze(['declare', 'amend', 'contract']),
    'debt-lifecycle': Object.freeze(['owe', 'settle', 'debt-lifecycle']),
    phase: Object.freeze(['phase']),
    'capture-sample': Object.freeze(['capture-sample']),
});

/**
 * t30（M14）：把账本条目摊成四维采集结果（**纯函数**，同一份账本 → 同一结果，重启无关）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @returns {{dimension: string, kind: string, from: string, to: string, reason: string, at: number}[]}
 */
export function collectLedgerDimensions(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const out = [];
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        let dimension = '';
        for (const name of COLLECTOR_DIMENSIONS) {
            if (COLLECTOR_SOURCES[name].includes(kind)) { dimension = name; break; }
        }
        if (dimension === '') continue;
        out.push({
            dimension,
            kind,
            from: String(entry.from ?? ''),
            to: typeof entry.to === 'string' ? entry.to : '',
            reason: String(entry.reason ?? ''),
            at: Number(entry.at) || 0,
        });
    }
    return out;
}

/** t30（M14）：四维各自的条数（缺哪维一眼看得见）。 */
export function collectorCoverage(entries) {
    const counts = {};
    for (const dimension of COLLECTOR_DIMENSIONS) counts[dimension] = 0;
    for (const item of collectLedgerDimensions(entries)) counts[item.dimension] += 1;
    return counts;
}
// ★★★ t72：**轮次记录**（一小步：记得住、核得准、清得掉）。
//
//   ★ 为什么要有它：原来的轮次控制拿「工具名:参数哈希」当签名，真实工作时每轮参数都不同，
//     永远命中不了；偶尔参数真重复又被「某轮只调一个工具」挡掉 —— 两个方向都瞎。
//     「同一件事」只存在于**声明的意图**里，工具层推断不出来，所以这里先把意图与结果记下来。
//
//   ★ 唯一真相是 `ROUND_OUTCOMES`：工具参数的 enum、产出侧的统计、核对函数全部由它派生。
export const ROUND_OUTCOMES = Object.freeze(['progressed', 'no-progress', 'blocked', 'failed']);

/** 「一轮」这种账本条目的 kind（唯一真相：这里是唯一写死的地方）。 */
export const LEDGER_ROUND_KINDS = Object.freeze(['round']);

/** 由常量派生的枚举 schema（工具参数直接引用它，不许各处手写数组）。 */
export const ROUND_OUTCOME_SCHEMA = Object.freeze({ type: 'string', enum: [...ROUND_OUTCOMES] });

/** 参与「连续未进展」计数的取值（suspicious 已折算成 no-progress，不在这个集合里）。 */
export const ROUND_STREAK_OUTCOMES = Object.freeze(['no-progress', 'blocked', 'failed']);

/**
 * 把「这一轮调过的工具」折算成证据计数（纯函数，不读文件、不猜）。
 *
 * ★ 口径刻意从严：只认**能留下物证**的动作。
 *   - `write` / `edit` 成功 → 有过文件改动；
 *   - 命令类（pwsh / shell / bash / terminal_send）**退出码 0 且有改动标记**才算「改了东西」；
 *     只是跑通一条只读命令（ls / grep）**不算进展**；
 *   - `goal_*` 的**写**操作（history / debts 这种只读的不算）；
 *   - `newFile: true`（新文件产生）、`testReadingChanged: true`（测试读数变化）由调用方标记。
 *
 * @param {Array<object>} actions 该轮内的 action 条目。
 * @returns {{writes:number,edits:number,commandsOk:number,commandsChanged:number,goalWrites:number,newFiles:number,testReadings:number}}
 */
/**
 * ★★★ v5（0.5.0）/ t59：**写目标账本的工具名**（v5 面）。
 *
 * 只有这三个：`goal` 改契约、`milestone` 动里程碑/验收、`note` 记未完结事项。
 * `ask` **不在里面** —— 它只挂/撤问题，不写目标账本。
 *
 * @type {ReadonlySet<string>}
 */
const GOAL_LEDGER_WRITE_TOOL_NAMES = Object.freeze(new Set(['goal_lifecycle', 'goal_milestone', 'goal_note']));

/**
 * ★★★ v5（0.5.0）/ t59：**只读动作**（同一个工具上的查询动作，不算写）。
 *
 * `goal(status)` / `milestone(list)` / `note(list)` 都是查询 —— 只查不干的轮次
 * 不该被算成「有进展证据」。
 *
 * @type {ReadonlySet<string>}
 */
const GOAL_LEDGER_READ_ONLY_ACTIONS = Object.freeze(new Set(['status', 'list']));

/**
 * ★★★ v5（0.5.0）/ t59：**老的只读查询工具名**（老账本里可能出现）。
 *
 * ★ 只登记 `goal_query` 一个 —— 这是**原判据**（`tool !== 'goal_query'`）就排除的那一个，
 *   行为逐字保留。其余几个老查询名（history / debts / status 那批）本来就被
 *   **仓库自己的 no-legacy-tool-names 守卫**禁止出现在 src 活代码里，这里不再抄一份
 *   （抄了就等于跟那条守卫打架；它们的下线由那条守卫负责，不归这里管）。
 *
 * @type {ReadonlySet<string>}
 */
const LEGACY_READ_ONLY_GOAL_TOOLS = Object.freeze(new Set(['goal_query']));

/**
 * ★★★ v5（0.5.0）/ t59：这次调用算不算「写了目标账本」。
 *
 * @param {string} tool 工具名。
 * @param {string} actionName 动作名（拿不到就是空串）。
 * @returns {boolean}
 */
function isGoalLedgerWriteTool(tool, actionName) {
    const name = String(tool ?? '');
    if (name === '') return false;
    // ① 老的只读查询工具：一律不算写（老账本兼容）。
    if (LEGACY_READ_ONLY_GOAL_TOOLS.has(name)) return false;
    // ② v5 名字：排除同一工具上的只读动作。
    if (GOAL_LEDGER_WRITE_TOOL_NAMES.has(name)) {
        const act = String(actionName ?? '').trim().toLowerCase();
        if (act !== '' && GOAL_LEDGER_READ_ONLY_ACTIONS.has(act)) return false;
        return true;
    }
    // ★★★ t118：`goal_ask` **不是目标账本写入**（它只挂/撤问题）——
    //   必须排在 ③ 前面：③ 的 `startsWith('goal_')` 是给**老名字**兜底的，
    //   而 goal_ask 是**现行名字**却被它兜住 ⇒ 会把「问一句」误算成「写了目标账本」。
    if (name === 'goal_ask') return false;
    // ③ 老名字（goal_lifecycle / goal_contract / goal_item …）：照旧算写。
    return name.startsWith('goal_');
}

export function roundEvidenceFromActions(actions = []) {
    const counts = { writes: 0, edits: 0, commandsOk: 0, commandsChanged: 0, goalWrites: 0, newFiles: 0, testReadings: 0 };
    for (const action of Array.isArray(actions) ? actions : []) {
        if (!action || typeof action !== 'object') continue;
        // ★★★ t75：账本归一化**只保留** `tools` 数组（单数 `tool` 会被丢掉，见 LEDGER_KIND_EXTRA_FIELDS），
        //   所以证据折算要认数组；单数 `tool` 仍兼容（老账本 / 直接调本函数的调用方）。
        const listed = Array.isArray(action.tools) ? action.tools.map((item) => String(item ?? '')) : [];
        const tool = String(action.tool ?? listed[0] ?? '');
        // ★★★ v5（0.5.0）/ t59：动作名（有就用来排除只读动作；没有就按「写」处理）。
        const actionName = String(action.action ?? '');
        const ok = action.ok !== false;
        if (tool === 'write' && ok) counts.writes += 1;
        else if (tool === 'edit' && ok) counts.edits += 1;
        else if ((tool === 'pwsh' || tool === 'shell' || tool === 'bash' || tool === 'terminal_send') && ok) {
            counts.commandsOk += 1;
            if (action.changed === true) counts.commandsChanged += 1;
        }
        // ★★★ v5（0.5.0）/ t59：**目标账本的写入证据要认 v5 名字**。
        //   老判据是 `tool.startsWith('goal_')` —— v5 的四个工具（goal / milestone / note / ask）
        //   **一个都不以 `goal_` 开头** ⇒ goalWrites 恒为 0 ⇒ 「只写目标账本」的轮次
        //   （改契约 / 勾验收 / 记 note）被判成 no-progress（t74 那条「只写账本也算进展」失效）。
        //   ⇒ 现在两边都认：
        //     · v5 名字：goal / milestone / note —— 它们写的是目标账本；
        //       ask 不算（它只挂/撤问题，不写目标账本）；
        //     · 老名字：goal_* 照旧认（老账本要能读回来），但**只读查询**那几个仍然排除。
        //   ★ 只读动作也排除：goal(status) / milestone(list) / note(list) 是查询，不是写。
        //     action 条目里带了 action 就用它判（producer 以后写就自动生效）；
        //     **没带就按「写」处理** —— 不许因为拿不到 action 就把整类写证据吞掉。
        if (ok && isGoalLedgerWriteTool(tool, actionName)) counts.goalWrites += 1;
        if (action.newFile === true) counts.newFiles += 1;
        if (action.testReadingChanged === true) counts.testReadings += 1;
    }
    return counts;
}

/**
 * ★★★ 本单最重要：**核对 outcome 是否属实**（纯函数）。
 *
 * - 模型说 `progressed`，但这一轮**没有任何进展证据** → `suspicious: true`，
 *   并且 `effectiveOutcome = 'no-progress'`（后续计数一律按它算）；
 * - 核对说「有进展」但模型自己写的是 `no-progress` / `blocked` / `failed` → **以模型为准**
 *   （`verdict: 'model-wins'`）——不替模型洗白，也不把它的判断改写成好看的样子；
 * - 其余情况 `consistent`。
 *
 * ⚠ 口径不放宽：证据不足就是证据不足，不许为了「判定好看」把 commandsOk 也算进进展。
 *
 * @param {{declaredOutcome?: string, evidence?: object}} input
 * @returns {{verdict:string, suspicious:boolean, effectiveOutcome:string, evidence:object, note:string}}
 */
export function judgeRoundVerdict({ declaredOutcome, evidence } = {}) {
    const declared = ROUND_OUTCOMES.includes(String(declaredOutcome ?? '')) ? String(declaredOutcome) : 'no-progress';
    const source = evidence && typeof evidence === 'object' ? evidence : {};
    const num = (key) => (Number.isFinite(Number(source[key])) ? Math.max(0, Number(source[key])) : 0);
    const positive = num('writes') + num('edits') + num('commandsChanged') + num('goalWrites')
        + num('newFiles') + num('testReadings');
    const hasProgress = positive > 0;
    const merged = { ...source, positive };
    if (declared === 'progressed' && !hasProgress) {
        return {
            verdict: 'suspicious',
            suspicious: true,
            effectiveOutcome: 'no-progress',
            evidence: merged,
            note: '声称有进展，但这一轮找不到任何进展证据（无成功写入 / 无改动命令 / 无 goal_* 写 / 无新文件 / 无测试读数变化）→ 按 no-progress 计',
        };
    }
    if (declared !== 'progressed' && hasProgress) {
        return {
            verdict: 'model-wins',
            suspicious: false,
            effectiveOutcome: declared,
            evidence: merged,
            note: '核对发现这一轮其实有进展证据，但模型自己写的是「没进展 / 卡住 / 失败」→ 以模型为准（不替模型洗白）',
        };
    }
    return { verdict: 'consistent', suspicious: false, effectiveOutcome: declared, evidence: merged, note: '' };
}

/**
 * 「同一件事连续未进展次数」——从末尾往前数，**effectiveOutcome** 落在
 * `ROUND_STREAK_OUTCOMES` 里的一连串。suspicious 已折算成 no-progress，所以它天然算在内。
 *
 * @param {Array<object>} rounds 时间正序的轮次条目。
 * @returns {{streak:number, intent:string}} `intent` 是这段连续里**最早那条**的意图。
 */
export function roundStreak(rounds = []) {
    const list = Array.isArray(rounds) ? rounds : [];
    let streak = 0;
    let intent = '';
    for (let index = list.length - 1; index >= 0; index -= 1) {
        const round = list[index] ?? {};
        const effective = String(round.effectiveOutcome ?? round.outcome ?? '');
        if (!ROUND_STREAK_OUTCOMES.includes(effective)) break;
        streak += 1;
        intent = String(round.intent ?? '');
    }
    return { streak, intent };
}

/**
 * ★★ 清理：保留最近 N 轮（默认 50），**幂等**（对结果再跑一次不变），
 * 且**绝不清掉仍参与「连续未进展计数」的尾部那几轮** ——
 * 否则清理会把计数悄悄清零，等于把卡住判定废掉。
 *
 * @param {Array<object>} rounds 时间正序的轮次条目。
 * @param {{keep?: number}} [options]
 * @returns {{kept:Array<object>, archived:Array<object>, removed:number, keep:number, protected:number}}
 */
export function pruneRounds(rounds = [], { keep = 50 } = {}) {
    const list = (Array.isArray(rounds) ? rounds : []).filter((round) => round && typeof round === 'object');
    const limit = Number.isFinite(Number(keep)) && Number(keep) >= 0 ? Math.floor(Number(keep)) : 50;
    const tail = roundStreak(list).streak;
    // ★ 幂等的关键：不超上限就原样返回（否则第二次跑会继续从尾部切）。
    if (list.length <= limit) return { kept: list, archived: [], removed: 0, keep: limit, protected: tail };
    const protectedFrom = Math.max(0, list.length - tail);
    // ★★★ t74：这里必须是 **min**，不是 max。
    //   `Math.max(protectedFrom, len - limit)` 在两个都没触底时会取**靠后**的下标，
    //   于是 60 条全有进展、keep=50 时会从下标 60 开始切 → kept = 0 条（t74 的用例抓出来的真 bug）。
    //   语义是：「至少保留 limit 条，且**一定**保住尾部那 tail 条」→ 起点取两者中**更靠前**的那个。
    const keepFrom = Math.min(protectedFrom, list.length - limit);
    return {
        kept: list.slice(keepFrom),
        archived: list.slice(0, keepFrom),
        removed: keepFrom,
        keep: limit,
        protected: tail,
    };
}

/**
 * ★★★ t75：**按 kind 放行的额外字段**（唯一真相）。
 *
 * 背景：归一化的字段清单是写死的，写入端多带的字段读回来就是 undefined ——
 * 「写入成功、内容没了」。t75 实测：round 的 intent/outcome/effectiveOutcome/suspicious/
 * blocker/evidence/verdict 全被丢，而轮次判定完全依赖这些字段。
 *
 * ★ 规则：**只加不减**。表里没有的 kind 得到空数组 → extraFields 为空对象 → 行为逐字节不变。
 * ★ 新增 kind 要额外字段时，在这里登记（并同步它们的校验口径）。
 */
export const LEDGER_KIND_EXTRA_FIELDS = Object.freeze({
    round: Object.freeze(['intent', 'outcome', 'effectiveOutcome', 'suspicious', 'blocker', 'evidence', 'verdict']),
    // ★★★ t76：**进展证据的源头**。轮次判定（roundEvidenceFromActions）要读 action 条目的
    //   tool / ok / changed / newFile / testReadingChanged —— 这些以前一律被归一化丢掉，
    //   于是「这一轮到底做没做事」判不出来，只能退回看粗粒度的 tools 数组。
    //   ★ 注意（t76 实地核对写入端）：index.js 的 rememberAction 目前只写 reason/by/turn/tools，
    //     并不写这五个字段；这里放行是**保证不丢**（缺席就不建字段），等 producer 真写时即生效。
    //   ★★ v5（0.5.0）/ t59：加 `action` —— 轮次证据要区分「写」与「只读动作」
    //     （goal(status) / milestone(list) / note(list) 不算写）。不登记就会被归一化丢掉，
    //     只读动作又会被算成进展证据。
    action: Object.freeze(['tool', 'action', 'ok', 'changed', 'newFile', 'testReadingChanged']),
    // ★ t76：对账闸拦下的现场（index.js 写的是 from/reason；blockedTool/spokeAt 是诊断侧口径）。
    'ack-gate-blocked': Object.freeze(['blockedTool', 'spokeAt']),
    // ★ t76：降级兜底留痕里 reasons 本来就在白名单内，缺的是证据对象。
    'downgrade-pending': Object.freeze(['evidence']),
    // ★★★ t78：ack 变成「可被事后推翻的断言」——记下当场契约指纹与当期 round intent。
    ack: Object.freeze(['contractFingerprint', 'roundIntent', 'stalenessWarned']),
    // ★★ 目标路由闸（goal-route-gate）：一次路由决定的**细节**。
    //   action   —— 选了什么（append / queue / skip）
    //   quote    —— 被处理的那句**用户原话**（逐字；跳过也要留痕 → 可审计）
    //   appendText —— append 时追加到目标末尾的那段文字
    //   hint / near / conf —— 模型当时的抽取结果（为什么挂不上）
    //   reopenText —— reopen 时要重开的那条（「第 N 条」或标题原文）
    //   addText    —— add 时新增的那条里程碑标题
    route: Object.freeze(['action', 'quote', 'appendText', 'hint', 'near', 'conf', 'reopenText', 'addText']),
    // ★★★ task-19：**「冲掉了哪几条」的留痕**（kind='acceptance-replaced'）。
    //   写入端（src/tools.js 的 goal_amend 替换保护）传五样：
    //     lostCount   —— 数字：**打过勾**的条目冲掉了几条
    //     lostTitles  —— 字符串数组：冲掉的那几条的标题
    //     lostItems   —— 对象数组：每条 {index, title}
    //     droppedCount  —— 数字：这次**整段替换**掉了几条（**含一条都没勾过的**）
    //     droppedTitles —— 字符串数组：被整段替换掉的那几条的标题
    //   ★ 以前这三个字段**不在表里** → 落账时全被丢掉（条目记上了、内容是空的）。
    //   ★ lostTitles / lostItems / droppedTitles 是**数组**：冻结逻辑已改成「数组按数组冻结」
    //     （以前一律 `{...value}` 展开 → 数组被摊成带数字键的对象），所以这里登记完
    //     读回来仍是数组。
    'acceptance-replaced': Object.freeze(['lostCount', 'lostTitles', 'lostItems', 'droppedCount', 'droppedTitles', 'voided', 'voidedItems']),
    // ★★★ 0.5.3（第二块）：**完成申请**的载荷（kind='complete-requested'）。
    //   `request` = { status: 'pending' | 'declined', reason, summary, at, by }
    //   —— status='pending' 表示「还在等用户点头」（目标停在这里，自动续跑暂停）；
    //      status='declined' 表示「用户说还没完」（目标继续进行中，自动续跑恢复）。
    //   ★ 不登记就会被归一化丢掉（写入端带了 request 读回来是 undefined —— 本文件 471 行记的同型坑）。
    'complete-requested': Object.freeze(['request']),
});

/** 契约的稳定文本（只取 objective + 验收段，**不含时间戳/修订号/随机量**）。 */
const contractStableText = (contract) => JSON.stringify({
    objective: String(contract?.objective ?? ''),
    // ★★ v5：验收按**规范形状**比 —— 两代形状比的是同一件事；
    //   里程碑增删要能改掉指纹（不然「改了里程碑但指纹没变」→「契约没变」的提醒就漏了），
    //   判据（checks / judge / rubric）改了同样要改掉指纹。
    acceptance: canonicalAcceptanceText(contract),
});

/**
 * ★★★ t78：契约指纹（确定性，16 位十六进制）。
 *
 * 为什么不用 crypto：这里只要「同一契约必得同值、改一个字必不同」，
 * 纯 FNV-1a 双路足够，且零依赖、跨进程稳定（不掺时间/随机量）。
 */
/** ★★★ t81：「同一契约连续 N 次对账没变」的默认阈值（可配：传 threshold 即可）。 */
export const ACK_STALENESS_THRESHOLD = 20;

/**
 * ★★★ t81：数「同一契约指纹已经连续对账多少次没变」。
 *
 * 只数**尾部连续**、且指纹与当前契约相同的 ack；遇到指纹不同的 ack 就停
 * （契约 amend 后指纹变了 → 计数自然从头开始，不需要额外清理）。
 * `warned` 表示这个指纹是否**已经提醒过**（ack 落账时记的 `stalenessWarned`）——用来去重，
 * 否则每轮都提醒一次，用户很快学会无视它。
 *
 * @param {Array<object>} entries 该会话的账本条目。
 * @param {string} fingerprint 当前契约指纹。
 * @returns {{streak: number, warned: boolean}}
 */
export function ackStaleness(entries, fingerprint) {
    const target = String(fingerprint ?? '');
    const acks = (Array.isArray(entries) ? entries : [])
        .filter((entry) => String(entry?.kind ?? '') === 'ack');
    let streak = 0;
    let warned = false;
    for (let i = acks.length - 1; i >= 0; i -= 1) {
        if (String(acks[i]?.contractFingerprint ?? '') !== target) break;
        streak += 1;
        if (acks[i]?.stalenessWarned === true) warned = true;
    }
    return { streak, warned };
}

export function contractFingerprint(contract) {
    const text = contractStableText(contract);
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < text.length; i += 1) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** 明显敷衍的对账理由（只有套话、没有任何具体依据）。 */
const LAZY_ACK_PATTERNS = Object.freeze([
    /^(仍准确|仍然准确|还准确|没问题|没问题了|契约没变|没变化|没变|照旧|如旧|同上|ok|fine|okay)[\s。.!！~～]*$/iu,
    /^(looks?\s+(fine|good|ok|okay)(\s+to\s+me)?|all\s+good|no\s+changes?(\s+(needed|required))?|same\s+as\s+before|unchanged|nothing\s+changed|still\s+(accurate|correct|valid|holds?)|as\s+before|lgtm)[\s。.!！~～]*$/iu,
]);

/**
 * ★★★ t78：判断一条 ack 理由是不是「敷衍」。
 *
 * ★ 只用来**提示**，绝不拦人 —— 用户明确讨厌「看着很凶实际瞎拦」。
 */
export function isLazyAckReason(reason) {
    const text = String(reason ?? '').trim();
    if (text === '') return true;
    if ([...text].length < 6) return true;
    return LAZY_ACK_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * ★★★ t78：ack 指纹轨迹（只读）。
 *
 * 给人一眼看：最近 N 次 ack 的契约指纹**变没变过**、每次 ack 时的 round intent 是什么。
 * 不做任何判定（漂移比对放下一单）。
 */
export function ackFingerprintTrail(entries, limit = 10) {
    const size = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 10;
    const acks = (Array.isArray(entries) ? entries : [])
        .filter((entry) => String(entry?.kind ?? '') === 'ack')
        .slice(-size)
        .map((entry) => ({
            at: Number(entry?.at) || 0,
            revision: Number.isFinite(Number(entry?.revision)) ? Number(entry.revision) : null,
            contractFingerprint: typeof entry?.contractFingerprint === 'string' ? entry.contractFingerprint : '',
            roundIntent: typeof entry?.roundIntent === 'string' ? entry.roundIntent : null,
            reason: String(entry?.reason ?? ''),
        }));
    const fingerprints = [...new Set(acks.map((row) => row.contractFingerprint).filter((item) => item !== ''))];
    return {
        acks,
        distinct: fingerprints.length,
        changed: fingerprints.length > 1,
        fingerprints,
    };
}
