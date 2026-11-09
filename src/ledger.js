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
 * @module dsh-goal-guard/ledger
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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

/**
 * 账本条目的四种类型（**唯一真相**：别处一律从这里派生，别再各写一份）。
 *
 * - `declare` / `amend`：契约变更（占修订号）。
 * - `ack`：一次被允许的探索（不改契约、不占修订号）。
 * - `milestone`：一次进展（**记「干成了什么」**，不改契约、不占修订号）。
 *
 * ★ 为什么「里程碑」也算账本条目：账本以前只记目标变更，用户干了两天
 *   回来看进度，只看到一堆「目标改过几次」——**干了什么没处可查**。
 *   里程碑补的就是这一段：台账从此也是任务日记。
 */
export const LEDGER_KINDS = Object.freeze(['declare', 'amend', 'ack', 'milestone']);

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
 * 账本条目的**验收勾选**类型（`accept`）。
 *
 * ★ 为什么是账本条目、而不是另存一份状态文件：
 *   勾选/取消勾选是**历史**（谁在什么时候勾了哪一条）→ 必须**只追加**，
 *   绝不许改写或删除旧记录（账本是 append-only 的）。
 *   当前勾选态 = **最后一条** accept 记录说了算（见 {@link reduceAcceptanceChecks}）。
 */
export const LEDGER_ACCEPT_KINDS = Object.freeze(['accept']);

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
 * @returns {number} 连续被拒次数。
 */
export function countRejections(entries, index) {
    const wanted = Number(index);
    if (!Number.isFinite(wanted)) return 0;
    const list = Array.isArray(entries) ? entries : [];
    let count = 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const entry = list[i];
        if (!entry || typeof entry !== 'object') continue;
        // 遇到任何非 reject 的记录就断开：说明那之后有人（用户或别的动作）介入过。
        if (entry.kind !== 'reject') break;
        const info = entry.accept;
        if (!info || typeof info !== 'object') break;
        // 别的里程碑的 reject 也算断开（这是「这一条」连试几次）。
        if (Number(info.index) !== wanted) break;
        count += 1;
    }
    return count;
}

/**
 * 归约「验收条件」的勾选态（**append-only**：同一条验收项最后一条记录说了算）。
 *
 * ★ 2026-11-09 修 P0-3a（今晚实测复现两次的 bug：契约一 amend，旧 ✅ 就凭空长回来）：
 *   原来的实现**只按 index 匹配** —— `accept` 记录说「第 1 条已标完成」，
 *   而 amend 把第 1 条的文本换了，它照样算「第 1 条已完成」→ 新条目凭空变 ✅。
 *   今晚 amend 两次，面板从 0 条变 10 条 ✅，全靠这个 bug。
 *   现在**必须文本也一致**才算：`accept.text` 是「标这条时契约里的原文」，
 *   和当前契约对不上 → 说明标的是**上一版契约**的同序号条目，不认。
 *   空 text 也**不认**（老记录无法证明标的是哪一条，宁可漏认不可误认）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {string[]} [acceptance] 当前契约的验收条件原文（按下标对齐）。
 * @returns {Map<number, {checked: boolean, text: string}>} 验收项序号 → 勾选态。
 */
export function reduceAcceptanceChecks(entries, acceptance = null) {
    const current = Array.isArray(acceptance) ? acceptance.map((line) => String(line)) : null;
    const result = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind !== 'accept') continue;
        const info = entry.accept;
        if (!info || typeof info !== 'object') continue;
        const index = Number(info.index);
        if (!Number.isFinite(index) || index < 0) continue;
        const text = typeof info.text === 'string' ? info.text : '';
        // ★ 文本校验：给了当前契约就必须逐字对上；没给（老调用方）保持旧行为。
        if (current !== null) {
            if (text === '') continue;
            if ((current[index] ?? null) !== text) continue;
        }
        result.set(index, { checked: info.checked === true, text });
    }
    return result;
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
 *   - `ack` / `milestone` → **不改状态**（记一笔进展 ≠ 目标变了）。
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
    for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const kind = String(entry.kind ?? '');
        let next = null;
        if (kind === 'declare' || kind === 'amend') next = 'active';
        else if (kind === 'complete') next = 'complete';
        else if (kind === 'pause') next = 'paused';
        if (next === null) continue;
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
    return { state, at, reason, by };
}

/** 修订理由的最短长度（少于这个长度 = 没有理由 = 不算一次修订）。 */
export const REASON_MIN_LENGTH = 8;

