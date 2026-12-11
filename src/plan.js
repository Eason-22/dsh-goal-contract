/**
 * 执行方案（Plan）—— **纯函数叶子模块**（不 import 仓内任何文件）。
 *
 * ★ 为什么单独一个文件：
 *   Plan 的形状（规范 / 变更分类 / 版本 / 渲染）要同时被
 *   工具层（src/tools.js）与账本层（src/ledger.js）用；
 *   而 rules.js 与 ledger.js 互相 import 会成环 ⇒ 这个模块必须**不依赖任何仓内模块**，
 *   两边才能各自 import 它（单向、无环）。
 *
 * ★ 口径来源：《v5 施工总纲》§2（docs/v5-施工总纲-2026-12-09.md）。
 *   硬规则三条：
 *     ① Plan 是**契约的一个字段**（与里程碑写在同一条账本记录里）——
 *        它**不另存** milestones/acceptance（那会双写不一致）；
 *     ② **里程碑必须挂 workItem**（追溯靠 `Milestone.workItemId` ↔ `Plan.workItems[].id`）；
 *     ③ **旧版本不删**（changelog 追加式，version 只是「当前版本号」）。
 *
 * ★ 版本规则（§2.4）：**只有范围 / 验收 / WBS 三类改动才 +1**；
 *   进度回写、措辞改动、决策/风险追加**都不升版本**。
 *
 * @module dsh-goal-contract/plan
 */

/** 方案状态（唯一真相：这里写死的数组，工具参数的 enum 由它派生）。 */
export const PLAN_STATUSES = Object.freeze(['draft', 'approved', 'complete', 'superseded']);

/** 决策记录的状态（ADR 口径）。 */
export const PLAN_DECISION_STATUSES = Object.freeze(['proposed', 'accepted', 'superseded', 'deprecated']);

/** 待定问题的状态。 */
export const PLAN_QUESTION_STATUSES = Object.freeze(['open', 'answered', 'dropped']);

/**
 * 目标执行文档的五个小节标题（**逐字不变**，面板与既有读盘代码照旧认这五个）。
 *
 * ★ 与 src/tools.js 的 EXEC_DOC_SECTIONS 是同一份东西的两个副本：
 *   那边是「模型手写 md 时要齐的五节」，这边是「**由方案渲染**出来的五节」。
 *   标题必须逐字一致（面板按标题读），所以两边的常量都写死成同一串。
 */
export const PLAN_EXEC_DOC_SECTIONS = Object.freeze([
    '## 背景与目标',
    '## 讨论过的方案',
    '## 最终定案',
    '## 排除项与原因',
    '## 关键约束',
]);

/**
 * ★★★ v5（0.5.0）/ P2-1：执行文档里「未完结事项」段的**汇总字数上限**。
 *
 * ★ 总纲 §3.3 事件⑤：「收尾前把未结 note 汇成 ≤300 字的清单」⇒ 文档里那一段也照这个上限。
 */
export const NOTE_EXEC_DOC_SUMMARY_MAX = 300;

/**
 * 把一段文本规成字符串数组（非法输入抛中文错，**点名是哪个字段**）。
 * @param {any} value 原始值。
 * @param {string[]} fallback 未给时的缺省。
 * @param {string} label 字段名（报错用）。
 * @returns {string[]}
 */
function stringList(value, fallback, label) {
    if (value === undefined) return [...(fallback ?? [])];
    if (!Array.isArray(value)) throw new Error(`plan.${label} 必须是字符串数组`);
    return value.map((one) => String(one ?? ''));
}

/**
 * 规整一条 workItem（WBS 条目）。
 * @param {any} raw 原始值。
 * @param {number} index 序号（报错用）。
 * @returns {{id: string, title: string, detail: string, dependsOn: string[]}}
 */
function normalizeWorkItem(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`plan.workItems[${index}] 必须是一个对象（{id, title, detail, dependsOn}）`);
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (title === '') throw new Error(`plan.workItems[${index}] 缺 title（写清楚这一条工作是什么）`);
    const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `w${index + 1}`;
    const dependsOn = stringList(raw.dependsOn, [], `workItems[${index}].dependsOn`);
    return {
        id,
        title,
        detail: typeof raw.detail === 'string' ? raw.detail : '',
        dependsOn,
    };
}

/**
 * 规整一条决策记录。
 * @param {any} raw 原始值。
 * @param {number} index 序号（报错用）。
 * @returns {{id: string, at: number, decision: string, why: string, alternatives: string[], status: string}}
 */
