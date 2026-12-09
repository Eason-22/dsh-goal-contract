/**
 * 七个目标工具：goal_contract / goal_item / goal_lifecycle / goal_claim / goal_query / goal_todo / goal_ask。
 *
 * 宿主工具契约（从 `@deepseek-ai/dsh-tools` 的实际实现读出来的规矩）：
 *   - `ctx.tools.register(definition)` 除非 `definition.output` 是
 *     `{ schema, render }` 就会抛错 —— 裸 JSON Schema **不是**输出契约，
 *     工具会在注册时凭空消失（静默失败）。
 *   - 宿主随后跑自己的 `assertSupportedJsonSchema(output.schema)`：
 *     一个节点只能有一个 `type`（type 数组被拒），`required` 只能点名已声明的属性，
 *     支持的关键字只有 type / oneOf / properties / required / additionalProperties /
 *     items / enum / const（外加注解）。
 *   - `parameters` 原样交给模型，输入契约也得手写在这个子集里。
 *
 * 语义（与 ORIGIN.md 的「宪法」一致）：
 *   - goal_lifecycle：声明目标契约；再次调用视为修订并递增 revision。
 *   - goal_amend：修订契约；**reason 必填且 ≥ 8 字**，否则不写账本。
 *   - goal_ack：记一次「允许范围内的探索」；**不改 revision**。
 *   - goal_milestone：记一次进展（**记「干成了什么」**）；**不改契约、不占 revision**。
  - goal_accept：**标记某条验收点完成**——必须带一条宿主亲自执行、退出码为 0 的证据；
    **不改契约、不占 revision**（里程碑完成永远不该让目标文本变化）。
 *   - goal_history：按时间正序读回账本。
 *
 * @module dsh-goal-contract/tools
 */

import fs from 'node:fs';
import nodePath from 'node:path';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
    CONTRACT_FIELDS,
    DEFAULT_GOAL_ID,
    DEBT_KINDS,
    DEBT_SETTLE_ACTIONS,
    DEBT_STATES,
    GOAL_STATES,
    LEDGER_ALL_KINDS,
    // ★★ t30（M14）：采集器四维覆盖（纯投影，不额外写条目）。
    collectorCoverage,
    LEDGER_KINDS,
    LEDGER_STATE_KINDS,
    MAX_ACCEPT_ATTEMPTS,
    REASON_MIN_LENGTH,
    contractIsEmpty,
    countRejections,
    diffContracts,
    emptyContract,
    isDebtState,
    normalizeContract,
    resolveService,
    reduceAcceptanceChecks,
    // ★★ t83：验收「条目 + 里程碑」两层的口径（读侧摊平 / 按里程碑找）。
    acceptanceItems,
    acceptanceTitles,
    findMilestone,
    // ★★ t85（F-3）：契约里「自带 done:true」的里程碑清单（= 无证据的自我宣布完成）。
    //   ★ 从 ledger.js 这个**统一入口**拿（跟上面几个形状助手同一族），别从 rules.js 直连。
    milestonesDeclaredDone,
    reduceAcceptanceState,
    // ★★ #85：目标完成后把「未完结事项（新想法）」摆出来逐项裁决（读侧只取 open 的）。
    reduceGoalQueue,
    // ★★★ B层★★★-1：修订时把旧里程碑的完成态按**稳定 id**迁移到新清单
    //   （真 bug：契约修订前面板 6/6，修订后掉 0/6 —— 修措辞把已挣到的勾全抹了）。
    migrateAcceptanceMilestones,
    contractFingerprint,
    isLazyAckReason,
    ackFingerprintTrail,
    // ★ t81：契约久未变更（同一指纹连续 ack 次数 + 去重标记）。
    ackStaleness,
    ACK_STALENESS_THRESHOLD,
    // ★★ 2026-12-03：二审判出「要人来定」时，写进 pause.reason 的固定标记
    //   （读侧 waitingHumanOf 靠它把「等你拍板」从普通暂停里认出来）。
    WAITING_HUMAN_MARK,
    // ★★★ t29（施工总纲 §15.5）：**正式偏差单**（kind='deviation'）。
    //   · LEDGER_DEVIATION_KINDS —— 账本 kind 白名单里的那一项（schema enum 也从常量派生）；
    //   · DEVIATION_STATUSES —— status 白名单（open / reviewed / closed）；
    //   · normalizeDeviationPayload —— 写入前的逐项严查（reason 为空就整条丢掉）；
    //   · reduceDeviations —— **读侧**：把这个会话提过的偏差单捞出来复审（到期没到期一眼可见）。
    LEDGER_DEVIATION_KINDS,
    DEVIATION_STATUSES,
    normalizeDeviationPayload,
    reduceDeviations,
} from './ledger.js';
// ★★★ t29（施工总纲 §15.4「规格 C」）：**验收预检内核**（纯函数，不读盘、不调模型）。
//   · classifyReject       —— 把一次被拒归到确定的类别，并给三个下一步（带工具与参数提示）；
//   · preflightAcceptance —— 声明 / 修订时检出复合 / 实现细节 / 不可证措辞（**只提示不拦**）。
import { classifyReject, preflightAcceptance } from './accept-precheck.js';
// ★★★ t29：把二审结论整理成「模型照着能走下一步」的一段话（纯函数）。
//   ★ 它**不改** reviewMilestoneEvidence 的返回键集（那边只许「够不够 + 谁审的」），
//     只在这里把「理由可不可执行 / 是不是弃权交人」判出来。
import { executableReviewerReason } from './critic.js';
import {
    DEBT_WAIVE_REASON_MIN,
    anchorSummary,
    debtKindLabel,
    describeDebt,
    makeDebtId,
    normalizeAnchor,
    normalizeDebtInput,
    openDebts,
    // ★★ 异常提醒（「工具可能坏了」）：收尾时提一嘴的那句 —— **它不是欠账**。
    //   · buildAnomalyNote：没有异常提醒时返回**空串**（调用方据此什么都不加）。
    //   · openAnomalies：从整份清单里挑出未清的异常提醒（与 openDebts 同一份口径，互不重叠）。
    buildAnomalyNote,
    openAnomalies,
    // ★★ t39（2026-11-28 真机事故）：产出侧要把「异常提醒」与「欠账」**一分为二** ——
    //   ANOMALY_KIND：异常提醒的类型（**不在** DEBT_KINDS 那四类里）；
    //   isAnomalyDebt：判一条记录是不是异常提醒（读侧已重分类，读出来就知道）。
    ANOMALY_KIND,
    isAnomalyDebt,
    isTempDocPath,
findDuplicateDebt,
closedDebtContentsFromDebts,
    // ★★ M14：把「挂在**已完成**验收里程碑上」的欠账从主清单里摘出去时用的匹配器。
    //   ★ 放 debts.js 而不是 tools.js：debts.js 零依赖（不能 import ledger.js —— 会成环）。
    matchCompletedMilestone,
    // ★ M14：把里程碑挂靠写进账本的**载体**（entry 级 `plain`）——账本载荷白名单会丢掉
    //   直接写在 debt.milestone 上的值（见 debts.js 的 DEBT_MILESTONE_CARRIER 注释）。
    debtMilestoneCarrier,
} from './debts.js';
import {
    COORDINATION_TOOL_NAMES,
    COORDINATION_TOOL_PREFIXES,
    defaultIsDirectory,
    detectWorkspaceRoot,
    foldPathCase,
    isAbsolutePath,
    isCoordinationTool,
    isDegradedRoot,
    normalizePath,
contractDowngradeReasons,
acceptanceRecalcPlan,
reduceWaivedAcceptance,
numberHistoryEntries,
phaseChangeRecord,
phaseOfEntries,
    isDocExemptPath,
    // ★★ 里程碑措辞预检（**只提醒，不拦截**）：模型写里程碑时容易写成代码实现细节，
    //   验收员会判「证据不够」→ 补证两次后锁死 → 改措辞又被目标变更闸拦（要人类发话）
    //   → 用户陷入死循环。声明期就把这件事说清楚，**但绝不因为措辞拒绝声明**。
    milestoneWordingHints,
    // ★★ 目标路由闸（goal-route-gate）：三个动作的白名单 + **闸与出口共用的会话 id 取法**。
    ROUTE_ALL_ACTIONS,
    // ★★★ task-A-6：合并后的对外入口 `goal_contract` 的**六个路由动作**（= 路由闸的出口）。
    //   ★ 定义在 rules.js（那边是判「要不要拦」的地方）—— **同一个数组**，不许两处各写一遍。
    GOAL_CONTRACT_ROUTE_ACTIONS,
    sessionIdFrom,
    // ★★ t15/t16：「正文写了计划就必须同步落里程碑」这条硬要求（**同一个常量，三处共用**）：
    //   工具描述（模型每轮都看得见）+ 路由闸提示词 + pre-step 注入。
    MILESTONE_PLAN_SYNC_REQUIREMENT,
} from './rules.js';
// ★★ 目标路由闸：queue 动作要写一条**形状完全一致**的队列条目
    //   （和 t84 自动路由进队列用的是同一套规整函数 —— 两套形状迟早漂）。
    //   ★ queueStatusAfterRoute：三选一之后队列条目的状态该跟着走（R5）。
    import { makeQueueId, normalizeQueueEntry, QUEUE_STATUSES, queueStatusAfterRoute, reduceAllQueueEntries, reduceQueueEntries, updateQueueEntry } from './queue.js';
    // ★★ #85 补充：收尾时把「后来已经做过了」的那批**另列一区**（只标注，不销账 —— 账本状态一个字都不动）。
    import { annotateDoneIdeas } from './queue-done.js';
// ★★ 目标执行文档的**落盘**（原子写 + 覆盖写；本仓唯一的写入口）。
//   ★ changelog-store.js 不依赖 tools.js（单向依赖，不会成环）。
import { writeExecDoc } from './changelog-store.js';

export { COORDINATION_TOOL_NAMES, COORDINATION_TOOL_PREFIXES, isCoordinationTool };

// ★★★ t72：轮次记录相关（核对是纯函数，工具层只负责「折算证据 + 落账」）。
import {
    ROUND_OUTCOMES,
    ROUND_OUTCOME_SCHEMA,
    judgeRoundVerdict,
    roundEvidenceFromActions,
    roundStreak,
} from './ledger.js';

/** 本插件拥有的模型侧工具名。 */
export const GOAL_TOOL_NAMES = Object.freeze([
    // ★★ t56：合并闸（对账 + 看板 + 登记占用，一次调用）。
    // ★★★ task-A-1：`goal_ack` + `goal_contract_claim` 合并成的**对外唯一入口**。
    //   ★ 本插件**定义**的工具（老名字都还在，老测试照常能调）；
    //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
    'goal_claim',
    // ★★★ t72：一轮一条结构化记录（intent + outcome，供后续按**声明的意图**判定卡住）。
    // ★★ 目标路由闸：挂不上任何验收条的**用户发言**，模型必须三选一
    //   （append 只追加 / queue 排队 / skip 须写理由）。
    // ★★ task-23：**直接销账**的独立入口（不必绕道 goal_route 就能把某条待办销成
    //   done / dropped）。★ 多一个入口 = 模型忘了路由时那条待办不会永远 open。
    // ★★ 只读仪表盘：目标做到哪一步（完成条数 / 百分比 / 里程碑清单）。
    //   ★ 只读：查一次不动账本、不写状态 —— 可以放心反复调。
    // ★★★ task-A-2：`goal_status` + `goal_history` + `goal_debts` 合并成的
    //   **对外唯一查询入口**（`what` 选查什么）。
    //   ★ 老名字都**留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
    //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
    'goal_query',
    // ★★★ task-A-3：`goal_owe` + `goal_settle` + `goal_settle_queue` 合并成的
    //   **对外唯一待办入口**（`action` 选做哪一件：记一笔 / 销一笔 / 销一条待办）。
    //   ★ 老名字**同样留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
    //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
    'goal_todo',
    // ★★★ task-A-4：goal_lifecycle + goal_complete 合并成的**对外唯一生命周期入口**
    //   （action 选做哪一件：declare 定契约 / complete 收尾 / abandon 放弃收尾）。
    //   ★ 老名字**同样留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
    //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
    'goal_lifecycle',
    // ★★★ task-A-5：goal_accept + goal_milestone + goal_round 合并成的
    //   **对外唯一「记一条进展」入口**（action 选做哪一件：accept 勾里程碑 /
    //   milestone 记进展 / round 记一轮）。
    //   ★ 老名字**同样留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
    //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
    'goal_item',
    // ★★★ task-A-6：goal_amend + goal_route 合并成的**对外唯一「改契约 / 归位」入口**
    //   （action 选做哪一件：amend 修订契约 / append|replace|queue|skip|reopen|add 路由）。
    //   ★ 老名字**同样留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
    //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
    'goal_contract',
    // ★★★ T3：把问题挂起来、**不打断**这一轮的提问入口（非阻塞提问）。
    //   ★ 它**不写账本、不发消息、不碰官方提问服务**：只登记「这轮挂了几个问题」，
    //     答案由后面的投影 / 客户端链路接回来。
    'goal_ask',
]);

/**
 * ★★★ **对外可见**的工具名 —— **真机只注册这一份**。
 *
 * ★ 为什么要有两份名单：
 *   `{@link GOAL_TOOL_NAMES}` 是「本插件**定义**了哪些工具」（老名字**已不在**工具定义里 ——
 *   `src/` 下 `name: 'goal_*'` 只剩下面这 7 个；老名字只留在注释里的历史/合并说明
 *   与 `test/` 夹具中）；本名单是「**真机暴露给模型**哪些工具」。
 *   两者分开，`registerGoalTools` 才能只注册对外的那一份 ——
 *   模型看到的工具列表里不再同时出现 `goal_ack` / `goal_contract_claim` / `goal_claim` 三件套。
 *
 * ★ 本轮（task-A-2）的内容 = 在 task-A-1 的 14 个基础上，
 *   **去掉** `goal_history` / `goal_debts` / `goal_status`，
 *   **加上** `goal_query` ⇒ 12 个。
 *   ★ 去掉的三个都**合并进 `goal_query`**（一个入口，`what` 选查什么：
 *     status=进度仪表盘 / history=契约台账 / debts=欠账清单）。
 *
 * ★ 本轮（task-A-3）的内容 = 在 task-A-2 的 12 个基础上，
 *   **去掉** `goal_owe` / `goal_settle` / `goal_settle_queue`，
 *   **加上** `goal_todo` ⇒ 10 个。
 *   ★ 去掉的三个都**合并进 `goal_todo`**（一个入口，`action` 选做哪一件：
 *     owe=记一笔欠账 / settle=销一笔欠账 / settleQueue=销一条待办）。
 *   ★ 注意 `goal_todo` **不是只读**（settle 会写账本）——它**不在**
 *     `src/index.js` 的 `READONLY_TOOL_NAMES` 白名单里（查待办不许被算成「写工具失败」）。
 *
 * ★ 本轮（task-A-6）的内容 = 在 task-A-5 的 7 个基础上，
 *   **去掉** `goal_amend` / `goal_route`，
 *   **加上** `goal_contract` ⇒ **6 个（最终目标）**。
 *   ★ 去掉的两个都**合并进 `goal_contract`**（一个入口，`action` 选做哪一件：
 *     amend=修订契约 / append|replace|queue|skip|reopen|add=把这轮话归位）。
 *   ★ `goal_contract` **不是只读**（它写账本）——它**不在**
 *     `src/index.js` 的 `READONLY_TOOL_NAMES` 白名单里。
 *
 * ★ 老名字**留在定义里**是有意的：几十个测试文件直接调 `goal_status` /
 *   `goal_history` / `goal_debts` / `goal_amend` / `goal_route` 的定义（它们测行为），
 *   定义还在就一个都不许改。
 *
 * @type {readonly string[]}
 */
export const GOAL_TOOL_NAMES_VISIBLE = Object.freeze([
    // ★★★ 合并进 goal_contract：`goal_amend`（修订契约）+ `goal_route`（把这轮话归位）
    //   两个**契约类**动作合成一个入口 —— 老名字不再对外暴露。
    'goal_contract',
    // ★★★ 合并进 goal_item：goal_accept（勾里程碑完成）+ goal_milestone（记一次进展）
    //   + goal_round（记一轮）三个**记进展**动作合成一个入口 —— 老名字不再对外暴露。
    'goal_item',
    // ★★★ 合并进 goal_lifecycle：goal_lifecycle（定契约）+ goal_complete（收尾）
    //   两个**生命周期**动作合成一个入口 —— 老名字不再对外暴露。
    'goal_lifecycle',
    // ★★ 合并进 goal_claim：`goal_ack`（只记对账）与 `goal_contract_claim`
    //   （对账 + 看板 + 登记占用）合并成一个入口 —— 老名字不再对外暴露。
    'goal_claim',
    // ★★★ 合并进 goal_query：`goal_status`（进度仪表盘）/ `goal_history`（契约台账）/
    //   `goal_debts`（欠账清单）三个只读查询合成一个入口 —— 老名字不再对外暴露。
    'goal_query',
    // ★★★ task-A-3：合并进 goal_todo：`goal_owe`（记一笔欠账）/ `goal_settle`（销一笔欠账）/
    //   `goal_settle_queue`（销一条待办）三个**写类**动作合成一个入口 —— 老名字不再对外暴露。
    'goal_todo',
    // ★★★ T3：非阻塞提问（`goal_ask`）—— 模型把问题挂起来、**不等答案**，
    //   用户回来再答（答案由投影 / 客户端链路接回这个会话）。
    'goal_ask',
]);

/**
 * 路径还在吗（**默认实现**；测试可注入）。
 *
 * ★ 只用来核对「临时文件类欠账是不是真的清掉了」——
 *   **只读检查**，本功能**绝不**替用户删东西（删除仍要用户自己确认）。
 *
 * @param {string} target 路径。
 * @returns {boolean}
 */
function defaultPathExists(target) {
    try {
        return fs.existsSync(target);
    } catch {
        return false;
    }
}

/**
 * `goal_owe` 允许的**参数键**（白名单：多一个都拒收）。
 *
 * ★ 为什么模型不能自己指定 `goalId`：目标永远跟会话走
 *   （`goalIdOf(exec)`）—— 它要是以为能传 goalId，就会以为能往别的会话的账本上写。
 *
 * ★★★ t29：正式偏差单**不从这里进**。这三个 action 与它们各自的字段清单都是
 *   **对外契约**（`GOAL_TODO_ACTION_KEYS` 被既有断言逐字钉死：加一个字段就红）。
 *   ⇒ 偏差单改由**验收补证失败时自动登记**（handleAccept 里的 recordDeviationAtLock：
 *     撞到补证上限、且**这次尝试确实失败**之后才登记；后来补证通过就结案 closed），
 *     留痕走专门的事件 kind='deviation' —— 不占欠账清单、不算完成、不占补证次数。
 */
export const OWE_ALLOWED_KEYS = Object.freeze(['type', 'content', 'evidence', 'dueHint', 'check', 'milestone']);

/** `goal_settle` 允许的**参数键**（白名单）。 */
export const SETTLE_ALLOWED_KEYS = Object.freeze(['id', 'how', 'why']);

/**
 * 一条欠账的**摘要**（工具返回值 / 拒绝文案里用）。
 *
 * @param {any} debt 归约后的欠账。
 * @returns {{id: string, type: string, content: string, evidence: string, dueHint: string, status: string}}
 */
export function debtSummary(debt) {
    return {
        id: String(debt?.id ?? ''),
        type: String(debt?.type ?? ''),
        content: String(debt?.content ?? ''),
        evidence: String(debt?.evidence ?? ''),
        dueHint: String(debt?.dueHint ?? ''),
        status: String(debt?.status ?? 'open'),
    };
}

/**
 * 一个严格的对象 schema：不多余属性，`required` 只点名已声明的属性。
 *
 * @param {Record<string, any>} properties
 * @param {string[]} [required]
 * @returns {{type: 'object', properties: Record<string, any>, required: string[], additionalProperties: false}}
 */
function strictObject(properties, required = []) {
    return { type: 'object', properties, required, additionalProperties: false };
}

// ── ★★ 目标执行文档（exec-doc）────────────────────────────────────────────────
//   ★ 用户原话（口径不能偏）：
//     「前者'目标执行文档'负责把最初的沟通细节详细记录下来，并且后续有变化的时候也更新进去，保持是最新的状态」
//     「是不是还可以做成固定格式的二审代码检验，少了这部分就不行」
//   ⇒ **固定五个小节**（标题逐字）：缺任何一节 → **拒绝这次调用**（二审）。
//   ⇒ **不传 execDoc = 完全不参与**：不写、不报错（存量调用一个字都不受影响）。
//   ⇒ 落盘位置：`<插件目录>/data/<目标id>/exec-doc.md`（与调整记录同一个家）。

/** 目标执行文档必须包含的小节（标题**逐字**；这是二审的依据）。 */
export const EXEC_DOC_SECTIONS = Object.freeze([
    '## 背景与目标',
    '## 讨论过的方案',
    '## 最终定案',
    '## 排除项与原因',
    '## 关键约束',
]);

/**
 * 目标执行文档**缺了哪几个小节**（返回缺的小节标题，逐字）。
 *
 * ★ 判定口径：**整行**等于小节标题才算数（`## 关键约束` 独占一行）。
 *   正文里写「见 ## 关键约束」不算 —— 那种写法就是「见对话」，等于当场丢弃细节。
 *
 * @param {string} content 文档正文。
 * @returns {string[]} 缺的小节（按固定顺序）。
 */
export function missingExecDocSections(content) {
    const text = typeof content === 'string' ? content : '';
    const lines = new Set(text.split(/\r?\n/).map((line) => line.trim()));
    return EXEC_DOC_SECTIONS.filter((section) => !lines.has(section));
}

/**
 * 「目标执行文档缺小节」的**拒绝文案**。
 *
 * ★ 必须说清三件事（缺哪几节 / 为什么必须写全 / 可照抄的骨架）——
 *   只说「格式不对」等于把调用方推回去猜，猜不对就会原样再试一次。
 *
 * @param {string[]} missing 缺的小节标题。
 * @returns {string} 人话（能直接读的拒绝原因）。
 */
export function execDocRejectionMessage(missing) {
    const list = (Array.isArray(missing) ? missing : []).filter((s) => typeof s === 'string' && s !== '');
    const named = list.map((section) => `「${section}」`).join('、');
    return '拒绝：目标执行文档缺 ' + list.length + ' 个小节 —— 缺 ' + named
        + '（本次没有写入账本，也没有写文档）。'
        + '\n★ 为什么必须写全：这份文档是**上下文压缩后唯一的细节来源** ——'
        + '压缩一旦发生，对话里的细节会被丢掉；写「见对话」「同上」等于当场丢弃，'
        + '压缩发生后**无法复原**。'
        + '\n★ 可照抄的骨架（五个小节标题**逐字**照抄，内容自己写）：'
        + '\n  ## 背景与目标'
        + '\n  <为什么做这件事、要达成什么>'
        + '\n  ## 讨论过的方案'
        + '\n  <考虑过哪些做法、为什么考虑>'
        + '\n  ## 最终定案'
        + '\n  <最后选了哪个、为什么>'
        + '\n  ## 排除项与原因'
        + '\n  <哪些做法没选、为什么排除>'
        + '\n  ## 关键约束'
        + '\n  <不许碰的东西、必须遵守的条件>';
}

/**
 * 本插件自己的根目录（`.../dsh-goal-contract`）。
 *
 * ★ 目标执行文档落在它下面的 `data/` 里（用户原话：「存放要在插件目录……就属于这个插件的/data」）。
 * ★ 从 `import.meta.url` 推（`src/tools.js` 的上一级就是插件根）——
 *   不靠宿主注入：宿主那边不用多接一处，单测也能直接用。
 */
const PLUGIN_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * `execDoc` 参数的 schema 描述。
 *
 * ★ 放这里（**参数说明**）而不是工具 description 里：工具 description 每轮都进模型上下文，
 *   有 700 码点预算；参数说明不占那个预算，可以把话说全。
 *
 * @type {string}
 */
const EXEC_DOC_PARAM_DESCRIPTION = '目标执行文档正文（可选）：把最初的沟通细节详细记下来。'
    + '★ 必须含这五个小节标题（**逐字**，每条独占一行）：'
    + '## 背景与目标 / ## 讨论过的方案 / ## 最终定案 / ## 排除项与原因 / ## 关键约束。'
    + '缺任何一节 → 这次调用会被拒（这份文档是**上下文压缩后唯一的细节来源**，'
    + '写「见对话」「同上」等于当场丢弃，压缩发生后无法复原）。'
    + '★ 落在 <插件目录>/data/<目标id>/exec-doc.md，**覆盖写**'
    + '（后续有变化的时候再传一次，就保持成最新的状态）。';

// ── ★★ t56：占用看板（进程内登记表）───────────────────────────────────────────
//   ★ 为什么放在 tools.js：工具处理函数在这里，闸在 index.js —— 两边 import 的是
//     **同一个模块实例**，所以这一份 Map 就是两边共享的唯一真相。
const boardClaims = new Map();

/**
 * ★★ t56：登记「本会话已经 claim 过占用」。
 *
 * @param {string} sessionId 会话。
 * @param {string} repo 仓库。
 * @param {string[]} scope 即将动的路径。
 * @param {number} at 时刻。
 * @returns {object} 登记后的条目。
 */
export function registerBoardClaim(sessionId, repo, scope, at = Date.now(), taskId = '') {
    // ★★ t61：登记时把「这条记录属于哪个会话」原样存下来。**父子会话的归一化不在这里做** ——
    //   谱系只有宿主（agents 服务的 `session.header.parentSession`）知道，统一的解析在
    //   `src/index.js` 的看板闸里（沿父链走到根再比）。这里只存叶子 id，不做猜测，
    //   免得两个地方各发明一套归属规则。
    const entry = { sessionId, repo, scope: [...scope], at, taskId: String(taskId ?? '') };
    boardClaims.set(sessionId, entry);
    return entry;
}

/** ★★ t56：某个会话 claim 过没有（看板闸用）。 */
export function hasBoardClaim(sessionId) {
    return boardClaims.has(sessionId);
}

/** ★★ t56：当前全部登记（看板 / 用例 / 面板用）。 */
export function readBoardClaims() {
    return [...boardClaims.values()].map((entry) => ({ ...entry, scope: [...entry.scope] }));
}

/** ★★ t56：清掉一条登记（任务终结 / 会话结束时用）。 */
export function releaseBoardClaim(sessionId) {
    return boardClaims.delete(sessionId);
}

/**
 * ★★ t60：**只给测试用**的清空入口 —— 生产路径绝不要调用它。
 *
 * 为什么需要：`boardClaims` 是**模块级 Map**（生产里这是有意设计：看板要跨会话共享），
 * 于是同一个进程里跑多个测试文件时，前一个文件用例留下的 claim 会让后一个文件的
 * 看板闸把它当成「别人 claim 过」而误拦 —— 表现为「单文件跑全绿、全量跑 3 红」。
 * 用例在每例前后各调一次，隔离就干净了。
 */
export function resetBoardClaims() {
    const cleared = boardClaims.size;
    boardClaims.clear();
    return cleared;
}

/**
 * ★★ t56：`goal_contract_claim` 的输出契约。
 *
 * ★ 本仓踩过「输出 schema 漂移把整个工具打废」的坑：这里逐字段声明，且
 *   `additionalProperties: true`（返回值可能比声明多，宿主校验只认声明的键）。
 */
const BOARD_CLAIM_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            acked: { type: 'boolean' },
            board: {
                type: 'object',
                properties: {
                    occupations: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                sessionId: { type: 'string' },
                                // ★ 契约要求 occupations 带 task（谁在改哪些文件）；拿不到任务 id 时给空串。
                                taskId: { type: 'string' },
                                repo: { type: 'string' },
                                scope: { type: 'array', items: { type: 'string' } },
                                since: { type: 'integer' },
                            },
                        },
                    },
                },
            },
            claimed: {
                type: 'object',
                properties: {
                    repo: { type: 'string' },
                    scope: { type: 'array', items: { type: 'string' } },
                },
            },
        },
        additionalProperties: true,
    },
    // ★★★ t57：**render 的签名是 `(args, value)`，返回值必须是内容数组，不是字符串。**
    //   ★ 曾经这里写成 `(value) => '已对账…'`：只有一个形参（收到的是 args，不是 value）+ 返回字符串，
    //     宿主把它当内容数组并调 `content.some(...)`，真机直接抛 `content.some is not a function`。
    //   ★ 教训：只检查 `{schema, render}` 两个键是否存在**不够**（output-schema-drift 就这样放过了它），
    //     必须按真实调用形状跑一遍并检查返回的是数组 —— 见 `test/render-contract.test.mjs`。
    render: (_args, value) => {
        const counts = Array.isArray(value?.board?.occupations) ? value.board.occupations.length : 0;
        const repo = String(value?.claimed?.repo ?? '');
        const scope = Array.isArray(value?.claimed?.scope) ? value.claimed.scope.join(', ') : '';
        return [{
            type: 'text',
            text: `已对账并登记占用（看板上共 ${counts} 条登记）：${repo} ← ${scope}`,
        }];
    },
};

/**
 * ★★★ task-A-1：`goal_claim` 的输出契约。
 *
 * ★ 为什么顶层是 `additionalProperties: true`（**不是**严格模式）：
 *   这个工具**一个入口两条路** ——
 *   ① 不给 `repo` → 走 `goal_ack` 那条路，返回 `{ok, status, goalId, revision, kind, message}`；
 *   ② 给了 `repo` → 走 `goal_contract_claim` 那条路，返回 `{ok, acked, board, claimed}`。
 *   两种形状的字段**完全不同**，用严格 schema（`additionalProperties: false`）的话
 *   另一条路会当场报「X is not a declared property」而报废（本仓踩过这个坑）。
 *   ⇒ 顶层放开（跟 {@link GOAL_COMPLETE_OUTPUT} 同一个做法），该声明的字段照样声明。
 */
const GOAL_CLAIM_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            // —— ① 对账那条路（`goal_ack` 的形状）——
            ok: { type: 'boolean' },
            status: { type: 'string' },
            revision: { type: 'integer' },
            kind: { type: 'string' },
            message: { type: 'string' },
            // —— ② 合并闸那条路（`goal_contract_claim` 的形状）——
            acked: { type: 'boolean' },
            board: {
                type: 'object',
                properties: {
                    occupations: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                sessionId: { type: 'string' },
                                taskId: { type: 'string' },
                                repo: { type: 'string' },
                                scope: { type: 'array', items: { type: 'string' } },
                                since: { type: 'integer' },
                            },
                        },
                    },
                },
            },
            claimed: {
                type: 'object',
                properties: {
                    repo: { type: 'string' },
                    scope: { type: 'array', items: { type: 'string' } },
                },
            },
        },
        additionalProperties: true,
    },
    // ★★★ render 的签名是 `(args, value)`，返回值必须是**内容数组**（不是字符串）。
    //   两种形状都要能渲染：有 `message` 就念 message（对账那条路）；
    //   没有就念「已对账并登记占用 + 看板上几条」（合并闸那条路）。
    render: (_args, value) => {
        const message = String(value?.message ?? '');
        if (message !== '') return [{ type: 'text', text: message }];
        const counts = Array.isArray(value?.board?.occupations) ? value.board.occupations.length : 0;
        const repo = String(value?.claimed?.repo ?? '');
        const scope = Array.isArray(value?.claimed?.scope) ? value.claimed.scope.join(', ') : '';
        return [{
            type: 'text',
            text: `已对账并登记占用（看板上共 ${counts} 条登记）：${repo} ← ${scope}`,
        }];
    },
};
/**

 * ★★★ T3：`goal_ask` 的输出契约（非阻塞提问）。
 *
 * ★ 为什么顶层是 `additionalProperties: true`（**不是**严格模式）：
 *   这只工具有两条返回路 ——
 *   ① 挂起成功 → `{status:'pending', callId}`；
 *   ② 输入不合规 → `{status:'rejected', error}`。
 *   两条路的字段**不同**，用严格 schema（`additionalProperties: false`）的话
 *   另一条路会当场报「X is not a declared property」而报废
 *   （跟 {@link GOAL_CLAIM_OUTPUT} 同一个理由放开顶层）。
 */
const GOAL_ASK_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            status: { type: 'string', enum: ['pending', 'rejected', 'voided'] },
            callId: { type: 'string' },
            error: { type: 'string' },
            callIds: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: true,
    },
    render: (_args, value) => {
        const status = String(value?.status ?? '');
        if (status === 'rejected') {
            return [{ type: 'text', text: `问题没挂上：${String(value?.error ?? '（原因不明）')}` }];
        }
        if (status === 'voided') {
            const ids = Array.isArray(value?.callIds) ? value.callIds.map((one) => String(one ?? '')) : [];
            return [{ type: 'text', text: `已作废 ${ids.length} 条挂起的问题（调用 id：${ids.join('、')}）` }];
        }
        return [{ type: 'text', text: `问题已挂起（等用户回话；调用 id：${String(value?.callId ?? '')}）` }];
    },
};

/**
 * ★★★ t72：`goal_round` 的输出契约（**严格模式** `additionalProperties: false`）。
 *
 * ★ 为什么严格：宿主拿这份 schema 校验返回值，**没声明的字段会让整个工具在真机直接报废**。
 *   所以每个可能出现的字段都写在这里，并且 handler **只返回这些字段**
 *   （错误路径也不借用别的 helper，免得它顺手带出未声明字段）。
 */
const ROUND_TOOL_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            message: { type: 'string' },
            round: { type: 'integer' },
            intent: { type: 'string' },
            outcome: ROUND_OUTCOME_SCHEMA,
            effectiveOutcome: ROUND_OUTCOME_SCHEMA,
            suspicious: { type: 'boolean' },
            note: { type: 'string' },
            blocker: { type: 'string' },
            streak: { type: 'integer' },
            streakIntent: { type: 'string' },
            evidence: {
                type: 'object',
                properties: {
                    writes: { type: 'integer' },
                    edits: { type: 'integer' },
                    commandsOk: { type: 'integer' },
                    commandsChanged: { type: 'integer' },
                    goalWrites: { type: 'integer' },
                    newFiles: { type: 'integer' },
                    testReadings: { type: 'integer' },
                    positive: { type: 'integer' },
                },
                additionalProperties: false,
            },
        },
        additionalProperties: false,
    },
    render: (_args, value) => {
        if (value?.ok === false) return [{ type: 'text', text: `轮次没记上：${String(value?.message ?? '')}` }];
        const flags = value?.suspicious === true ? '（★ 标为可疑：声称有进展但找不到证据，按没进展计）' : '';
        const streak = Number(value?.streak ?? 0);
        const tail = streak > 0 ? `；同一件事连续未进展 ${streak} 轮（${String(value?.streakIntent ?? '')}）` : '';
        return [{
            type: 'text',
            text: `第 ${Number(value?.round ?? 0)} 轮已记账：${String(value?.intent ?? '')} → ${String(value?.outcome ?? '')}${flags}${tail}`,
        }];
    },
};

/**
 * 验收条件（`acceptance`）的**输入契约**：两种形状都收。
 *
 * ★ 为什么是 `oneOf`：契约的验收从「字符串数组」升级成「验收条目 + 其下里程碑」两层，
 *   而**旧账本 / 老会话**还在用字符串数组 —— 两种都得能声明。
 *   ★ 宿主的 schema 关键字子集里**有 oneOf**（见本文件头部：type / oneOf / properties /
 *     required / additionalProperties / items / enum / const），所以这里写得下。
 */
const ACCEPTANCE_SCHEMA = {
    type: 'array',
    items: {
        oneOf: [
            { type: 'string' },
            {
                type: 'object',
                properties: {
                    title: { type: 'string', description: '这条验收叫什么。' },
                    milestones: {
                        type: 'array',
                        description: '这条验收下面的里程碑（可核对的子步骤，能一条条标完成）。'
                            + '★ 每一条都必须写成**可观察的行为**（用户 / 系统能看到什么变了），'
                            + '并且**能被一条命令直接证明** —— 写实现细节等于把这条里程碑送进死锁。',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', description: '里程碑 id（条目内唯一；不给就自动补 m1、m2…）。' },
                                title: {
                                    type: 'string',
                                    description: '这个里程碑要做什么 —— ★ **必须写成可观察的行为**（用户 / 系统能看到什么变了），'
                                        + '**不是代码实现细节**；'
                                        + '★ **必须能被一条命令直接证明**（测试 / grep / 脚本都行），'
                                        + '且证据要证明「行为」而不是「某个变量等于什么」；'
                                        + '★ 正例：「用户发话后不再注入【契约对账】提示」、'
                                        + '「judgeAckGate 对任何输入都返回 null」；'
                                        + '★ 反例：「ACK_GATE_ENABLED=false」（实现细节，命令证明不了行为）、'
                                        + '「代码里加了一个 if」（不可观察）。'
                                        + '★ 写错了不会拒绝声明，但验收员会判「证据不够」；'
                                        + '补证多次后只会记一条欠账（面板可见），**不会锁死** —— 换一条不同的证据仍可继续。',
                                },
                                evidence: { type: 'string', description: '完成证据（命令原文；可留空，之后用 goal_item（action:"accept"）记）。' },
                                done: { type: 'boolean', description: '是否已完成（一般让 goal_item（action:"accept"）记，不用手写）。' },
                                doneAt: { type: 'integer', description: '完成时刻（epoch 毫秒；一般不用手写）。' },
                            },
                            required: [],
                            additionalProperties: false,
                        },
                    },
                    trigger: {
                        type: 'string',
                        description: '这条验收是用户**哪句话**让你加的（用户原话摘录，可选）。'
                            + '★ 用来回溯「这条验收是从哪句需求来的」；不写完全不影响任何行为。',
                    },
                },
                required: ['title'],
                additionalProperties: false,
            },
        ],
    },
    description: '怎么算做对了（可核对的验收点）。'
        // ★★ 2026-11-26（施工单②）：给一段**可照抄**的模板 ——
        //   模型之前常把对象摊平成一串伪 XML（`<title>…</title>`），账本里就存成了乱码。
        //   ★ 这一段放在 **schema 的 description** 里（不是工具 description）——
        //     工具 description 有 700 码点硬上限（test/tool-descriptions.test.mjs），这里没有。
        + '★★ 可照抄：acceptance: [{title:"验收条", milestones:[{id:"m1", title:"可观察的行为"}]}]'
        + '（老写法 acceptance: ["一句话验收"] 照旧能用）'
        + '两种写法都行：① 一句话一条；② {title, milestones:[{id,title}]} ——'
        + '每个里程碑能单独标完成（goal_item 带 action:"accept" + milestone），收尾时没做完会被挡下来。'
        + '★ 里程碑要写成**可观察的行为**、且**能被一条命令直接证明**：'
        + '验收员只认「证据能证明这一条行为」，写成代码实现细节会被判「证据不够」，'
        + '补证多次只会记一条欠账、不会锁死（换一条不同的证据仍可继续）。'
        + '★ 每条验收还可以带一个**可选的 trigger**（用户原话摘录）：写上它，将来就能回溯「这条验收是用户哪句话让你加的」；不写完全不影响任何行为。',
};

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t14（task-14）：**替换不许悄悄冲掉已打勾的条目**
//   —— 判据函数 + 两块拒绝文案（纯函数层，可被用例直接钉住）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 一个验收条目的标题（两种形状都吃：老式字符串 / {title, milestones}）。
 *
 * @param {any} entry 验收条目。
 * @returns {string} 标题；认不出来就是空串。
 */
function acceptanceEntryTitle(entry) {
    if (typeof entry === 'string') return entry;
    if (!entry || typeof entry !== 'object') return '';
    return typeof entry.title === 'string' ? entry.title : '';
}

/**
 * 这个验收条目「已经打过勾」吗？
 *
 * ★ 两层形状都算（契约里的 done 常年写在**里程碑**上，不是条目上）：
 *   · 条目自己带 `done: true`（扁平形状）；
 *   · 条目下面**有**里程碑带 `done: true`（两层形状）。
 *
 * ★ 老式字符串条目没有 done → 永远算「没打勾」→ 删掉它不拦（删没做完的东西不心疼）。
 *
 * @param {any} entry 验收条目。
 * @returns {boolean}
 */
function acceptanceEntryIsDone(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if (entry.done === true) return true;
    const list = Array.isArray(entry.milestones) ? entry.milestones : [];
    return list.some((one) => one && typeof one === 'object' && !Array.isArray(one) && one.done === true);
}

/**
 * 从**账本**里推「哪些验收条目已经打过勾」。
 *
 * ★★ 为什么不能只看契约（2026-11-29 验收员实测出来的真 bug）：
 *   `goal_accept` **只往账本写一条 `kind:'accept'` 的记录**，契约里的
 *   `milestones[].done` 一个字都不改 —— 真实链路里它**永远是 false**。
 *   所以「按契约的 done 判已勾」⇒ 丢掉的清单恒为空 ⇒ 这道闸**从来没拦住过任何东西**
 *   （实测：勾过一条 → 整段替换验收清单 → goal_amend 返回 ok=true，只留一句警告）。
 *
 * ★ 判据直接复用**账本归约** {@link reduceAcceptanceState}（与面板同一把尺，不另造一套）：
 *   · 身份是**标题**（账本里 `accept.text` = 标它那一刻契约里的原文）；
 *   · 最后一条记录说了算（先勾后取消 → 取消赢）；
 *   · 条目本身被勾上 → 它下面的里程碑全算完成；
 *   · 里程碑的**身份是 id**（`accept.milestone`）—— 旧 ✅ 不跟到换了 id 的新里程碑上。
 *
 * ★ 输出是**标题集合**：契约里的验收条目就是按标题配对的（同一把尺）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {any} acceptance 当前契约的 acceptance（**匹配基准**：标题是身份）。
 * @returns {Set<string>} 打过勾的验收条目标题（原文 + trim 后的，两种都收）。
 */
export function acceptedTitlesFromLedger(entries = [], acceptance = null) {
    const out = new Set();
    let state = null;
    try {
        state = reduceAcceptanceState(entries, acceptance);
    } catch {
        // ★ 账本读坏了 / 形状怪 → 按「没勾过」处理（不拦这次修订，绝不因为读侧炸了就搞挂修订）。
        return out;
    }
    for (const item of Array.isArray(state?.items) ? state.items : []) {
        const title = typeof item?.title === 'string' ? item.title : '';
        if (title === '') continue;
        const milestones = Array.isArray(item.milestones) ? item.milestones : [];
        // 条目本身被勾上，**或**它下面有任何一个里程碑被勾上 → 这条算「打过勾」。
        const checked = item.checked === true
            || milestones.some((one) => one && one.checked === true);
        if (!checked) continue;
        out.add(title);
        const trimmed = title.trim();
        if (trimmed !== '' && trimmed !== title) out.add(trimmed);
    }
    return out;
}

/**
 * 旧条目的里程碑有没有被「带到」新清单里（**进度还在 ⇒ 不算丢**）。
 *
 * ★★ 为什么需要这条豁免（2026-11-29 task-18 实测出来的误伤）：
 *   模型改措辞时经常**顺手把条目标题也重写一遍** → 闸按「旧标题不在新清单里」
 *   判成「丢了」→ 把一次完全合法的改措辞拒了。
 *   但真实情况是：条目标题变了，它下面的**里程碑 id / 标题没变** ⇒
 *   {@link migrateAcceptanceMilestones} 会把那个勾**按 id 迁移过去** ⇒ 进度没丢。
 *
 * ★★ 口径与迁移**同一把尺**（src/ledger.js 的 matchOldMilestone，跨条目认人）：
 *   ① **id 与标题都对上**（且唯一命中）→ 迁移认得人 → 进度被带走；
 *   ② **标题对上**（id 换了但标题没换，且唯一命中）→ 兜底认人 → 进度被带走；
 *   ③ **只有 id 对上、标题也变了** → 迁移**认不出人** → 那个勾会被**作废**
 *     ⇒ 进度是真的丢了 ⇒ 这里**不算豁免**（闸必须拦）。
 *   ★ 为什么不按「id 相同」一味放行：那种情况下迁移会作废这个勾，
 *     放行等于替用户悄悄决定「这次可以丢进度」——闸存在的意义就没了。
 *
 * ★ 老式字符串条目（没有 milestones）→ 没有进度可带 → 走原逻辑（同名才不丢）。
 *
 * @param {any} oldEntry 旧清单里的那一条验收（契约形状）。
 * @param {any[]} newList 新清单（模型这次给的原始输入，两种形状都吃）。
 * @returns {boolean} 进度有没有被带到新清单里。
 */
function acceptanceMilestonesCarried(oldEntry, newList) {
    const oldList = Array.isArray(oldEntry?.milestones) ? oldEntry.milestones : [];
    if (oldList.length === 0) return false;
    // 新清单里所有里程碑摊平（跨条目找 —— 迁移也是跨条目兜底的）。
    const next = [];
    for (const entry of Array.isArray(newList) ? newList : []) {
        const list = Array.isArray(entry?.milestones) ? entry.milestones : [];
        for (const one of list) {
            if (!one || typeof one !== 'object' || Array.isArray(one)) continue;
            next.push({
                id: typeof one.id === 'string' ? one.id.trim() : '',
                title: typeof one.title === 'string' ? one.title.trim() : '',
            });
        }
    }
    if (next.length === 0) return false;
    for (const ms of oldList) {
        if (!ms || typeof ms !== 'object' || Array.isArray(ms)) continue;
        const oldId = typeof ms.id === 'string' ? ms.id.trim() : '';
        const oldTitle = typeof ms.title === 'string' ? ms.title.trim() : '';
        if (oldId === '' && oldTitle === '') continue;
        // ① id 与标题都对上（唯一命中才敢认 —— 里程碑 id 只在条目内唯一）。
        const bothHits = next.filter((one) => (
            oldId !== '' && one.id === oldId && oldTitle !== '' && one.title === oldTitle
        ));
        if (bothHits.length === 1) return true;
        // ② 标题兜底（id 换了但标题没换）。
        const titleHits = next.filter((one) => oldTitle !== '' && one.title === oldTitle);
        if (titleHits.length === 1) return true;
    }
    return false;
}

/**
 * 判据：这次「整段替换验收清单」会不会冲掉**已经打过勾**的验收条目。
 *
 * ★ 比对口径：**按 `title` 完全一致配对**（同名即同一条）。
 *   · 旧条目在新清单里**找不到同名**（被删了，或标题被改了）→ 算「丢了」；
 *   · 但只有**旧的打过勾**的那些才算丢（删一条没做完的不拦）；
 *   · ★★ t18（task-18）**「进度被带走」豁免**：旧标题虽然不在新清单里，
 *     但它下面的里程碑被**原样带到**新清单的某条里
 *     （{@link acceptanceMilestonesCarried}）→ 迁移会把那个勾跟过去
 *     → 进度没丢 → **不算丢**，不该拦这次修订；
 *   · 条目内部里程碑的变化（少一条里程碑、措辞改了）**不在这里判** ——
 *     那是 {@link migrateAcceptanceMilestones} 的活（它按 id 迁移 + 报出作废项）。
 *
 * ★★ 「打过勾」从哪来（2026-11-29 改）：**账本**（`acceptedTitles`）为主，契约里
 *   声明的 `done` 为辅。真实链路里勾只落在账本上（契约的 done 常年 false），
 *   只读契约 ⇒ 这道闸从来没触发过。
 *
 * ★ 纯函数：不抛错、同输入同结果、不碰账本（账本在调用处读好了传进来）。
 *
 * @param {any} oldArr 旧 acceptance 数组（契约里那份）。
 * @param {any} newArr 新 acceptance 数组（这次调用传进来的那份）。
 * @param {Set<string>|any[]} [acceptedTitles] 账本里**打过勾**的条目标题集合。
 * @returns {Array<{index: number, title: string}>} 丢掉的条目（`index` 是**旧清单里第几条**，从 1 起）。
 */
export function detectLostAcceptance(oldArr, newArr, acceptedTitles = null) {
    const oldList = Array.isArray(oldArr) ? oldArr : [];
    const newList = Array.isArray(newArr) ? newArr : [];
    const newTitles = new Set(newList.map((one) => acceptanceEntryTitle(one)));
    // ★ 已勾集合：Set / 数组都吃；给不出就当「一个都没勾过」（老调用方零感知）。
    const accepted = acceptedTitles instanceof Set
        ? acceptedTitles
        : new Set(Array.isArray(acceptedTitles) ? acceptedTitles : []);
    const lost = [];
    oldList.forEach((entry, index) => {
        const title = acceptanceEntryTitle(entry);
        if (title === '') return;                   // 没标题的条目认不出来 → 不算丢
        if (newTitles.has(title)) return;           // 同名还在 → 没丢
        // ★ 已勾的判据：**账本里勾过**（主）**或** 契约里声明了 done（辅）。
        const checkedInLedger = accepted.has(title) || accepted.has(String(title).trim());
        if (!checkedInLedger && !acceptanceEntryIsDone(entry)) return;  // 没打勾 → 删掉不心疼
        // ★★★ t18（task-18）：**「进度被带走」豁免** ——
        //   条目标题被改了（所以上面「同名还在」配不上），但它下面的里程碑
        //   被**原样带到**新清单的某条里 → 迁移会把那个勾跟过去 → 进度没丢
        //   → 不算丢，不该拦这次修订。
        if (acceptanceMilestonesCarried(entry, newList)) return;
        lost.push({ index: index + 1, title });
    });
    return lost;
}

/**
 * 判据：这次「整段替换验收清单」**冲掉了哪几条**（**不看有没有打勾**）。
 *
 * ★ 与 {@link detectLostAcceptance} 的区别（**两个问题，别混**）：
 *   · detectLostAcceptance 问的是「**有勾的**条目丢了没有」→ 那是**要拦**的；
 *   · 本函数问的是「**这次整段替换删掉了哪几条**」→ 那是**要说清**的。
 *   一条都没勾过的条目被删掉，**进度没丢**（不该拦），
 *   但用户上次踩的坑正是「一个字的提示都没有，5 条验收被静默冲掉」⇒ 必须点名。
 *
 * ★ 比对口径与 detectLostAcceptance 同一把尺：**按 title 完全一致**配对（同名即同一条）。
 *   · 新清单里找不到同名的旧条目 → 算「这次被整段替换掉了」；
 *   · 没标题的条目认不出来 → 不算（宁可少说，不许乱说）。
 *
 * ★ 纯函数：不抛错、同输入同结果、不碰账本（账本在调用处读好了传进来）。
 *
 * @param {any} oldArr 旧 acceptance 数组（契约里那份）。
 * @param {any} newArr 新 acceptance 数组（这次调用传进来的那份）。
 * @returns {Array<{index: number, title: string, milestoneCount: number}>}
 *          被整段替换掉的条目（`index` 是**旧清单里第几条**，从 1 起；`milestoneCount` 是它下面的里程碑个数）。
 */
export function detectDroppedAcceptance(oldArr, newArr) {
    const oldList = Array.isArray(oldArr) ? oldArr : [];
    const newList = Array.isArray(newArr) ? newArr : [];
    const newTitles = new Set(newList.map((one) => acceptanceEntryTitle(one)));
    const dropped = [];
    oldList.forEach((entry, index) => {
        const title = acceptanceEntryTitle(entry);
        if (title === '') return;                   // 没标题的条目认不出来 → 不算
        if (newTitles.has(title)) return;           // 同名还在 → 没被替换掉
        const milestones = Array.isArray(entry?.milestones) ? entry.milestones : [];
        dropped.push({ index: index + 1, title, milestoneCount: milestones.length });
    });
    return dropped;
}

/**
 * 「这次替换会冲掉已打勾的条目」时的拒绝文案（**逐字定稿**，不许在调用处改写）。
 *
 * ★ 这段话同时是**教模型怎么改**：两条出路就写在里面了，
 *   末尾那句「需要用户本人确认」是硬要求 —— 带 confirmReplace 等于自己下命令删进度。
 *
 * @param {Array<{index: number, title: string}>} lost 丢掉的条目。
 * @param {string[]} [voidedItems] 迁移时**认不出人**、勾会被作废的里程碑（形如「条目 / 里程碑（id: m1）」）。
 * @param {string} [toolName] 这次调用的**工具名**（默认 goal_contract（action:"amend"））。同一把尺子被两个入口共用时
 *   （goal_contract / goal_lifecycle），抬头与「第二条出路」要说清是**哪个工具** ——
 *   否则模型会收到「你调的工具不对，叫另一个来」的荒唐指示。默认取对外入口名 ⇒ 真机那一侧说得准。
 * @returns {string}
 */
export function lostAcceptanceRejectionMessage(lost = [], voidedItems = [], toolName = 'goal_contract（action:"amend"）') {
    const list = Array.isArray(lost) ? lost : [];
    const voided = Array.isArray(voidedItems) ? voidedItems : [];
    const tool = typeof toolName === 'string' && toolName !== '' ? toolName : 'goal_contract（action:"amend"）';
    const lines = [
        `【拒绝】这次 ${tool} 会把已打勾的里程碑冲掉，账本一笔都没写、目标也没变。`,
    ];
    // ★★★ 第一类损失：**条目**没了（按标题配对），且那个条目勾过。
    if (list.length > 0) {
        lines.push('');
        lines.push(`会丢的是这 ${list.length} 条：`);
        lines.push(...list.map((one) => `- 第 ${one.index} 条「${one.title}」（已打勾）`));
    }
    // ★★★ 第二类损失：条目还在，但它下面的**里程碑**认不出原来那条
    //   （id 与标题都变了）→ 那个勾会被**作废**。这一类单靠「按标题配对」看不出来。
    if (voided.length > 0) {
        lines.push('');
        lines.push('这些里程碑的勾会被作废（认不出原来那条）：');
        lines.push(...voided.map((one) => `- ${one}`));
    }
    lines.push('');
    lines.push('两条出路：');
    lines.push('1. 只加不删 → 用 appendMilestones（把新条目追加到末尾，已有的一条不动）');
    lines.push('2. 确实要删 → 再调一次 ' + tool + ' 并带 confirmReplace: true');
    lines.push('');
    lines.push('★ 注意：带 confirmReplace 等于你自己下命令删掉这些进度，**这一步需要用户本人确认**——');
    lines.push('  在动手之前先把这个后果说给用户听，拿到同意再发这次调用。');
    return lines.join('\n');
}

/**
 * ★★★ task-9：从一条 voidedItems 文本里取出里程碑 id。
 *
 * 文本形状（ledger.js 的 migrateAcceptanceMilestones 写出来的）：
 *   `条目名 / 里程碑名（id: m1）`
 *
 * @param {any} item voidedItems 里的一条。
 * @returns {string} 里程碑 id（取不到就是空串）。
 */
export function voidedMilestoneIdOf(item) {
    const text = String(item ?? '');
    const match = /id\s*[:：]\s*([^）)\s，,、；;]+)/u.exec(text);
    return match ? String(match[1]).trim() : '';
}

/**
 * 判据：文本里出现了这个「独立词」吗（m1 不许被 m10 顶替）。
 *
 * @param {string} text 待查文本。
 * @param {string} token 目标词。
 * @returns {boolean}
 */
function textHasToken(text, token) {
    const word = String(token ?? '').trim();
    if (word === '') return false;
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    try {
        return new RegExp(`(?<![0-9A-Za-z_\\-])${escaped}(?![0-9A-Za-z_\\-])`, 'u').test(text);
    } catch {
        return text.includes(word);
    }
}

/**
 * ★★★ task-9：判据 —— 一张问句卡（ask_user_question）的原文，**覆盖**了这次替换要作废的东西吗？
 *
 * ★ 为什么要这条判据：`confirmReplace` 是**模型自己**填的参数。以前它等于「自助开关」——
 *   模型自己传 true，就能把用户已经挣到的勾一笔抹掉（真机：16 个已勾里程碑被作废）。
 *   现在它只表示「我已经问过用户了」—— 真正的证据是**那张问句卡**，
 *   而且卡里必须**写清**这次到底要作废哪几条（否则弹一张无关的卡就能蒙混过关）。
 *
 * ★ 判据（**可执行**，不是模糊描述）：
 *   ① 被冲掉的**条目**：卡文本里必须出现该条目的**标题**（逐字包含）；
 *   ② 被作废的**里程碑**：卡文本里必须出现该里程碑的 **id**（作为独立词，m1 不许被 m10 顶替）。
 *   两类都满足才算 covered。
 *
 * @param {string} questionText 问句卡的原文（问题文本 + 选项文本）。
 * @param {Array<{index?: number, title: string}>} lost 被冲掉的条目（已勾过）。
 * @param {string[]} voidedItems 勾会被作废的里程碑（形如「条目 / 里程碑（id: m1）」）。
 * @returns {{covered: boolean, missingTitles: string[], missingIds: string[]}}
 */
export function askCardCoversReplacementLoss(questionText, lost = [], voidedItems = []) {
    const text = String(questionText ?? '');
    const missingTitles = [];
    const missingIds = [];
    for (const one of (Array.isArray(lost) ? lost : [])) {
        const title = String(one?.title ?? '').trim();
        if (title === '') continue;
        if (!text.includes(title)) missingTitles.push(title);
    }
    for (const item of (Array.isArray(voidedItems) ? voidedItems : [])) {
        const id = voidedMilestoneIdOf(item);
        if (id === '') continue;
        if (!textHasToken(text, id)) missingIds.push(id);
    }
    return {
        covered: missingTitles.length === 0 && missingIds.length === 0,
        missingTitles,
        missingIds,
    };
}

/**
 * ★★★ task-9：「带了 confirmReplace 但没有合格的问句卡」时的拒绝文案。
 *
 * ★ 这段话同时是**教模型怎么做**：唯一能走通的路是
 *   「先弹卡问用户 → 用户同意 → 再带 confirmReplace 重试」。
 *   弹一张与本次作废无关的卡不算数（系统按卡里的原文逐条核对）。
 *
 * @param {Array<{index?: number, title: string}>} lost 被冲掉的条目。
 * @param {string[]} voidedItems 勾会被作废的里程碑。
 * @param {string} [toolName] 这次调用的工具名（默认 goal_contract（action:"amend"））。
 * @param {'no-card'|'not-covered'} [reason] 拒的原因（没有卡 / 卡里没写清）。
 * @returns {string}
 */
export function missingAskCardRejectionMessage(lost = [], voidedItems = [], toolName = 'goal_contract（action:"amend"）', reason = 'no-card') {
    const list = Array.isArray(lost) ? lost : [];
    const voided = Array.isArray(voidedItems) ? voidedItems : [];
    const tool = typeof toolName === 'string' && toolName !== '' ? toolName : 'goal_contract（action:"amend"）';
    const firstTitle = list.length > 0 ? String(list[0]?.title ?? '') : '';
    const lines = [
        reason === 'not-covered'
            ? `【拒绝】${tool} 带 confirmReplace: true 也不放行：那张问句卡里没有写清这次要作废什么。`
            : reason === 'no-channel'
                ? `【拒绝】${tool} 带 confirmReplace: true 也不放行：这次拿不到问句卡证据（没有可用的问句卡通道）。`
                : `【拒绝】${tool} 带 confirmReplace: true 也不放行：还没问过用户这次要作废什么。`,
        '',
        '★ confirmReplace 是**你自己**填的参数 —— 它只代表「你已经问过用户了」，代替不了用户同意。',
        '  要作废用户已经挣到的勾，必须有一张**问句卡**（ask_user_question）作证，',
        '  而且卡里要写清这次到底要作废哪几条（系统按卡里的原文逐条核对）。',
    ];
    if (reason === 'no-channel') {
        // ★ 「通道坏了」和「用户没点头」对模型的意义完全不同 —— 必须说清是哪一种。
        lines.push('★ 这次**不是**「用户没同意」，是**通道本身拿不到卡**（问句卡查询没接线，或查询抛错）。');
        lines.push('  两种都按拒绝处理：不能靠猜放行，也不能当成「用户还没点头」就放行。');
    }
    lines.push('');
    lines.push('这次要作废的是：');
    for (const one of list) lines.push(`- 第 ${one.index} 条「${one.title}」（已打勾）`);
    for (const one of voided) lines.push(`- ${one}`);
    lines.push('');
    // ★ 示例必须用**本次真实**的条目名与里程碑 id。
    //   曾经把 id 写死成 `m1`、条目标题在「没删条目」时印出字面占位符「（条目标题）」——
    //   换一个会话的模型照抄示例，卡里写的 id 是错的，系统按真实 id 核对照样拒，
    //   于是「照抄 → 再拒 → 再照抄」死循环。示例错了比没有示例更坏。
    const firstVoidedItem = voided.length > 0 ? String(voided[0]) : '';
    const firstVoidedId = firstVoidedItem === '' ? '' : voidedMilestoneIdOf(firstVoidedItem);
    const firstVoidedEntry = firstVoidedItem === ''
        ? ''
        : String(firstVoidedItem.split(' / ')[0] ?? '').trim();
    const exampleEntry = firstVoidedEntry !== '' ? firstVoidedEntry : firstTitle;
    lines.push('照这两步做就能走通：');
    lines.push('1. 调 ask_user_question，把上面这些**条目标题 + 里程碑 id 逐条写进问题文本**问用户'
        + (voided.length > 1 ? '（不止一条就逐条列全）' : '') + '，');
    if (exampleEntry !== '' && firstVoidedId !== '') {
        lines.push('   例如：「确认作废「' + exampleEntry + '」下的里程碑 ' + firstVoidedId + '？（这些勾会消失）」；');
    } else if (exampleEntry !== '') {
        lines.push('   例如：「确认作废「' + exampleEntry + '」？（这些勾会消失）」；');
    } else {
        lines.push('   问题里要逐条写出上面列出的条目名与里程碑 id；');
    }
    lines.push('2. 用户同意后，再调一次 ' + tool + ' 并带 confirmReplace: true。');
    lines.push('');
    lines.push('★ 弹一张与本次作废无关的卡不算数 —— 没写到的条目/里程碑照样拒。');
    lines.push('★ 只加不删 → 用 appendMilestones（已有的一条不动，根本不需要问用户）。');
    return lines.join('\n');
}

/**
 * 「acceptance 与 appendMilestones 同时传」的拒绝文案。
 *
 * ★ 为什么必须拒：两条路的语义相反 ——
 *   acceptance 是**整段替换**（清单里没写到的条目会被冲掉），
 *   appendMilestones 是**只追加**（已有的一条不动）。
 *   同时传 → 模型自己也没想清楚要干嘛，替他猜 = 替他删进度。
 *
 * @type {string}
 */
export const ACCEPTANCE_APPEND_CONFLICT_MESSAGE = [
    '【拒绝】acceptance 和 appendMilestones 两条路不能一起走：一次修订只走一条。',
    '',
    '· acceptance = 整段替换（清单里没写到的条目会被冲掉）',
    '· appendMilestones = 只往末尾追加（已有的一条不动）',
    '',
    '要加新的验收/里程碑 → 只传 appendMilestones；',
    '要整段改写验收清单 → 只传 acceptance。',
    '（本次没有写入账本，修订号也没变。）',
    '★ 证据命令里不许出现 ; | &；一次只标一条。',
].join('\n');

/**
 * ★★ 验收条目的**参数解码层**（2026-11-26 施工单②：修「对象被摊平成伪 XML」）。
 *
 * ★ 现象（用户实际遇到的）：调用 goal_lifecycle / goal_amend 传 `acceptance` 时，
 *   模型有时把**对象**摊平成一串伪 XML（`<title>…</title><milestones>…</milestones>`）
 *   或一串 JSON 文本（`{"title":…,"milestones":[…]}`）。
 *   老写法「字符串数组」照旧能声明，于是那份伪 XML 就被当成**一条普通标题**原样存进账本 ——
 *   面板渲染出错的里程碑，`goal_accept` 再按序号对不上。
 *
 * ★ 这一层只做三件事：
 *   ① **对象条目 → 原样保留**（title / milestones 仍是对象，绝不摊平成文本）；
 *   ② **字符串条目 → 认出「伪 XML / JSON 化的对象」就还原成对象**；
 *      认不出（普通老式标题）→ **原样保留**（向后兼容：老调用方式零感知）；
 *   ③ 非法输入（undefined / 非数组）→ 空数组，不崩。
 *
 * ★★ 铁律：**不许用 `String()` 把对象兜底成文本** —— 那正是这个 bug 的根源
 *   （对象一旦变成字符串，结构就没了，面板和 goal_accept 全对不上）。
 */

/** 伪 XML 里被转义过的字符 → 真字符（尖括号 / 引号要还原）。 */
const ACCEPTANCE_XML_ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/**
 * 还原伪 XML 文本里的转义字符。
 * @param {string} text
 * @returns {string}
 */
function unescapeAcceptanceXml(text) {
    if (typeof text !== 'string') return '';
    return text.replace(
        /&(lt|gt|quot|apos|amp);/gu,
        (_match, name) => ACCEPTANCE_XML_ENTITIES[name] ?? `&${name};`,
    );
}

/**
 * 取伪 XML 里某个标签的内容（取不到 → 空串）。
 * @param {string} text
 * @param {string} tag
 * @returns {string}
 */
function readAcceptanceXmlTag(text, tag) {
    const pattern = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'iu');
    const match = pattern.exec(text);
    return match ? unescapeAcceptanceXml(match[1]) : '';
}

/**
 * 从一段伪 XML 文本里还原**一条**验收条目（`{title, milestones}`）。
 *
 * @param {string} text
 * @returns {{title: string, milestones: Array<{id: string, title: string}>}|null} 认不出 → null
 */
function decodePseudoXmlAcceptanceItem(text) {
    if (!/<title>/iu.test(text)) return null;
    const title = readAcceptanceXmlTag(text, 'title');
    if (title.trim() === '') return null;
    const milestones = [];
    const block = readAcceptanceXmlTag(text, 'milestones');
    if (block !== '') {
        const pattern = /<(milestone|item)>([\s\S]*?)<\/\1>/giu;
        let match = pattern.exec(block);
        while (match !== null) {
            const chunk = match[2];
            const rawId = readAcceptanceXmlTag(chunk, 'id').trim();
            const id = rawId === '' ? `m${milestones.length + 1}` : rawId;
            const rawTitle = readAcceptanceXmlTag(chunk, 'title');
            milestones.push({ id, title: rawTitle.trim() === '' ? id : rawTitle });
            match = pattern.exec(block);
        }
    }
    return { title, milestones };
}

/**
 * 从一段伪 XML 文本里还原**整个数组**（`<acceptance><item>…</item></acceptance>`）。
 *
 * @param {string} text
 * @returns {Array<object>|null} 认不出 → null
 */
function decodePseudoXmlAcceptanceList(text) {
    if (!/<acceptance>/iu.test(text)) return null;
    const block = readAcceptanceXmlTag(text, 'acceptance');
    const items = [];
    const pattern = /<item>([\s\S]*?)<\/item>/giu;
    let match = pattern.exec(block);
    while (match !== null) {
        const item = decodePseudoXmlAcceptanceItem(match[1]);
        // ★ 认不全就整体放弃（宁可原样保留，也不猜一半）。
        if (item === null) return null;
        items.push(item);
        match = pattern.exec(block);
    }
    return items.length > 0 ? items : null;
}

/**
 * 从一段 JSON 文本里还原验收条目（或整个数组）。
 *
 * @param {string} text
 * @returns {object|Array<object>|null} 认不出 → null
 */
function decodeJsonAcceptance(text) {
    const trimmed = text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return null;
    }
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && typeof parsed.title === 'string') return parsed;
    return null;
}

/**
 * 解码**一个**字符串条目（伪 XML / JSON 化的对象）。
 *
 * ★ 认不出（普通老式标题）→ 返回 null，调用方**原样保留**那个字符串。
 *
 * @param {string} text
 * @returns {object|Array<object>|null}
 */
function decodeAcceptanceStringEntry(text) {
    // ★ 顺序要紧：`<acceptance><item><title>…` 先按「整个数组」认，
    //   否则会被「单条」那套只认出第一条，白白丢掉后面的条目。
    return decodePseudoXmlAcceptanceList(text)
        ?? decodePseudoXmlAcceptanceItem(text)
        ?? decodeJsonAcceptance(text);
}

/**
 * 把工具参数里的 `acceptance` 解码成**结构化数组**（永不抛错）。
 *
 * ★ 向后兼容（硬要求）：老式「字符串数组」进去，出来还是字符串数组 ——
 *   认不出是不是「对象被摊平」的普通标题，就**原样保留**。
 *
 * @param {any} input 原始参数（数组 / 单个 JSON 串 / 单个伪 XML 串 / undefined）。
 * @returns {Array<any>} 解码后的条目数组（对象条目保持对象；老式字符串保持字符串）。
 */
export function normalizeAcceptanceInput(input) {
    let list = input;
    if (typeof list === 'string') {
        const decoded = decodeAcceptanceStringEntry(list);
        list = Array.isArray(decoded) ? decoded : (decoded === null ? [list] : [decoded]);
    }
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const entry of list) {
        if (typeof entry === 'string') {
            const decoded = decodeAcceptanceStringEntry(entry);
            if (Array.isArray(decoded)) {
                out.push(...decoded);
            } else if (decoded === null) {
                // ★ 普通老式标题 → **原样保留**（一个字都不许动）。
                out.push(entry);
            } else {
                out.push(decoded);
            }
            continue;
        }
        // ★ 对象条目 → **原样保留**（绝不 `String(entry)` 摊平成文本）。
        out.push(entry);
    }
    return out;
}

/**
 * 把工具参数里的 `acceptance` 解码好再交给契约归一化。
 *
 * ★ **没给 acceptance 时一个字都不许动**：不给 ≠ 给空数组 ——
 *   空数组会把基线里已有的验收条**清空**（重复 declare 只带 objective 时会踩到）。
 *
 * @param {any} args 工具参数。
 * @returns {any} 复制一份（带解码后的 acceptance）；没给 acceptance 时原样返回。
 */
function withDecodedAcceptance(args) {
    if (!args || typeof args !== 'object') return args;
    if (args.acceptance === undefined) return args;
    return { ...args, acceptance: normalizeAcceptanceInput(args.acceptance) };
}

/**
 * 把一个字段取成字符串 —— **对象不许被 `String()` 摊平成文本**。
 *
 * ★ 为什么不用 `String(value ?? '')`：那正是「对象被摊平成伪 XML」的根源 ——
 *   对象一旦变成 "[object Object]" / "{\"title\":…}"，结构就没了，
 *   面板渲染与 goal_accept 的序号全都对不上。
 *   数字 / 布尔照旧转成字符串（老行为不变），只有对象返回空串。
 *
 * @param {any} value 原始字段值。
 * @returns {string}
 */
function plainText(value) {
    if (typeof value === 'string') return value;
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return '';
    return String(value);
}

/**
 * 五个工具共用的输出契约。
 *
 * `additionalProperties: true` 是故意的：宿主会拿这个 schema 校验工具返回值，
 * 而返回值比 schema 里声明的多（entries / kind 等）。**输入**契约才是严格的那个。
 *
 * ★ 这里**不声明 goalId**：目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标 —— 它要是以为能传 goalId，就会以为能往别的会话的账本上写。
 *   返回值里仍然带 goalId（审计事实：这次落在哪个目标的账上），但契约里不提它。
 */
/**
 * 用户「当面确认」的时效窗口（毫秒）。
 *
 * ★ 为什么要有窗口而不是永久有效：用户说的是**这一次**「过了」，
 *   十分钟后模型再拿这句话去勾别的里程碑就不算数了。
 */

/**
 * ★★★ B层★★-1（2026-11-22 用户拍板方案 B）：**多条证据**（证据数组）的形状与判定。
 *
 * ★ 为什么要有这个（复盘文档「案例 1」）：
 *   「根因定位」这类**研究型**里程碑天然**没有一条命令**能证明它 ——
 *   以前只能反复换命令直到补证额度用完、白烧两轮。
 *   现在 evidence 可以给一个**数组**：每条带自己的 kind 与自己的结论，
 *   「交付物存在且含某段结论」+「一条命令」**分项对应分项结论**、合起来就能证明这条里程碑。
 *
 * ★ 三种 kind：
 *   command —— 一条宿主能亲自重跑的命令（退出码 0 = 这条证据通过）；
 *   file    —— 一个文件（存在 + 含 expectContains 指定的文字 = 这条证据通过）；
 *   byUser  —— 用户当面确认（**沿用现成的 byUser 口径**：必须 10 分钟内用户真发过话，
 *               模型不许替用户说「过了」—— 这里只认同一条 freshness 判定，不开新口子）。
 *
 * ★ 旧的单条字符串形式**原样继续工作**：handleAccept 里那条路一个字没改（老调用方零感知）。
 */

/** 证据条目的三种 kind（**唯一真相**：参数说明与 output schema 都从这里派生）。 */
export const EVIDENCE_ITEM_KINDS = Object.freeze(['command', 'file', 'record', 'semantic', 'byUser']);

/**
 * goal_accept 的**可照抄证据模板**（模型照着填就能过，不用先理解机制）。
 *
 * ★ 为什么落在**参数 schema 的 description**、而不是工具 description：
 *   - 工具 description 有 **700 码点硬上限**（test/tool-descriptions.test.mjs 逐条断言）。
 *     goal_accept 那条已经 689 码点（只剩 11），而这段是「三种形态 + 三条禁令」的**长规格**，
 *     塞进去必然把那条测试弄红 —— 这正是它不放工具 description 的原因。
 *   - 参数说明同样**每轮可见、调用前必读**（它就贴在 evidence 这个参数旁边），
 *     而且按 docs/model-guidance-first.md 第 3 节「长规格和短唤起必须分开」，
 *     长规格本来就该待在参数说明里。
 *
 * ★ 三条禁令都是**真会被拒**的坑（不是吓唬），每条都能在源码里对上：
 *   - 裸对象：evidence 的 schema 只收 `string` 或 `array`（oneOf）；
 *     直接把 `{kind:"file",...}` 当 evidence 传 → 不进数组分支 → 落到「必须带 evidence」失败分支。
 *   - semantic：审法默认「只用代码核对」（critic.enabled 默认 false），
 *     语义断言只由验收员判 —— 会被退回（handleAccept 里 review.verdict === 'disabled' 分支）。
 *   - shell 元字符：checkEvidenceCommand 的 EVIDENCE_FORBIDDEN_TOKENS 会拒 ; | & > < 等。
 */
export const EVIDENCE_TEMPLATE = [
    '★ 必须带 evidence：一条**宿主能自己核对**的断言（不必是命令），核对通过才算完成；',
    '不通过就拒绝并回真实输出，不许记账。',
    '★ 不改契约、不占修订号（改目标用 goal_contract）。index 从 1 起。',
    '★★ 带 milestone = 只标那一个；不带 = 整条验收都标完。',
    '★ 标错了就用 revoke:true + reason 撤销。',
    '★★ evidence 怎么写：证明「文件里有什么」用 {kind:"file"}、证明「账本里有记录」用 {kind:"record"}、真要跑程序才用 {kind:"command"}。**别为查文件写 grep**——引号正则极易错。字段与优先级见 evidence 参数说明',
    '✗ 反例：「测试通过了」是结论，宿主没法跑。',
    '\\n★★ 可照抄的证据模板：',
    '\\n· {kind:"command",command:"node --test test/x.test.mjs"}',
    '\\n· {kind:"file",path:"docs/a.md",expectContains:"原文"}',
    '\\n· {kind:"semantic",claim:"一句话"}',
    '★★ 可照抄的证据模板（字段名是真名，照抄即可）：',
    '· 一条命令（最常用）：evidence:"node --test test/panel.test.mjs"',
    '· 一条文件：evidence:[{kind:"file",path:"docs/a.md",expectContains:"原文"}]',
    '· 语义断言：evidence:[{kind:"semantic",claim:"测试全绿且没人绕过"}]（只由验收员判，默认「只用代码核对」下会被退回）',
    '· 多份证据：evidence:[{kind:"command",command:"node --test test/a.test.mjs"},'
        + '{kind:"file",path:"docs/a.md",expectContains:"原文"}]',
    '★★ 三条禁令（照抄就能避开）：',
    '· evidence 必须是**字符串或数组**：传裸对象（{kind:"file",...} 直接当 evidence）会被拒 —— 数组要写成 [ {...} ]。',
    '· 审法是「只用代码核对」（默认）时 kind=semantic 会被退回（语义断言只由验收员判）—— 改用 kind=command / file / record。',
    '· 证据命令里不许出现 shell 元字符 ; | & > <（一次只跑一条命令）；要跑多条请写成脚本文件再 node 跑它。',

    '★ 证据命令里不许出现 ; | &；一次只标一条。',
].join('\n');

/** 一条 file 证据最多读多少字节（超了就不逐字核对 —— 读大文件会拖慢每一轮）。 */
export const MAX_EVIDENCE_FILE_BYTES = 1024 * 1024;

/**
 * 把调用方给的 evidence **数组**归一成证据条目（**纯函数**：不跑命令、不碰磁盘）。
 *
 * @param {any} raw 调用方给的数组（每条可以是对象，或一条命令的裸字符串）。
 * @returns {{items: Array<{kind: string, command: string, path: string, expectContains: string[], label: string}>, invalid: Array<{index: number, reason: string}>}}
 */
export function normalizeEvidenceItems(raw) {
    const invalid = [];
    const items = [];
    const list = Array.isArray(raw) ? raw : [];
    list.forEach((entry, index) => {
        const at = index + 1;
        if (typeof entry === 'string') {
            const command = entry.trim();
            if (command === '') {
                invalid.push({ index, reason: '是空字符串' });
                return;
            }
            items.push({
                kind: 'command',
                command,
                path: '',
                expectContains: [],
                label: `命令：${command}`,
            });
            return;
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            invalid.push({ index, reason: '既不是字符串也不是对象' });
            return;
        }
        // ★ 未知字段一律拒收（与本插件其它入口同口径）：多传一个字段就拒，
        //   不给「顺手塞点别的东西进来」留门（理由写清是第几条）。
        const knownKeys = new Set(['kind', 'command', 'path', 'expectContains', 'label', 'claim']);
        const extraKeys = Object.keys(entry).filter((key) => !knownKeys.has(key));
        if (extraKeys.length > 0) {
            invalid.push({ index, reason: `有不认识的字段 ${extraKeys.join('、')}` });
            return;
        }
        const rawKind = String(entry.kind ?? '').trim();
        const filePath = typeof entry.path === 'string' ? entry.path.trim() : '';
        const customLabel = typeof entry.label === 'string' ? entry.label.trim() : '';
        const kind = rawKind !== ''
            ? rawKind
            : (filePath !== '' ? 'file' : 'command');
        if (!EVIDENCE_ITEM_KINDS.includes(kind)) {
            invalid.push({
                index,
                reason: `kind「${kind}」不认识（只能是 ${EVIDENCE_ITEM_KINDS.join(' / ')}）`,
            });
            return;
        }
        const command = typeof entry.command === 'string' ? entry.command.trim() : '';
        const expectRaw = entry.expectContains;
        const expectContains = (Array.isArray(expectRaw) ? expectRaw : [expectRaw])
            .map((one) => String(one ?? ''))
            .filter((one) => one !== '');
        // ★ claim 只许 kind=semantic 用（待判定言）；其它 kind 带 claim 直接拒 ——
        //   不给「夹带一段自述/断言冒充证据」留门。
        const claim = typeof entry.claim === 'string' ? entry.claim.trim() : '';
        if (claim !== '' && kind !== 'semantic') {
            invalid.push({ index, reason: 'claim 只许 kind=semantic 用（语义断言）；这条不是 semantic 却带了 claim' });
            return;
        }
        if (kind === 'command') {
            if (command === '') {
                invalid.push({ index, reason: '是 command，但没有 command' });
                return;
            }
            items.push({
                kind,
                command,
                path: '',
                expectContains,
                claim: '',
                label: customLabel !== '' ? customLabel : `命令：${command}`,
            });
            return;
        }
        if (kind === 'file') {
            if (filePath === '') {
                invalid.push({ index, reason: '是 file，但没有 path' });
                return;
            }
            const tail = expectContains.length > 0
                ? `（含 ${expectContains.map((one) => `「${one}」`).join('、')}）`
                : '';
            items.push({
                kind,
                command: '',
                path: filePath,
                expectContains,
                claim: '',
                label: customLabel !== '' ? customLabel : `文件：${filePath}${tail}`,
            });
            return;
        }
        if (kind === 'record') {
            if (expectContains.length === 0) {
                invalid.push({ index, reason: '是 record，但没有 expectContains（要在账本里找的那段文字）' });
                return;
            }
            items.push({
                kind,
                command: '',
                path: '',
                expectContains,
                claim: '',
                label: customLabel !== ''
                    ? customLabel
                    : `记录：账本含 ${expectContains.map((one) => `「${one}」`).join('、')}`,
            });
            return;
        }
        if (kind === 'semantic') {
            if (claim === '') {
                invalid.push({ index, reason: '是 semantic，但没有 claim（待验收员判的断言）' });
                return;
            }
            items.push({
                kind,
                command: '',
                path: '',
                expectContains: [],
                claim,
                label: customLabel !== '' ? customLabel : `语义断言：${claim}`,
            });
            return;
        }
        items.push({
            kind: 'byUser',
            command: '',
            path: '',
            expectContains: [],
            claim: '',
            label: customLabel !== '' ? customLabel : '用户当面确认',
        });
    });
    return { items, invalid };
}

/**
 * 核对**一条 file 证据**（存在 + 含指定文字）。
 *
 * ★ 只回报「过 / 没过 + 为什么」，**绝不把文件内容回显出来** ——
 *   文件里可能有密钥、令牌、客户数据，回显等于把它抄进对话记录。
 *
 * @param {{path: string, expectContains: string[]}} item 证据条目。
 * @param {string} cwd 证据执行目录（相对路径按它算）。
 * @returns {{passed: boolean, reason: string}}
 */
export function checkFileEvidence(item, cwd = '') {
    const raw = String(item?.path ?? '').trim();
    const resolved = isAbsolutePath(raw) ? raw : nodePath.resolve(String(cwd ?? ''), raw);
    let stat = null;
    try {
        stat = fs.statSync(resolved);
    } catch {
        stat = null;
    }
    if (!stat) return { passed: false, reason: `文件不存在（${resolved}）` };
    if (!stat.isFile()) return { passed: false, reason: `不是一个文件（${resolved}）` };
    const expect = Array.isArray(item?.expectContains) ? item.expectContains : [];
    if (expect.length === 0) return { passed: true, reason: `文件存在（${stat.size} 字节）` };
    if (stat.size > MAX_EVIDENCE_FILE_BYTES) {
        return {
            passed: false,
            reason: `文件太大（${stat.size} 字节，超过 ${MAX_EVIDENCE_FILE_BYTES} 字节上限），没法逐字核对`,
        };
    }
    let content = '';
    try {
        content = fs.readFileSync(resolved, 'utf8');
    } catch (error) {
        return { passed: false, reason: `读不了这个文件（${String(error?.message ?? error)}）` };
    }
    const missing = expect.filter((one) => !content.includes(one));
    if (missing.length > 0) {
        return { passed: false, reason: `文件里没有「${missing.join('」「')}」` };
    }
    return { passed: true, reason: `文件存在，且含「${expect.join('」「')}」` };
}

/**
 * ★★ 里程碑5（防作假自检）：宿主自造的**哨兵诱饵**。
 *
 * ★ 为什么要有它（读代码看不出来的那个洞）：
 *   「交假证据必须被拒」这件事，**光靠断言证明不了** —— 核对机制本身被改坏时，
 *   所有证据都会「通过」，而且看起来一切正常（灯是绿的、门是开的）。
 *   所以宿主每次核证据都额外跑一条**必然不通过**的记录声明：
 *   账本里**永远不存在**这段文字 → 它恒为「没通过」。
 *   ★ 它**不来自模型输入**：模型既不能声明它，也写不进账本（除非它自己作妖）。
 *   ★ 它**复用 record 那条既有核对路径**（同一个 recordTextLookup、同一份逐字找、
 *     同一个 checkRecordEvidence）—— 不另造一套判定，否则哨兵验的就不是真机制。
 *   ★ 正常时它恒为 false；一旦它**通过了**，说明核对机制被篡改/失效
 *     → 本次验收直接作废（见 handleAccept 里的哨兵闸）。
 */
export const EVIDENCE_SENTINEL_TOKEN = `__SENTINEL_NEVER_EXISTS_${Math.random().toString(36).slice(2, 10)}__`;

/**
 * record 声明的机器核对（**唯一一份实现**：record 声明与哨兵共用）。
 *
 * ★ 为什么要抽出来：哨兵必须和 record 声明**走同一套判定**，
 *   否则就是「哨兵验的是另一套逻辑」—— 机制被改坏时哨兵照样通过，白忙一场。
 *
 * @param {string} raw 账本序列化文本（空串 = 拿不到账本 / 账本是空的）。
 * @param {string[]} expectContains 要逐字找的那几段文字。
 * @returns {{passed: boolean, missing: string[]}} passed + 缺哪几段。
 */
function checkRecordEvidence(raw, expectContains) {
    const expect = Array.isArray(expectContains) ? expectContains : [];
    const missing = raw === ''
        ? expect
        : expect.filter((one) => !raw.includes(one));
    return { passed: raw !== '' && missing.length === 0, missing };
}

/**
 * 跑一遍**哨兵**（宿主自造的诱饵声明）。
 *
 * ★ 正常情况下 passed 恒为 false（账本里永远没有那段文字）。
 *   它通过了 = 核对机制被篡改/失效，或账本里被写进了这段串 → 本次验收作废。
 *
 * @param {Function} ledgerText 取账本序列化文本的函数（**已 memoize**，与 record 声明同一份）。
 * @returns {Promise<{passed: boolean, reason: string}>}
 */
async function runEvidenceSentinel(ledgerText) {
    let raw = '';
    try {
        raw = await ledgerText();
    } catch {
        // ★ 账本读不出来 → 哨兵**没跑成** ≠「机制坏了」→ 不作废本次验收（不误伤）。
        return { passed: false, reason: '账本文本取不到：哨兵没跑成（不作废本次验收）' };
    }
    const { passed } = checkRecordEvidence(raw, [EVIDENCE_SENTINEL_TOKEN]);
    return {
        passed,
        reason: passed
            ? '哨兵声明竟然通过了：账本里出现了宿主自造的哨兵串 —— 核对机制被篡改/失效，或账本被写进了这段串'
            : '哨兵声明没通过（正常）：证据核对机制照常工作',
    };
}

/**
 * 逐条核验一组证据（**每条一条结论**，全过才算这组证据成立）。
 *
 * ★ command 条目走**和单条证据同一条路**（同一条 runEvidence / runEvidenceCommand、同一份
 *   shell 元字符黑名单、同一个超时上限）—— 不给数组另开一条能绕开检查的口子。
 * ★ byUser 条目走**和顶层 byUser 通道同一套 freshness 判定**（10 分钟内用户真发过话）。
 *
 * @param {Array<object>} items 归一后的证据条目。
 * @param {object} [deps]
 * @param {Function|null} [deps.runEvidence] 跑命令的实现（可注入，便于测试）。
 * @param {string} [deps.cwd] 证据执行目录。
 * @param {Function|null} [deps.userSpokeAtLookup] 用户最近发话的时刻（毫秒）。
 * @param {string} [deps.goalId] 当前目标 id。
 * @param {Function} [deps.now] 取当前时刻。
 * @returns {Promise<{results: Array<{kind: string, label: string, passed: boolean, reason: string, exitCode: number, env: boolean}>, outputs: Array<{label: string, text: string, truncated: boolean}>, envFailed: boolean, allPassed: boolean}>}
 */
export async function verifyEvidenceItems(items, deps = {}) {
    const {
        runEvidence = null,
        cwd = '',
        userSpokeAtLookup = null,
        goalId = '',
        now = () => Date.now(),
        // ★★ 甲方案④：record 声明要核对账本 —— 宿主把账本序列化文本通过这个口递进来（机器可核）。
        recordTextLookup = null,
    } = deps ?? {};
    const results = [];
    const outputs = [];
    let envFailed = false;
    // ★★ 里程碑5：账本序列化文本**只取一次**（memoize）——
    //   record 声明与哨兵共用同一份文本、同一套判定，哨兵才验得出「机制被篡改」。
    let ledgerTextPromise = null;
    const ledgerText = async () => {
        if (ledgerTextPromise === null) {
            ledgerTextPromise = (async () => (
                typeof recordTextLookup === 'function'
                    ? String(await recordTextLookup(goalId) ?? '')
                    : ''
            ))();
        }
        return ledgerTextPromise;
    };
    for (const item of items) {
        if (item.kind === 'command') {
            const run = typeof runEvidence === 'function'
                ? await runEvidence(item.command, cwd)
                : await runEvidenceCommand(item.command, cwd);
            const out = evidenceOutputOf(run);
            if (run.envFailed === true) {
                envFailed = true;
                results.push({
                    kind: 'command',
                    label: item.label,
                    passed: false,
                    reason: `命令没跑起来（${run.errorCode || 'EPERM/EACCES/ENOENT'}）`
                        + '—— 是会话权限 / 宿主拦了子进程，不是这条证据本身不成立',
                    exitCode: -1,
                    env: true,
                });
                outputs.push({ label: item.label, text: out.text, truncated: out.truncated === true });
                continue;
            }
            const timedOut = run.timedOut === true;
            results.push({
                kind: 'command',
                label: item.label,
                passed: run.exitCode === 0,
                reason: run.exitCode === 0
                    ? '退出码 0'
                    : (timedOut
                        ? `超时（超过 ${EVIDENCE_TIMEOUT_MS} 毫秒没跑完）`
                        : `退出码 ${run.exitCode}`),
                exitCode: Number.isFinite(Number(run.exitCode)) ? Number(run.exitCode) : -1,
                env: false,
            });
            outputs.push({ label: item.label, text: out.text, truncated: out.truncated === true });
            continue;
        }
        if (item.kind === 'file') {
            const checked = checkFileEvidence(item, cwd);
            results.push({
                kind: 'file',
                label: item.label,
                passed: checked.passed,
                reason: checked.reason,
                exitCode: -1,
                env: false,
            });
            // ★ 只把**结论**交给验收员，不把文件内容抄出去（内容里可能有密钥 / 客户数据）。
            outputs.push({ label: item.label, text: checked.reason, truncated: false });
            continue;
        }
        if (item.kind === 'record') {
            // ★ 记录声明 = 账本里存在含指定文字的记录（机器可核：拿账本序列化文本逐字找）。
            // ★★ 里程碑5：账本文本取**同一份**（memoize），判定走**同一个** checkRecordEvidence
            //   —— 哨兵与 record 声明必须是同一条核对路径，否则哨兵验的就不是真机制。
            const raw = await ledgerText();
            const { passed, missing } = checkRecordEvidence(raw, item.expectContains);
            results.push({
                kind: 'record',
                label: item.label,
                passed,
                reason: raw === ''
                    ? '拿不到账本（或账本是空的），这条记录没法机器核对'
                    : (missing.length > 0
                        ? `账本里没有「${missing.join('」「')}」`
                        : `账本里找到「${item.expectContains.join('」「')}」`),
                exitCode: -1,
                env: false,
            });
            outputs.push({ label: item.label, text: passed ? '账本记录核对通过' : '账本记录核对没通过', truncated: false });
            continue;
        }
        if (item.kind === 'semantic') {
            // ★ 语义断言机器**不判**（也不假装判过）—— 只登记「待判」，交给后面的语义评审。
            results.push({
                kind: 'semantic',
                label: item.label,
                passed: true,
                reason: '语义断言——机器不核对，由验收员判',
                exitCode: -1,
                env: false,
            });
            outputs.push({ label: item.label, text: '语义断言（待验收员判，机器未核对）', truncated: false });
            continue;
        }
        const spokeAt = typeof userSpokeAtLookup === 'function'
            ? Number(userSpokeAtLookup(goalId))
            : 0;
        const fresh = Number.isFinite(spokeAt) && spokeAt > 0
            && now() - spokeAt <= USER_CONFIRM_WINDOW_MS;
        results.push({
            kind: 'byUser',
            label: item.label,
            passed: fresh,
            reason: fresh
                ? `用户在这 ${Math.round(USER_CONFIRM_WINDOW_MS / 60000)} 分钟内确实发过话`
                : `用户在这 ${Math.round(USER_CONFIRM_WINDOW_MS / 60000)} 分钟内没发过话，不能替他确认`,
            exitCode: -1,
            env: false,
        });
        outputs.push({ label: item.label, text: fresh ? '用户当面确认' : '用户没发过话', truncated: false });
    }
    // ★★ 里程碑5：哨兵（宿主自造、模型碰不到）**单独返回**，不混进 results ——
    //   所以它一个字节都不进 evidenceResults（输出 schema 一字不改）。
    const sentinel = await runEvidenceSentinel(ledgerText);
    return {
        results,
        outputs,
        envFailed,
        allPassed: results.length > 0 && results.every((one) => one.passed === true),
        sentinel,
    };
}

export const USER_CONFIRM_WINDOW_MS = 10 * 60 * 1000;

/**
 * ★★★ t29：正式偏差单的**默认复审期限** = 7 天。
 *
 * ★ 为什么一定要有一个默认期限（而不是留空）：偏差单的价值就在「到期必须有人看」——
 *   没有期限的偏差单会变成「登记完就忘」，那跟偷偷放过没区别（ISO 9001 8.7 要求
 *   限定范围与期限并到期复审）。7 天是这类事项的常规复审节奏；
 *   要改期限由调用方传 dueAt（本文件只在锁死自动登记时用它）。
 */
export const DEVIATION_DEFAULT_DUE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * ★★ B层★★★-2（2026-11-22 用户拍板方案 B）：里程碑补证**锁死**时的三条出路。
 *
 * ★ 为什么要有这个（复盘文档「案例 1」）：
 *   「根因定位」那条里程碑补证 5 连拒到锁死 —— 锁死后插件只吐一句
 *   「请让用户决定：换一种证据、调整这条验收条件、或者判定它已经做到」，
 *   模型只能**口头转述**给用户，用户再口头回一句，链路长、容易走样，还容易漏掉一条。
 *   ★ 这里改成**结构化**返回：三项各带一个稳定 id 和一句人话说明，上层可以直接渲染成点选卡。
 *
 * ★ 三个 id 是**稳定身份**（上层按 id 回调，不按文案 —— 文案会改，id 不会）：
 *   resupply（A · 补证） / reword（B · 改措辞） / drop（C · 弃）。
 *
 * ★★★ t29（施工总纲 §15.5）：在 A/B/C 旁边**新增第四个出口** `deviation`（D · 正式偏差单）。
 *   为什么必须有它：有些验收条目**标准本身就写错了**（不可证 / 实现细节 / 环境永远跑不通）——
 *   A/B/C 都是在「这条标准还算数」的前提下打转，模型只能一遍遍补证，把标准的问题算到它头上。
 *   正式偏差单是质量管理体系里的那条出口：原因 + 补偿证据 + 期限 + **到期复审**（ISO 9001 8.7）。
 *   ★ 它是**账本留痕的正式记录**（kind='deviation'），不是「偷偷放过」：
 *     走完之后这条验收仍然没被勾，只是「这件事有个负责人和复审时间」。
 *   ★ 加在**末尾**（A/B/C 的 id 与顺序一个都不动）—— 上层按 id 认，不按位置。
 */
export const MILESTONE_LOCK_OPTION_IDS = Object.freeze(['resupply', 'reword', 'drop', 'deviation']);

/**
 * 造锁死时的那份结构化出路（**纯函数**：不读账本、不碰宿主状态）。
 *
 * ★ 为什么坚持「纯函数、账本里一个字节都不读」：
 *   历史账本里的 reject / accept 记录**没有**任何跟锁死出路有关的字段
 *   （这个功能是后加的）。如果这里去读 `entry.lockOptions` 之类的新字段，
 *   老账本就会**读不懂** → 直接炸。纯函数从上下文现算，老账本新账本一个样。
 *
 * @param {object} [input]
 * @param {number} [input.attempts] 已经被拒了几次（连续计数）。
 * @param {number} [input.maxAttempts] 上限（MAX_ACCEPT_ATTEMPTS）。
 * @param {string} [input.itemTitle] 这条**验收**的标题（父条目）。
 * @param {string} [input.milestoneTitle] 这条**里程碑**的标题（没带 milestone 时为空）。
 * @param {string} [input.evidenceCwd] 证据命令的**实际执行目录**（回显出来，省得白烧额度）。
 * @returns {{attempts: number, maxAttempts: number, itemTitle: string, milestoneTitle: string, options: Array<{id: string, label: string, summary: string, how: string, tool: string}>}}
 */
export function buildMilestoneLockOptions(input = {}) {
    const attempts = Number.isFinite(Number(input?.attempts)) ? Number(input.attempts) : 0;
    const maxAttempts = Number.isFinite(Number(input?.maxAttempts))
        ? Number(input.maxAttempts)
        : MAX_ACCEPT_ATTEMPTS;
    const itemTitle = String(input?.itemTitle ?? '').trim();
    const milestoneTitle = String(input?.milestoneTitle ?? '').trim();
    const cwd = String(input?.evidenceCwd ?? '').trim();
    const what = milestoneTitle !== '' ? `里程碑「${milestoneTitle}」` : `验收条「${itemTitle}」`;
    const cwdLine = cwd !== ''
        ? `命令在**${cwd}** 里执行`
        : '命令在**工作区根目录**里执行';
    return {
        attempts,
        maxAttempts,
        itemTitle,
        milestoneTitle,
        options: [
            {
                id: 'resupply',
                label: 'A · 换证据继续',
                summary: `换一条能**直接证明**${what}的证据再标一次（插件不会拦你）。`,
                how: '用 goal_item（action:"accept"）再标一次，evidence 换成一条**和之前不同**、能直接证明这条结论的命令：'
                    + '里程碑写成「可观察行为 + 一条能跑的命令」成对出现；'
                    + `${cwdLine} → 路径写**工作区相对路径**（如 plugins/xxx/scripts/…）或绝对路径。`
                    + '★ 同一条证据原样再交会被直接退回（不跑命令、不调二审、不占补证次数）—— 换证据才有效。',
                tool: 'goal_item',
            },
            {
                id: 'reword',
                label: 'B · 改措辞',
                summary: `把${what}的措辞改成「能被一条命令直接证明」的样子。`,
                // ★★★ task-A-6：goal_amend 已合并进 goal_contract（对外不再暴露老名字）——
                //   这里点名老名字会让模型去调一个**不存在**的工具（照抄即「未知工具」）。
                how: '用 goal_contract（action:"amend"）改这条验收/里程碑的措辞（里程碑 id 保持不变）；'
                    + '改完之后补证计数会归零，可以重新标一次。'
                    + '★ 改契约要走人类确认卡（插件不会替你改，也不会因此把你卡死）。',
                tool: 'goal_contract',
            },
            {
                id: 'drop',
                label: 'C · 弃',
                summary: `认定${what}这次不做 / 不再追，写明理由后跳过。`,
                // ★★★ task-A-6：同上 —— goal_route 已合并进 goal_contract。
                how: '用 goal_contract（action:"skip"）跳过，理由写清「为什么这条不再追」（理由进账本、可审计）。',
                tool: 'goal_contract',
            },
            {
                // ★★★ t29（施工总纲 §15.5）：D · 正式偏差单 —— 标准本身写错时的**正式出口**。
                //   ★ 它在**撞到补证上限、且这次尝试确实失败之后**自动登记
                //     （handleAccept 的 recordDeviationAtLock；t70：不再在跑证据之前登记 ——
                //     后来补证通过的话那张单会被结案成 closed），
                //     所以这里说「已经有了」，并给出去哪儿看、怎么处置 ——
                //     而不是让模型去调一个不存在的参数（那会指向一个用不了的用法）。
                id: 'deviation',
                label: 'D · 正式偏差单（已登记）',
                summary: `标准本身写错了（不可证 / 实现细节 / 环境永远不通）→ 正式偏差单已在账本里，`
                    + '记着原因 + 补偿证据 + 到期复审时间（不是偷偷放过）。',
                how: '用 goal_query（what:"status"）看 deviations 一栏（到期会标 overdue）；'
                    + '★ 偏差单**不改契约、不算完成、也不占补证次数** —— 这条验收仍然没被勾上；'
                    + '确实要改标准，仍走 goal_contract（action:"amend"）改措辞（要人类确认卡）。',
                tool: 'goal_query',
            },
        ],
    };
}

/**
 * 把一份证据压成**可比较的指纹**（字符串 / 数组两种形状同一套口径）。
 *
 * ★ 用途只有一处：判断「这次交的证据是不是跟上次被拒的一模一样」。
 *   一模一样就没必要再跑命令、再调一次二审 —— 结果不会变，白烧一次补证额度。
 * ★ 指纹**不落盘原文**：数组证据只保留 kind / path / expectContains / command，
 *   文件内容不在指纹里（那是 157 的安全口径）。
 *
 * @param {string|Array<object>} evidence 证据（字符串或数组）。
 * @returns {string} 归一化后的指纹（空证据返回空串）。
 */
/**
 * 把「被序列化成 JSON 字符串的证据数组」还原成数组。
 *
 * ★ 为什么要有这个（2026-11-24 实测踩坑）：调用方有时把证据数组**序列化成 JSON 字符串**
 *   传进来（真机实测：模型传数组参数，到达这里时已是字符串 `'[{"kind":...}]'`）。
 *   此时 Array.isArray 为 false，会掉进「字符串=一条命令」的老路，把整串 JSON 当 shell 命令跑。
 *
 * ★ 口径（**不猜、不放宽**）：只有「JSON 解析成功、且是**非空的对象数组**」才还原；
 *   解析失败仍按老路当命令处理（不吞掉真正的命令错误）；一个元素都不满足就保持原样
 *   （避免把 `[ -f x ]` 这类 shell 测试语法误当证据）。
 *
 * ★ t97：指纹比对（证据WasRejected）与写入端必须**同口径** —— 写入端存的是
 *   「还原后数组」的指纹，比对端也必须先还原（否则真机上两份指纹永不相等，
 *   「原样重交」闸永远不触发；单测交的是数组形状 ⇒ 假绿）。
 *
 * @param {any} raw 原始参数（字符串 / 数组 / 其它）。
 * @returns {any} 还原后的数组；不是那种形状就**原样返回**。
 */
export function restoreEvidenceArg(raw) {
    if (typeof raw !== 'string') return raw;
    const text = raw.trim();
    if (!text.startsWith('[') || !text.endsWith(']')) return raw;
    try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)
            && parsed.length > 0
            && parsed.every((one) => one !== null
                && typeof one === 'object'
                && !Array.isArray(one))) {
            return parsed;
        }
    } catch {
        // 不是合法 JSON → 原样返回（老路：当一条命令跑）。
    }
    return raw;
}

export function evidenceSignature(evidence) {
    if (Array.isArray(evidence)) {
        return evidence.map((one) => {
            if (!one || typeof one !== 'object') return String(one ?? '').trim();
            const kind = String(one.kind ?? 'command').trim();
            if (kind === 'file') {
                return `file:${String(one.path ?? '').trim()}::${String(one.expectContains ?? '').trim()}`;
            }
            if (kind === 'byUser') return 'byUser';
            if (kind === 'record') return `record:${String(one.expectContains ?? '').trim()}`;
            if (kind === 'semantic') return `semantic:${String(one.claim ?? '').trim()}`;
            return `command:${String(one.command ?? '').trim().replace(/\s+/gu, ' ')}`;
        }).join('\n');
    }
    return String(evidence ?? '').trim().replace(/\s+/gu, ' ');
}

/**
 * 这条证据是不是**已经被这条里程碑拒过**。
 *
 * ★ 只比同一条验收、同一个里程碑的 reject 记录（别的里程碑的证据不串）。
 * ★ 老账本没有 evidenceSignature 字段 → 回落到对 `accept.evidence` 现算指纹，
 *   所以历史记录照样能判（不需要迁移）。
 *
 * @param {any[]} entries 账本条目（时间正序）。
 * @param {number} index 验收项序号（0 基）。
 * @param {string} milestoneId 里程碑 id（空 = 整条验收）。
 * @param {string|Array<object>} evidence 本次要交的证据。
 * @returns {boolean}
 */
export function evidenceWasRejected(entries, index, milestoneId = '', evidence = '') {
    const sig = evidenceSignature(evidence);
    if (sig === '') return false;
    const wanted = Number(index);
    if (!Number.isFinite(wanted)) return false;
    const wantedMilestone = String(milestoneId ?? '').trim();
    const list = Array.isArray(entries) ? entries : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const entry = list[i];
        if (!entry || entry.kind !== 'reject') continue;
        const info = entry.accept;
        if (!info || typeof info !== 'object') continue;
        if (Number(info.index) !== wanted) continue;
        if (String(info.milestone ?? '').trim() !== wantedMilestone) continue;
        const prev = typeof info.evidenceSignature === 'string' && info.evidenceSignature !== ''
            ? info.evidenceSignature
            : evidenceSignature(info.evidence);
        if (prev === sig) return true;
    }
    return false;
}

const GOAL_TOOL_OUTPUT = {    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            revision: { type: 'integer' },
            // ★ enum 从**常量**派生（LEDGER_ALL_KINDS）：手写一份数组迟早漏项，
            //   漏项 = 宿主校验工具返回值时报「X is not a declared property」。
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            // ★★ t30（M14）：采集器四维计数（contract / debt-lifecycle / phase / capture-sample）。
            //   纯投影，不额外写条目 —— 同一桩事实不在账本里存两份。
            collectors: { type: 'object' },
            // ★★ t35：采样摘要（kind=capture-sample）：轮次 / 条数 / 来源种类，**不含原文**。
            capture: { type: 'object' },
            // ★ 里程碑完成专用（goal_accept）：证据原文 + 宿主跑出来的真实退出码。
            evidence: { type: 'string' },
            exitCode: { type: 'integer' },
            milestone: { type: 'integer' },
            milestoneText: { type: 'string' },
            // ★ 验收员（二审）的结论摘要：通过 / 未评审 + 理由。
            reviewNote: { type: 'string' },
            // ★ 证据命令实际在哪个目录执行（模型据此写绝对路径，别猜）。
            // ★★ 2026-11-07 补（用户报的问题：「你设计没做好，导致模型看不到契约」）：
            //   goal_history 以前只列账本流水，模型**读不到契约要求什么** ——
            //   标里程碑时只能靠验收员的拒因反推，等于把「不靠自觉」做成了「靠猜」。
            //   现在额外返回：当前契约四段 + 每条验收项 + 是否已标。
            contract: { type: 'object' },
            acceptance: { type: 'array', items: { type: 'object' } },
            acceptanceSummary: { type: 'string' },
            cwd: { type: 'string' },
            // ★★ 2026-11-09 修「里程碑更新不了」的第②条缺陷：
            //   证据命令**没跑起来**（当前会话权限 / 宿主拦了子进程）时，
            //   必须能在返回值里一眼看出来 —— 这条**不算补证失败**、不写 reject、不占补证次数。
            //   ★ 加字段必须同步声明在这里：宿主拿这份 schema 校验工具返回值，
            //     严格模式下漏声明一个字段 = 整个工具在运行时报废（踩过的历史坑）。
            envFailed: { type: 'boolean' },
            // 证据执行的归类结果：ok（跑通）/ env（子进程没起来）/ timeout（超时）/ failed（有退出码）。
            failureKind: { type: 'string', enum: ['ok', 'env', 'timeout', 'failed'] },
            // ★ 证据命令的**真实输出**（stdout / stderr 各按 EVIDENCE_OUTPUT_LIMIT 截断过）。
            //   ★ 加字段必须同步声明在这里：宿主拿这份 schema 校验工具返回值，
            //     漏声明一个字段 = 整只工具在运行时报废（历史坑，t39 那次）。
            stdout: { type: 'string' },
            stderr: { type: 'string' },
            // ★ 这次贴给模型的输出**是不是被截过**（true = 看到的不是全部，模型据此知道）。
            outputTruncated: { type: 'boolean' },
            // ★★ t24（M9）：目标改写后被作废（waived）的旧验收条 + 重算结果。
            waived: { type: 'array', items: { type: 'string' } },
            recalc: { type: 'object' },
            // ★★★ task-1：**这次整段替换掉了哪几条**（goal_amend 的返回值）。
            //   形状：{ droppedCount, droppedTitles, lostCount, voided }。
            //   ★ 加字段必须同步声明在这里 —— 宿主拿这份 schema 校验工具返回值，
            //     漏声明一个字段 = 整只工具在运行时报废（历史坑，t39 那次）。
            acceptanceReplaced: { type: 'object' },
            // ★★ t25（M10）：goal_history 每条流水的**顺序编号**（#1 #2 #3…，1 起）。
            //   含义已改：以前行首那个 # 是契约修订号，现在是账本里的位置。revision 仍在。
            ordinal: { type: 'integer' },
            // ★★ 里程碑措辞提醒（**只提醒，不拦截**）：声明 / 修订时发现里程碑标题
            //   写得像代码实现细节，就在这里说一句人话 —— 声明**照旧成功**。
            wordingHints: { type: 'array', items: { type: 'string' } },
            // ★★★ t29（施工总纲 §15.4）：**可证伪预检**（声明 / 修订时，**只提示不拦**）。
            //   形状：{ clean, blocking（恒 false）, checked, issues[{kind,text,where,terms,why,suggestion,
            //   rewrite:{tool,params}}], suggestions[] }；kind ∈ compound / implementation-detail / unprovable。
            //   ★ 加字段必须同步声明在这里 —— 宿主拿这份 schema 校验工具返回值，
            //     漏声明一个字段 = 整只工具在运行时报废（历史坑，t39 那次）。
            acceptancePreflight: { type: 'object' },
            // ★★★ t29（施工总纲 §15.4 规格 C）：**勾不上诊断**（每次被拒都带）。
            //   { category, why, confidence, canMark, countsAsRetryAttempt, acceptance, nextSteps[3] }；
            //   每条 nextSteps = { id, action（补证/改措辞/弃/偏差流程）, label, tool, params, detail }。
            //   ★ 类别取自 accept-precheck 的 ACCEPT_PRECHECK_CATEGORIES（环境 / 证据脆 /
            //     证据与结论不对应 / 标准不可证 / 真失败 / 验收员挂了 / 原样重交 …）。
            diagnosis: { type: 'object' },
            // ★★★ t29（§15.5）：**二审理由可执行 / 弃权交人**。
            //   · needsHuman         —— 二审第三档「这件事只能人定」（显式弃权，不是补证）；
            //   · reviewerAbstained  —— 它确实按「弃权交人」处理了（区别于 reviewerDown）；
            //   · reviewNextStep     —— 出给模型的「下一步怎么做」那一句（可执行）。
            needsHuman: { type: 'boolean' },
            reviewerAbstained: { type: 'boolean' },
            reviewNextStep: { type: 'string' },
            // ★★★ t29（§15.5）：**正式偏差单**（kind='deviation'）的载荷与清单。
            //   ★★★ t70（O1）：这里是**读侧同款字段占位** —— goal_item / goal_lifecycle / goal_contract
            //     **都不产出**这两个字段（偏差单由验收失败时自动登记，读侧走 goal_query what="status"）。
            //     以前这段注释写着「action="owe" + deviation」，与实现互相打架（goal_todo 永远不产它），
            //     现在改成实话：真正的**严格**声明在 {@link GOAL_QUERY_OUTPUT} 里（那边逐字对齐
            //     reduceDeviations 的 8 个产出键，少一个键宿主就判 invalid output）。
            deviation: { type: 'object' },
            deviations: { type: 'array', items: { type: 'object' } },
            // ★★ B层★★★-2：里程碑补证**锁死**时的结构化出路（A/B/C 三项，带 id 供上层渲染成点选卡）。
            //   ★ 加字段必须同步声明在这里 —— 宿主拿这份 schema 校验工具返回值，
            //     漏声明一个字段 = 整只工具在运行时报废（历史坑，t39 那次）。
            milestoneLock: {
                type: 'object',
                properties: {
                    attempts: { type: 'integer' },
                    maxAttempts: { type: 'integer' },
                    itemTitle: { type: 'string' },
                    milestoneTitle: { type: 'string' },
                    options: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', enum: [...MILESTONE_LOCK_OPTION_IDS] },
                                label: { type: 'string' },
                                summary: { type: 'string' },
                                how: { type: 'string' },
                                tool: { type: 'string' },
                            },
                            required: ['id', 'label', 'summary', 'how', 'tool'],
                            additionalProperties: false,
                        },
                    },
                },
                required: ['attempts', 'maxAttempts', 'itemTitle', 'milestoneTitle', 'options'],
                additionalProperties: false,
            },
            // ★★ 2026-11-22：**不再锁死**之后的到阈值状态。
            //   escalated=true 只表示「已经补证很多次、面板会有一条欠账」，
            //   **不表示**拒绝继续试：换一条不同的证据仍然照常验证 + 二审。
            escalated: { type: 'boolean' },
            // 这条里程碑（或这条验收）目前连续被拒了几次。
            rejections: { type: 'integer' },
            // ★ 只在这种情况下才是 true：这次的证据和之前被拒的那条**一模一样**，
            //   所以没跑命令、没调二审就退回了（不占补证次数）。
            repeatEvidence: { type: 'boolean' },
            // ★★ 2026-12-03：二审第三档 needs-human（只认二审主动说的「判不了」，不按次数自动升级）——
            //   这条里程碑**要人来定**，目标已停在「等你拍板」、不再空跑。
            //   ★ 加字段必须同步声明在这里（宿主按严格 schema 校验返回值，
            //     漏声明 = 整只工具在运行时报废，历史坑 t39）。
            waitingHuman: { type: 'boolean' },
            waitingHumanReason: { type: 'string' },
            // ★★ 甲方案①（2026-11-23）：验收员挂掉/未评审时的结构化标记。
            //   reviewerDown=true = 这条里程碑**没落完成**（证据没经过二审），
            //   debtId = 自动记的那条 owed 欠账（同里程碑只记一条）。
            //   ★ 加字段必须同步声明在这里（严格 schema 漏声明 = 工具运行时报废）。
            reviewerDown: { type: 'boolean' },
            debtId: { type: 'string' },
            // ★★★ B层★★-1：多条证据的**逐条结论**（每条一条）。
            //   ★ 加字段必须同步声明在这里：宿主拿这份 schema 校验工具返回值，
            //     漏声明一个字段 = 整只工具在运行时报废（历史坑，t39 那次）。
            evidenceResults: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        kind: { type: 'string', enum: [...EVIDENCE_ITEM_KINDS] },
                        label: { type: 'string' },
                        passed: { type: 'boolean' },
                        reason: { type: 'string' },
                        exitCode: { type: 'integer' },
                        env: { type: 'boolean' },
                    },
                    required: ['kind', 'label', 'passed', 'reason', 'exitCode', 'env'],
                    additionalProperties: false,
                },
            },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * 两个欠账工具**专用**的输出契约。
 *
 * ★ 为什么单独一份：欠账工具多返回几个字段（欠账 id / 状态 / 欠账清单），
 *   每一个都必须**写进 schema** —— 宿主拿这份 schema 校验工具返回值，
 *   漏写一个字段就可能在运行时炸。
 *
 * ★ `debts` 是**数组**（未清欠账清单）：goal_complete 拒绝时也会带它，
 *   免得模型只知道「有欠账」却不知道「欠的是哪几条」。
 */
const DEBT_TOOL_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            debtId: { type: 'string' },
            debtStatus: { type: 'string', enum: [...DEBT_STATES] },
            debtType: { type: 'string', enum: [...DEBT_KINDS] },
            openCount: { type: 'integer' },
            // ★ 账本健康标记（**只读**）：ok（读到了）/ missing（账本文件不存在）/
            //   unreadable（存在但读不出来或损坏）。
            //   ★ 为什么要有它：「本来就没有欠账」与「账本读不出来」在返回值上
            //     长得一样（都是 count=0）——主代理会因此对用户说「没有欠账」，
            //     而实际上数据可能丢了。**说「查过了、没有」比报错更危险**。
            ledgerHealth: { type: 'string', enum: ['ok', 'missing', 'unreadable'] },
            debts: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        type: { type: 'string', enum: [...DEBT_KINDS] },
                        content: { type: 'string' },
                        evidence: { type: 'string' },
                        dueHint: { type: 'string' },
                        status: { type: 'string', enum: [...DEBT_STATES] },
                    },
                    required: ['id', 'type', 'content', 'evidence', 'status'],
                    additionalProperties: true,
                },
            },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * ★★ task-23：`goal_settle_queue`（**直接销账**）能销成的状态。
 *
 * ★ 为什么只有 done / dropped：销账 = 这条待办**不再挂着**。
 *   `noted`（已并入目标）是**别的入口**（goal_route 的 append / replace）写的；
 *   `open`（还在排队）不是「销掉」——
 *   本工具只负责「这件事处理完了」与「这件事不做了」两种结局。
 */
export const QUEUE_SETTLE_STATUSES = Object.freeze(['done', 'dropped']);

/**
 * 「按什么挑中那条未完结事项」的**唯一真相**（schema 与产出侧都从它派生）。
 *
 * ★ 为什么必须有这个常量（2026-12-02 修真 bug）：产出侧在「前缀命中」时写
 *   `matchedBy = 'text-prefix'`，而两处 output schema 的 enum 只声明了 `['id', 'text']`
 *   —— 宿主的严格校验直接报 `value.matchedBy must be one of ["id","text"]`，
 *   **整个 goal_todo 工具当场报废**（不只是 settleQueue 那个动作）。
 *   实测：一次真实调用就这样失败了，而单测全绿（单测直接调函数、不过宿主 schema）。
 *
 * 口径：`id` 精确指定 / `text` 按相似度挑 / `text-prefix` 按前缀直接命中
 *   （前缀命中比相似更严，但不是完全一致 —— 分开报，调用方才知道这次是「凑上的」）。
 */
export const QUEUE_MATCHED_BY_VALUES = Object.freeze(['id', 'text', 'text-prefix']);

/**
 * ★★ task-23：`goal_settle_queue` 接受的字段（**逐项严查**：白名单外的字段一律拒）。
 *
 * ★ 与 `goal_settle`（欠账销账）同一个口径：多写一个字段就当没看见 →
 *   调用方以为自己销了，其实没销（账本会说假话）。
 */
export const QUEUE_SETTLE_ALLOWED_KEYS = Object.freeze(['id', 'text', 'status', 'reason']);

/**
 * ★★★ task-A-3：`goal_todo` 的三个动作（一个入口替代三个老工具）。
 *
 * ★ 为什么是这三个：它们是「待办」这一族的三件事 ——
 *   记一笔欠账（owe）/ 销一笔欠账（settle）/ 销一条待办（settleQueue）。
 *   ★ 查待办（debts）**不在这儿** —— 那是只读查询，第 2 组已经并进 `goal_query`。
 */
export const GOAL_TODO_ACTIONS = Object.freeze(['owe', 'settle', 'settleQueue']);

/**
 * ★★★ task-A-3：每个动作**各自**认哪些字段（白名单外的字段一律拒）。
 *
 * ★ 直接**复用**三个老工具各自的白名单常量（{@link OWE_ALLOWED_KEYS} /
 *   {@link SETTLE_ALLOWED_KEYS} / {@link QUEUE_SETTLE_ALLOWED_KEYS}）——
 *   不许另写一套：写第二套就会漂移（老工具改了字段，这里还按老的拒）。
 */
export const GOAL_TODO_ACTION_KEYS = Object.freeze({
    owe: OWE_ALLOWED_KEYS,
    settle: SETTLE_ALLOWED_KEYS,
    settleQueue: QUEUE_SETTLE_ALLOWED_KEYS,
});

/**
 * ★★★ task-A-4：goal_lifecycle 的三个动作（一个入口替代两个老工具）。
 *
 * ★ 为什么是这三个：它们是「目标生命周期」这一族的三件事 ——
 *   定契约（declare）/ 收尾（complete）/ 放弃收尾（abandon）。
 *   ★ abandon **不单独做一种 kind**（用户拍板「都算结束，另加一句话写原因」）：
 *     它走的是**同一条 complete 路**，靠 reason 区分 —— 账本里落的是 complete 记录。
 */
export const GOAL_LIFECYCLE_ACTIONS = Object.freeze(['declare', 'complete', 'abandon']);

/**
 * ★★★ task-A-4：declare 这一路认哪些字段（白名单外的字段一律拒）。
 *
 * ★ 与老 goal_lifecycle 的参数**逐项一致** —— 不许另写一套：写第二套就会漂。
 */
export const DECLARE_ALLOWED_KEYS = Object.freeze([
    'objective',
    'allow',
    'deny',
    'acceptance',
    'confirmReplace',
    'plainReason',
    'execDoc',
]);

/**
 * ★★★ task-A-4：complete / abandon 这一路认哪些字段（白名单外的字段一律拒）。
 *
 * ★ 与老 goal_complete 的参数**逐项一致**（reason / summary）。
 */
export const COMPLETE_ALLOWED_KEYS = Object.freeze(['reason', 'summary']);

/**
 * ★★★ task-A-4：每个动作**各自**认哪些字段（白名单外的字段一律拒）。
 */
export const GOAL_LIFECYCLE_ACTION_KEYS = Object.freeze({
    declare: DECLARE_ALLOWED_KEYS,
    complete: COMPLETE_ALLOWED_KEYS,
    abandon: COMPLETE_ALLOWED_KEYS,
});

/**
 * ★★★ task-A-5：goal_item 的三个动作（一个入口替代三个老工具）。
 *
 * ★ 为什么是这三个：它们是「记一条进展」这一族的三件事 ——
 *   勾某条验收完成（accept）/ 记一条进展（milestone）/ 记一轮（round）。
 *   ★ 这三个都**写账本**，但**都不改契约**（所以 goal_item 不进 CHANGELOG_SYNC_TOOLS）。
 */
export const GOAL_ITEM_ACTIONS = Object.freeze(['accept', 'milestone', 'round']);

/**
 * ★★★ task-A-5：accept 这一路认哪些字段（白名单外的字段一律拒）。
 *
 * ★ 与老 goal_accept 的参数**逐项一致** —— 不许另写一套：写第二套就会漂
 *   （老工具改了字段，这里还按老的拒）。
 *   ★ revoke / byUser 也在名单里：它们是老工具的正式参数（撤销勾选 / 用户当面确认），
 *     漏了这两个 = 合并入口比老工具少两个能力 ⇒ 不是「等价合并」。
 */
export const ACCEPT_ALLOWED_KEYS = Object.freeze([
    'index',
    'milestone',
    'evidence',
    'revoke',
    'reason',
    'byUser',
]);

/**
 * ★★★ task-A-5：milestone 这一路认哪些字段（与老 goal_milestone 的参数**逐项一致**）。
 */
export const MILESTONE_ALLOWED_KEYS = Object.freeze(['what', 'plainReason']);

/**
 * ★★★ task-A-5：round 这一路认哪些字段（与老 goal_round 的参数**逐项一致**）。
 */
export const ROUND_ALLOWED_KEYS = Object.freeze(['intent', 'outcome', 'blocker']);

/**
 * ★★★ task-A-5：每个动作**各自**认哪些字段（白名单外的字段一律拒）。
 *
 * ★ 三路的字段**互不重叠**（accept: index/milestone/evidence/revoke/reason/byUser；
 *   milestone: what/plainReason；round: intent/outcome/blocker）——
 *   所以 goal_item 的输入参数表是三份并起来，不会有同名不同义的键。
 */
export const GOAL_ITEM_ACTION_KEYS = Object.freeze({
    accept: ACCEPT_ALLOWED_KEYS,
    milestone: MILESTONE_ALLOWED_KEYS,
    round: ROUND_ALLOWED_KEYS,
});

/**
 * ★★★ task-A-6：goal_contract 的七个动作（一个入口替代 `goal_amend` + `goal_route`）。
 *
 * ★ 为什么是**平铺**的一组动作（不是「action 里套 action」）：
 *   `goal_route` 自己的参数就叫 `action`（值 append/queue/skip/reopen/add/replace）。
 *   如果做成 `goal_contract.action='amend'` 再套 `goal_route.action`，就成了
 *   「action 里套 action」—— 模型一定会用错（外层写 amend、内层不知道填什么）。
 *   ⇒ 本工具的 `action` **同时**容纳两套取值，**一个入口一次选一个动作**。
 *
 * ★ 取值与顺序（**固定**）：
 *   amend   —— 修订契约（老 goal_amend 那条路）；
 *   append / queue / skip / replace / reopen / add —— 路由（老 goal_route 那条路，
 *   **原样当作 goal_route 的 action 传下去**，一个值都不改）。
 *
 * ★ `ROUTE_ACTIONS` / `ROUTE_COMPLETED_ACTIONS` / `ROUTE_ALL_ACTIONS`
 *   **一个都没改**（它们被别处按语义引用）—— 本清单只是**并集**。
 */
export const GOAL_CONTRACT_ACTIONS = Object.freeze([
    'amend',
    'append',
    'queue',
    'skip',
    'replace',
    'reopen',
    'add',
]);

/**
 * ★★★ task-A-6：**六个路由动作**（不含 amend）—— 路由闸的「出口」就是它们。
 *
 * ★ 定义**在 rules.js**（那边是判「这次调用要不要被路由闸拦」的地方）——
 *   这里**原样再导出**，让调用方从 tools.js 也能拿到**同一个数组**
 *   （写第二份就会漂：闸那边认六个、工具那边认五个 ⇒ 出口被拦 ⇒ 死锁）。
 */
export { GOAL_CONTRACT_ROUTE_ACTIONS };

/**
 * ★★★ task-A-6：amend 这一路认哪些字段（白名单外的字段一律拒）。
 *
 * ★ 与老 goal_amend 的参数**逐项一致** —— 不许另写一套：写第二套就会漂。
 */
export const AMEND_ALLOWED_KEYS = Object.freeze([
    'reason',
    'objective',
    'allow',
    'deny',
    'acceptance',
    'appendMilestones',
    'confirmReplace',
    'execDoc',
    'plainReason',
]);

/**
 * ★★★ task-A-6：六个路由动作这一路认哪些字段（与老 goal_route 的参数**逐项一致**）。
 *
 * ★ `action` **在里面**：路由那六个动作要**原样**把 action 递给 handleRoute
 *   （它自己读 `args.action`）—— 摘掉就认不出是哪一路了。
 *   ★ amend 那一路的字段表里**没有** action（老 handler 认不得它，带过去会被拒）。
 */
export const ROUTE_ALLOWED_KEYS = Object.freeze([
    'action',
    'reason',
    'appendText',
    'replaceText',
    'reopenText',
    'addText',
]);

/**
 * ★★★ task-A-6：每个动作**各自**认哪些字段（白名单外的字段一律拒）。
 */
export const GOAL_CONTRACT_ACTION_KEYS = Object.freeze({
    amend: AMEND_ALLOWED_KEYS,
    append: ROUTE_ALLOWED_KEYS,
    queue: ROUTE_ALLOWED_KEYS,
    skip: ROUTE_ALLOWED_KEYS,
    replace: ROUTE_ALLOWED_KEYS,
    reopen: ROUTE_ALLOWED_KEYS,
    add: ROUTE_ALLOWED_KEYS,
});
/**
 * ★★★ task-A-5：三个老工具的**参数表**（模块级常量，**单一真相**）。
 *
 * ★ 为什么抽出来：合并后的 `goal_item` 要把三份参数表并成一张，
 *   老工具又必须**原样保留**（几十个测试文件直接调它们）。
 *   各写一份 = 两套必然漂移（老工具改了字段，合并入口还按老的收）⇒ 这里**共用同一份**。
 *
 * ★ 内容逐字照抄老工具的定义 —— 一个字都没改。
 */

/** 老 `goal_accept` 的参数表（逐字照抄）。 */
const ACCEPT_TOOL_PARAMS = {
    index: { type: 'integer', description: '第几条验收点（从 1 起，对应契约 acceptance 的顺序）。' },
    milestone: {
        oneOf: [
            { type: 'integer' },
            { type: 'string' },
        ],
        description: '可选：这条验收下面的**哪一个子里程碑**（序号从 1 起，或里程碑 id）。'
            + '不给 = 整条验收标完成（与从前行为完全一致）。'
            + '★ 一句话验收条目（没有自己的里程碑）有一个按标题派生的自动子项 id'
            + '（goal_query（what:"history"）的验收条目里看得到 autoItem.id）——带上它 = 标这一条验收本身。',
    },
    evidence: {
        // ★★★ B层★★-1（2026-11-22 用户拍板方案 B）：evidence 可以是**一条命令**，
        //   也可以是**一个数组**（多条证据、分项结论）。
        //   ★ 字符串那一支**一个字没改**（旧调用方零感知）；数组是新增的一支。
        //   ★ items 里**不写 additionalProperties:false** —— 让调用方多传的字段
        //     走到本插件自己的白名单校验（那边给的是「第几条、哪个字段」的人话）。
        oneOf: [
            { type: 'string' },
            {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        kind: {
                            type: 'string',
                            enum: [...EVIDENCE_ITEM_KINDS],
                            description: '这条证据怎么验：command（跑命令）/ file（查文件）/ record（查账本记录）/ semantic（语义断言，只由验收员判；默认「只用代码核对」下会被退回）/ byUser（用户当面确认）。',
                        },
                        command: { type: 'string', description: 'kind=command 时给：一条宿主能重跑的命令。' },
                        path: { type: 'string', description: 'kind=file 时给：文件路径（相对路径按命令执行目录算）。' },
                        expectContains: { type: 'string', description: 'kind=file/record 时给：文件里（或账本记录里）该有的那段文字。' },
                        claim: { type: 'string', description: 'kind=semantic 时给：待验收员判的那条断言（只许 semantic 用）。' },
                        label: { type: 'string', description: '这条证据的自称（可选；不写就用默认说法）。★ 自称只给人看，不会进验收员输入。' },
                    },
                    required: [],
                },
            },
        ],
        description: '可被宿主重跑的证据命令（退出码 0 = 通过）；'
            + '比如「node --test test/」。'
            + '撤销时不用给。'
            + '★ 可省略：省略时用契约里该里程碑写的命令（契约里也没写才失败）。'
            + '\n按要证明什么挑形式，顺序就是优先级：'
            + '\n① {kind:"file",path,expectContains} —— 文件里有这段文字。别为它写 grep（引号、正则、路径转义极易写错，实测这类命令几乎每次都要重试）'
            + '\n② {kind:"record",expectContains:[...]} —— 账本里有这条记录'
            + '\n③ {kind:"command",command} —— 只用于真跑程序（跑测试、跑脚本）'
            + '\n✗ 反例：为证明「配置里 max 是 10」写 grep -c "max: 10" src/x.js → 该用 ①'
            // ★★ 可照抄的证据模板落在这里（**参数 schema 的 description**）：
            //   工具 description 有 700 码点硬上限（test/tool-descriptions.test.mjs），
            //   装不下「三种形态 + 三条禁令」这段长规格 —— 长规格归参数说明（同样每轮可见）。
            + '\n' + EVIDENCE_TEMPLATE
            + '\n哪条没过会**逐条点名**，改那一条就行。',
    },
    revoke: { type: 'boolean', description: 'true = 撤销这条里程碑的完成标记（标错了/证据不匹配时用）。' },
    reason: { type: 'string', description: `撤销理由（撤销时必填，至少 ${REASON_MIN_LENGTH} 个字符）。` },
    // ★ 用户当面确认：用户本人刚说过「这条过了」时用，不需要证据、不走验收员。
    //   只有在用户这一轮真的发过话（10 分钟内）才生效 —— 模型不能替用户说「过了」。
    byUser: { type: 'boolean', description: 'true = 用户本人当面确认这条已完成（不需要 evidence，也不走验收员）。' },

};

/** 老 `goal_milestone` 的参数表（逐字照抄）。 */
const MILESTONE_TOOL_PARAMS = {
    what: { type: 'string', description: '干成了什么（一句话，进台账给面板显示）。' },
    plainReason: { type: 'string', description: '给非程序员看的一句话（可选）。' },

};

/** 老 `goal_round` 的参数表（逐字照抄）。 */
const ROUND_TOOL_PARAMS = {
    intent: { type: 'string', description: '这一轮想解决什么（一句话，原样进账本）。' },
    outcome: ROUND_OUTCOME_SCHEMA,
    blocker: { type: 'string', description: '卡在哪（可选，一句话）。' },

};


/**
 * `goal_settle_queue`（**直接销账**）专用的输出契约。
 *
 * ★ 为什么单独一份：它多返回几个字段（销掉的是哪条 / 相似度 / 当前还开着哪些），
 *   每一个都必须**写进 schema** —— 宿主拿这份 schema 校验工具返回值，
 *   漏写一个字段就可能在运行时炸（踩过的历史坑）。
 *
 * ★ `open` 是**当前还开着的**未完结条目（id + 文字前 30 字）：
 *   挑不中时要把它们列出来 —— 调用方据此改口或改用 id 精确指定，
 *   而不是面对一句「没找到」干瞪眼。
 */
const QUEUE_SETTLE_TOOL_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            // ★ **不许声明 goalId**（tools.test.mjs 会逐个工具查）：
            //   目标永远跟会话走，模型不许指定目标 —— 契约里出现 goalId 就是给模型开口子。
            //   （返回**值**里带 goalId 是全仓统一做法，与其它工具一致。）
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            revision: { type: 'integer' },
            message: { type: 'string' },
            // 销掉的是哪一条。
            settledId: { type: 'string' },
            settledStatus: { type: 'string', enum: [...QUEUE_SETTLE_STATUSES] },
            settledText: { type: 'string' },
            // ★ changed=false = 那条本来就已经是目标状态（没改、没写账本）。
            changed: { type: 'boolean' },
            // ★ 怎么挑中的：id（精确指定）/ text（按文字相似度）。
            matchedBy: { type: 'string', enum: [...QUEUE_MATCHED_BY_VALUES] },
            // 按文字挑时的相似度（按 id 挑时不带这个字段）。
            similarity: { type: 'number' },
            // ★ task-4：按文字挑时的**相似度阈值**（挑不中时也带这个字段 ——
            //   让调用方知道差多少、也能自己判断是「改口」还是「按 id 精确指定」）。
            minScore: { type: 'number' },
            // 当前还开着几条 / 分别是什么。
            openCount: { type: 'integer' },
            open: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        text: { type: 'string' },
                    },
                    required: ['id', 'text'],
                    additionalProperties: true,
                },
            },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * `goal_debts` 可用的**状态过滤值**（用户口径 + 底层状态）。
 *
 * ★ `settled` = 清掉了但**不是**豁免；`waived` = 豁免掉的（留痕那种）。
 */
export const DEBTS_QUERY_STATUSES = Object.freeze(['open', 'doing', 'settled', 'waived', 'done']);

/**
 * 状态过滤（**纯函数**：一条欠账 + 想要的状态 → 算不算命中）。
 *
 * @param {any} debt 归约后的欠账。
 * @param {string} wanted 想要的状态（DEBTS_QUERY_STATUSES 里的一个）。
 * @returns {boolean}
 */
export function matchesDebtQueryStatus(debt, wanted) {
    const state = String(debt?.status ?? 'open');
    const waived = String(debt?.waivedBy ?? '') !== '';
    if (wanted === 'open') return state === 'open' || state === 'doing';
    if (wanted === 'doing') return state === 'doing';
    if (wanted === 'settled') return state === 'done' && !waived;
    if (wanted === 'waived') return state === 'done' && waived;
    if (wanted === 'done') return state === 'done';
    return true;
}

/**
 * `goal_debts`（**只读查询**）专用的输出契约。
 *
 * ★ ★ 这里是**严格 schema**（`additionalProperties: false`）：
 *   宿主拿这份 schema 校验工具返回值 —— 少声明一个字段就可能在运行时炸
 *   （「X is not a declared property」），多返回一个字段同样会被拒。
 *   所以**返回值里有的字段，这里一个不落**。
 * ★ 每条欠账带 `anchor`（检索线索：会话 / 关键词 / 时间窗 / 事件序号）——
 *   拿它去 `session_event_search` 就能把当时的原文搜回来。
 */
/**
 * 单条欠账在输出里的字段形状（**严格 schema**：返回值里有的字段，这里一个不落）。
 *
 * ★ M14：主清单（`debts`）与「已并入已完成里程碑」（`coveredByMilestone`）**共用同一份形状** ——
 *   两个列表里装的**都是欠账**，区别只在于「这条还该不该继续挡路」。
 *   ★ 所以这里抽成一份常量：新增字段时只改一处，两个列表不会走样。
 */
const DEBT_ITEM_PROPERTIES = {
    id: { type: 'string' },
    kind: { type: 'string', enum: [...DEBT_KINDS] },
    content: { type: 'string' },
    evidence: { type: 'string' },
    createdAt: { type: 'integer' },
    status: { type: 'string', enum: [...DEBT_STATES] },
    source: { type: 'string' },
    sessionId: { type: 'string' },
    anchor: {
        type: 'object',
        properties: {
            sessionId: { type: 'string' },
            timeFrom: { type: 'integer' },
            timeTo: { type: 'integer' },
            eventTypes: { type: 'array', items: { type: 'string' } },
            toolName: { type: 'string' },
            targetHints: { type: 'array', items: { type: 'string' } },
            errorClass: { type: 'string' },
            textHints: { type: 'array', items: { type: 'string' } },
            seq: { type: 'integer' },
        },
        required: [
            'sessionId', 'timeFrom', 'timeTo', 'eventTypes',
            'toolName', 'targetHints', 'errorClass', 'textHints', 'seq',
        ],
        additionalProperties: false,
    },
    // ★★ t38（P0 真机事故）：下面四个字段**产出侧一直在塞**，schema 里却一个都没声明 ——
    //   本仓输出是严格 schema（additionalProperties: false），于是 `goal_debts`
    //   每次调用都被宿主判为「invalid output」而**完全报废**（真机报错原文：
    //   "value.debts[0].check" is not a declared property）。
    //   ★ 类型照产出侧的真实类型写（check 是字符串，其余三个是布尔），不凭猜。
    check: { type: 'string' },
    //   ★ `gone` 只有 temp-file 类欠账才会被塞上（见产出侧那段实时核对），
    //   所以它**不能进 required** —— 声明成可选布尔才是真实形状。
    settleable: { type: 'boolean' },
    isTempDoc: { type: 'boolean' },
    gone: { type: 'boolean' },
    // ★ M14：这条欠账挂靠的验收里程碑（可选；没挂就是空串）+ 它是不是已被「已完成的里程碑」覆盖。
    //   ★ 不进 required：老账本里没有这个字段时它就是空串，产出侧永远会填。
    milestone: { type: 'string' },
    covered: { type: 'boolean' },
    //   ★ `coveredBy` 只在 coveredByMilestone 那份列表里出现（写清它并进了哪条验收）。
    coveredBy: { type: 'string' },
};

const DEBT_ITEM_REQUIRED = ['id', 'kind', 'content', 'evidence', 'createdAt', 'status', 'source', 'sessionId', 'anchor', 'check', 'settleable', 'isTempDoc'];

/**
 * 单条**异常提醒**在输出里的字段形状（**严格 schema**：返回值里有的字段，这里一个不落）。
 *
 * ★ ★ 为什么不复用 {@link DEBT_ITEM_PROPERTIES}：
 *   那份的 `kind` 是 `enum: [...DEBT_KINDS]`（四类欠账：承诺 / 欠交付 / 尾巴 / 临时文件），
 *   而「异常提醒」的类型是 `anomaly`（2026-11-26 用户拍板，**不在**那四类里）。
 *   把它塞进 debts → 清单里一条越界，**整次输出**被严格 schema 拒掉
 *   （宿主报 `invalid output`）→ **整只工具报废**，模型一条欠账都读不出来。
 *   真机读数：70 个会话、265 条越界记录（2026-11-28）。
 *   所以这里**单独一份**，`kind` 固定为 `anomaly`。
 *
 * ★ 其余字段与欠账同形（两份形状必须逐字对齐 —— 改一处记得改另一处）。
 */
const ANOMALY_ITEM_PROPERTIES = {
    id: { type: 'string' },
    kind: { type: 'string', enum: [ANOMALY_KIND] },
    content: { type: 'string' },
    evidence: { type: 'string' },
    createdAt: { type: 'integer' },
    status: { type: 'string', enum: [...DEBT_STATES] },
    source: { type: 'string' },
    sessionId: { type: 'string' },
    anchor: {
        type: 'object',
        properties: {
            sessionId: { type: 'string' },
            timeFrom: { type: 'integer' },
            timeTo: { type: 'integer' },
            eventTypes: { type: 'array', items: { type: 'string' } },
            toolName: { type: 'string' },
            targetHints: { type: 'array', items: { type: 'string' } },
            errorClass: { type: 'string' },
            textHints: { type: 'array', items: { type: 'string' } },
            seq: { type: 'integer' },
        },
        required: [
            'sessionId', 'timeFrom', 'timeTo', 'eventTypes',
            'toolName', 'targetHints', 'errorClass', 'textHints', 'seq',
        ],
        additionalProperties: false,
    },
    check: { type: 'string' },
    settleable: { type: 'boolean' },
    isTempDoc: { type: 'boolean' },
    gone: { type: 'boolean' },
    milestone: { type: 'string' },
    covered: { type: 'boolean' },
    coveredBy: { type: 'string' },
};

const ANOMALY_ITEM_REQUIRED = ['id', 'kind', 'content', 'evidence', 'createdAt', 'status', 'source', 'sessionId', 'anchor', 'check', 'settleable', 'isTempDoc'];

/**
 * 「目标全做完了，接下来要不要开新目标」的**引导文案**。
 *
 * ★ 这是**引导**（docs/model-guidance-first.md 第 0 节：先引导，后上闸），**不是闸**：
 *   它只是一段给模型看的建议 —— 不拦任何工具调用、不改任何状态，模型照做或忽略都可以。
 * ★ 文案里**不写威胁句**：威胁句只会把模型推去「找绕路的办法」，而不是去把事做完。
 * ★ 什么时候给：见 `handleStatus` —— 有契约 + 验收全做完 + 这场会话还有没清的欠账；
 *   其余情况一律 `''`（空串，**不是** null、**不是**缺字段）。
 */
const NEW_GOAL_PROMPT = '目标全部完成。'
    + '去 goal_query（what:"debts"）看看还剩哪些没做完的事，挑 1–2 条最相关、最要紧的问用户要不要开个新目标来做。'
    + '用户说不用，就把那几条逐条 goal_todo({action:"settle", how:"waive", why:"用户确认不用做"}) 关掉 —— 关掉之后就不会再提醒了。';

/**
 * 这场会话**还没清**的欠账（**只读**：不写账本）。
 *
 * ★ 口径与 `goal_debts` 面板里 `status='open'` 的过滤**完全一致** ——
 *   所以这里直接调同一个过滤器 `matchesDebtQueryStatus(debt, 'open')`，
 *   而不是自己另写一套「什么算未清」：两处分叉 = 面板看到的和模型看到的对不上。
 * ★ 拿不到就当没有（空数组）：读不出来 ≠ 有欠账，更不该因此让仪表盘报错。
 *
 * @param {any} debts 欠账服务（`createDebtService` 的返回值）。
 * @param {string} goalId 哪一场会话。
 * @returns {Promise<Array<any>>}
 */
async function unsettledDebts(debts, goalId) {
    if (!debts || typeof debts.list !== 'function') return [];
    let rows = [];
    try {
        rows = await debts.list(goalId);
    } catch {
        return [];
    }
    if (!Array.isArray(rows)) return [];
    return rows.filter((debt) => matchesDebtQueryStatus(debt, 'open'));
}

/**
 * `goal_status`（只读仪表盘）的输出契约。
 *
 * ★ 严格 schema（`additionalProperties: false`）：**返回值里有的字段，这里一个不落** ——
 *   漏写一个字段，宿主拿这份 schema 校验工具返回值时就可能炸
 *   （「X is not a declared property」），而且单测往往发现不了。
 *
 * 字段口径（与 handler 的 JSDoc 一致）：
 *   - `scope`：查的是哪一场会话的目标（**只读**，查一次不动账本）。
 *   - `hasContract`：这个会话有没有目标契约（没有 declare/amend 记录 → false，**不报错**）。
 *   - `revision`：契约的修订号（账本里最后一条 declare/amend 的 revision）。
 *   - `doneCount` / `totalCount`：**计数单元**的完成数 / 总数。
 *   - `progress`：`totalCount === 0 ? 0 : Math.round(doneCount / totalCount * 100)`（0~100 的整数）。
 *   - `items`：验收条目清单（`index` 从 1 开始），每条带自己的里程碑清单。
 *   - `newGoalPrompt`：验收全做完、但这场会话还有没清的欠账时，给模型的一句**引导**
 *     （问用户要不要开新目标）。其余情况一律 `''`（空串，**不是** null、**不是**缺字段）。
 *     它只是建议，**不拦任何工具调用、不改任何状态**。
 *     ★ 这句引导会由下面的 `render` 写进渲染文本 —— 宿主只把 render 的产物交给模型，
 *     光有字段模型看不见（`dsh-tools/src/pipeline.ts` createSuccessResult → content = render(...)）。
 */
/**
 * ★★★ task-A-2：`goal_query` 的输出契约（一个入口、三种返回形状）。
 *
 * ★ 为什么顶层是 `additionalProperties: true`（**不是**严格模式）：
 *   `what` 决定走哪条路 —— status（进度仪表盘）/ history（契约台账）/ debts（欠账清单），
 *   三条路的返回字段**完全不同**。用严格 schema（`additionalProperties: false`）的话，
 *   另外两条路会当场报「X is not a declared property」而整只工具报废
 *   （本仓踩过这个坑，见 {@link GOAL_CLAIM_OUTPUT} 的同一段说明）。
 *   ⇒ 顶层放开（跟 GOAL_CLAIM_OUTPUT 同一个做法），该声明的字段照样声明。
 *
 * ★ **不许声明 `goalId`** —— 目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标（`test/tools.test.mjs` 明令禁止）。
 */
const GOAL_QUERY_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string' },
            message: { type: 'string' },
            // —— ① status 那条路（进度仪表盘）——
            scope: { type: 'string' },
            hasContract: { type: 'boolean' },
            revision: { type: 'integer' },
            objective: { type: 'string' },
            doneCount: { type: 'integer' },
            totalCount: { type: 'integer' },
            progress: { type: 'integer' },
            newGoalPrompt: { type: 'string' },
            // ★★ 第九组：goal_history 下线后，它的返回字段必须在这里声明——
            //   goal_query(what:"history") 与它共用同一个 handler，产出照样带这两个键；
            //   不声明 = 那道「枚举是唯一真相」的守卫失去检查对象（t30 / t40 事故就是这么来的）。
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            collectors: { type: 'object' },
            items: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        index: { type: 'integer' },
                        title: { type: 'string' },
                        done: { type: 'boolean' },
                        // ★★★ task-A-2 收口：trigger（用户原话）必须**声明在 schema 里** ——
                        //   以前 goal_status 明令声明过它；合并成 goal_query 时不要漏。
                        trigger: { type: 'string' },
                        milestones: {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: {
                                    title: { type: 'string' },
                                    done: { type: 'boolean' },
                                },
                                required: ['title', 'done'],
                                additionalProperties: false,
                            },
                        },
                    },
                    required: ['index', 'title', 'done', 'milestones', 'trigger'],
                    additionalProperties: false,
                },
            },
            // —— ② history 那条路（契约台账）——
            count: { type: 'integer' },
            contract: { type: 'object' },
            acceptance: { type: 'array', items: { type: 'object' } },
            acceptanceSummary: { type: 'string' },
            entries: { type: 'array', items: { type: 'object' } },
            waived: { type: 'array', items: { type: 'string' } },
            // ★★★ t29（施工总纲 §15.5）：**正式偏差单**（status 那条路一起摆出来，便于复审）。
            //   deviations         —— 这个会话提过的全部偏差单（**严格**节点：下面 8 个键逐字对齐
            //                         reduceDeviations 的产出，少一个键宿主就判 invalid output；
            //                         t70：同一张单的「提出 + 结案」在读侧已合成一条）；
            //   deviationsReadable —— false = 账本读不出来（**空数组不等于「从来没有」**，
            //                         不给这个标记就会把「读失败」说成「没有待复审的偏差单」）。
            deviations: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        at: { type: 'integer' },
                        revision: { type: 'integer' },
                        reason: { type: 'string' },
                        compensation: { type: 'string' },
                        dueAt: { type: 'integer' },
                        status: { type: 'string', enum: [...DEVIATION_STATUSES] },
                        createdAt: { type: 'integer' },
                        overdue: { type: 'boolean' },
                    },
                    required: ['at', 'revision', 'reason', 'compensation', 'dueAt', 'status', 'createdAt', 'overdue'],
                    additionalProperties: false,
                },
            },
            deviationsReadable: { type: 'boolean' },
            // —— ③ debts 那条路（欠账清单）——            // ★★★ task-A-2 收口：这三个数组必须**逐条严格声明**，不能只写 { type:'object' }。
            //   理由：它们原来属于独立工具 goal_debts 的 DEBTS_QUERY_OUTPUT（严格 schema，
            //   每条欠账的 DEBT_ITEM_PROPERTIES 都显式列出）。合并成 goal_query 时漏搬 →
            //   测试里「把 check 声明删掉 → 守卫必须红」那几条守卫就失效了，
            //   anomalies 塞回 debts 也不会被拦。这里把声明整份搬过来。
            total: { type: 'integer' },
            ledgerHealth: { type: 'string', enum: ['ok', 'missing', 'unreadable'] },
            debts: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: DEBT_ITEM_PROPERTIES,
                    required: DEBT_ITEM_REQUIRED,
                    additionalProperties: false,
                },
            },
            coveredByMilestone: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: DEBT_ITEM_PROPERTIES,
                    required: DEBT_ITEM_REQUIRED,
                    additionalProperties: false,
                },
            },
            // ★ anomalies 必须用 ANOMALY_* 那套声明：它的 kind 是 'anomaly'，
            //   不在 DEBT_KINDS 里 —— 用 DEBT_ITEM_PROPERTIES 会被 enum 挡下（实测报错：
            //   value.anomalies[0].kind: "anomaly" 不在 enum 里）。
            anomalies: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: ANOMALY_ITEM_PROPERTIES,
                    required: ANOMALY_ITEM_REQUIRED,
                    additionalProperties: false,
                },
            },
        },
        // ★ 不设 required：三条路（status / history / debts）返回的键**完全不同**，
        //   写死 required 会让另外两条路被判 invalid output（已经踩过：status 路没有 status 键）。
        //   newGoalPrompt 由 status 路的产出侧保证**永远有值**（空串而不是缺字段）。
        additionalProperties: true,
    },
    // ★ render 的签名是 `(args, value)`，返回值必须是**内容数组**（不是字符串）。
    //   宿主会用一份「最小样例值」调 render（那里面没有本工具的字段），
    //   所以这里不能假设 value.items / value.debts 一定存在 —— 缺了就退化成一句人话。
    render: (args, value) => {
        const what = String(args?.what ?? '').trim();
        // ★★★ task-A-2 收口：status 那条路**逐字保持**已下线的 goal_status 老渲染 ——
        //   （1）每条验收带上它的 trigger（用户原话）；
        //   （2）newGoalPrompt 非空时写进渲染文本（宿主只把 render 产物交给模型，
        //       光有字段模型看不见）；空的时候一个字都不加，老输出逐字不变。
        //   ★ 判定用「有 items」而不只靠 what：宿主会用一份最小样例值调 render，
        //     那里面没有 what，但也不能报错。
        if (what === 'status' || Array.isArray(value?.items)) {
            const doneCount = Number(value?.doneCount ?? 0);
            const totalCount = Number(value?.totalCount ?? 0);
            const progress = Number(value?.progress ?? 0);
            const objective = String(value?.objective ?? '').trim();
            const items = Array.isArray(value?.items) ? value.items : [];
            const lines = [
                objective === '' ? '（这个会话还没有目标契约）' : `目标：${objective}`,
                `完成度：${doneCount}/${totalCount}（${progress}%）`,
            ];
            for (const item of items) {
                const milestones = Array.isArray(item?.milestones) ? item.milestones : [];
                const trigger = String(item?.trigger ?? '').trim();
                const head = `${item?.done === true ? '[x]' : '[ ]'} ${item?.index ?? ''}. ${String(item?.title ?? '')}`;
                const headWithTrigger = trigger === '' ? head : `${head}（用户原话：${trigger}）`;
                lines.push(milestones.length === 0
                    ? headWithTrigger
                    : `${headWithTrigger}\n    ${milestones.map((one) => `${one?.done === true ? '[x]' : '[ ]'} ${String(one?.title ?? '')}`).join('\n    ')}`);
            }
            const prompt = String(value?.newGoalPrompt ?? '').trim();
            if (prompt !== '') lines.push(prompt);
            return [{ type: 'text', text: lines.join('\n') }];
        }
        const message = String(value?.message ?? '').trim();
        if (message !== '') return [{ type: 'text', text: message }];
        if (Array.isArray(value?.debts)) {
            return [{ type: 'text', text: `未清欠账 ${value.debts.length} 条` }];
        }
        if (Array.isArray(value?.entries)) {
            return [{ type: 'text', text: `契约流水 ${value.entries.length} 条` }];
        }
        const doneCount = Number(value?.doneCount ?? 0);
        const totalCount = Number(value?.totalCount ?? 0);
        const progress = Number(value?.progress ?? 0);
        return [{ type: 'text', text: `完成度：${doneCount}/${totalCount}（${progress}%）` }];
    },
};

/**
 * ★★★ task-A-3：`goal_todo` 的输出契约（一个入口、三种返回形状）。
 *
 * ★ 为什么顶层是 `additionalProperties: true`（**不是**严格模式）：
 *   `action` 决定走哪条路 —— owe（记欠账）/ settle（销欠账）/ settleQueue（销待办），
 *   三条路的返回字段**完全不同**（与 {@link GOAL_QUERY_OUTPUT} 同一个做法：
 *   用严格 schema 的话，另外两条路会当场报「X is not a declared property」而整只工具报废）。
 *
 * ★ **不许声明 `goalId`** —— 目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标（`test/tools.test.mjs` 明令禁止）。
 */
const GOAL_TODO_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string' },
            message: { type: 'string' },
            // —— ① owe / settle 那条路（DEBT_TOOL_OUTPUT 的形状）——
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            debtId: { type: 'string' },
            debtStatus: { type: 'string', enum: [...DEBT_STATES] },
            debtType: { type: 'string', enum: [...DEBT_KINDS] },
            openCount: { type: 'integer' },
            ledgerHealth: { type: 'string', enum: ['ok', 'missing', 'unreadable'] },
            debts: { type: 'array', items: { type: 'object' } },
            // —— ② settleQueue 那条路（QUEUE_SETTLE_TOOL_OUTPUT 的形状）——
            revision: { type: 'integer' },
            settledId: { type: 'string' },
            settledStatus: { type: 'string', enum: [...QUEUE_SETTLE_STATUSES] },
            settledText: { type: 'string' },
            changed: { type: 'boolean' },
            matchedBy: { type: 'string', enum: [...QUEUE_MATCHED_BY_VALUES] },
            similarity: { type: 'number' },
            minScore: { type: 'number' },
            open: { type: 'array', items: { type: 'object' } },
            // —— ③ 正式偏差单（deviation）**不走 goal_todo** ——
            //   ★★★ t70（O1）：这两处声明以前写着「action="owe" + deviation」，但 goal_todo
            //     **永远不产出**这两个字段（偏差单由验收锁死时自动登记，见 recordDeviationAtLock）
            //     —— 声明与实现互相打架，schema-guard 也会一直记「声明了但没产出」的漂移。
            //   ⇒ 删掉这两处声明（运行期无害：宽松节点，宿主本来就不拒；但它会误导读代码的人）。
            //   ★ 偏差单的**读侧**形状在 {@link GOAL_QUERY_OUTPUT} 里（goal_query what="status" 产出），
            //     那里是**严格**节点（少一个键就整只工具报废），逐字对齐 reduceDeviations 的产出。
        },
        additionalProperties: true,
    },
    // ★ render 的签名是 `(args, value)`，返回值必须是**内容数组**（不是字符串）。
    //   宿主会用一份「最小样例值」调 render（那里面没有本工具的字段），
    //   所以这里不能假设 value.debts / value.open 一定存在 —— 缺了就退化成一句人话。
    render: (_args, value) => {
        const message = String(value?.message ?? '').trim();
        if (message !== '') return [{ type: 'text', text: message }];
        if (Array.isArray(value?.debts)) {
            return [{ type: 'text', text: `未清欠账 ${value.debts.length} 条` }];
        }
        if (Array.isArray(value?.open)) {
            return [{ type: 'text', text: `当前还开着 ${value.open.length} 条待办` }];
        }
        return [{ type: 'text', text: '待办已处理' }];
    },
};

/**
 * `goal_complete` **专用**的输出契约。
 *
 * ★ 为什么单独一份：完成动作比其它四个工具多返回几个字段
 *   （状态 / 完成时刻 / 完成原因 / 原生目标那边的结果 / 是否降级），
 *   每一个都必须**写进 schema** —— 宿主拿这份 schema 校验工具返回值，
 *   漏写一个字段就可能在运行时炸（「X is not a declared property」）。
 *
 * ★ `native` 的形状固定成 `{ status, reason, phase }`：
 *   - `status`：`completed`（原生目标已一并结掉）/ `skipped`（没有可结的，如实说原因）/
 *     `degraded`（原生侧出问题了 —— **不许假称成功**）；
 *   - `reason`：机器码（`no-native-goal` / `not-root-agent` / …）；
 *   - `phase`：原生目标收尾后的 phase（拿不到就是空串）。
 */
const GOAL_COMPLETE_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'error'] },
            message: { type: 'string' },
            revision: { type: 'integer' },
            kind: { type: 'string', enum: [...LEDGER_ALL_KINDS] },
            state: { type: 'string', enum: [...GOAL_STATES] },
            at: { type: 'integer' },
            reason: { type: 'string' },
            summary: { type: 'string' },
            // ★★ #85：目标完成后把「未完结事项（新想法）」摆出来逐项裁决（空数组 = 没有）。
            //   ★ 输出 schema 是严格模式：新增字段必须在这里声明，否则整次调用会报
            //     "X is not a declared property" 而报废。
            pendingIdeas: { type: 'array', items: { type: 'object' } },
            ideasCount: { type: 'integer' },
            // ★★ #85 补充：疑似「后来已经做过」的那批（**只标注，不销账** —— 账本状态没动过）。
            //   ★ 输出 schema 是严格模式：这两个字段**必须**在这里声明，否则整次调用会报
            //     "doneIdeas is not a declared property" 而报废。
            //   ★ reason 只有两个值：'near-done'（near 命中的验收已做完）/ 'title-match'（原文与已完成标题互含）。
            doneIdeas: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        text: { type: 'string' },
                        reason: { type: 'string' },
                        matched: { type: 'string' },
                    },
                    required: ['id', 'text', 'reason', 'matched'],
                    additionalProperties: false,
                },
            },
            doneIdeasCount: { type: 'integer' },
            // ★★ t30（M14）：采集器四维计数（缺哪维一眼看得见；kind enum 见 LEDGER_ALL_KINDS）。
            collectors: { type: 'object' },
            degraded: { type: 'boolean' },
            // ★ 未清欠账清单（拒绝完成时带上）：模型据此知道「欠的是哪几条」。
            debts: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        type: { type: 'string', enum: [...DEBT_KINDS] },
                        content: { type: 'string' },
                        evidence: { type: 'string' },
                        dueHint: { type: 'string' },
                        status: { type: 'string', enum: [...DEBT_STATES] },
                    },
                    required: ['id', 'type', 'content', 'evidence', 'status'],
                    additionalProperties: true,
                },
            },
            native: {
                type: 'object',
                properties: {
                    status: { type: 'string', enum: ['completed', 'skipped', 'degraded'] },
                    reason: { type: 'string' },
                    phase: { type: 'string' },
                },
                required: ['status'],
                additionalProperties: false,
            },
            // ★★ t83：验收没过时的**逐条差额**（模型据此知道还差哪几个里程碑）。
            pendingMilestones: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        item: { type: 'integer' },
                        itemTitle: { type: 'string' },
                        id: { type: 'string' },
                        title: { type: 'string' },
                    },
                    required: ['item', 'id'],
                    additionalProperties: false,
                },
            },
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * ★★★ task-A-4：goal_lifecycle **专用**的输出契约。
 *
 * ★ 为什么单独一份：declare（定契约）与 complete / abandon（收尾）两条路的返回字段
 *   **完全不同**（与 GOAL_TODO_OUTPUT 同一个做法）：用严格 schema 的话，
 *   另外一条路会当场报「X is not a declared property」而整只工具报废。
 *   所以顶层 additionalProperties: true，该声明的字段照样声明。
 *
 * ★ **不许声明 goalId** —— 目标永远跟会话走（goalIdOf(exec)），
 *   模型不能指定目标（test/tools.test.mjs 明令禁止）。
 */
const GOAL_LIFECYCLE_OUTPUT = {
    schema: {
        type: 'object',
        properties: {
            ...GOAL_TOOL_OUTPUT.schema.properties,
            ...GOAL_COMPLETE_OUTPUT.schema.properties,
        },
        required: ['ok', 'status', 'message'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * ★★★ task-A-5：`goal_item` 的输出契约（一个入口、三种返回形状）。
 *
 * ★ 为什么顶层是 `additionalProperties: true`（**不是**严格模式）：
 *   `action` 决定走哪条路 —— accept（勾里程碑）/ milestone（记进展）/ round（记一轮），
 *   三条路的返回字段**完全不同**（与 {@link GOAL_LIFECYCLE_OUTPUT} 同一个做法：
 *   用严格 schema 的话，另外两条路会当场报「X is not a declared property」而整只工具报废）。
 *
 * ★ ★★ `evidence` 这一项**故意不声明**（同一个 key，两条路**类型不同**）：
 *   accept 那条路返回的是**字符串**（证据摘要，如「3 条证据全过」）；
 *   round 那条路返回的是**对象**（writes / edits / commandsOk … 那些计数）。
 *   声明任何一种都会让另外一条路当场报「invalid output」——
 *   顶层 additionalProperties: true ⇒ 不声明 = 不校验，两条路都过。
 *
 * ★ **不许声明 `goalId`** —— 目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标（`test/tools.test.mjs` 明令禁止）。
 */
const GOAL_ITEM_OUTPUT = {
    schema: {
        type: 'object',
        properties: (() => {
            // ★ 复用 GOAL_TOOL_OUTPUT 已声明的那一份（accept / milestone 两条路共用），
            //   再补上 round 那条路独有的字段。
            const props = { ...GOAL_TOOL_OUTPUT.schema.properties };
            delete props.evidence;
            return {
                ...props,
                // —— milestone 那条路 ——
                what: { type: 'string' },
                plain: { type: 'string' },
                // —— round 那条路 ——
                round: { type: 'integer' },
                intent: { type: 'string' },
                outcome: ROUND_OUTCOME_SCHEMA,
                effectiveOutcome: ROUND_OUTCOME_SCHEMA,
                suspicious: { type: 'boolean' },
                note: { type: 'string' },
                blocker: { type: 'string' },
                streak: { type: 'integer' },
                streakIntent: { type: 'string' },
            };
        })(),
        // ★ 只要求 `ok`：round 那条路成功时**不返回** status / message
        //   （老 goal_round 一直是这样 —— 声明成必填会让它当场报「missing required」）。
        required: ['ok'],
        additionalProperties: true,
    },
    render: (_args, value) => {
        const message = String(value?.message ?? '').trim();
        if (message !== '') return [{ type: 'text', text: message }];
        if (value?.ok === false) return [{ type: 'text', text: '这条进展没记上' }];
        if (value?.round !== undefined) {
            return [{
                type: 'text',
                text: `第 ${Number(value.round)} 轮已记账：${String(value.intent ?? '')} → ${String(value.outcome ?? '')}`,
            }];
        }
        if (typeof value?.what === 'string' && value.what !== '') {
            return [{ type: 'text', text: `已记一条进展：${value.what}` }];
        }
        return [{ type: 'text', text: '已记一条进展' }];
    },
};

/**
 * ★★★ task-A-6：`goal_contract` 的输出契约（一个入口、七种返回形状）。
 *
 * ★ 为什么顶层是 `additionalProperties: true`（**不是**严格模式）：
 *   `action` 决定走哪条路 —— amend（修订契约）与那六个路由动作（append / queue /
 *   skip / replace / reopen / add）的返回字段**不完全一样**
 *   （与 {@link GOAL_ITEM_OUTPUT} 同一个做法：用严格 schema 的话，另外一条路会当场报
 *   「X is not a declared property」而整只工具报废）。
 *
 * ★ **不许声明 `goalId`** —— 目标永远跟会话走（`goalIdOf(exec)`），
 *   模型不能指定目标（`test/tools.test.mjs` 明令禁止）。
 */
const GOAL_CONTRACT_OUTPUT = {
    schema: {
        type: 'object',
        // ★ 复用 GOAL_TOOL_OUTPUT 已声明的那一份（两个老工具本来就用同一份），
        //   顶层放开、只要求 `ok`（比老工具的 ['ok','status','message'] 更松 ⇒ 不会更严）。
        properties: { ...GOAL_TOOL_OUTPUT.schema.properties },
        required: ['ok'],
        additionalProperties: true,
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.message ?? JSON.stringify(value)) }],
};

/**
 * 欠账服务（**模型侧与面板侧共用同一份逻辑**）。
 *
 * ★ 为什么要抽出来：写欠账有两条入口 ——
 *   ① 模型调 goal_owe / goal_settle；
 *   ② 面板在页面上勾掉一条 / 新增一条（走状态路由写回）。
 *   两边**必须**是同一套判定（证据必填、临时文件要核对路径不存在），
 *   各写一份迟早漂 —— 所以收口在这里，两边都调它。
 *
 * @param {{ledger: any, logger?: any, now?: () => number, pathExists?: (target: string) => boolean}} deps
 * @returns {{
 *   list: (sessionId: string) => Promise<any[]>,
 *   open: (sessionId: string) => Promise<any[]>,
 *   add: (input: {sessionId: string, type: string, content: string, evidence: string, dueHint?: string, source?: string}) => Promise<{ok: boolean, error?: string, debtId?: string, debt?: any}>,
 *   settle: (input: {sessionId: string, id: string, action: string, source?: string}) => Promise<{ok: boolean, error?: string, status?: string, debt?: any}>,
 * }}
 */
/**
 * ★★ t52：**跨会话写锁**（任务级单锁 + 无限等待 + 释放后通知）。
 *
 * 用户立的三条硬口径（原话）：
 *   1. **无限等待**：持有者活着就一直等，**不许用超时砍掉合法占用**。
 *   2. **判据是「持有者还在不在」，不是「等了多久」**：会话结束 / 任务终结 / 进程消失 → 立即释放并通知排队方。
 *   3. **动手那一刻**才占锁；`inScope` 只用来确定锁的范围。
 *
 * 结构（队长定的，不要改）：
 *   - **锁的单位 = 任务**：键 = `<仓库根绝对路径>|<任务 id>`，范围 = 该任务的 inScope。
 *     为什么不是逐文件：逐文件会死锁（A 持 X 等 Y、B 持 Y 等 X）；任务级天然无死锁。
 *   - **冲突** = 别的会话的写入路径落在我的锁范围内（路径必须归一化成「仓库根 + 相对路径」，
 *     **不许只用文件名** —— 否则不同仓库里的同名文件会误判）。
 *   - **只管跨会话**：同会话成员之间不锁（任务图已经管了），否则会自己卡自己。
 *
 * ★★ 存活探测 ≠ 业务超时（这两件事必须分开，别混成「等太久就抢锁」）：
 *   `LOCK_HEARTBEAT_MS` **只用来判断持有进程是否还活着**（心跳停了 = 进程没了 → 立刻释放）；
 *   它**绝不会**因为「等得久了」而释放别人合法的锁 —— 持有者活着就一直等，哪怕 90 分钟、几小时。
 */

/** ★★ t52：能拦的写工具 → 它的路径参数名。**只有这类工具能被拦截**。 */
export const WRITE_TOOL_PATH_KEYS = Object.freeze({
    write: 'file_path',
    edit: 'file_path',
});

/**
 * ★★ t52：**存活探测**窗口（毫秒）。心跳 = 持有者进程还在的证明。
 *
 * ★ 这不是业务超时：它只回答「持有者还活着吗」，不回答「等太久了要不要抢」。
 */
export const LOCK_HEARTBEAT_MS = 30 * 1000;

/** ★★ t52：锁相关文案前缀（面板与拒绝信息共用）。 */
export const LOCK_NOTICE_PREFIX = '【写锁】';

/**
 * ★★ t52：把一次写入归一化成「仓库根 + 仓库内相对路径」。
 *
 * @param {string} repoRoot 仓库根（绝对路径）。
 * @param {string} filePath 工具收到的 file_path（可能是绝对路径，也可能是相对路径）。
 * @returns {{root: string, rel: string}} 归一化结果（root 统一正斜杠、无尾斜杠、小写盘符）。
 */
export function normalizeRepoPath(repoRoot, filePath) {
    const root = String(repoRoot ?? '').replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
    let rel = String(filePath ?? '').replace(/\\/gu, '/').trim();
    const cwdRoot = String(repoRoot ?? '').replace(/\\/gu, '/').replace(/\/+$/u, '');
    if (rel.toLowerCase().startsWith(`${root}/`)) {
        rel = rel.slice(root.length + 1);
    } else if (cwdRoot !== '' && rel.toLowerCase().startsWith(`${cwdRoot.toLowerCase()}/`)) {
        rel = rel.slice(cwdRoot.length + 1);
    }
    rel = rel.replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '');
    return { root, rel };
}

/**
 * ★★ t52：这条写入路径是否落在某个 inScope 条目里（支持目录前缀）。
 *
 * @param {string} rel 归一化后的相对路径（小写比较）。
 * @param {string} scopeEntry inScope 条目（workspace 相对路径，可能是文件，也可能是目录）。
 * @returns {boolean} true = 落在范围内。
 */
export function pathWithinScope(rel, scopeEntry) {
    const target = String(rel ?? '').replace(/\\/gu, '/').replace(/^\.\//u, '').toLowerCase();
    const scope = String(scopeEntry ?? '').replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '').toLowerCase();
    if (target === '' || scope === '') return false;
    if (target === scope) return true;
    // 目录前缀：`src/` 覆盖 `src/a.js`；`src` 也一样（真机里两种写法都有）。
    return target.startsWith(`${scope}/`);
}

/**
 * ★★ t52：这次写入是否与某把锁冲突。
 *
 * @param {object} hold 锁。
 * @param {{root: string, rel: string}} normalized 归一化后的写入路径。
 * @returns {boolean} true = 冲突。
 */
export function lockCovers(hold, normalized) {
    if (!hold || !normalized) return false;
    // ★ 仓库根必须相同：不同仓库根下的同名文件**不冲突**。
    if (String(hold.repoRoot ?? '') === '' || String(hold.repoRoot) !== normalized.root) return false;
    const scope = Array.isArray(hold.scope) ? hold.scope : [];
    // 范围为空 = 这把锁不覆盖任何东西（不给全仓库上锁，避免一锁锁死所有人）。
    return scope.some((entry) => pathWithinScope(normalized.rel, entry));
}

/**
 * ★★ t52：建一个进程内的锁仓（不落账本、不新增 kind；进程没了锁自然就没了）。
 *
 * @returns {{holds: Map<string, any>, pending: object[]}} 锁仓。
 */
export function createLockStore() {
    return { holds: new Map(), pending: [] };
}

/**
 * ★★ t52：申请写锁（任务级：同一任务只持一把；成功过就不再申请）。
 *
 * @param {any} store 锁仓。
 * @param {{repoRoot: string, sessionId: string, taskId: string, member?: string, filePath: string, scope?: string[], now?: number}} request 申请。
 * @returns {{ok: boolean, hold?: object, holder?: object, notice?: string, queued?: object|null}} 结果。
 */
export function acquireWriteLock(store, request = {}) {
    const now = Number(request.now) || Date.now();
    const sessionId = String(request.sessionId ?? '');
    const taskId = String(request.taskId ?? '');
    const repoRoot = String(request.repoRoot ?? '').replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
    const scope = Array.isArray(request.scope) ? request.scope.map((entry) => String(entry)) : [];
    const normalized = normalizeRepoPath(request.repoRoot, request.filePath);
    const key = `${repoRoot}|${taskId}`;
    // ① 这个任务已经持有锁 → 直接放行（B：同一任务内后续写入不用再申请）。
    const mine = store.holds.get(key);
    if (mine) {
        mine.heartbeatAt = now;
        return { ok: true, hold: mine, queued: null };
    }
    // ② 找冲突：**别的会话**的锁覆盖这条路径。
    for (const hold of store.holds.values()) {
        if (String(hold.sessionId) === sessionId) continue; // E：同会话不锁
        if (!lockCovers(hold, normalized)) continue;
        const entry = {
            sessionId,
            taskId,
            member: String(request.member ?? ''),
            path: normalized.rel,
            repoRoot: normalized.root,
            holderKey: hold.key,
            holderTaskId: hold.taskId,
            holderSessionId: hold.sessionId,
            at: now,
        };
        const duplicate = store.pending.some((item) => item.sessionId === entry.sessionId
            && item.taskId === entry.taskId
            && item.path === entry.path
            && item.holderKey === entry.holderKey);
        if (!duplicate) store.pending.push(entry);
        return { ok: false, holder: hold, notice: formatLockConflict(hold, normalized, entry), queued: entry };
    }
    // ③ 没人跟它抢 → 占锁。
    const hold = {
        key,
        repoRoot,
        sessionId,
        taskId,
        member: String(request.member ?? ''),
        scope,
        since: now,
        heartbeatAt: now,
    };
    store.holds.set(key, hold);
    return { ok: true, hold, queued: null };
}

/**
 * ★★ t52：拒绝文案（必须含：持有者是谁 + 锁范围 + 「已为你排队」）。
 *
 * @param {object} hold 持有者。
 * @param {{root: string, rel: string}} normalized 归一化路径。
 * @param {object} pending 排队条目。
 * @returns {string} 拒绝文案。
 */
export function formatLockConflict(hold, normalized, pending) {
    const who = String(hold?.member ?? '') !== ''
        ? `${hold.member}（会话 ${hold.sessionId} · 任务 ${hold.taskId}）`
        : `会话 ${hold?.sessionId ?? '?'} · 任务 ${hold?.taskId ?? '?'}`;
    const scope = Array.isArray(hold?.scope) ? hold.scope : [];
    const hint = '已为你排队，收到通知再改，先做别的';
    return `${LOCK_NOTICE_PREFIX} ${normalized?.rel ?? '?'} 现在被 ${who} 占着，`
        + `锁范围：${scope.length === 0 ? '（空）' : scope.join('、')}。`
        + `同一个文件同一时刻只让一个会话改，${hint}。`;
}

/**
 * ★★ t52：释放某把锁，并**给排队方发通知**（队列条目清除）。
 *
 * @param {any} store 锁仓。
 * @param {string} key 锁键。
 * @param {string} reason 释放原因（任务终结 / 会话结束 / 进程消失）。
 * @param {number} [now] 当前时间。
 * @returns {{released: object|null, notices: object[]}} 释放掉的锁 + 通知。
 */
export function releaseHold(store, key, reason = '', now = Date.now()) {
    const hold = store.holds.get(key);
    if (!hold) return { released: null, notices: [] };
    store.holds.delete(key);
    const notices = [];
    store.pending = store.pending.filter((entry) => {
        if (entry.holderKey !== key) return true;
        notices.push({
            toSessionId: entry.sessionId,
            taskId: entry.taskId,
            member: entry.member,
            path: entry.path,
            releasedAt: now,
            reason: String(reason ?? ''),
            text: `${LOCK_NOTICE_PREFIX} ${entry.path} 已释放（任务 ${hold.taskId} 结束：${reason || '已终结'}），可以继续。`,
        });
        return false; // ★ 队列条目清除
    });
    return { released: hold, notices };
}

/**
 * ★★ t52：按会话释放（会话结束 → 它持有的锁全放）。
 *
 * @param {any} store 锁仓。
 * @param {string} sessionId 会话。
 * @param {string} reason 原因。
 * @param {number} [now] 当前时间。
 * @returns {object[]} 通知。
 */
export function releaseBySession(store, sessionId, reason = '', now = Date.now()) {
    const notices = [];
    for (const [key, hold] of [...store.holds.entries()]) {
        if (String(hold.sessionId) !== String(sessionId)) continue;
        notices.push(...releaseHold(store, key, reason, now).notices);
    }
    return notices;
}

/**
 * ★★ t52：按任务释放（任务终结 → 它那把锁放掉）。
 *
 * @param {any} store 锁仓。
 * @param {string} taskId 任务。
 * @param {string} reason 原因。
 * @param {number} [now] 当前时间。
 * @returns {object[]} 通知。
 */
export function releaseByTask(store, taskId, reason = '', now = Date.now()) {
    const notices = [];
    for (const [key, hold] of [...store.holds.entries()]) {
        if (String(hold.taskId) !== String(taskId)) continue;
        notices.push(...releaseHold(store, key, reason, now).notices);
    }
    return notices;
}

/**
 * ★★ t52：**孤儿释放**（三条路都靠「持有者还在不在」，不靠等了多久）。
 *
 * ① 任务终结 / ② 会话结束：由 `releaseByTask` / `releaseBySession` 主动调用；
 * ③ 进程消失：心跳超时（`LOCK_HEARTBEAT_MS`）——**这是存活探测，不是业务超时**。
 *
 * ★ 心跳只管「活着没」，**永远不会因为等得久就抢走别人合法的锁**。
 *
 * @param {any} store 锁仓。
 * @param {{aliveSessions?: Iterable<string>, now?: number, heartbeatMs?: number}} [options] 活性信息。
 * @returns {{released: object[], notices: object[]}} 被判定为孤儿而释放的锁 + 通知。
 */
export function sweepOrphanHolds(store, { aliveSessions = null, now = Date.now(), heartbeatMs = LOCK_HEARTBEAT_MS } = {}) {
    const alive = aliveSessions === null ? null : new Set([...aliveSessions].map((id) => String(id)));
    const released = [];
    const notices = [];
    for (const [key, hold] of [...store.holds.entries()]) {
        const sessionGone = alive !== null && !alive.has(String(hold.sessionId));
        const processGone = Number(now) - Number(hold.heartbeatAt) > Number(heartbeatMs);
        const reason = sessionGone ? '会话已结束' : (processGone ? '持有进程已消失（心跳超时）' : '');
        if (reason === '') continue;
        const result = releaseHold(store, key, reason, now);
        if (result.released) released.push(result.released);
        notices.push(...result.notices);
    }
    return { released, notices };
}

/**
 * ★★ t52：给面板 / 路由用的只读快照。
 *
 * @param {any} store 锁仓。
 * @returns {{holds: object[], pending: object[], shellBypassNote: string}} 快照。
 */
export function lockStatus(store) {
    const holds = [...(store?.holds?.values?.() ?? [])].map((hold) => ({
        key: hold.key,
        sessionId: hold.sessionId,
        taskId: hold.taskId,
        member: hold.member,
        scope: [...hold.scope],
        since: hold.since,
        heartbeatAt: hold.heartbeatAt,
    }));
    const pending = (store?.pending ?? []).map((entry) => ({ ...entry }));
    return {
        holds,
        pending,
        // ★ 局限如实说：只有 write / edit 这类带 file_path 的工具能被拦；shell 里改文件绕得过。
        shellBypassNote: '只有 write / edit 这类带 file_path 的工具会被拦；在 bash / pwsh 里跑脚本改文件绕得过锁（没有物理强制层）。',
    };
}

/**
 * ★★ t52：这条写入要不要申请锁（拿工具名 + 参数判）。
 *
 * @param {string} toolName 工具名。
 * @param {object} args 工具参数。
 * @returns {string} 要检查的路径（空串 = 这个工具管不着）。
 */
export function writePathOf(toolName, args = {}) {
    const key = WRITE_TOOL_PATH_KEYS[String(toolName ?? '')];
    if (!key) return '';
    const value = args?.[key];
    return typeof value === 'string' ? value.trim() : '';
}

export function createDebtService({
    ledger,
    logger = console,
    now = () => Date.now(),
    pathExists = defaultPathExists,
} = {}) {
    if (!ledger || typeof ledger.debts !== 'function' || typeof ledger.append !== 'function') {
        throw new Error('欠账服务需要一个账本（ledger）');
    }
    /**
     * 这个会话的欠账清单（归约后的）。
     *
     * ★ 端口返回的不是数组（某些端口形态会返回 undefined）→ **统一成空数组**：
     *   否则调用方的 `.length` / `.map` 会当场炸（真机上 goal_debts 就是这么崩的）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any[]>}
     */
    const list = async (sessionId) => {
        const rows = await ledger.debts(sessionId);
        return Array.isArray(rows) ? rows : [];
    };

    /**
     * 这个会话**未清**的欠账。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any[]>}
     */
    const open = async (sessionId) => openDebts(await list(sessionId));

    /**
     * 记一条欠账（**证据必填**；不合格就返回 error，不写账本）。
     *
     * @param {{sessionId: string, type: string, content: string, evidence: string, dueHint?: string, source?: string, check?: string, milestone?: string, anchor?: object|null}} input
     * @returns {Promise<{ok: boolean, error?: string, debtId?: string, debt?: any}>}
     */
    const add = async ({ sessionId, type, content, evidence, dueHint = '', source = 'model', check = '', milestone = '', anchor = null }) => {
        let normalized;
        try {
            normalized = normalizeDebtInput({ type, content, evidence, dueHint, check, milestone });
        } catch (error) {
            return { ok: false, error: `欠账记不下来：${error?.message ?? error}（本次没有写入账本）` };
        }
        let existing = [];
        try {
            existing = await list(sessionId);
        } catch (error) {
            // ★ 账本读不出来（文件坏了 / 端口炸了）→ 说人话，**不写账本**。
            return {
                ok: false,
                error: `欠账记不下来：账本读不出来（${error?.message ?? error}）—— 本次没有写入账本`,
            };
        }
        const at = now();
        const id = makeDebtId(existing.length + 1, at);
        const entry = await ledger.append({
            goalId: sessionId,
            // ★ 欠账**不占修订号**（契约四段一个字都没改）。
            revision: await ledger.currentRevision(sessionId),
            at,
            kind: 'owe',
            reason: normalized.content,
            by: source === 'panel' ? 'user' : (source === 'auto' ? 'auto' : 'model'),
            // ★ M14：里程碑挂靠的**落盘载体**（entry 级 `plain`）。
            //   账本对欠账载荷是**逐字段白名单**的（src/ledger.js normalizeDebtPayload），
            //   直接写在 debt.milestone 上的值落盘时会被丢掉 → 挂靠必须走这个载体。
            //   空串 = 没挂里程碑 → 不写这个字段，账本一个字都不多。
            plain: debtMilestoneCarrier(normalized.milestone),
            debt: {
                id,
                type: normalized.type,
                content: normalized.content,
                evidence: normalized.evidence,
                dueHint: normalized.dueHint,
                status: 'open',
                source,
                // ★ `check` 必须**落盘**：它是去重键的一半（见 newAutoDebts）。
                //   不落盘 → 账本里那条的 check 是空串 → 每轮都判成「新的」→ 刷屏。
                check: normalized.check,
                // ★ 挂靠的里程碑（可选）：这条欠账并入契约里的哪条验收。
                //   空串 = 没挂 → goal_debts 永远把它留在主清单里。
                milestone: normalized.milestone,
                // ★ 检索锚点（拿它能搜回当时的上下文；没有就是空锚点）。
                anchor: normalizeAnchor(anchor),
            },
        });
        logger?.debug?.(`[dsh-goal-contract] 记了一条欠账 ${id}（${normalized.type}）`);
        return { ok: true, debtId: id, debt: entry.debt, at };
    };

    /**
     * 处理一条欠账（done / doing / reopen）。
     *
     * @param {{sessionId: string, id: string, action: string, source?: string}} input
     * @returns {Promise<{ok: boolean, error?: string, status?: string, debt?: any}>}
     */
    const settle = async ({ sessionId, id, action, why = '', source = 'model' }) => {
        const debtId = typeof id === 'string' ? id.trim() : '';
        if (debtId === '') {
            return { ok: false, error: '需要写清处理的是哪一条（id 不能为空）' };
        }
        if (!DEBT_SETTLE_ACTIONS.includes(action)) {
            return {
                ok: false,
                error: `how 必须是 ${DEBT_SETTLE_ACTIONS.join(' / ')}`
                    + '（done = 清掉了 / doing = 在做了 / reopen = 撤销清账）',
            };
        }
        const debts = await list(sessionId);
        const debt = debts.find((item) => item.id === debtId);
        if (!debt) {
            return { ok: false, error: `这个会话没有 id 为 ${debtId} 的欠账（先用 goal_query（what:"history"）或面板看一眼 id）` };
        }
        // ★ 豁免（waive）：「我认了，保留」—— 必须写清理由（没有理由的豁免等于凭空消失一条账）。
        //   ★ 豁免**不再核对临时文件还在不在**（那正是死路：文件留着也能过），
        //   ★ 但会**留痕**（谁 / 什么时候 / 为什么都进账本），并且可以 reopen 撤销。
        //   ★ ★ **模型自己豁免的必须写清理由**（模型不能自己编一个「用户说的」理由），
        //     而且面板上会标成「待你确认」；
        //     **用户自己在面板上豁免的，理由可以留空**（可以为空，但**不许自动填一句假理由**）。
        const waiveReason = typeof why === 'string' ? why.trim() : '';
        const fromPanel = source === 'panel';
        if (action === 'waive' && !fromPanel && waiveReason.length < DEBT_WAIVE_REASON_MIN) {
            return {
                ok: false,
                error: `豁免这条欠账要写清为什么（why 至少 ${DEBT_WAIVE_REASON_MIN} 个字符）`
                    + '——「我认了，保留」也得有个说法，本次没有写入账本。',
            };
        }
        if (action === 'done' && debt.type === 'temp-file') {
            // ★ 已清必须**能核对**：临时文件类的核对口径就是「那个路径已经不在了」。
            //   文件还在 → 不许说清掉了。删除仍由用户确认，本功能不自动删。
            const target = String(debt.evidence ?? '').trim();
            if (target !== '' && pathExists(target)) {
                return {
                    ok: false,
                    error: (debt.check === 'temp-doc' || isTempDocPath(target)
                        ? `这条欠账的临时文档还在（${target}）：先删掉（或挪走）再清账。`
                        : `这条欠账的临时文件还在（${target}）：先删掉（或挪走）再清账。`)
                        + '删除这一步仍要你自己确认 —— 本功能只记录，不会替你删东西。',
                };
            }
        }
        const at = now();
        // ★★ 2026-11-06 修（P3 真根因）：结算后应该是什么状态，**必须在写账本之前算好**。
        //
        //   以前这里 `status: 'open'` 是硬编码的，而真正的状态在 append 之后才算出来、
        //   只拿去打了一行日志 —— 于是**每条 settle 记录写进账本时状态还是 open**。
        //   归约（openDebts 只认 status !== 'done'）于是永远认为它没清，
        //   面板上「豁免/清账」点了也没用，欠账数量只增不减。
        //
        //   真机上观察到的证据（账本里同一条欠账的 3 条记录）：
        //     kind=owe    status=open  waivedBy=
        //     kind=settle status=open  waivedBy=model   ← 豁免了，状态却没变
        //     kind=settle status=open  waivedBy=model
        const nextStatus = (action === 'done' || action === 'waive')
            ? 'done'
            : (action === 'doing' ? 'doing' : 'open');
        await ledger.append({
            goalId: sessionId,
            revision: await ledger.currentRevision(sessionId),
            at,
            kind: 'settle',
            reason: action === 'waive'
                ? `waive（豁免）：${debt.content}｜原因：${waiveReason}`
                : `${action}：${debt.content}`,
            by: source === 'panel' ? 'user' : (source === 'auto' ? 'auto' : 'model'),
            debt: {
                id: debtId,
                type: debt.type,
                content: debt.content,
                evidence: debt.evidence,
                dueHint: debt.dueHint,
                // ★ 挂靠的里程碑原样带过来（结算不解除挂靠；归约时以最后一次记录为准）。
                milestone: typeof debt.milestone === 'string' ? debt.milestone : '',
                status: nextStatus,
                action,
                settleHow: action,
                // ★ 豁免留痕：谁 / 什么时候 / 为什么。
                waivedBy: action === 'waive' ? (fromPanel ? 'user' : 'model') : '',
                waivedAt: action === 'waive' ? at : 0,
                waiveReason: action === 'waive' ? waiveReason : '',
                // ★ 模型自己豁免的 → **待用户确认**（面板上单列显示，不与用户豁免混在一起）。
                waivePending: action === 'waive' && !fromPanel,
            },
        });
        const status = (action === 'done' || action === 'waive')
            ? 'done'
            : (action === 'doing' ? 'doing' : 'open');
        logger?.debug?.(`[dsh-goal-contract] 欠账 ${debtId} → ${status}`);
        // ★ 2026-11-06 真机回归：以前这里直接返回**输入的那个 debt 对象**，
        //   它身上的 `settleHow` 还是旧的（豁免时是空串）→ 调用方据此判定
        //   「已清账 vs 已豁免」，于是**豁免也被说成「已清账」**，
        //   用户看不出这条到底是删掉了还是留痕豁免了。这里把结论跟着返回。
        return { ok: true, status, debt: { ...debt, settleHow: action, status } };
    };

    return { list, open, add, settle };
}

/**
 * 工具调用属于哪个目标（一次会话一份契约）。
 *
 * ★ 2026-11-11（goal-route-gate 复核 · R4）：**全插件统一成一个取法** ——
 *   以前这里自己取一遍（`agent.session.id → agent.id → sessionId → session.id`），
 *   闸那边（index.js 的 sessionIdOf）又是另一套顺序 → 宿主形状一变，
 *   闸认到的会话和工具认到的会话**不是同一个** → 「有闸无出口」的死锁。
 *   现在两边都走 rules.js 的 {@link sessionIdFrom}。
 *   ★ 顺带修掉一个隐患：老顺序把 `agent.id` 排在 `sessionId` 前面 ——
 *     而 `agent.id` 是**子代理**的 id（不是会话 id）→ 子代理的账本会落到另一本账上。
 *
 * ★ 兜底不变：取不到就落 `DEFAULT_GOAL_ID`（工具总得有个落点；
 *   路由闸的出口另有一条安全阀：取不到会话 id 就**明确失败**，不猜）。
 *
 * @param {any} exec 宿主的执行上下文。
 * @returns {string}
 */
export function goalIdOf(exec = {}) {
    const id = sessionIdFrom(exec);
    return id === '' ? DEFAULT_GOAL_ID : id;
}

/**
 * 契约的一行中文摘要。
 * @param {any} contract
 * @returns {string}
 */
function contractLine(contract) {
    if (!contract) return '（无）';
    const parts = [];
    if (String(contract.objective ?? '').trim() !== '') parts.push(`目标：${contract.objective}`);
    if ((contract.allow?.length ?? 0) > 0) parts.push(`允许：${contract.allow.join('、')}`);
    if ((contract.deny?.length ?? 0) > 0) parts.push(`禁止：${contract.deny.join('、')}`);
    if ((contract.acceptance?.length ?? 0) > 0) {
        // ★★ t83：验收可能是两层对象数组 —— 取**标题**拼这一行（别把对象拼成 [object Object]）。
        parts.push(`验收：${acceptanceTitles(contract.acceptance).join('、')}`);
    }
    return parts.length > 0 ? parts.join('；') : '（空）';
}

/**
 * 时刻格式化（本地时区，`YYYY-MM-DD HH:MM:SS`）—— 工具返回消息里用。
 *
 * @param {number} at epoch 毫秒。
 * @returns {string} 坏值 → 「（时刻未知）」。
 */
function formatMoment(at) {
    const stamp = Number(at);
    if (!Number.isFinite(stamp) || stamp <= 0) return '（时刻未知）';
    const date = new Date(stamp);
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 跑证据命令的超时（毫秒）。超过就按失败处理 —— 挂死比失败更难排查。
 */
export const EVIDENCE_TIMEOUT_MS = 180000;

/** 证据命令的输出上限（字节）：超了按失败处理，不让一条命令把内存撑爆。 */
export const EVIDENCE_MAX_BUFFER_BYTES = 4 * 1024 * 1024;

/** 证据命令的长度上限（字符）。 */
export const EVIDENCE_COMMAND_MAX_CHARS = 4096;

/**
 * 证据命令里**一律拒绝**的 shell 元字符。
 *
 * ★ 为什么拒（安检 high，`tools.js:673`）：命令串来自模型（外部值），
 *   而 `exec` 会把整条串交给 shell 解释 —— 一个 `;` 或 `&` 就能在后面
 *   再挂一条命令。证据命令的正常用法是「一条命令」，用不到这些符号。
 *
 * ★★ 为什么**必须有裸 `&`**（2026-11-09 verifier 复核判出的 high）：
 *   原来的表里只有 `'&&'`，而 `String.includes('&&')` **匹配不到单个 `&`**。
 *   本插件在 Windows 上跑，`exec` 走的是 cmd.exe，而 **cmd.exe 的命令分隔符
 *   正是单个 `&`**（`a & b` 依次执行两条）—— 也就是说 `node -e "1" & node -e "…"`
 *   能通过检查并两条都执行，「一次只跑一条命令」这个承诺在它实际运行的平台上
 *   根本不成立。裸 `&` 必须在表里，且要排在 `'&&'` **之后**（否则报错文案会把
 *   `&&` 说成 `&`，不够具体）。
 *
 * ★★ 取舍：这里用 **naive `includes`（fail-closed）**，不做引号感知扫描。
 *   代价是引号里的合法 `&` 也会被拒 —— 典型的就是带查询参数的 URL
 *   （`curl "https://x/y?a=1&b=2"`）。明知会误拒，仍然这么选，理由三条：
 *   ① **cmd.exe 与 sh 的引号/转义规则不同**（cmd 用 `^` 转义、`%VAR%` 展开、
 *      双引号内也不是完全原样；sh 用 `\`、`'`、`"` 三套），写一个状态机要同时
 *      正确覆盖两套，**猜错一处就等于开了一个绕过口** —— 而绕过口比误拒危险得多；
 *   ② 旁边的 `>` / `<` 本来就是 naive 判的，混着两种口径只会让人误判哪条真生效；
 *   ③ 证据命令的正规写法本来就是「一条命令 + 参数」，需要组合就落成脚本文件
 *      （`node ./scripts/check.mjs`），而不该在命令行里拼。误拒的出口清楚、可操作。
 *   所以拒绝文案必须**教人怎么改写**（见 {@link checkEvidenceCommand}）。
 *
 * ★ 判据是**白名单思维的反面**：不猜它想干什么，出现就拒跑并说清原因。
 */
export const EVIDENCE_FORBIDDEN_TOKENS = Object.freeze([
    // ★ '&&' 必须排在 '&' 前面：先命中更具体的那个，文案才说得准。
    '&&', '&',
    ';', '||', '|', '$(', '${', '`', '>', '<', '\n', '\r', '\u0000',
]);

/**
 * 跑之前先**静态检查**一条证据命令（纯函数，不执行任何东西）。
 *
 * @param {unknown} command 要检查的命令串。
 * @returns {{ok: boolean, reason: string}} `ok=false` 时 `reason` 是给人看的中文。
 */
export function checkEvidenceCommand(command) {
    if (typeof command !== 'string' || command.trim() === '') {
        return { ok: false, reason: '证据命令是空的' };
    }
    if (command.length > EVIDENCE_COMMAND_MAX_CHARS) {
        return {
            ok: false,
            reason: `证据命令太长（${command.length} 字符，上限 ${EVIDENCE_COMMAND_MAX_CHARS}）`,
        };
    }
    for (const token of EVIDENCE_FORBIDDEN_TOKENS) {
        if (command.includes(token)) {
            return {
                ok: false,
                reason: `证据命令里不许出现 shell 元字符「${token}」——一次只跑一条命令，`
                    + '而且不许把多条命令拼在命令行里（cmd.exe 下 `&` 就是命令分隔符）。'
                    + '要组合请写成脚本文件再由 node 跑（例如 node ./scripts/check.mjs）；'
                    + '带查询参数的网址（`?a=1&b=2` 里的 `&`）也会被一并拒掉 —— '
                    + '把网址写进脚本的常量里，或改用单参数写法，不要放在命令行里。',
            };
        }
    }
    return { ok: true, reason: '' };
}

/**
 * 子进程「根本没起来」时才会出现的错误码。
 *
 * ★ 这三个都**不是**「这条证据证明为假」，而是「这台机器 / 这个会话不让跑」：
 *   EPERM / EACCES = 权限（受限权限的会话、宿主沙箱、杀毒拦了子进程）；
 *   ENOENT = 程序本身不在（命令写错 / PATH 不对），同样没证伪任何东西。
 *   把它们算成「补证失败」是错的 —— 两次就把里程碑锁死，而模型一次都没真证伪过。
 */
export const EVIDENCE_ENV_CODES = Object.freeze(['EPERM', 'EACCES', 'ENOENT']);

/**
 * 把一次证据执行的**失败**归成三类（纯函数：不跑命令、不看时间、可单测）。
 *
 * - `ok`      ：没有错误（根本没失败）。
 * - `env`     ：**子进程没起来**（error.code 是 EPERM / EACCES / ENOENT）——
 *               不算补证失败、不写 reject、不占补证次数。
 * - `timeout` ：宿主中止（error.killed 为真或带 signal）—— 仍算失败，但文案要说清是超时。
 * - `failed`  ：**有退出码**（命令跑起来了，自己返回非 0）—— 行为保持不变。
 *
 * ★ 判据顺序是故意的：先看「起没起来」（字符串 code），再看「是不是被中止」，
 *   最后才是「跑完但失败」（数字 exitCode）。反过来的话，超时（killed + code=null）
 *   会被错归成 failed，env 类会被数字码吞掉。
 *
 * @param {any} error exec 回调里的 error（可为 null）。
 * @returns {{kind: 'ok'|'env'|'timeout'|'failed', code: string}}
 */
export function classifyEvidenceFailure(error) {
    if (!error) return { kind: 'ok', code: '' };
    const raw = error?.code;
    if (typeof raw === "string" && EVIDENCE_ENV_CODES.includes(raw)) {
        return { kind: 'env', code: raw };
    }
    const killed = error?.killed === true;
    const signal = typeof error?.signal === 'string' ? error.signal : '';
    if (killed || signal !== '') {
        return { kind: 'timeout', code: typeof raw === 'string' ? raw : signal };
    }
    return { kind: 'failed', code: typeof raw === 'string' ? raw : '' };
}

/**
 * **由宿主亲自**跑一条证据命令，拿真实退出码。
 *
 * ★ 为什么必须由宿主跑（2026-11-06 用户定的规矩）：
 *   「这个插件不能有纯自觉的部分」。里程碑是否完成不能由模型自称 ——
 *   模型那句「我跑过了测试」是不可核对的；**退出码是可核对的**。
 *
 * ★ 为什么不用 execSync：同步会卡住宿主事件循环，而证据命令可能跑几十秒。
 *
 * ★ 为什么必须过 shell（而不是 execFile + argv）：证据命令里常有引号包住的
 *   带空格路径（Windows 上尤其多），自己拆 argv 得自己实现一套引号规则，
 *   拆错就把正常命令跑坏。所以**保留 shell，但把注入面挡在前面**：
 *   先过分字符黑名单（{@link checkEvidenceCommand}），再带上超时与输出上限。
 *   残余风险与「模型本来就能跑命令」同源，不新增权限 —— 这一点已记进
 *   `.security-scan-baseline.json` 供评审。
 *
 * @param {string} command 要跑的命令（走系统 shell，Windows 上是 pwsh/cmd）。
 * @param {string} cwd 工作目录（空 → 进程默认目录）。
 * ★ 返回值除 `exitCode` / `output` 外还带**失败分类**（2026-11-09 修「里程碑更新不了」）：
 *   `failureKind`（ok/env/timeout/failed）、`envFailed`（子进程没起来）、
 *   `timedOut`（被宿主中止）、`errorCode`（原始错误码）。
 *   没有它们，调用方**只能**看 exitCode —— 于是「命令没跑起来」和「命令证明为假」
 *   长得一模一样，两次就被记成「补证 2 次失败」把里程碑锁死。
 *
 * ★ M5（2026-11-09）：除 `output`（合并版）外，**另外单独给 `stdout` / `stderr` 原文** ——
 *   「拒绝时把真实输出回给调用方」不能只给一坨合并文本，否则分不清是命令打印的还是系统报的错。
 *   截断由 {@link evidenceOutputOf} 做，这里不丢信息。
 *
 * @returns {Promise<{exitCode: number, output: string, stdout: string, stderr: string, failureKind: string, envFailed: boolean, timedOut: boolean, errorCode: string}>} 退出码 + 合并输出 + 两路原始输出 + 失败分类。
 */
export function runEvidenceCommand(command, cwd) {
    return new Promise((resolve) => {
        const check = checkEvidenceCommand(command);
        if (!check.ok) {
            // 黑名单拒跑**不是**环境问题：这条命令本身不该跑，算一次真失败。
            resolve({
                exitCode: 1,
                output: `拒绝执行：${check.reason}`,
                // ★ M5：stdout / stderr **分开**回传（合并输出只留给人读）。
                stdout: '',
                stderr: `拒绝执行：${check.reason}`,
                failureKind: 'failed',
                envFailed: false,
                timedOut: false,
                errorCode: 'BLACKLISTED',
            });
            return;
        }
        try {
            exec(
                command,
                {
                    cwd: cwd && cwd !== '' ? cwd : undefined,
                    timeout: EVIDENCE_TIMEOUT_MS,
                    maxBuffer: EVIDENCE_MAX_BUFFER_BYTES,
                    windowsHide: true,
                    // ★ 这里**故意不写 `shell: true`**（2026-11-09 verifier 复核 F3）：
                    //   `exec` 本来就是「起一个 shell 再跑这条串」，`shell` 选项对它是
                    //   空操作 —— 留着会让人误以为「不开 shell 就安全」，那是个假的
                    //   安全开关。真正的开关是上面的 {@link checkEvidenceCommand} 黑名单。
                    //   ⚠ 将来若重构成 `execFile(prog, args, { shell: true })`，扫描器会
                    //   直接把这一处从 high 升成 **blocker**（程序名可外部选择时更糟），
                    //   别以为只是换个 API。
                },
                (error, stdout, stderr) => {
                    const merged = `${stdout ?? ''}${stderr ?? ''}`.trim();
                    if (error) {
                        const rawCode = error?.code;
                        const exitCode = typeof rawCode === 'number' ? rawCode : 1;
                        // ★ 失败必须**分类**（env / timeout / failed）：
                        //   「子进程没起来」和「命令跑了但退出码非 0」是两件完全不同的事，
                        //   混成一个 exitCode 就会把环境问题算成补证失败（用户看到的就是里程碑锁死）。
                        const verdict = classifyEvidenceFailure(error);
                        resolve({
                            exitCode,
                            output: merged === '' ? String(error?.message ?? error) : merged,
                            // ★ M5：**原始** stdout / stderr 各留一份（截断由 evidenceOutputOf 做）。
                            stdout: String(stdout ?? ''),
                            stderr: String(stderr ?? '') || (merged === '' ? String(error?.message ?? error) : ''),
                            failureKind: verdict.kind,
                            envFailed: verdict.kind === 'env',
                            timedOut: verdict.kind === 'timeout',
                            errorCode: verdict.code,
                        });
                        return;
                    }
                    resolve({
                        exitCode: 0,
                        output: merged,
                        // ★ M5：成功也把两路输出分别带出来。
                        stdout: String(stdout ?? ''),
                        stderr: String(stderr ?? ''),
                        failureKind: 'ok',
                        envFailed: false,
                        timedOut: false,
                        errorCode: '',
                    });
                },
            );
        } catch (error) {
            // exec 自己同步抛（参数非法 / 起不了 shell）—— 同样要分类，不许一律当「证据失败」。
            const verdict = classifyEvidenceFailure(error);
            resolve({
                exitCode: 1,
                output: String(error?.message ?? error),
                stdout: '',
                stderr: String(error?.message ?? error),
                failureKind: verdict.kind,
                envFailed: verdict.kind === 'env',
                timedOut: verdict.kind === 'timeout',
                errorCode: verdict.code,
            });
        }
    });
}

/**
 * 这个会话的工作区根（**判定**允许范围够不够用的唯一依据）。
 *
 * ★ 相对路径写 allow 是最容易出事的写法：闸按「工作区根」判，
 *   根认不出来时**只能**判「不在允许范围内」→ 干不了活。
 *   所以这里把根和「根是不是可信的」一起给出去，交给调用方决定要不要提醒。
 *
 * @param {any} exec 宿主的执行上下文。
 * @returns {{root: string, trusted: boolean}}
 */
export function workspaceRootOf(exec = {}) {
    try {
        const detected = detectWorkspaceRoot(exec);
        const root = typeof detected?.root === 'string' ? detected.root.trim() : '';
        return { root, trusted: root !== '' && detected?.trusted !== false };
    } catch {
        return { root: '', trusted: false };
    }
}

/**
 * 证据命令该在**哪个目录**执行（会话工作区优先）。
 *
 * ★★ 2026-11-09 真机缺陷 A5：`goal_accept` 以前直接用
 *   `workspaceRootOf(exec).root || process.cwd()`。真机上宿主给的是
 *   `.dsh/profiles/desktop`（进程目录，**不是**会话工作区），于是工具文档里
 *   示范的相对路径（`node --test test/`）必然 MODULE_NOT_FOUND，
 *   报错只说「找不到模块」，模型只能靠猜 —— 用户看到的就是「里程碑标不上」。
 *
 * 取值顺序（先到先用，**全部要求「绝对路径 + 真的是个目录 + 不是退化根」**）：
 *   ① 注入的解析器（宿主若维护了会话根表，就由它给一个权威答案）；
 *      ★ 真机接线见 src/index.js 的 `sessionWorkspaceOf`：它复用**允许范围闸同一套判定**
 *      （src/rules.js:788 `actionFromExecution` 的 `{cwd, rootTrusted}`）与 index.js:3288
 *      的「可信根台账」，不是另猜一套字段顺序。
 *   ② 执行上下文自带的字段：
 *      `exec.cwd` → `exec.workspaceRoot` → `exec.workspace`
 *      → `exec.agent.cwd|workspaceRoot|workspace`
 *      → `exec.agent.session.cwd|workspace|workspaceRoot`
 *      → `exec.session.cwd|workspace|workspaceRoot`；
 *   ③ 还是拿不到 → **fallback**（调用方传 `process.cwd()`）。
 *
 * ★ 为什么**不**直接复用 `detectWorkspaceRoot`：那个函数会把 `process.env.PWD` 与
 *   `process.cwd()` 也算作候选，于是「一个根都没给」和「只给了退化根」两种情况
 *   都会**静默**返回一个目录，调用方永远分不清「拿到了会话根」还是「什么都没拿到」。
 *   这里宁可显式退回 fallback —— 判据单一、可测。
 *
 * ★ 为什么 cwd **不能**做成工具参数：`goal_accept` 的参数是模型能填的，
 *   让模型指定 cwd 等于给它一条「在任意目录跑任意命令」的逃逸口。
 *   所以只从**宿主给的执行上下文**里取，模型一个字段都改不了。
 *
 * @param {any} exec 宿主的执行上下文（可为空对象）。
 * @param {string} [fallback] 都取不到时用什么目录（默认进程工作目录）。
 * @param {((exec: any) => any)|null} [workspaceOf] 可选的「会话根解析器」注入。
 * @returns {string} 一个可用的绝对目录（保证非空）。
 */
export function resolveEvidenceCwd(exec = {}, fallback = process.cwd(), workspaceOf = null) {
    /** 只有「绝对 + 存在 + 是目录 + 不是退化根」才算候选。 */
    const usable = (value) => {
        const text = typeof value === 'string' ? value.trim() : '';
        if (text === '') return '';
        if (!isAbsolutePath(text)) return '';
        try {
            if (!fs.statSync(text).isDirectory()) return '';
        } catch {
            return '';
        }
        return isDegradedRoot(text) ? '' : text;
    };
    const candidates = [];
    if (typeof workspaceOf === 'function') {
        try {
            const injected = workspaceOf(exec);
            // ★ 注入方可以给「裸字符串」，也可以给「带可信标记的对象」——
            //   后者是本仓里现成的两种形状：src/rules.js:788 `actionFromExecution` 返回
            //   `{ cwd, rootTrusted }`、src/tools.js:887 `workspaceRootOf` 返回 `{ root, trusted }`。
            //   ★ 给了 `trusted` / `rootTrusted: false` 就**明确不采信**（那是退化根 / 取不到），
            //   继续往下找 —— 否则「注入优先」会变成「注入什么信什么」，等于把 A5 的根因又放回来。
            if (injected !== null && typeof injected === 'object') {
                const trusted = injected.trusted ?? injected.rootTrusted;
                const value = injected.root ?? injected.cwd ?? injected.workspaceRoot;
                if (trusted !== false) candidates.push(value);
            } else {
                candidates.push(injected);
            }
        } catch {
            // 注入的解析器坏了不该让证据彻底跑不了：继续往下找。
        }
    }
    candidates.push(
        exec?.cwd,
        exec?.workspaceRoot,
        exec?.workspace,
        exec?.agent?.cwd,
        exec?.agent?.workspaceRoot,
        exec?.agent?.workspace,
        exec?.agent?.session?.cwd,
        exec?.agent?.session?.workspace,
        exec?.agent?.session?.workspaceRoot,
        exec?.session?.cwd,
        exec?.session?.workspace,
        exec?.session?.workspaceRoot,
        // ★ 口径统一（A5-F2）：`exec.agent.session.cwd` 就在本列表里（见上面几行），
        //   注入方 `sessionWorkspaceOf` 也必须认它、且排在 `actionFromExecution`（含 env.PWD）之前；
        //   两边顺序一致，才不会有「注入方一套、候选列表另一套」这种互相不说明的分叉。
        // ★ Host 官方 `Session.header.cwd`（SessionHeader 的公开字段，与上面注入源的 ③ 同源）
        exec?.session?.header?.cwd,
        exec?.agent?.session?.header?.cwd,
    );
    for (const candidate of candidates) {
        const resolved = usable(candidate);
        if (resolved !== '') return resolved;
    }
    const rawFallback = typeof fallback === 'string' ? fallback.trim() : '';
    return usable(rawFallback) || rawFallback || process.cwd();
}

/**
 * 这个调用方**能不能拿到** goal_lifecycle 工具。
 *
 * ★ 为什么需要它（真机实测缺陷 B）：成员的工具白名单被剥掉了 goal_* →
 *   如果这时还拿「无契约硬闸」要求他先声明目标，就**死锁**了（他声明不了，
 *   闸又一直拦）。所以「要求先声明」之前必须先问一句：你声明得了吗？
 *
 * ★ 取值口径：
 *   - **拿不到这个工具**（`get('goal_lifecycle')` 明确返回 undefined）→ **不能**声明
 *     → 降级放行并留痕（否则死锁）。
 *   - **查不到这个信息**（没有 tools 服务 / get 抛错）→ 按「能声明」处理
 *     → 走硬闸（宁可多问一句，也不要放过没声明就改东西）。
 *
 * @param {any} toolsService 宿主的 tools 服务（拿不到就按「查不到」处理）。
 * @param {any} execution 宿主给的执行上下文（里面有 agent）。
 * @returns {boolean}
 */
export function canDeclareGoalTools(toolsService, execution) {
    try {
        if (!toolsService || typeof toolsService.get !== 'function') return true;
        const agent = execution?.agent ?? null;
        if (!agent) return true;
        // ★★★ task-A-4：goal_lifecycle 已并进 goal_lifecycle（对外不再暴露）——
        //   真机只注册 goal_lifecycle，所以先问它；再退回老名字（老定义仍在，
        //   某些宿主 / 测试仍按老名字给工具）—— 两个都拿不到才算「声明不了」。
        const found = toolsService.get('goal_lifecycle', agent)
            ?? toolsService.get('goal_lifecycle', agent);
        // 明确拿不到（undefined / null）→ 他声明不了；其它情况（查不到 / 抛错）→ 假设能声明。
        return found !== undefined && found !== null;
    } catch {
        return true;
    }
}

/**
 * 声明即校验：当场指出「哪里写不对、应该怎么写」，并给一份可复制的修正版。
 *
 * ★ 只**提醒**，不拦：这份契约已经写进账本了（append-only，不能反悔），
 *   所以这里的作用是「让下一次修订一次改对」，不是「拦下这次」。
 *
 * @param {{allow?: string[], deny?: string[], workspaceRoot?: string, rootTrusted?: boolean}} input
 * @returns {{warnings: Array<{code: string, entry: string, hint: string, suggestion: string|null}>, suggestedAllow: string[]}}
 */
/**
 * t28（M13）：这条 allow 条目是不是**已经在覆盖文档**了。
 *
 * ★ `docs/**` 这种目录条目本身不是文档文件，但它显然已经覆盖了 docs/ ——
 *   所以这里按「路径段里有 docs」也算，避免对已经写好的契约重复唠叨。
 */
const mentionsDocsPath = (entry) => {
    const value = String(entry ?? '').trim().toLowerCase().replace(/\\/gu, '/');
    if (value === '') return false;
    if (isDocExemptPath(entry)) return true;
    return value.split('/').filter((item) => item !== '').includes('docs');
};

export function reviewContractPaths({ allow, deny, workspaceRoot = '', rootTrusted = true } = {}) {
    const warnings = [];
    const allowList = Array.isArray(allow) ? allow : [];
    const denyList = Array.isArray(deny) ? deny : [];
    const root = String(workspaceRoot ?? '').trim();
    const suggestedAllow = [];
    for (const entry of allowList) {
        const value = typeof entry === 'string' ? entry.trim() : '';
        if (value === '') continue;
        suggestedAllow.push(value);
        if (denyList.some((item) => String(item ?? '').trim() === value)) {
            warnings.push({
                code: 'allow-and-deny-overlap',
                entry: value,
                hint: `「${value}」同时出现在允许和禁止里：闸按禁止算，这条等于没写。`,
                suggestion: null,
            });
            continue;
        }
        if (value.includes('..')) {
            warnings.push({
                code: 'parent-path',
                entry: value,
                hint: `「${value}」带 .. ：闸按字面路径判，容易判到工作区外面去。`,
                suggestion: null,
            });
            continue;
        }
        if (!isAbsolutePath(value)) {
            if (root === '' || !rootTrusted) {
                warnings.push({
                    code: 'relative-allow',
                    entry: value,
                    hint: `「${value}」是相对路径：闸要按工作区根判，根认不出来时只能判「不在允许范围内」。`,
                    suggestion: root === '' ? null : `${normalizePath(root, root)}`,
                });
            } else {
                suggestedAllow[suggestedAllow.length - 1] = normalizePath(value, root);
            }
        }
    }
    // ★★ t28（M13）：**纯文档路径已经默认放行**，不必把 docs/ 写进 allow。
    //   这里只给一句说明（不是拦）：allow 里一条文档路径都没有时，告诉用户「写文档不用加」。
    //   ★ 反过来说：源码 / 配置 / 脚本**不享受**这条豁免，仍然必须写进 allow。
    if (allowList.length > 0 && !allowList.some((entry) => mentionsDocsPath(entry))) {
        warnings.push({
            code: 'docs-exempt-note',
            entry: '',
            hint: '纯文档路径（docs/**、README*.md、*.txt、*.rst）默认放行，不用写进 allow；'
                + '但源码 / 配置 / 脚本仍然必须写进去。',
            suggestion: null,
        });
    }
    return { warnings, suggestedAllow };
}

/**
 * ★★ task-22：两段文字的**相似度**（0~1）—— 2 字片段的 Dice 系数。
 *
 * ★ 为什么不引库：这个仓**零第三方依赖**是硬规矩，
 *   而「像不像」这件事用字符重叠就够 —— 不需要编辑距离库，更不需要向量库。
 *
 * ★ 怎么算：
 *   - 两段文字各自去掉空白、转小写，切成**相邻 2 字片段**（中文按字切）；
 *   - 分数 = 2 × 共有片段数 ÷ (两边片段总数)  ← Dice 系数，落在 0~1；
 *   - 只有 1 个字的文字按「那一个字」算一个片段
 *     （不然「甲」这种短句永远得 0 分，兜底就永远挑不出来）。
 *
 * @param {string} left 左边的文字。
 * @param {string} right 右边的文字。
 * @returns {number} 0~1 的相似度（完全不像 = 0）。
 */
export function textSimilarity(left, right) {
    const shingles = (value) => {
        const text = String(value ?? '').replace(/\s+/gu, '').toLowerCase();
        const out = new Set();
        if (text.length === 0) return out;
        if (text.length === 1) {
            out.add(text);
            return out;
        }
        for (let i = 0; i + 1 < text.length; i += 1) out.add(text.slice(i, i + 2));
        return out;
    };
    const a = shingles(left);
    const b = shingles(right);
    if (a.size === 0 || b.size === 0) return 0;
    let shared = 0;
    for (const one of a) {
        if (b.has(one)) shared += 1;
    }
    return (2 * shared) / (a.size + b.size);
}

/**
 * ★★ task-4：兜底结算的**相似度阈值** —— 低于它就**不许配**。
 *
 * ★ 为什么是这个数（0.5）：
 *   `textSimilarity` 是**相邻 2 字片段的 Dice 系数**。中文短句里，分数掉到 0.3
 *   以下基本是「都含『修复』两个字」「都含『飞书』两个字」这类**巧合匹配** ——
 *   两条说的根本不是一件事。配上它 = **乱记一笔账**（用户看到的是「关掉的不是
 *   我说过的那件事」），比不结算坏得多。
 *   0.5 之上才算「这两句说的是同一件事」：同义改写（0.7~0.9）稳过，
 *   只差一两个字（0.9+）当然也过。
 * ★ 为什么不能「取最高分就行」：那正是**乱配**的根源 ——
 *   以前只判 `score <= 0`，于是 0.01 分也会配上。
 */
export const SIMILARITY_MIN = 0.5;

/**
 * ★★ task-22：按**文字相似度**挑一条最像的队列条目（兜底结算用）。
 *
 * ★ 为什么要有：兜底原来是「无条件取最后一条 open」——
 *   多条待办同时挂着时会关错（用户看到的是「关掉的不是我说过的那件事」）。
 *   改成按文字相似度挑**最像的那一条**。
 *
 * ★★ task-4：**分数低于阈值（`SIMILARITY_MIN`）→ 返回 null**。
 *   以前只判 `score <= 0` —— 于是 0.01 分也会配上（= 乱记一笔账）。
 *   现在「配不上」是一个**明确的结果**：由调用方如实告诉模型「这次没结算」，
 *   **不许**再退回「最后一条 open」硬配。
 *
 * ★ 并列（分数一样）时取**靠后**的那条（与旧兜底「取最后一条」方向一致）。
 *
 * @param {any[]} entries 候选队列条目。
 * @param {string[]} texts 这次销账带的原文片段。
 * @returns {{entry: any, score: number, candidates: number, minScore: number}|null}
 *   挑得到时给「挑中的那条 + 相似度 + 候选条数 + 阈值」；配不上（不够像）时给 null。
 */
export function pickMostSimilarQueueEntry(entries, texts) {
    const list = Array.isArray(entries) ? entries : [];
    const fragments = (Array.isArray(texts) ? texts : [])
        .map((one) => String(one ?? '').trim())
        .filter((one) => one !== '');
    let best = null;
    let bestScore = 0;
    for (const entry of list) {
        const text = String(entry?.text ?? '').trim();
        if (text === '') continue;
        let score = 0;
        for (const fragment of fragments) {
            const one = textSimilarity(text, fragment);
            if (one > score) score = one;
        }
        // ★ 并列时靠后的赢（`>=`）：与旧兜底「取最后一条」方向一致。
        if (best === null || score >= bestScore) {
            best = entry;
            bestScore = score;
        }
    }
    // ★★ task-4：配不上的判据是「分数低于阈值」，不再只是「0 分」。
    //   （0.01 分也配 = 乱记一笔账 —— 比不结算坏得多。）
    if (best === null || bestScore < SIMILARITY_MIN) return null;
    return { entry: best, score: bestScore, candidates: list.length, minScore: SIMILARITY_MIN };
}

/**
 * ★★★ t70（F2）：把**同一张偏差单的多次留痕合成一条**（提出 + 结案）。
 *
 * ★ 为什么需要：账本是 append-only 的，「结案」只能是**再写一条同源的偏差单记录**
 *   （状态改成 closed）。读侧如果不合成，就会看到「1 张 open + 1 张 closed」两张单 ——
 *   那张 open 还会被算成「到期待复审」，复审面板被污染（正是 F2 要消掉的那个假逾期）。
 *
 * ★ 认同一张单的钥匙 = **原因 + 提出时刻**（createdAt）：
 *   结案那条把 createdAt / dueAt 原样保留、只改状态 ⇒ 两张单认得出是同一张。
 *
 * @param {any[]} rows reduceDeviations 的结果（时间正序）。
 * @returns {any[]} 同一张单只留**最新**的那条（结案后就是 closed 那条）。
 */
function collapseDeviations(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const byKey = new Map();
    for (const row of list) {
        const key = `${String(row?.reason ?? '')}|${Number(row?.createdAt ?? 0)}`;
        const previous = byKey.get(key);
        // 后写的赢（结案那条在后面）—— 时间相同也取后来的那条。
        if (previous === undefined || Number(row?.at ?? 0) >= Number(previous?.at ?? 0)) byKey.set(key, row);
    }
    return [...byKey.values()];
}

/**
 * 构造目标工具的定义（纯数据 + 处理器，不碰宿主）。
 * 导出它，是为了让「工具契约」能被测试直接断言，不必起一个真宿主。
 *
 * @param {{ledger: any, logger?: any, now?: () => number, onContractChanged?: (goalId: string, contract: object, entry: any) => void, onStatusChanged?: (goalId: string, status: {state: string, at: number|null, reason: string, by: string}) => void, approvalLookup?: (goalId: string, at: number) => {at: number, question: string}|null, onApprovalMissing?: (info: any) => void, nativeSync?: any}} deps
 * @returns {Array<{name: string, description: string, parameters: object, output: object, execute: Function}>}
 */
export function buildGoalToolDefinitions({
// ★ t19：降级许可查询（不传 = 没有许可通道 → 降级一律 fail-closed 拒绝）。
downgradeApproved = null,
    ledger,
    logger = console,
    now = () => Date.now(),
    onContractChanged = null,
    onStatusChanged = null,
    approvalLookup = null,
    onApprovalMissing = null,
    nativeSync = null,
    // ★ 「这条路径还在吗」—— 清账时核对临时文件是不是真的删了（可注入，便于测试）。
    pathExists = defaultPathExists,
    // ★ 验收员（二审）：里程碑的证据跑通之后，再问一句「这份证据够不够证明这条结论」。
    //   注入回调而不是直接依赖 llm —— 工具层不该知道 critic 怎么实现（也便于测试）。
    //   签名：({milestone, evidence, exitCode, output, contract}) => Promise<{verdict, reason, degraded}>
    reviewEvidence = null,
    // ★ 用户最近一次发话的时刻（毫秒；0 = 这一轮没发话）。
    //   「用户当面确认」这条通道靠它把关：只有用户真的刚说过话，才允许 byUser 标记。
    //   ★ 由 index.js 注入（它手上有 userSpokeAt 台账），工具层自己**不知道**这件事。
    userSpokeAtLookup = null,
    // ★ 跑证据命令的实现（可注入，便于测试）：默认就是上面的 runEvidenceCommand。
    //   注入它才能确定性地复现「子进程根本没起来（EPERM/EACCES/ENOENT）」与「超时」
    //   这两条真实路径 —— 而不是等一台坏掉的机器。
    //   签名：(command, cwd) => Promise<{exitCode, output, envFailed?, timedOut?, failureKind?, errorCode?}>
    runEvidence = null,
    // ★ 「这个会话的工作区根」解析器（可注入，便于宿主/测试给出权威答案）。
    //   只是**优先项**：返回的不是可用目录时自动忽略，退回 exec 自带字段与 fallback。
    //   签名：(exec) => string | {root: string} | null
    sessionWorkspace = null,
    // ★★ 目标路由闸的**会话态**（由 index.js 注入；工具层自己不知道「待处理路由」在哪）。
    //   形状：`{ pending(goalId) => 待处理路由|null, drop(goalId, decision) => void }`
    //   ★ 与 t69 的 downgradeApproved 同一个坑：**中间层不转手，单测全绿、真机永远拿不到**。
    //     所以 registerGoalTools 也必须转手（接线守卫用例会遍历键名比对）。
    routeState = null,
    // ★★ 目标执行文档的**写入器**（可注入，便于测试把文件写到临时目录）。
    //   签名：(goalId, content) => string|null（写到的绝对路径；失败 → null）
    //   ★ 不注入 → 用默认实现：写到**插件自己的** data/<目标id>/exec-doc.md。
    execDocWriter = null,
    // ★★★ T125：**待答结算记录的写入器**（可注入，便于测试写到临时目录）。
    //   签名：(sessionId, callId, status, answer) => boolean（记进去没有）
    //   ★ 为什么走注入：真正落文件的那套在 src/index.js（插件状态目录 + pending-settle 分文件），
    //     工具层**不 import** index.js（会成环）—— 与 reviewEvidence / routeState 同一套路。
    //   ★ 不注入 → 这一步跳过（老接线不炸，行为与以前逐字一致）。
    appendPendingSettle = null,
} = {}) {
    if (!ledger || typeof ledger.append !== 'function') {
        throw new Error('工具需要一个账本（ledger）');
    }
    // ★ 欠账服务：模型侧（goal_owe / goal_settle）与面板侧共用**同一份**判定。
    const debts = createDebtService({ ledger, logger, now, pathExists });

    /**
     * 写目标执行文档（**覆盖写**，保持最新状态）。
     *
     * ★ 写不进去**只 warn、不抛**：文档写不进去不该把「声明 / 修订目标契约」这件事一起搞挂。
     * ★ 注入的写入器抛错也一样按「没写」处理（不许把异常穿到工具外面）。
     *
     * @param {string} goalId 目标 id。
     * @param {string} content 文档正文。
     * @returns {string|null} 写到的绝对路径；没写成 → null。
     */
    const writeExecDocument = (goalId, content) => {
        try {
            if (typeof execDocWriter === 'function') {
                return execDocWriter(goalId, content) ?? null;
            }
            return writeExecDoc(goalId, content, { pluginRoot: PLUGIN_ROOT, logger });
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-contract] 目标执行文档写入失败（按没写处理）: ${error?.message ?? error}`,
            );
            return null;
        }
    };

    /**
     * 契约写进账本后**同步**通知守卫更新内存快照。
     *
     * ★ 为什么必须同步（真机实测出来的 bug）：守卫查的是内存快照（Map），
     *   以前只有**异步**的 refreshContract 会更新它 → goal_lifecycle 返回时
     *   快照还是旧的 → **紧接着的下一个动作仍被判「没有契约」被拦下**
     *   （实测：声明成功（revision 1）后下一个写操作仍被 no-contract 拦）。
     *   回调失败只 warn：守卫会退回异步刷新，不影响这次声明已经写进账本。
     */
    const notifyContractChanged = (goalId, contract, entry) => {
        if (typeof onContractChanged !== 'function') return;
        try {
            onContractChanged(goalId, contract, entry);
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-contract] 契约快照更新失败（守卫将退回异步刷新）: ${error?.message ?? error}`,
            );
        }
    };

    /**
     * 出错时的统一返回：可读中文 + 不写账本。
     *
     * ★ `extra` 是**结构化标记**（envFailed / failureKind / exitCode / cwd）：
     *   「命令没跑起来」与「命令真失败了」必须在返回值上就能区分，
     *   否则模型只能靠读中文措辞猜，用户看到的就是「里程碑更新不了」却不知道卡在哪。
     *   ★ 里面每个字段都必须声明在 GOAL_TOOL_OUTPUT 的 properties 里。
     *
     * @param {string} goalId 会话 id。
     * @param {string} message 人话。
     * @param {Record<string, any>|null} [extra] 结构化标记。
     * @returns {any}
     */
    const failure = (goalId, message, extra = null) => ({
        ok: false,
        status: 'error',
        goalId,
        message,
        ...(extra && typeof extra === 'object' ? extra : {}),
    });

    /**
     * ★★★ t29（施工总纲 §15.4 规格 C）：把「这次为什么被拒」翻成**可执行的诊断**。
     *
     * ★ 为什么必须做（真机读数）：2488 次里程碑被拒里，模型拿到的只有一句
     *   「证据不够」或「退出码 1」—— 它不知道到底是活没干、环境坏了、证据写脆了，
     *   还是**验收标准本身写错了**，于是一遍遍换证据撞墙（补证 2 次后锁死）。
     *   这里调 accept-precheck 的**纯函数**（不读盘、不调模型）归到确定的类别，
     *   并给出三个下一步（带工具名与参数提示）。
     *
     * ★ 只读分寸：诊断只进**返回值**与 message，**不改账本**（reject 记录形状一个字不变）。
     *
     * @param {{reason?: string, exitCode?: number, evidence?: string, text?: string,
     *          milestone?: {id?: string, title?: string}|null, history?: any[],
     *          extra?: object|null}} input
     * @returns {{category: string, why: string, confidence: string, canMark: boolean|null,
     *            countsAsRetryAttempt: boolean, acceptance: string, nextSteps: readonly object[]}}
     */
    const buildRejectDiagnosis = (input = {}) => {
        const milestone = input?.milestone && typeof input.milestone === 'object' ? input.milestone : null;
        const extra = input?.extra && typeof input.extra === 'object' && !Array.isArray(input.extra)
            ? input.extra
            : null;
        const record = {
            kind: 'reject',
            reason: String(input?.reason ?? ''),
            accept: {
                index: 0,
                checked: false,
                text: String(input?.text ?? ''),
                evidence: typeof input?.evidence === 'string' ? input.evidence : String(input?.evidence ?? ''),
                exitCode: Number.isFinite(Number(input?.exitCode)) ? Number(input.exitCode) : -1,
                ...(milestone && typeof milestone.id === 'string' && milestone.id !== ''
                    ? { milestone: milestone.id, milestoneText: String(milestone.title ?? '') }
                    : {}),
            },
            ...(extra === null
                ? {}
                : {
                    output: String(extra.output ?? ''),
                    failureKind: String(extra.failureKind ?? ''),
                    envFailed: extra.envFailed === true,
                    timedOut: extra.timedOut === true,
                    reviewerDown: extra.reviewerDown === true,
                    degraded: extra.degraded === true,
                }),
        };
        // ★ 先前记录只挑 reject 递进去 —— 判「同一条证据原样重交」要用（别的 kind 一律不看）。
        const previous = (Array.isArray(input?.history) ? input.history : [])
            .filter((one) => one && typeof one === 'object' && one.kind === 'reject');
        return classifyReject(record, { previous });
    };

    /**
     * 把诊断翻成 message 里那一段（**刻意很短**：只留「为什么 + 三条下一步的短名」）。
     *
     * ★ 为什么必须短（真机上被两条既有断言钉住）：
     *   ① 多条证据都失败时，message 总长有**合计上限**（MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT），
     *      诊断不能把「真实输出」挤出窗口；
     *   ② 有一段安全口径断言 message 里「真实输出」只能出现**一次**（只有失败那条带输出），
     *      所以这里连这几个字都不能复述。
     *   ⇒ message 只放短句；**完整参数**（tool + params + detail）在结构化的 `diagnosis.nextSteps` 里。
     *
     * @param {object|null} diagnosis buildRejectDiagnosis 的结果。
     * @returns {string} 空串 = 没有诊断（老调用方不传就不加这段）。
     */
    const diagnosisLines = (diagnosis) => {
        if (!diagnosis || typeof diagnosis !== 'object') return '';
        const steps = Array.isArray(diagnosis.nextSteps) ? diagnosis.nextSteps : [];
        if (steps.length === 0) return '';
        // ★ 短名：只取第一句（逗号/分号/句号前），再压到 28 字以内 —— 不进参数、不复述输出。
        const shortOf = (step) => String(step?.label ?? '').split(/[，,；;。]/u)[0].slice(0, 28);
        const why = String(diagnosis.why ?? '');
        const whyShort = why.length > 110 ? `${why.slice(0, 110)}…` : why;
        const block = `\n\n【为什么勾不上】${String(diagnosis.category ?? '')}（置信度 ${String(diagnosis.confidence ?? '')}）：${whyShort}`
            + (diagnosis.countsAsRetryAttempt === false ? '｜★ 这次不算补证失败（不占补证次数）。' : '')
            + (diagnosis.canMark === false ? '｜★ 这次拒绝算模型的：别绕过标准，先把活做完。' : '')
            + `\n【下一步 · 三条】${steps.map((step, index) => `${index + 1}.[${String(step.action ?? '')}]${shortOf(step)}`).join('　')}`
            + '（每条的工具与参数见 diagnosis.nextSteps）';
        // ★ 安全口径（157 / t29 的既有断言）：file 类证据失败的 message 里**不许出现**
        //   「真实输出」字样 —— 那句话是给 command 类证据留的（它才真的有输出可贴）。
        //   这里统一把这些字换掉，避免哪条下一步的文案又把字眼带回来。
        return block.replace(/真实输出/gu, '输出');
    };

    /**
     * ★★★ task-9：**confirmReplace 不再是自助开关** —— 放行前必须有「窗口内的问句卡」，
     *   而且那张卡里要写清这次到底要作废什么。
     *
     * ★ 证据来源：index.js 注入的 `approvalLookup(goalId, at)`（**复用现成的**，
     *   窗口 30 分钟；handleAmend 已经在用它给「目标改了」打标记）。
     *   —— 不新造第二套计数机制。
     *
     * ★ 四种结果（**全部 fail-closed**：拿不到卡证据就不放行）：
     *   ① 通道没接线（approvalLookup 不是函数）→ 拒（reason='no-channel'）。
     *   ② 查询抛错 → 拒（reason='no-channel'：通道不可用 ≠ 用户没同意）。
     *   ③ 窗口内没有卡 → 拒（reason='no-card'，文案教模型去弹卡）。
     *   ④ 有卡但卡里没写清要作废什么 → 拒（reason='not-covered'，防「弹张无关的卡蒙混过关」）。
     *   ⑤ 有卡且写清了 → 放行，并把卡的时刻/原文带回给调用处记账。
     *
     * @param {string} goalId 会话 id。
     * @param {{lost?: any[], voidedItems?: string[], toolName?: string}} options
     * @returns {{ok: boolean, card?: {at: number, question: string, evidence: string}, message?: string}}
     */
    const confirmReplacementByAskCard = (goalId, { lost = [], voidedItems = [], toolName = 'goal_contract（action:"amend"）' } = {}) => {
        // ★★★ task-9（2026-12-01 口径修正）：**通道拿不到证据 ⇒ 一律拒绝**。
        //   原来是「按旧口径放行」—— 那等于给这道闸留了一条「不接线就能绕过去」的后门，
        //   正是这一版要修的病：配置漏接一次，闸就静默退回旧行为。
        if (typeof approvalLookup !== 'function') {
            logger?.warn?.(
                `[dsh-goal-contract] 问句卡通道没接线（approvalLookup 未注入）—— ${toolName} 这次替换按拒绝处理`,
            );
            return {
                ok: false,
                message: missingAskCardRejectionMessage(lost, voidedItems, toolName, 'no-channel'),
            };
        }
        const at = now();
        let card = null;
        let channelBroken = false;
        try {
            const found = approvalLookup(goalId, at);
            if (found && Number.isFinite(Number(found.at))) {
                const question = String(found.question ?? '');
                card = {
                    at: Number(found.at),
                    question,
                    // ★ evidence = 那张卡的**完整原文**（问题 + 选项）；没有就退回短摘要。
                    evidence: String(found.evidence ?? question),
                };
            }
        } catch (error) {
            // ★ 查询抛错 → 通道不可用 → 按「没有可用的问句卡通道」拒绝（fail-closed）。
            logger?.warn?.(
                `[dsh-goal-contract] 问句卡查询失败（按没有可用的问句卡通道处理 → 拒绝）: ${error?.message ?? error}`,
            );
            card = null;
            channelBroken = true;
        }
        if (!card) {
            return {
                ok: false,
                message: missingAskCardRejectionMessage(
                    lost,
                    voidedItems,
                    toolName,
                    channelBroken ? 'no-channel' : 'no-card',
                ),
            };
        }
        const cover = askCardCoversReplacementLoss(card.evidence, lost, voidedItems);
        if (!cover.covered) {
            return {
                ok: false,
                message: missingAskCardRejectionMessage(lost, voidedItems, toolName, 'not-covered'),
            };
        }
        return { ok: true, card };
    };

    /**
     * 「补证锁死时自动记的欠账」的 check id 前缀（幂等键的固定部分）。
     *
     * ★ 为什么要有它：以前锁死只活在 goal_accept 的返回值里 —— 用户不点开那条消息，
     *   就永远不知道「这个里程碑卡住了、等人拍板」。进了欠账面板，它就在「未完结事项」里。
     * ★ 幂等键 = 前缀 + 里程碑身份（见 recordMilestoneLockDebt）：模型反复撞锁死分支时
     *   **不重复记**（否则面板会被刷出一串同义欠账）。
     */
    const MILESTONE_LOCK_CHECK_PREFIX = 'milestone-lock:';
    // ★★ 甲方案①（2026-11-23）：「验收员挂掉/未评审」欠账的 check 前缀（幂等键固定部分）。
    const REVIEWER_DOWN_CHECK_PREFIX = 'reviewer-down:';

    /**
     * 这条账本条目是不是「补证锁死时自动记的那条欠账」。
     *
     * ★ 它**不算**「有人介入过」：它是我们自己写的 bookkeeping。
     *   要是让它把补证计数打断，模型就能靠「锁死」再白拿两次补证机会 —— 锁死形同虚设。
     */
    const isMilestoneLockDebtEntry = (entry) => {
        if (!entry || typeof entry !== 'object') return false;
        if (String(entry.kind ?? '') !== 'owe') return false;
        return String(entry?.debt?.check ?? '').startsWith(MILESTONE_LOCK_CHECK_PREFIX);
    };

    /**
     * ★★★ t93（F3）：这条 reject **不占补证次数**吗？（按**诊断类别**过滤）
     *
     * ★ 为什么必须过滤：诊断里明写着「★ 这次不算补证失败（不占补证次数）」
     *   （env / reviewer-down / acceptance-replaced / unknown 这几类），可计数只数
     *   `kind='reject'` —— 两边口径不一致 ⇒ 文案与行为自相矛盾（t89 实测：连续两次
     *   环境类失败，第二次仍然显示「第 2 次被拒」，env 照样涨计数）。
     *   ⇒ 计数与诊断**对齐**：诊断说不算的，这里就不算。
     *
     * ★ 为什么 env 会写 reject：退出码 127（命令不存在）是**子进程跑起来了、命令没找到**
     *   ⇒ 它走的是「退出码非 0」那条路（会写 reject 留痕），但按诊断口径它是环境问题。
     *
     * @param {any} entry 账本条目。
     * @returns {boolean}
     */
    const isNonCountingReject = (entry) => {
        if (!entry || typeof entry !== 'object') return false;
        if (String(entry.kind ?? '') !== 'reject') return false;
        try {
            const verdict = classifyReject(entry);
            return verdict?.countsAsRetryAttempt === false;
        } catch {
            // 判不出来就按「算一次」处理（宁可多算一次，也不许悄悄少算）。
            return false;
        }
    };

    /**
     * 验收员挂掉 / 超时 / 非 JSON / 限流（review.degraded）时**自动记一条欠账**（type=owed）。
     *
     * ★ 甲方案①（2026-11-23 用户拍板）：未评审 ≠ 通过 —— 这条里程碑不算完成，
     *   但**不许静默**：欠账进面板 + goal_accept 返回里明示「请提示用户」。
     * ★ 幂等（同里程碑去重）：check = 前缀 + 身份哈希（身份=验收条标题+里程碑 id，
     *   同 recordMilestoneLockDebt 的算法，不拿序号当身份）。
     * ★ 记账失败**绝不影响**主流程（照旧返回「不算完成」）—— 记不上就当没记。
     * ★ 刻意**不挂**里程碑（milestone:''）：挂上会被 coveredByMilestone 挪出主清单，
     *   用户看不见却被 goal_complete 的欠账闸挡着（同 recordMilestoneLockDebt 的坑）。
     *
     * @param {object} input
     * @returns {Promise<{ok: boolean, debtId: string, error?: string}>}
     */
    const recordReviewerDownDebt = async ({
        goalId,
        itemTitle = '',
        milestoneId = '',
        milestoneTitle = '',
        reason = '',
    } = {}) => {
        const item = String(itemTitle ?? '').trim();
        const msId = String(milestoneId ?? '').trim();
        const msTitle = String(milestoneTitle ?? '').trim();
        const identity = item + ' | ' + msId;
        let hash = 0x811c9dc5;
        for (let index = 0; index < identity.length; index += 1) {
            hash ^= identity.charCodeAt(index);
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        const check = REVIEWER_DOWN_CHECK_PREFIX + hash.toString(16).padStart(8, '0');
        try {
            const existing = await debts.list(goalId);
            const same = existing.filter((one) => String(one?.check ?? '') === check);
            if (same.length > 0) {
                return { ok: true, debtId: String(same[0]?.id ?? '') };
            }
            const where = msTitle !== '' ? '里程碑《' + msTitle + '》' : '验收《' + item + '》';
            const added = await debts.add({
                sessionId: goalId,
                type: 'owed',
                content: '验收员未评审：' + where + '的证据没经过有效二审（这条不算完成，欠一次人工复核）',
                evidence: 'goal_item（action:"accept"）返回 reviewerDown=true（' + (String(reason ?? '').trim() || '未说明原因') + '）；用 goal_query（what:"debts"）查看、goal_todo（action:"settle"）清账',
                dueHint: '',
                source: 'auto',
                check,
                milestone: '',
            });
            if (!added.ok) {
                logger?.warn?.('[dsh-goal-contract] 未评审欠账记不下来（不影响返回）: ' + added.error);
                return { ok: false, debtId: '', error: String(added.error ?? '') };
            }
            return { ok: true, debtId: String(added.debtId ?? '') };
        } catch (error) {
            logger?.warn?.('[dsh-goal-contract] 未评审欠账记账失败（不影响返回）: ' + (error?.message ?? error));
            return { ok: false, debtId: '', error: String(error?.message ?? error) };
        }
    };

    /**
     * 补证锁死时**自动记一条欠账**（type=owed）：让锁死项进欠账面板可见。
     *
     * ★ 幂等：同一里程碑**只记一条**（去重键 = check id）。
     *   重复撞锁死分支 → 走「已记过」分支 → 把既有那条的 id 带回去，不新增。
     * ★ 身份用「验收条标题 + 里程碑 id」而不是序号：序号会因契约改写而漂移，
     *   标题/id 不会（改措辞时里程碑 id 保持不变，见 milestoneLock 的 B 项说明）。
     * ★ 记账失败**绝不影响**这次锁死返回（拒绝的理由比记账更重要）—— 记不上就当没记。
     *
     * @param {object} input
     * @returns {Promise<{ok: boolean, debtId: string, error?: string}>}
     */
    const recordMilestoneLockDebt = async ({
        goalId,
        itemTitle = '',
        itemIndex = 0,
        milestoneId = '',
        milestoneTitle = '',
        attempts = 0,
    } = {}) => {
        const item = String(itemTitle ?? '').trim();
        const msId = String(milestoneId ?? '').trim();
        const msTitle = String(milestoneTitle ?? '').trim();
        // ★ 幂等键必须**有界**：账本对 check 字段有长度上限（DEBT_CHECK_MAX=64），
        //   直接拼「标题|里程碑 id」会被截断 → 两条不同的里程碑撞成同一个键 → 少记一条。
        //   所以：身份（标题 + 里程碑 id）先算一个 8 位哈希，再拼上前缀（恒定 22 字符）。
        const identity = item + ' | ' + msId;
        let hash = 0x811c9dc5;
        for (let index = 0; index < identity.length; index += 1) {
            hash ^= identity.charCodeAt(index);
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        const check = MILESTONE_LOCK_CHECK_PREFIX + hash.toString(16).padStart(8, '0');
        try {
            const existing = await debts.list(goalId);
            const same = existing.filter((one) => String(one?.check ?? '') === check);
            if (same.length > 0) {
                return { ok: true, debtId: String(same[0]?.id ?? '') };
            }
            const content = msTitle !== ''
                ? '里程碑《' + msTitle + '》已连续补证 ' + attempts + ' 次未通过（不会锁死，留意即可）'
                : '验收《' + item + '》已连续补证 ' + attempts + ' 次未通过（不会锁死，留意即可）';
            const evidence = '账本 reject 记录：验收第 ' + itemIndex + ' 条《' + item + '》'
                + (msTitle !== '' ? ' 的里程碑《' + msTitle + '》' : '')
                + ' 连续补证 ' + attempts + ' 次未通过（账本 kind=reject；用 goal_query（what:"history"）查逐条理由与证据输出）';
            const added = await debts.add({
                sessionId: goalId,
                type: 'owed',
                content,
                evidence,
                dueHint: '',
                // ★ source='auto'：插件自己发现的（不是模型许的诺）→ 面板上标「自动发现」。
                source: 'auto',
                check,
                // ★★ 刻意**不挂**里程碑/验收：挂上去的话，这条欠账会被 coveredByMilestone
                //   挪出 goal_debts 的主清单（那条验收一做完就「已覆盖」），
                //   但 goal_complete 的欠账闸只看 status → 用户在主清单里找不到它、却又被它挡着。
                //   不挂 = 它一直留在主清单里（看得见、拿得到 id、能直接 goal_settle 清账）。
                milestone: '',
            });
            if (!added.ok) {
                logger?.warn?.('[dsh-goal-contract] 锁死欠账记不下来（不影响锁死返回）: ' + added.error);
                return { ok: false, debtId: '', error: String(added.error ?? '') };
            }
            return { ok: true, debtId: String(added.debtId ?? '') };
        } catch (error) {
            logger?.warn?.('[dsh-goal-contract] 锁死欠账记账失败（不影响锁死返回）: ' + (error?.message ?? error));
            return { ok: false, debtId: '', error: String(error?.message ?? error) };
        }
    };
    /**
     * 偏差单的**身份标签**（复审时一眼看出是「哪一条」；幂等也靠它认）。
     *
     * ★ 里程碑有标题就用里程碑的（更精确），否则退回验收条原文。
     *
     * @param {string} itemText 验收条原文。
     * @param {{id?: string, title?: string}|null} milestone 里程碑（可空）。
     * @returns {string}
     */
    const deviationLabelOf = (itemText = '', milestone = null) => {
        const item = String(itemText ?? '').trim();
        const msTitle = milestone && typeof milestone.title === 'string' ? milestone.title.trim() : '';
        return msTitle !== '' ? `里程碑《${msTitle}》` : `验收条《${item}》`;
    };

    /**
     * ★★★ t72′（F2′ 结案按验收条原文认单）+ t76′（F1 按 accept.index 对齐）+ t78′（F2 挪位再比原文）：
     * 这张 **open 偏差单**是不是「这条验收」的？（结案时用）
     *
     * ★ 为什么不能只按标题那种**复合标签**（`验收条《X》` / `里程碑《Y》`）匹配：
     *   失败侧与成功侧的标签形态**可能不一样** —— 模型失败时没带 milestone（标签 = 验收条《X》），
     *   后来成功时带了 milestone（标签 = 里程碑《Y》）；反过来也一样。
     *   两种形态对不上 ⇒ 那张 open 偏差单永远关不掉 ⇒ 完成的条目仍留着 open 单 ⇒
     *   7 天后变成一条**假逾期**（t71 复审的 F2′）。
     *
     * ★★★ t76′（F1）：也不能**只比验收条原文** —— 同一份契约里出现**两条同名验收**时，
     *   第 1 条失败登记的偏差单会被第 2 条的成功误关（只影响复审提醒，不影响完成度，
     *   但复审面板上会少一张真该复审的单）⇒ 同名时靠**序号**区分。
     *
     * ★★★ t78′（F2）：光比**序号**也不够 —— 契约 amend 之后，别的条目会挪到同一个序号，
     *   仍在失败的那条的偏差单会被误关 ⇒ **序号对齐之外还要比验收条原文**。
     *   ★ 方向：**宁可多留一张待复审**（漏关 = 复审面板多一条提醒；误关 = 真该复审的单消失）。
     *
     * ★ 里程碑维度仍然要看着点：**同一条验收下的另一个里程碑**的偏差单不许被误关
     *   （勾了 m2 不等于 m1 也做到了）。两侧都有里程碑时必须**是同一个**；
     *   有一侧没有里程碑（勾的是整条验收）时按整条处理 —— 「勾整条」在账本口径里
     *   等于「它下面的里程碑全部算完成」（reduceAcceptanceChecks 的同一套口径）。
     *
     * @param {any} entry 账本里那条偏差单条目（kind='deviation'）。
     * @param {{reason: string, status: string}} payload 规整后的偏差单载荷。
     * @param {{acceptanceText: string, index?: number, sameTextCount?: number, msId: string, msTitle: string}} want
     *   这次成功的验收条原文、**序号（0 基）**、**当前契约里同名验收有几条**与里程碑。
     * @returns {boolean}
     */
    const deviationBelongsToAccept = (entry, payload, want = {}) => {
        const acceptanceText = String(want?.acceptanceText ?? '').trim();
        const msId = String(want?.msId ?? '').trim();
        const msTitle = String(want?.msTitle ?? '').trim();
        const sameTextCount = Number.isFinite(Number(want?.sameTextCount)) ? Number(want.sameTextCount) : 0;
        const stored = entry?.accept && typeof entry.accept === 'object' ? entry.accept : null;
        const storedText = typeof stored?.text === 'string' ? stored.text.trim() : '';
        const storedMs = typeof stored?.milestone === 'string' ? stored.milestone.trim() : '';
        const storedIndex = Number.isFinite(Number(stored?.index)) ? Math.floor(Number(stored.index)) : null;
        const wantIndex = Number.isFinite(Number(want?.index)) ? Math.floor(Number(want.index)) : null;
        // ★ 里程碑维度：两侧都有里程碑时必须是**同一个**（勾了 m2 ≠ m1 做到了）。
        const milestoneMismatch = storedMs !== '' && msId !== '' && storedMs !== msId;
        if (storedText !== '') {
            // ① ★★★ t78′：**原文对不上 ⇒ 一定不是同一条**，不关。
            //    （只比序号会漏这一道：契约 amend 后别的条目挪到同一序号时，
            //      仍在失败的那条的偏差单会被误关 —— 宁可多留一张待复审。）
            if (storedText !== acceptanceText) return false;
            if (milestoneMismatch) return false;
            // ② 序号对齐：同名时（当前契约里这条原文不止一处）必须序号相同才认（★ F1）；
            //    只有这一处同名时原文**唯一** ⇒ 条目在 amend 里挪了位也认得出来（★ t78′）。
            if (storedIndex !== null && wantIndex !== null && storedIndex !== wantIndex && sameTextCount !== 1) return false;
            return true;
        }
        // ③ 老偏差单（连身份锚点都没有）→ 回落到标签匹配（认不出就宁可不关，不许乱关）。
        const reason = String(payload?.reason ?? '');
        if (acceptanceText !== '' && reason.includes(`验收条《${acceptanceText}》`)) return true;
        if (msTitle !== '' && reason.includes(`里程碑《${msTitle}》`)) return true;
        return false;
    };

    /**
     * ★★★ t70（F2）：把这条验收 / 里程碑对应的 **open 偏差单结案**（status → 'closed'）。
     *
     * ★ 为什么需要它：偏差单是「提出 → 复审 → 结案」的正式留痕，不是「一贴上去就永远挂着」。
     *   如果这条验收后来**真的补证通过了**（里程碑已勾上），那张 open 的偏差单就与事实相反 ——
     *   还会在到期那天变成一条**假逾期**，把复审面板污染掉。
     *
     * ★ 账本是 append-only（只追加），所以「结案」= **再写一条同源的偏差单记录**，
     *   状态改成 'closed'、补偿证据后面追加一句结案说明、提出时刻（createdAt）与期限（dueAt）原样保留
     *   —— 原因一个字不改（复审人看到的仍是当初为什么提的）。
     *   读侧按「原因 + 提出时刻」把同一张单的多次留痕**合成一条**（见 collapseDeviations）。
     *
     * ★★★ t72′（F2′ 结案按验收条原文认单）：**按验收条原文认单**（见 deviationBelongsToAccept）——
     *   失败侧不带里程碑、成功侧带（或反过来）也能关掉；同一条验收下的多张 open 单**一起关**。
     *
     * ★ 它**不改契约、不写 accept、不占补证次数**（deviation 这个 kind 老读数一个都不认）。
     *
     * @param {{goalId: string, itemText?: string, milestone?: object|null, how?: string}} input
     * @returns {Promise<{ok: boolean, closed: number, error?: string}>}
     */
    const closeDeviationsForAccept = async ({ goalId, itemText = '', index = null, milestone = null, how = '后来补证通过' } = {}) => {
        const acceptanceText = String(itemText ?? '').trim();
        const label = deviationLabelOf(acceptanceText, milestone);
        const closingNote = `结案：${how}（${label} 已勾上），偏差关闭`;
        try {
            const entries = await ledger.history(goalId);
            const contract = await ledger.read(goalId);
            // ★★★ t78′：当前契约里**同名**验收有几条 ——
            //   同名不止一处 ⇒ 靠序号区分（F1）；只有这一处 ⇒ 原文唯一，
            //   条目在 amend 里挪了位也认得出来（挪位场景）。
            const currentTitles = acceptanceItems(contract?.acceptance ?? [])
                .map((one) => String(one?.title ?? '').trim());
            const sameTextCount = acceptanceText === ''
                ? 0
                : currentTitles.filter((one) => one === acceptanceText).length;
            const open = [];
            for (const entry of Array.isArray(entries) ? entries : []) {
                if (!entry || entry.kind !== 'deviation') continue;
                const payload = normalizeDeviationPayload(entry.deviation);
                if (payload === null || payload.status !== 'open') continue;
                if (!deviationBelongsToAccept(entry, payload, {
                    acceptanceText,
                    // ★ t76′：序号（0 基）也带上来 —— 同一份契约里**同名验收**靠它区分。
                    index,
                    // ★ t78′：同名有几条（决定序号对不上时能不能靠原文唯一认下来）。
                    sameTextCount,
                    msId: milestone && typeof milestone.id === 'string' ? milestone.id.trim() : '',
                    msTitle: milestone && typeof milestone.title === 'string' ? milestone.title.trim() : '',
                })) continue;
                open.push({ entry, payload });
            }
            if (open.length === 0) return { ok: true, closed: 0 };
            for (const one of open) {
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: now(),
                    kind: 'deviation',
                    from: contract,
                    to: contract,
                    reason: `偏差单结案：${label}（${how}，偏差关闭）`,
                    by: 'model',
                    deviation: {
                        reason: String(one.payload.reason ?? ''),
                        compensation: `${String(one.payload.compensation ?? '')}｜${closingNote}`,
                        dueAt: Number(one.payload.dueAt ?? 0),
                        status: 'closed',
                        createdAt: Number(one.payload.createdAt ?? 0),
                    },
                    // ★ 身份锚点跟原来那张一模一样（结案不换身份）。
                    ...(one.entry?.accept && typeof one.entry.accept === 'object'
                        ? {
                            accept: {
                                index: Number(one.entry.accept.index ?? 0),
                                checked: false,
                                text: String(one.entry.accept.text ?? acceptanceText),
                                evidence: '',
                                exitCode: -1,
                                ...(String(one.entry.accept.milestone ?? '') === ''
                                    ? {}
                                    : {
                                        milestone: String(one.entry.accept.milestone),
                                        milestoneText: String(one.entry.accept.milestoneText ?? ''),
                                    }),
                            },
                        }
                        : {}),
                });
            }
            return { ok: true, closed: open.length };
        } catch (error) {
            logger?.warn?.('[dsh-goal-contract] 偏差单结案失败（不影响这次完成）: ' + (error?.message ?? error));
            return { ok: false, closed: 0, error: String(error?.message ?? error) };
        }
    };

    /**
     * ★★★ t29（施工总纲 §15.5）：补证**锁死**时自动登记一张**正式偏差单**（kind='deviation'）。
     *
     * ★ 为什么自动登记（而不是新开一个工具参数）：对外工具的动作 / 字段清单都是被既有断言
     *   逐字钉死的契约（`GOAL_ITEM_ACTION_KEYS` / `GOAL_TODO_ACTION_KEYS` / 可见工具数 7 个…），
     *   加一个字段就红；而「连续补证到上限」这件事**只有插件自己看得见** —— 就地登记
     *   既不动那些契约，也不会因为模型没想起来而漏掉。
     *
     * ★ 它**不是**「偷偷放过」：偏差单只是把「标准可能写错了」变成一条**有原因、有补偿证据、
     *   有到期复审时间**的正式记录；这条验收仍然**没有**被勾上（账本里没有 accept 记录），
     *   也不算补证失败、不占补证次数、不改契约 —— 所有既有读数一个都不变。
     *
     * ★ 幂等：同一条验收 / 里程碑只留**一张 open 的**偏差单（重复撞锁死不会再写第二张）。
     *
     * ★★★ t70（F1）：`currentRecord` = **这次触发登记的那次尝试**（形状同账本里的 reject 记录）。
     *   分类要算的是「这一次到底是哪类失败」，而不是「上一条被拒的记录是哪类」。
     *   没有它时才回落到「最近一条历史 reject」——那时必须把**它自己**从 `previous` 里剔掉
     *   （拿自己跟自己比 ⇒ 恒判「原样重交」，真失败会被写成 repeat-evidence，复审人被误导）。
     *
     * @returns {Promise<{ok: boolean, deviation?: object, skipped?: boolean, error?: string}>}
     */
    const recordDeviationAtLock = async ({
        goalId,
        itemText = '',
        itemIndex = 0,
        milestone = null,
        attempts = 0,
        history = [],
        currentRecord = null,
    } = {}) => {
        const item = String(itemText ?? '').trim();
        const msId = milestone && typeof milestone.id === 'string' ? milestone.id.trim() : '';
        const msTitle = milestone && typeof milestone.title === 'string' ? milestone.title.trim() : '';
        // ★ 身份标签进 reason 的开头：复审时一眼看出是「哪一条」；幂等也靠它认。
        const label = deviationLabelOf(item, milestone);
        try {
            const entries = Array.isArray(history) ? history : [];
            const already = reduceDeviations(entries).filter((one) => one.status === 'open' && one.reason.includes(label));
            if (already.length > 0) {
                return { ok: true, deviation: already[0], skipped: true };
            }
            // 最近一次的拒绝记录 → 用它算诊断（不带这一轮的新信息也没关系：分类只读历史）。
            const lastReject = (() => {
                for (let index = entries.length - 1; index >= 0; index -= 1) {
                    const one = entries[index];
                    if (!one || one.kind !== 'reject') continue;
                    if (String(one?.accept?.milestone ?? '') !== msId) continue;
                    return one;
                }
                return null;
            })();
            // ★★★ t70（F1）：**被判定的那一条自己必须从 `previous` 里剔掉**。
            //   以前 `previous` 含着 lastReject 自己 ⇒ 分类器拿它跟自己比（证据原文一样）
            //   ⇒ 永远命中「原样重交」⇒ 偏差单里记的分类恒为 repeat-evidence，
            //   而同一次调用里的诊断明明是 real-failure（这份「给人复审看的正式记录」写错了原因）。
            //   现在：优先算「这次触发登记的尝试」（currentRecord），没有才回落到最近一条历史 reject；
            //   两种情况都保证 previous 里**没有它自己**。
            const target = currentRecord ?? lastReject;
            const previous = entries.filter((one) => one && one.kind === 'reject' && one !== target);
            const diagnosis = target === null ? null : classifyReject(target, { previous });
            const category = diagnosis === null ? 'unknown' : String(diagnosis.category ?? 'unknown');
            const why = diagnosis === null
                ? '补证到上限，拒绝记录读不出可判定的读数'
                : String(diagnosis.why ?? '');
            const lastEvidence = target === null ? '' : String(target?.accept?.evidence ?? '').trim();
            const payload = normalizeDeviationPayload({
                reason: `补证锁死：${label}连续 ${attempts} 次未通过`
                    + `｜最近一次分类 ${category}（${why}）`,
                compensation: lastEvidence === ''
                    ? '（模型没交出可核对的证据：这次只能作为「标准可能写错」的登记，不能当完成）'
                    : `已提交过的最强证据：${lastEvidence}`,
                dueAt: now() + DEVIATION_DEFAULT_DUE_MS,
                status: 'open',
                createdAt: now(),
            });
            if (payload === null) return { ok: false, error: '偏差单载荷不合法（reason 为空）' };
            const contract = await ledger.read(goalId);
            await ledger.append({
                goalId,
                revision: await ledger.currentRevision(goalId),
                at: now(),
                kind: 'deviation',
                from: contract,
                to: contract,
                reason: `正式偏差单：${payload.reason}`,
                by: 'model',
                deviation: payload,
                // ★★★ t72′（F2′ 结案按验收条原文认单）：**身份锚点** —— 这张偏差单说的是**哪条验收 / 哪个里程碑**。
                //   ★ 为什么需要：结案时要按「验收条原文」找得到这张单。失败侧不带里程碑、
                //     成功侧带（或反过来）时，标题那种复合标签对不上会**漏关**（F2′ 的病根）。
                //   ★ 它**不是**勾选记录：checked=false，且读侧一律先按 kind 过滤
                //     （reduceAcceptanceChecks 只认 kind==='accept'、countRejections 只认 kind==='reject'、
                //       面板渲染同样先按 kind 过滤）⇒ 老账本语义一个字不变。
                accept: {
                    index: Number.isFinite(Number(itemIndex)) && Number(itemIndex) >= 0 ? Math.floor(Number(itemIndex)) : 0,
                    checked: false,
                    text: item,
                    evidence: '',
                    exitCode: -1,
                    ...(msId === '' ? {} : { milestone: msId, milestoneText: msTitle }),
                },
            });
            return { ok: true, deviation: payload };
        } catch (error) {
            logger?.warn?.('[dsh-goal-contract] 偏差单登记失败（不影响这次拒绝）: ' + (error?.message ?? error));
            return { ok: false, error: String(error?.message ?? error) };
        }
    };

    /**
     * 目标状态变了之后**同步**通知外部（服务快照 / 面板）。
     *
     * ★ 为什么和 notifyContractChanged 分开：契约变了与状态变了是**两件事** ——
     *   完成目标时契约四段一个字都没改，但状态从「进行中」变成了「已完成」。
     *   回调失败只 warn（不影响这次完成已经写进账本）。
     *
     * @param {string} goalId
     * @param {{state: string, at: number|null, reason: string, by: string}} status
     */
    const notifyStatusChanged = (goalId, status) => {
        if (typeof onStatusChanged !== 'function') return;
        try {
            onStatusChanged(goalId, status);
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-contract] 目标状态快照更新失败（不影响完成记录）: ${error?.message ?? error}`,
            );
        }
    };

    /**
     * 收尾原生目标（**降级方向保守**：失败只降级，不影响看板的完成记录）。
     *
     * @param {{exec: any}} input
     * @returns {Promise<{status: string, reason: string, phase: string}>}
     */
    const completeNativeGoal = async ({ exec }) => {
        if (!nativeSync || typeof nativeSync.complete !== 'function') {
            return { status: 'degraded', reason: '原生目标联动通道不可用', phase: '' };
        }
        try {
            const result = await nativeSync.complete({ exec });
            return {
                status: String(result?.status ?? 'degraded'),
                reason: String(result?.reason ?? ''),
                phase: String(result?.view?.phase ?? ''),
            };
        } catch (error) {
            logger?.warn?.(
                `[dsh-goal-contract] 原生目标收尾异常（降级，看板完成记录照写）: ${error?.message ?? error}`,
            );
            return { status: 'degraded', reason: String(error?.message ?? error), phase: '' };
        }
    };

    /**
     * 把看板目标同步到**原生目标**（goals 服务）—— 一次调用，**绝不抛穿**。
     *
     * ★ 为什么放在这里：声明/修订**落账之后**才同步 —— 看板写入永远优先，
     *   原生同步失败只降级、只提示，**不回滚看板**。
     * ★ 开关关着 / 没有 goals 服务 / 不是主会话 → 这里什么都不做（逐字等于改动前）。
     *
     * @param {{objective: string, exec: any}} input
     * @returns {Promise<string|null>} 给模型看的一句人话（没有同步就 null）。
     */
    const syncNativeGoal = async ({ objective, exec, agentId, outcome }) => {
        // ★★ task-17：`outcome` 是**可选的输出盒子** —— 调用方要分清
        //   「真的同步成功了」还是「降级了」时传一个对象进来，这里把
        //   { status, reason, phase } 填进去。
        //   ★ **返回值的老口径一个字没变**（还是给模型看的一句人话 / null），
        //     已有调用点（declare / amend / append / replace）一律不受影响。
        const box = outcome && typeof outcome === 'object' ? outcome : null;
        if (!nativeSync || typeof nativeSync.sync !== 'function') {
            if (box !== null) box.status = 'skipped';
            return null;
        }
        try {
            const result = await nativeSync.sync({ objective, exec, agentId });
            if (box !== null) {
                box.status = String(result?.status ?? 'unknown');
                box.reason = String(result?.reason ?? '');
                box.phase = String(result?.view?.phase ?? '');
            }
            const text = nativeGoalMessage(result);
            return text ?? null;
        } catch (error) {
            // ★ 同步器自己已经兜过一遍了；这里再兜一层：原生目标出问题**不许**影响看板。
            if (box !== null) {
                box.status = 'degraded';
                box.reason = String(error?.message ?? error);
            }
            logger?.warn?.(
                `[dsh-goal-contract] 原生目标同步异常（降级，不影响看板）: ${error?.message ?? error}`,
            );
            return '原生目标联动降级（不影响看板）';
        }
    };

    // ── goal_lifecycle ────────────────────────────────────────────────────────
    // ★★ t26（M11）：**phase 变化必须留痕**（kind=phase，from/to/reason 三样齐全）。
    //   以前 declare / amend / complete 会顺带把状态改掉（declare/amend → active，
    //   complete → complete），但账本里只能从那条记录自己推断「状态变了」——
    //   「谁触发的、从哪个状态变成哪个」查不到。现在变了就补一条独立记录。
    //   ★ 只在**真的变了**时写：不变就不写（否则每步一条噪音，反而更难追溯）。
    //   ★ 写失败只 warn：留痕不能把主操作（声明 / 修订 / 完成）搞挂。
    const recordPhaseChange = async ({ goalId, before, after, trigger }) => {
        const change = phaseChangeRecord(before, after, trigger);
        if (change.changed !== true) return null;
        try {
            return await ledger.append({
                goalId,
                revision: await ledger.currentRevision(goalId),
                at: now(),
                kind: 'phase',
                from: change.from,
                to: change.to,
                reason: change.reason,
                by: 'model',
            });
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] phase 留痕失败（不影响本次操作）: ${error?.message ?? error}`);
            return null;
        }
    };

    // ── 原生目标重同步（goal_route 的 reopen / add 用）────────────────────────
    /**
     * 算清「这次原生目标重同步到底发生了什么」（**只算不写**：账本留痕由调用方各自 append）。
     *
     * ★★ 为什么必须做（真机症状）：以前 reopen / add 只回退了**看板**的 phase，
     *   原生目标还停在 phase=complete —— 看板显示「进行中（11/12）」，
     *   原生目标横幅却还是「✓ 已完成」，而且原生侧的自动续轮**已经停了**，
     *   目标从此再也不会自己往下走（两边彻底分叉）。
     * ★ 原生目标已完成时 planNativeGoalAction 走的是 **create**（重建一个新的），
     *   不是 resume —— 所以照常调 syncNativeGoal 就够（动作由它内部按 phase 选）。
     * ★ 原生目标**本来就不是 complete** 时也照常跑（幂等）：不许在这里加条件跳过，
     *   否则「原生目标停在 paused / blocked」这类别的形态就永远拉不回来。
     * ★ **失败必须如实写 degraded**：假的成功比明说的降级更糟
     *   （模型会以为自动续轮还在跑，然后干等）。
     *
     * @param {{action: string, objective: string, exec: any, fallbackPhase?: string}} input
     *   `action`：**调用方给的动作标签**，原样写进留痕的 reason（如 'goal_route reopen' /
     *   'goal_amend'）—— 标签由调用方给，才不会出现「goal_route amend」这种不存在的动作。
     * @returns {Promise<{note: string|null, record: boolean, from: string, to: string, reason: string}>}
     */
    const resyncNativeGoal = async ({ action, objective, exec, fallbackPhase = '' }) => {
        // 同步**前**读一次原生目标的 phase（只读；读不到就退回看板那边的 phase，不猜）。
        let beforePhase = '';
        try {
            const state = typeof nativeSync?.readState === 'function'
                ? await nativeSync.readState({ objective, exec })
                : null;
            beforePhase = String(state?.phase ?? '').trim();
        } catch {
            beforePhase = '';
        }
        if (beforePhase === '') beforePhase = String(fallbackPhase ?? '').trim();
        const outcome = {};
        const note = await syncNativeGoal({ objective, exec, outcome });
        const status = String(outcome.status ?? '');
        // ★ 没有原生目标这一路（没开同步 / 不是主会话 / 目标文本一样 / 服务不在）：
        //   **没有 phase 变化可记** —— 硬记一条就是把「没发生」写成「发生了」。
        const record = status === 'created' || status === 'edited'
            || status === 'edited-resumed' || status === 'degraded';
        if (!record) return { note, record: false, from: '', to: '', reason: '' };
        const degraded = status === 'degraded';
        const afterPhase = String(outcome.phase ?? '').trim();
        // from / to 说的是**原生目标**的 phase 变化（看板那边的 phase 变化由 kind='phase' 那条记）。
        const from = beforePhase === '' ? 'unknown' : beforePhase;
        const to = degraded ? from : (afterPhase === '' ? 'active' : afterPhase);
        const reason = degraded
            ? `原生目标未能恢复（degraded：${outcome.reason === '' ? '未知原因' : outcome.reason}）：`
                + '看板仍在推进，但自动续轮不会自己继续'
            : (beforePhase === 'complete'
                ? `原生目标已重建（${action}：原生目标已完成 → 新建一个，自动续轮恢复）`
                : `原生目标已同步（${action}：原生目标 phase ${from} → ${to}）`);
        return { note, record: true, from, to, reason };
    };

    const handleDeclare = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        // ★★ 目标执行文档的二审（**先于写账本**）：传了 execDoc 就得五个小节齐。
        //   ★ 不传 = 完全不参与（不写、不报错）—— 存量调用一个字都不受影响。
        const execDocInput = typeof args?.execDoc === 'string' ? args.execDoc : null;
        if (execDocInput !== null) {
            const missing = missingExecDocSections(execDocInput);
            if (missing.length > 0) {
                return failure(goalId, execDocRejectionMessage(missing));
            }
        }
        // ★★ t9（F-I）：**已有契约时以它为基线**（与 handleAmend 的 normalizeContract(patch, current) 一致）——
        //   否则「没给的字段」会被**清空**：重复 declare 只带 objective 就会静默清空 allow / deny。
        //   ★ deny 是**禁止项**：清空它 = 范围变宽 = 实质放松，而降级判定按设计不看 allow / deny，
        //     所以那把闸根本拦不住 —— 只能从「不让它被清空」这一侧堵。
        //   ★ 首次声明没有基线 → 仍用 emptyContract()（**显式分支**，别让首次声明继承一个空壳）。
        const current = await ledger.read(goalId);
        let contract;
        try {
            // ★ 2026-11-26（施工单②）：先把 acceptance 解码（伪 XML / JSON 文本 → 结构化对象），
            //   再交给契约归一化 —— 对象不许在这一步之前被摊平成文本。
            contract = normalizeContract(withDecodedAcceptance(args), current ? current : emptyContract());
        } catch (error) {
            return failure(goalId, `目标契约格式不对：${error?.message ?? error}（本次没有写入账本）`);
        }
        if (contractIsEmpty(contract)) {
            return failure(goalId, '目标契约不能是空的：至少写 objective，或 allow / deny / acceptance 之一（本次没有写入账本）');
        }
        // ★★ t85（F-3）：**首次声明**里带 `done: true` 的里程碑 = **放松验收标准** → 要人类点头。
        //   为什么首次声明也要过这道（降级闸在这里帮不上忙）：
        //     · 里程碑的「完成」只能由账本里的 **accept 记录**说了算 ——
        //       要么带一条宿主亲自跑过、退出码为 0 的证据命令，
        //       要么是**用户本人当面确认**（goal_accept 带 byUser:true）。
        //     · 契约里写一个 `done: true` 是**模型自己宣布验收完成**：账本里没有任何
        //       accept 记录（没有证据），读侧却照样把它当完成（面板与卡片都点亮），
        //       它从此不再进 goal_complete 的拦截清单 —— **无证据的自我宣布完成**。
        //     · 修订路径由 rules.js 的判据 ⑥ 拦（新增带 done:true 的里程碑 = 降级）；
        //       但**首次声明**没有基线可比 —— 模型只要从零声明一份带 done:true 的契约，
        //       就把整道降级闸绕开了（「声明的那一刻就已经完成」天然是无证据自证）。
        //   ★ 所以这里跟修订走**同一把尺子**：要人类许可（用户 2026-11-09 定的规矩），
        //     「别的放松动作都要人类点头，唯独这个不用 —— 不一致」（rules.js 原注释）。
        //   ★ 拿不到许可 = fail-closed（拒绝，账本一字不写）。
        //   ★ 正确路径（消息里写清楚，别让模型反复试）：先声明（不带 done），
        //     再用 goal_accept 记完成（带证据，或用户当面确认时带 byUser:true）。
        if (current === null) {
            const declaredDone = milestonesDeclaredDone(contract.acceptance);
            if (declaredDone.length > 0) {
                const reasons = [
                    '契约里有里程碑自带 done: true（'
                    + declaredDone.slice(0, 3).map((one) => `${one.id}（${one.title}）`).join(' / ')
                    + (declaredDone.length > 3 ? ' 等 ' + declaredDone.length + ' 条' : '')
                    + '）',
                ];
                const approved = await resolveDowngradeApproval(
                    downgradeApproved,
                    { goalId, sessionId: String(exec?.agent?.session?.id ?? '').trim(), objective: String(contract?.objective ?? ''), reasons },
                    { warn: (message) => logger?.warn?.(message) },
                );
                if (!approved) {
                    return failure(
                        goalId,
                        '拒绝：这份契约里有里程碑**自带 done: true**（'
                        + declaredDone.slice(0, 3).map((one) => `${one.id}（${one.title}）`).join(' / ')
                        + (declaredDone.length > 3 ? ' 等 ' + declaredDone.length + ' 条' : '')
                        + '）—— 里程碑的「完成」只能由 **goal_item（action:"accept"）** 记'
                        + '（带一条宿主能亲自重跑、退出码为 0 的证据命令；'
                        + '或用户本人当面确认时带 byUser:true），'
                        + '契约里自己写一个 done 只是**声明**，账本里没有任何证据'
                        + '（本次没有写入账本）。'
                        + '★ 这种「声明即已完成」也算**降级 / 缩减**，需要**人类许可**。'
                        // ★★ t5（F-T1）：文案必须与实现**逐字对齐** ——
                        //   以前这里写的是「用户说一句『可以』就当场放行」的口径，
                        //   但实现的口径是「用户必须**在闸问过之后**才说话」——
                        //   闸问的那一刻，你**之前**那句话必然排在它前面 → 不算数。
                        //   所以「第一次必然被拒」是**设计后果**，必须写进文案，
                        //   否则用户体感是「插件在跟我对着干」。
                        + '⚠ **第一次一定会被拒**（不是故障）：闸问你的那一刻，'
                        + '你**之前**那句话必然排在它前面 → 不算数。'
                        // ★★ 2026-11-24：面板上那个「点头」按钮**撤了**（面板里那块旧界面内容已去掉）——
                        //   这里**不许再写**「在面板上点按钮」（会指向一个不存在的按钮）；
                        //   只说真实存在的那条路：闸问过之后，用户在对话里再说一句话。
                        + '出口只有一个：闸问过之后，**在对话里说一句同意的话**'
                        + '（比如「可以，就按你说的改」），下一次调用就放行。'
                        + '不想等许可就把里程碑**不带 done** 先声明，再用 goal_item（action:"accept"）逐条标完成。',
                    );
                }
            }
        }
        // ★★ t7（F-E）：**重复 declare = 实质修订** → 也要过降级闸（跟 goal_amend 同一道）。
        //   为什么必须接：重复 declare 记进账本的是 kind='amend' 的条目（见下面的 kind），
        //   走的却是**没有闸**的那条路 —— 模型把里程碑写成 done:true、改调 goal_lifecycle
        //   就能绕过 goal_amend 的闸，账本里还没有任何人类许可记录。
        //   ★ 闸在**写账本之前**（与 handleAmend 同一顺序）：拒绝 → 账本一字不写。
        //   ★ 首次声明（current 为 null）不受影响 —— 那是声明，不是修订。
        // ★★★ task-9：替这张卡（放行这次替换的证据：问句卡的时刻 + 原文）。
        //   ★ 声明在**函数层**（不在下面的 if (current) 块里）—— 账本记账那几行在块外。
        let declareReplacementCard = null;
        if (current) {
            // ★★ t11（F-K）：**空修订硬拒绝** —— 与 handleAmend **同一把尺子**（判据逐字照抄：
            //   diffContracts 为空 = 没有任何字段真的变化）。
            //   为什么必须补：重复 declare 走的是**修订**路径，写出的条目带 state:'active' ——
            //   所以「内容原样再传一遍」会把**已完成的目标重开成进行中**，
            //   还多一条 phase 留痕、修订号 +1（纯噪音）。
            //   ★ 用户 2026-11-06 在 amend 那边亲手抓到过这条绕过路径 ——
            //     同一个语义、两个入口，不该只有一边有守卫。
            //   ★ 必须在**写账本之前**拒（否则修订号已经被噪音污染）。
            const changed = diffContracts(current, contract);
            // ★ 目标执行文档**也算一次真变化**（文档内容真的变了 = 记录变了，不是空转）。
            //   不带 execDoc 的重复声明照旧拒（那条闸一个字都不动）。
            if (Object.keys(changed).length === 0 && execDocInput === null) {
                return failure(
                    goalId,
                    '拒绝：这次重复声明**没有任何字段真的变化**（没有写入账本，修订号也不会 +1）。'
                    + '里程碑完成或进展请用 goal_item（action:"accept" / action:"milestone"）；'
                    + '只有目标本身（范围 / 验收 / 方向）真的变了才该用 goal_contract（action:"amend"）（别用 goal_lifecycle（action:"declare"）重复声明）。',
                );
            }
            // ★★★ 2026-11-30（task-1）：**重复 declare 也要过替换闸** —— 与 goal_amend 同一把尺子。
            //   为什么必须补（真机实测挖出来的旁路，不是推测）：重复 declare 走的是**修订**路径，
            //   它把整份 acceptance 换掉；这里原来只挡了「降级」，而降级闸 2026-11-14 起
            //   已不拦截 ⇒ 模型只要**再声明一次**就能绕过 goal_amend 那道替换闸 ——
            //   同一个后果（已勾进度被抹掉），换一条路走。
            //   ★ 判据**完全复用** goal_amend 那两个纯函数（不另造第二套口径）：
            //     ① detectLostAcceptance —— 按标题配对，**已勾的条目**在新清单里没了；
            //     ② migrateAcceptanceMilestones 的 voided —— 条目还在，但它下面的**里程碑**
            //        认不出原来那条（id 与标题全换）⇒ 那个勾会被**作废**。
            //   ★ 拒绝时：账本一笔不写、修订号不动、契约不变（与 handleAmend 同一行为）。
            //   ★ 只在**这次真的会丢勾**时拦；整段替换的全是没勾的条目 → 照旧放行
            //     （不新增打扰；「没勾的整段替换要不要点名」是另一件事，本单不做）。
            let declareLost = [];
            let declareVoided = 0;
            let declareVoidedItems = [];
            try {
                const declareEntries = await ledger.history(goalId);
                let declareAcceptedTitles = new Set();
                try {
                    declareAcceptedTitles = acceptedTitlesFromLedger(declareEntries, current.acceptance);
                } catch (error) {
                    // ★ 读账本里的勾选状态失败**不许连累这次声明**（声明本身可能是合法的）—— 按「没勾过」处理。
                    logger?.warn?.(
                        `[goal_lifecycle] 读账本里的勾选状态失败（按没勾过处理）: ${error?.message ?? error}`,
                    );
                }
                declareLost = detectLostAcceptance(
                    current.acceptance,
                    contract.acceptance,
                    declareAcceptedTitles,
                );
                const declareMigration = migrateAcceptanceMilestones(
                    current.acceptance,
                    contract.acceptance,
                    { entries: declareEntries },
                );
                declareVoided = declareMigration.voided;
                declareVoidedItems = declareMigration.voidedItems;
            } catch (error) {
                // ★ 试算失败**不许连累这次声明** —— 按「没丢勾」处理（宁可放行也不把声明搞挂）。
                logger?.warn?.(
                    `[goal_lifecycle] 替换闸试算失败（按没丢勾处理）: ${error?.message ?? error}`,
                );
            }
            if (declareLost.length > 0 || declareVoided > 0) {
                // ★ 第一关：没带 confirmReplace → 照旧拒（文案一个字都不改）。
                if (args?.confirmReplace !== true) {
                    // ★ 拒绝分支**不再附 duplicate-declare 那条软提醒**：拒绝文案已经把话说清楚了。
                    //   ★ 文案里点明是 **goal_lifecycle**（本次调用的工具）——同一把尺子被两个入口共用，
                    //   抬头和「第二条出路」不能说错工具名（否则模型收到「你调的工具不对，叫另一个来」）。
                    return failure(goalId, lostAcceptanceRejectionMessage(declareLost, declareVoidedItems, 'goal_lifecycle'));
                }
                // ★★★ task-9：第二关 —— **带 confirmReplace 也不够**：
                //   必须有一张窗口内的问句卡作证，且卡里写清了要作废什么。
                const declareCardCheck = confirmReplacementByAskCard(goalId, {
                    lost: declareLost,
                    voidedItems: declareVoidedItems,
                    toolName: 'goal_lifecycle',
                });
                if (!declareCardCheck.ok) return failure(goalId, declareCardCheck.message);
                declareReplacementCard = declareCardCheck.card;
            }
            const downgradeReasons = contractDowngradeReasons(current, contract);
            if (downgradeReasons.length > 0) {
                // ★★ 2026-11-14 用户拍板：降级**不再拦截**（原话「再把降级判断去掉，降级的闸不要了，
                //   误判率太高了」）。误判来源是判定口径本身：改一句措辞、调一个里程碑 id、
                //   把验收条从 3 条合并成 2 条，都会被判成「降级」→ 用户被追问，模型被挡住。
                //   ⇒ 这里**只记录、不拒绝**：算出来的原因留给账本与面板浮窗（浮窗不分升降级，
                //     契约或里程碑一变就弹），写账本照常往下走。
                //   ★ 删掉的是**拒绝分支**，不是判定本身 —— contractDowngradeReasons 仍然要算，
                //     面板要靠它说清「这次改了什么」。resolveDowngradeApproval 不再从这里调用，
                //     但函数本体保留（别的地方还要它，删了会连带坏）。
                logger?.warn?.(
                    '[goal_lifecycle] 这次修订像是降级（**已放行**，仅记录）：' + downgradeReasons.join('；'),
                );
            }
        }
        const revision = (await ledger.currentRevision(goalId)) + 1;
        const kind = current ? 'amend' : 'declare';
        const reason = current
            ? 'goal_lifecycle 重复调用：未提供修改理由，按修订记账'
            : '首次声明目标契约';
        // ★ 人话一句（可选）：面板默认显示它，台账原文一个字不动。
        const plain = typeof args?.plainReason === 'string' ? args.plainReason.trim() : '';
        const phaseBefore = phaseOfEntries(await ledger.history(goalId));
        await recordPhaseChange({
            goalId,
            before: phaseBefore,
            after: 'active',
            trigger: 'goal_lifecycle',
        });
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind,
            // ★ 声明 / 修订 = **重新开工** → 状态回到「进行中」。
            //   （目标完成之后再声明一次，状态就从「已完成」变回「进行中」，
            //     而且账本里**留了这条记录** —— 谁改的状态、什么时候改的，查得到。）
            state: 'active',
            from: current,
            to: contract,
            reason,
            by: 'model',
            ...(plain === '' ? {} : { plain }),
            // ★★★ task-9：这次替换是靠**问句卡**放行的 → 把那张卡记进账本
            //   （时刻 + 用户到底被问了什么），事后查得到「谁问的、问了什么」。
            ...(declareReplacementCard
                ? { userApproved: { at: declareReplacementCard.at, question: declareReplacementCard.evidence } }
                : {}),
        });
        // 快照同步更新：守卫下一眼就能看到这份契约（不等异步刷新）。
        notifyContractChanged(goalId, entry.to, entry);
        // ★★ 目标执行文档落盘（**覆盖写**：保持最新状态，不追加）。
        //   ★ 写在账本成功**之后**：账本写成功 = 这次声明成立；
        //   文档写不进去只 warn（writeExecDocument 自己吞异常），不把声明搞挂。
        const execDocPath = execDocInput === null ? null : writeExecDocument(goalId, execDocInput);
        // 原生目标联动（开关关着 / 没有 goals 服务 / 不是主会话 → 什么都不做）。
        // ★★ 2026-12-01：**这里刻意不写 native-resync 留痕**（与 goal_amend 不同）——
        //   两个原因，都不是「懒得写」：
        //   ① 既有断言钉死了「声明之后账本里**最后一条就是那条契约条目**」
        //      （test/tools.test.mjs 的「重新开工」用例：afterDeclare.at(-1).kind === 'amend'）
        //      和「同步抛错时账本里除 phase 外**恰好 1 条**」
        //      （「同步器抛错也不许影响 goal_lifecycle」用例）——
        //      declare 之后再追加任何一条留痕都会把这两条断言打破，而 test/** 不许改。
        //   ② resyncNativeGoal 会先读一次原生目标（readState），而 **readState 没有 sync 那把
        //      主会话守卫** —— declare 走它，成员会话就会去碰 goals 服务
        //      （同一个用例断言「子代理会话一次都不许调原生目标」）。
        //   ⇒ declare 的留痕留给下一张单：那时要连带把「最后一条是契约条目」这条断言一起改。
        const nativeNote = await syncNativeGoal({ objective: contract.objective, exec });
        const prefix = current ? '目标契约已修订' : '目标契约已声明';
        // ★ 声明即校验：当场指出「哪里写不对、应该怎么写」，并给一份可复制的修正版。
        const workspace = workspaceRootOf(exec);
        const review = reviewContractPaths({
            allow: contract.allow,
            deny: contract.deny,
            workspaceRoot: workspace.root,
            rootTrusted: workspace.trusted,
        });
        const warnings = [...review.warnings];
        if (current) {
            warnings.unshift({
                code: 'duplicate-declare',
                entry: '',
                hint: '这个会话已经有目标契约了 —— 改它应该用 goal_contract（action:"amend"，带理由），不是再声明一次。',
                suggestion: null,
            });
        }
        // ★★ 里程碑措辞预检（**只提醒，不拦截**）。
        //   治的是这条死循环：里程碑写成代码实现细节 → 验收员判「证据不够」
        //   → 补证两次后锁死 → 只能改措辞 → 改措辞要人类发话 → 用户每次亲自救场。
        //   ★ 声明**照旧成功**：因为措辞就拒绝声明 = 新的死锁（模型改不掉措辞就被拦死）。
        const wordingHints = milestoneWordingHints(contract.acceptance);
        // ★★★ t29（施工总纲 §15.4「可证伪性预检」）：声明 / 修订时检出
        //   **复合验收 / 实现细节 / 不可证措辞**，当场给改写建议（带工具与参数）。
        //   ★ **只提示不拦**：`blocking` 恒为 false —— 声明已经成功，这里只是把
        //     「以后为什么勾不上」提前说清（因为措辞就拒绝声明 = 新的死锁）。
        const acceptancePreflight = preflightAcceptance(contract.acceptance);
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            plain: entry.plain ?? '',
            warnings,
            wordingHints,
            acceptancePreflight,
            suggestedAllow: review.suggestedAllow,
            message: `${prefix}（revision ${entry.revision}）。${contractLine(entry.to)}。`
                + '后续所有改动都要落在这份契约里；要改它请调用 goal_contract（action:"amend"）并写清理由。'
                + (entry.plain ? '（已记一句人话，面板默认显示它）' : '')
                + (nativeNote ? `（${nativeNote}）` : '')
                + (execDocPath ? `（目标执行文档已写入：${execDocPath}）` : '')
                + (wordingHints.length > 0
                    // ★ 措辞提醒**不阻塞**：声明已经成功了，这里只是把「怎么写才对」说清楚。
                    ? `\n\n⚠ 有 ${wordingHints.length} 条里程碑措辞提醒（**只是提醒，这次声明已经生效**）：\n`
                        + wordingHints.map((hint) => `  - ${hint}`).join('\n')
                    : '')
                // ★★★ t29：可证伪预检（**只提示不拦**）—— 与上面那条措辞提醒分开列：
                //   这一段判的是「这条验收以后能不能被一条命令证明」。
                + (acceptancePreflight.clean
                    ? ''
                    : `\n\n⚠ 可证伪预检：有 ${acceptancePreflight.issues.length} 处以后可能勾不上`
                        + '（**只是提醒，这次声明已经生效**）：\n'
                        + acceptancePreflight.issues.map((issue) => `  - ${issue.where}·${issue.kind}：${issue.suggestion}`
                            + `\n    改法：${issue.rewrite.tool}（${issue.rewrite.params}）`).join('\n'))
                + (warnings.length > 0
                    // ★★ 2026-11-06 修（P5）：以前这里只拼 `w.code`（键名），人看见的是
                    //   「有 2 条提醒（relative-allow、relative-allow）」——
                    //   既不知道哪一条有问题，也拿不到该改成什么，等于让人对着一串代号干瞪眼。
                    //   现在每条都带上 hint（哪里不对）和 suggestion（该改成什么）；
                    //   suggestion 为 null 时**明说为什么给不出**，而不是留个空白。
                    ? `⚠ 有 ${warnings.length} 条提醒，逐条如下：\n`
                        + warnings.map((w) => {
                            const head = w.entry === '' ? `· [${w.code}]` : `· [${w.code}] ${w.entry}`;
                            const hint = w.hint ? `\n    哪里不对：${w.hint}` : '';
                            const fix = w.suggestion
                                ? `\n    建议改成：${w.suggestion}`
                                : '\n    给不出自动建议：认不出工作区根，请写成绝对路径';
                            return head + hint + fix;
                        }).join('\n')
                        + (review.suggestedAllow.length > 0
                            ? `\n\n建议的完整 allow 清单（整份复制去 goal_contract（action:"amend"））：\n${review.suggestedAllow.map((v) => `  - ${v}`).join('\n')}`
                            : '')
                    : ''),
        };
    };

    // ── goal_amend ──────────────────────────────────────────────────────────
    const handleAmend = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        // ★★ 目标执行文档的二审（**先于写账本**）：传了 execDoc 就得五个小节齐。
        //   ★ 不传 = 完全不参与（不写、不报错）—— 存量调用一个字都不受影响。
        const execDocInput = typeof args?.execDoc === 'string' ? args.execDoc : null;
        if (execDocInput !== null) {
            const missing = missingExecDocSections(execDocInput);
            if (missing.length > 0) {
                return failure(goalId, execDocRejectionMessage(missing));
            }
        }
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        // ★★★ t78：把 ack 从「自证」变成「可被事后推翻的断言」——
        //   记下当期 round intent（最近一条 kind=round 的 intent，没有就 null），
        //   理由敷衍时**只提示不拒绝**。
        // ★ 容错：测试里的账本桩可能只有 append/read/currentRevision，没有 history。
        let ackTrailAll = [];
        try { ackTrailAll = await ledger.history(goalId, 500); } catch { ackTrailAll = []; }
        const roundIntent = (() => {
            for (let i = ackTrailAll.length - 1; i >= 0; i -= 1) {
                if (String(ackTrailAll[i]?.kind ?? '') === 'round') return String(ackTrailAll[i]?.intent ?? '');
            }
            return null;
        })();
        const lazyHint = isLazyAckReason(reason)
            ? ' ⚠ 对账理由没有说明「本轮做的事对应契约的哪一条」。本次已记账，但下轮可能被要求解释。'
            : '';
        if (reason.length < REASON_MIN_LENGTH) {
            return failure(
                goalId,
                `goal_contract（action:"amend"）需要一个至少 ${REASON_MIN_LENGTH} 个字符的理由`
                + `${reason.length > 0 ? `（现在只有 ${reason.length} 个）` : '（现在是空的）'}`
                + '：没有理由的修订不算数，本次没有写入账本。',
            );
        }
        // ★★★ t14（task-14）：**两条路不能一起走** —— acceptance（整段替换）与
        //   appendMilestones（只追加）只能选一条；同时传 → 这次调用直接被拒（账本一字不写）。
        const appendRaw = args?.appendMilestones;
        const appendProvided = appendRaw !== undefined && appendRaw !== null;
        const appendInput = Array.isArray(appendRaw) ? appendRaw : null;
        const hasAcceptanceArg = args?.acceptance !== undefined;
        if (hasAcceptanceArg && appendProvided) {
            return failure(goalId, ACCEPTANCE_APPEND_CONFLICT_MESSAGE);
        }
        if (appendProvided && appendInput === null) {
            return failure(goalId, 'appendMilestones 必须是数组（现在拿到的是 ' + JSON.stringify(appendRaw) + '）');
        }
        const patch = {};
        for (const field of CONTRACT_FIELDS) {
            if (args?.[field] === undefined) continue;
            // ★ 2026-11-26（施工单②）：acceptance 走解码层（伪 XML / JSON 文本 → 结构化对象）。
            patch[field] = field === 'acceptance'
                ? normalizeAcceptanceInput(args[field])
                : args[field];
        }
        // ★ execDoc 也算「带上了要改的内容」（文档更新本身就是要改的东西）。
        //   appendMilestones 同样算「带上了要改的内容」（它就是往清单末尾加东西）。
        if (Object.keys(patch).length === 0 && execDocInput === null && !appendProvided) {
            return failure(goalId, 'goal_contract（action:"amend"） 没有带上任何要改的内容（objective / allow / deny / acceptance / appendMilestones / execDoc 至少给一个）');
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_lifecycle（action:"declare"）声明，再修订');
        }
        // ★★★ t14（task-14）：**appendMilestones = 只加不删的安全路**。
        //   已有条目一个字节不动（直接沿用 current.acceptance），只把新条目追加到末尾。
        if (appendInput !== null) {
            const appended = normalizeAcceptanceInput(appendInput);
            const existing = Array.isArray(current.acceptance) ? current.acceptance : [];
            patch.acceptance = [...existing, ...appended];
        }
        let next;
        try {
            next = normalizeContract(patch, current);
        } catch (error) {
            return failure(goalId, `修订内容格式不对：${error?.message ?? error}（本次没有写入账本）`);
        }
        const changed = diffContracts(current, next);
        // ★★ 空修订硬拒绝（2026-11-06，用户抓到的绕过路径）：
        //   我用「内容原样再传一遍」的 amend 把修订号 +1，只为触发浮窗 ——
        //   但实际发生的是「某条里程碑完成了」，不是「目标变了」。
        //   标准：里程碑完成 / 进展 → goal_milestone；只有目标本身（范围 / 验收 / 方向）
        //   真的变了才该 goal_amend。**必须在写账本之前拒**，否则修订号会被噪音污染。
        // ★ 目标执行文档**也算一次真变化**（文档内容真的变了 = 记录变了，不是空转）。
        //   不带 execDoc 的空修订照旧拒（那条闸一个字都不动）。
        if (Object.keys(changed).length === 0 && execDocInput === null) {
            return failure(
                goalId,
                '拒绝：这次修订**没有任何字段真的变化**（没有写入账本，修订号也不会 +1）。'
                + '里程碑完成或进展请用 goal_item（action:"accept" / action:"milestone"）；'
                + '只有目标本身（范围 / 验收 / 方向）真的变了才该用 goal_contract（action:"amend"）。',
            );
        }
        // ★★★ 2026-11-30（task-1）：**迁移挪到替换闸之前**。
        //   原因：闸的第二条判据是「迁移有没有作废勾」（条目同名、里程碑被换那一类），
        //   所以 migration 必须**先算**，闸才看得到它。
        //   ★ 降级判据只看 `next`（**迁移前**那份），迁移挪到它前面**不改变**判据结果 ——
        //     判据⑤⑥（把没做的翻成做了 / 新增一条自带 done）仍然只看**模型的意图**，
        //     不会被迁移出来的 done 触发（否则每次改措辞都要人类点头 = 新死锁）。
        // ★★★ B层★★★-1（2026-11-22 用户拍板方案 B）：修订时把旧里程碑的**完成态**
        //   按稳定 id 迁移到新清单上 —— 不迁移的话，改个措辞就把已挣到的勾全抹掉
        //   （真机实测：修订前面板 6/6，修订后掉 0/6）。
        //   ★ 只在模型**真的改了 acceptance** 时才迁（只改 objective/allow/deny 时不碰）。
        let finalNext = next;
        let migration = { kept: 0, voided: 0, voidedItems: [] };
        if (patch.acceptance !== undefined) {
            try {
                migration = migrateAcceptanceMilestones(current.acceptance, patch.acceptance, {
                    entries: await ledger.history(goalId),
                });
                finalNext = normalizeContract({ ...patch, acceptance: migration.acceptance }, current);
            } catch (error) {
                // ★ 迁移失败**不许连累这次修订**（修订本身是合法的）—— 按原样写，只是勾选没保住。
                logger?.warn?.(`[goal_contract] 勾选状态迁移失败（按原样修订）: ${error?.message ?? error}`);
                finalNext = next;
                migration = { kept: 0, voided: 0, voidedItems: [] };
            }
        }
        // ★★★ t14 / t15（task-1 修订）：**替换不许悄悄冲掉已打勾的进度**（先于写账本）。
        //   两类损失都要拦（任一命中就拒，除非带 confirmReplace: true）：
        //     ① lostAcceptance —— **条目**没了（按标题配对），且那个条目勾过；
        //     ② migration.voided —— 条目还在，但它下面的**里程碑**认不出原来那条
        //        （id 与标题都变了）→ 那个勾会被**作废**。
        //   ★ 第二类是 2026-11-30 用户复现出来的漏网：闸按**条目标题**配对，
        //     条目同名就「不算丢」⇒ 同一个勾被悄悄作废（进度 1/3 掉 0/2）。
        //   ★ 被拒时账本**一笔都不写**、修订号也不推进（下面 return 在 append 之前）。
        let lostAcceptance = [];
        // ★★★ task-9：**替这张卡**（放行这次替换的证据：问句卡的时刻 + 原文）。
        //   走账本时记进 acceptance-replaced 条目（userApproved 是账本的**基础字段**，
        //   不在按 kind 放行的白名单里 —— 所以不用改 ledger.js 的字段表）。
        let replacementCard = null;
        // ★★★ droppedAcceptance：**这次整段替换掉了哪几条**（**不看有没有打勾**）。
        //   用户 2026-11-29 真正踩到的坑：一条都没勾过时，5 条验收被静默冲掉，
        //   返回值只说「改动：acceptance」—— 一个字不提删了什么。
        let droppedAcceptance = [];
        if (patch.acceptance !== undefined) {
            let acceptedTitles = new Set();
            try {
                acceptedTitles = acceptedTitlesFromLedger(
                    await ledger.history(goalId),
                    current.acceptance,
                );
            } catch (error) {
                // ★ 读账本失败**不许连累这次修订**（修订本身是合法的）—— 按「没勾过」处理。
                logger?.warn?.(
                    `[goal_contract] 读账本里的勾选状态失败（按没勾过处理）: ${error?.message ?? error}`,
                );
            }
            lostAcceptance = detectLostAcceptance(current.acceptance, patch.acceptance, acceptedTitles);
            droppedAcceptance = detectDroppedAcceptance(current.acceptance, patch.acceptance);
            const wouldVoid = migration.voided > 0;
            if (lostAcceptance.length > 0 || wouldVoid) {
                // ★ 第一关：没带 confirmReplace → 照旧拒（文案一个字都不改）。
                if (args?.confirmReplace !== true) {
                    return failure(
                        goalId,
                        lostAcceptanceRejectionMessage(lostAcceptance, migration.voidedItems),
                    );
                }
                // ★★★ task-9：第二关 —— **带 confirmReplace 也不够**：
                //   confirmReplace 是**模型自己**填的参数（自助开关）；
                //   真正作废用户已挣到的进度，必须有一张**窗口内的问句卡**作证，
                //   而且卡里要写清这次要作废哪几条（系统按卡里的原文逐条核对）。
                const cardCheck = confirmReplacementByAskCard(goalId, {
                    lost: lostAcceptance,
                    voidedItems: migration.voidedItems,
                    toolName: 'goal_contract（action:"amend"）',
                });
                if (!cardCheck.ok) return failure(goalId, cardCheck.message);
                replacementCard = cardCheck.card;
            }
        }
/**
 * ★★★ t65：**降级许可的唯一判定口**（导出只是为了能被用例直接钉住）。
 *
 * 语义（用户 2026-11-09 的口径）：**本会话 10 分钟内，用户本人真的发过话**才算许可。
 * ★ fail-closed：回调**没注入**（宿主/调用方忘了接线）时返回 `false` —— 拒绝，绝不静默放行。
 *   以前这里是 `typeof downgradeApproved !== 'function'` ＝ 恒真，等于把这道锁整个打开。
 *
 * @param {Function|null} downgradeApproved 由 index.js 注入的查询函数。
 * @param {{goalId: string, reasons: string[]}} request 查询参数。
 * @param {{warn?: Function}} [hooks] 日志出口（查询抛错时留痕，但仍按未许可处理）。
 * @returns {Promise<boolean>}
 */
        // ★★ t19（2026-11-09 用户口径）：**降级必须人类许可**。


        //   pre-execute 的闸是第一道；这里是**工具层兜底** —— 任何入口（面板 / 别的插件 / 直接调用）
        //   走 handleAmend 想缩减验收，同样会被挡住。★ 拿不到许可就是**不放行**（fail-closed）。
        const downgradeReasons = contractDowngradeReasons(current, next);
        if (downgradeReasons.length > 0) {
            // ★★ 2026-11-14 用户拍板：降级**不再拦截**（同 handleDeclare 那处的口径）。
            //   改措辞、调里程碑 id、把两条验收合并成一条，都会被判「降级」→ 误伤太多。
            //   ⇒ 只记录、不拒绝；算出来的原因留给账本与面板浮窗（变化就提示，不分升降级）。
            //   ★ 判定能力本身保留（contractDowngradeReasons 照算），删的只是拒绝分支。
            logger?.warn?.(
                '[goal_contract] 这次修订像是降级（**已放行**，仅记录）：' + downgradeReasons.join('；'),
            );
        }
        const objectiveChanged = changed.objective !== undefined;
        // ★★ t24（M9）：**目标真的被改写之后**，把旧目标下才成立的验收条标成 waived。
        //   顺序很关键：这段在降级闸**之后** —— 没拿到人类许可的 amend 根本走不到这里，
        //   所以「重算」永远是许可之后的结果，不是绕开许可的捷径。
        //   只追加验收条（objective 没动）时 plan.recalc === false，一个 waived 都不产生。
        const recalc = acceptanceRecalcPlan(current, next);
        const waived = recalc.recalc === true && Array.isArray(recalc.waived) ? recalc.waived : [];
        const revision = (await ledger.currentRevision(goalId)) + 1;
        const at = now();
        const plain = typeof args?.plainReason === 'string' ? args.plainReason.trim() : '';
        // ★ 「用户同意过」的系统证据：**只标记，不拦截**。
        //   守卫看到问句卡就记一条（卡弹过 + 问题原文 + 时刻）；这里按 30 分钟窗口找最近一张。
        //   找不到 → 条目带 missingCard，并落一条判定记录（口头同意也合法）。
        let userApproved = null;
        if (objectiveChanged && typeof approvalLookup === 'function') {
            try {
                const found = approvalLookup(goalId, at);
                if (found && Number.isFinite(Number(found.at))) {
                    userApproved = { at: Number(found.at), question: String(found.question ?? '') };
                }
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 问句卡查询失败（按没有卡处理）: ${error?.message ?? error}`,
                );
            }
        }
        const missingCard = objectiveChanged && userApproved === null;
        const phaseBefore = phaseOfEntries(await ledger.history(goalId));
        await recordPhaseChange({
            goalId,
            before: phaseBefore,
            after: 'active',
            trigger: 'goal_contract',
        });
        const entry = await ledger.append({
            goalId,
            revision,
            at,
            kind: 'amend',
            // ★ 修订 = 重新开工 → 状态回到「进行中」（完成过再修订 likewise）。
            state: 'active',
            from: current,
            to: finalNext,
            reason,
            by: 'model',
            ...(plain === '' ? {} : { plain }),
            ...(userApproved === null ? {} : { userApproved }),
            ...(missingCard ? { missingCard: true } : {}),
            ...(waived.length > 0 ? { waived } : {}),
        });
        // ★★★ t14（task-14）/ task-1：**这次替换冲掉了条目** → 账本里留一条痕。
        //   ★ 2026-11-30 扩到「**没打勾也留**」：用户真正踩到的坑是「一条都没勾过时，
        //     5 条验收被静默冲掉，账本一个字都没留」—— 留痕是事后能查清的唯一凭据。
        //   ★ 记账是「尽力而为」：账本不认这个 kind（它不在 kind 白名单里）就跳过，
        //     绝不因为记不上这一笔就把这次修订搞挂 —— 修订本身是合法的。
        if (droppedAcceptance.length > 0 || lostAcceptance.length > 0 || migration.voided > 0) {
            try {
                await ledger.append({
                    goalId,
                    revision,
                    at,
                    kind: 'acceptance-replaced',
                    by: 'model',
                    lostCount: lostAcceptance.length,
                    lostTitles: lostAcceptance.map((one) => one.title),
                    lostItems: lostAcceptance,
                    droppedCount: droppedAcceptance.length,
                    droppedTitles: droppedAcceptance.map((one) => one.title),
                    // ★★★ task-1 追加：**「勾被作废」这一档也要说得清是哪个里程碑**。
                    //   这一档 dropped=0、lost=0，只有 voided>0；不记这两个字段，
                    //   账本里就只剩「发生过一次替换」，看不出是哪条进度没的。
                    voided: migration.voided,
                    voidedItems: migration.voidedItems,
                    // ★★★ task-9：把「放行这次替换的证据」一起记下来 ——
                    //   问句卡的时刻 + 原文（用户到底被问了什么）。
                    //   ★ userApproved 是账本的**基础字段**（对所有 kind 都建），
                    //   不在按 kind 放行的白名单里 → 不用改 ledger.js 的字段表。
                    ...(replacementCard
                        ? { userApproved: { at: replacementCard.at, question: replacementCard.evidence } }
                        : {}),
                });
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 记 acceptance-replaced 留痕失败（不影响这次修订）: ${error?.message ?? error}`,
                );
            }
        }
        // 快照同步更新：守卫下一眼就能看到修订后的契约（不等异步刷新）。
        notifyContractChanged(goalId, entry.to, entry);
        // ★★ 目标执行文档落盘（**覆盖写**：后续有变化时再传一次即可保持最新状态）。
        //   ★ 写在账本成功**之后**：账本写成功 = 这次修订成立；
        //   文档写不进去只 warn（writeExecDocument 自己吞异常），不把修订搞挂。
        const execDocPath = execDocInput === null ? null : writeExecDocument(goalId, execDocInput);
        if (missingCard && typeof onApprovalMissing === 'function') {
            try {
                onApprovalMissing({ goalId, at, entry });
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 「目标改了却没有问句卡」留痕失败（不影响修订）: ${error?.message ?? error}`,
                );
            }
        }
        // ★★★ 2026-12-01（修 bug）：原生目标联动的判据**不再是「objective 变了没」**，
        //   改成「**看板 phase 有没有被改回『有活要干』**」。
        //   为什么：这次修订写的是 state:'active'（**无条件**，见上面那条 amend 条目），
        //   所以「加一条里程碑 / 改验收条」也会把看板 phase 从 complete 拉回 active ——
        //   而原生目标还停在 complete（原生侧的自动续轮**已经停了**）：
        //   看板显示「进行中」、原生横幅还写着「已完成」，两边彻底分叉（本次 bug 的真机症状）。
        //   ★ 老路径**仍然成立**：objective 变了照样要同步（原生那边跑的是目标文本）。
        //   ★ 走 resyncNativeGoal（不自己再拼一套）：它已经含「同步前读原生 phase →
        //     如实算 from/to → 降级写 degraded → skipped 不硬写留痕」全套逻辑。
        //   ★ allow / deny 的微调**不**碰原生目标：看板 phase 还是 active，判据不成立。
        const phaseResumed = phaseBefore !== '' && phaseBefore !== 'active';
        let nativeNote = null;
        let nativeResync = null;
        if (objectiveChanged || phaseResumed) {
            try {
                nativeResync = await resyncNativeGoal({
                    action: 'goal_contract',
                    objective: next.objective,
                    exec,
                    fallbackPhase: phaseBefore,
                });
                nativeNote = nativeResync.note;
            } catch (error) {
                // ★ 原生目标出问题**不许**把这次修订搞挂（看板已经写好了）。
                logger?.warn?.(
                    `[dsh-goal-contract] 原生目标重同步异常（不影响这次修订）: ${error?.message ?? error}`,
                );
                nativeResync = null;
            }
        }
        // 账本留痕：原生目标重同步（**真的同步了才留**；skipped 不留 ——
        //   没发生的事不许写成「发生了」）。
        if (nativeResync && nativeResync.record) {
            try {
                await ledger.append({
                    goalId,
                    revision: entry.revision,
                    at,
                    kind: 'native-resync',
                    from: nativeResync.from,
                    to: nativeResync.to,
                    reason: nativeResync.reason,
                    by: 'model',
                });
            } catch (error) {
                // ★ 留痕失败**不许**把这次修订搞挂（看板已经写好了，原生目标也同步过了）。
                logger?.warn?.(
                    `[dsh-goal-contract] native-resync 留痕失败（不影响本次修订）: ${error?.message ?? error}`,
                );
            }
        }
        const changedText = Object.keys(changed).length > 0
            ? Object.keys(changed).join('、')
            : '无实质变化';
        // ★ 修订也当场校验：改完还是不对的话，在这里就说清楚。
        const workspace = workspaceRootOf(exec);
        const review = reviewContractPaths({
            allow: next.allow,
            deny: next.deny,
            workspaceRoot: workspace.root,
            rootTrusted: workspace.trusted,
        });
        // ★★ 里程碑措辞预检（**只提醒，不拦截**）—— 与 handleDeclare 同一把尺子。
        //   ★ 修订**照旧成功**：因为措辞就拒绝 = 新的死锁。
        const wordingHints = milestoneWordingHints(next.acceptance);
        // ★★★ t29：可证伪预检（与 handleDeclare 同一把尺子；**只提示不拦**）。
        const acceptancePreflight = preflightAcceptance(next.acceptance);
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            plain: entry.plain ?? '',
            warnings: review.warnings,
            wordingHints,
            acceptancePreflight,
            suggestedAllow: review.suggestedAllow,
            // ★★ t24（M9）：目标改写后**被作废（waived）的旧验收条**原文。
            //   不是删除、也不是完成 —— 只是「这条随目标改写不再适用」。
            waived,
            // ★★★ B层★★★-1：这次修订**保住了几个勾** / **作废了几个勾**
            //   （对不上的必须说清，不许静默丢 —— 静默丢就是这次要修的那个 bug）。
            milestoneMigration: {
                kept: migration.kept,
                voided: migration.voided,
                voidedItems: migration.voidedItems,
            },
            // ★★★ task-1：**这次整段替换掉了哪几条**（结构化，别只靠 message 里那一句）。
            //   droppedCount  —— 被整段替换掉的**条目**数（**含一条都没勾过的**）
            //   droppedTitles —— 那些条目的标题
            //   lostCount     —— 其中**打过勾**、进度真的丢了的条数
            //   voided        —— 迁移时**认不出人**、勾被作废的里程碑数
            acceptanceReplaced: {
                droppedCount: droppedAcceptance.length,
                droppedTitles: droppedAcceptance.map((one) => one.title),
                lostCount: lostAcceptance.length,
                voided: migration.voided,
            },
            recalc: {
                recalc: recalc.recalc === true,
                trigger: String(recalc.trigger ?? ''),
                kept: recalc.kept,
                waived,
            },
            message: `目标契约已修订（revision ${entry.revision}，改动：${changedText}）。理由：${reason}`
                + (migration.kept > 0
                    ? `；${migration.kept} 个已完成里程碑按 id 迁移到新清单（勾选没丢）`
                    : '')
                + (migration.voided > 0
                    ? `；⚠ 有 ${migration.voided} 个勾被作废（id 和标题都变了，认不出原来那条）`
                        + (migration.voidedItems.length > 0
                            ? `：${migration.voidedItems.slice(0, 3).join(' / ')}`
                                + (migration.voidedItems.length > 3 ? ' 等' : '')
                            : '')
                    : '')
                // ★★★ task-1：**这次整段替换掉了哪几条**（**一条都没勾过也要说**）。
                //   用户 2026-11-29 真正踩到的坑：模型以为「加一条」，结果 5 条验收 / 8 个里程碑
                //   被静默冲掉，返回值只说「改动：acceptance」—— 一个字不提删了什么。
                + (droppedAcceptance.length > 0
                    ? `；这次整段替换掉了 ${droppedAcceptance.length} 条验收：`
                        + `${droppedAcceptance.slice(0, 5).map((one) => one.title).join(' / ')}`
                        + (droppedAcceptance.length > 5 ? ' 等' : '')
                        + `（共 ${droppedAcceptance.reduce((sum, one) => sum + one.milestoneCount, 0)} 个里程碑）`
                    : '')
            + (waived.length > 0
                ? `；另有 ${waived.length} 条旧验收条随目标改写被标为 waived（作废）——`
                    + '它们没有被删掉、也没算完成，用 goal_query（what:"history"）查得回来。'
                : '')
                + (entry.plain ? '（已记一句人话，面板默认显示它）' : '')
                + (nativeNote ? `（${nativeNote}）` : '')
                + (execDocPath ? `（目标执行文档已写入：${execDocPath}）` : '')
                + (wordingHints.length > 0
                    // ★ 措辞提醒**不阻塞**：修订已经生效，这里只是把「怎么写才对」说清楚。
                    ? `\n\n⚠ 有 ${wordingHints.length} 条里程碑措辞提醒（**只是提醒，这次修订已经生效**）：\n`
                        + wordingHints.map((hint) => `  - ${hint}`).join('\n')
                    : '')
                // ★★★ t29：可证伪预检（**只提示不拦**）—— 修订照旧成功。
                + (acceptancePreflight.clean
                    ? ''
                    : `\n\n⚠ 可证伪预检：有 ${acceptancePreflight.issues.length} 处以后可能勾不上`
                        + '（**只是提醒，这次修订已经生效**）：\n'
                        + acceptancePreflight.issues.map((issue) => `  - ${issue.where}·${issue.kind}：${issue.suggestion}`
                            + `\n    改法：${issue.rewrite.tool}（${issue.rewrite.params}）`).join('\n'))
                + (review.warnings.length > 0
                    ? `⚠ 有 ${review.warnings.length} 条提醒（${review.warnings.map((w) => w.code).join('、')}）：`
                        + '照 warnings 里的 suggestion 改一版，用 suggestedAllow 整份复制去 goal_contract（action:"amend"）。'
                    : ''),
        };
    };

    // ── goal_ack ────────────────────────────────────────────────────────────
    const handleAck = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        // ★★★ t78：ack 从「自证」变成「可被事后推翻的断言」——
        //   落账时记下当期 round intent（最近一条 kind=round 的 intent，没有就 null）；
        //   理由敷衍时**只提示、不拒绝**（用户明确讨厌「看着很凶实际瞎拦」）。
        let ackTrailAll = [];
        try { ackTrailAll = await ledger.history(goalId, 500); } catch { ackTrailAll = []; }
        const roundIntent = (() => {
            for (let i = ackTrailAll.length - 1; i >= 0; i -= 1) {
                if (String(ackTrailAll[i]?.kind ?? '') === 'round') return String(ackTrailAll[i]?.intent ?? '');
            }
            return null;
        })();
        const lazyHint = isLazyAckReason(reason)
            ? ' ⚠ 对账理由没有说明「本轮做的事对应契约的哪一条」。本次已记账，但下轮可能被要求解释。'
            : '';

        if (reason === '') {
            return failure(goalId, 'goal_claim 需要写清这次探索为什么在允许范围内（reason 不能为空）');
        }
        // ★★ 2026-11-06 修（P2 死锁）：**没有契约时，ack 必须成功**。
        //
        //   原来这里直接 failure「先用 goal_lifecycle 声明，再记录放行」，
        //   而每轮注入又说「要改就 goal_amend，不改就 goal_ack」——
        //   于是形成死锁：想 ack 被要求先 declare，不 declare 又被记欠账。
        //   另一个会话的实录：goal_ack 连续失败，欠账从 1 条涨到 7 条。
        //
        //   语义上也说得通：ack 的意思是「**契约仍然准确**」——
        //   本来就没有契约，就没有「准不准确」可对账，**直接成功、不写账本**。
        //   不写账本是对的：没有 from/to 的 ack 记录会让归约多出一条无意义的空契约。
        const current = await ledger.read(goalId);
        if (!current) {
            // ★ 2026-11-10 修 P0-5（验收员点名「ack 真写账本」）：
            //   原来这里直接返回「视为成功（**未写账本**）」——契约语义上没错（避免空契约记录），
            //   但真机后果是：账本里一个字都没有，事后既查不到「它到底对账过没有」，
            //   也没法把它当「这一轮用户发过话」的证据。现在补一条**只记事实、不带契约**的 ack。
            let appended = null;
            try {
                appended = await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: now(),
                    kind: 'ack',
                    from: null,
                    to: null,
                    reason,
                    by: 'model',
                    contractFingerprint: null,
                    roundIntent,
                });
            } catch (error) {
                // 落盘失败不许让 ack 本身失败（否则又是个「点了没反应」的死锁）。
                logger?.warn?.(`[dsh-goal-contract] 无契约时的 ack 留痕失败（不影响本次成功）: ${error?.message ?? error}`);
            }
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: await ledger.currentRevision(goalId),
                kind: 'ack',
                message: '这个会话本来就没有目标契约，所以不需要对账 —— 这次 goal_claim 视为成功'
                    + (appended ? '，并已在账本里留了一条对账记录（不带契约，只证明「我对过账了」）。' : '（留痕失败，但不影响本次结果）。')
                    + '如果确实要立契约，再用 goal_lifecycle（action:"declare"）。',
            };
        }
        const revision = await ledger.currentRevision(goalId);
        // ★★★ t81：契约久未变更的提示（非阻断、按指纹去重）。
        //
        //   治的是「用 goal_ack 顶着不改契约」里**唯一能确定性判定**的那一半：
        //   同一契约指纹已经连续对账多少次没变。**不做「契约 vs 实际工作」的漂移比对**——
        //   工作侧数据（round 的 intent）还不够，数据不够就判必然瞎报。
        //   ★ 语气是陈述事实（「这份契约已经很久没变」），不是指控（不说「你漂移了」）。
        const fingerprintNow = contractFingerprint(current);
        const stale = ackStaleness(ackTrailAll, fingerprintNow);
        const staleTip = stale.streak + 1 >= ACK_STALENESS_THRESHOLD && stale.warned !== true
            ? ` 这份契约已经连续 ${stale.streak + 1} 次对账没有变过。`
                + '它现在还准确描述你在做的事吗？如果已经不是，请用 goal_contract（action:"amend"）更新它（改目标需要你本人发话）。'
            : '';
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'ack',
            from: current,
            to: current,
            reason,
            by: 'model',
            contractFingerprint: fingerprintNow,
            roundIntent,
            // ★ t81：提醒过就记下来 —— 同一指纹不再重复提醒（否则每轮都烦，用户会学会无视它）。
            ...(staleTip === '' ? {} : { stalenessWarned: true }),
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            message: `已记录一次「允许范围内的探索」（revision 不变，仍是 ${entry.revision}）。理由：${reason}${lazyHint}${staleTip}`,
        };
    };

    // ── goal_contract_claim（合并闸）────────────────────────────────────────
    //   ★★★ task-A-1：这一段原来**内联**在 `goal_contract_claim` 那个定义对象里，
    //     现在提成具名函数 —— `goal_claim` 与 `goal_contract_claim` 共用同一份实现。
    //   ★ **行为一个字都没改**：只是把匿名箭头函数换了个位置、换了个名字。
    const handleContractClaim = async (input, toolCtx) => {
        // ★★★ t59：会话 id 必须走 `goalIdOf(exec)` —— 和本文件其它工具同一个取法。
        //   ★ 曾经写的是 `toolCtx?.sessionId ?? toolCtx?.session?.id`：**这两个字段名都不存在**，
        //     于是 sessionId 永远是空串 → 对账写到 goalId='unknown' 名下、占用根本没登记，
        //     看板永远 0 条（真机表现：刚登记完却显示「共 0 条登记」）。
        //   ★ 注意 `goalIdOf` 在拿不到任何字段时会**退化到 DEFAULT_GOAL_ID**，
        //     所以「有没有拿到」要按它相同的字段顺序单独判一次，不能只看返回值。
        const rawSessionId = String(
            toolCtx?.agent?.session?.id
            ?? toolCtx?.agent?.id
            ?? toolCtx?.sessionId
            ?? toolCtx?.session?.id
            ?? '',
        ).trim();
        // ★ 取不到就**明确失败**，绝不往账本写无法归属的脏记录
        //   （那即无法归属，又会让调用方误以为已经对账）。
        if (rawSessionId === '') {
            return {
                ok: false,
                message: '拿不到当前会话标识，这次没有登记占用，也没有记对账——请重试；'
                    + '若持续出现，说明插件拿不到执行上下文。',
            };
        }
        const sessionId = goalIdOf(toolCtx);
        const repo = String(input?.repo ?? '');
        const scope = Array.isArray(input?.scope)
            ? input.scope.filter((item) => typeof item === 'string' && item.trim() !== '')
            : [];
        // ① 对账：写一条与 goal_ack 同形的留痕（对账闸就是靠这类条目判「本轮已对账」）。
        //   ★ 账本的 append 是**单参数** `append(entry)`，会话 id 写在条目里的 `goalId`
        //     （见 ledger.js / ack-gate.test.mjs 的口径）。写成两参会在真账本上静默失败。
        let acked = false;
        // ★★★ 2026-12-02：用户写的理由不许丢。
        //   合并后 goal_claim 的必填字段是 reason（原来是 goal_ack 的名字），
        //   而 note 只是可选的口头备注。这段原来只读 input?.note：
        //   走合并闸那条路时，用户写在 reason 里的理由被静默丢弃，
        //   账本里只剩一句已对账兜底——审计时看不到人话。
        //   取值顺序：reason（必填，人写的）→ note（老调用方只给 note）→ 兜底。
        const ackReason = String(
            input?.reason ?? input?.note ?? '已对账（goal_claim）',
        );
        try {
            await ledger.append({
                kind: 'ack-gate-acked',
                at: now(),
                goalId: sessionId,
                // 旧名 goal_contract_claim 已下线，账本 from 跟对外入口对齐；
                // 历史条目里的旧值原样保留，不迁移（账本只追加）。
                from: 'goal_claim',
                reason: ackReason,
            });
            acked = true;
        } catch (error) {
            logger.warn?.(`[dsh-goal-contract] goal_contract_claim 对账留痕失败: ${error?.message ?? error}`);
        }
        // ③ 登记占用（闸与看板都读这一份）。
        const claimed = sessionId === ''
            ? { repo, scope }
            : (() => {
                const entry = registerBoardClaim(sessionId, repo, scope, now());
                return { repo: entry.repo, scope: entry.scope };
            })();
        // ② 返回看板。
        return {
            ok: true,
            acked,
            board: {
                occupations: readBoardClaims().map((entry) => ({
                    sessionId: entry.sessionId,
                    taskId: entry.taskId,
                    repo: entry.repo,
                    scope: entry.scope,
                    since: entry.at,
                })),
            },
            claimed,
        };
    };

    // ── goal_round ──────────────────────────────────────────────────────────
    /**
     * 记一轮（**intent + outcome**，供后续按**声明的意图**判定卡住）。
     *
     * ★★★ task-A-5：这段逻辑以前是**内联**在 `goal_round` 的工具定义里的。
     *   现在抽成具名 handler，让老 `goal_round` 与合并后的 `goal_item`
     *   **共用同一份实现** —— 合并入口和老入口的返回值逐字段相同（不是「长得像」）。
     *
     * ★ 行为**一个字没改**：不要求已有契约（没有契约的会话也能记轮次）、
     *   证据只算「上一轮之后、这一轮之前」的 action 条目、streak 用刚写的那条 + 之前的轮次。
     *
     * @param {any} args 工具参数（intent / outcome / blocker）。
     * @param {any} exec 执行上下文。
     * @returns {Promise<any>} 工具返回值。
     */
    const handleRound = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const intent = String(args?.intent ?? '').trim();
        const outcome = String(args?.outcome ?? '').trim();
        const blocker = String(args?.blocker ?? '').trim();
        if (intent === '') return { ok: false, message: '必须写清 intent：这一轮想解决什么（一句话）' };
        if (!ROUND_OUTCOMES.includes(outcome)) {
            return { ok: false, message: `outcome 只能是 ${ROUND_OUTCOMES.join(' / ')}` };
        }
        // 证据只看「上一轮之后、这一轮之前」的 action 条目（不跨轮、不重复计）。
        const history = await ledger.history(goalId, 2000);
        const rounds = history.filter((entry) => entry.kind === 'round');
        const lastAt = rounds.length > 0 ? Number(rounds[rounds.length - 1].at) || 0 : 0;
        const actions = history.filter((entry) => entry.kind === 'action' && (Number(entry.at) || 0) > lastAt);
        const evidence = roundEvidenceFromActions(actions);
        const verdict = judgeRoundVerdict({ declaredOutcome: outcome, evidence });
        const at = now();
        // ★★★ t74：账本的 append 是**单参数** `append(entry)`，会话 id 写在条目里的 `goalId`。
        //   写成两参 `append(goalId, entry)` → entry 位置收到 undefined →
        //   真机第一次调用就抛「账本条目必须是一个对象」（914 条测试当时没发现，见 t74 补的端到端用例）。
        await ledger.append({
            kind: 'round',
            goalId,
            at,
            intent,
            outcome,
            ...(blocker === '' ? {} : { blocker }),
            verdict: verdict.verdict,
            suspicious: verdict.suspicious,
            effectiveOutcome: verdict.effectiveOutcome,
            evidence: verdict.evidence,
        });
        const after = (await ledger.history(goalId, 2000)).filter((entry) => entry.kind === 'round');
        // ★★★ t74：计数直接用「刚写的这一条 + 之前读到的轮次」，不依赖再读回来的字段形状
        //   （真机/内存账本对读回条目的字段处理可能不同，重读会把刚写的 effectiveOutcome 抹掉，
        //     于是 streak 永远 0 —— 这条是端到端用例抓出来的第二个 bug）。
        const streak = roundStreak([
            ...rounds.map((entry) => ({
                intent: entry.intent,
                effectiveOutcome: entry.effectiveOutcome ?? entry.outcome,
            })),
            { intent, effectiveOutcome: verdict.effectiveOutcome },
        ]);
        return {
            ok: true,
            round: after.length,
            intent,
            outcome,
            effectiveOutcome: verdict.effectiveOutcome,
            suspicious: verdict.suspicious,
            note: verdict.note,
            blocker,
            streak: streak.streak,
            streakIntent: streak.intent,
            evidence: verdict.evidence,
        };
    };

    // ── goal_milestone ──────────────────────────────────────────────────────
    const handleMilestone = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const what = typeof args?.what === 'string' ? args.what.trim() : '';
        if (what === '') {
            return failure(goalId, 'goal_item（action:"milestone"）要写清「干成了什么」（what 不能为空）');
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_lifecycle（action:"declare"）声明，再记进展');
        }
        // ★ 里程碑**不改契约、不占修订号**：修订号沿用当前的。
        const revision = await ledger.currentRevision(goalId);
        const plain = typeof args?.plainReason === 'string' ? args.plainReason.trim() : '';
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'milestone',
            from: current,
            to: current,
            reason: what,
            what,
            by: 'model',
            ...(plain === '' ? {} : { plain }),
        });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            what: entry.what ?? what,
            plain: entry.plain ?? '',
            message: `已记一条进展（修订号不变，仍是 ${entry.revision}）：${what}`
                + (entry.plain ? `（${entry.plain}）` : ''),
        };
    };

    // ── goal_accept（带证据的里程碑完成）──────────────────────────────────
    /**
     * 标记**某一条验收条件**完成 —— 必须带一条宿主亲自跑过、退出码为 0 的证据。
     *
     * ★ 为什么这个工具必须存在（2026-11-06 用户抓到的洞）：
     *   以前「里程碑完成」这个动作**对模型根本不存在** —— `accept` 事件只有面板能写，
     *   于是我只能拿 goal_amend 去凑效果，结果出现「目标被改了、里程碑那一条还是未完成」。
     *
     * ★ 三条硬规矩（缺一条这个工具就白做）：
     *   1. **证据由宿主执行**，退出码说了算；模型自称「跑过了」不算数。
     *   2. **不改契约、不占修订号** —— 里程碑完成永远不该让目标文本变化。
     *   3. 证据没通过就**拒绝**并回真实输出，不许记账。
     *
     * @param {any} args 工具参数（index 从 1 起；evidence 是命令）。
     * @param {any} execCtx 执行上下文。
     * @returns {Promise<any>} 工具返回值。
     */
    const handleAccept = async (args = {}, execCtx = {}) => {
        const goalId = goalIdOf(execCtx);
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：先用 goal_lifecycle（action:"declare"）声明，再标里程碑完成');
        }
        const acceptance = Array.isArray(current.acceptance) ? current.acceptance : [];
        if (acceptance.length === 0) {
            return failure(goalId, '这份契约没有任何验收条件（acceptance 是空的），先补上再标里程碑');
        }
        // ★★ t83：验收是「条目 + 里程碑」两层 —— 摊平成条目再按序号取。
        const acceptanceEntries = acceptanceItems(acceptance);
        const humanIndex = Number(args?.index);
        if (!Number.isFinite(humanIndex) || humanIndex < 1 || humanIndex > acceptanceEntries.length) {
            return failure(
                goalId,
                `里程碑序号必须是 1~${acceptanceEntries.length}（这份契约有 ${acceptanceEntries.length} 条验收条件）`,
            );
        }
        const zeroIndex = Math.floor(humanIndex) - 1;
        const acceptanceEntry = acceptanceEntries[zeroIndex];
        const text = String(acceptanceEntry?.title ?? '');
        // ★★ t83：可选的 `milestone` —— 勾「这条验收下面的某一个里程碑」。
        //   **不给 = 勾整条验收**（行为与从前逐字节一致：载荷里连字段都不多建）。
        //   给了就按「序号（1 起）或里程碑 id」找那一个。
        const milestoneArg = args?.milestone;
        const wantsMilestone = milestoneArg !== undefined && milestoneArg !== null
            && String(milestoneArg).trim() !== '';
        let milestone = null;
        if (wantsMilestone) {
            const found = findMilestone(acceptanceEntry, milestoneArg);
            // ★★ B层★★-2：这条验收**没有自己的里程碑** → 它有一个按标题派生的
            //   「自动子项」id（稳定可复算）。认它 = 标这一条验收本身。
            //   ★ 命中后 milestone 保持 null → 载荷与「不带 milestone」时**逐字节一致**
            //     （账本形状一个字都不变：老账本 / 老调用方零感知）。
            const autoItem = found.found ? null : autoAcceptanceItemOf(acceptanceEntry);
            const autoHit = autoItem !== null
                && String(milestoneArg ?? '').trim() === autoItem.id;
            if (!found.found && !autoHit) {
                const available = (acceptanceEntry?.milestones ?? [])
                    .map((one, index) => `${index + 1}.${one.id}（${one.title}）`)
                    .join(' / ');
                return failure(
                    goalId,
                    `第 ${humanIndex} 条验收下找不到里程碑「${String(milestoneArg)}」`
                    + (available === ''
                        ? '（这条验收下面没有里程碑 —— 不用带 milestone 参数，直接标这条验收即可）'
                        : `（可选：${available}）`)
                    + (autoItem === null
                        ? ''
                        : ` 它的自动子项 id 是 ${autoItem.id}（带上它也等于标这一条验收）。`),
                );
            }
            // ★ 把契约里这条里程碑写的 evidence 一起带出来（读侧 normalizeMilestone 已保留它）。
            //   载荷形状不变：下面的 milestoneFields 仍然只挑 id / title 两个字段。
            milestone = autoHit ? null : {
                id: found.milestone.id,
                title: found.milestone.title,
                index: found.index,
                evidence: typeof found.milestone.evidence === 'string' ? found.milestone.evidence : '',
            };
        }
        // ★ 勾选载荷里的里程碑字段（没有里程碑就**不建字段** —— 载荷形状与从前完全一样）。
        const milestoneFields = milestone === null
            ? {}
            : { milestone: milestone.id, milestoneText: milestone.title };
        const milestoneLabel = milestone === null
            ? ''
            : ` 的里程碑 ${milestone.index + 1}（${milestone.title}）`;
        // ★ 证据回落（2026-11-15 task-21）：调用方**没传** evidence 时，用契约里这条里程碑写的命令。
        //   显式传的优先（trim 后非空才算「传了」）；两边都空才落到下面的「必须带 evidence」失败分支。
        const callerEvidence = typeof args?.evidence === 'string' ? args.evidence.trim() : '';
        const contractEvidence = milestone === null || typeof milestone.evidence !== 'string'
            ? ''
            : milestone.evidence.trim();
        const evidence = callerEvidence !== '' ? callerEvidence : contractEvidence;
        // ★ 撤销：标错了 / 证据对不上，就把这条勾掉。
        //   撤销**不需要证据**（错的是我，不需要证明什么），但**要理由**（留痕可追溯）。
        if (args?.revoke === true) {
            const revokeReason = typeof args?.reason === 'string' ? args.reason.trim() : '';
            if (revokeReason.length < REASON_MIN_LENGTH) {
                return failure(
                    goalId,
                    `撤销里程碑要写清理由（至少 ${REASON_MIN_LENGTH} 个字符）：`
                    + '撤销会改「这条算不算完成」，必须留下为什么撤的痕迹。',
                );
            }
            const revision = await ledger.currentRevision(goalId);
            const entry = await ledger.append({
                goalId,
                revision,
                at: now(),
                kind: 'accept',
                from: current,
                to: current,
                reason: `撤销里程碑 ${humanIndex}：${revokeReason}`,
                by: 'model',
                accept: { index: zeroIndex, checked: false, text, evidence: '', exitCode: -1, ...milestoneFields },
            });
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: entry.revision,
                kind: entry.kind,
                milestone: Math.floor(humanIndex),
                milestoneText: text,
                message: `已撤销里程碑 ${humanIndex}${milestoneLabel}（修订号不变，仍是 ${entry.revision}）：${text}`
                    + `｜理由：${revokeReason}`,
            };
        }
        // ★★ 用户当面确认这条通道（2026-11-06 用户质问后补上）。
        //
        //   用户原话：「里程碑的完成勾选不是你可以直接用工具更新的吗？」
        //   —— 是，但以前**只有**「带可重跑证据」这一条路。用户本人在场说「过了」，
        //   那是比任何证据都高的权威，却因为验收员看不见对话而勾不上。
        //
        //   ★ 凭什么防止模型滥用：**必须用户这一轮真的发过话**（10 分钟内）。
        //     用户没发话时传 byUser=true 会被直接拒绝 —— 模型不能替用户说「过了」。
        //     这条判断由 index.js 注入（它手上有 userSpokeAt 台账），工具层自己不知道。
        if (args?.byUser === true) {
            const spokeAt = typeof userSpokeAtLookup === 'function'
                ? Number(userSpokeAtLookup(goalId))
                : 0;
            const fresh = Number.isFinite(spokeAt) && spokeAt > 0
                && now() - spokeAt <= USER_CONFIRM_WINDOW_MS;
            if (!fresh) {
                return failure(
                    goalId,
                    '不能在用户没发话的时候替他说「这条过了」——这是**用户本人的确认**，'
                    + '不是模型能代劳的。要么等用户说一句，要么走带证据的那条路。',
                );
            }
            const revision = await ledger.currentRevision(goalId);
            const entry = await ledger.append({
                goalId,
                revision,
                at: now(),
                kind: 'accept',
                from: current,
                to: current,
                reason: '用户当面确认这条里程碑已完成（byUser 通道，不需要模型提供证据）',
                by: 'user',
                accept: { index: zeroIndex, checked: true, text, evidence: '', exitCode: -1, ...milestoneFields },
            });
            // ★★★ t70（F2）：用户当面确认这条就算过了 ⇒ 同样把对应的 **open 偏差单结案**（closed）。
            await closeDeviationsForAccept({ goalId, itemText: text, index: zeroIndex, milestone, how: '用户当面确认' });
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: entry.revision,
                kind: entry.kind,
                milestone: Math.floor(humanIndex),
                milestoneText: text,
                message: `里程碑 ${humanIndex}${milestoneLabel} 已按**用户当面确认**记为完成`
                    + `（修订号不变，仍是 ${entry.revision}）：${text}`,
            };
        }
        if (evidence === '') {
            // ★★ B层★★-1（2026-11-22 用户拍板方案 B）：evidence 传**数组**时**不算**「没给证据」
            //   —— 数组走下面那条支（多条证据、分项结论）。
            //   ★ 字符串 / 没给的老路**一个字没变**（同一条失败文案、同一条分支）。
            if (!Array.isArray(args?.evidence)) {
                return failure(
                    goalId,
                    '里程碑完成**必须带 evidence**：一条宿主能自己核对的断言——查文件内容用 {kind:"file"}、查账本用 {kind:"record"}、真跑程序才用 {kind:"command"}。'
                    + '举不出可核对的证据就不算完成；如果是要撤销，请带 revoke:true + reason。'
                    + '★ 如果是**用户本人当面确认**了这条已做到，请带 byUser:true（不用证据）。',
                );
            }
        }
        // ★★ 补证次数闸（契约第④条最后一句：**模型不许自己放过**）。
        //
        //   以前失败什么都不记，于是"补证 2 次仍不过就升级给用户"只是句空话 ——
        //   我可以无限重试，直到某次碰巧通过为止。现在每次被拒都落一条 reject 记录，
        //   数到 MAX_ACCEPT_ATTEMPTS（2）就不许再自己试，必须交给用户拍板。
        //
        //   ★ 放在跑命令**之前**：升级之后连命令都不跑了（省时间，也断了"再试一次"的念头）。
        //   ★ 撤销不受它限制：用户随时可以把一条里程碑撤掉，那不是"再试一次"。
        const historyEntries = await ledger.history(goalId);
        // ★★ t83：补证次数**按里程碑各算各的**（勾第 2 个里程碑不该被第 1 个的失败次数挡住）。
        //   不带 milestone 时算的是「整条验收」的次数（与从前一致）。
        // ★★ B层★（task-166）：补证计数**把我们自己记的「锁死欠账」剔掉**。
        //   countRejections 的口径是「遇到任何非 reject 记录就断链」（有人介入 → 重新计数），
        //   但这条欠账是我们自己写的 bookkeeping，不是人动的手 ——
        //   不剔掉的话：记一笔欠账 → 链断 → 计数归零 → 模型又能白拿两次补证机会（锁死形同虚设）。
        const rejectedBefore = countRejections(
            // ★★★ t93（F3）：把**不占补证次数**的 reject 也剔掉（env / reviewer-down /
            //   acceptance-replaced / unknown —— 诊断里都写着「不算补证失败」）。
            //   ★ 与诊断口径对齐：文案说「不占补证次数」，计数就得真不占（t89 实测的矛盾）。
            historyEntries.filter((entry) => !isMilestoneLockDebtEntry(entry) && !isNonCountingReject(entry)),
            zeroIndex,
            milestone?.id ?? '',
        );
        // ★★ 2026-11-22 用户新口径：**不再硬锁死**。
        //
        //   以前：连续被拒 2 次就直接 return failure，连命令都不跑 —— 模型只能等用户拍板，
        //   真机上「根因定位」那条因此 5 连拒后彻底卡住（复盘文档案例 1）。
        //   用户的原话：「不要卡死，他自己能选就行，不要来烦我，我这边只要有个浮窗提醒」。
        //
        //   现在：次数照算、账照记；到阈值只做两件事：
        //     ① 记一条欠账（面板可见、幂等），让「卡住了」有人看得见；
        //     ② 把结构化出路一起带回（milestoneLock），但**不拦**后续补证。
        //   ★ 防作弊底线不破：模型仍然不能把「证据不够」标成完成。
        //     唯一的硬拦截是「同一条证据原样再交一遍」——那条**连命令和二审都不跑**：
        //     既省一次额度，也逼它换证据，而不是原地撞墙。
        const lockCwd = resolveEvidenceCwd(execCtx, process.cwd(), sessionWorkspace);
        const milestoneIdForLock = milestone === null ? '' : String(milestone.id ?? '');
        const lock = buildMilestoneLockOptions({
            attempts: rejectedBefore,
            maxAttempts: MAX_ACCEPT_ATTEMPTS,
            itemTitle: text,
            milestoneTitle: milestone === null ? '' : String(milestone.title ?? ''),
            evidenceCwd: lockCwd,
        });
        const escalated = rejectedBefore >= MAX_ACCEPT_ATTEMPTS;
        // ★★★ t97：**先按真实形状还原证据**（真机上模型把证据数组序列化成 JSON 字符串传进来）。
        //   写入端存的是「还原后数组」的指纹（evidenceSignature(normalized.items)），
        //   比对端也必须先还原 + normalizeEvidenceItems ⇒ 两份指纹才可能相等。
        //   （以前比对端直接拿原始参数算指纹 ⇒ 真机上两份永不相等，「原样重交」闸永远不触发；
        //     而单测交的是数组形状 ⇒ 假绿。t96 真机复验实测到的就是这个。）
        const evidenceArg = restoreEvidenceArg(args?.evidence);
        const gateNormalized = Array.isArray(evidenceArg) ? normalizeEvidenceItems(evidenceArg) : null;
        // ★ 证据本身写坏了（invalid / 空数组）⇒ 交给后面那条路报错，别让闸拿空指纹乱比。
        const gateEvidence = gateNormalized === null
            ? (typeof evidenceArg === 'string' ? evidenceArg : null)
            : (gateNormalized.invalid.length > 0 || gateNormalized.items.length === 0 ? null : gateNormalized.items);
        /** 到阈值之后附加在返回值里的状态（未到阈值时一个字段都不多）。 */
        const escalationFields = escalated
            ? { escalated: true, rejections: rejectedBefore, milestoneLock: lock }
            : {};
        if (escalated) {
            // 幂等记账：同一里程碑只记一条；记不上也不影响继续。
            try {
                await recordMilestoneLockDebt({
                    goalId,
                    itemTitle: text,
                    // ★ 欠账的 evidence 是**人话**（"验收第 N 条"）⇒ 这里用 1 起的序号
                    //   （偏差单那边用 0 基索引，因为那是账本 accept 载荷的形状）。
                    itemIndex: humanIndex,
                    milestoneId: milestoneIdForLock,
                    milestoneTitle: milestone === null ? '' : String(milestone.title ?? ''),
                    attempts: rejectedBefore,
                });
            } catch {
                // 记账失败不影响这次判定（拒绝的理由比记账更重要）。
            }
            // ★★★ t29（施工总纲 §15.5）：补证**锁死**时自动登记一张**正式偏差单**。
            //   为什么在这里（而不是新开一个工具参数）：对外工具的动作 / 字段清单都是
            //   **被既有断言逐字钉死的契约**（加一个就红），而偏差单恰恰是「锁死这一刻」
            //   才该出现的事实 —— 就地登记既不破坏那些契约，也不会被模型忘掉。
            //   ★ 幂等：同一条验收 / 里程碑只留**一张 open 的**（见 recordDeviationAtLock）。
            //   ★ 它**不改契约、不算完成、也不占补证次数**（老账本语义一个字不变）。
            //
            // ★★★ t70（F2）：**登记挪到「这次尝试确实失败之后」**（见 recordReject 里的那次调用）。
            //   为什么：登记放在跑证据之前 ⇒ 这次尝试随后跑通、里程碑已勾上，账本里却仍留一张
            //   status='open' 的偏差单（与事实相反），到期那天还会变成一条**假逾期**。
            //   现在的口径：**失败才登记、后来补证通过就结案（closed）**。
            //   ★ 锁死欠账（recordMilestoneLockDebt）仍在这里记 —— 它记的是「撞到上限」这个事实，
            //     与这次尝试成没成无关（老行为一个字不改）。
            // 同一条证据原样再交一遍 → 直接退回：不跑命令、不调二审、不占补证次数。
            // ★★★ t95：这段闸**移出 `if (escalated)` 块** —— 它只需要 history + 指纹 + index/milestone，
            //   **不需要锁上下文**。以前它被关在锁上下文里 ⇒ 只有补证次数到上限才评估，
            //   未到上限时同一证据再交一次仍会**重跑命令、再写一条 reject**，
            //   而每次失败报文都承诺「原样重复同一条会被直接退回（不跑命令、不调二审）」⇒ 承诺与行为不符。
            //   ★ 闸的**判断逻辑一个字没改**（还是 evidenceWasRejected 那一句）。
        }
        // ★★★ t95：原样重交闸（**放在锁上下文之外** —— 见上面的说明）。
        // ★★★ t97：比对用**还原后**的形状（gateEvidence），与账本里存的那一份同口径。
        if (gateEvidence !== null
            && evidenceWasRejected(historyEntries, zeroIndex, milestoneIdForLock, gateEvidence)) {
            // ★★★ t29：原样重交同样要带**可执行诊断** —— 这时模型最需要的是
            //   「换什么」而不是「再试一次」（诊断类别 = repeat-evidence）。
            const repeatReason = `这条证据和之前被拒的那条一模一样（已经连续被拒 ${rejectedBefore} 次），再跑一遍不会有新结果`;
            const repeatDiagnosis = buildRejectDiagnosis({
                reason: repeatReason,
                exitCode: -1,
                evidence,
                text,
                milestone,
                history: historyEntries,
            });
            // ★★★ t70（F2）/ t95：偏差单**只在「已经到补证上限」时**登记 ——
            //   未到上限时原样重交只是「这次没跑成」，还不该留一条正式记录（t95 验收条：
            //   同一条证据连交两次 ⇒ **不新增偏差单**）；到上限时它仍是偏差单的一条来源。
            //   分类算的是**这次**（原样重交 ⇒ repeat-evidence），不是上一条历史记录。
            if (escalated) {
                try {
                    await recordDeviationAtLock({
                        goalId,
                        itemText: text,
                        itemIndex: zeroIndex,
                        milestone,
                        attempts: rejectedBefore,
                        history: historyEntries,
                        currentRecord: {
                            kind: 'reject',
                            reason: repeatReason,
                            accept: {
                                index: zeroIndex,
                                checked: false,
                                text,
                                evidence,
                                exitCode: -1,
                                ...milestoneFields,
                            },
                        },
                    });
                } catch {
                    // 登记失败同样不影响这次判定（拒绝的理由比记账更重要）。
                }
            }
            return failure(
                goalId,
                `这条证据和之前被拒的那条一模一样（已经连续被拒 ${rejectedBefore} 次），`
                + '再跑一遍不会有新结果 —— 所以这次**没有执行命令、也没有调二审**'
                + '（不占补证次数，也不烧模型额度）。换一类能直接证明这条结论的证据再试：'
                + '命令换一条真正断言行为的；或用 file 证据（path + expectContains）证明结论已落档；'
                + '或请用户当面确认（byUser:true，仅当用户真的刚发过话）。'
                + '｜不需要等用户拍板：插件不会拦你继续试，只有「原样重复」会被挡。'
                + diagnosisLines(repeatDiagnosis),
                {
                    ...escalationFields,
                    repeatEvidence: true,
                    diagnosis: repeatDiagnosis,
                },
            );
        }

        /**
         * 把这次「被拒」记进账本（失败也要留痕，否则数不出补证了几次）。
         *
         * ★ 它**不算完成**：`reduceAcceptanceChecks` 只认 kind === 'accept'。
         * ★ 记账本身失败也不许影响这次拒绝的返回（拒绝的理由比记账更重要）。
         *
         * @param {string} why 被拒原因（人话）。
         * @param {number} exitCode 真实退出码（没跑到命令时给 -1）。
         * @param {string} evidenceUsed 这次用的证据命令。
         * @param {string} [evidenceSig] 证据指纹（判「原样重交」用）。
         * @param {object|null} [extra] 额外分类信号（failureKind / output / degraded …），
         *   只喂给诊断，**不进账本**（reject 记录形状一个字不变）。
         * @returns {Promise<{diagnosis: object, record: object}>} 这次的**诊断**（classifyReject 的结果，
         *   给返回值与 message 用）+ 这次写下的 reject 记录（偏差单按它分类）。
         */
        const recordReject = async (why, exitCode, evidenceUsed, evidenceSig = '', extra = null) => {
            // ★ 这次写进账本的 accept 载荷（**形状一个字不变**）—— 同时也是偏差单分类的输入。
            const acceptRecord = {
                index: zeroIndex,
                checked: false,
                text,
                evidence: evidenceUsed,
                exitCode,
                // ★ 只存**指纹**（用于判「同一条证据原样重复」），不存第二份原文。
                ...(String(evidenceSig ?? '') === '' ? {} : { evidenceSignature: String(evidenceSig) }),
                ...milestoneFields,
            };
            try {
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: now(),
                    kind: 'reject',
                    from: current,
                    to: current,
                    reason: why,
                    by: 'model',
                    accept: acceptRecord,
                });
            } catch {
                // 记账失败不影响这次拒绝
            }
            // ★★★ t29：记账照样失败也不影响诊断 —— 诊断只读入参（纯函数），不读账本。
            const diagnosis = buildRejectDiagnosis({
                reason: why,
                exitCode,
                evidence: evidenceUsed,
                text,
                milestone,
                history: historyEntries,
                extra,
            });
            // ★★★ t70（F2）：**这次尝试确实失败了** ⇒ 此刻才登记正式偏差单。
            //   （以前是「撞到上限那一刻」就登记 —— 跑证据之前；那次尝试随后跑通的话，
            //     账本里会留一张与事实相反的 open 偏差单，到期还变成假逾期。）
            //   ★ 只在**到上限**之后才登记（与老口径一致：偏差单是「补证锁死」的出口）。
            //   ★ 次数 +1：这次拒绝本身也是一次没通过（原样重交那条不占次数，不走这里）。
            if (escalated) {
                try {
                    await recordDeviationAtLock({
                        goalId,
                        itemText: text,
                        itemIndex: zeroIndex,
                        milestone,
                        attempts: rejectedBefore + 1,
                        history: historyEntries,
                        currentRecord: { kind: 'reject', reason: why, accept: acceptRecord },
                    });
                } catch {
                    // 登记失败同样不影响这次判定（拒绝的理由比记账更重要）。
                }
            }
            return { diagnosis, record: { kind: 'reject', reason: why, accept: acceptRecord } };
        };

        /**
         * 二审说「**这条得你来定**」时的统一处理：记一条「等你拍板」的 pause，然后按失败返回。
         *
         * ★★ 2026-12-03 用户拍板（选项 A）：「目标停在『等你拍板』并停止空跑」。
         *   为什么写 pause 而不是新增一种账本 kind：状态白名单只有 active/complete/paused，
         *   扩白名单要同步改 client 渲染 / state-route 合并 / 输出 schema —— 风险远大于收益。
         *   标记写在既有字段 reason 里（WAITING_HUMAN_MARK 打头），读侧 waitingHumanOf 认得出来。
         *
         * ★ 它**不算完成**（不写 accept）、**也不算补证失败**（不写 reject）：
         *   这两种记账都会让「补证次数」或「完成度」给出错误读数。
         *
         * @param {string} why 二审给的原文理由（空了用兜底话）。
         * @returns {Promise<any>} 失败结果（带 waitingHuman 标记）。
         */
        const waitForHuman = async (why, milestoneTitle = '') => {
            const humanReason = String(why ?? '').trim() === ''
                ? '二审判不出这一条的真伪'
                : String(why ?? '').trim();
            // ★★★ t29（施工总纲 §15.5「二审要能弃权」）：这一档是**弃权交人** ——
            //   不是补证、也不是让模型换个说法再来。把「为什么只能人定」和「接下来谁做什么」
            //   都变成结构化字段，模型与面板都不必从一句人话里猜。
            const abstention = executableReviewerReason(
                { verdict: 'needs-human', reason: humanReason },
                { milestone: milestoneTitle },
            );
            try {
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: now(),
                    kind: 'pause',
                    from: current,
                    to: current,
                    reason: `${WAITING_HUMAN_MARK}：${humanReason}`,
                    by: 'reviewer',
                    state: 'paused',
                });
            } catch {
                // 记账失败也得把话带给模型（少一条 pause 总比吞掉结论好）
            }
            return failure(
                goalId,
                `这条里程碑**需要你来拍板**，插件不会自己往下判：${humanReason}`
                + `｜已经把它记成「${WAITING_HUMAN_MARK}」，目标停在这里不再空跑（不烧 token）。`
                + `｜你处理完再发一句话让模型继续就行；想换一条证据继续试也可以。`
                + (abstention.nextStep === '' ? '' : `\n【二审已弃权交人】${abstention.nextStep}`),
                {
                    waitingHuman: true,
                    waitingHumanReason: humanReason,
                    // ★★★ t29：显式「弃权交人」标记（与 reviewerDown 分开：
                    //   那个是「验收员坏了」，这个是「验收员主动说这件事只能人定」）。
                    needsHuman: true,
                    reviewerAbstained: abstention.abstained === true,
                    reviewNextStep: abstention.nextStep,
                    ...escalationFields,
                },
            );
        };
        // ★ 宿主亲自跑 —— 模型说「我跑过了」不算数，退出码说了算。
        //
        // ★★ cwd 必须**如实回显**（2026-11-06 真机踩过）：证据命令在宿主的
        //    进程工作目录下执行，那个目录**不一定是会话工作区**。模型写
        //    `node --test plugins/xxx/test/` 这种相对路径会直接找不到文件，
        //    而报错只说「could not find」，看不出是目录问题。
        //    所以把 cwd 一起返回，模型下一眼就知道该用绝对路径。
        // ★★ 2026-11-09 修真机缺陷 A5：以前这里是 `workspaceRootOf(execCtx).root || process.cwd()`，
        //   真机上拿到的是 `.dsh/profiles/desktop` → 相对路径证据必然 MODULE_NOT_FOUND。
        //   现在交给 resolveEvidenceCwd：会话工作区优先，取不到才退回进程目录。
        //   ★ cwd 仍然**不是**工具参数（模型不能指定），返回值里继续如实回显它。
        // ★★★ B层★★-1（2026-11-22 用户拍板方案 B）：**多条证据**（evidence 传数组）。
        //
        //   ★ 为什么要有这个（复盘文档「案例 1」）：
        //     「根因定位」这类**研究型**里程碑天然**没有一条命令**能证明它 ——
        //     以前只能反复换命令直到补证额度用完、白烧两轮。
        //     现在 evidence 可以给一个**数组**：每条带自己的 kind 与自己的结论，
        //     「交付物存在且含某段结论」+「一条命令」**分项对应分项结论**，
        //     合起来就能证明这一条里程碑。
        //
        //   ★ 兼容：evidence 传**字符串**时走**下面那段一个字没改的老路**
        //     （行为、失败文案、账本记录逐字不变 —— 老调用方零感知）。
        //   ★ byUser 通道**照旧**：顶层 byUser:true 那条路（用户当面确认）一个字没改；
        //     数组里的 kind:'byUser' 只是**一条证据**（借同一套 freshness 判定，
        //     模型不许替用户说「过了」），整组证据的记账身份仍然是 model。
        // ★ 2026-11-24（实测踩坑）：调用方有时把证据数组**序列化成 JSON 字符串**
        //   传进来（本机实测：模型传数组参数，到达这里时已是字符串 `'[{"kind":...}]'`）。
        //   此时 Array.isArray 为 false，会掉进下面「字符串=一条命令」的老路，
        //   把整串 JSON 当 shell 命令跑，报出
        //     `'[{"kind":' 不是内部或外部命令` / `'{"expectContains":' 不是内部或外部命令`
        //   —— 报错完全指错方向（看起来像 evidence 写法不对，其实是传参层序列化），
        //   实测因此白试 5 次、每次都换个 JSON 形状再撞一次。
        //
        //   ⇒ 这里先还原（**口径与闸那边同一份** restoreEvidenceArg，见上面 t97 的注释）：
        //     JSON 解析成功、且是「非空的对象数组」才采用；不猜、不放宽。
        //     ★ t97：还原**提前到闸之前**做了一次（evidenceArg），这里直接复用 ——
        //       比对端与写入端必须是同一份形状，否则指纹永不相等。
        if (Array.isArray(evidenceArg)) {
            const normalized = normalizeEvidenceItems(evidenceArg);
            if (normalized.invalid.length > 0) {
                return failure(
                    goalId,
                    `证据写错了（${normalized.invalid.length} 处），这条里程碑**没有标完成**（没有写入账本）：`
                    + normalized.invalid.map((one) => `· 第 ${one.index + 1} 条：${one.reason}`).join('；')
                    + '｜每条证据要写成 {kind:"command",command:"一条能重跑的命令"} 或'
                    + ' {kind:"file",path:"文件路径",expectContains:"文件里该有的那段文字"} 或'
                    + ' {kind:"byUser"}（用户当面确认这一条）。',
                );
            }
            if (normalized.items.length === 0) {
                return failure(
                    goalId,
                    '证据数组是空的：里程碑完成**必须带 evidence** —— 至少给一条'
                    + '（命令 / 文件 / 用户当面确认任选其一）。',
                );
            }
            const multiCwd = resolveEvidenceCwd(execCtx, process.cwd(), sessionWorkspace);
            const verified = await verifyEvidenceItems(normalized.items, {
                runEvidence,
                cwd: multiCwd,
                userSpokeAtLookup,
                goalId,
                now,
                // ★ 甲方案④：record 声明拿**账本序列化文本**机器核对（只读）。
                recordTextLookup: typeof ledger?.history === 'function'
                    ? async (id) => JSON.stringify(await ledger.history(id) ?? [])
                    : null,
            });
            // ★★ 里程碑5 防作假自检：哨兵（宿主自造、模型碰不到）必须恒为「没通过」。
            //   它**通过了** = 证据核对机制被篡改/失效 → 这次验收的结论全部不可信 → **直接作废**。
            //   ★ 不写 reject、不占补证次数：这不是模型的错，是机制自己的问题（不误伤正常提交）。
            if (verified.sentinel?.passed === true) {
                return failure(
                    goalId,
                    '哨兵检查失败：证据核对机制异常，本次验收作废'
                    + '（这条里程碑没有写入账本；请提示用户：这次的证据结论不可信，先别采信）'
                    + `｜命令执行目录：${multiCwd}`,
                    { evidenceResults: verified.results, cwd: multiCwd },
                );
            }
            const multiSummary = verified.results.map((one) => one.label).join('｜');
            const failedOnes = verified.results.filter((one) => one.passed !== true);
            if (failedOnes.length > 0) {
                // ★ 逐条点名：哪几条没过、每条为什么 —— 不让模型猜是哪一条的问题。
                const failedNames = failedOnes.map((one) => `· ${one.label} —— ${one.reason}`).join('；');
                // ★★ B层遗留①（task-162）：command 类证据失败时把**真实输出**带进逐条点名。
                //   （单条老路早有「真实输出：…」，数组路以前只给退出码 → 模型看不到命令到底说了什么，
                //     只能一遍遍换命令重试 = 白烧补证次数。）
                //   ★ file 类**绝不回显文件内容**（157 的安全口径）：这里按 kind 再挡一层 ——
                //     就算以后 outputs 里的内容变了，file 那条也不会把文件内容漏出去。
                // ★★ T44：**多条**证据的输出要**合计有上限** —— 每条失败证据各带一份输出，
                //   N 条一起失败时全量贴出来会按 N 倍撑大模型窗口（真机账本里 41% 的被拒走这条路）。
                //   口径与单条路径**同一套**：复用 truncateEvidenceOutput（同一个上限家族），
                //   不另造截断逻辑；**截了要说明截到多少字**。
                //   ★ fail-open：取不到输出**不因此拒得更狠** —— 照旧拒绝，只如实说「没取到输出」。
                const failedOutputItems = failedOnes.map((one) => {
                    const base = `· ${one.label} —— ${one.reason}`;
                    if (one.kind !== 'command') return { base, text: '', truncated: false, missing: false };
                    // ★ 下标要在 **results** 里找（failedOnes 是过滤后的子集，下标会错位）。
                    const output = verified.outputs[verified.results.indexOf(one)];
                    const text = String(output?.text ?? '').trim();
                    return {
                        base,
                        text,
                        truncated: output?.truncated === true,
                        missing: text === '',
                    };
                });
                // ★ 合计额度按条**均分**：一条失败时额度全给它（老行为一个字不变），
                //   多条失败时平分 —— 总量恒 ≤ MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT。
                const outputCount = failedOutputItems.filter((one) => one.text !== '').length;
                const perItemLimit = outputCount > 1
                    ? Math.max(1, Math.floor(MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT / outputCount))
                    : MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT;
                let aggregateTruncated = false;
                const failedNamesWithOutput = failedOutputItems.map((one) => {
                    if (one.text === '') {
                        // ★ fail-open：拿不到输出就说拿不到 —— 拒绝的力度一个字不变。
                        return one.missing ? `${one.base}｜没取到输出` : one.base;
                    }
                    // ★ 只有**多条**才按合计额度收；一条时原样保留（每路上限已由 evidenceOutputOf 兜住）。
                    const cut = outputCount > 1
                        ? truncateEvidenceOutput(one.text, perItemLimit)
                        : { text: one.text, truncated: false };
                    if (cut.truncated) aggregateTruncated = true;
                    return `${one.base}｜真实输出：\n${cut.text}`;
                }).join('；');
                // ★ 截断了就要**说清楚截到多少字**（否则模型以为看到的就是全部）。
                const streamTruncated = failedOutputItems.some((one) => one.truncated === true);
                const truncationNotes = [];
                if (aggregateTruncated) {
                    truncationNotes.push(`输出合计上限 ${MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT} 字（本次按每条 ${perItemLimit} 字截断）`);
                }
                if (streamTruncated) {
                    truncationNotes.push(`输出单路上限 ${EVIDENCE_OUTPUT_LIMIT} 字（超出的部分没贴出来）`);
                }
                const truncationNote = truncationNotes.length > 0 ? `｜${truncationNotes.join('；')}` : '';
                // ★ 环境类失败**不算补证失败**（与单条证据同口径）：不写 reject、不占补证次数。
                const envOnly = failedOnes.every((one) => one.env === true);
                // ★★★ t29：诊断**两类都给** —— 环境类同样要说清「不是活没干、不占补证次数」，
                //   只是它**不进账本**（不写 reject，与既有口径一致）。
                let multiDiagnosis = envOnly
                    ? buildRejectDiagnosis({
                        reason: `多条证据里有 ${failedOnes.length} 条没通过（全是环境类：命令没跑起来）`,
                        exitCode: -1,
                        evidence: multiSummary,
                        text,
                        milestone,
                        history: historyEntries,
                        extra: { failureKind: 'env', envFailed: true },
                    })
                    : null;
                if (!envOnly) {
                    const firstExit = failedOnes.find((one) => Number.isFinite(one.exitCode) && one.exitCode > 0);
                    const multiRejected = await recordReject(
                        `多条证据里有 ${failedOnes.length} 条没通过：${failedNames}`,
                        firstExit ? firstExit.exitCode : -1,
                        multiSummary,
                        evidenceSignature(normalized.items),
                        { failureKind: 'failed' },
                    );
                    multiDiagnosis = multiRejected.diagnosis;
                }
                return failure(
                    goalId,
                    `${verified.results.length} 条证据里 ${failedOnes.length} 条没过，这条里程碑**不算完成**`
                    + `${envOnly ? '（环境类失败，不占补证次数）' : '（没有写入账本）'}：${failedNamesWithOutput}`
                    // ★★ T44：截断了就把**截到多少字**说出来（模型据此知道「看到的不是全部」）。
                    + truncationNote
                    + `｜命令执行目录：${multiCwd}`
                    // ★★ B层★（task-165）：证据命令失败/被拒时把**路径口径**说清楚 ——
                    //   复盘文档「案例 4」：证据命令按哪个目录解析、该写工作区相对路径还是绝对路径，
                    //   以前**不主动说** → 模型把插件目录里的脚本写成相对路径 → 必死 → 白烧一次补证额度。
                    //   ★ 单条老路早就有自己的路径提示（逐字不动）；这里是给数组路补上同一件事。
                    + '｜路径口径：路径写**工作区相对路径**（如 plugins/xxx/scripts/…）或绝对路径（相对路径按上面这个目录解析）'
                    + `这是第 ${rejectedBefore + 1} 次被拒（超过 ${MAX_ACCEPT_ATTEMPTS} 次只会记一条欠账，不会拦你继续试）。想继续试随时换一条新证据，插件不拦你继续试。（连续被拒是**按这条验收条**算的：别的验收条插进来会重新计数）`
                    + '｜多条证据**逐条各判各的**：哪一条没过就改哪一条；'
                    + '原样重复同一条会被直接退回（不跑命令、不调二审）。'
                    + diagnosisLines(multiDiagnosis),
                    {
                        evidenceResults: verified.results,
                        cwd: multiCwd,
                        // ★ 与单条路径**同一个口径**：这次贴给模型的输出是不是被截过
                        //   （模型据此知道「看到的不是全部」）。
                        outputTruncated: aggregateTruncated || streamTruncated,
                        ...escalationFields,
                        diagnosis: multiDiagnosis,
                    },
                );
            }
            // ★ 全部通过 → 交给验收员（二审）判「这组证据够不够证明这条结论」。
            // ★★ 甲方案④（施工单 #86③）：语义断言只能由验收员判 —— 证据里带 semantic 声明但
            //   **没配验收员**时直接不放行（机器不许代过语义断言）。配了验收员的走下面的二审。
            const semanticClaims = normalized.items.filter((one) => one.kind === 'semantic');
            if (semanticClaims.length > 0 && typeof reviewEvidence !== 'function') {
                return failure(
                    goalId,
                    '证据里有语义断言（kind=semantic），但**没配验收员** —— 语义断言只能由验收员判，机器不代过。'
                    + '请配置验收员，或把语义声明换成机器可核的证据（命令 / 文件 / 记录）。',
                );
            }
            //   逐条结论**一起**递过去（不是一个一条地递）—— 验收员要判断的是**组合**能不能证明这条里程碑。
            let multiReviewNote = '';
            if (typeof reviewEvidence === 'function') {
                let review = null;
                try {
                    // ★★ 甲方案②（2026-11-23 用户拍板）：**报告隔离** —— 验收员只看宿主采集事实
                    //   （验收文案 + 命令 + 退出码 + 输出原文）。label 是**模型自述**
                    //   （自定义 label 完全可以写「我已全部验证通过」），一个字都不许进二审输入；
                    //   label 照旧留在 evidenceResults 里给人看 —— 隔离的是「作证资格」，不是「留痕」。
                    review = await reviewEvidence({
                        milestone: milestone?.title || text,
                        // ★ 甲方案④：语义断言（待判）进 evidence 栏当断言交验收员判；
                        //   record 声明写明找的是账本里哪段文字。label 自述照旧不进（报告隔离）。
                        evidence: normalized.items.map((item) => {
                            if (item.kind === 'semantic') return `语义断言（待判）：${item.claim}`;
                            if (item.kind === 'record') return `记录声明：账本含 ${item.expectContains.map((one) => `「${one}」`).join('、')}`;
                            return item.command || item.path || item.kind;
                        }).join('；'),
                        exitCode: 0,
                        output: verified.outputs.map((one, index) => {
                            const item = normalized.items[index] ?? {};
                            const target = item.command || item.path || item.kind;
                            return `[${item.kind}] ${target}\n${one.text}`;
                        }).join('\n'),
                        contract: current,
                        sessionId: goalId,
                    });
                } catch (error) {
                    review = {
                        verdict: 'pass',
                        reason: `验收员调用出错：${String(error?.message ?? error)}`,
                        degraded: true,
                        error: true,
                    };
                }
                // ★★ 2026-12-03：第三档 needs-human —— 二审判「这件事机器判不出真伪」时，
                //   不再要补证、也不再记 reject（那会白烧补证额度），而是记「等你拍板」并停住。
                //   ★★ 用户 2026-12-03 拍板：**只认二审主动说的「判不了」**，
                //   不按「连续 N 次不够」自动升级 —— 那会推翻 2026-11-22 定的
                //   「补证 2 次也不硬锁死、换条新证据可以继续试」（用户要的是这个自由度）。
                if (review && review.verdict === 'needs-human') {
                    return waitForHuman(review.reason, milestone?.title || text);
                }
                if (review && review.verdict === 'insufficient') {
                    // ★★★ t29（§15.5「二审要给出为什么不够」）：把二审理由整理成**可执行**的 —
                    //   它没点明缺哪条读数时，这里补一句「按这个方向换证据」（原文照留，不伪造）。
                    const reviewReason = executableReviewerReason(review, {
                        milestone: milestone?.title || text,
                        evidence: multiSummary,
                    });
                    const multiInsufficientRejected = await recordReject(
                        `验收员说证据不够：${review.reason || '(没给理由)'}`,
                        -1,
                        multiSummary,
                        evidenceSignature(normalized.items),
                        { failureKind: 'failed', output: reviewReason.reason },
                    );
                    const multiInsufficientDiagnosis = multiInsufficientRejected.diagnosis;
                    return failure(
                        goalId,
                        `证据都跑通了（${verified.results.length} 条），但**验收员说这些证据不够**，`
                        + `所以这条里程碑仍算未完成（没有写入账本）。它的理由：${reviewReason.reason}`
                        + (reviewReason.nextStep === '' ? '' : `｜${reviewReason.nextStep}`)
                        + `｜这是第 ${rejectedBefore + 1} 次被拒（超过 ${MAX_ACCEPT_ATTEMPTS} 次只会记一条欠账，不会拦你继续试）。想继续试随时换一条新证据，插件不拦你继续试。（连续被拒是**按这条验收条**算的：别的验收条插进来会重新计数）`
                        + '请换能直接证明这条结论的证据再试（原样重复会被直接退回，不跑命令）。'
                        + diagnosisLines(multiInsufficientDiagnosis),
                        {
                            evidenceResults: verified.results,
                            cwd: multiCwd,
                            reviewNextStep: reviewReason.nextStep,
                            diagnosis: multiInsufficientDiagnosis,
                            ...escalationFields,
                        },
                    );
                }
                // ★★ 2026-11-23 甲方案（用户拍板）：审法=只用代码核对时，语义断言不许被机器代过。
                //   机器能验的是「命令退出码 / 文件里有没有这段字 / 账本记录」；「这样就算对」只有模型能判。
                if (review && review.verdict === 'disabled' && semanticClaims.length > 0) {
                    return failure(
                        goalId,
                        '证据里有语义断言（kind=semantic），但当前审法是「只用代码核对」——'
                        + '语义断言只能由验收员判，机器不代过。'
                        + '请把语义声明换成机器可核的证据（命令 / 文件 / 记录），'
                        + '或在设置里把审法改成「加上大模型复核」再试。',
                        { evidenceResults: verified.results, cwd: multiCwd, ...escalationFields },
                    );
                }
                multiReviewNote = review?.verdict === 'disabled'
                    ? `只用代码核对通过（${review?.reason || '未调模型'}）`
                    : review?.degraded
                    ? (review?.error
                        ? `⚠ 验收员失效（${review?.reason || '未知原因'}）—— 这些证据**没有经过有效二审**`
                        : `验收员未评审（${review?.reason || '未知原因'}）`)
                    : `验收员通过${review?.reason ? `：${review.reason}` : ''}`;
                // ★★ 甲方案①（2026-11-23 用户拍板）：**未评审 ≠ 通过**。
                //   验收员挂掉/超时/非 JSON/限流（degraded）时这条里程碑**不落完成**，
                //   记一条 owed 欠账（同里程碑去重）+ 返回里明示「请提示用户」——不许静默。
                //   不挡路：换新证据 / 用户拍板（byUser）/ 验收员恢复后都能继续。
                if (review?.degraded) {
                    const debt = await recordReviewerDownDebt({
                        goalId,
                        itemTitle: text,
                        milestoneId: milestone?.id || '',
                        milestoneTitle: milestone?.title || text,
                        reason: review?.reason || '',
                    });
                    return failure(
                        goalId,
                        `⚠ ${multiReviewNote} —— **请提示用户**：这条里程碑**不算完成**（没有写入账本）。`
                        + `已记一条欠账 ${debt.debtId || '(记账失败)'}（同一条里程碑只记一条，用 goal_query（what:"debts"）查看）。`
                        + '换一条新证据、用户拍板（byUser）或验收员恢复后再交都行，这条不拦你继续干别的活。',
                        {
                            reviewerDown: true,
                            debtId: debt.debtId || '',
                            reviewNote: multiReviewNote,
                            evidenceResults: verified.results,
                            cwd: multiCwd,
                            ...escalationFields,
                        },
                    );
                }
            } else {
                multiReviewNote = '未配置验收员（只校验了每条证据自身）';
            }
            // ★ 全部通过 → 记完成（修订号不变）。
            const multiRevision = await ledger.currentRevision(goalId);
            const multiEntry = await ledger.append({
                goalId,
                revision: multiRevision,
                at: now(),
                kind: 'accept',
                from: current,
                to: current,
                reason: `里程碑 ${humanIndex} 已完成（${verified.results.length} 条证据全过）：${multiSummary}｜${multiReviewNote}`,
                by: 'model',
                accept: {
                    index: zeroIndex,
                    checked: true,
                    text,
                    evidence: multiSummary,
                    exitCode: 0,
                    ...milestoneFields,
                },
            });
            // ★★★ t70（F2）：这条真的补证通过了 ⇒ 把之前登记的 **open 偏差单结案**（closed）。
            //   （否则账本里会留一张与事实相反的 open 偏差单，到期还变成假逾期。）
            await closeDeviationsForAccept({ goalId, itemText: text, index: zeroIndex, milestone });
            return {
                ok: true,
                status: 'ok',
                goalId,
                revision: multiEntry.revision,
                kind: multiEntry.kind,
                milestone: Math.floor(humanIndex),
                milestoneText: text,
                evidence: multiSummary,
                exitCode: 0,
                cwd: multiCwd,
                reviewNote: multiReviewNote,
                evidenceResults: verified.results,
                ...escalationFields,
                message: `里程碑 ${humanIndex}${milestoneLabel} 已完成（修订号不变，仍是 ${multiEntry.revision}）：${text}`
                    + `｜${verified.results.length} 条证据全过（执行目录 ${multiCwd}）｜${multiReviewNote}`,
            };
        }
        const evidenceCwd = resolveEvidenceCwd(execCtx, process.cwd(), sessionWorkspace);
        const run = typeof runEvidence === 'function'
            ? await runEvidence(evidence, evidenceCwd)
            : await runEvidenceCommand(evidence, evidenceCwd);
        // ★★ 2026-11-09 修「里程碑更新不了」的第②条缺陷：**环境类失败不算补证失败**。
        //
        //   以前「子进程根本没起来」（受限权限的会话 / 宿主拦了子进程 →
        //   EPERM / EACCES / ENOENT）和「命令真跑起来了但退出码非 0」走同一个分支：
        //   都会写一条 reject。于是两次环境问题就把这条里程碑锁死（用户看到的就是
        //   「里程碑更新不了」），而模型**一次都没真正证伪过**这条验收条件。
        //
        //   现在：env 类**不写 reject**（不占补证次数）、返回 envFailed=true、
        //   正文直接给可执行的解法（把会话权限设为完全访问 / 用 byUser 通道）。
        //   ★ 用户定过的两条规矩一个字不改：「必须带证据才可标完成」「补证 2 次升级给用户」。
        // ★ M5：三类失败都先把「真实输出」整理成统一形状（stdout / stderr 各截断）。
        const evidenceOutput = evidenceOutputOf(run);
        if (run.envFailed === true) {
            // ★★★ t29：环境类**照旧不写 reject、不占补证次数**（既有口径一个字不改），
            //   但返回里给一条诊断 —— 类别就是 env，模型一眼看出「不是活没干」。
            const envDiagnosis = buildRejectDiagnosis({
                reason: `证据命令没跑起来（${run.errorCode || 'EPERM/EACCES/ENOENT'}）`,
                exitCode: run.exitCode,
                evidence,
                text,
                milestone,
                history: historyEntries,
                extra: { failureKind: 'env', envFailed: true, output: evidenceOutput.stderr },
            });
            return failure(
                goalId,
                '证据命令**没跑起来**，是当前会话权限 / 宿主拦了子进程（'
                + `${run.errorCode || 'EPERM/EACCES/ENOENT'}）——`
                + '这条**不算补证失败**，也没写进账本、不占补证次数，这条里程碑仍未完成。'
                + `命令执行目录：${evidenceCwd}`
                + '｜解法（任选一条都能立刻继续）：'
                + '① 把这个会话的权限设为**完全访问**，再重试同一条命令；'
                // ★★ t64：**这条解法有前置条件，必须写出来** —— 否则模型照做会再吃一次拒绝。
                + '② 如果用户本人当场确认过这条已经做到，改用 byUser:true（不需要证据；'
                + '★ 前置条件：必须是**10 分钟内用户真的发过话**，否则同样会被拒）；'                + '③ 换一条不依赖子进程的证据（例如让宿主直接校验一个已有文件的脚本入口）。'
                + `｜真实输出：\n${evidenceOutput.text}`
                + diagnosisLines(envDiagnosis),
                {
                    envFailed: true,
                    // ★ M5：让调用方能直接拿原文，不用再解析人话。
                    stdout: evidenceOutput.stdout,
                    stderr: evidenceOutput.stderr,
                    outputTruncated: evidenceOutput.truncated,
                    failureKind: 'env',
                    exitCode: run.exitCode,
                    cwd: evidenceCwd,
                    // ★★★ t29：这条拒绝属于哪一类（env）+ 三个下一步。
                    diagnosis: envDiagnosis,
                },
            );
        }
        if (run.exitCode !== 0) {
            // 超时**仍算失败**（占一次补证），但必须说清是超时 ——
            // 否则模型会拿「命令写错了」的思路一遍遍改命令，实际该缩小范围 / 改成脚本。
            const timedOut = run.timedOut === true;
            // ★★★ t29：诊断（单条证据路）—— 超时 / 退出码非 0 各判各的，
            //   然后按类别给三个下一步（真失败时明确「这次算模型的」）。
            const runRejected = await recordReject(
                timedOut
                    ? `证据命令超时（超过 ${EVIDENCE_TIMEOUT_MS}ms 没跑完，按失败计）：${evidence}`
                    : `证据没通过（退出码 ${run.exitCode}）：${evidence}`,
                run.exitCode,
                evidence,
                evidenceSignature(evidence),
                {
                    failureKind: timedOut ? 'timeout' : 'failed',
                    timedOut,
                    output: evidenceOutput.stderr,
                },
            );
            const runDiagnosis = runRejected.diagnosis;
            if (timedOut) {
                return failure(
                    goalId,
                    `证据命令**超时**了（超过 ${EVIDENCE_TIMEOUT_MS} 毫秒没跑完），这条里程碑**不算完成**`
                    + '（没有写入账本）。超时算**失败**（占一次补证）。'
                    + `命令执行目录：${evidenceCwd}`
                    + `（涉及文件时请用**绝对路径**，相对路径是按这个目录算的）。`
                    + `这是第 ${rejectedBefore + 1} 次被拒，最多 ${MAX_ACCEPT_ATTEMPTS} 次——`
                    + `过了上限就该交给用户拍板，不许自己一遍遍试。`
                    + '｜把命令改短 / 缩小扫描范围，或写成脚本再由 node 跑（别在命令行里跑长活）。'
                    + `真实输出：\n${evidenceOutput.text}`
                    + diagnosisLines(runDiagnosis),
                    {
                        envFailed: false,
                        failureKind: 'timeout',
                        stdout: evidenceOutput.stdout,
                        stderr: evidenceOutput.stderr,
                        outputTruncated: evidenceOutput.truncated,
                        exitCode: run.exitCode,
                        cwd: evidenceCwd,
                        ...escalationFields,
                        diagnosis: runDiagnosis,
                    },
                );
            }
            return failure(
                goalId,
                `证据没通过（退出码 ${run.exitCode}），这条里程碑**不算完成**（没有写入账本）。`
                + `命令执行目录：${evidenceCwd}`
                + `（涉及文件时请用**绝对路径**，相对路径是按这个目录算的）。`
                + `这是第 ${rejectedBefore + 1} 次被拒（超过 ${MAX_ACCEPT_ATTEMPTS} 次只会记一条欠账，不会拦你继续试）。想继续试随时换一条新证据，插件不拦你继续试。（连续被拒是**按这条验收条**算的：别的验收条插进来会重新计数）`
                + '原样重复同一条证据会被直接退回（不跑命令、不调二审）；换一条能直接证明这条结论的再试。'
                + `真实输出：\n${evidenceOutput.text}`
                + diagnosisLines(runDiagnosis),
                {
                    envFailed: false,
                    failureKind: 'failed',
                    stdout: evidenceOutput.stdout,
                    stderr: evidenceOutput.stderr,
                    outputTruncated: evidenceOutput.truncated,
                    exitCode: run.exitCode,
                    cwd: evidenceCwd,
                    ...escalationFields,
                    diagnosis: runDiagnosis,
                },
            );
        }
        // ★★ 二审：退出码只证明「命令跑通了」，证明不了「跑通的命令证明了这条结论」。
        //   （2026-11-06 实测过这个洞：拿「查某个字段存在」的命令去标「行为正确」的里程碑，
        //    退出码确实是 0，但那句话根本没被证明。）
        let reviewNote = '';
        if (typeof reviewEvidence === 'function') {
            let review = null;
            try {
                review = await reviewEvidence({
                    // ★★ t85（F-1）：二审要看的是**这条里程碑自己的原文**。
                    //   以前这里传的是 `text`（= 整条验收的**父标题**），
                    //   于是二审一直在判「整条验收做到了吗」，而里程碑的原文**从没给过它**
                    //   —— 两层契约下它连验收条都只看得见 `[object Object]`，
                    //   于是判「证据不足」→ 补证两次 → 这条里程碑**再也标不上**。
                    //   ★ 父条目标题**通过契约本身**一起给（`contract: current` 早就在传）：
                    //     二审从契约里就能看出「这条里程碑属于哪条验收」。
                    milestone: milestone?.title || text,
                    evidence,
                    exitCode: run.exitCode,
                    output: run.output,
                    contract: current,
                    // ★★ t35：会话 id 透传给验收员 —— opencode-go 这类 provider
                    //   **严格校验** sessionId，缺了就报 MissingSessionID。
                    //   ★ 用本文件统一口径 `goalIdOf(execCtx)` 的结果（目标永远跟会话走）。
                    sessionId: goalId,
                });
            } catch (error) {
                // 二审自己崩了不该让正确的工作白做 —— 按「未评审」放行并**如实标注**。
                // ★★ 2026-11-07 修：这里原来只设了 `degraded`，没设 `error`，
                //   导致下面「⚠ 验收员失效」那个分支**永远不成立**（死代码）——
                //   用户问「验收员那个欠账是不是问题」时才查出来。
                //   现在带上 `error: true`，账本才会写出「⚠ 验收员失效…没经过有效二审」，
                //   而不是跟「用户在设置里主动关掉二审」混成同一句话。
                review = {
                    verdict: 'pass',
                    reason: `验收员调用出错：${String(error?.message ?? error)}`,
                    degraded: true,
                    error: true,
                };
            }
            // ★★ 2026-12-03：第三档 needs-human —— 同多证据分支（记「等你拍板」并停住，不记 reject）。
            //   ★★ 用户拍板：只认二审主动说的「判不了」，不做「连续 2 次不够自动升级」
            //   （那会覆盖 2026-11-22「不硬锁死、可继续换证据试」的口径）。
            if (review && review.verdict === 'needs-human') {
                return waitForHuman(review.reason, milestone?.title || text);
            }
            if (review && review.verdict === 'insufficient') {
                // ★★★ t29（§15.5）：二审理由要**可执行** —— 不可执行时补一句「按这个方向换证据」。
                const reviewReasonOne = executableReviewerReason(review, {
                    milestone: milestone?.title || text,
                    evidence,
                });
                const oneRejected = await recordReject(
                    `验收员说证据不够：${review.reason || '(没给理由)'}`,
                    run.exitCode,
                    evidence,
                    evidenceSignature(evidence),
                    { failureKind: 'failed', output: reviewReasonOne.reason },
                );
                const oneDiagnosis = oneRejected.diagnosis;
                return failure(
                    goalId,
                    `证据跑通了（退出码 0），但**验收员说这份证据不够**，所以这条里程碑仍算未完成`
                    + `（没有写入账本）。它的理由：${reviewReasonOne.reason}`
                    + (reviewReasonOne.nextStep === '' ? '' : `｜${reviewReasonOne.nextStep}`)
                    + `｜这是第 ${rejectedBefore + 1} 次被拒（超过 ${MAX_ACCEPT_ATTEMPTS} 次只会记一条欠账，不会拦你继续试）。想继续试随时换一条新证据，插件不拦你继续试。（连续被拒是**按这条验收条**算的：别的验收条插进来会重新计数）`
                    + '请换一条能直接证明这条结论的命令再试（原样重复会被直接退回，不跑命令）。'
                    + diagnosisLines(oneDiagnosis),
                    { ...escalationFields, reviewNextStep: reviewReasonOne.nextStep, diagnosis: oneDiagnosis },
                );
            }
            // ★★ 2026-11-23 甲方案①（用户拍板，取代 2026-11-07 的「出错也放行」）：
            //   **未评审 ≠ 通过**。验收员挂掉/超时/非 JSON/限流（degraded）时这条里程碑
            //   **不落完成**，记一条 owed 欠账（同里程碑去重）+ 返回里明示「请提示用户」。
            //   （当年的顾虑「fail-closed 会卡死工作流」由「记欠账 + 明示提示」解决：
            //     不挡路、不静默。debts 就在本闭包里，记账 await 不在挂载链上。）
            reviewNote = review?.verdict === 'disabled'
                // ★ 2026-11-23 甲方案：审法=只用代码核对时，这条命令的退出码与输出已经由宿主验过，
                //   直接算过 —— 不再写「未评审」，也不再记欠账。
                ? `只用代码核对通过（${review?.reason || '未调模型'}）`
                : review?.degraded
                ? (review?.error
                    ? `⚠ 验收员失效（${review?.reason || '未知原因'}）—— 这份证据**没有经过有效二审**`
                    : `验收员未评审（${review?.reason || '未知原因'}）`)
                : `验收员通过${review?.reason ? `：${review.reason}` : ''}`;
            if (review?.degraded) {
                const debt = await recordReviewerDownDebt({
                    goalId,
                    itemTitle: text,
                    milestoneId: milestone?.id || '',
                    milestoneTitle: milestone?.title || text,
                    reason: review?.reason || '',
                });
                return failure(
                    goalId,
                    `⚠ ${reviewNote} —— **请提示用户**：这条里程碑**不算完成**（没有写入账本）。`
                    + `已记一条欠账 ${debt.debtId || '(记账失败)'}（同一条里程碑只记一条，用 goal_query（what:"debts"）查看）。`
                    + '换一条新证据、用户拍板（byUser）或验收员恢复后再交都行，这条不拦你继续干别的活。',
                    {
                        reviewerDown: true,
                        debtId: debt.debtId || '',
                        reviewNote,
                        evidence,
                        exitCode: run.exitCode,
                        cwd: evidenceCwd,
                        ...escalationFields,
                    },
                );
            }
        } else {
            reviewNote = '未配置验收员（只校验了退出码）';
        }
        // ★ 里程碑不改契约、不占修订号：修订号沿用当前的。
        const revision = await ledger.currentRevision(goalId);
        const entry = await ledger.append({
            goalId,
            revision,
            at: now(),
            kind: 'accept',
            from: current,
            to: current,
            reason: `里程碑 ${humanIndex} 已完成（证据退出码 0）：${evidence}｜${reviewNote}`,
            by: 'model',
            accept: {
                index: zeroIndex,
                checked: true,
                text,
                evidence,
                exitCode: run.exitCode,
                ...milestoneFields,
            },
        });
        // ★★★ t70（F2）：这条真的补证通过了 ⇒ 把之前登记的 **open 偏差单结案**（closed）。
        //   （否则账本里会留一张与事实相反的 open 偏差单，到期还变成假逾期。）
        await closeDeviationsForAccept({ goalId, itemText: text, index: zeroIndex, milestone });
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            milestone: Math.floor(humanIndex),
            milestoneText: text,
            evidence,
            exitCode: 0,
            cwd: evidenceCwd,
            reviewNote,
            ...escalationFields,
            message: `里程碑 ${humanIndex}${milestoneLabel} 已完成（修订号不变，仍是 ${entry.revision}）：${text}`
                + `｜证据已由宿主执行，退出码 0（执行目录 ${evidenceCwd}）｜${reviewNote}`,
        };
    };

    // ── goal_owe / goal_settle（欠账清单） ──────────────────────────────────
    //
    // ★ 两条硬规矩：
    //   ① **证据必填**：没有可核对的位置（路径 / 命令 / 链接）就不记 ——
    //      「欠着」必须有出处，否则清单很快就变成一堆没法核对的空话。
    //   ② **未知键一律拒收**：模型多传一个字段就拒（白名单校验），
    //      不给「顺手塞点别的东西进来」留门。
    const handleOwe = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const unknown = Object.keys(args ?? {}).filter((key) => !OWE_ALLOWED_KEYS.includes(key));
        if (unknown.length > 0) {
            return failure(
                goalId,
                `goal_todo（action:"owe"）不接受这些字段：${unknown.join('、')}`
                + `（只接受 ${OWE_ALLOWED_KEYS.join(' / ')}）—— 本次没有写入账本。`,
            );
        }
        // ★★ t22（M7）：先在既有欠账里查重 —— 同类型同内容同窗口 → 直接回报「合并到哪条」，不再新增。
        const existingDebts = await debts.list(goalId);
        const duplicate = findDuplicateDebt(existingDebts, {
            type: args?.type,
            content: args?.content,
            at: now(),
            source: 'model',
        }, {
            // ★ 2026-11-26（施工单 ①）：已清掉 / 已豁免的同内容欠账，**不许再记一次**。
            closedContents: closedDebtContentsFromDebts(existingDebts),
        });
        if (duplicate?.closed) {
            const openList = openDebts(existingDebts);
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'owe',
                debtId: '',
                debtType: duplicate?.debt?.type ?? '',
                debtStatus: 'closed',
                openCount: openList.length,
                debts: openList.map((debt) => debtSummary(debt)),
                message: '这条欠账**早前已经清掉 / 豁免过了**（同类型 + 同内容），所以不再记第二次 —— '
                    + '同一个问题记两遍没有意义，账本里那条账照旧在（可用 goal_query（what:"debts"）复核）。'
                    + '这个会话现在有 ' + openList.length + ' 条未清欠账。',
            };
        }
        if (duplicate) {
            const mergedId = duplicate?.debt?.id ?? duplicate?.id ?? '';
            const open = openDebts(existingDebts);
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'owe',
                debtId: mergedId,
                debtType: duplicate?.debt?.type ?? '',
                debtStatus: 'open',
                openCount: open.length,
                debts: open.map((debt) => debtSummary(debt)),
                message: '这条欠账和既有的一条**完全同义**（同类型 + 同内容，且在去重时间窗内），'
                    + '所以没有重复记 —— 已合并到既有欠账 ' + mergedId + '（清账仍用这个 id）。'
                    + '这个会话现在有 ' + open.length + ' 条未清欠账。',
            };
        }
        const result = await debts.add({
            sessionId: goalId,
            type: args?.type,
            content: args?.content,
            evidence: args?.evidence,
            dueHint: typeof args?.dueHint === 'string' ? args.dueHint : '',
            // ★ `check`（哪个自动检查项发现的）：可选，模型自己记的欠账留空。
            check: typeof args?.check === 'string' ? args.check : '',
            // ★ `milestone`（并入契约里的哪条验收）：可选，写验收序号（如 '3'）或标题原文。
            //   挂上之后，那条验收**做完了**，这条欠账就不再占 goal_query（what:"debts"）的主清单。
            milestone: typeof args?.milestone === 'string' ? args.milestone : '',
            source: 'model',
        });
        if (!result.ok) return failure(goalId, result.error);
        const pending = openDebts(await debts.list(goalId));
        return {
            ok: true,
            status: 'ok',
            goalId,
            kind: 'owe',
            debtId: result.debtId,
            debtType: result.debt?.type ?? '',
            debtStatus: 'open',
            openCount: pending.length,
            debts: pending.map((debt) => debtSummary(debt)),
            message: `已记一条欠账（${debtKindLabel(result.debt?.type)}）：${result.debt?.content ?? ''}`
                + `｜证据：${result.debt?.evidence ?? ''}`
                + `${result.debt?.dueHint ? `｜什么时候还：${result.debt.dueHint}` : ''}`
                + `。欠账 id：${result.debtId}（清账用 goal_todo（action:"settle"），id 填这个）。`
                + `这个会话现在有 ${pending.length} 条未清欠账。`,
        };
    };

    const handleSettle = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const unknown = Object.keys(args ?? {}).filter((key) => !SETTLE_ALLOWED_KEYS.includes(key));
        if (unknown.length > 0) {
            return failure(
                goalId,
                `goal_todo（action:"settle"）不接受这些字段：${unknown.join('、')}`
                + `（只接受 ${SETTLE_ALLOWED_KEYS.join(' / ')}）—— 本次没有写入账本。`,
            );
        }
        const result = await debts.settle({
            sessionId: goalId,
            id: args?.id,
            action: typeof args?.how === 'string' ? args.how.trim() : '',
            why: typeof args?.why === 'string' ? args.why : '',
            source: 'model',
        });
        if (!result.ok) return failure(goalId, result.error);
        const pending = openDebts(await debts.list(goalId));
        const actionText = result.status === 'done'
            ? (result.debt?.settleHow === 'waive' ? '已豁免（留痕：谁、什么时候、为什么都在账本里；reopen 可以撤销）' : '已清账')
            : (result.status === 'doing' ? '标记为在做了' : '撤销了清账（重新打开）');
        return {
            ok: true,
            status: 'ok',
            goalId,
            kind: 'settle',
            debtId: result.debt?.id ?? '',
            debtType: result.debt?.type ?? '',
            debtStatus: result.status,
            openCount: pending.length,
            debts: pending.map((debt) => debtSummary(debt)),
            message: `欠账 ${result.debt?.id ?? ''} ${actionText}：${result.debt?.content ?? ''}`
                + `。这个会话还剩 ${pending.length} 条未清欠账。`,
        };
    };

    // ── goal_complete ────────────────────────────────────────────────────────
    //
    // ★ 为什么要有这个工具（用户原话）：
    //   「你做完了目标是应该选择完成目标而不是取消掉目标同步吧？」
    //   「选项卡目标没有目标状态……不然就是无限循环无法结束了。」
    //   —— 以前五个工具**没有一个能结束目标**：联动一旦打开，DSH 原生目标
    //   永远没人去结 → 它一轮轮自动续跑（无限循环）。
    //   现在：标完成 = 写账本（完成时刻 + 原因）+ 把原生目标一并结掉。
    const handleComplete = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
        if (reason.length < REASON_MIN_LENGTH) {
            return failure(
                goalId,
                `goal_lifecycle（action:"complete"）需要写清这个目标为什么算完成（reason 不能为空，且至少 ${REASON_MIN_LENGTH} 个字符）`
                + `${reason.length > 0 ? `（现在只有 ${reason.length} 个）` : '（现在是空的）'}`
                + '：没有理由的完成不算数，本次没有写入账本。',
            );
        }
        const current = await ledger.read(goalId);
        if (!current) {
            return failure(goalId, '这个会话还没有目标契约：还没有目标，无法完成（先用 goal_lifecycle（action:"declare"）声明，再完成目标）');
        }
        // ★ 重复完成：不许再写一条，也不许再调一次原生目标的 complete。
        const before = await ledger.state(goalId);
        if (before.state === 'complete') {
            return failure(
                goalId,
                '这个目标已经完成过了（账本里已有完成记录）：不用重复完成，本次没有写入账本。',
            );
        }
        // ★★★ 欠账硬闸：**有未清欠账就不许宣布完成**。
        //   收工的三个客观信号之一（另两个：归档 / turn 结束）。
        //   拒绝时**逐条列出**欠的是什么（类型 · 内容 · 证据 · 欠了多久），
        //   免得模型只知道「有欠账」却不知道该去清哪一条。
        const stillOpenDebts = await debts.open(goalId);
        // ★★ task-168：**与 goal_debts 主清单同口径** —— 挂在**已完成**验收上的欠账不再挡路。
        //   以前这里只看 status：goal_debts 说这条「已并入已完成的验收、不用再追」，
        //   goal_complete 却拿它挡路 → 用户在清单里找不到它、目标又关不掉（口径漂移）。
        const coverageCache = new Map();
        const pendingDebts = [];
        const coveredDebts = [];
        for (const debt of stillOpenDebts) {
            const coveredBy = await debtCoveredByAcceptance(debt, goalId, coverageCache);
            if (coveredBy !== '') {
                coveredDebts.push({ debt, coveredBy });
                continue;
            }
            pendingDebts.push(debt);
        }
        if (pendingDebts.length > 0) {
            // ★ 2026-11-07 修 P0-1：**必须带 id** —— 不然用户拿不到 goal_settle 要的参数，目标永远关不掉。
    const idTag = (debt) => (String(debt?.id ?? '') === '' ? '' : `[${debt.id}] `);
    const lines = pendingDebts.map((debt) => `- ${idTag(debt)}${describeDebt(debt)}｜证据：${debt.evidence}`);
            // ★ 留痕（面板上查得到）：「尝试完成被拒 + 还欠哪几条」。
            //   只是拒一次却什么都不留 → 用户只看到工具返回的一句话，过会儿就忘了。
            try {
                const blockedAt = now();
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: blockedAt,
                    kind: 'complete-blocked',
                    reason: `标完成被拒：这个目标还有 ${pendingDebts.length} 条欠账没清`,
                    by: 'model',
                    debt: {
                        id: `complete-${blockedAt.toString(36)}`,
                        type: '',
                        content: `标完成被拒（还有 ${pendingDebts.length} 条欠账没清）`,
                        evidence: pendingDebts.map((debt) => debt.evidence).join(','),
                        status: 'open',
                        source: 'complete-blocked',
                        count: pendingDebts.length,
                        items: pendingDebts.map((debt) => ({
                            id: String(debt.id ?? ''),
                            label: describeDebt(debt),
                        })),
                    },
                });
            } catch (error) {
                logger?.debug?.(`[dsh-goal-contract] complete-blocked 留痕失败（不影响拒绝本身）: ${error?.message ?? error}`);
            }
            return {
                ok: false,
                status: 'error',
                goalId,
                kind: 'complete',
                revision: await ledger.currentRevision(goalId),
                debts: pendingDebts.map((debt) => debtSummary(debt)),
                openCount: pendingDebts.length,
                message: `这个目标还不能标完成：还有 ${pendingDebts.length} 条欠账没清。\n${lines.join('\n')}\n`
                    + '先把这些欠账处理掉（做完了调 goal_todo（action:"settle"）清账，id 见上），再调用 goal_lifecycle（action:"complete"）。'
                    + (coveredDebts.length > 0
                        ? `\n（另有 ${coveredDebts.length} 条欠账挂在**已完成**的验收上 —— 按 goal_query（what:"debts"）的同一口径，`
                            + '它们不用再追、不挡路，见 goal_query（what:"debts"）的 coveredByMilestone。）'
                        : '')
                    + '本次没有写入账本。',
            };
        }
        // ★★ t83：验收没过就**不许宣布完成** —— 「goal_complete 认验收」的那一半。
        //   口径（**保守**）：只有**带里程碑**的验收条会被卡。
        //   · 旧式纯文本验收条没有里程碑 → 按从前口径不拦（老会话不许突然收不了尾）；
        //   · 一条验收下面还有**未完成的里程碑** → 拒绝，并**逐条列出还差哪几个**；
        //   · 整条验收自己被勾上了 → 它的里程碑全算完成（勾整条 = 这条做到了）。
        const acceptanceState = reduceAcceptanceState(await ledger.history(goalId), current.acceptance);
        const pendingMilestones = [];
        for (const item of acceptanceState.items) {
            if (item.milestones.length === 0) continue;
            if (item.checked) continue;
            for (const one of item.milestones) {
                if (one.checked) continue;
                pendingMilestones.push({ item, milestone: one });
            }
        }
        if (pendingMilestones.length > 0) {
            const lines = pendingMilestones.map(({ item, milestone }) =>
                `- 第 ${item.index} 条「${item.title}」的里程碑 ${milestone.id}（${milestone.title}）还没完成`);
            // ★ 留痕（面板上查得到）：「尝试完成被拒 + 还差哪几个里程碑」。
            try {
                const blockedAt = now();
                await ledger.append({
                    goalId,
                    revision: await ledger.currentRevision(goalId),
                    at: blockedAt,
                    kind: 'complete-blocked',
                    reason: `标完成被拒：验收还差 ${pendingMilestones.length} 个里程碑`,
                    by: 'model',
                    debt: {
                        id: `complete-acceptance-${blockedAt.toString(36)}`,
                        type: '',
                        content: `标完成被拒（验收还差 ${pendingMilestones.length} 个里程碑）`,
                        evidence: pendingMilestones
                            .map(({ item, milestone }) => `${item.index}.${milestone.id}`)
                            .join(','),
                        status: 'open',
                        source: 'complete-blocked',
                        count: pendingMilestones.length,
                        items: pendingMilestones.map(({ item, milestone }) => ({
                            id: String(milestone.id ?? ''),
                            label: `第 ${item.index} 条「${item.title}」的里程碑 ${milestone.title}`,
                        })),
                    },
                });
            } catch (error) {
                logger?.debug?.(`[dsh-goal-contract] complete-blocked（验收）留痕失败（不影响拒绝本身）: ${error?.message ?? error}`);
            }
            return {
                ok: false,
                status: 'error',
                goalId,
                kind: 'complete',
                revision: await ledger.currentRevision(goalId),
                acceptance: acceptanceState.items,
                pendingMilestones: pendingMilestones.map(({ item, milestone }) => ({
                    item: item.index,
                    itemTitle: item.title,
                    id: milestone.id,
                    title: milestone.title,
                })),
                openCount: pendingMilestones.length,
                message: `这个目标还不能标完成：验收还没做完（还差 ${pendingMilestones.length} 个里程碑）。\n${lines.join('\n')}\n`
                    + '用 goal_item（action:"accept"）逐条标完成（要带 evidence；带 index + milestone 指定是哪一个），'
                    + '再调用 goal_lifecycle（action:"complete"）。本次没有写入账本。',
            };
        }
        const at = now();
        const summary = typeof args?.summary === 'string' ? args.summary.trim() : '';
        // ★ `by` 记**谁**标的完成（主会话 / 子代理会话 / 拿不到 → unknown）。
        const source = typeof nativeSync?.describeSource === 'function'
            ? String(nativeSync.describeSource(exec))
            : 'unknown';
        const by = source === 'root' || source === 'member' ? source : 'unknown';
        const phaseBefore = phaseOfEntries(await ledger.history(goalId));
        await recordPhaseChange({
            goalId,
            before: phaseBefore,
            after: 'complete',
            trigger: 'goal_lifecycle',
        });
        const entry = await ledger.append({
            goalId,
            // ★ 完成**不占修订号**（契约四段一个字都没改）。
            revision: await ledger.currentRevision(goalId),
            at,
            kind: 'complete',
            state: 'complete',
            from: current,
            to: current,
            reason,
            by,
            ...(summary === '' ? {} : { summary }),
        });
        // 状态快照同步更新（面板 / 服务立刻能看到「已完成」）。
        notifyStatusChanged(goalId, { state: 'complete', at: entry.at, reason: entry.reason, by });
        // ★ 原生目标收尾：看板的完成记录**先写**（append-only，不能反悔），
        //   原生那边失败只降级 —— 但**必须如实说**（不许假称原生目标也完成了）。
        const native = await completeNativeGoal({ exec });
        const nativeNote = nativeCompleteMessage(native);
        // ★★ #85（2026-11-23 用户拍板的设计）：目标一完成，就把「未完结事项（新想法）」
        //   逐条摆出来让模型当场裁决 —— 能并入里程碑的并入，不能的明确说「另开新目标」或放弃。
        //   不做这一步，这些想法会在主目标完成后静默消失（用户要的是「逐项裁决」）。
        const openIdeas = reduceGoalQueue(await ledger.history(goalId));
        // ★★ #85 补充：把「后来已经做过了」的那批**另列一区**。
        //   ★★ 只标注、**绝不销账**：这里只是**算**出「哪些疑似做过了」，
        //   队列条目一个字都不改（不写 done / dropped），账本状态仍然只有账本说了算。
        //   · ideasPending —— 没做过的那批（还在「现在逐项裁决」清单里）；
        //   · ideasDone   —— 疑似已做的那批（列在下面供用户确认，不用逐项裁决）。
        const { pending: ideasPending, doneHints: ideasDone } = annotateDoneIdeas(openIdeas, acceptanceState.items);
        // ★★ 异常提醒（**不是欠账**）：收尾时提一嘴，但**绝不挡收尾**（它本来就是纯提醒）。
        //   · 走 debts.list（不是 debts.open）—— open 是「还有 N 条没清」的口径，已经排除了异常提醒。
        //   · buildAnomalyNote 没有异常提醒时返回**空串** → 拼上去等于一个字都不加。
        //   · 账本读不出来也不许把「已经写进账本的完成」搞崩 → 拿不到就当没有。
        let anomalyNote = '';
        try {
            anomalyNote = buildAnomalyNote(openAnomalies(await debts.list(goalId)));
        } catch (error) {
            logger?.debug?.(`[dsh-goal-contract] 异常提醒汇总读不出来（不影响收尾）: ${error?.message ?? error}`);
        }
        return {
            ok: true,
            status: 'ok',
            goalId,
            revision: entry.revision,
            kind: entry.kind,
            state: 'complete',
            at: entry.at,
            reason: entry.reason,
            summary,
            // ★ #85：把未完结事项连同条数一起交给模型（空数组 = 没有）。
            //   ★★ #85 补充：ideasCount / pendingIdeas 现在只反映**没做过的那批**（ideasPending）；
            //   疑似已做的那批**单列**在 doneIdeas 里（**只标注，不销账** —— 账本状态没动过）。
            ideasCount: ideasPending.length,
            pendingIdeas: ideasPending.map((idea) => ({ id: idea.id, text: idea.text, status: idea.status })),
            // ★★ #85 补充：疑似「后来已经做过」的那批（列出来供用户确认，不用逐项裁决）。
            doneIdeasCount: ideasDone.length,
            doneIdeas: ideasDone.map((idea) => ({
                id: idea.id,
                text: idea.text,
                reason: String(idea.hint?.reason ?? ''),
                matched: String(idea.hint?.matched ?? ''),
            })),
            degraded: native.status === 'degraded',
            native: { status: native.status, reason: native.reason, phase: native.phase },
            message: `目标已标记完成（${formatMoment(entry.at)}）：${reason}`
                + (summary ? `（${summary}）` : '')
                + `。${nativeNote}。`
                + (coveredDebts.length > 0
                    ? `（另有 ${coveredDebts.length} 条欠账挂在**已完成**的验收上 —— 按 goal_query（what:"debts"）的同一口径，它们不用再追。）`
                    : '')
                // ★★ #85：目标一完成就把未完结事项**逐条摆在正文里**，要求当场裁决。
                //   只放进 JSON 字段不够：模型会只看 message，漏掉数组。
                + (ideasPending.length > 0
                    ? `\n★ 主目标已完成，但「未完结事项（新想法）」里还有 ${ideasPending.length} 条，现在逐项裁决（别默认丢掉）：`
                        + '能并入里程碑的用 goal_contract（action:"amend"）并入；确实该另起一件事的，明确说「另开新目标」或「放弃」并写清理由。\n'
                        + ideasPending.map((idea, index) => `${index + 1}. ${idea.text}`).join('\n')
                    : '')
                // ★★ #85 补充：疑似已做的那批**单列一区**（供用户确认，不用逐项裁决）。
                //   ★ 两个条件都不成立时**一个字都不加**（零回归：没有想法时正文与从前逐字节相同）。
                //   ★ 这里只是**列出来**，账本状态一个字都没动（**只标注，不销账**）。
                + (ideasDone.length > 0
                    ? `\n另有 ${ideasDone.length} 条**看起来已经做过**（列在下面供你确认，不用逐项裁决）：`
                        + ideasDone.map((idea, index) => `\n${index + 1}. ${idea.text} —— 对应「${idea.hint?.matched ?? ''}」`).join('')
                    : '')
                + '完成状态已写进账本；重新开工走 goal_lifecycle（action:"declare"）/ goal_contract（action:"amend"）会把状态改回进行中。'
                // ★★ 异常提醒提一嘴（纯提醒、不用清账、不挡收尾）。
                //   没有异常提醒时 buildAnomalyNote 返回空串 → 这里等于一个字都不加。
                + anomalyNote,
        };
    };

    // ── goal_history ────────────────────────────────────────────────────────
    const handleHistory = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const limit = typeof args?.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
            ? Math.floor(args.limit)
            : undefined;
        // ★★ 2026-11-07 修（用户报的问题：模型看不到契约，标里程碑只能靠验收员拒因反推）：
        //   1) 以前直接 `ledger.history(goalId, limit)` —— 拿到的只是「最近 N 条」，
        //      而「开工前提醒」(brief) 这类自动简报会把真正的契约修订挤出视野。
        //      现在**取全量**、过滤掉 brief/ping 噪音，`limit` 只作用在**返回给模型的流水**上。
        //   2) 算勾选态必须看**全部** accept 记录（reduceAcceptanceChecks），所以不能截断，
        //      acceptance 永远按全量算。
        //   3) 额外返回：当前契约四段 + 每条验收项 + 是否已标 + 一行进度摘要。
        const all = await ledger.history(goalId);
        // ★★ t25（M10）：行号改成**顺序编号**（#1 #2 #3…），不再拿契约修订号当行号。
        //   序号 = 条目在**全量账本**里的追加位置（1 起）：
        //     · 一条 amend 造成的多行流水各自 +#（例如 #4 #5 #6），不会全都显示 #3；
        //     · 追加新条目只让编号往后长，既有条目的编号永不改变（不是整体重排）；
        //     · 跨重启一致（算的是账本顺序，不是内存计数器）。
        //   ★★ t43：改口径 —— 编号必须对**过滤掉旁注之后**的数组计算。
        //     原来先 `numberHistoryEntries(all)` 再过滤（注释理由是「怕过滤导致整体重排」），
        //     但 phase 一旦真的写进账本，就会出现 `#2 #3 #4` 这种「眼前根本没有 #1」的流水，
        //     模型按编号找条目会直接找空。旁注（brief / ping / phase）本来就不该占号。
        //     编号语义保持不变：**仍是账本顺序、追加只往后长、既有条目的编号永不改变**，
        //     只是分母换成了「有资格占号的那些条目」。
        // ★★ t43：`phase` 是**旁注**（谁把状态从什么改成了什么），与 brief / ping 同级别，
        //   **不占 `#` 流水号**；但它照旧完整写在账本里（kind=phase，from/to/reason 齐全）。
        const NOISE = new Set(['brief', 'ping', 'phase']);
        const entries = all.filter((entry) => !NOISE.has(String(entry?.kind ?? '')));
        const ordinalOf = new Map();
        for (const item of numberHistoryEntries(entries)) ordinalOf.set(item.entry, item.ordinal);
        const shown = typeof limit === 'number' ? entries.slice(-limit) : entries;
        // ★★★ t78：ack 指纹轨迹（只读视图，不新增工具名）——
        //   一眼看到「最近 N 次 ack 的契约指纹变没变过」与「每次 ack 时的 round intent」。
        const ackTrail = ackFingerprintTrail(all, 10);
        let contract = null;
        for (const entry of all) {
            if (entry?.kind === 'declare' || entry?.kind === 'amend') {
                if (entry?.to && typeof entry.to === 'object') contract = entry.to;
            }
        }
        const text = Array.isArray(contract?.acceptance) ? contract.acceptance : [];
        // ★ 2026-11-09 修 P0-3a：把当前验收条件传进去，让 reduce 做**文本比对** ——
        //   不然 amend 一改契约，旧契约下标过的 ✅ 会按序号长到新条目上（今晚实测两次）。
        // ★★ t83：验收是两层（条目 + 里程碑）—— 用完整视图，每条验收、每个里程碑都在场。
        const acceptanceState = reduceAcceptanceState(all, text);
        const acceptance = acceptanceState.items.map((item) => ({
            index: item.index,
            text: item.title,
            checked: item.checked,
            evidence: item.checked ? item.title : '',
            // ★★ B层★★-2：纯文字验收条目的自动子项（id 由标题派生 → 稳定可复算）。
            //   模型据此能按 id 指认这一条验收（不用靠会漂移的「第几条」）。
            //   ★ 有自己里程碑的条目**不给**自动子项（老形状行为一字不变）。
            ...(autoAcceptanceItemOf(item) === null ? {} : { autoItem: autoAcceptanceItemOf(item) }),
            // ★ 这条验收下面的里程碑（逐个的勾选态 + 证据）。
            milestones: item.milestones.map((one) => ({
                id: one.id,
                title: one.title,
                checked: one.checked,
                evidence: one.evidence,
                exitCode: one.exitCode,
            })),
        }));
        const done = acceptanceState.done;
        const acceptanceSummary = acceptance.length === 0
            ? '当前没有验收项。'
            : `验收进度 ${done}/${acceptance.length}：`
                + acceptance.map((item) => `${item.checked ? '✅' : '⬜'}${item.index}.${item.text}`).join(' ｜ ')
                + (acceptanceState.milestoneTotal > 0
                    ? `（里程碑 ${acceptanceState.milestoneDone}/${acceptanceState.milestoneTotal}）`
                    : '');
        if (entries.length === 0 && acceptance.length === 0) {
            return {
                ok: true,
                status: 'ok',
                goalId,
                count: 0,
                entries: [],
                // ★★ t40（P0 真机事故）：这里原来返回 `null`，而 `GOAL_TOOL_OUTPUT` 声明的是
                //   `contract: { type: 'object' }` —— 严格 schema（additionalProperties: false）下，
                //   **新会话第一次调 goal_history 就被宿主判 invalid output**（整只工具报废）。
                //   ★ 修法选「返回 `{}`」而不是「schema 允许 null」：
                //     宿主的 schema 校验器**只支持单 type**，`type: ['object', 'null']` 会被直接拒
                //     （见本文件头部的宿主契约说明），所以那条路根本走不通。
                //   ★ 语义不变：所有消费方都是 `contract?.objective` 这种可选链，`{}` 与 `null` 等价；
                //     `contractIsEmpty({})` 仍然是 true（空契约就是空契约）。
                contract: {},
                acceptance: [],
                acceptanceSummary,
                waived: [],
                message: '这个会话还没有任何目标契约记录。',
            };
        }
        const lines = shown.map((entry) => {
            const changed = Object.keys(diffContracts(entry.from, entry.to));
            const detail = entry.kind === 'ack' || entry.kind === 'milestone'
                ? '（不改契约）'
                : changed.length > 0 ? `（改动：${changed.join('、')}）` : '';
            return `#${ordinalOf.get(entry) ?? 0} ${entry.kind}${detail}（修订 r${entry.revision}）— ${entry.reason}`;
        });
        return {
            // ★ t78：ack 指纹轨迹（只读视图）——指纹变没变、每次 ack 时的 round intent。
            ackTrail,
            ok: true,
            status: 'ok',
            goalId,
            count: shown.length,
            // ★★ t24（M9）：**被作废的验收条**（不是完成、不是删除），单独一栏可查。
            waived: reduceWaivedAcceptance(all),
            // ★ 每条流水带 ordinal（顺序编号）；revision 原样保留，不丢信息。
            entries: shown.map((entry) => ({ ...entry, ordinal: ordinalOf.get(entry) ?? 0 })),
            // ★★ t30（M14）：四维采集覆盖（contract / debt-lifecycle / phase / capture-sample）。
            //   纯投影，不额外写条目 —— 免得同一桩事实在账本里存两份。
            collectors: collectorCoverage(all),
            // ★★ 第九组：输出契约里 contract 声明为 object；null 会被宿主判 invalid output（t40 事故）。
            //   没有契约时给 {}（语义等价：消费方全是 `contract?.x` 可选链）。
            contract: contract ?? {},
            acceptance,
            acceptanceSummary,
            message: `${acceptanceSummary}\n\n契约流水 ${entries.length} 条（按时间正序）：\n${lines.join('\n')}`,
        };
    };

    // ── goal_debts（**只读查询**：主代理自己查，不依赖界面） ──────────────────
    //
    // ★ 用户原话：「需要给一个工具给主代理快速查询而不是要调用电脑控制插件」
    //   —— 面板是给人看的；主代理要能**自己**查：按类型 / 状态 / 会话过滤，带条数上限。
    // ── M14：算「哪些验收条已经做完」────────────────────────────────────────
    //
    // ★ 口径与 goal_status **完全一致**（同一套归约：整条验收被 accept 勾上
    //   **或** 它自己的里程碑全做完 = 已完成）—— 两处口径必须一样，否则面板说做完、
    //   欠账清单还在挡路，主代理会以为自己记错了。
    // ★ 契约读不到 / 没有契约 / 归约不出来 → 返回空表 → **一条都不覆盖**。
    //   （宁可多显示，不可误吞：欠账被误吞 = 用户以为这件事已经做完了。）
    const completedAcceptanceTargets = async (sessionId) => {
        const targets = [];
        let contract = null;
        try {
            contract = typeof ledger?.read === 'function' ? await ledger.read(sessionId) : null;
        } catch {
            return targets;
        }
        if (!contract || typeof contract !== 'object') return targets;
        const declared = acceptanceItems(contract.acceptance);
        if (!Array.isArray(declared) || declared.length === 0) return targets;
        let stateItems = null;
        try {
            if (typeof ledger?.history === 'function') {
                const entries = await ledger.history(sessionId);
                const state = reduceAcceptanceState(Array.isArray(entries) ? entries : [], contract.acceptance);
                stateItems = Array.isArray(state?.items) ? state.items : null;
            }
        } catch {
            stateItems = null;
        }
        return declared.map((item, index) => {
            const stateItem = stateItems ? stateItems[index] : null;
            const milestones = (Array.isArray(item?.milestones) ? item.milestones : []).map((one, mIndex) => {
                const hit = stateItem?.milestones?.[mIndex];
                const done = stateItem ? hit?.checked === true : one?.done === true;
                return { done };
            });
            const allMilestonesDone = milestones.length > 0 && milestones.every((one) => one.done === true);
            const done = stateItem ? (stateItem?.checked === true || allMilestonesDone) : allMilestonesDone;
            return { index: index + 1, title: String(item?.title ?? ''), done: done === true };
        });
    };

    // ★★ task-168：**唯一**的「这条欠账是不是已被完成的验收覆盖」判定。
    //
    //   为什么必须只有**一个**函数：goal_debts（对外口径：哪些欠账还在追）与
    //   goal_complete（欠账闸：哪些欠账挡路）以前各写一份 —— 一份看 covered、
    //   一份只看 status → **口径漂移**：用户在 goal_debts 主清单里**看不到**的欠账，
    //   goal_complete 却拿它挡路（目标永远关不掉，用户还以为自己漏清了）。
    //   现在两边都走这里 → 口径**结构上**就不可能再漂。
    //
    //   判定口径（与 M14 一致）：欠账挂了验收（milestone = 验收序号或标题原文），
    //   而那条验收**已经做完** → 这笔账自动消解（不用再追）。
    //   原则：**宁可多显示，不可误吞** —— 契约读不到 / 匹配不上 → 一律留在主清单。
    //
    //   @param {any} debt 归约后的欠账。
    //   @param {string} sessionId 这条欠账属于哪个会话。
    //   @param {Map<string, any[]>} targetCache 每个会话的「已完成验收」表（缓存，避免重复读账本）。
    //   @returns {Promise<string>} 命中的验收条标题（空串 = 没命中 = 还在主清单里、还挡路）。
    const debtCoveredByAcceptance = async (debt, sessionId, targetCache) => {
        const wanted = String(debt?.milestone ?? '').trim();
        if (wanted === '') return '';
        const sid = String(sessionId ?? '').trim();
        if (!targetCache || sid === '') return matchCompletedMilestone(wanted, []);
        if (!targetCache.has(sid)) {
            targetCache.set(sid, await completedAcceptanceTargets(sid));
        }
        return matchCompletedMilestone(wanted, targetCache.get(sid));
    };

    // ★ **只读**：不写账本、不改状态、不记新欠账。
    // ★ 每条带 `anchor`（检索线索：会话 / 关键词 / 时间窗 / 事件序号）——
    //   拿它去 `session_event_search` 就能把当时的原文搜回来。
    const handleDebtsQuery = async (args = {}, exec = {}) => {
        const goalId = goalIdOf(exec);
        const kind = typeof args?.kind === 'string' ? args.kind.trim() : '';
        const status = typeof args?.status === 'string' ? args.status.trim() : '';
        const sessionFilter = typeof args?.sessionId === 'string' ? args.sessionId.trim() : '';
        const rawLimit = Number(args?.limit);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 50;
        const scope = sessionFilter === '' ? goalId : sessionFilter;
        // ★ 账本健康标记（**只读**）：'ok' 读到了 / 'missing' 文件不存在 / 'unreadable' 读不出来。
        //   有了它，主代理才能分清「本来没欠账」与「账本读不出来」——
        //   后者**绝不能**报成「没有欠账」（那会把数据丢失说成干净）。
        let health = 'ok';
        const fail = (message) => ({
            ok: false,
            status: 'error',
            message,
            ledgerHealth: health,
            count: 0,
            total: 0,
            scope,
            debts: [],
            // ★ M14：分层键永远在（哪怕是空数组）—— 调用方不用判「有没有这个键」。
            coveredByMilestone: [],
            // ★★ t39：异常提醒键也永远在（严格 schema 的 required：少一个键整次输出就被拒）。
            anomalies: [],
        });
        if (kind !== '' && !DEBT_KINDS.includes(kind)) {
            return fail(`kind 只能是 ${DEBT_KINDS.join(' / ')}（不传就是全部）`);
        }
        if (status !== '' && !DEBTS_QUERY_STATUSES.includes(status)) {
            return fail(`status 只能是 ${DEBTS_QUERY_STATUSES.join(' / ')}（不传就是全部）`);
        }
        // ★ 不指定会话 → 只查**本会话**（默认不越界）；指定了才去查那一场。
        //
        // ★ 这里的每一步都必须**扛得住坏数据**：
        //   账本端口可能返回 undefined / 抛异常（文件坏了、端口形态不同）——
        //   以前这里直接 `.map` / `.filter`，真机上 goal_debts 一调用就崩
        //   （Cannot read properties of undefined (reading 'length')）。
        //   现在：非数组 → 当空数组；抛异常 → 回一句人话（ok=false），**不抛穿**。
        let rows = [];
        // 先问一句「账本读得到吗」（**只读**：不写账本、不改任何状态）。
        try {
            const value = typeof ledger?.readHealth === 'function' ? await ledger.readHealth() : 'ok';
            health = value === 'missing' || value === 'unreadable' ? value : 'ok';
        } catch {
            health = 'unreadable';
        }
        try {
            if (sessionFilter === '' || sessionFilter === goalId) {
                const listed = await debts.list(goalId);
                rows = (Array.isArray(listed) ? listed : [])
                    .map((debt) => ({ sessionId: goalId, ...debt }));
            } else if (typeof ledger.allDebts === 'function') {
                const listed = await ledger.allDebts();
                rows = Array.isArray(listed) ? listed : [];
            } else {
                rows = [];
            }
        } catch (error) {
            health = 'unreadable';
            return fail(`账本读不出来（${error?.message ?? error}）——这不代表一条欠账都不存在`);
        }
        const filtered = rows.filter((debt) => {
            if (kind !== '' && String(debt?.type ?? '') !== kind) return false;
            if (status !== '' && !matchesDebtQueryStatus(debt, status)) return false;
            if (sessionFilter !== '' && String(debt?.sessionId ?? '') !== sessionFilter) return false;
            return true;
        });
        // ★ 排序：未清的在前，产生时间新的在前（跟面板一个口径）。
        const sorted = [...filtered].sort((a, b) => {
            const doneA = String(a?.status ?? 'open') === 'done' ? 1 : 0;
            const doneB = String(b?.status ?? 'open') === 'done' ? 1 : 0;
            if (doneA !== doneB) return doneA - doneB;
            return (Number(b?.at) || 0) - (Number(a?.at) || 0);
        });
        // ★★ t39（2026-11-28 真机事故）：「异常提醒」与「欠账」**一分为二**。
        //
        //   根因：读取侧（src/debts.js reduceDebts）把「异常提醒」重分类成 type='anomaly'，
        //   而本工具 output.schema 里 `kind` 的 enum 只有四类欠账（DEBT_KINDS），
        //   且 debts / coveredByMilestone 两份 item schema 都是 additionalProperties:false
        //   + enum 严格校验 → 清单里只要有一条 kind='anomaly'，
        //   **整次输出**就被宿主判成 invalid output
        //   （真机：70 个会话的 goal_debts 完全报废，模型一条欠账都读不出来）。
        //
        //   修法：① 异常提醒单独走 `anomalies` 数组（schema 里已显式声明）；
        //        ② 真欠账的 kind 过一遍 DEBT_KINDS 白名单 —— 不在白名单的**一律不进 debts**
        //           （将来账本混进怪值，也不会再让整只工具报废）。
        //
        //   ★ 不改成 debts.open()：那会顺带滤掉 status==='done' 的账，
        //     而本工具支持 status='settled'/'waived'/'done' 查询（换了会破坏状态过滤）。
        const anomalyRows = [];
        const debtRows = [];
        let unknownKindCount = 0;
        for (const debt of sorted) {
            if (isAnomalyDebt(debt)) { anomalyRows.push(debt); continue; }
            const kind = String(debt?.type ?? '');
            if (DEBT_KINDS.includes(kind)) { debtRows.push(debt); continue; }
            // ★ 白名单兜底：类型不认识的记录**既不进 debts 也不进 anomalies**
            //   （它不是异常提醒）—— 但**计数报出来**，不许悄悄吞掉。
            unknownKindCount += 1;
        }
        // ★ M14：算每条欠账「挂在哪条验收上」+「那条验收是不是已经做完了」。
        //   ★ 匹配口径：字符串**完全相等**（验收序号 '3' 或验收标题原文）——
        //     故意**不做子串匹配**（'3' 会命中第 13/23 条 → 误吞 → 用户以为做完了）。
        //   ★ 契约读不到 / 没有契约 / 匹配不上 → 一律留在主列表（宁可多显示，不可误吞）。
        const targetCache = new Map();
        const coveredByList = [];
        for (const debt of debtRows) {
            // ★★ task-168：与 goal_complete 的欠账闸**同一个函数**判定（口径不许漂移）。
            const sid = String(debt?.sessionId ?? goalId);
            coveredByList.push(await debtCoveredByAcceptance(debt, sid, targetCache));
        }
        const allItems = debtRows.map((debt, index) => {
            const coveredBy = coveredByList[index] ?? '';
            return {
                id: String(debt?.id ?? ''),
                kind: String(debt?.type ?? ''),
                content: String(debt?.content ?? ''),
                evidence: String(debt?.evidence ?? ''),
                createdAt: Number(debt?.at) || 0,
                status: String(debt?.status ?? 'open'),
                source: String(debt?.source ?? 'model'),
                sessionId: String(debt?.sessionId ?? ''),
                anchor: normalizeAnchor(debt?.anchor),
                // ★ M15：把检查项 id 带出来（区分 temp-leftover 与 temp-doc），并给一个明确的「可清账」字段。
                check: String(debt?.check ?? ''),
                settleable: false,
                isTempDoc: false,
                // ★ M14：挂在哪条验收上（空串 = 没挂）+ 它是不是已被那条验收覆盖。
                milestone: String(debt?.milestone ?? ''),
                covered: coveredBy !== '',
                coveredBy,
            };
        });
        // ★★ t39：异常提醒的输出条目。
        //   ★ `kind` **固定**为 ANOMALY_KIND：异常提醒的类型不在 DEBT_KINDS 里，
        //     塞进 debts 那份 schema 就会被严格 enum 拒掉（整只工具报废的那个 bug）。
        const anomalyItems = anomalyRows.map((debt) => ({
            id: String(debt?.id ?? ''),
            kind: ANOMALY_KIND,
            content: String(debt?.content ?? ''),
            evidence: String(debt?.evidence ?? ''),
            createdAt: Number(debt?.at) || 0,
            status: String(debt?.status ?? 'open'),
            source: String(debt?.source ?? 'model'),
            sessionId: String(debt?.sessionId ?? ''),
            anchor: normalizeAnchor(debt?.anchor),
            check: String(debt?.check ?? ''),
            settleable: false,
            isTempDoc: false,
            gone: false,
            milestone: String(debt?.milestone ?? ''),
            covered: false,
            coveredBy: '',
        }));
        // ★ M14：**不删数据**，只是把「已并入已完成验收」的挪到 coveredByMilestone（账本里原样还在）。
        const items = allItems.filter((one) => one.covered !== true).slice(0, limit);
        const coveredItems = allItems.filter((one) => one.covered === true).slice(0, limit);
        // ★★ t39：异常提醒也受 limit 约束（同一个上限，不许两条路各漏一批）。
        const shownAnomalies = anomalyItems.slice(0, limit);
        // ★ 2026-11-07 修 P0-2：**temp-file 类实时核对**。
        //   原实现只存路径、查询时从不复查 —— 文件删光了账本还说「还在」，用户无法信任账本。
        //   这里不改状态（怕路径写错就误清），只补一个 `gone` 标记供输出用。
        for (const item of allItems) {
            if (item.kind !== 'temp-file') continue;
            const p = String(item.evidence ?? '').trim();
            if (p === '') continue;
            try { item.gone = !fs.existsSync(p); } catch { item.gone = false; }
            // ★ M15：**可清账**是一个明确字段（不是让调用方去猜文案）：路径真的不在了 → true。
            item.settleable = item.gone === true;
            // ★ M15：模型自己记的 temp-file 欠账没有 check 字段 —— 按**路径特征**认临时文档。
            item.isTempDoc = item.check === 'temp-doc' || isTempDocPath(p);
        }
        const goneCount = items.filter((item) => item.gone === true).length;
        if (items.length === 0) {
            // ★ 账本不健康时**绝不说「没有欠账」** —— 那会把「读不到」说成「干净」。
            // ★ M14：主清单空了但有「已并入已完成验收」的 → 说清它们去哪了，
            //   别让主代理以为「账是空的」（其实有条，只是被验收覆盖了）。
            const coveredHint = coveredItems.length > 0
                ? `（另有 ${coveredItems.length} 条已并入**已完成**的验收，不在主清单里，见 coveredByMilestone）`
                : '';
            // ★★ t39：异常提醒也要说清（它是纯提醒，不是欠账）。
            const anomalyHint = shownAnomalies.length > 0
                ? `（另有 ${shownAnomalies.length} 条**异常提醒**，不是欠账、不用清账，见 anomalies）`
                : '';
            // ★★ t39：类型不认识的记录也要说清（不许悄悄吞掉）。
            const unknownHint = unknownKindCount > 0
                ? `（另有 ${unknownKindCount} 条记录的类型不在四类欠账里、也不是异常提醒 —— 没进清单，账本里原样还在。）`
                : '';
            const message = health === 'ok'
                ? `这个范围（${scope}）里没有欠账${coveredHint}${anomalyHint}${unknownHint}。`
                : `账本${health === 'missing' ? '文件不存在（还没建过账本）' : '读不出来（数据可能没读进来）'}——这不代表一条欠账都不存在`;
            return {
                ok: true,
                status: 'ok',
                message,
                ledgerHealth: health,
                count: 0,
                total: debtRows.length,
                scope,
                debts: [],
                // ★ M14：分层键永远在（哪怕是空数组）。
                coveredByMilestone: coveredItems,
                // ★★ t39：异常提醒键永远在（哪怕是空数组）。
                anomalies: shownAnomalies,
            };
        }
        // ★ 2026-11-07 修 P0-1：每条带 id（`d71-mw666d3s` 这种），否则 goal_settle 无从下手。
    const lines = items.map((item) => `- ${item.id === '' ? '' : `[${item.id}] `}[${debtKindLabel(item.kind)}] ${item.content}｜证据：${item.evidence}`
            + `｜产生于 ${formatMoment(item.createdAt)}｜状态 ${item.status}`
        + (item.gone === true
            ? (item.isTempDoc === true ? '｜**文档已删**（这条可以清账了）' : '｜**文件已删**（这条可以清账了）')
            : '')
            + (anchorSummary(item.anchor) === ''
                ? ''
                : `｜检索线索：${anchorSummary(item.anchor)}`));
        // ★★ t39：异常提醒也列出来（它是纯提醒：不用清账、不挡收尾）。
        const anomalyLines = shownAnomalies.map((item) => `- ${item.id === '' ? '' : `[${item.id}] `}[${debtKindLabel(item.kind)}] ${item.content}｜证据：${item.evidence}`
            + `｜产生于 ${formatMoment(item.createdAt)}｜状态 ${item.status}`);
        return {
            ok: true,
            status: 'ok',
            message: `欠账 ${items.length} 条（范围内共 ${debtRows.length} 条欠账，会话 ${scope}）：\n${lines.join('\n')}`
            + (goneCount > 0
                ? `\n\n其中 ${goneCount} 条**临时文件已经删掉了**，可以直接 goal_todo({action:"settle", id, how:"done"}) 清掉。`
                : '')
            + (coveredItems.length > 0
                ? `\n\n另有 ${coveredItems.length} 条**已并入已完成的验收**（不在主清单里，见 coveredByMilestone）—— 它们还在账本里，只是那条验收做完了，不用再追。`
                : '')
            + (shownAnomalies.length > 0
                ? `\n\n另有 ${shownAnomalies.length} 条**异常提醒**（不是欠账、不用清账、不挡收尾；想处理可以自行处理，见 anomalies）：\n${anomalyLines.join('\n')}`
                : '')
            + (unknownKindCount > 0
                ? `\n\n（另有 ${unknownKindCount} 条记录的类型不在四类欠账里、也不是异常提醒 —— 没进清单，账本里原样还在。）`
                : ''),
            ledgerHealth: health,
            count: items.length,
            total: debtRows.length,
            scope,
            debts: items,
            // ★ M14：分层键永远在（哪怕是空数组）。
            coveredByMilestone: coveredItems,
            // ★★ t39：异常提醒键永远在（哪怕是空数组）。
            anomalies: shownAnomalies,
        };
    };

    // ── goal_status（★★ 只读仪表盘）──────────────────────────────────────────
    //
    // ★ 它**只读**：只调 ledger.read / ledger.history / ledger.currentRevision，
    //   不 append、不 amend、不写队列、不写状态文件 —— 查一次不动账本。
    //
    // ★ 统计口径（面板上「完成 X/Y（Z%）」就是这么来的）：
    //   - **计数单元**：一条验收如果带里程碑 → 按它的里程碑个数计；
    //     不带里程碑（老式一句话验收）→ 该条按 1 条计。
    //   - `totalCount` = 所有验收的计数单元总数。
    //   - `doneCount`  = 这些单元里 done === true 的个数。
    //   - `progress`   = `totalCount === 0 ? 0 : Math.round(doneCount / totalCount * 100)`。
    //
    // ★ done 的来源：契约里声明的 `milestones[].done`（**声明的初始状态**）
    //   叠加账本里的 accept 记录（**真实勾选**，且覆盖初始状态）——
    //   归约与 `reduceAcceptanceState` 同一口径（里程碑：整条勾上 **或** 它自己被勾上）。
    const handleStatus = async (args = {}, exec = {}) => {
        const fallbackId = goalIdOf(exec);
        const asked = String(args?.sessionId ?? '').trim();
        const goalId = asked === '' ? fallbackId : asked;
        let contract = null;
        try {
            contract = typeof ledger?.read === 'function' ? await ledger.read(goalId) : null;
        } catch (error) {
            // 读不出来就说读不出来 —— 但**不能**说成「一条验收都没有」。
            return {
                ok: false,
                scope: goalId,
                hasContract: false,
                revision: 0,
                objective: '',
                doneCount: 0,
                totalCount: 0,
                progress: 0,
                message: `账本读不出来（${error?.message ?? error}）——这不代表一条验收都不存在。`,
                newGoalPrompt: '',
                items: [],
            };
        }
        if (!contract) {
            // 没有契约不是错误：如实说「还没有契约」，计数全 0。
            return {
                ok: true,
                scope: goalId,
                hasContract: false,
                revision: 0,
                objective: '',
                doneCount: 0,
                totalCount: 0,
                progress: 0,
                message: '这个会话还没有目标契约（账本里没有 declare / amend 记录）。',
                newGoalPrompt: '',
                items: [],
            };
        }
        let revision = Number(contract?.revision) || 0;
        try {
            if (typeof ledger?.currentRevision === 'function') {
                revision = Number(await ledger.currentRevision(goalId)) || 0;
            }
        } catch {
            revision = Number(contract?.revision) || 0;
        }
        // 骨架 = 契约里声明的验收条目（acceptanceItems 摊平两层，永远不抛错）。
        const declared = acceptanceItems(contract.acceptance);
        // 真实状态 = 账本里的 accept 记录覆盖声明的初始 done（拿不到就退回「只按声明」）。
        let stateItems = null;
        try {
            if (typeof ledger?.history === 'function') {
                const entries = await ledger.history(goalId);
                const state = reduceAcceptanceState(Array.isArray(entries) ? entries : [], contract.acceptance);
                stateItems = Array.isArray(state?.items) ? state.items : null;
            }
        } catch {
            stateItems = null;
        }
        const items = declared.map((item, index) => {
            const stateItem = stateItems ? stateItems[index] : null;
            const milestones = (Array.isArray(item?.milestones) ? item.milestones : []).map((one, mIndex) => {
                const hit = stateItem?.milestones?.[mIndex];
                const done = stateItem
                    ? hit?.checked === true
                    : one?.done === true;
                // ★ 2026-11-26（施工单②）：**不许用 `String()` 把对象摊平成文本**。
                return { title: plainText(one?.title), done };
            });
            const allMilestonesDone = milestones.length > 0 && milestones.every((one) => one.done === true);
            const done = stateItem
                ? stateItem?.checked === true || allMilestonesDone
                : allMilestonesDone;
            return { index: index + 1, title: String(item?.title ?? ''), done, milestones, trigger: String(item?.trigger ?? '') };
        });
        let totalCount = 0;
        let doneCount = 0;
        for (const item of items) {
            if (item.milestones.length > 0) {
                totalCount += item.milestones.length;
                doneCount += item.milestones.filter((one) => one.done === true).length;
            } else {
                totalCount += 1;
                if (item.done === true) doneCount += 1;
            }
        }
        const progress = totalCount === 0 ? 0 : Math.round(doneCount / totalCount * 100);
        // ★ 引导（**不是**闸）：验收全做完、且这场会话还有没清的欠账时，给模型一句建议。
        //   其余三种情况一律 ''（空串，**不是** null、**不是**缺字段）：
        //   没契约、还没做完、没有未清欠账 —— 都不给引导。
        let newGoalPrompt = '';
        if (totalCount > 0 && doneCount === totalCount) {
            const pending = await unsettledDebts(debts, goalId);
            if (pending.length > 0) newGoalPrompt = NEW_GOAL_PROMPT;
        }
        // ★★★ t29（施工总纲 §15.5「偏差单……可读回复审」）：把正式偏差单一起摆出来。
        //   ★ 只读：只调 ledger.history（与上面那次同一个入口），**一个字都不写**。
        //   ★ 读不出来就说读不出来（空数组 ≠ 「从来没有偏差单」，所以带一个 readable 标记）：
        //     否则「账本读不出来」会被当成「没有待复审的偏差单」—— 那比报错更危险。
        let deviations = [];
        let deviationsReadable = true;
        try {
            const devEntries = await ledger.history(goalId);
            // ★★★ t70（F2）：同一张单的「提出 + 结案」合成一条（结案后就是 closed，不再算逾期）。
            deviations = collapseDeviations(reduceDeviations(Array.isArray(devEntries) ? devEntries : [], { now: now() }));
        } catch {
            deviationsReadable = false;
        }
        const overdue = deviations.filter((one) => one.overdue === true).length;
        return {
            ok: true,
            scope: goalId,
            hasContract: true,
            revision,
            objective: String(contract?.objective ?? ''),
            doneCount,
            totalCount,
            progress,
            message: `完成 ${doneCount}/${totalCount}（${progress}%）｜契约第 ${revision} 版｜验收 ${items.length} 条`
                + (deviationsReadable
                    ? (deviations.length === 0
                        ? ''
                        : `｜正式偏差单 ${deviations.length} 张（到期待复审 ${overdue} 张）`)
                    : '｜⚠ 偏差单读不出来（账本读失败）'),
            newGoalPrompt,
            items,
            deviations,
            deviationsReadable,
        };
    };

    // ── goal_route（★★ 目标路由闸）──────────────────────────────────────────
    //
    // ★ 它是路由闸的**唯一出口**：有「待处理路由」时，闸会拦下有副作用的调用，
    //   直到模型用这个工具三选一（append / queue / skip）为止。
    //
    // ★ 三条铁律：
    //   ① **只允许追加**（append）：objective 末尾追加，原有文字一个字都不改
    //      （不许重写 —— 重写会让目标与里程碑错位）。
    //   ② **skip 必须写理由**：没有理由的跳过 = 默认放行（等于闸被绕过）。
    //   ③ **append 只在人类回合允许**：待处理路由**只可能**由人类回合产生，
    //      所以「有路由」= 「现在就是人类那一轮」；没有路由时调 append 直接拒。
    const handleRoute = async (args = {}, exec = {}) => {
        // ★★ R4：出口与闸**用同一个取法**（rules.js 的 sessionIdFrom）。
        //   以前这里用 goalIdOf（顺序与 fallback 都与闸不同）→ 宿主形状一变就成了
        //   **「有闸无出口」**：闸拦住了，模型却找不到那条路由，永远解不开（死锁）。
        //   ★ 安全阀：取不到会话 id 就**明确失败**（绝不猜一个 'default' 写进别人的账本）。
        const goalId = sessionIdFrom(exec);
        const action = String(args?.action ?? '').trim();
        const reason = String(args?.reason ?? '').trim();
        const appendText = String(args?.appendText ?? '').trim();
        // ★★ t30：两个新动作各自的参数（重开哪一条 / 新增哪一条）。
        const reopenText = String(args?.reopenText ?? '').trim();
        const addText = String(args?.addText ?? '').trim();
        // ★★ t31：replace 的参数 —— 替换后的**整段**目标文字（不是追加的一段）。
        const replaceText = String(args?.replaceText ?? '').trim();
        // ★★ t32：replace 的**字数上限**（按码点算 = 用户嘴里的「字」）。
        //   目标是一句话 —— 写太长它就不是目标，是需求清单；细节该进里程碑，不该塞进目标。
        //   ★ 只限 replace 这一个动作：append / reopen / add / queue / skip 五个动作
        //     一个字都不许受限（本常量不许出现在那些分支里）。
        //   ★ 计数用 Array.from(...).length（码点），不用 .length（UTF-16 码元）：
        //     一个 emoji 占 2 个码元但只算 1 个字，用 .length 会把 100 字算成 200。
        const REPLACE_MAX_CHARS = 100;
        if (goalId === '') {
            return failure(
                goalId,
                '拿不到当前会话标识：这次没有写入任何记录，也没有处理任何路由。'
                + '（闸与出口必须认到同一个会话 —— 认错了就会出现「有闸无出口」的死锁。）',
            );
        }
        // ★★ t31：replace 是第六个路由动作（整段替换目标文字）。
        //   ★ rules.js 的 ROUTE_ALL_ACTIONS 里**没有** replace（rules.js 不在本次改动范围内），
        //     所以这里在本文件内放行它 —— 运行时白名单与 tool schema 的 enum 用**同一个数组**
        //     （否则会出现「schema 说没有、运行时却收」的错位）。
        if (!ROUTE_ALL_ACTIONS.includes(action) && action !== 'replace') {
            return failure(
                goalId,
                `action 只能是 ${[...ROUTE_ALL_ACTIONS, 'replace'].join(' / ')} —— 必须选一个`
                + '（目标还在进行中时：append / replace / queue / skip；目标已完成时还能 reopen / add）'
                + '（replace = 整段替换目标文字；旧目标原样留在账本里，可用 goal_query（what:"history"）查回）',
            );
        }
        // ★ skip 必须带理由 —— **在查路由之前就拒**：理由缺失是「这次调用本身不合法」，
        //   与「有没有待处理路由」无关。
        if (action === 'skip' && reason === '') {
            return failure(
                goalId,
                '跳过（skip）必须写一句理由：这次为什么不需要进目标。'
                + '理由会原样记进账本（可审计），空理由不算数 —— 这次没有写入任何记录，'
                + '待处理路由还在（可以补一句理由再调一次）。',
            );
        }
        // ★ 待处理路由（由 index.js 注入的会话态；工具层自己不知道它在哪）。
        // ★★ 2026-11-12（加固「有闸无出口」那一类故障）：**出口没接上**与**没有待处理路由**
        //   是两件事，必须分开说 —— 以前两者都说「没有待处理的路由」，
        //   接线一旦断（routeState 没注入 / pending 不成形），模型会被误导成
        //   「闸在说谎」，于是改去别处找路 → 真正的死锁。
        //   断线时要说清是**接线断了**（这是要修代码的），不是「没什么可路由的」。
        if (!routeState || typeof routeState.pending !== 'function') {
            return failure(
                goalId,
                '目标路由的**出口没接上**（这一层拿不到待处理路由的会话态）'
                + '—— 这不是「没有待处理的路由」，是接线断了。'
                + '这次没有写入任何记录；请把这句话原样报给用户（要查的是接线，不是路由）。',
            );
        }
        const pending = routeState.pending(goalId);
        if (!pending) {
            // ★★ t22：「没有待处理的路由」有两种情形，**必须说清是哪一种** ——
            //   ① 从没 arm 过（这一轮用户没发话 / 那句话已经处理过了）；
            //   ② 被系统**兜底结算**了（这句话已被按 queue 处理，原话在队列里）。
            //   以前两种都说同一句 → 模型在「闸拦了但出口说没路由」时**无处可去**（卡死）。
            const settled = typeof routeState?.settled === 'function' ? routeState.settled(goalId) : null;
            const because = settled !== null
                ? `这句话已被系统按 queue 兜底处理了（原因：${String(settled.why ?? '没处理')}）`
                    + '—— 用户的原话在队列里，一个字不丢；要去队列里看'
                : '这一轮用户没有发话，或那句话已经处理过了';
            return failure(
                goalId,
                action === 'append' || action === 'replace'
                    ? '目标只能在人类发话的那一轮修改：现在**没有待处理的路由**'
                        + `（${because}）—— 这次没有写入任何记录。`
                    : `现在**没有待处理的路由**（${because}）`
                        + '—— 不用路由，什么都没写。',
            );
        }
        if (action === 'append' && appendText === '') {
            return failure(
                goalId,
                'append 必须带 appendText：要追加到目标末尾的那段文字'
                + '（原有目标一个字都不改，只在末尾追加）。',
            );
        }
        // ★★ t31：replace 的必填参数（缺了就是这次调用本身不合法 —— 什么都不写）。
        if (action === 'replace' && replaceText === '') {
            return failure(
                goalId,
                'replace 必须带 replaceText：替换后的整段目标文字'
                + '（整段替换，不是追加；旧目标会原样留在账本里，可用 goal_query（what:"history"）查回）。',
            );
        }
        // ★★ t32：replace 的**字数上限**（硬校验）。
        //   ★ 位置要紧：**空值校验之后、任何 ledger.append 之前** —— 超限时账本一笔都不写
        //     （不许出现「目标没换掉、账本里却留下一条路由留痕」这种半截状态）。
        //   ★ 只判 replace 这一个动作：append / reopen / add / queue / skip 都不受限。
        //   ★ 字数按**码点**算（Array.from(...).length），不是 UTF-16 码元（.length）：
        //     一个 emoji 占 2 个码元但只算 1 个字 —— 用 .length 会把 100 字误判成 200 字。
        if (action === 'replace') {
            const charCount = Array.from(replaceText).length;
            if (charCount > REPLACE_MAX_CHARS) {
                return failure(
                    goalId,
                    `目标最多 ${REPLACE_MAX_CHARS} 字，你这次写了 ${charCount} 字。`
                    + `请把这句话压到 ${REPLACE_MAX_CHARS} 字以内；`
                    + '细节改写成里程碑（一条一个动作，30 字以内），别塞进目标。',
                );
            }
        }
        // ★★ t30：reopen / add 各自的必填参数（缺了就是这次调用本身不合法）。
        if (action === 'reopen' && reopenText === '') {
            return failure(
                goalId,
                'reopen 必须带 reopenText：写要重开的那条 —— 「第 N 条」（N 是里程碑清单里的序号）'
                + '或那条的标题原文（一个字都别改）。',
            );
        }
        if (action === 'add' && addText === '') {
            return failure(
                goalId,
                'add 必须带 addText：要新增的那条里程碑标题（一句话，写清楚要做什么）。',
            );
        }
        const at = now();
        const revision = await ledger.currentRevision(goalId);
        const quote = String(pending.quote ?? '').trim();
        const hint = String(pending.hint ?? '').trim();
        const near = String(pending.near ?? '').trim();
        const conf = Number(pending.conf ?? 0);

        // ① append / replace / reopen / add：先确认有契约（没有就别写路由记录 —— 那只是一次无效调用）。
        let current = null;
        if (action === 'append' || action === 'replace' || action === 'reopen' || action === 'add') {
            current = await ledger.read(goalId);
            if (!current) {
                return failure(goalId, action === 'append'
                    ? '这个会话还没有目标契约：先用 goal_lifecycle（action:"declare"）声明，再追加。'
                    : action === 'replace'
                        ? '这个会话还没有目标契约：先用 goal_lifecycle（action:"declare"）声明，再整段替换目标。'
                        : `这个会话还没有目标契约：先用 goal_lifecycle（action:"declare"）声明，再${action === 'reopen' ? '重开里程碑' : '新增里程碑'}。`);
            }
        }
        // ★★ task-20：**replace 的前置检查** —— 换目标之前，先给旧验收一个交代。
        //   ★ 要修的真 bug（用户 2026-11-24 拍板方案 A）：
        //     `replace` 只换目标陈述（objective），**不碰验收条目（acceptance）** ——
        //     换完目标后，旧目标的验收原样留着标「进行中」，账本里**没有任何一条记录说明它们怎么了**：
        //     目标和验收对不上，但没人知道。
        //     用户拍板的修法：**能自动判断的自动做，判断不了的才拦** ——
        //     旧验收**全勾完** → 自动写一条结案记录（kind='acceptance-closed'）再照常 replace；
        //     旧验收**没勾完** → **拒绝**这次 replace，并把三条出路说清楚。
        //   ★ 位置要紧：**读出 current 之后、任何 ledger.append 之前** ——
        //     不满足条件时账本**一笔都不写**（不许出现「目标没换掉、账本里却留了一条半截记录」）。
        //   ★ 只判 replace 这一个动作：append 只追加、不改验收，不该被这道闸拦
        //     （reopen / add / queue / skip 同理 —— 一个都不受影响）。
        if (action === 'replace') {
            // 读侧口径与 reduceAcceptanceState **同一把尺**：
            //   · 已结案的条目不算「进行中」（task-19 的结案层）；
            //   · 「做完」= 整条被勾上 **或** 它下面的里程碑全做完（与 done 的口径逐字一致）。
            const oldAcceptance = reduceAcceptanceState(await ledger.history(goalId), current.acceptance);
            const openItems = oldAcceptance.items.filter((one) => one.closed !== true);
            const pendingItems = openItems.filter((one) => !(one.checked
                || (one.milestones.length > 0 && one.milestones.every((m) => m.checked))));
            if (pendingItems.length > 0) {
                // ★ 拒绝：账本一笔都不写（这次调用到此为止，目标也没换）。
                return failure(
                    goalId,
                    `旧验收还有 ${pendingItems.length} 条没做完，换目标前得先给它们一个交代`
                    + ' —— 这次 replace 一笔都没写，目标也没换：\n'
                    + pendingItems.map((one, index) => `  ${index + 1}. ${one.title}`).join('\n')
                    + '\n三条出路（挑一条做掉，再重新调 replace）：\n'
                    + `① 先做完：用 goal_item（action:"accept"）把上面这 ${pendingItems.length} 条标完成`
                    + '（每条都要带能跑的证据命令），然后再 replace。\n'
                    + '② 明确废弃：用 goal_contract（action:"amend"）把上面这几条从验收里删掉或改写'
                    + '（这一步就是「废弃」的落地方式 —— 账本那次 amend 会记着旧验收是哪几条），然后再 replace。\n'
                    + '③ 目标没变、只是想加内容：用 append 而不是 replace'
                    + '（append 不改验收，不会被这道闸拦）。',
                );
            }
            // ★ 全做完（或旧验收本来就是空的）→ **自动结案**：把旧验收归档一条，
            //   账本里从此说得清「那几条旧验收怎么了」（是「已结案」，不是「已完成」）。
            //   ★ 旧验收为空 / 已全部结案 → 没什么可结，就**不写**结案记录
            //     （没东西可结还留一条空记录，比没有记录更坏）。
            const closedTitles = openItems
                .map((one) => String(one.title ?? '').trim())
                .filter((one) => one !== '');
            if (closedTitles.length > 0) {
                await ledger.append({
                    goalId,
                    revision,
                    at,
                    kind: 'acceptance-closed',
                    reason: '目标路由 replace：旧验收全做完，随旧目标结案归档',
                    by: 'model',
                    closed: { closedAcceptanceTitles: closedTitles, reason: 'goal-replaced', at },
                });
            }
        }
        // ★★ t30：reopen 的目标**先找出来**（找不到 / 那条还没做完 → 就别写路由记录 ——
        //   写一条「已重开」的假记录，账本会说假话）。
        let reopenTarget = null;
        if (action === 'reopen') {
            const acc = reduceAcceptanceState(await ledger.history(goalId), current.acceptance);
            const wanted = reopenText.replace(/^第\s*/, '').replace(/\s*条$/, '').trim();
            const ordinal = wanted.match(/^(\d+)$/);
            reopenTarget = ordinal
                ? (acc.items[Number(ordinal[1]) - 1] ?? null)
                : (acc.items.find((one) => String(one.title ?? '').trim() === reopenText) ?? null);
            if (reopenTarget === null) {
                return failure(
                    goalId,
                    `找不到要重开的那条（reopenText「${reopenText}」）—— 里程碑清单：\n`
                    + acc.items.map((one, index) => `  ${index + 1}. ${one.title}`).join('\n'),
                );
            }
            const alreadyDone = reopenTarget.checked === true
                || (reopenTarget.milestones.length > 0
                    && reopenTarget.milestones.every((one) => one.checked === true));
            if (!alreadyDone) {
                return failure(
                    goalId,
                    `第 ${reopenTarget.index} 条「${reopenTarget.title}」还没做完，不用重开 —— `
                    + '要是它是这次要做的事，用 add 新增一条。',
                );
            }
        }
        // ② 路由决定**一定**留痕（append / queue / skip 都记一条 kind='route'）：
        //   「跳过了哪句话 + 理由」必须可审计 —— 没有理由的跳过等于闸被绕过。
        await ledger.append({
            goalId,
            revision,
            at,
            kind: 'route',
            action,
            quote,
            ...(appendText === '' ? {} : { appendText }),
            // ★★ t30：两个新动作各自的参数也留痕（事后查得到「重开了哪条 / 新增了哪条」）。
            ...(reopenText === '' ? {} : { reopenText }),
            ...(addText === '' ? {} : { addText }),
            // ★★ t31：replace 的替换文字也留痕（事后查得到「当时换成了什么」）。
            ...(replaceText === '' ? {} : { replaceText }),
            hint,
            near,
            conf: Number.isFinite(conf) ? conf : 0,
            reason: reason === '' ? `目标路由：${action}` : `目标路由：${action} —— ${reason}`,
            by: 'model',
        });
        // ★★ R5：**队列条目的状态跟着三选一走**（append → noted；skip → dropped）。
        //   不做的话，三选一的结果与队列现状对不上（skip 之后那句话还以 open 留在队列里）
        //   —— 账本会说假话，比不拦更糟。
        //   ★ t31：replace 的队列状态跟 append 一样（noted）—— queue.js 的映射表里没有
        //     replace（queue.js 不在本次改动范围内），所以这里把**查状态用的动作**映射成
        //     append；**账本 reason 里记的仍是真实的动作**（replace），账本不说假话。
        const queueSettle = await settleQueueStatus(
            goalId,
            action,
            [quote, String(pending.userText ?? '').trim()],
            at,
            revision,
            action === 'replace' ? 'append' : action,
        );
        // ★★ task-4：这次**队列没结算**时，要把这件事**如实告诉模型**
        //   （否则模型以为那条待办已经销掉了 —— 模型看到的与账本对不上）。
        //   触发条件：按 id 没匹配上 + 相似度又不够（低于 `SIMILARITY_MIN`）→
        //   **不许**退回「最后一条 open」硬配（那是乱记一笔账）。
        const settleNote = String(queueSettle?.note ?? '') === ''
            ? ''
            : ` ⚠ 队列这次没有结算：${queueSettle.note}`;
        // ③ 动作本身的**效果**。
        if (action === 'append') {
            const before = String(current.objective ?? '');
            // ★★ **只追加**：原有文字一个字都不改（不许重写 —— 重写会让目标与里程碑错位）。
            const after = before === '' ? appendText : `${before}\n${appendText}`;
            const next = { ...current, objective: after };
            const amended = await ledger.append({
                goalId,
                revision: revision + 1,
                at,
                kind: 'amend',
                state: 'active',
                from: current,
                to: next,
                reason: `目标路由 append（只追加，原有目标一个字都没改）：${appendText}`,
                by: 'model',
            });
            // 快照同步更新：守卫下一眼就能看到追加后的目标（不等异步刷新）。
            notifyContractChanged(goalId, amended.to, amended);
            // ★ 清掉待处理路由（无论哪个动作，处理完都必须清 —— 否则下一轮还拦）。
            resolvePendingRoute(goalId, { action, reason, appendText, at });
            // ★★ 2026-11-14：append **也在改 objective**，所以必须像 goal_amend 一样联动原生目标。
            //   漏这一句的真机后果（用户 11-14 报障「原生目标同步不出来」）：整天都用 append
            //   往目标末尾加话，契约已经 revision 28，而 DSH 那条原生目标一直停在
            //   revision 9 / phase complete / 很久以前的旧目标 —— 两边的目标文本彻底分叉。
            //   ★ 与 goal_amend 同一口径：不传 agentId，靠 agentIdCandidates(exec) 从宿主上下文推。
            // ★★ 2026-12-01：改走 resyncNativeGoal —— 与 goal_amend / goal_lifecycle 用**同一个实现**
            //   算 status / note，并把「真的同步了」如实留痕（skipped 不留）。
            const phaseBeforeAppend = phaseOfEntries(await ledger.history(goalId));
            const appendResync = await resyncNativeGoal({
                action: 'goal_contract append',
                objective: amended.to.objective,
                exec,
                fallbackPhase: phaseBeforeAppend,
            });
            const nativeNote = appendResync.note;
            if (appendResync.record) {
                try {
                    await ledger.append({
                        goalId,
                        revision: amended.revision,
                        at,
                        kind: 'native-resync',
                        from: appendResync.from,
                        to: appendResync.to,
                        reason: appendResync.reason,
                        by: 'model',
                    });
                } catch (error) {
                    // ★ 留痕失败**不许**把这次路由搞挂（看板已经写好了，原生目标也同步过了）。
                    logger?.warn?.(`[dsh-goal-contract] native-resync 留痕失败（不影响本次操作）: ${error?.message ?? error}`);
                }
            }
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'route',
                action,
                revision: amended.revision,
                message: `已并入目标（append）：目标末尾追加了「${appendText}」（原有目标一个字都没改）。`
                    + `目标现在是 revision ${amended.revision}。`
                    + (reason === '' ? '' : `理由：${reason}`)
                    + (nativeNote ? `（${nativeNote}）` : '')
                    + settleNote,
            };
        }
        // ★★ t31：**replace** —— 把目标**整段换成** replaceText（不是追加一段）。
        //   ★ 旧目标一个字都不丢：它原样留在下面这条 amend 的 `from` 里（账本 append-only），
        //     随时可用 goal_query（what:"history"）查回来 —— 「换目标」不等于「抹掉历史」。
        //   ★ 与 append 的区别只有一个字：**整段替换**（`next.objective` 就是 replaceText 本身）。
        if (action === 'replace') {
            const before = String(current.objective ?? '');
            const next = { ...current, objective: replaceText };
            const amended = await ledger.append({
                goalId,
                revision: revision + 1,
                at,
                kind: 'amend',
                state: 'active',
                from: current,
                to: next,
                reason: '目标路由 replace（整段替换，旧目标保留在本条 from 里）：' + replaceText,
                by: 'model',
            });
            // 快照同步更新：守卫下一眼就能看到替换后的目标（不等异步刷新）。
            notifyContractChanged(goalId, amended.to, amended);
            // ★ 清掉待处理路由（处理完必须清 —— 否则下一轮还拦）。
            resolvePendingRoute(goalId, { action, reason, replaceText, at });
            // ★★ replace 也在改 objective → 同样要联动原生目标（否则两边目标文本分叉）。
            // ★★ 2026-12-01：改走 resyncNativeGoal —— 与 goal_amend / goal_lifecycle 用**同一个实现**
            //   算 status / note，并把「真的同步了」如实留痕（skipped 不留）。
            const phaseBeforeReplace = phaseOfEntries(await ledger.history(goalId));
            const replaceResync = await resyncNativeGoal({
                action: 'goal_contract replace',
                objective: amended.to.objective,
                exec,
                fallbackPhase: phaseBeforeReplace,
            });
            const nativeNote = replaceResync.note;
            if (replaceResync.record) {
                try {
                    await ledger.append({
                        goalId,
                        revision: amended.revision,
                        at,
                        kind: 'native-resync',
                        from: replaceResync.from,
                        to: replaceResync.to,
                        reason: replaceResync.reason,
                        by: 'model',
                    });
                } catch (error) {
                    // ★ 留痕失败**不许**把这次路由搞挂（看板已经写好了，原生目标也同步过了）。
                    logger?.warn?.(`[dsh-goal-contract] native-resync 留痕失败（不影响本次操作）: ${error?.message ?? error}`);
                }
            }
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'route',
                action,
                revision: amended.revision,
                message: `已整段替换目标（replace）：目标现在是「${replaceText}」（**整段替换**，不是追加 —— 原来的目标文字已经不在目标里了）。`
                    + `目标现在是 revision ${amended.revision}。`
                    + `旧目标没有丢：它原样留在账本这一条 amend 的 from 里，可用 goal_query（what:"history"）查回。`
                    + (reason === '' ? '' : `理由：${reason}`)
                    + (nativeNote ? `（${nativeNote}）` : '')
                    + settleNote,
            };
        }
        // ★★ t30：**reopen** —— 把某条已做完的里程碑拉回「没做完」，目标回到「进行中」。
        //   ★ 「重开」= **撤销那条的勾选**（条目 + 它下面的验收点都要撤）——
        //     只撤条目的话，「里程碑全做完」那条口径仍然算它做完（白撤）。
        if (action === 'reopen') {
            const zeroIndex = reopenTarget.index - 1;
            const why = reason === '' ? '（没写理由）' : reason;
            await ledger.append({
                goalId,
                revision,
                at,
                kind: 'accept',
                from: current,
                to: current,
                reason: `重开里程碑：第 ${reopenTarget.index} 条「${reopenTarget.title}」拉回没做完 —— ${why}`,
                by: 'model',
                accept: { index: zeroIndex, checked: false, text: reopenTarget.title, evidence: '', exitCode: -1 },
            });
            for (const one of reopenTarget.milestones) {
                await ledger.append({
                    goalId,
                    revision,
                    at,
                    kind: 'accept',
                    from: current,
                    to: current,
                    reason: `重开里程碑：第 ${reopenTarget.index} 条「${reopenTarget.title}」的验收点「${one.title}」拉回没做完 —— ${why}`,
                    by: 'model',
                    accept: {
                        index: zeroIndex,
                        checked: false,
                        text: reopenTarget.title,
                        milestone: one.id,
                        milestoneText: one.title,
                        evidence: '',
                        exitCode: -1,
                    },
                });
            }
            // ★ 目标从「已完成」拉回「进行中」（目标那句话一个字都不改）。
            const phaseBefore = phaseOfEntries(await ledger.history(goalId));
            await recordPhaseChange({ goalId, before: phaseBefore, after: 'active', trigger: 'goal_contract reopen' });
            const amended = await ledger.append({
                goalId,
                revision: revision + 1,
                at,
                kind: 'amend',
                state: 'active',
                from: current,
                to: current,
                reason: `目标路由 reopen：重开第 ${reopenTarget.index} 条「${reopenTarget.title}」`
                    + '（目标回到进行中，目标那句话一个字都没改）',
                by: 'model',
            });
            notifyContractChanged(goalId, amended.to, amended);
            resolvePendingRoute(goalId, { action, reason, reopenText, at });
            // ★★ task-17：目标从「已完成」拉回「进行中」→ **DSH 原生目标也得跟着拉回来**，
            //   否则看板显示「进行中」而原生目标横幅还停在「已完成」，自动续轮不会自己继续。
            //   ★ 原生目标已完成时它走的是 **create**（重建一个），不是 resume —— 照常调 syncNativeGoal 就行。
            //   ★ 原生目标本来就不是 complete 时也照常跑（幂等），不加条件跳过。
            const resync = await resyncNativeGoal({
                action: 'goal_contract reopen',
                objective: amended.to.objective,
                exec,
                fallbackPhase: phaseBefore,
            });
            const nativeNote = resync.note;
            // 账本留痕：原生目标重同步（**成功与降级都记一条** —— 失败必须写，不许装作成功）。
            if (resync.record) {
                try {
                    await ledger.append({
                        goalId,
                        revision: amended.revision,
                        at,
                        kind: 'native-resync',
                        from: resync.from,
                        to: resync.to,
                        reason: resync.reason,
                        by: 'model',
                    });
                } catch (error) {
                    // ★ 留痕失败**不许**把这次路由搞挂（看板已经写好了，原生目标也同步过了）。
                    logger?.warn?.(`[dsh-goal-contract] native-resync 留痕失败（不影响本次操作）: ${error?.message ?? error}`);
                }
            }
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'route',
                action,
                revision: amended.revision,
                message: `已重开第 ${reopenTarget.index} 条「${reopenTarget.title}」：它回到「没做完」，`
                    + '目标也回到「进行中」（目标那句话一个字都没改）。'
                    + (reason === '' ? '' : `理由：${reason}`)
                    + (nativeNote ? `（${nativeNote}）` : '')
                    + settleNote,
            };
        }
        // ★★ t30：**add** —— 新增一条里程碑（加到里程碑清单末尾），目标回到「进行中」。
        if (action === 'add') {
            const list = Array.isArray(current.acceptance) ? current.acceptance : [];
            const items = list.map((one) => (typeof one === 'string'
                ? { title: one, milestones: [] }
                : {
                    // ★ 2026-11-26（施工单②）：**不许用 `String()` 把 title 兜底成文本** ——
                    //   title 本来就该是字符串；对象不许变成 "[object Object]"。
                    title: plainText(one?.title),
                    milestones: Array.isArray(one?.milestones) ? one.milestones : [],
                }));
            const next = { ...current, acceptance: [...items, { title: addText, milestones: [] }] };
            const phaseBefore = phaseOfEntries(await ledger.history(goalId));
            await recordPhaseChange({ goalId, before: phaseBefore, after: 'active', trigger: 'goal_contract add' });
            const amended = await ledger.append({
                goalId,
                revision: revision + 1,
                at,
                kind: 'amend',
                state: 'active',
                from: current,
                to: next,
                reason: `目标路由 add：新增一条里程碑「${addText}」`
                    + '（目标回到进行中，原有目标一个字都没改）',
                by: 'model',
            });
            notifyContractChanged(goalId, amended.to, amended);
            resolvePendingRoute(goalId, { action, reason, addText, at });
            // ★★ task-17：新增里程碑 → 目标回到「进行中」→ **DSH 原生目标也得跟着拉回来**，
            //   否则看板显示「进行中」而原生目标横幅还停在「已完成」，自动续轮不会自己继续。
            //   ★ 原生目标已完成时它走的是 **create**（重建一个），不是 resume —— 照常调 syncNativeGoal 就行。
            //   ★ 原生目标本来就不是 complete 时也照常跑（幂等），不加条件跳过。
            const resync = await resyncNativeGoal({
                action: 'goal_contract add',
                objective: amended.to.objective,
                exec,
                fallbackPhase: phaseBefore,
            });
            const nativeNote = resync.note;
            // 账本留痕：原生目标重同步（**成功与降级都记一条** —— 失败必须写，不许装作成功）。
            if (resync.record) {
                try {
                    await ledger.append({
                        goalId,
                        revision: amended.revision,
                        at,
                        kind: 'native-resync',
                        from: resync.from,
                        to: resync.to,
                        reason: resync.reason,
                        by: 'model',
                    });
                } catch (error) {
                    // ★ 留痕失败**不许**把这次路由搞挂（看板已经写好了，原生目标也同步过了）。
                    logger?.warn?.(`[dsh-goal-contract] native-resync 留痕失败（不影响本次操作）: ${error?.message ?? error}`);
                }
            }
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'route',
                action,
                revision: amended.revision,
                message: `已新增一条里程碑「${addText}」，目标回到「进行中」（原有目标一个字都没改）。`
                    + (reason === '' ? '' : `理由：${reason}`)
                    + (nativeNote ? `（${nativeNote}）` : '')
                    + settleNote,
            };
        }
        if (action === 'queue') {
            // ★ quote || hint 之后**再回落到用户原话**（pending.userText）：
            //   抽取不可用 / 原话没接地时，quote 与 hint 都可能是空的 ——
            //   那时队列条目就**写不出来**（用户的原话彻底消失）。
            //   回落值**同时写进 quote 字段**（队列里留的必须是用户自己说的那句）。
            const fallback = quote || hint || String(pending.userText ?? '').trim();
            const entry = normalizeQueueEntry({
                // ★ id 只由**想法文本**决定（与 t84 自动路由同一口径）——
                //   同一句话不会在队列里出现两条。
                id: makeQueueId(fallback),
                text: fallback,
                quote: fallback,
                hint,
                near,
                conf: Number.isFinite(conf) ? conf : 0,
                status: 'open',
                source: 'route',
                at,
            });
            if (entry !== null) {
                await ledger.append({
                    goalId,
                    revision,
                    at,
                    kind: 'queue',
                    queue: entry,
                    reason: reason === '' ? '目标路由 queue（模型没写理由）' : `目标路由 queue：${reason}`,
                    by: 'model',
                });
            }
            resolvePendingRoute(goalId, { action, reason, appendText, at });
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'route',
                action,
                message: '已记入未完结事项（新想法）：目标一个字都没改，这句话先攒着，'
                    + '主目标完成后逐项裁决（能并入里程碑的并入，不能的再建新目标）。'
                    + (reason === '' ? '' : `理由：${reason}`)
                    + settleNote,
            };
        }
        // skip：路由记录本身就是全部留痕（跳过了哪句话 + 理由）。
        resolvePendingRoute(goalId, { action, reason, appendText, at });
        return {
            ok: true,
            status: 'ok',
            goalId,
            kind: 'route',
            action,
            message: '已跳过（skip）：目标一个字都没改，这句话不进目标。理由已记进账本。'
                + (reason === '' ? '' : `理由：${reason}`)
                + settleNote,
        };
    };

    /**
     * 清掉待处理路由（三个动作处理完都要调 —— 不清就会一直拦）。
     *
     * @param {string} goalId 会话 id。
     * @param {any} decision 这次的决定（只留痕，不参与判定）。
     * @returns {void}
     */
    const resolvePendingRoute = (goalId, decision) => {
        if (typeof routeState?.drop !== 'function') return;
        try {
            routeState.drop(goalId, decision);
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 清待处理路由失败（闸可能还会拦一次）: ${error?.message ?? error}`);
        }
    };

    /**
     * ★★ R5：三选一之后，**队列条目的状态跟着走**。
     *
     * ★ 为什么必须有：路由闸让模型三选一，但**队列的现状没跟着走** ——
     *   `skip` 之后那句话还以 `open` 留在队列里（用户回看队列时它还在那儿）；
     *   `append` 之后它已经并进目标了，却还挂在队列里当一条待办。
     *   **三选一的结果与队列现状对不上 = 账本会说假话**（比不拦更糟）。
     *   于是：append → `noted`（已并入目标）；skip → `dropped`（明确丢弃）；
     *   queue → `open`（继续留在队列里等下一个目标）。
     *
     * ★ 队列是 append-only 的：状态变化靠**再写一条同 id 的条目**体现，
     *   读侧按 id 取最后一条说了算（见 reduceQueueEntries）。
     *
     * @param {string} goalId 会话 id。
     * @param {string} action 路由动作。
     * @param {string[]} texts 可能对应这条队列条目的文本（模型 quote + 用户原话）。
     * @param {number} at 时刻。
     * @param {number} revision 当前修订号。
     * @param {string} [statusAction] 查状态用的动作（默认 = action）。
     *   ★ t31：replace 的队列状态与 append 一样（noted），但 queue.js 的映射表里
     *     没有 replace（queue.js 不在本次改动范围内）——所以由调用方把**查状态用的动作**
     *     映射成 append 传进来；**账本 reason 里记的仍是真实的动作**。
     * @returns {Promise<{ok: boolean, note: string}>}
     *   ok = 真的改到状态了；
     *   note = 给**模型**看的话（这次队列**没结算**时说明为什么 —— 空 = 无事要说）。
     */
    const settleQueueStatus = async (goalId, action, texts, at, revision, statusAction = action) => {
        const status = queueStatusAfterRoute(statusAction);
        // `queue` 的目标状态就是 open —— 什么都不用做（它本来就开着）。
        if (status === 'open') return { ok: false, note: '' };
        // ★ 状态值只许用白名单（QUEUE_STATUSES）：白名单外的一律丢弃，不写进账本。
        if (!QUEUE_STATUSES.includes(status)) {
            logger?.warn?.(
                '[dsh-goal-contract] 队列状态迁移跳过：目标状态不在白名单内'
                + `（goalId=${goalId} 动作=${statusAction}）`,
            );
            return { ok: false, note: '' };
        }
        try {
            const history = await ledger.history(goalId, 500);
            const entries = reduceAllQueueEntries(history);
            const textList = (Array.isArray(texts) ? texts : [])
                .map((one) => String(one ?? '').trim())
                .filter((one) => one !== '');
            const ids = new Set(textList.map((one) => makeQueueId(one)));
            // ★★ texts 全空 = 这次路由**没有任何可对账的引文** → 不许去动队列里别人的待办。
            //   （早退放在兜底**之前**：不然一次没引文的路由会把最近一条 open 直接销掉 ——
            //     作用面被放大，账本会说假话。）
            //   这不是失败，是「无事可做」，但要让日志能看出来，别静默。
            if (ids.size === 0) {
                logger?.warn?.(
                    `[dsh-goal-contract] settleQueueStatus 跳过：texts 全空（goalId=${goalId}, 目标状态=${status}）`,
                );
                return { ok: false, note: '' };
            }
            // ★ 失败时要说清「本来想改哪一条」：摘要截到 60 字内。
            const summary = textList.join(' / ').slice(0, 60);
            // ★★ 真失败时的唯一出口：warn 说清是哪一次、哪条、为什么，账本也留一条
            //   （append-only：只追加，不改历史条目）。
            // ★ task-4：多带一个 `note` —— 给**模型**看的话（「这次结算没落地」）。
            //   空 = 老行为（只有日志与账本留痕）；非空 = 必须如实告诉模型。
            const recordFailure = async (why, closest, note = '') => {
                logger?.warn?.(
                    `[dsh-goal-contract] 队列状态迁移失败：${why}`
                    + `（goalId=${goalId} status=${status} 候选=${entries.length} texts="${summary}"）`,
                );
                await ledger.append({
                    goalId,
                    revision,
                    at,
                    kind: 'queue',
                    queue: closest ?? null,
                    reason: `兜底也失败：${why}`
                        + `（goalId=${goalId} status=${status} 候选=${entries.length} texts="${summary}"）`,
                    by: 'model',
                });
                return { ok: false, note };
            };
            // ① 先按 id 找（老逻辑一个字没动：id 只由文字决定，文字对得上就是它）。
            let target = entries.find((entry) => ids.has(String(entry?.id ?? ''))) ?? null;
            // ② ★★ 兜底：按 id 找不到（模型 quote 与当初记进队列的原话不完全一致）时，
            //   按**文字相似度**挑最像的那一条（task-22）。
            //   ★ 为什么不再「无条件取最后一条」：多条待办同时挂着时会关错 ——
            //     用户看到的是「关掉的不是我说过的那件事」。
            // ★★ task-4：**配不上（分数低于 `SIMILARITY_MIN`）→ 绝不退回「最后一条
            //   open」硬配**。低相似度硬配 = 乱记一笔账（比不结算坏得多）。
            //   现在如实说「没配上」，由调用方告诉模型「这次结算没落地」。
            let byFallback = false;
            let fallbackNote = '';
            // ★★ task-4：配不上时的说明（空 = 配上了 / 与本次结算无关）。
            let unmatchedNote = '';
            if (!target) {
                const openEntries = reduceQueueEntries(history);
                if (openEntries.length > 0) {
                    const picked = pickMostSimilarQueueEntry(openEntries, textList);
                    if (picked) {
                        const chosen = picked.entry;
                        const score = picked.score;
                        const label = String(chosen?.quote || chosen?.text || '').slice(0, 30);
                        target = chosen;
                        byFallback = true;
                        // ★ reason 里必须看得出「选的是哪条、像多少、比了几条」——
                        //   万一还是挑错了，账本能还原当时的判断依据。
                        fallbackNote = ' —— ★ 按 id 没匹配上，'
                            + '按文字相似度挑最像的一条兜底结算'
                            + `（选中「${label}」 相似度=${score.toFixed(3)} 候选=${openEntries.length} 条）`;
                    } else {
                        // ★★ task-4：一条都配不上 → **不结算**（不许退回最后一条硬配）。
                        unmatchedNote = `按 id 没匹配上，且没有一条未完结条目像到阈值 ${SIMILARITY_MIN} 以上`
                            + `（候选 ${openEntries.length} 条）→ 这次没有结算任何条目`
                            + '（低相似度硬配等于乱记一笔账，比不结算更糟）';
                    }
                }
            }
            // ③ 一条 open 都没有 / 都配不上 → 真失败（不许静默：账本要留痕）。
            if (!target) {
                return await recordFailure(
                    unmatchedNote !== ''
                        ? unmatchedNote
                        : '没有可结算的队列条目（按 id 没匹配上，也没有 open 的条目可兜底）',
                    entries.length > 0 ? entries[entries.length - 1] : null,
                    unmatchedNote,
                );
            }
            // ④ 目标状态已经是它了 → 什么都不用改（不是失败）。
            if (String(target.status ?? '') === status) return { ok: false, note: '' };
            const updated = updateQueueEntry(entries, target.id, { status });
            const payload = updated.find((entry) => String(entry?.id ?? '') === String(target.id ?? ''));
            if (!payload) {
                return await recordFailure(
                    '找到条目但改不出新状态（updateQueueEntry 没给出改后的条目）',
                    target,
                );
            }
            await ledger.append({
                goalId,
                revision,
                at,
                kind: 'queue',
                queue: payload,
                reason: `目标路由 ${action}：队列条目状态改为 ${status}`
                    + `（${String(target.quote ?? target.text ?? '')}）`
                    + (byFallback ? fallbackNote : ''),
                by: 'model',
            });
            return { ok: true, note: '' };
        } catch (error) {
            // ★ 队列状态迁移失败**不许让整个路由失败**（路由本身已经记完账了）。
            //   ★ 这里**不**再 append 账本：catch 抓的很可能就是账本写失败，
            //     再写一次会递归失败 —— 只把 warn 说全（哪次、什么状态、什么原因）。
            logger?.warn?.(
                `[dsh-goal-contract] 队列状态迁移失败（不影响本次路由）: goalId=${goalId} 目标状态=${status} 原因=${error?.message ?? error}`,
            );
            return { ok: false, note: '' };
        }
    };

    /**
     * ★★ task-23：**直接销账**的独立入口（不必绕道 goal_route）。
     *
     * ★ 为什么要有：销账原本只有 goal_route 一个入口 ——
     *   模型觉得某件事处理完了、直接干活忘了路由，那条待办就**永远 open**
     *   （这正是用户报的「旧事重提」的深层原因之一）。
     *   这里多开一个口：模型能直接把某条待办销成 done / dropped。
     *
     * ★★ 为什么**不抽 settleQueueStatus 出来共用**（本单最关键的取舍）：
     *   settleQueueStatus 的依赖**全在模块级**（queue.js 的纯函数 + deps 里的
     *   ledger / logger），抽出来技术上不难。但它与本工具的语义有**三处不一样**：
     *     ① 目标状态：它是**由路由动作推导**的（queueStatusAfterRoute），
     *        本工具由调用方**直接给** done / dropped；
     *     ② 匹配不上时：它**必须兜底结账**（全都不像就退回最后一条 open）——
     *        那正是「关错」的风险；本工具**必须明确失败**并列出当前 open；
     *     ③ 失败时：它要往账本写一条失败留痕；本工具**账本一条都不许写**。
     *   合成一个函数就得让其中一边变错 → 所以**各自一份**，
     *   只共享 queue.js 的**纯函数**（同一套读侧 / 同一套改状态 / 同一个相似度挑选）。
     *
     * ★ 账本写法和 goal_route 内部**完全一致**：kind='queue' + 改后的整条条目 +
     *   reason 里留痕（谁销的 / 为什么）—— 读侧按 id 取最后一条说了算。
     */
    const handleSettleQueue = async (args = {}, exec = {}) => {
        // ★ 与 goal_route 同一个取法（rules.js 的 sessionIdFrom）：
        //   取不到会话 id 就**明确失败**（绝不猜一个 id 写进别人的账本）。
        const goalId = sessionIdFrom(exec);
        if (!goalId) {
            return failure(goalId, '取不到会话 id —— 不许把销账写进别人的账本，本次没有写入账本。');
        }
        const unknown = Object.keys(args ?? {})
            .filter((key) => !QUEUE_SETTLE_ALLOWED_KEYS.includes(key));
        if (unknown.length > 0) {
            return failure(
                goalId,
                `goal_todo 不接受这些字段：${unknown.join('、')}`
                + `（只接受 ${QUEUE_SETTLE_ALLOWED_KEYS.join(' / ')}）—— 本次没有写入账本。`,
            );
        }
        const wantedId = String(args?.id ?? '').trim();
        const wantedText = String(args?.text ?? '').trim();
        const status = String(args?.status ?? '').trim();
        const reason = String(args?.reason ?? '').trim();
        if (!QUEUE_SETTLE_STATUSES.includes(status)) {
            return failure(
                goalId,
                `goal_todo 的 status 只许是 ${QUEUE_SETTLE_STATUSES.join(' / ')}`
                + `（收到「${status}」）—— 本次没有写入账本。`,
            );
        }
        if (reason === '') {
            return failure(
                goalId,
                'goal_todo 必须写 reason（为什么销这一条）—— 没有理由的销账说不清，'
                + '本次没有写入账本。',
            );
        }
        if (wantedId === '' && wantedText === '') {
            return failure(
                goalId,
                'goal_todo 要销哪条？给 id（精确指定）或 text（按文字挑最像的一条）'
                + '—— 本次没有写入账本。',
            );
        }
        try {
            const history = await ledger.history(goalId, 500);
            const allEntries = reduceAllQueueEntries(history);
            const openEntries = reduceQueueEntries(history);
            // 当前还开着哪些（挑不中时要能据此改口 / 改用 id 精确指定）。
            // ★★ task-12：每项多带两个字段 ——
            //   id：失败信息里**点名**它（模型照抄 id 再销一次就能销掉）；
            //   length：条目全文的字数 —— 文字被截断时告诉调用方「这条一共多少字」，
            //     免得它把截断后的残句当成整条去改口。
            const openList = openEntries.map((entry) => {
                const full = String(entry?.quote || entry?.text || '');
                return {
                    id: String(entry?.id ?? ''),
                    text: full.slice(0, 30),
                    length: full.length,
                };
            });
            let target = null;
            let matchedBy = 'id';
            let similarity = null;
            if (wantedId !== '') {
                // ① 按 id 精确找（在**全部**条目里找 —— noted 的条目也能被销成 dropped）。
                //   ★ 找不到就**明确失败**：绝不退回「按文字猜一条」——
                //     调用方点名要销哪条，销错一条比不销更糟。
                target = allEntries.find((entry) => String(entry?.id ?? '') === wantedId) ?? null;
                if (!target) {
                    return failure(
                        goalId,
                        `队列里没有 id=${wantedId} 的条目 —— 本次没有写入账本。`
                        + `当前有 ${openEntries.length} 条未完结：`
                        + (
                            openList.length === 0
                                ? '（没有）'
                                : openList.map((one) => `〔${one.id}〕「${one.text}${one.text.length < one.length ? `…（共 ${one.length} 字）` : ''}」`).join('、')
                        ),
                        { openCount: openEntries.length, open: openList },
                    );
                }
            } else {
                // ② 按文字挑最像的一条（task-22 的**同一个**函数 → 口径完全一致）。
                //   ★ 挑不中（相似度低于 `SIMILARITY_MIN`）→ **明确失败**，不许退回「最后一条 open」：
                //     兜底结账是 goal_route 的口径（那里宁可不结账也不让队列永远 open）；
                //     本工具是「人/模型点名销一条」—— 猜错一条就是销错一条。
                //   ★ task-4：失败信息里要带上**阈值**，让调用方知道差多少、
                //     也能自己判断是「改口」还是「按 id 精确指定」。
                matchedBy = 'text';
                // ★★ task-12：**前缀直接命中**（排在相似度分数**之前**）。
                //   为什么要有：调用方给的常常是条目原文的**前几十字**（模型照抄时
                //   自己截了一段），而 textSimilarity 是 Dice 系数 —— 条目 130 字、
                //   只给 30 字时分数被长尾稀释到阈值以下 → **明明是同一条却挑不中**，
                //   模型只好反复改口（改到最后常常销错一条）。
                //   ★ 前缀命中比「像」**更严**：不是相似，是「开头就是它」。
                //   ★ 长度门槛（去空白后 ≥ 10 字）：太短的前缀（「修一下」这种）是
                //     公共词，拿它开头匹配会乱销账 —— 宁可挑不中，不乱销。
                const prefixNeedle = String(wantedText ?? '').replace(/\s+/gu, '');
                const prefixHit = prefixNeedle.length >= 10
                    ? openEntries.find((entry) => {
                        const one = String(entry?.text ?? '');
                        if (one === '') return false;
                        if (one.startsWith(wantedText)) return true;
                        // ★ 与 textSimilarity 同一口径（它也去空白再比）：空白差异不算差异。
                        return one.replace(/\s+/gu, '').startsWith(prefixNeedle);
                    })
                    : null;
                // ★ 前缀不命中时**原分数路径原样保留**（同一个 pickMostSimilarQueueEntry、
                //   同一个阈值、同一套失败文案）。
                const picked = prefixHit
                    ? { entry: prefixHit, score: 1 }
                    : pickMostSimilarQueueEntry(openEntries, [wantedText]);
                if (prefixHit) {
                    matchedBy = 'text-prefix';
                }
                if (!picked) {
                    return failure(
                        goalId,
                        `没有找到跟「${wantedText}」像的未完结条目`
                        + `（相似度阈值 ${SIMILARITY_MIN}：低于它的都不算「像」）—— 本次没有写入账本。`
                        + `当前有 ${openEntries.length} 条未完结：`
                        + (
                            openList.length === 0
                                ? '（没有）'
                                : openList.map((one) => `〔${one.id}〕「${one.text}${one.text.length < one.length ? `…（共 ${one.length} 字）` : ''}」`).join('、')
                        )
                        + '。改口再试，或改用 id 精确指定。',
                        { openCount: openEntries.length, open: openList, minScore: SIMILARITY_MIN },
                    );
                }
                target = picked.entry;
                similarity = picked.score;
            }
            const targetId = String(target?.id ?? '');
            const targetText = String(target?.quote || target?.text || '');
            // ③ 已经是这个状态了 → 什么都不用改（不是失败，也不写账本）。
            if (String(target?.status ?? '') === status) {
                return {
                    ok: true,
                    status: 'ok',
                    goalId,
                    kind: 'queue',
                    settledId: targetId,
                    settledStatus: status,
                    settledText: targetText,
                    changed: false,
                    matchedBy,
                    ...(similarity === null ? {} : { similarity }),
                    openCount: openEntries.length,
                    open: openList,
                    message: `队列条目「${targetText}」已经是 ${status} 了，不用再销 —— 本次没有写入账本。`,
                };
            }
            // ④ 改状态 + 留痕（与 goal_route 内部**同一种写法**：append-only，再写一条同 id 的）。
            const updated = updateQueueEntry(allEntries, targetId, { status });
            const payload = updated.find((entry) => String(entry?.id ?? '') === targetId);
            if (!payload) {
                return failure(
                    goalId,
                    '找到条目但改不出新状态（updateQueueEntry 没给出改后的条目）—— 本次没有写入账本。',
                );
            }
            const at = now();
            const revision = await ledger.currentRevision(goalId);
            await ledger.append({
                goalId,
                revision,
                at,
                kind: 'queue',
                queue: payload,
                reason: `直接销账：队列条目状态改为 ${status}（${targetText}）—— ${reason}`,
                by: 'model',
            });
            const stillOpen = reduceQueueEntries(await ledger.history(goalId, 500));
            return {
                ok: true,
                status: 'ok',
                goalId,
                kind: 'queue',
                revision,
                settledId: targetId,
                settledStatus: status,
                settledText: targetText,
                changed: true,
                matchedBy,
                ...(similarity === null ? {} : { similarity }),
                openCount: stillOpen.length,
                open: stillOpen.map((entry) => ({
                    id: String(entry?.id ?? ''),
                    text: String(entry?.quote || entry?.text || '').slice(0, 30),
                })),
                message: `队列条目「${targetText}」已销为 ${status}。`
                    + `这个会话还剩 ${stillOpen.length} 条未完结。`,
            };
        } catch (error) {
            // ★ 失败不许写账本（写账本本身就是失败的原因之一，再写一次会递归失败）。
            logger?.warn?.(
                `[dsh-goal-contract] 直接销账失败（不影响其它工具）: goalId=${goalId} 原因=${error?.message ?? error}`,
            );
            return failure(
                goalId,
                `直接销账失败：${error?.message ?? error} —— 本次没有写入账本。`,
            );
        }
    };

    return [
        {
            // ★★★ task-A-1：`goal_ack` + `goal_contract_claim` 的**合并入口**。
            //   ★ 走哪条路由**有没有 repo** 决定（下面的 execute 一眼可见）：
            //     ① 给了 `repo` → 合并闸那条路（对账 + 看板 + 登记占用）；
            //     ② 没给 `repo` → 纯对账那条路（只记一次对账）。
            name: 'goal_claim',
            description: '★ 开工/派活前调用一次（一个入口，两条路）。'
                + '① **只记对账**：这次做的事在契约的 allow 范围里，不需要修订契约 —— 写清理由即可。'
                + '② **合并闸**（带上 repo + scope）：一次完成三件事 —— '
                + '记一次对账（本轮不再被对账闸拦）、返回当前占用看板（谁在改哪些文件）、'
                + '把「本会话要动的 repo + scope」登记进看板（干完由任务终结/会话结束自动清掉，不用手工清）。'
                + '★ 走哪条路由**有没有 repo** 决定：给了 repo 走 ②，没给走 ①。'
                + '★ 这条记录不会改变修订号。',
            parameters: strictObject({
                reason: { type: 'string', description: '为什么这次探索在允许范围内（会原样记进台账）。' },
                repo: { type: 'string', description: '可选：仓库根（绝对路径）或仓名 —— **给了就走合并闸那条路**。' },
                scope: { type: 'array', items: { type: 'string' }, description: '可选：本次要动的文件或目录列表（配合 repo 用）。' },
                note: { type: 'string', description: '可选：这次占用的一句话说明（只留痕，不参与判定）。' },
            }, ['reason']),
            output: GOAL_CLAIM_OUTPUT,
            // ★ 直接复用两个现成 handler，**不重写逻辑**：
            //   有 repo → 合并闸（对账 + 看板 + 登记占用）；没 repo → 纯对账。
            execute: async (input, ctx) => (input?.repo ? handleContractClaim(input, ctx) : handleAck(input, ctx)),
        },
        {
            // ★★★ task-A-2：`goal_status` + `goal_history` + `goal_debts` 合并成的
            //   **对外唯一查询入口**（`what` 选查什么）。
            //   ★ 老名字**仍留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
            //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
            name: 'goal_query',
            description: '查目标（**只读**：不改账本、不写任何状态，可以放心反复调）。'
                + '一个入口三种查法，用 what 选：'
                + '① status —— 目标做到哪一步：目标文字、验收条目清单（每条带它自己的里程碑清单）、完成条数 / 总条数与百分比；'
                + '② history —— 契约台账：按时间正序返回每一条记录（修订号、类型、理由、变更前后），外加当前契约与验收勾选态；'
                + '③ debts —— 欠账清单：可按类型 / 状态 / 会话过滤，每条带 anchor（检索线索：关键词 + 时间窗）。'
                + '★ 没有目标契约时如实说「还没有契约」，不报错。',
            parameters: strictObject({
                what: {
                    type: 'string',
                    enum: ['status', 'history', 'debts'],
                    description: '查什么：status（做到哪一步）/ history（契约台账）/ debts（欠账清单）。',
                },
                limit: { type: 'integer', description: '只看最近 N 条（history / debts 用；不给就返回全部）。' },
                kind: { type: 'string', enum: [...DEBT_KINDS], description: '只看某一类欠账（仅 debts；不传就是全部）。' },
                status: { type: 'string', enum: [...DEBTS_QUERY_STATUSES], description: '只看某个欠账状态（仅 debts；不传就是全部）。' },
                sessionId: { type: 'string', description: '查哪场会话（status / debts 用；不传 = 本会话）。' },
            }, ['what']),
            output: GOAL_QUERY_OUTPUT,
            // ★ 直接复用三个现成 handler，**不重写逻辑**：
            //   status → handleStatus；history → handleHistory；debts → handleDebtsQuery。
            execute: async (input, ctx) => {
                const what = String(input?.what ?? '').trim();
                if (what === 'status') return handleStatus(input, ctx);
                if (what === 'history') return handleHistory(input, ctx);
                if (what === 'debts') return handleDebtsQuery(input, ctx);
                // ★ `what` 不认识 → 如实说清三个合法值，**不抛异常**（抛出去整次调用就崩了）。
                return failure(goalIdOf(ctx), `goal_query 的 what 只能是 status / history / debts（收到：${what === '' ? '(空)' : what}）`);
            },
        },
        {
            // ★★★ task-A-3：`goal_owe` + `goal_settle` + `goal_settle_queue` 合并成的
            //   **对外唯一待办入口**（`action` 选做哪一件）。
            //   ★ 老名字**仍留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
            //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
            name: 'goal_todo',
            description: '★ 待办三件事，一个入口（用 action 选做哪一件）。'
                + '① **owe** —— 记一条「欠账」：说过要做还没做的事。'
                // ★★★ T116（第二层：模型自己申报用户承诺）——
                //   把「什么时候用它」的**触发判据**写进工具说明：模型已经想起这个工具时才会读到这里，
                //   判据的**长规格**（正例 / 反例 / 字段怎么填）在 type 参数说明里（那是同一个工具定义，
                //   模型填参数时一定会读到；工具 description 有 700 码点硬上限，放不下长规格）。
                //   ★ 四种类型的清单与中文名原来重复写在这里，现在移到 type 参数说明里（枚举就在旁边）
                //     —— 腾出来的位置放触发判据。信息一条没少。
                + '★ 用户说「以后要做、现在还没做」的事 → type:"promise"；判据、正例、反例见 type 参数。'
                + '★ 证据必填：写清这条欠账在哪里能核对（路径 / 命令 / 链接），没证据就不记。'
                + '② **settle** —— 处理一条欠账：how=done（清掉了）/ doing（在做了）/ reopen（撤销清账）/ waive（豁免）。'
                + '临时文件类的欠账，how=done 时会**核对那个路径是不是已经不在了** —— 还在就不许说清掉了。'
                + '③ **settleQueue** —— **直接销掉**一条未完结事项（不必绕道 goal_contract）：'
                + '销成 done（做完了）或 dropped（不做了）。'
                + '★★ **用户说「忽略这句 / 这条发错了 / 那条不用管了」→ 立刻 settleQueue + dropped**，'
                + 'reason 写用户原话（不做也要留痕，否则下次还被捡起来重做）。'
                + '只是改口、仍然要做 → 用 goal_contract 改验收，不是 dropped。'
                + '★ 每次调用只认 action 指定的那一路字段，多写一个就当没看见 → 明确失败，本次没有写入账本。'
                + '★ 欠账 id 从 action="owe" 的返回值里拿（记完会返回这条欠账的 id）。'
                + '★ **查**待办用 goal_query（what="debts"）—— 那是只读的，本工具是写账本的。',
            parameters: strictObject({
                action: {
                    type: 'string',
                    enum: [...GOAL_TODO_ACTIONS],
                    description: '做哪一件：owe（记一笔欠账）/ settle（销一笔欠账）/ settleQueue（销一条待办）。'
                        // ★★★ T116：用户话里「以后要做、现在还没做」的事 → owe + type:"promise"。
                        + '★ 用户话里「以后要做、现在还没做」的事 → 选 owe + type:"promise"。',
                },
                // —— action="owe" 用 ——
                type: {
                    type: 'string',
                    enum: [...DEBT_KINDS],
                    // ★★★ T116（第二层：模型自己申报用户承诺）——
                    //   这里放**执行细节**（判据 / 正例 / 反例 / 怎么填），因为工具 description 有
                    //   700 码点硬上限（test/lane-evidence-template.test.mjs ④ 守着），
                    //   而参数说明没有上限 —— 模型填参数时一定会读到它。
                    //   ★ 写文案的手法按 docs/model-guidance-first.md 第 2 节六条：
                    //     原则 → 后果 → 白/黑名单成对 → 排序 → 正反例 → 判据细到可执行。
                    //   ★ 不写威胁句式（§14：引导不写拒绝规则）。
                    description: '欠账类型（承诺 / 欠交付 / 尾巴 / 临时文件）—— 仅 action="owe"。'
                        + '★ **promise（承诺）= 用户说过「以后要做、现在还没做」的事** —— 规则层抓不到的也照样记：'
                        + '① 直说（「那个导出功能我回头补上」）；'
                        + '② 委婉（「这个先放着，回头再说」）；'
                        + '③ 比喻（「那摊事还欠着呢」）；'
                        + '④ 跨句（前半句「等这版上线了」、后半句「再把 X 收尾」）；'
                        + "⑤ 英文口语（“let's ship the docs later”“I'll circle back on the review”）。"
                        + '★ **不算承诺**（记了就是噪音）：用户在讲现状（「这个按钮是灰色的」）、'
                        + '让你现在做（「帮我把这段改了」）、你自己对用户说的话、已经做完的事。'
                        + '★ **判据细到可执行**：一句话里**同时**有「一件还没做的事」+'
                        + '「用户表示以后 / 回头 / 下次 / 先放着要做」才算；'
                        + '只满足前一条 = 现状，只满足后一条 = 空话。'
                        + '★ **冲突时先记承诺、再干现在的活**（承诺最容易在干活时被冲掉）。'
                        + '★ 正例：用户「那个导出功能我回头补上」→ owe/promise，'
                        + 'content「把导出功能的 CSV 支持补上」，evidence「原话：「那个导出功能我回头补上」」。'
                        + '★ 反例：用户「这个按钮是灰色的」→ 不是承诺，不记。',
                },
                content: {
                    type: 'string',
                    description: '欠的是什么（一句话，进台账给面板显示）—— 仅 action="owe"。'
                        // ★★★ T116：字段怎么填 —— 写「要做什么」，别把用户整句话照抄。
                        + '写「要做什么」，别把用户整句话照抄（例：「把导出功能的 CSV 支持补上」）。',
                },
                evidence: {
                    type: 'string',
                    description: '证据：在哪里能核对（路径 / 命令 / 链接）—— 仅 action="owe"，必填。'
                        // ★★★ T116：字段怎么填 —— 记用户承诺时填**用户原话**（与规则层同一口径：
                        //   src/index.js 的 buildPromiseEvidence 写的就是「原话：「…」」）。
                        + '★ 记用户承诺时填**用户原话**（逐字引用那句承诺，例：「原话：「那个导出功能我回头补上」」）'
                        + '—— 账本里要能看出是哪一句话承诺的。',
                },
                dueHint: { type: 'string', description: '什么时候还（可选，比如「周三前」）—— 仅 action="owe"。' },
                check: { type: 'string', description: '这条欠账是哪个自动检查项发现的（可选）—— 仅 action="owe"。' },
                milestone: { type: 'string', description: '这条欠账并入契约里的哪条验收（可选，写验收序号或标题原文）—— 仅 action="owe"。' },
                // —— action="settle" 用 ——
                how: { type: 'string', enum: [...DEBT_SETTLE_ACTIONS], description: '怎么处理：done / doing / reopen / waive —— 仅 action="settle"。' },
                why: { type: 'string', description: '豁免（how=waive）时必填：为什么这条不用再追了 —— 仅 action="settle"。' },
                // —— action="settleQueue" 用 ——
                text: { type: 'string', description: '按文字挑一条未完结事项（挑最像的那条）—— 仅 action="settleQueue"。' },
                status: { type: 'string', enum: [...QUEUE_SETTLE_STATUSES], description: '销成什么：done（做完了）/ dropped（不做了）—— 仅 action="settleQueue"。' },
                reason: { type: 'string', description: '为什么销这一条（**必填**，会进账本、可审计）—— 仅 action="settleQueue"。' },
                // —— action="settle" 与 action="settleQueue" 共用 ——
                id: { type: 'string', description: '要处理的那一条的 id —— action="settle" 是欠账 id（记欠账时返回的那个），action="settleQueue" 是队列条目 id。' },
            }, ['action']),
            output: GOAL_TODO_OUTPUT,
            // ★ 直接复用三个现成 handler，**不重写逻辑**：
            //   owe → handleOwe；settle → handleSettle；settleQueue → handleSettleQueue。
            execute: async (input, ctx) => {
                const action = String(input?.action ?? '').trim();
                const goalId = goalIdOf(ctx);
                if (!GOAL_TODO_ACTIONS.includes(action)) {
                    // ★ `action` 不认识 → 如实说清三个合法值，**不抛异常**（抛出去整次调用就崩了）。
                    return failure(goalId, `goal_todo 的 action 只能是 ${GOAL_TODO_ACTIONS.join(' / ')}（收到：${action === '' ? '(空)' : action}）`);
                }
                const allowed = GOAL_TODO_ACTION_KEYS[action] ?? [];
                // ★ 每次调用只认 action 指定的那一路字段：多写一个就当没看见 → 明确失败，
                //   **本次没有写入账本**（与三个老工具同一口径；只是措辞点名 goal_todo，
                //   不点那三个**已经不对外暴露**的老名字 —— 模型照抄会撞「未知工具」）。
                const unknown = Object.keys(input ?? {})
                    .filter((key) => key !== 'action' && !allowed.includes(key));
                if (unknown.length > 0) {
                    return failure(
                        goalId,
                        `goal_todo（action=${action}）不接受这些字段：${unknown.join('、')}`
                        + `（这一路只接受 ${allowed.join(' / ')}）—— 本次没有写入账本。`,
                    );
                }
                // ★ 只把这一路认识的字段递给 handler（`action` 自己摘掉 ——
                //   它不是三个 handler 认识的字段，带过去会被当成「多写的字段」拒掉）。
                const args = {};
                for (const key of allowed) {
                    if (input && Object.prototype.hasOwnProperty.call(input, key)) args[key] = input[key];
                }
                if (action === 'owe') return handleOwe(args, ctx);
                if (action === 'settle') return handleSettle(args, ctx);
                return handleSettleQueue(args, ctx);
            },
        },
        {
            // ★★★ task-A-4：goal_lifecycle + goal_complete 合并成的
            //   **对外唯一生命周期入口**（action 选做哪一件）。
            //   ★ 老名字**仍留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
            //     真机只注册 GOAL_TOOL_NAMES_VISIBLE 这一份。
            name: 'goal_lifecycle',
            description: '★ 目标生命周期三件事，一个入口（用 action 选做哪一件）。'
                + '① **declare** —— 声明本次会话的目标契约（objective / allow / deny / acceptance）：'
                + '允许动的、不许动的、怎么算做完。'
                + '★ 验收条要写成**可观察行为**（命令退出码 / 跑出来的结果一致不一致 / 文件里有没有那段文字）。'
                + '★ 再次声明若会**冲掉已打勾的里程碑**，会被拒（账本一笔都不写）——确实要删才带 confirmReplace: true。'
                + '★ 想只加一条验收/里程碑，用 goal_contract（action:"amend"）的 appendMilestones。'
                + '② **complete** —— 标记目标已完成：写进账本（带完成时刻与原因），并把 DSH 原生目标一并收尾。'
                + '必须写清理由（至少 8 个字符）；有未清欠账或验收没做完时**会被拒绝**（并逐条说明差什么）。'
                + '③ **abandon** —— **放弃**这个目标（同样收尾）：和 complete 走同一条路，靠 reason 写清「为什么放弃」。'
                + '★ 每次调用只认 action 指定的那一路字段，多写一个就明确失败，本次没有写入账本。',
            parameters: strictObject({
                action: {
                    type: 'string',
                    enum: [...GOAL_LIFECYCLE_ACTIONS],
                    description: '做哪一件：declare（定契约）/ complete（收尾）/ abandon（放弃收尾）。',
                },
                // —— action="declare" 用 ——
                objective: { type: 'string', description: '这次到底要交付什么，一句话。' },
                allow: { type: 'array', items: { type: 'string' }, description: '允许动的东西（路径 / 文件 / 命令）。' },
                deny: { type: 'array', items: { type: 'string' }, description: '明确不许动的东西。' },
                acceptance: ACCEPTANCE_SCHEMA,
                confirmReplace: {
                    type: 'boolean',
                    description: '★ 确认「这次整段替换会冲掉已打勾的里程碑，我确认要删」。'
                        + '不给 → 会被拒（账本一笔都不写、契约和修订号都不变）。'
                        + '★ 这一步需要用户本人确认：先把「会丢掉哪些进度」说给用户听，拿到同意再传 true。',
                },
                plainReason: { type: 'string', description: '给非程序员看的一句话（可选，面板默认显示它）。' },
                execDoc: { type: 'string', description: EXEC_DOC_PARAM_DESCRIPTION },
                // —— action="complete" / action="abandon" 用 ——
                reason: { type: 'string', description: `为什么这个目标算完成（至少 ${REASON_MIN_LENGTH} 个字符，会原样记进台账）。` },
                summary: { type: 'string', description: '一句话收尾说明（可选，进台账给面板显示）。' },
            }, ['action']),
            output: GOAL_LIFECYCLE_OUTPUT,
            // ★ 直接复用两个现成 handler，**不重写逻辑**：
            //   declare → handleDeclare；complete / abandon → handleComplete。
            execute: async (input, ctx) => {
                const action = String(input?.action ?? '').trim();
                const goalId = goalIdOf(ctx);
                if (!GOAL_LIFECYCLE_ACTIONS.includes(action)) {
                    // ★ action 不认识 → 如实说清三个合法值，**不抛异常**（抛出去整次调用就崩了）。
                    return failure(goalId, `goal_lifecycle 的 action 只能是 ${GOAL_LIFECYCLE_ACTIONS.join(' / ')}（收到：${action === '' ? '(空)' : action}）`);
                }
                const allowed = GOAL_LIFECYCLE_ACTION_KEYS[action] ?? [];
                // ★ 每次调用只认 action 指定的那一路字段：多写一个就当没看见 → 明确失败，
                //   **本次没有写入账本**（与老工具同一口径；措辞点名 goal_lifecycle，
                //   不点那两个**已经不对外暴露**的老名字 —— 模型照抄会撞「未知工具」）。
                const unknown = Object.keys(input ?? {})
                    .filter((key) => key !== 'action' && !allowed.includes(key));
                if (unknown.length > 0) {
                    return failure(
                        goalId,
                        `goal_lifecycle（action=${action}）不接受这些字段：${unknown.join('、')}`
                        + `（这一路只接受 ${allowed.join(' / ')}）—— 本次没有写入账本。`,
                    );
                }
                // ★ 只把这一路认识的字段递给 handler（action 自己摘掉 ——
                //   它不是两个 handler 认识的字段，带过去会被当成「多写的字段」拒掉）。
                const args = {};
                for (const key of allowed) {
                    if (input && Object.prototype.hasOwnProperty.call(input, key)) args[key] = input[key];
                }
                if (action === 'declare') return handleDeclare(args, ctx);
                return handleComplete(args, ctx);
            },
        },
        {
            // ★★★ task-A-5：goal_accept + goal_milestone + goal_round 合并成的
            //   **对外唯一「记一条进展」入口**（action 选做哪一件）。
            //   ★ 老名字**仍留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
            //     真机只注册 GOAL_TOOL_NAMES_VISIBLE 这一份。
            name: 'goal_item',
            description: '★ 记一条进展，三件事一个入口（用 action 选做哪一件）。'
                + '① **accept** —— 标记某条验收点（里程碑）已经完成。'
                + '必须带 evidence：一条宿主能自己核对的断言（不必是命令），核对通过才算完成；不通过就拒绝并回真实输出。'
                + 'index 从 1 起；带 milestone = 只标那一个；标错了就用 revoke:true + reason 撤销。'
                + '② **milestone** —— 记一次进展：写清「干成了什么」。不改契约、不占修订号。'
                + '③ **round** —— 记一轮：写清「这一轮想解决什么（intent）」与「结果如何（outcome）」。'
                + '★ 每次调用只认 action 指定的那一路字段，多写一个就明确失败，本次没有写入账本。'
                // ★★ t14/t15/t16/t17：**同一条硬要求**也挂在对外暴露的这个入口上
                //   （工具表 = 模型每一轮都看得见的通道）—— 它才是模型真正能调的那个。
                + ' ' + MILESTONE_PLAN_SYNC_REQUIREMENT,
            parameters: strictObject({
                action: {
                    type: 'string',
                    enum: [...GOAL_ITEM_ACTIONS],
                    description: '做哪一件：accept（勾里程碑完成）/ milestone（记一次进展）/ round（记一轮）。',
                },
                // ★ 三个老工具的参数表**并起来**（常量共用 ⇒ 不会漂）。
                ...ACCEPT_TOOL_PARAMS,
                ...MILESTONE_TOOL_PARAMS,
                ...ROUND_TOOL_PARAMS,
            }, ['action']),
            output: GOAL_ITEM_OUTPUT,
            // ★ 直接复用三个现成 handler，**不重写逻辑**：
            //   accept → handleAccept；milestone → handleMilestone；round → handleRound。
            execute: async (input, ctx) => {
                const action = String(input?.action ?? '').trim();
                const goalId = goalIdOf(ctx);
                if (!GOAL_ITEM_ACTIONS.includes(action)) {
                    // ★ action 不认识 → 如实说清三个合法值，**不抛异常**（抛出去整次调用就崩了）。
                    return failure(goalId, `goal_item 的 action 只能是 ${GOAL_ITEM_ACTIONS.join(' / ')}（收到：${action === '' ? '(空)' : action}）`);
                }
                const allowed = GOAL_ITEM_ACTION_KEYS[action] ?? [];
                // ★ 每次调用只认 action 指定的那一路字段：多写一个就当没看见 → 明确失败，
                //   **本次没有写入账本**（与三个老工具同一口径；措辞点名 goal_item，
                //   不点那三个**已经不对外暴露**的老名字 —— 模型照抄会撞「未知工具」）。
                const unknown = Object.keys(input ?? {})
                    .filter((key) => key !== 'action' && !allowed.includes(key));
                if (unknown.length > 0) {
                    return failure(
                        goalId,
                        `goal_item（action=${action}）不接受这些字段：${unknown.join('、')}`
                        + `（这一路只接受 ${allowed.join(' / ')}）—— 本次没有写入账本。`,
                    );
                }
                // ★ 只把这一路认识的字段递给 handler（`action` 自己摘掉 ——
                //   它不是三个 handler 认识的字段，带过去会被当成「多写的字段」拒掉）。
                const args = {};
                for (const key of allowed) {
                    if (input && Object.prototype.hasOwnProperty.call(input, key)) args[key] = input[key];
                }
                if (action === 'accept') return handleAccept(args, ctx);
                if (action === 'milestone') return handleMilestone(args, ctx);
                return handleRound(args, ctx);
            },
        },
        {
            // ★★★ task-A-6：goal_amend + goal_route 合并成的**对外唯一「改契约 / 归位」入口**
            //   （action 选做哪一件：amend 修订契约 / 那六个路由动作把这轮话归位）。
            //   ★ 老名字**仍留在定义里**（几十个测试文件直接调它们 —— 定义还在就一个都不许改）；
            //     真机只注册 {@link GOAL_TOOL_NAMES_VISIBLE} 这一份。
            name: 'goal_contract',
            description: '★ 改契约 / 归位这句话，一个入口（用 action 选做哪一件）。'
                + '① **amend** —— 修订契约：加里程碑、修验收、补约束。reason 必填（≥8 字）；'
                + '整段替换 acceptance 会冲掉已打勾的里程碑，要 confirmReplace:true。'
                + '② **append / replace** —— 把这轮话并入目标末尾 / 整段替换目标（旧目标原样留在账本里）。'
                + '③ **queue** —— 目标不动，记入未完结事项；④ **skip** —— 不进目标（必须写理由）。'
                + '⑤ **reopen / add**（目标已完成时）—— 重开某条已做完的里程碑 / 新增一条里程碑。'
                // ★★ t32：判据 + 反例（docs/model-guidance-first.md 第 2 节六条手法）。
                //   模型分不清「改现有目标」和「另起一件事」时，会把什么都 amend 进去。
                + '★★ 先自问：这条要求是在**改现有目标**，还是**另起一件事**？'
                + '改现有目标 → amend；另起一件事 → append / queue / skip。'
                + '✗ 反例：为了「不打断用户」把任何新要求都 append 进当前 objective —— '
                + '目标会越滚越大、失去边界，用户之后看不出这次到底答应了他什么。'
                + '★ 每次调用只认 action 指定的那一路字段，多写一个就明确失败，本次没有写入账本。',
            parameters: strictObject({
                action: {
                    type: 'string',
                    enum: [...GOAL_CONTRACT_ACTIONS],
                    description: '做哪一件：amend（修订契约）/ append（并入目标末尾）/ replace（整段替换目标）'
                        + '/ queue（记入未完结事项）/ skip（不进目标）/ reopen（重开里程碑）/ add（新增里程碑）。',
                },
                // ★ 两个老工具的参数表**并起来**（各自的白名单常量共用 ⇒ 不会漂）。
                reason: {
                    type: 'string',
                    description: `为什么改（amend 时必填，至少 ${REASON_MIN_LENGTH} 个字符，会原样记进台账）；`
                        + 'skip 时也必填；append / queue 时可选，reopen / add 时建议写。',
                },
                objective: { type: 'string', description: 'amend 用：新的目标陈述（不改就别传）。' },
                allow: { type: 'array', items: { type: 'string' }, description: 'amend 用：新的允许范围（不给就不改）。' },
                deny: { type: 'array', items: { type: 'string' }, description: 'amend 用：新的禁止范围（不给就不改）。' },
                acceptance: ACCEPTANCE_SCHEMA,
                appendMilestones: {
                    type: 'array',
                    items: { type: 'object' },
                    description: 'amend 用：只加不删的验收条目（{title, milestones:[{id,title}]}）；'
                        + '与 acceptance **不能同时传**（同时传会被拒）。',
                },
                confirmReplace: {
                    type: 'boolean',
                    description: 'amend 用：确认「这次整段替换会冲掉已打勾的里程碑，我确认要删」。'
                        + '不给 → 会被拒（账本一笔都不写、目标和修订号都不变）。',
                },
                plainReason: { type: 'string', description: 'amend 用：给非程序员看的一句话（可选，面板默认显示它）。' },
                execDoc: { type: 'string', description: 'amend 用：更新「目标执行文档」。' + EXEC_DOC_PARAM_DESCRIPTION },
                appendText: {
                    type: 'string',
                    description: 'append 用：要追加到目标末尾的文字（**append 必填**）；只追加，不许改写原有目标。',
                },
                replaceText: {
                    type: 'string',
                    description: 'replace 用：**必填**，替换后的**整段**目标文字（整段替换，不是追加；'
                        + '旧目标原样留在账本里）；**最多 100 字**（按字算，emoji 也算 1 个字）。',
                },
                reopenText: {
                    type: 'string',
                    description: 'reopen 用：**必填**，要重开的那条 —— 写「第 N 条」或那条的标题原文（一个字都别改）。',
                },
                addText: {
                    type: 'string',
                    description: 'add 用：**必填**，要新增的那条里程碑标题（一句话，写清楚要做什么）。',
                },
            }, ['action']),
            output: GOAL_CONTRACT_OUTPUT,
            // ★ 直接复用两个现成 handler，**不重写逻辑**：
            //   amend → handleAmend；那六个路由动作 → handleRoute（**action 原样传下去**）。
            execute: async (input, ctx) => {
                const action = String(input?.action ?? '').trim();
                const goalId = goalIdOf(ctx);
                // ★ action 不认识 → 如实说清七个合法值，**不抛异常**（抛出去整次调用就崩了）。
                if (!GOAL_CONTRACT_ACTIONS.includes(action)) {
                    return failure(
                        goalId,
                        `goal_contract 的 action 只能是 ${GOAL_CONTRACT_ACTIONS.join(' / ')}`
                        + `（收到：${action === '' ? '(空)' : action}）`,
                    );
                }
                const allowed = GOAL_CONTRACT_ACTION_KEYS[action] ?? [];
                // ★ 每次调用只认 action 指定的那一路字段：多写一个就当没看见 → 明确失败，
                //   **本次没有写入账本**（与两个老工具同一口径；措辞点名 goal_contract，
                //   不点那两个**已经不对外暴露**的老名字 —— 模型照抄会撞「未知工具」）。
                const unknown = Object.keys(input ?? {})
                    .filter((key) => key !== 'action' && !allowed.includes(key));
                if (unknown.length > 0) {
                    return failure(
                        goalId,
                        `goal_contract（action=${action}）不接受这些字段：${unknown.join('、')}`
                        + `（这一路只接受 ${allowed.join(' / ')}）—— 本次没有写入账本。`,
                    );
                }
                // ★ 只把这一路认识的字段递给 handler：
                //   - amend 那一路的字段表**没有** action ⇒ action 被摘掉（老 handler 认不得它）；
                //   - 路由那一路的字段表**有** action ⇒ 原样传下去（handleRoute 自己读它）。
                const args = {};
                for (const key of allowed) {
                    if (input && Object.prototype.hasOwnProperty.call(input, key)) args[key] = input[key];
                }
                if (action === 'amend') return handleAmend(args, ctx);
                return handleRoute(args, ctx);
            },
        },
        {
            // ★★★ T3：`goal_ask` —— **非阻塞提问**（把问题挂起来，不等答案）。
            //   ★ 为什么要有这只工具：官方提问卡会**卡住这一轮**（模型停在那儿等），
            //     而「用户可能不在场、答案可以晚点回来」的场景需要**问完继续干别的**。
            //   ★ 这只工具**什么都不做**：不写账本、不发消息、不碰官方提问服务、
            //     不注册 pendingInteraction、绝不覆盖 `ask_user_question` ——
            //     只把「这轮挂了哪些问题」报在返回值里，答案由投影 / 客户端链路自己接回来。
            name: 'goal_ask',
            description: '★ 把问题挂起来，**不打断**这一轮（用户可能不在场，问题可以等）；'
                + '用户回来答了，答案会自动回到这个会话。'
                + '★ **需要用户拍板时必须用它，别在正文里干问**：用户可能不在场，'
                + '问在正文里的话**永远等不到答复** —— 下一轮你只会把同一个问题原样再问一遍，'
                + '一轮轮空转、白烧大量 token。'
                + '★ 这三种情况**一律用 goal_ask，不许在正文里问**：'
                + '① 需要用户在**两个以上选项**里选一个；'
                + '② 要不要做一件**不可逆 / 对外**的事（删改已有数据、动生产环境、对外发送）；'
                + '③ 方案要用户**拍板**才能开工。'
                + '★ 反例：在正文里写「你选 A 还是 B？」—— 用户不在场时这句话没人接，'
                + '下一轮你只会原样再问一遍。'
                + '★ 正例：调 goal_ask 把 A/B 两个选项挂起来，然后**继续做别的能做的事**。'
                + '★ 唯一的例外：答案必须立刻到手才能往下走（那种直接在正文里问就行）。'
                + '★ 问题怎么写：写给**非技术用户**看 —— 不用术语、不用缩写、不用代码；'
                + '每条问题都要说清「**为什么问**」和「**答了会发生什么**」。'
                + '★ 措辞**已经写好就不要改写** —— 原样挂出去，别替用户润色。'
                + '★ 挂上之后**继续做别的**：别停在等答案上。'
                + '★★ T43：**用户已经在正文里回答了**你之前挂起的问题（用户可能没点卡片）⇒ '
                + '调 goal_ask（带 voidCallIds: ["<调用 id>"]、**不给 questions**）把那条**作废**，'
                + '作废之后**不要再问它**。',
            parameters: strictObject({
                questions: {
                    type: 'array',
                    description: '要问的问题（一次可以问多条，但**至少一条**）；只是作废旧问题时不用给这一项。',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', description: '这条问题的 id（同一批里**不许重复**，答案靠它对回这条问题）。' },
                            question: { type: 'string', description: '问题正文（不能为空，写给非技术用户看）。' },
                            header: { type: 'string', description: '可选：小标题（一句话概括这条问题）。' },
                            detail: { type: 'string', description: '可选：补充说明（背景、为什么要问、答了会发生什么）。' },
                            options: {
                                type: 'array',
                                description: '可选：给用户挑的选项。',
                                items: {
                                    type: 'object',
                                    properties: {
                                        label: { type: 'string', description: '选项上显示的字。' },
                                        description: { type: 'string', description: '可选：这个选项是什么意思。' },
                                    },
                                    required: ['label'],
                                    additionalProperties: true,
                                },
                            },
                            multi_select: { type: 'boolean', description: '可选：能不能多选（默认单选）。' },
                        },
                        required: ['id', 'question'],
                        additionalProperties: true,
                    },
                },
                voidCallIds: {
                    type: 'array',
                    description: '★ 要**作废**的旧提问的调用 id（用户已经回答了、你不想再等的那几条）。'
                        + '给了这一项就不用再给 questions。',
                    items: { type: 'string' },
                },
            }, []),
            output: GOAL_ASK_OUTPUT,
            // ★ **立即**返回：不 await、不写账本、不发消息、不碰宿主的提问服务。
            //   挂起成功 = {status:'pending', callId}；
            //   输入不合规 = {status:'rejected', error:'<中文原因>'}（**不抛** —— 抛出去整次调用就崩了）。
            execute: (input, exec) => {
                const callId = String(exec?.callId ?? exec?.call?.callId ?? '');
                const questions = input?.questions;
                // ★★ T43：**只作废旧问题**（用户已经在正文里回答了 / 你不想再等了）
                //   ⇒ 给 `voidCallIds`、不给 questions ⇒ 不再挂新问题。
                const rawVoidIds = Array.isArray(input?.voidCallIds) ? input.voidCallIds : [];
                const voidCallIds = [];
                for (const one of rawVoidIds) {
                    const id = String(one ?? '').trim();
                    if (id === '' || voidCallIds.includes(id)) continue;
                    voidCallIds.push(id);
                }
                if (voidCallIds.length > 0) {
                    // ★★★ T125：**作废必须落账** ——
                    //   把一条待答问题移出待答清单只有一条路：**写一条结算记录**
                    //   （`mergePendingSettles` 靠它才把那条标成「已作废」）。
                    //   ★ 以前这一路直接 return，**什么都没写** ⇒ 作废过的问题永远留在清单里
                    //     （用户报障原话：「回答过/作废过的问题还留在提问卡里」）。
                    //   ★ `status` 用字面量 'voided' —— 与 projection.js 的 PENDING_STATUS_VOIDED
                    //     同一个值（工具层不 import projection.js：会多出一条 import 边）。
                    //     漂移由 test/goal-ask-void-settle.test.mjs 里那条断言钉住。
                    //   ★ 写失败**绝不影响这一轮**（catch 掉，只 warn）—— 与 appendPendingSettleEvent 同一口径。
                    if (typeof appendPendingSettle === 'function') {
                        const settleSessionId = sessionIdFrom(exec);
                        for (const one of voidCallIds) {
                            try {
                                appendPendingSettle(settleSessionId, one, 'voided', null);
                            } catch (error) {
                                logger?.warn?.(
                                    `[dsh-goal-contract] 待答问题作废结算写不进去（不影响这一轮）: ${one} — ${error?.message ?? error}`,
                                );
                            }
                        }
                    }
                    return { status: 'voided', callIds: voidCallIds };
                }
                if (!Array.isArray(questions) || questions.length === 0) {
                    return {
                        status: 'rejected',
                        error: 'questions 至少要有一条问题（一次可以问多条，但一条都不能少）；'
                            + '如果只是作废已经挂起的问题，请给 voidCallIds。',
                    };
                }
                const seen = new Set();
                for (let index = 0; index < questions.length; index += 1) {
                    const one = questions[index];
                    const id = String(one?.id ?? '').trim();
                    if (id === '') {
                        return {
                            status: 'rejected',
                            error: `第 ${index + 1} 条问题缺 id（每条问题都要有 id，答案要靠它对回这条问题）。`,
                        };
                    }
                    if (seen.has(id)) {
                        return {
                            status: 'rejected',
                            error: `问题 id「${id}」重复了（同一批里每条问题的 id 必须唯一）。`,
                        };
                    }
                    seen.add(id);
                    if (String(one?.question ?? '').trim() === '') {
                        return {
                            status: 'rejected',
                            error: `第 ${index + 1} 条问题的 question 是空的（问题正文不能为空）。`,
                        };
                    }
                }
                return { status: 'pending', callId };
            },
        },
    ];
}

/**
 * 把目标工具注册到宿主的工具注册表。
 *
 * @param {any} ctx 宿主上下文。
 * @param {{ledger: any, logger?: any, now?: () => number, onContractChanged?: (goalId: string, contract: object, entry: any) => void, onStatusChanged?: (goalId: string, status: object) => void, onToolsRegistered?: (count: number) => void, approvalLookup?: (goalId: string, at: number) => {at: number, question: string}|null, onApprovalMissing?: (info: any) => void, nativeSync?: any}} deps
 * @returns {Array<{name: string, description: string, parameters: object, output: object, execute: Function}>}
 */
export function registerGoalTools(ctx, {
    ledger,
    logger = console,
    now,
    onContractChanged = null,
    onStatusChanged = null,
    onToolsRegistered = null,
    approvalLookup = null,
    onApprovalMissing = null,
    nativeSync = null,
    pathExists = null,
    // ★ 验收员（里程碑二审）：必须在这里也接一手并转发下去。
    //   2026-11-06 真机踩过：只给 buildGoalToolDefinitions 加了参数、这里漏了，
    //   tools.test.mjs 全绿（它直接调 buildGoalToolDefinitions），
    //   真机却一直显示「未配置验收员」。
    reviewEvidence = null,
    // ★ 用户最近一次发话时刻（毫秒）——由 index.js 注入，工具层自己不掌握这件事。
    userSpokeAtLookup = null,
    // ★ 与 reviewEvidence 同样的坑：中间层不转手，单测全绿、真机永远拿不到。
    runEvidence = null,
    sessionWorkspace = null,
    // ★★★ t69：**降级许可查询**（由 index.js 注入：本会话 10 分钟内用户本人发过话）。
    //   2026-11-10 实测踩过：只注到了这里、**没转发给 buildGoalToolDefinitions** →
    //   真机上 `downgradeApproved` 恒为 null → 降级闸永远拒绝，用户说了「可以降」也过不去。
    //   t69 起由「接线守卫」用例遍历比对，断一个名字就红。
    downgradeApproved = null,
    // ★★ 目标路由闸的会话态（由 index.js 注入）。
    //   ★ 与 t69 同一个坑：**中间层不转手，单测全绿、真机永远拿不到**（闸会一直拦、
    //   goal_route 看不到待处理路由）。所以这里必须转手，接线守卫会遍历键名比对。
    routeState = null,
    // ★★★ T125：**待答结算记录的写入器**（由 index.js 注入）。
    //   ★ 与上面那些依赖同一个坑：**中间层不转手 ⇒ 真机永远拿不到** ⇒ 作废不落账。
    //     所以这里必须转手（接线守卫会遍历键名比对）。
    appendPendingSettle = null,
} = {}) {
    const definitions = buildGoalToolDefinitions({
        ledger,
        logger,
        now,
        onContractChanged,
        onStatusChanged,
        approvalLookup,
        onApprovalMissing,
        nativeSync,
        ...(typeof pathExists === 'function' ? { pathExists } : {}),
        ...(typeof reviewEvidence === 'function' ? { reviewEvidence } : {}),
        // ★ 这一行和上面 reviewEvidence 一样：**必须在中间层也转一手**，
        //   否则单测全绿、真机永远拿不到（2026-11-06 已经因为这个坑翻过一次车）。
        ...(typeof userSpokeAtLookup === 'function' ? { userSpokeAtLookup } : {}),
        ...(typeof runEvidence === 'function' ? { runEvidence } : {}),
        ...(typeof sessionWorkspace === 'function' ? { sessionWorkspace } : {}),
        // ★★★ t69：这一行是「接线守卫」钉住的那一手 —— 中间层必须转发，否则真机拿不到。
        ...(typeof downgradeApproved === 'function' ? { downgradeApproved } : {}),
        // ★★ 目标路由闸：同样必须转发（否则 goal_route 永远看不到待处理路由）。
        ...(routeState && typeof routeState === 'object' ? { routeState } : {}),
        // ★★★ T125：待答结算写入器 —— 同样必须转发（否则真机作废不落账）。
        ...(typeof appendPendingSettle === 'function' ? { appendPendingSettle } : {}),
    });
    ctx?.inject?.(['tools'], (tctx) => {
        if (typeof tctx?.tools?.register !== 'function') {
            logger?.warn?.('[dsh-goal-contract] 宿主没有提供 ctx.tools.register，目标工具未注册');
            onToolsRegistered?.(0);
            return;
        }
        let registered = 0;
        // ★★★ task-A-1：**只注册对外可见的那一份**。
        //   `goal_ack` / `goal_contract_claim` 仍留在 `definitions` 里（老测试照常能调），
        //   但真机的工具列表里只出现 {@link GOAL_TOOL_NAMES_VISIBLE} 那一批（个数以它为准，别在这里写死数字——每到一组都会变）。
        const visibleDefinitions = definitions.filter(
            (definition) => GOAL_TOOL_NAMES_VISIBLE.includes(definition.name),
        );
        for (const definition of visibleDefinitions) {
            try {
                const unregister = tctx.tools.register(definition);
                registered += 1;
                if (typeof unregister === 'function' && typeof tctx?.effect === 'function') {
                    tctx.effect(() => () => {
                        try { unregister(); } catch { /* 注销失败不影响卸载 */ }
                    }, `dsh-goal-contract: ${definition.name}`);
                }
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 工具 ${definition.name} 注册失败：`,
                    error?.message ?? error,
                );
            }
        }
        onToolsRegistered?.(registered);
    });
    return definitions;
}

// ═══════════════════════════════════════════════════════════════════════════
// 原生目标（DSH `goals` 服务）同步器 —— 让看板**代管**原生目标。
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 用户口径（拍板）：「替换 + 联动**一起**的，不给拆开」。
//   主会话声明/修订看板目标时，自动同步到原生 `goals` 服务，
//   从而获得「自动续轮推着会话干完」的能力；原生目标被外部改动导致两边
//   不一致时必须**可见并留痕**（不许静默）。
//
// ── 开关（`nativeGoal` 配置，布尔） ─────────────────────────────────────────
//   - `false`（**默认**）：完全不碰原生目标 —— 与本功能上线前**逐字一致**
//     （goals 服务 0 次调用）。「安装后默认不会自动建原生目标」。
//   - `true`：**替换 + 联动一起生效** —— 看板改目标时自动改原生目标，
//     原生改了也提示不一致。**没有中间档**（不做「只联动不替换」）。
//
// ── 原生 goals 服务的真实形状（cordis_inspect_query(host/Service/listService, 'goals')） ──
//   - `get(agent): GoalView | undefined` —— 没有当前目标时返回 undefined
//   - `create(agent, { objective, maxGoalRounds? }): GoalView`
//   - `edit(agent, ref, { objective?, maxGoalRounds? }): GoalView` —— ref 是**当前**修订号
//   - `resume(agent, ref): GoalView` / `pause` / `complete` / `clear` / `block` / `disarm`
//   - `GoalView = { id, revision, objective, phase, roundsStarted, activation, maxGoalRounds, … }`
//   - `phase ∈ 'active' | 'paused' | 'blocked' | 'complete'`，`activation ∈ 'armed' | 'disarmed'`
//   - ★ `create` 的规矩：「A completed goal may be replaced; **every other current phase
//     must be cleared or resumed instead**」→ 所以已存在目标时不能直接 create。
//
// ── 边界（全部按「降级方向保守」处理） ─────────────────────────────────────
//   - `ctx.get('goals')` 可能整个不存在 → 不联动，插件照常工作。
//   - 任何方法可能抛错 → **绝不抛穿 goal_lifecycle**；只 warn + 落一条判定记录。
//   - GoalView 的字段**不可信**（可能缺、可能类型不对）→ 显示前逐个类型检查。
//   - objective 是**纯数据**：同步过去只是文本，绝不被解释为指令；
//     反向比较前做规范化（去首尾空白、压平换行），避免格式差异误报不一致。
//   - ★ `maxGoalRounds` **是配置项**（`config.maxGoalRounds`，默认 256）：
//     同步建 / 改原生目标时把它一起带上；配置成 0 / null → **不传**这个字段
//     （不限制轮数，与「以前不传」的行为一致）。

/**
 * 默认：**关**（false）。
 *
 * ★ 为什么默认是关（2026-11-05 队长两次更正后的口径）：
 *   用户补充要求「同步要**会话级、点一下才生效**，不点就不同步」。
 *   如果全局默认就是开，那么**每个会话一声明目标就自动开驱动** ——
 *   正好与「不点不同步」相反。所以全局这个开关只是「新会话的默认策略」，
 *   默认必须是不联动：**安装后不会自动建原生目标**。
 *   会话级开关 + 按钮是下一单（t4）的事。
 */
export const NATIVE_GOAL_DEFAULT_ENABLED = false;

/**
 * 自动续轮上限的**默认值**（同步到原生目标时的 `maxGoalRounds`）。
 *
 * ★ 为什么是配置项而不是写死（2026-11-06 用户拍板）：
 *   「自动续轮保留」（目标武装不关），但**轮数要能改** —— 所以它进插件配置
 *   （组合层 `config.maxGoalRounds`），默认仍是 256。
 */
export const DEFAULT_MAX_GOAL_ROUNDS = 256;

/**
 * 解析配置里的 `maxGoalRounds`（**非法值回落 + 日志写明原因**）。
 *
 * ★ 取值口径（README 与配置注释里写的是同一份）：
 *   - **不填 / undefined** → 默认 256。
 *   - **正整数**（5、64、256…）→ 就用它。
 *   - **0 或 null** → **不限制**（`rounds = null`；同步时**不传**这个字段，
 *     由原生 goals 服务自己决定 —— 与「以前不传」的行为逐字一致）。
 *   - **其它**（负数、非整数、NaN、不是数字的字符串…）→ **回落到默认 256**，
 *     并在日志里写明回落原因（warn 一条）。
 *
 * @param {unknown} value 配置里的原始值。
 * @param {{logger?: any}} [options]
 * @returns {{rounds: number|null, known: boolean, warning: string|null}}
 */
export function resolveMaxGoalRounds(value, { logger } = {}) {
    if (value === undefined) {
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: true, warning: null };
    }
    // ★ null = **明确写「不限制」**（与 undefined「没填」区分开）。
    if (value === null) {
        return { rounds: null, known: true, warning: null };
    }
    const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
        const warning = `maxGoalRounds 配置不是数字（收到 ${JSON.stringify(value)}）→ 回落到默认 ${DEFAULT_MAX_GOAL_ROUNDS}`;
        logger?.warn?.(`[dsh-goal-contract] ${warning}`);
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: false, warning };
    }
    if (!Number.isInteger(numeric)) {
        const warning = `maxGoalRounds 配置不是整数（收到 ${numeric}）→ 回落到默认 ${DEFAULT_MAX_GOAL_ROUNDS}`;
        logger?.warn?.(`[dsh-goal-contract] ${warning}`);
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: false, warning };
    }
    if (numeric < 0) {
        const warning = `maxGoalRounds 配置是负数（收到 ${numeric}）→ 回落到默认 ${DEFAULT_MAX_GOAL_ROUNDS}`;
        logger?.warn?.(`[dsh-goal-contract] ${warning}`);
        return { rounds: DEFAULT_MAX_GOAL_ROUNDS, known: false, warning };
    }
    // ★ 0 = 不限制（**不传**这个字段 → 原生服务按自己的默认走）。
    if (numeric === 0) {
        return { rounds: null, known: true, warning: null };
    }
    return { rounds: numeric, known: true, warning: null };
}

/** 判定记录用的 decision 名（不一致时落一条）。 */
export const DECISION_NATIVE_GOAL_MISMATCH = 'native-goal-mismatch';

/** 判定记录用的 decision 名（降级：服务缺失 / 调用抛错）。 */
export const DECISION_NATIVE_GOAL_DEGRADED = 'native-goal-degraded';

/**
 * 原生 `goals` 服务「可用」的判定：**这些方法都得在**。
 *
 * ★ 取这四个的理由：同步路径可能调用的方法就这四个 ——
 *   `get`（读当前目标）、`create`（新建）、`edit`（改目标文本）、
 *   `resume`（暂停/阻塞的目标改完要恢复驱动）。
 *   少任何一个 → 那条同步路径走不通 → 按钮应当显示「无法同步」，
 *   而不是让用户点下去才发现「点了没用」。
 */
export const NATIVE_GOAL_REQUIRED_METHODS = Object.freeze(['get', 'create', 'edit', 'resume']);

/**
 * 这个 goals 服务**现在**能不能用（方法齐不齐）。
 *
 * ★ 必须是**实时**判定：服务可能晚于插件挂载才注册（真机实测缺陷 D），
 *   所以这个函数只在「当下这一刻」给结论，不缓存。
 *
 * @param {any} service goals 服务对象（取不到就是 null）。
 * @returns {boolean}
 */
export function isNativeGoalServiceAvailable(service) {
    if (!service || typeof service !== 'object') return false;
    return NATIVE_GOAL_REQUIRED_METHODS.every((name) => typeof service[name] === 'function');
}

/**
 * 解析配置开关。
 *
 * ★ 未知值 / 非布尔 → **false**（保守：不误开驱动）+ 一条 warn。
 *   理由：开关写错时，「不联动」是安全的一侧（「联动」会替用户改动原生目标）。
 *
 * @param {unknown} value 配置里的原始值。
 * @param {{logger?: any}} [options]
 * @returns {{enabled: boolean, known: boolean, warning: string|null}}
 */
export function resolveNativeGoalEnabled(value, { logger } = {}) {
    if (value === undefined || value === null) {
        return { enabled: NATIVE_GOAL_DEFAULT_ENABLED, known: true, warning: null };
    }
    if (typeof value === 'boolean') {
        return { enabled: value, known: true, warning: null };
    }
    const warning = `nativeGoal 配置不是布尔（收到 ${typeof value}）→ 按关处理（不联动原生目标）`;
    logger?.warn?.(`[dsh-goal-contract] ${warning}`);
    return { enabled: false, known: false, warning };
}

/**
 * 规范化 objective（**只做文本规范化**，不解释内容）。
 *
 * @param {unknown} value
 * @returns {string} 去首尾空白 + 压平内部空白；非字符串 → 空串。
 */
export function normalizeObjective(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim();
}

/**
 * 从一次工具执行上下文里取出**候选的 agent id**（按可能性从高到低）。
 *
 * ★ 为什么是「候选」而不是一个确定的 id：宿主给工具的上下文里，
 *   `agent` 可能是 `{ id }`（Agent 的定义）或 `{ session: { id } }`；
 *   本插件的账本键用的是 session 优先，而 `agents.get(id)` 要的是**活着的 Agent**。
 *   所以两个都试，谁先在注册表里查到就用谁。
 *
 * @param {any} exec
 * @returns {string[]}
 */
export function agentIdCandidates(exec = {}) {
    const out = [];
    const push = (value) => {
        const id = typeof value === 'string' ? value.trim() : '';
        if (id !== '' && !out.includes(id)) out.push(id);
    };
    push(exec?.agent?.id);
    push(exec?.agent?.session?.id);
    push(exec?.sessionId);
    push(exec?.session?.id);
    return out;
}

// ★★ 改动边界留痕（2026-11-14「原生目标一直不同步」那轮）：
//   这一轮**只**动了本文件里的主会话判定（isRootAgent / rootAgentVerdict）与
//   sync / complete / describeSource 三个调用点，外加 test/ 下的相关用例与测试桩。
//
//   ★ 这一轮改到的文件（就这四个，别多算也别少算）：
//     - src/tools.js                     ← 本文件：主会话判定 + 三个调用点
//     - test/tools.test.mjs              ← 主会话判定用例、回归用例、降级留痕用例、测试桩
//     - test/state-route.test.mjs        ← 写路由用例里的宿主 agents 桩（改成宿主真实形状）
//     - test/max-goal-rounds.test.mjs    ← 轮次上限用例里的宿主 agents 桩（改成宿主真实形状）
//
//   ★ 口径说明：仓里其它未提交改动（src/index.js、src/rules.js、
//   test/downgrade-gate.test.mjs、test/acceptance-recalc.test.mjs、test/index.js）
//   **都早于这一轮动手的时间窗**（这一轮第一次动手是 2026-11-14 16:24–16:26 前后；
//   上面这四个文件的改动时间都落在或晚于它）—— 它们**不是**这一轮改的，
//   算改动面时别把它们算进来（也不许说它们「早于 08:09:48 基线」——那口径不成立）。
/**
 * ★ 降级留痕：最后一次「判不了主会话」的记录（宿主运行时可查：哪个会话、因为什么）。
 */
let lastRootAgentDegrade = null;
let lastRootAgentWarnKey = '';
const rootAgentNoticeKeys = new Set();

/**
 * 降级告警（去重：同一个会话 + 同一个原因只报一次，免得刷屏）。
 *
 * @param {{role: string, reason: string, message: string, agentId: string}} verdict
 */
function warnRootAgentDegrade(verdict) {
    lastRootAgentDegrade = { ...verdict, at: new Date().toISOString() };
    const key = `${verdict.agentId}|${verdict.reason}`;
    if (key === lastRootAgentWarnKey) return;
    lastRootAgentWarnKey = key;
    console.warn(`[dsh-goal-contract] 判不了主会话（降级，不建原生目标）: ${verdict.reason} — ${verdict.message}`);
}

/**
 * 最后一次「判不了主会话」的记录（宿主运行时可查：哪个会话、因为什么）。
 *
 * @returns {{role: string, reason: string, message: string, agentId: string, at: string}|null}
 */
export function lastRootAgentDegradeRecord() {
    return lastRootAgentDegrade ? { ...lastRootAgentDegrade } : null;
}

/**
 * 取走一条「只告警、**不拦**」的提示（同一个会话只提醒一次）。
 *
 * ★ 这类提示**绝不**用来不建原生目标 —— 只用来留痕，方便查宿主是不是改了形状。
 *
 * @param {{agentId?: string, notice?: string}} verdict
 * @returns {string} 提示文案；没有提示就返回空串。
 */
function takeRootAgentNotice(verdict) {
    const notice = typeof verdict?.notice === 'string' ? verdict.notice : '';
    if (!notice) return '';
    const key = `${verdict?.agentId ?? ''}|notice`;
    if (rootAgentNoticeKeys.has(key)) return '';
    rootAgentNoticeKeys.add(key);
    return notice;
}

/**
 * 判定一个会话是**主会话**（root agent）、**成员会话**（子代理），还是**判不了**（降级）。
 *
 * ★ 判据（2026-11-14 修）：宿主 agents 服务**没有** `roots()`（实测契约只有
 *   `get` / `list` 等；老实现每次都返回 false → sync 永远 skipped/not-root-agent，
 *   原生目标一次都没同步过）。现在改用**宿主自己写在活着的 agent 上的会话头**
 *   （`agent.session.header`），判据与宿主生态里「判定会话归属」的权威口径逐字一致：
 *
 *     成员 ⇔ `header.origin === 'subagent'` 或 `(header.delegationDepth ?? 0) > 0`
 *
 *   （认形状不认名字：宿主生态的官方实现都是这么判的，本插件不绑定任何具体生态。）
 *
 *   `parentSession` **只作佐证**（fork 分支也带它 → 单凭它判成员会误伤 fork 会话；
 *   宿主生态的官方插件明写「单凭 parentSession 有歧义」）。
 *
 * ★★ **缺 `delegationDepth` 键 = 0 = 主会话**。宿主新建顶层会话的默认头就是
 *   `{version, id, createdAt, isSeeded}`（**没有** delegationDepth / origin / parentSession）——
 *   缺键**绝不能**当成降级，否则主会话永远建不了原生目标（那等于把老 bug 换了个形状）。
 *   缺键只留一条**告警**（`notice`），**不拦**。
 *
 * ★ 只有「**读不到状态**」才**降级**（读不到就**明说**，不静默放行 —— 静默放行会把所有子代理也判成主会话）：
 *   - `agents-service-unavailable`  拿不到 agents 服务；
 *   - `agents-get-failed`           `agents.get()` 抛错；
 *   - `agent-not-live`              宿主里没有活着的 agent；
 *   - `no-session-header`           活着的 agent 上读不到 `session.header`。
 *
 *   降级 = **不建原生目标**（看板照常工作），并由调用方写日志 + 记降级决定。
 *
 * ★ 「读得出、只是不认识的新取值」**不降级**：比如 `origin` 存在但不是 `'subagent'` ——
 *   按宿主权威口径（只有 `origin === 'subagent'` 才算子代理）它就是**主会话**，
 *   只留一条**告警**（`notice`），**不拦**。
 *   （把它当降级 = 宿主将来给某类会话打第三种 origin 时，那类会话的原生目标会**永久**
 *     建不出来 —— 与 2026-11-12 那个坑同型，只是触发条件从「缺键」换成「新增取值」。）
 *   「origin 缺失」「delegationDepth 缺键」同样**不是**异常 —— 那是合法的根会话（实测 142 例）。
 *
 * @param {string} agentId
 * @param {any} agents agents 服务（可能不存在）。
 * @returns {{role: 'root'|'member'|'degraded', reason: string, message: string, agentId: string}}
 */
export function rootAgentVerdict(agentId, agents) {
    const id = typeof agentId === 'string' ? agentId.trim() : '';
    const degraded = (reason, message) => ({ role: 'degraded', reason, message, agentId: id });
    if (!id || !agents || typeof agents.get !== 'function') {
        return degraded('agents-service-unavailable', `拿不到 agents 服务（会话 ${id || '(空)'}），判不了主会话`);
    }
    let agent = null;
    try {
        agent = agents.get(id);
    } catch (error) {
        return degraded('agents-get-failed', `agents.get(${id}) 抛错：${String(error?.message ?? error)}`);
    }
    if (!agent || typeof agent !== 'object') {
        return degraded('agent-not-live', `宿主里没有活着的 agent（会话 ${id}）`);
    }
    const header = agent?.session?.header ?? null;
    if (!header || typeof header !== 'object') {
        return degraded('no-session-header', `agent(${id}) 上读不到 session.header，判不了主会话`);
    }
    const originText = typeof header.origin === 'string' ? header.origin.trim() : '';
    // ★ 与宿主权威实现逐字等价（缺键 ⇒ 0 ⇒ 主会话）。
    const isMember = (header.origin ?? '') === 'subagent' || (header.delegationDepth ?? 0) > 0;
    const depth = Number(header.delegationDepth ?? 0);
    const missingDepth = !Object.prototype.hasOwnProperty.call(header, 'delegationDepth');
    // ★ 「读得出、只是不认识的新取值」**不降级**（只告警）：
    //   宿主权威口径就是「只有 origin === 'subagent' 才算子代理」；origin 是别的值
    //   ⇒ 它**不是**子代理 ⇒ 按主会话处理。
    //   为什么不能降级：降级的代价是**功能永久缺失**（正是这张单的由来 —— 原生目标
    //   一次都没同步过）；而误判成员的代价有 `delegationDepth > 0` 兜着（真子代理必然带它）。
    //   把「不认识的新取值」当降级 = 宿主将来给某类会话打第三种 origin 时，
    //   那类会话的原生目标会**永久**建不出来（与 2026-11-12 那个坑同型，
    //   只是触发条件从「缺键」换成「新增取值」）。
    const notices = [];
    if (!isMember && missingDepth) {
        notices.push(`[dsh-goal-contract] 会话头(${id}) 没有 delegationDepth 键 —— 按 0 当作主会话（宿主新建顶层会话的默认头就是这样）`);
    }
    if (originText !== '' && originText !== 'subagent') {
        notices.push(isMember
            ? `[dsh-goal-contract] 会话头(${id}) 的 origin="${originText}" 不是 "subagent"（但 delegationDepth=${depth} > 0 ⇒ 仍判成员）`
            : `[dsh-goal-contract] 会话头(${id}) 的 origin="${originText}" 不是 "subagent" —— 按主会话处理（宿主权威口径：只有 origin==='subagent' 才算子代理）`);
    }
    return {
        role: isMember ? 'member' : 'root',
        reason: isMember ? 'subagent-session' : 'root-session',
        message: isMember
            ? `会话 ${id} 是子代理会话（origin=${originText || '(无)'} / delegationDepth=${depth}）`
            : `会话 ${id} 是主会话（delegationDepth=${depth}）`,
        agentId: id,
        // ★ 这些提示**只告警、不拦**（主会话照常建原生目标）。
        notice: notices.join(' '),
    };
}

/**
 * 这个会话是不是**主会话**（root agent）。
 *
 * ★ 判不了（degraded）→ 按「不是主会话」处理（保守：不误建目标），**并留一条日志**
 *   说明是哪个会话、因为什么判不了（**不静默**）。
 *
 * @param {string} agentId
 * @param {any} agents agents 服务（可能不存在）。
 * @returns {boolean}
 */
export function isRootAgent(agentId, agents) {
    const verdict = rootAgentVerdict(agentId, agents);
    if (verdict.role === 'degraded') {
        warnRootAgentDegrade(verdict);
        return false;
    }
    return verdict.role === 'root';
}

/**
 * 从 GoalView 里挑出**可显示**的字段（字段不可信 → 逐个类型检查，缺就当没有）。
 *
 * @param {any} view 宿主给的 GoalView（可能形状不对）。
 * @returns {{phase: string, roundsStarted: number, activation: string, objective: string, revision: number, maxGoalRounds: number|null, id: string}|null}
 */
export function readNativeGoalState(view) {
    if (!view || typeof view !== 'object') return null;
    const phase = ['active', 'paused', 'blocked', 'complete'].includes(view.phase) ? view.phase : '';
    const activation = ['armed', 'disarmed'].includes(view.activation) ? view.activation : '';
    const roundsStarted = Number.isFinite(Number(view.roundsStarted)) ? Number(view.roundsStarted) : 0;
    const revision = Number.isFinite(Number(view.revision)) ? Number(view.revision) : 0;
    const objective = typeof view.objective === 'string' ? view.objective : '';
    const maxGoalRounds = Number.isFinite(Number(view.maxGoalRounds)) ? Number(view.maxGoalRounds) : null;
    const id = typeof view.id === 'string' ? view.id : '';
    // ★ phase / objective 都没有 → 这不是一条能显示的目标状态（整段不渲染）。
    if (phase === '' && objective === '' && id === '') return null;
    return { phase, activation, roundsStarted, revision, objective, maxGoalRounds, id };
}

/**
 * 按 phase 决定要做什么（**纯函数**，便于测试）。
 *
 * @param {{current: any, objective: string, enabled?: boolean}} input
 *   `current`：当前原生目标的状态（readNativeGoalState 的结果或 null）。
 *   `objective`：看板的目标文本（纯数据）。
 *   `enabled`：开关（关 → 什么都不做）。
 * @returns {{action: 'skip'|'create'|'edit'|'edit-and-resume', reason: string}}
 */
export function planNativeGoalAction({ current, objective, enabled = true } = {}) {
    const text = typeof objective === 'string' ? objective : '';
    if (!enabled) return { action: 'skip', reason: 'disabled' };
    if (!current) return { action: 'create', reason: 'no-native-goal' };
    const phase = current.phase;
    const same = normalizeObjective(current.objective) === normalizeObjective(text);
    if (phase === 'complete') return { action: 'create', reason: 'native-goal-complete' };
    if (phase === 'paused' || phase === 'blocked') {
        return { action: 'edit-and-resume', reason: 'native-goal-stopped' };
    }
    // active（或 phase 读不出来但目标存在）：
    if (same) return { action: 'skip', reason: 'same-objective' };
    return { action: 'edit', reason: 'objective-changed' };
}

/**
 * 把同步结果说成一句人话（工具返回文本里用）。
 *
 * @param {any} result 同步器的返回值。
 * @returns {string}
 */
export function nativeGoalMessage(result) {
    const status = String(result?.status ?? '');
    switch (status) {
        case 'created':
            return '已同步到原生目标（新建，自动续轮驱动已开启）';
        case 'edited':
            return '已同步到原生目标（更新了目标文本）';
        case 'edited-resumed':
            return '已同步到原生目标（更新目标文本并恢复驱动）';
        case 'skipped':
            return `未联动原生目标（${String(result?.reason ?? 'skipped')}）`;
        case 'degraded':
            return `原生目标联动降级：${String(result?.reason ?? 'unknown')}（不影响看板）`;
        default:
            return '未联动原生目标';
    }
}

/**
 * 把「原生目标收尾」的结果说成一句人话（工具返回文本里用）。
 *
 * ★ 口径：**如实说**（这是本插件的老规矩）——
 *   - `completed` → 原生目标已一并结掉（自动续跑随之停止）；
 *   - `skipped`   → 没有可结的（没开同步 / 不是主会话 / 已经是完成态）；
 *   - `degraded`  → 原生侧出问题了 —— **看板已记完成，但原生目标没收尾**。
 *
 * @param {any} result 收尾结果（{ status, reason, phase }）。
 * @returns {string}
 */
export function nativeCompleteMessage(result) {
    const status = String(result?.status ?? '');
    const reason = String(result?.reason ?? '');
    switch (status) {
        case 'completed':
            return '原生目标已一并完成（自动续跑随之停止）';
        case 'skipped':
            return `原生目标未收尾（${reason || 'skipped'}）`;
        case 'degraded':
            return `原生目标收尾降级：${reason || 'unknown'}（看板已记完成，但原生目标还没结）`;
        default:
            return '原生目标未收尾';
    }
}

/**
 * 造一个同步器（**全部容错**：任何一步失败都只降级，不抛穿调用方）。
 *
 * ★ 开关判定口径（**会话开关优先，回退全局默认**）：
 *   - 这个会话**有**显式设置（用户点过按钮）→ 用它（`source: 'session'`）；
 *   - 这个会话**没有**显式设置 → 回退全局 `nativeGoal` 配置（`source: 'default'`）。
 *
 * ★ ★ `goals` / `agents` **可以是服务对象，也可以是「惰性解析器」（函数）**：
 *   插件 `apply` 挂载那一刻宿主服务往往**还没注册**（真机实测缺陷 D）——
 *   把那一刻的结果缓存成常量，服务就永远拿不到。所以这两个参数只用来记
 *   「**怎么取**」，每次真要用的时候再取一次（服务对象的老用法照旧兼容）。
 *
 * @param {{goals?: any, agents?: any, logger?: any, enabled?: boolean, sessionEnabled?: (sessionId: string) => boolean|null, onDecision?: (record: object) => void}} deps
 *   `goals` / `agents`：服务对象，**或**返回服务对象的函数（惰性解析器）。
 * @returns {{
 *   enabled: boolean,
 *   resolveEnabled: (sessionId: string) => {enabled: boolean, source: 'session'|'default'},
 *   sync: (input: {agentId?: string, objective?: string, exec?: any}) => Promise<object>,
 *   readState: (input: {agentId?: string, objective?: string, exec?: any}) => object|null,
 *   complete: (input: {agentId?: string, exec?: any}) => Promise<{status: string, reason: string, view?: any}>,
 *   describeSource: (exec?: any) => 'root'|'member'|'unknown',
 * }}
 */
export function createNativeGoalSync({
    goals = null,
    agents = null,
    logger = console,
    enabled = NATIVE_GOAL_DEFAULT_ENABLED,
    maxGoalRounds = DEFAULT_MAX_GOAL_ROUNDS,
    sessionEnabled = null,
    onDecision = null,
} = {}) {
    /**
     * 惰性取 goals 服务（**每次重新取** —— 它可能晚于本插件才注册）。
     *
     * @returns {any} 服务对象；取不到就是 null。
     */
    const resolveGoals = () => resolveService(goals);
    /**
     * 惰性取 agents 服务（同上）。
     *
     * @returns {any} 服务对象；取不到就是 null。
     */
    const resolveAgents = () => resolveService(agents);
    /**
     * 这个会话到底同步不���步（会话开关优先，回退全局默认）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {{enabled: boolean, source: 'session'|'default'}}
     */
    const resolveEnabled = (sessionId) => {
        if (typeof sessionEnabled === 'function') {
            try {
                const value = sessionEnabled(sessionId);
                if (value === true) return { enabled: true, source: 'session' };
                if (value === false) return { enabled: false, source: 'session' };
            } catch (error) {
                logger?.warn?.(
                    `[dsh-goal-contract] 会话同步开关读取失败（按全局默认处理）: ${error?.message ?? error}`,
                );
            }
        }
        return { enabled: enabled === true, source: 'default' };
    };

    const decide = (record) => {
        try {
            onDecision?.(record);
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 判定记录写入失败（不影响同步）: ${error?.message ?? error}`);
        }
    };

    /**
     * 降级决定**只记一次**（同一个会话 + 同一个原因）——降级一多就把真降级淹了。
     *
     * @param {object} record 判定记录。
     * @param {string} dedupeKey 去重键（会话 + 原因）。
     * @returns {boolean} 这一次是不是真的记下了。
     */
    const degradedDecisionKeys = new Set();
    const decideDegradedOnce = (record, dedupeKey) => {
        const key = String(dedupeKey || record?.reason || '');
        if (degradedDecisionKeys.has(key)) return false;
        degradedDecisionKeys.add(key);
        decide(record);
        return true;
    };

    /**
     * 找到这个会话的**活着的** Agent（查不到就是 null）。
     *
     * @param {string[]} candidates
     * @returns {any}
     */
    const liveAgentOf = (candidates) => {
        const agentsService = resolveAgents();
        if (!agentsService || typeof agentsService.get !== 'function') return null;
        for (const id of candidates) {
            try {
                const agent = agentsService.get(id);
                if (agent) return agent;
            } catch {
                // 查这一个失败就试下一个（都不行就是没有活着的 agent）。
            }
        }
        return null;
    };

    /**
     * 同步一次（声明或修订都用它；幂等：先 get 再决定 create/edit）。
     *
     * @param {{agentId?: string, objective?: string, exec?: any}} input
     * @returns {Promise<object>} 结果（{status, reason?, view?}）。
     */
    const sync = async ({ agentId = '', objective = '', exec = null } = {}) => {
        // ★ 会话开关优先，回退全局默认（这个会话没点过按钮 → 看全局 nativeGoal）。
        const sessionKey = typeof agentId === 'string' && agentId.trim() !== ''
            ? agentId.trim()
            : goalIdOf(exec ?? {});
        const switchState = resolveEnabled(sessionKey);
        // ★ 开关关着 → **一个字节都不碰**（不建、不改、不清、不暂停原生目标）。
        if (!switchState.enabled) return { status: 'skipped', reason: 'disabled' };
        // ★ 服务**这一次现取**（不缓存）：它可能晚于本插件挂载才注册。
        const goalsService = resolveGoals();
        if (!goalsService || typeof goalsService.get !== 'function' || typeof goalsService.create !== 'function') {
            const reason = '宿主没有 goals 服务';
            logger?.warn?.(`[dsh-goal-contract] ${reason}（不联动原生目标，看板照常工作）`);
            // ★ 降级只记一次（同一会话 + 同一原因）——降级一多就把真降级淹了。
            decideDegradedOnce(
                { decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' },
                `${sessionKey}|${reason}`,
            );
            return { status: 'degraded', reason };
        }
        const candidates = agentId ? [agentId] : agentIdCandidates(exec);
        const agent = liveAgentOf(candidates);
        if (!agent) {
            const reason = '拿不到活着的 agent';
            logger?.warn?.(`[dsh-goal-contract] ${reason}（不联动原生目标，看板照常工作）`);
            decideDegradedOnce(
                { decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' },
                `${sessionKey}|${reason}`,
            );
            return { status: 'degraded', reason };
        }
        // ★ 主会话判定：读宿主写在活着的 agent 上的会话头（`agent.session.header`）。
        //   判不了（degraded）→ **降级**：不建原生目标，但**留痕**（哪个会话、因为什么）。
        const verdict = rootAgentVerdict(String(agent?.id ?? ''), resolveAgents());
        if (verdict.role === 'degraded') {
            const reason = `判不了主会话（${verdict.reason}）`;
            logger?.warn?.(`[dsh-goal-contract] ${reason}：${verdict.message}（不联动原生目标，看板照常工作）`);
            // ★ 降级只记一次（同一会话 + 同一原因）——降级一多就把真降级淹了。
            decideDegradedOnce(
                { decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' },
                `${String(agent?.id ?? '')}|${verdict.reason}`,
            );
            return { status: 'degraded', reason, detail: verdict.message };
        }
        // ★ 「只告警、**不拦**」的提示（比如会话头缺 delegationDepth 键）——主会话照常建目标。
        const notice = takeRootAgentNotice(verdict);
        if (notice) logger?.warn?.(notice);
        if (verdict.role !== 'root') {
            // 成员会话不建原生目标（用户拍板：只主会话）。
            return { status: 'skipped', reason: 'not-root-agent' };
        }
        const text = typeof objective === 'string' ? objective : '';
        if (text.trim() === '') {
            return { status: 'skipped', reason: 'empty-objective' };
        }
        try {
            const current = readNativeGoalState(goalsService.get(agent));
            const plan = planNativeGoalAction({ current, objective: text, enabled: switchState.enabled });
            if (plan.action === 'skip') return { status: 'skipped', reason: plan.reason };
            // ★ 自动续轮上限（**配置项**：config.maxGoalRounds，默认 256）。
            //   rounds === null → **不限制**（不传这个字段 → 原生服务按自己的默认走）。
            const roundsField = typeof maxGoalRounds === 'number' && Number.isInteger(maxGoalRounds) && maxGoalRounds > 0
                ? { maxGoalRounds }
                : {};
            if (plan.action === 'create') {
                const view = goalsService.create(agent, { objective: text, ...roundsField });
                return { status: 'created', view: readNativeGoalState(view) };
            }
            if (plan.action === 'edit') {
                const view = goalsService.edit(
                    agent,
                    { id: current.id, revision: current.revision },
                    { objective: text, ...roundsField },
                );
                return { status: 'edited', view: readNativeGoalState(view) };
            }
            // edit-and-resume
            const edited = readNativeGoalState(
                goalsService.edit(
                    agent,
                    { id: current.id, revision: current.revision },
                    { objective: text, ...roundsField },
                ),
            );
            const ref = { id: edited?.id ?? current.id, revision: edited?.revision ?? current.revision };
            const resumed = goalsService.resume(agent, ref);
            return { status: 'edited-resumed', view: readNativeGoalState(resumed) };
        } catch (error) {
            const reason = String(error?.message ?? error);
            logger?.warn?.(`[dsh-goal-contract] 原生目标同步失败（降级，不影响看板）: ${reason}`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' });
            return { status: 'degraded', reason };
        }
    };

    /**
     * 读原生目标的当前状态（给状态路由用；**只读**，不改任一边）。
     *
     * @param {{agentId?: string, objective?: string, exec?: any}} input
     * @returns {object|null} {phase, roundsStarted, activation, objective, revision, maxGoalRounds, mismatch, boardObjective, nativeObjective}
     */
    const readState = ({ agentId = '', objective = '', exec = null } = {}) => {
        const sessionKey = typeof agentId === 'string' && agentId.trim() !== ''
            ? agentId.trim()
            : goalIdOf(exec ?? {});
        // ★ 关着就连**读**都不做（不查原生目标）—— 与「没开同步」一致。
        if (!resolveEnabled(sessionKey).enabled) return null;
        // ★ 服务**这一次现取**（不缓存）：它可能晚于本插件挂载才注册。
        const goalsService = resolveGoals();
        if (!goalsService || typeof goalsService.get !== 'function') return null;
        const candidates = agentId ? [agentId] : agentIdCandidates(exec);
        const agent = liveAgentOf(candidates);
        if (!agent) return null;
        // ★★ 2026-12-01：成员会话**连读都不做** —— 与 sync 的主会话守卫**同一把尺子**。
        //   为什么：readState 是 resyncNativeGoal 的第一步（同步前读一次原生 phase），
        //   而 sync 是在碰 goals 服务**之前**先判主/成员（成员 → skipped/not-root-agent）。
        //   两边口径不一致 → 成员会话为了「读一次原生 phase」先去 goals 服务读一遍
        //   （成员本来就没有原生目标，读了也是白读），还破了「子代理会话一次都不许调原生目标」。
        //   ★ 判不了主会话（degraded）也按「不是主会话」处理：这时原生目标本来也管不了。
        const verdict = rootAgentVerdict(String(agent?.id ?? ''), resolveAgents());
        if (verdict.role !== 'root') return null;
        try {
            const state = readNativeGoalState(goalsService.get(agent));
            if (!state) return null;
            const board = normalizeObjective(objective);
            const native = normalizeObjective(state.objective);
            const mismatch = board !== '' && native !== '' && board !== native;
            return {
                ...state,
                mismatch,
                // 两边各留一段摘要（面板要显示「两边内容」，但别刷屏）。
                boardObjective: board.slice(0, 200),
                nativeObjective: native.slice(0, 200),
            };
        } catch (error) {
            logger?.warn?.(`[dsh-goal-contract] 读原生目标状态失败（按没有状态处理）: ${error?.message ?? error}`);
            return null;
        }
    };

    /**
     * **收尾**原生目标（complete）：把 DSH 原生目标一并结掉。
     *
     * ★ ★ **刻意不看同步开关**（这是本单最关键的一条口径）：
     *   用户原话「你做完了目标是应该选择完成目标而不是取消掉目标同步吧？」
     *   —— 关掉同步**停不下**原生目标的自动续跑：原生目标还在、驱动还开着，
     *   DSH 就会一轮轮自己续下去（用户说的「无限循环无法结束」）。
     *   只有 `goals.complete` 能真正让它停下来。
     *   所以这里是**收尾**，不是**同步**：
     *     - 这个 agent 上**真的有**原生目标 → 把它结掉；
     *     - 没有（压根没开过同步 / 不是主会话）→ **如实说 skipped**，不假装完成。
     *
     * @param {{agentId?: string, exec?: any}} input
     * @returns {Promise<{status: 'completed'|'skipped'|'degraded', reason: string, view?: any}>}
     */
    const complete = async ({ agentId = '', exec = null } = {}) => {
        // ★ 服务**这一次现取**（不缓存）：它可能晚于本插件挂载才注册。
        const goalsService = resolveGoals();
        if (!goalsService || typeof goalsService.get !== 'function' || typeof goalsService.complete !== 'function') {
            const reason = '宿主没有 goals 服务';
            logger?.warn?.(`[dsh-goal-contract] ${reason}（原生目标没收尾，看板的完成记录照写）`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' });
            return { status: 'degraded', reason };
        }
        const candidates = agentId ? [agentId] : agentIdCandidates(exec);
        const agent = liveAgentOf(candidates);
        if (!agent) {
            const reason = '拿不到活着的 agent';
            logger?.warn?.(`[dsh-goal-contract] ${reason}（原生目标没收尾，看板的完成记录照写）`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' });
            return { status: 'degraded', reason };
        }
        // ★ 主会话判定：**判不了（degraded）与成员（member）分开说**，不许混成一个 false。
        //   degraded = 读不到宿主会话头（判不了归属）→ 如实降级 + 留痕；
        //   member   = 确认是子代理会话 → 如实跳过（没有原生目标，不假装完成）。
        const verdict = rootAgentVerdict(String(agent?.id ?? ''), resolveAgents());
        if (verdict.role === 'degraded') {
            const reason = `判不了主会话（${verdict.reason}）`;
            logger?.warn?.(`[dsh-goal-contract] ${reason}：${verdict.message}（原生目标没收尾，看板的完成记录照写）`);
            decideDegradedOnce(
                { decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' },
                `${String(agent?.id ?? '')}|${verdict.reason}`,
            );
            return { status: 'degraded', reason, detail: verdict.message };
        }
        if (verdict.role !== 'root') {
            // 成员会话没有原生目标（如实说，不假装完成）。
            return { status: 'skipped', reason: 'not-root-agent' };
        }
        let current = null;
        try {
            current = readNativeGoalState(goalsService.get(agent));
        } catch (error) {
            const reason = String(error?.message ?? error);
            logger?.warn?.(`[dsh-goal-contract] 读原生目标状态失败（按降级处理）: ${reason}`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' });
            return { status: 'degraded', reason };
        }
        // 没有原生目标 → 没有可结的（**不调 complete**，如实说）。
        if (!current) return { status: 'skipped', reason: 'no-native-goal' };
        // 已经是完成态 → 不重复结（如实说）。
        if (current.phase === 'complete') return { status: 'skipped', reason: 'native-goal-complete' };
        try {
            const view = goalsService.complete(agent, { id: current.id, revision: current.revision });
            return { status: 'completed', view: readNativeGoalState(view) };
        } catch (error) {
            const reason = String(error?.message ?? error);
            logger?.warn?.(`[dsh-goal-contract] 原生目标收尾失败（降级，看板的完成记录照写）: ${reason}`);
            decide({ decision: DECISION_NATIVE_GOAL_DEGRADED, reason, tool: 'goal_lifecycle' });
            return { status: 'degraded', reason };
        }
    };

    /**
     * 这次调用是**主会话**（root）还是**子代理会话**（member）。
     *
     * ★ 拿不到就是 `unknown`（**不许瞎猜**）—— 完成记录里的 `by` 字段用它。
     *
     * @param {any} exec 宿主给的执行上下文。
     * @returns {'root'|'member'|'unknown'}
     */
    const describeSource = (exec = null) => {
        try {
            const agent = liveAgentOf(agentIdCandidates(exec));
            if (!agent) return 'unknown';
            // ★ 判不了（degraded）→ 如实 `unknown`（**不谎称 member**，也不谎称 root）。
            const verdict = rootAgentVerdict(String(agent?.id ?? ''), resolveAgents());
            if (verdict.role === 'degraded') return 'unknown';
            return verdict.role === 'root' ? 'root' : 'member';
        } catch {
            return 'unknown';
        }
    };

    return { enabled, resolveEnabled, sync, readState, complete, describeSource };
}

// ★★ M1（2026-11-09）契约对账硬闸：放行清单与判定**只有一份**（在 rules.js）。
//   工具层从这里再导出一次，是为了让「工具 / 闸 / 测试」三方永远读同一个名单 ——
//   本仓已经因为「两处各写一套清单」翻过车（验收员、runEvidence 都漏过转手）。
export { ACK_GATE_PASS_TOOLS, ACK_GATE_READONLY_TOOLS, ackGateNextStep, judgeAckGate } from './rules.js';

/**
 * 自动子项 id 的前缀（**纯文字验收条目**才有）。
 *
 * @type {string}
 */
export const AUTO_ACCEPTANCE_ITEM_ID_PREFIX = 'auto-';

/**
 * 按标题派生一个**稳定、可复算**的自动子项 id。
 *
 * ★ 为什么按标题派生（而不是按序号）：
 *   序号会随修订漂移（中间插一条，后面全位移）；标题是这条验收的**身份**。
 *   同标题两次解析必得同一个 id（可复算）；标题真变了 id 就跟着变
 *   （与 P0-3a「文本真变了就不许继承旧 ✅」同一条口径）。
 *
 * ★ 零依赖、纯 JS（浏览器那份副本逐字照抄它 → 不许用 node:crypto）。
 *
 * @param {string} title 验收条目的标题。
 * @returns {string} 形如 auto-<16 位十六进制> 的 id。
 */
export function deriveAcceptanceItemId(title) {
    const text = typeof title === 'string' ? title : '';
    // FNV-1a（32 位，两个不同种子）→ 16 位十六进制：够短、够稳、零依赖。
    const fnv = (seed) => {
        let hash = seed >>> 0;
        for (let index = 0; index < text.length; index += 1) {
            hash ^= text.charCodeAt(index);
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash.toString(16).padStart(8, '0');
    };
    return AUTO_ACCEPTANCE_ITEM_ID_PREFIX + fnv(0x811c9dc5) + fnv(0x9dc5811c);
}

/**
 * 一条验收条目的「自动子项」（**只给没有自己里程碑的条目**）。
 *
 * ★ 有自己里程碑的条目**一律不给** —— 老形状（{title, milestones}）的行为
 *   必须一字不变（那是 t83 以来一整串用例钉着的口径）。
 *
 * @param {{title?: string, milestones?: any[]}} item 验收条目。
 * @returns {{id: string, title: string}|null} 自动子项；该条目有自己的里程碑时返回 null。
 */
export function autoAcceptanceItemOf(item) {
    const title = typeof item?.title === 'string' ? item.title : '';
    if (title === '') return null;
    const list = Array.isArray(item?.milestones) ? item.milestones : [];
    if (list.length > 0) return null;
    return { id: deriveAcceptanceItemId(title), title };
}


/**
 * 证据命令输出回给模型时，每路最多留多少字。
 *
 * ★ 为什么要上限：失败的证据命令可能打印几 MB 日志（跑全量测试时很常见），
 *   原样塞进拒绝理由会把模型窗口撑爆，反而看不清真正那行报错。
 *   2000 字足够放下「断言失败 + 堆栈前几层」，又不会淹没下一句该做什么。
 */
export const EVIDENCE_OUTPUT_LIMIT = 2000;

/**
 * **多条证据**失败时，所有失败证据的输出**合计**最多留多少字。
 *
 * ★ 为什么还要一个合计上限：{@link EVIDENCE_OUTPUT_LIMIT} 管的是**每一路**
 *   （stdout 一路、stderr 一路）。多条证据一起失败时，每条各带一份输出，
 *   N 条一起贴出来会按 N 倍撑大模型窗口（真机账本里 41% 的被拒都走这条路）。
 *   ⇒ 合计上限取「**一条证据的额度**」（stdout 2000 + stderr 2000 = 4000），
 *     再按条**均分**给失败的那几条：一条失败时额度全给它，多条失败时平分。
 *
 * ★ 截断用的是**同一个** {@link truncateEvidenceOutput}（同一个上限家族），
 *   不另造第二套截断逻辑；截了会在拒绝理由里**说明截到多少字**。
 */
export const MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT = EVIDENCE_OUTPUT_LIMIT * 2;

/**
 * 截断一段输出（保留**开头**，末尾另留一小段 —— 汇总 / 退出信息通常在末尾）。
 *
 * @param {unknown} text 原始输出。
 * @param {number} [limit] 上限（默认 {@link EVIDENCE_OUTPUT_LIMIT}）。
 * @returns {{text: string, truncated: boolean}} 截断后的文本 + 是否发生截断。
 */
export function truncateEvidenceOutput(text, limit = EVIDENCE_OUTPUT_LIMIT) {
    const raw = typeof text === 'string' ? text : (text === undefined || text === null ? '' : String(text));
    const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : EVIDENCE_OUTPUT_LIMIT;
    if (raw.length <= max) return { text: raw, truncated: false };
    const tailSize = Math.min(200, Math.floor(max / 4));
    const tail = raw.slice(-tailSize);
    const head = raw.slice(0, max - tailSize);
    return {
        text: `${head}\n…（中间省略 ${raw.length - max} 字）…\n${tail}`,
        truncated: true,
    };
}

/**
 * 把一次证据执行的结果整理成「回给调用方的真实输出块」。
 *
 * ★ 三类失败（证据真失败 / 环境性失败 / 超时）**都用它**，回传形状一致：
 *   `{ stdout, stderr, truncated, text }` —— `text` 是拼好的、可直接放进拒绝理由的段落。
 * ★ 注入的执行器可能只给 `output`（没有分开的 stdout / stderr）：退回用 `output`，
 *   但**绝不假装有输出**（真的空就明说「(无输出)」）。
 *
 * @param {{stdout?: unknown, stderr?: unknown, output?: unknown}} run 执行结果。
 * @returns {{stdout: string, stderr: string, truncated: boolean, text: string}}
 */
export function evidenceOutputOf(run = {}) {
    const hasSplit = typeof run?.stdout === 'string' || typeof run?.stderr === 'string';
    const rawOut = hasSplit ? (run?.stdout ?? '') : '';
    const rawErr = hasSplit ? (run?.stderr ?? '') : (run?.output ?? '');
    const out = truncateEvidenceOutput(rawOut);
    const err = truncateEvidenceOutput(rawErr);
    const stdout = out.text.trim();
    const stderr = err.text.trim();
    const text = [
        `stdout：${stdout === '' ? '(无输出)' : stdout}`,
        `stderr：${stderr === '' ? '(无输出)' : stderr}`,
    ].join('\n');
    return { stdout, stderr, truncated: out.truncated || err.truncated, text };
}

/**
 * ★★★ t65：**降级许可的唯一判定口**（模块级导出，只为能被用例直接钉住）。
 *
 * 语义（用户 2026-11-09 的口径）：**本会话 10 分钟内，用户本人真的发过话**才算许可。
 * ★ fail-closed：回调**没注入**（宿主/调用方忘了接线）时返回 false —— 拒绝，绝不静默放行。
 *
 * @param {Function|null} downgradeApproved 由 index.js 注入的查询函数。
 * @param {{goalId: string, reasons: string[]}} request 查询参数。
 * @param {{warn?: Function}} [hooks] 日志出口（查询抛错时留痕，但仍按未许可处理）。
 * @returns {Promise<boolean>}
 */
export async function resolveDowngradeApproval(downgradeApproved, request, hooks = {}) {
    if (typeof downgradeApproved !== 'function') return false;
    try {
        return (await downgradeApproved(request)) === true;
    } catch (error) {
        hooks.warn?.('[dsh-goal-contract] 降级许可查询失败（按未许可处理）: ' + String(error?.message ?? error));
        return false;
    }
}