/** 没有会话上下文时的兜底 goal id。 */
export const DEFAULT_GOAL_ID = 'default';

/** 契约的四段。 */
export const CONTRACT_FIELDS = Object.freeze(['objective', 'allow', 'deny', 'acceptance']);

/** storage-domain 里的域名（宿主已打开同名域时直接用它）。 */
export const DOMAIN_NAME = 'dsh-goal-board';

/**
 * @typedef {object} Contract
 * @property {string} objective 这次要交付什么。
 * @property {string[]} allow 允许动的东西。
 * @property {string[]} deny 明确不许动的东西。
 * @property {string[]} acceptance 怎么算做对了。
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
 * @returns {Contract}
 */
export function emptyContract() {
    return { objective: '', allow: [], deny: [], acceptance: [] };
}

/**
 * 把任意输入规整成四段契约。
 * 非法类型一律抛错（由调用方转成「可读错误文本」，不写账本）。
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
        if (value === undefined) return [...fallback];
        if (!Array.isArray(value)) throw new Error('契约里的列表字段必须是字符串数组');
        return value.map((item) => String(item));
    };
    return {
        objective,
        allow: listOf(input.allow, source.allow),
        deny: listOf(input.deny, source.deny),
        acceptance: listOf(input.acceptance, source.acceptance),
    };
}

/**
 * 契约是否「什么内容都没有」。
 * @param {Contract|null} contract
 * @returns {boolean}
 */
export function contractIsEmpty(contract) {
    if (!contract) return true;
    if (String(contract.objective ?? '').trim() !== '') return false;
    return CONTRACT_FIELDS
        .filter((field) => field !== 'objective')
        .every((field) => (contract[field]?.length ?? 0) === 0);
}

/**
 * 两个契约的差异（只列真正变了的段）。
 * @param {Contract|null} from
 * @param {Contract|null} to
 * @returns {Record<string, {from: any, to: any}>}
 */