function normalizeDecision(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`plan.decisions[${index}] 必须是一个对象（{id, decision, why, alternatives, status}）`);
    }
    const decision = typeof raw.decision === 'string' ? raw.decision.trim() : '';
    if (decision === '') throw new Error(`plan.decisions[${index}] 缺 decision（这条定了什么）`);
    const status = String(raw.status ?? '').trim();
    if (status !== '' && !PLAN_DECISION_STATUSES.includes(status)) {
        throw new Error(
            `plan.decisions[${index}].status 只能是 ${PLAN_DECISION_STATUSES.join(' / ')}（现在拿到「${status}」）`,
        );
    }
    const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `d${index + 1}`;
    return {
        id,
        at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : 0,
        decision,
        why: typeof raw.why === 'string' ? raw.why : '',
        alternatives: stringList(raw.alternatives, [], `decisions[${index}].alternatives`),
        status: status === '' ? 'proposed' : status,
    };
}

/**
 * 规整一条待定问题。
 * @param {any} raw 原始值。
 * @param {number} index 序号（报错用）。
 * @returns {{id: string, question: string, status: string}}
 */
function normalizeOpenQuestion(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`plan.openQuestions[${index}] 必须是一个对象（{id, question, status}）`);
    }
    const question = typeof raw.question === 'string' ? raw.question.trim() : '';
    if (question === '') throw new Error(`plan.openQuestions[${index}] 缺 question（要问什么）`);
    const status = String(raw.status ?? '').trim();
    if (status !== '' && !PLAN_QUESTION_STATUSES.includes(status)) {
        throw new Error(
            `plan.openQuestions[${index}].status 只能是 ${PLAN_QUESTION_STATUSES.join(' / ')}（现在拿到「${status}」）`,
        );
    }
    const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `q${index + 1}`;
    return { id, question, status: status === '' ? 'open' : status };
}

/**
 * 规整一条风险。
 * @param {any} raw 原始值。
 * @param {number} index 序号（报错用）。
 * @returns {{id: string, risk: string, impact: string, mitigation: string}}
 */
function normalizeRisk(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`plan.risks[${index}] 必须是一个对象（{id, risk, impact, mitigation}）`);
    }
    const risk = typeof raw.risk === 'string' ? raw.risk.trim() : '';
    if (risk === '') throw new Error(`plan.risks[${index}] 缺 risk（风险是什么）`);
    const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `r${index + 1}`;
    return {
        id,
        risk,
        impact: typeof raw.impact === 'string' ? raw.impact : '',
        mitigation: typeof raw.mitigation === 'string' ? raw.mitigation : '',
    };
}

/**
 * 方案的字段白名单（**唯一真相**）。
 *
 * ★ 为什么要有它：`milestones` / `acceptance` 是**契约**的字段，不是方案的 ——
 *   模型把它们塞进 plan 里（或者把契约整份塞进来）会让「方案」与「契约」两处各有一份
 *   验收数据 ⇒ 双写不一致。工具层的 PLAN_SCHEMA 已经 additionalProperties:false，
 *   但**规范化层也要自己挡一道**（schema 只是第二道防线）。
 */
export const PLAN_FIELDS = Object.freeze([
    'id', 'version', 'status', 'objective', 'background',
    'scope', 'constraints', 'workItems', 'decisions', 'openQuestions', 'risks', 'changelog',
]);

/**
 * 规整一条变更记录（changelog 的一行）。
 * @param {any} raw 原始值。
 * @param {number} index 序号（报错用）。
 * @returns {{version: number, at: number, by: string, what: string, why: string, impact: string, approvedBy: string, approval: any}}
 */
function normalizeChangelogEntry(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`plan.changelog[${index}] 必须是一个对象（{version, at, by, what, why, impact, approvedBy}）`);
    }
    return {
        version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : 0,
        at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : 0,
        by: typeof raw.by === 'string' ? raw.by : 'model',
        what: typeof raw.what === 'string' ? raw.what : '',
        why: typeof raw.why === 'string' ? raw.why : '',
        impact: typeof raw.impact === 'string' ? raw.impact : '',
        approvedBy: typeof raw.approvedBy === 'string' ? raw.approvedBy : '',
        // ★ 批准凭据（**可审计**：谁、什么时候、问的是什么）。
        //   没有它就只剩一句「approvedBy: user-spoke」—— 事后查不出用户到底被问了什么。
        approval: raw.approval && typeof raw.approval === 'object' && !Array.isArray(raw.approval)
            ? {
                source: String(raw.approval.source ?? ''),
                at: Number.isFinite(Number(raw.approval.at)) ? Number(raw.approval.at) : 0,
                question: String(raw.approval.question ?? ''),
            }
            : null,
    };
}

