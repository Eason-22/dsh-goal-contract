/**
 * ★★★ v5（0.5.0）/ P3-1：**老欠账（legacy debt）的测试夹具**。
 *
 * ★ 为什么需要它：
 *   0.4.0 的 `goal_todo(action:"owe")`（记一笔欠账）在 4 工具 13 动作之后**没有新家**了 ——
 *   `goal_note(action:"add")` 记的是**未完结事项（note）**，不是欠账；两者是两种东西
 *   （P2-1：note 不分类型、只带 text/cue/source；欠账带 type/evidence/check）。
 *   ⇒ **欠账的写入口随老工具下线**（欠账从此只读兼容，见 t16 / O2）。
 *
 *   但**读侧还在**：goal_note(action:"list") 的欠账投影、goal.status 的 debtsOpen、
 *   收尾闸的「还有 N 条没清欠账」都仍然读老账本里的欠账条目。
 *   ⇒ 凡是**测读侧**的用例（"还有未清欠账时引导问用户要不要开新目标"、
 *   "销掉欠账之后引导消失"……），要造一条欠账就**直接写账本**——
 *   这不是作弊：写侧本来就是「账本里有一条 kind='owe' 的条目」，
 *   工具只是当年往账本里 append 的那只手。
 *
 * ★ 用法：
 *   import { seedLegacyDebt } from './_legacy-debt.mjs';
 *   const debt = await seedLegacyDebt(ledger, SESSION, { content: '把剩下的收尾做完' });
 *   // debt.id / debt.content 都能拿到
 *
 * ★ 条目形状（与 src/debts.js 写侧逐字一致）：
 *   { kind: 'owe', at, debt: { id, type, content, evidence, dueHint, check, source, status } }
 */
import assert from 'node:assert/strict';
// ★ 里程碑挂靠的**落盘载体**：账本对欠账载荷是逐字段白名单的，`debt.milestone` 会被丢掉
//   ⇒ 写入端写进 entry 级 `plain`（「并入验收：<序号或标题>」），读回端解析它。
import { debtMilestoneCarrier } from '../src/debts.js';

/** 老欠账的类型白名单（0.4.0 的四类 + anomaly）。 */
export const LEGACY_DEBT_TYPES = Object.freeze(['promise', 'owed', 'loose-end', 'temp-file']);

/**
 * 往账本里写一条**老欠账**（append-only）。
 *
 * @param {any} ledger 账本（createLedger(...) 的返回值）。
 * @param {string} goalId 目标 id（= 会话 id）。
 * @param {object} [options]
 * @param {string} [options.content] 欠账正文。
 * @param {string} [options.type] 欠账类型（默认 loose-end）。
 * @param {string} [options.evidence] 证据（默认一条本地路径）。
 * @param {string} [options.check] 检查项 id（默认空）。
 * @param {string} [options.source] 来源（默认 model）。
 * @param {number} [options.at] 时刻（默认 Date.now()）。
 * @returns {Promise<object>} 写进去的那条欠账载荷（含 id）。
 */
export async function seedLegacyDebt(ledger, goalId, options = {}) {
    const content = String(options.content ?? '一条还没销的欠账').trim();
    const type = String(options.type ?? 'loose-end').trim();
    assert.ok(LEGACY_DEBT_TYPES.includes(type), `老欠账类型只能是 ${LEGACY_DEBT_TYPES.join(' / ')}（收到：${type}）`);
    const at = Number.isFinite(Number(options.at)) ? Number(options.at) : Date.now();
    // ★ id 必须**每次都不同** —— 同一毫秒里连着记两条会撞 id，
    //   而读侧按 id 归约（撞了就只剩一条，看着像「丢了一条」）。
    const id = `d${at.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const debt = {
        id,
        type,
        content,
        evidence: String(options.evidence ?? 'C:/tmp/dsh-goal-contract-legacy-evidence.txt'),
        dueHint: '',
        check: String(options.check ?? ''),
        source: String(options.source ?? 'model'),
        status: 'open',
    };
    // ★ milestone（这条账挂在哪条验收上）—— 走**落盘载体**（entry 级 plain）：
    //   账本白名单不认 debt.milestone，直接写会在落盘时当场消失（见 src/debts.js 的说明）。
    const milestone = options.milestone === undefined || options.milestone === null
        ? ''
        : String(options.milestone);
    const plain = milestone === '' ? '' : debtMilestoneCarrier(milestone);
    await ledger.append({
        goalId,
        revision: await ledger.currentRevision(goalId),
        at,
        kind: 'owe',
        from: null,
        to: null,
        reason: `记一条欠账：${content}`,
        by: 'model',
        // ★ milestone 载体（空串 = 没挂 → 不写这个字段，账本一个字都不多）。
        ...(plain === '' ? {} : { plain }),
        debt,
    });
    return debt;
}

/**
 * 把一条**老欠账**销掉（append-only：写一条 settle 事实，账本里那条还在，只是状态变了）。
 *
 * ★ 为什么模型侧做不到、夹具能做到：
 *   `goal_note(action:"settle")` 销的是 **note**（kind='note' 的事件流），
 *   销不了 kind='owe' 的老欠账 —— 老欠账的销账入口只剩**面板**（HTTP 路由）。
 *   夹具直接写那条事实条目，等于「用户已经在面板上销了它」。
 *
 * @param {any} ledger 账本。
 * @param {string} goalId 目标 id。
 * @param {string} debtId 要销的那条欠账 id。
 * @param {object} [options]
 * @param {string} [options.action] done / waive / doing / reopen（默认 done）。
 * @param {string} [options.reason] 销账理由。
 * @param {number} [options.at] 时刻。
 * @returns {Promise<void>}
 */
export async function settleLegacyDebt(ledger, goalId, debtId, options = {}) {
    const action = String(options.action ?? 'done').trim();
    assert.ok(['done', 'waive', 'doing', 'reopen'].includes(action), `销账动作只能是 done / waive / doing / reopen（收到：${action}）`);
    const at = Number.isFinite(Number(options.at)) ? Number(options.at) : Date.now();
    const by = String(options.by ?? 'user');
    await ledger.append({
        goalId,
        revision: await ledger.currentRevision(goalId),
        at,
        kind: 'settle',
        from: null,
        to: null,
        reason: String(options.reason ?? '这条已经销掉了'),
        by,
        debt: {
            id: String(debtId ?? ''),
            action,
            // ★ 读侧（src/debts.js 的归约）从**这条条目自己的载荷**里取豁免留痕：
            //   settleHow / waiveReason / waivedBy —— 缺了就归约成空串（不编假理由）。
            ...(options.settleHow ? { settleHow: String(options.settleHow) } : {}),
            ...(options.waiveReason ? { waiveReason: String(options.waiveReason) } : {}),
            ...(options.waivedBy ? { waivedBy: String(options.waivedBy) } : {}),
            ...(options.waivePending === true ? { waivePending: true } : {}),
        },
    });
}