export function diffContracts(from, to) {
    const out = {};
    for (const field of CONTRACT_FIELDS) {
        const before = from?.[field];
        const after = to?.[field];
        if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
        out[field] = { from: before ?? null, to: after ?? null };
    }
    return out;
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
    // ★ `debt`（欠账载荷）：**只出现在欠账事件上**（owe / settle / archive-blocked / brief）。
    //   没有它时**连字段都不建** —— 老条目原样兼容，账本结构其余部分一个字没动。
    //   字段逐个严查：类型不在白名单 → 整条丢掉（宁可少一条，不许造一条假欠账）。
    const debt = normalizeDebtPayload(entry.debt);
    // ★ 验收勾选载荷（kind='accept'）。和 debt 一样**逐项严查**——
    //   白名单外的字段一律不进账本；index 不合法就整条丢掉（宁可少一条，不许造一条假的勾选）。
    const accept = normalizeAcceptPayload(entry.accept);
    return Object.freeze({
        goalId: String(goalId ?? ''),
        revision: Number(entry.revision),
        // ★ 2026-11-06 真机回归：以前这里是 `Number(entry.at)`，调用方没传 at 时会变成 NaN，
        //   JSON 序列化成 null —— 账本里出现「at: null」的条目，按时间排序/按时间过滤全部失效。
        //   现在：没给或给了非法值 → **当场盖时间戳**（append-only 账本自己也要能自证时间）。
        at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : Date.now(),
        kind: entry.kind,
        from: entry.from === undefined ? null : entry.from,
        to: entry.to,
        reason: String(entry.reason ?? ''),
        by: String(entry.by ?? 'model'),
        ...(plain === '' ? {} : { plain }),
        ...(what === '' ? {} : { what }),
        ...(state === '' ? {} : { state }),
        ...(summary === '' ? {} : { summary }),
        ...(approval === null ? {} : { userApproved: approval }),
        ...(missingCard ? { missingCard: true } : {}),
        ...(debt === null ? {} : { debt }),
        ...(accept === null ? {} : { accept }),
        // ★ 2026-11-07：**动作轨迹**的两个字段（只在 kind='action' 上有）。
        //   加它们的时候又踩了本文件 471 行记着的那个坑 —— 字段清单写死，
        //   写入端带了 turn/tools 但这里没分支，读回来就是 undefined。
        //   所以同样是「没有就不建字段」，绝不污染其它 kind。
        ...(Number.isFinite(Number(entry.turn)) ? { turn: Number(entry.turn) } : {}),
        ...(Array.isArray(entry.tools) ? { tools: Object.freeze(entry.tools.map(String)) } : {}),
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
    const index = Number(input.index);
    if (!Number.isFinite(index) || index < 0) return null;
    return Object.freeze({
        index: Math.floor(index),
        checked: input.checked === true,
        text: typeof input.text === 'string' ? input.text : '',
        evidence: typeof input.evidence === 'string' ? input.evidence : '',
        exitCode: Number.isFinite(Number(input.exitCode)) ? Number(input.exitCode) : -1,
    });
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
    return path.join(home, 'storages', 'dsh-goal-guard');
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
    const readAll = async () => {
        try {
            const text = await fsp.readFile(target, 'utf8');
            const parsed = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (error) {
            // 文件不存在 → 空账本（正常起步，不吵）。
            // 存在但读不出来 / 坏了 → warn 一次（数据可能没读进来，不能静默当空）。
            if (error?.code !== 'ENOENT') {
                logger?.warn?.(
                    `[dsh-goal-guard] 账本文件读不出来（按空账本处理）: ${target} — ${error?.message ?? error}`,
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
            const text = fs.readFileSync(target, 'utf8');
            const parsed = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (error) {
            if (error?.code !== 'ENOENT') {
                logger?.warn?.(
                    `[dsh-goal-guard] 账本文件读不出来（同步预热按空账本处理）: ${target} — ${error?.message ?? error}`,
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
    const writeAll = async (all) => {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
        try {
            await fsp.writeFile(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
            await fsp.rename(tmp, target);
        } catch (error) {
            await fsp.rm(tmp, { force: true }).catch(() => {});
            throw error;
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
            return enqueue(async () => {
                const all = await readAll();
                const list = Array.isArray(all[goalId]) ? all[goalId] : [];
                list.push(entry);
                all[goalId] = list;
                await writeAll(all);
            });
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
        // 解析器抛错 → 当「宿主没有这个服务」（走退化路径，不抛穿）。
        return null;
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
        logger?.warn?.(
            `[dsh-goal-guard] 取 storage 的 domain 形态失败（按「没有 storage-domain」处理）: ${error?.message ?? error}`,
        );
        facility = null;
    }
    let domain = null;
    if (facility && typeof facility.get === 'function') {
        try {
            domain = facility.get(domainName) ?? null;
        } catch (error) {
            logger?.warn?.(`[dsh-goal-guard] 取 storage-domain 失败：${error?.message ?? error}`);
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

    // 路径 C：退化到文件 —— **必须 warn**，不让数据悄悄消失
    const file = stateDir
        ? path.join(stateDir, 'ledger.json')
        : path.join(defaultStateDir(), 'ledger.json');
    logger?.warn?.(
        `[dsh-goal-guard] 宿主没有可用的 storage-domain（ctx.storage.domain 不可用或没有已打开的 ${domainName} 域）`
        + ` → 目标账本退化为 stateDir 下的 JSON 文件：${file}`,
    );
    return fileLedgerPort({ file, logger });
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
 *   state: (goalId: string) => Promise<{state: string, at: number|null, reason: string, by: string}>,
 *   contractsSnapshot: () => Promise<Map<string, Contract>>,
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
                return entry.to ?? null;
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
            const goalId = goalIdOf(entry.goalId);
            const frozen = freezeEntry(entry, goalId);
            await port.append(goalId, frozen);
            logger?.debug?.(`[dsh-goal-guard] 账本追加 ${goalId} #${frozen.revision} ${frozen.kind}`);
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
         * 端口不支持枚举时（domain-table 形态返回 null）→ 返回**空 Map**，不抛错。
         *
         * @returns {Promise<Map<string, Contract>>}
         */
        async contractsSnapshot() {
            const snapshot = new Map();
            if (typeof port.listGoalIds !== 'function') return snapshot;
            const ids = await port.listGoalIds();
            if (!Array.isArray(ids) || ids.length === 0) return snapshot;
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
         * 端口不支持同步枚举时（domain-table 形态返回 null）→ 返回**空 Map**，不抛错。
         *
         * @returns {Map<string, Contract>}
         */
        contractsSnapshotSync() {
            const snapshot = new Map();
            if (typeof port.snapshotSync !== 'function') return snapshot;
            const raw = port.snapshotSync();
            if (!raw || typeof raw !== 'object') return snapshot;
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
        return null;
    }
}