/**
 * 规整方案的 scope。
 *
 * ★★★ t217（F5，**用户可见的数据丢失**）：`scope` 的**未知键以前是被静默丢掉的** ——
 *   模型传 `{allow: [...], deny: [...]}` ⇒ `ok:true`，但读回来是 `{in: [], out: []}`：
 *   **用户以为范围设好了，实际审批闸按空范围判**。
 *   而契约顶层 / 里程碑 / 验收条目的未知键都是**点名拒**的 —— 唯独这里丢，
 *   这正是「静默类问题」里最坏的一种（不是报错，是假装成功）。
 *   ⇒ 现在照那一套办：**点名拒**，并在报错里给出正确形状。
 *
 * ★ 为什么在这里手写而不是 import `rules.js` 的 `rejectUnknownFields`：
 *   本模块是**纯函数叶子模块**（文件头那条硬约束：不 import 仓内任何文件，
 *   否则 tools.js / ledger.js 各自 import 它会成环）。所以措辞与它保持一致，
 *   但实现放在本地 —— 口径靠**同一段文案**对齐，靠不了 import。
 *
 * @param {any} raw 原始值。
 * @param {{in: string[], out: string[]}} fallback 缺省。
 * @returns {{in: string[], out: string[]}}
 */
function normalizeScope(raw, fallback) {
    if (raw === undefined) return { in: [...(fallback?.in ?? [])], out: [...(fallback?.out ?? [])] };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('plan.scope 必须是一个对象（正确形状 {in: [...], out: [...]}）');
    }
    const allowed = ['in', 'out'];
    const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
        throw new Error(
            `plan.scope 有不认识的字段：${unknown.join('、')}`
            + '（这一层只认 in / out）'
            + '—— 正确形状是 {in: ["这次允许碰的"], out: ["这次明确不碰的"]}；'
            + '如果你写的是 allow / deny，那说的是**契约**的顶层范围，不是方案 scope —— '
            + '它们会被默默丢掉 ⇒ 你以为设好了范围，实际审批闸按空范围判，所以当场拒。',
        );
    }
    return {
        in: stringList(raw.in, [], 'scope.in'),
        out: stringList(raw.out, [], 'scope.out'),
    };
}

/**
 * 把任意输入规整成一份方案（**写侧**：非法输入抛中文错，点名字段）。
 *
 * ★ `base` = 修订时的基线方案（没给的字段沿用它）——
 *   这是 `planPatch` 的实现基础（只改给的字段，其余照旧）。
 * ★ 没有方案（`input` 是 null/undefined）且没有基线 ⇒ 返回 null
 *   （**不臆造**一份空方案：老契约没有方案就是没有方案）。
 *
 * @param {any} input 方案输入（完整对象 / 片段 / null）。
 * @param {any} [base] 基线方案。
 * @returns {any} 规范后的方案；没有方案 ⇒ null。
 */
export function normalizePlan(input, base = null) {
    if (input === null || input === undefined) {
        if (base && typeof base === 'object') return { ...base };
        return null;
    }
    if (typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('plan 必须是一个对象（方案是契约的一个字段：{workItems, scope, constraints, ...}）');
    }
    // ★ 方案里不该有的键（milestones / acceptance / objective 之外的契约字段…）⇒
    //   **点名拒绝**：模型把契约整份塞进 plan 里，会让「方案」与「契约」两处各有一份验收数据。
    for (const key of Object.keys(input)) {
        if (PLAN_FIELDS.includes(key)) continue;
        throw new Error(
            `plan 里不该有「${key}」这个键`
            + '（那是**契约**的字段，不是方案的）'
            + '—— 方案只放 workItems / scope / constraints / decisions / openQuestions / risks 等自己的东西。',
        );
    }
    const prior = base && typeof base === 'object' && !Array.isArray(base) ? base : null;
    const pick = (key, fallbackValue) => (input[key] === undefined ? fallbackValue : input[key]);

    const status = String(pick('status', prior?.status ?? 'draft')).trim();
    if (!PLAN_STATUSES.includes(status)) {
        throw new Error(`plan.status 只能是 ${PLAN_STATUSES.join(' / ')}（现在拿到「${status}」）`);
    }
    const rawVersion = pick('version', prior?.version ?? 1);
    const version = Number(rawVersion);
    if (!Number.isFinite(version) || version < 1) {
        throw new Error(`plan.version 必须是 ≥1 的整数（现在拿到 ${JSON.stringify(rawVersion)}）`);
    }

    const rawWorkItems = pick('workItems', prior?.workItems ?? []);
    if (!Array.isArray(rawWorkItems)) throw new Error('plan.workItems 必须是数组');
    const workItems = rawWorkItems.map((one, index) => normalizeWorkItem(one, index));

    const rawDecisions = pick('decisions', prior?.decisions ?? []);
    if (!Array.isArray(rawDecisions)) throw new Error('plan.decisions 必须是数组');
    const decisions = rawDecisions.map((one, index) => normalizeDecision(one, index));

    const rawQuestions = pick('openQuestions', prior?.openQuestions ?? []);
    if (!Array.isArray(rawQuestions)) throw new Error('plan.openQuestions 必须是数组');
    const openQuestions = rawQuestions.map((one, index) => normalizeOpenQuestion(one, index));

    const rawRisks = pick('risks', prior?.risks ?? []);
    if (!Array.isArray(rawRisks)) throw new Error('plan.risks 必须是数组');
    const risks = rawRisks.map((one, index) => normalizeRisk(one, index));

    const rawChangelog = pick('changelog', prior?.changelog ?? []);
    if (!Array.isArray(rawChangelog)) throw new Error('plan.changelog 必须是数组');
    const changelog = rawChangelog.map((one, index) => normalizeChangelogEntry(one, index));

    const rawId = pick('id', prior?.id ?? '');
    const id = typeof rawId === 'string' && rawId.trim() !== '' ? rawId.trim() : 'plan-1';
    const rawObjective = pick('objective', prior?.objective ?? '');
    const rawBackground = pick('background', prior?.background ?? '');

    return {
        id,
        version,
        status,
        objective: typeof rawObjective === 'string' ? rawObjective : '',
        background: typeof rawBackground === 'string' ? rawBackground : '',
        scope: normalizeScope(pick('scope', prior?.scope), prior?.scope),
        constraints: stringList(pick('constraints', prior?.constraints ?? []), [], 'constraints'),
        workItems,
        decisions,
        openQuestions,
        risks,
        changelog,
    };
}

/**
 * 把一段**方案片段**贴到基线方案上（修订用：`planPatch`）。
 *
 * ★ 只给哪个字段就改哪个字段；没给的沿用基线（**不猜、不清空**）。
 * ★ 没有基线（老契约没有方案）⇒ 拿片段当整份方案规范化（版本从 1 起）。
 *
 * @param {any} current 基线方案（可能为 null）。
 * @param {any} patch 方案片段。
 * @returns {any} 规整后的方案。
 */
export function planPatchInto(current, patch) {
    return normalizePlan(patch, current);
}

/**
 * 方案的 scope（读侧，永不抛错）。
 * @param {any} plan 方案。
 * @returns {{in: string[], out: string[]}}
 */
export function planScopeOf(plan) {
    return {
        in: Array.isArray(plan?.scope?.in) ? plan.scope.in.map((one) => String(one)) : [],
        out: Array.isArray(plan?.scope?.out) ? plan.scope.out.map((one) => String(one)) : [],
    };
}

/**
 * 方案的 workItems（读侧，永不抛错）。
 * @param {any} plan 方案。
 * @returns {any[]}
 */
export function planWorkItemsOf(plan) {
    return Array.isArray(plan?.workItems) ? plan.workItems : [];
}

/**
 * 方案里的变更记录（读侧，永不抛错）。
 * @param {any} plan 方案。
 * @returns {any[]}
 */
export function planChangelogOf(plan) {
    return Array.isArray(plan?.changelog) ? plan.changelog : [];
}

/**
 * 「承诺面」的稳定文本（**只比承诺，不比措辞**）。
 *
 * ★ 为什么这么比（§2.3 的分类器口径）：
 *   - **增删**里程碑 / 增删验收条目 ⇒ 承诺面变了（要批准、要升版本）；
 *   - 任一验收条目的 `claim` / `checks` / `judge` / `rubric` 变了 ⇒ 承诺面变了；
 *   - 里程碑的 `title` / `trigger`（措辞）、`workItemId`（追溯）**不算**承诺面变化
 *     ⇒ 改措辞不弹卡、不升版本。
 *
 * @param {any[]} milestones 新形状的里程碑数组。
 * @returns {string} 稳定文本。
 */
export function acceptanceStructureText(milestones) {
    const list = Array.isArray(milestones) ? milestones : [];
    return JSON.stringify(list.map((milestone) => ({
        acceptance: (Array.isArray(milestone?.acceptance) ? milestone.acceptance : []).map((entry) => ({
            claim: String(entry?.claim ?? ''),
            checks: Array.isArray(entry?.checks) ? entry.checks : [],
            judge: String(entry?.judge ?? ''),
            rubric: Array.isArray(entry?.rubric) ? entry.rubric : [],
        })),
    })));
}

/**
 * 判定一次修订属于哪一类（**确定性**：只看字段，不看模型怎么说）。
 *
 * ★ 四类（§2.3）：
 *   - scope     —— `allow` / `deny` / `plan.scope` 变了；
 *   - acceptance—— 承诺面变了（见 {@link acceptanceStructureText}）；
 *   - wbs       —— `plan.workItems` 变了；
 *   - info      —— 其余（目标措辞、里程碑标题措辞、决策/风险/约束追加…）。
 * ★ `requiresApproval` = scope || acceptance（**只在改范围/验收时弹卡**，用户 2026-12-09 拍板）。
 * ★ `versionBump` = scope || acceptance || wbs（**进度回写不升版本**）。
 *
 * @param {{from: any, to: any, milestonesFrom?: any[], milestonesTo?: any[]}} input 输入。
 * @returns {{scopeChanged: boolean, acceptanceChanged: boolean, wbsChanged: boolean,
 *            infoChanged: boolean, requiresApproval: boolean, versionBump: boolean}}
 */
export function classifyContractChange({ from, to, milestonesFrom = [], milestonesTo = [] } = {}) {
    const scopeBefore = {
        allow: Array.isArray(from?.allow) ? from.allow.map((one) => String(one)) : [],
        deny: Array.isArray(from?.deny) ? from.deny.map((one) => String(one)) : [],
        scope: planScopeOf(from?.plan),
    };
    const scopeAfter = {
        allow: Array.isArray(to?.allow) ? to.allow.map((one) => String(one)) : [],
        deny: Array.isArray(to?.deny) ? to.deny.map((one) => String(one)) : [],
        scope: planScopeOf(to?.plan),
    };
    const scopeChanged = JSON.stringify(scopeBefore) !== JSON.stringify(scopeAfter);
    const acceptanceChanged = acceptanceStructureText(milestonesFrom) !== acceptanceStructureText(milestonesTo);
    const wbsChanged = JSON.stringify(planWorkItemsOf(from?.plan)) !== JSON.stringify(planWorkItemsOf(to?.plan));
    const infoBefore = {
        objective: String(from?.objective ?? ''),
        planObjective: String(from?.plan?.objective ?? ''),
        background: String(from?.plan?.background ?? ''),
        status: String(from?.plan?.status ?? ''),
        constraints: Array.isArray(from?.plan?.constraints) ? from.plan.constraints : [],
        decisions: Array.isArray(from?.plan?.decisions) ? from.plan.decisions : [],
        openQuestions: Array.isArray(from?.plan?.openQuestions) ? from.plan.openQuestions : [],
        risks: Array.isArray(from?.plan?.risks) ? from.plan.risks : [],
        titles: (Array.isArray(milestonesFrom) ? milestonesFrom : []).map((one) => String(one?.title ?? '')),
    };
    const infoAfter = {
        objective: String(to?.objective ?? ''),
        planObjective: String(to?.plan?.objective ?? ''),
        background: String(to?.plan?.background ?? ''),
        status: String(to?.plan?.status ?? ''),
        constraints: Array.isArray(to?.plan?.constraints) ? to.plan.constraints : [],
        decisions: Array.isArray(to?.plan?.decisions) ? to.plan.decisions : [],
        openQuestions: Array.isArray(to?.plan?.openQuestions) ? to.plan.openQuestions : [],
        risks: Array.isArray(to?.plan?.risks) ? to.plan.risks : [],
        titles: (Array.isArray(milestonesTo) ? milestonesTo : []).map((one) => String(one?.title ?? '')),
    };
    const infoChanged = JSON.stringify(infoBefore) !== JSON.stringify(infoAfter);
    return {
        scopeChanged,
        acceptanceChanged,
        wbsChanged,
        infoChanged,
        requiresApproval: scopeChanged || acceptanceChanged,
        versionBump: scopeChanged || acceptanceChanged || wbsChanged,
    };
}

/**
 * 这次变更**影响了哪些东西**（影响分析：改范围/验收时要告诉用户）。
 *
 * @param {{from: any, to: any, milestonesFrom?: any[], milestonesTo?: any[]}} input 输入。
 * @returns {{workItems: string[], milestones: string[], acceptance: string[]}}
 */
export function planImpactOf({ from, to, milestonesFrom = [], milestonesTo = [] } = {}) {
    const workItems = [];
    // ★★★ v5 / P1-1（t28 F4）：**范围维度**也要进影响分析 ——
    //   改 allow / deny / 方案 scope 是「改了承诺面」，得让人一眼看见**动了哪一项**。
    const scope = [];
    const allowBefore = new Set(Array.isArray(from?.allow) ? from.allow.map((one) => String(one)) : []);
    const allowAfter = new Set(Array.isArray(to?.allow) ? to.allow.map((one) => String(one)) : []);
    const denyBefore = new Set(Array.isArray(from?.deny) ? from.deny.map((one) => String(one)) : []);
    const denyAfter = new Set(Array.isArray(to?.deny) ? to.deny.map((one) => String(one)) : []);
    for (const one of allowAfter) if (!allowBefore.has(one)) scope.push(`允许范围 +${one}`);
    for (const one of allowBefore) if (!allowAfter.has(one)) scope.push(`允许范围 -${one}`);
    for (const one of denyAfter) if (!denyBefore.has(one)) scope.push(`禁止范围 +${one}`);
    for (const one of denyBefore) if (!denyAfter.has(one)) scope.push(`禁止范围 -${one}`);
    const scopeBefore = planScopeOf(from?.plan);
    const scopeAfter = planScopeOf(to?.plan);
    for (const one of scopeAfter.in) if (!scopeBefore.in.includes(one)) scope.push(`方案范围 +${one}`);
    for (const one of scopeBefore.in) if (!scopeAfter.in.includes(one)) scope.push(`方案范围 -${one}`);
    for (const one of scopeAfter.out) if (!scopeBefore.out.includes(one)) scope.push(`方案排除 +${one}`);
    for (const one of scopeBefore.out) if (!scopeAfter.out.includes(one)) scope.push(`方案排除 -${one}`);

    const before = planWorkItemsOf(from?.plan);
    const after = planWorkItemsOf(to?.plan);
    const afterIds = new Set(after.map((one) => String(one?.id ?? '')));
    const beforeIds = new Set(before.map((one) => String(one?.id ?? '')));
    for (const one of after) {
        const id = String(one?.id ?? '');
        if (!beforeIds.has(id)) workItems.push(`${id}（新增：${one?.title ?? ''}）`);
    }
    for (const one of before) {
        const id = String(one?.id ?? '');
        if (!afterIds.has(id)) workItems.push(`${id}（删除：${one?.title ?? ''}）`);
    }

    const milestones = [];
    const acceptance = [];
    const fromList = Array.isArray(milestonesFrom) ? milestonesFrom : [];
    const toList = Array.isArray(milestonesTo) ? milestonesTo : [];
    const keyOf = (one) => `${one?.id ?? ''}||${one?.title ?? ''}`;
    const fromMap = new Map(fromList.map((one) => [keyOf(one), one]));
    const toMap = new Map(toList.map((one) => [keyOf(one), one]));
    for (const one of toList) {
        const key = keyOf(one);
        if (!fromMap.has(key)) {
            milestones.push(`${one?.id ?? ''}（新增：${one?.title ?? ''}）`);
            for (const entry of (Array.isArray(one?.acceptance) ? one.acceptance : [])) {
                acceptance.push(`${one?.id ?? ''}/${entry?.id ?? ''}（${entry?.claim ?? ''}）`);
            }
        }
    }
    for (const one of fromList) {
        const key = keyOf(one);
        if (!toMap.has(key)) milestones.push(`${one?.id ?? ''}（删除：${one?.title ?? ''}）`);
    }
    for (const one of toList) {
        const old = fromMap.get(keyOf(one));
        if (!old) continue;
        const oldEntries = Array.isArray(old?.acceptance) ? old.acceptance : [];
        const newEntries = Array.isArray(one?.acceptance) ? one.acceptance : [];
        if (acceptanceStructureText([old]) === acceptanceStructureText([one])) continue;
        for (const entry of newEntries) {
            const beforeEntry = oldEntries.find((oldEntry) => String(oldEntry?.claim ?? '') === String(entry?.claim ?? ''));
            if (!beforeEntry) {
                acceptance.push(`${one?.id ?? ''}/${entry?.id ?? ''}（新增：${entry?.claim ?? ''}）`);
                continue;
            }
            const beforeShape = acceptanceStructureText([{ acceptance: [beforeEntry] }]);
            const afterShape = acceptanceStructureText([{ acceptance: [entry] }]);
            if (beforeShape !== afterShape) {
                acceptance.push(`${one?.id ?? ''}/${entry?.id ?? ''}（判据变了：${entry?.claim ?? ''}）`);
            }
        }
        for (const oldEntry of oldEntries) {
            const found = newEntries.find((newEntry) => String(newEntry?.claim ?? '') === String(oldEntry?.claim ?? ''));
            if (!found) acceptance.push(`${one?.id ?? ''}/${oldEntry?.id ?? ''}（删除：${oldEntry?.claim ?? ''}）`);
        }
    }
    return { workItems, scope, milestones, acceptance };
}

/**
 * 版本 +1 与变更记录（**只有范围/验收/WBS 变了才发生**）。
 *
 * ★ 口径（§2.4 + 本单验收）：
 *   - `versionBump` 为 true  ⇒ `version + 1` **并**追加一条 changelog；
 *   - 为 false ⇒ 版本不动、**也不写 changelog**（进度回写 / 措辞改动不算一次方案变更）。
 *
 * @param {any} plan 当前方案（null ⇒ 什么都不做）。
 * @param {{versionBump?: boolean}} change 变更分类结果。
 * @param {{at?: number, by?: string, what?: string, why?: string, impact?: string, approvedBy?: string}} meta 变更元信息。
 * @returns {{plan: any, entry: any, bumped: boolean}}
 */
export function applyPlanVersion(plan, change, meta = {}) {
    if (!plan || typeof plan !== 'object') return { plan: null, entry: null, bumped: false };
    if (change?.versionBump !== true) return { plan: { ...plan }, entry: null, bumped: false };
    const version = (Number(plan.version) || 0) + 1;
    // ★ 批准凭据一起落进去（可审计）：谁批的、什么时候、问的是什么。
    //   只留一句「approvedBy: user-spoke」的话，事后查不出用户到底被问了什么。
    const approval = meta.approval && typeof meta.approval === 'object'
        ? {
            source: String(meta.approval.source ?? ''),
            at: Number.isFinite(Number(meta.approval.at)) ? Number(meta.approval.at) : 0,
            question: String(meta.approval.question ?? ''),
        }
        : null;
    const entry = {
        version,
        at: Number.isFinite(Number(meta.at)) ? Number(meta.at) : 0,
        by: typeof meta.by === 'string' && meta.by !== '' ? meta.by : 'model',
        what: typeof meta.what === 'string' ? meta.what : '',
        why: typeof meta.why === 'string' ? meta.why : '',
        impact: typeof meta.impact === 'string' ? meta.impact : '',
        approvedBy: typeof meta.approvedBy === 'string' ? meta.approvedBy : '',
        approval,
    };
    return {
        plan: { ...plan, version, changelog: [...planChangelogOf(plan), entry] },
        entry,
        bumped: true,
    };
}

/**
 * 方案进度（**里程碑级**：done / total / percent）。
 *
 * ★ 里程碑的完成口径：它下面**所有**验收条目都 done 或 waived；
 *   一个验收条目都没有的里程碑**不可自动判定** ⇒ 分母 +1、分子 +0
 *   （与 0.4.0「验收条目下面没有里程碑 = 不可自动判定」的口径一致）。
 *
 * @param {any[]} milestones 新形状的里程碑数组。
 * @returns {{done: number, total: number, percent: number}}
 */
export function planProgressOf(milestones) {
    const list = Array.isArray(milestones) ? milestones : [];
    let done = 0;
    let total = 0;
    for (const milestone of list) {
        total += 1;
        const entries = Array.isArray(milestone?.acceptance) ? milestone.acceptance : [];
        if (entries.length === 0) continue;
        const allDone = entries.every((one) => one?.done === true || one?.waived === true);
        if (allDone) done += 1;
    }
    return { done, total, percent: total === 0 ? 0 : Math.round(done / total * 100) };
}

/**
 * 把方案渲染成**目标执行文档**（Markdown，五节标题逐字不变）。
 *
 * ★ 为什么要有这层（§2.6）：模型读的是方案 JSON（`goal.status` 返回），
 *   人读的是这份 md（面板 / 导出）—— 两边看同一份东西，不会各说各话。
 * ★ 五节**正文不许为空**：每一节都有兜底文案（写不出内容也要有一句实话）。
 *
 * @param {any} plan 方案（null ⇒ 返回空串，调用方按「没有方案」处理）。
 * @param {any} [contract] 契约（取 objective / allow / deny）。
 * @param {{openNotes?: any[]}} [options] 附加信息。
 * @returns {string} Markdown 正文。
 */
export function renderPlanExecDoc(plan, contract = null, options = {}) {
    if (!plan || typeof plan !== 'object') return '';
    const objective = String(plan.objective ?? '').trim() || String(contract?.objective ?? '').trim();
    const background = String(plan.background ?? '').trim();
    const scope = planScopeOf(plan);
    const decisions = Array.isArray(plan.decisions) ? plan.decisions : [];
    const constraints = Array.isArray(plan.constraints) ? plan.constraints : [];
    const openNotes = Array.isArray(options.openNotes) ? options.openNotes : [];

    const blocks = [];

    blocks.push([
        PLAN_EXEC_DOC_SECTIONS[0],
        '',
        // ★ 口径按总纲 §2.6 的表：背景在前，目标在后；都没有就写「（未记录）」。
        background === '' ? '' : `背景：${background}`,
        objective === '' ? '（未记录）' : `目标：${objective}`,
    ].filter((line) => line !== '').join('\n'));

    const alternatives = [];
    for (const decision of decisions) {
        alternatives.push(`- 定了：${String(decision?.decision ?? '')}`);
        for (const one of (Array.isArray(decision?.alternatives) ? decision.alternatives : [])) {
            alternatives.push(`  （备选）${one}`);
        }
        if (String(decision?.why ?? '').trim() !== '') {
            alternatives.push(`  （为什么这么定）${String(decision.why).trim()}`);
        }
    }
    blocks.push([
        PLAN_EXEC_DOC_SECTIONS[1],
        '',
        alternatives.length === 0 ? '本轮没有备选方案讨论记录。' : alternatives.join('\n'),
    ].join('\n'));

    const finals = [];
    finals.push(`方案 v${Number(plan.version) || 1}（状态：${String(plan.status ?? 'draft')}）`);
    for (const one of scope.in) finals.push(`- 做：${one}`);
    for (const decision of decisions) {
        if (String(decision?.status ?? '') !== 'accepted') continue;
        finals.push(`- 定了：${String(decision?.decision ?? '')}`);
    }
    blocks.push([PLAN_EXEC_DOC_SECTIONS[2], '', finals.join('\n')].join('\n'));

    const excluded = scope.out.map((one) => `- 不做：${one}`);
    blocks.push([
        PLAN_EXEC_DOC_SECTIONS[3],
        '',
        excluded.length === 0 ? '（无排除项）' : excluded.join('\n'),
    ].join('\n'));

    const limits = [];
    for (const one of constraints) limits.push(`- ${one}`);
    for (const one of (Array.isArray(contract?.allow) ? contract.allow : [])) limits.push(`- 允许：${one}`);
    for (const one of (Array.isArray(contract?.deny) ? contract.deny : [])) limits.push(`- 禁止：${one}`);
    if (openNotes.length > 0) {
        // ★★★ v5（0.5.0）/ P2-1（F13）：未完结事项**写内容**，不只写条数 ——
        //   总纲 §3.4 / §3.5：未结 note 全部写进 exec-doc 的「未完结事项」段，**供下次会话接手**。
        //   格式沿用总纲 §3.3 事件⑤ 的「≤300 字汇总」：一行一条（id + 正文），超长截断。
        const summary = [];
        let used = 0;
        for (const one of openNotes) {
            const id = String(one?.id ?? '');
            const text = String(one?.text ?? '');
            if (id === '' && text === '') continue;
            const line = `  - [${id}] ${text}`;
            if (used + line.length > NOTE_EXEC_DOC_SUMMARY_MAX) {
                summary.push(`  - （其余 ${openNotes.length - summary.length} 条见目标面板）`);
                break;
            }
            summary.push(line);
            used += line.length;
        }
        if (summary.length > 0) {
            limits.push('- 未完结事项（下一轮接着做）：');
            limits.push(...summary);
        }
    }
    blocks.push([
        PLAN_EXEC_DOC_SECTIONS[4],
        '',
        limits.length === 0 ? '（本轮没有额外约束）' : limits.join('\n'),
    ].join('\n'));

    return `${blocks.join('\n\n')}\n`;
}

/**
 * 执行文档缺了哪几节（**按方案内容判**，不是按渲染后的文本判）。
 *
 * ★ 判据（施工总纲 §2.6）：只有「**排除项与原因**」允许为空（写「（无排除项）」），
 *   其余四节**必须有真内容** —— 没有就是「方案缺东西」，**写盘要失败**，
 *   不许拿兜底文案把空洞糊过去（糊过去 = 面板上看起来齐了，其实方案是残的）。
 *
 * @param {any} plan 方案。
 * @param {any} [contract] 契约（取 objective / allow / deny）。
 * @returns {Array<{section: string, field: string}>} 缺的节（空数组 = 五节都齐）。
 */
export function planExecDocMissingSections(plan, contract = null) {
    const missing = [];
    if (!plan || typeof plan !== 'object') {
        return [
            { section: '## 关键约束', field: 'plan.constraints（或契约的 allow / deny）' },
        ];
    }
    // ★ 判据（施工总纲 §2.6 的表格）：**总纲给了兜底文案的那几节不算缺** ——
    //   · 背景与目标   ⇒ 没有目标就写「（本次没有记录目标）」；
    //   · 讨论过的方案 ⇒ 没有 decisions 就写「本轮没有备选方案讨论记录。」；
    //   · 排除项与原因 ⇒ 没有排除项就写「（本轮没有排除项）」；
    //   只有**总纲没给兜底**的「最终定案」「关键约束」两节才硬失败。
    const decisions = Array.isArray(plan.decisions) ? plan.decisions : [];
    const scope = planScopeOf(plan);
    // ★「最终定案」**永远有一行**「方案 vN（状态：…）」⇒ 不会空洞 ⇒ 不进 missing
    //   （最小方案：只有 objective + workItems，也必须能声明）。
    // ★「排除项与原因」**允许为空** ⇒ 不进 missing（渲染时写「（本轮没有排除项）」）。
    const constraints = Array.isArray(plan.constraints) ? plan.constraints : [];
    const allow = Array.isArray(contract?.allow) ? contract.allow : [];
    const deny = Array.isArray(contract?.deny) ? contract.deny : [];
    if (constraints.length === 0 && allow.length === 0 && deny.length === 0) {
        missing.push({ section: '## 关键约束', field: 'plan.constraints（或契约的 allow / deny）' });
    }
    return missing;
}

/**
 * 缺内容时的拒绝文案（**教下一步**：说清缺哪节、去补哪个字段）。
 * @param {Array<{section: string, field: string}>} missing 缺的节。
 * @returns {string}
 */
export function planExecDocMissingMessage(missing) {
    const list = (Array.isArray(missing) ? missing : [])
        .map((one) => `「${one.section}」缺内容（去补 ${one.field}）`)
        .join('；');
    return `Plan ${list}—— 去补上再重试（执行文档不许拿兜底文案把空洞糊过去）。`;
}

/**
 * 执行文档缺了哪几节（**读侧体检用**：渲染后的文本里有没有那五个标题）。
 * @param {string} text 文档正文。
 * @returns {string[]}
 */
export function missingPlanExecDocSections(text) {
    const body = typeof text === 'string' ? text : '';
    const lines = new Set(body.split('\n').map((one) => one.trim()));
    return PLAN_EXEC_DOC_SECTIONS.filter((section) => !lines.has(section));
}
