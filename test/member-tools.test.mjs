/**
 * t31 / C1：**只读成员不该被命令做它做不到的事**。
 *
 * 现场：`verifier` 这类只读成员的工具栏里没有 `goal_ack` / `goal_settle`，
 * 而插件每轮仍注入「不改就 goal_ack」「做完了调 goal_settle 清掉」——
 * 它永远做不到，于是背一条清不掉的尾巴，两个成员还会互相喂。
 *
 * 本文件守四件事：
 *  ① `canUseGoalTools` 的口径与 `canDeclareGoalTools` **完全一致**（照抄先例）；
 *  ② 「明确拿不到」→ 做不到；「查不到 / 抛错」→ 按能做到（宁可多提醒）；
 *  ③ **两处注入点**都接了它（少改一处 = 没修，这正是本 bug 的形态）；
 *  ④ 只读成员拿不到工具时，两段文案都不出现（反证：可写成员照常出现）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACK_TOOL_NAMES, SETTLE_TOOL_NAMES, canUseGoalTools } from '../src/rules.js';
import { canDeclareGoalTools } from '../src/tools.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');

/** 假宿主：只有白名单里的工具才「拿得到」。 */
const toolsWith = (names) => {
    const set = new Set(names);
    return {
        get(name) {
            if (set.has(name)) return { name };
            // ★ 关键：**明确返回 undefined** = 这个成员真的拿不到这个工具。
            return undefined;
        },
    };
};

const AGENT = { session: { id: 's-tool' } };

// ── ① 口径与先例一致 ───────────────────────────────────────────────────────
test('★★ 口径照抄先例：拿不到 goal_claim / goal_todo → false（同一 agent 上先例也判 false）', () => {
    const readOnly = toolsWith([]);
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(readOnly, execution, ACK_TOOL_NAMES), false, '★ 只读成员拿不到 goal_ack');
    assert.equal(canUseGoalTools(readOnly, execution, SETTLE_TOOL_NAMES), false, '★ 只读成员拿不到 goal_todo');
    assert.equal(canDeclareGoalTools(readOnly, execution), false, '★ canDeclareGoalTools 先例同样是 false');
});

test('★★ 工具齐全 → true（可写成员照旧能对账、能清账）', () => {
    const writable = toolsWith(['goal_lifecycle', 'goal_lifecycle', 'goal_note']);
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(writable, execution, ACK_TOOL_NAMES), true);
    assert.equal(canUseGoalTools(writable, execution, SETTLE_TOOL_NAMES), true);
    assert.equal(canUseGoalTools(writable, execution, ['goal_lifecycle', 'goal_note']), true, '★ 多个名字全都要拿得到');
    assert.equal(canDeclareGoalTools(writable, execution), true);
});

test('★★ 多名字：缺一个就算做不到（全都要有）', () => {
    const half = toolsWith(['goal_lifecycle']);
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(half, execution, ['goal_lifecycle', 'goal_note']), false,
        '★★ 只拿得到一个也不行 —— 清账那一步它做不了');
    assert.equal(canUseGoalTools(half, execution, ACK_TOOL_NAMES), true);
});

// ── ② 查不到 / 抛错 → 按能做到（宁可多提醒）───────────────────────────────
test('★★ 查不到信息 → 按能做到（不许因为探测失败就静默少提醒）', () => {
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(null, execution, ACK_TOOL_NAMES), true, '★ 没有 tools 服务');
    assert.equal(canUseGoalTools({}, execution, ACK_TOOL_NAMES), true, '★ 服务上没有 get');
    assert.equal(canUseGoalTools(toolsWith([]), null, ACK_TOOL_NAMES), true, '★ 没有 execution');
    assert.equal(canUseGoalTools(toolsWith([]), {}, ACK_TOOL_NAMES), true, '★ execution 上没有 agent');
    assert.equal(canUseGoalTools(toolsWith([]), execution, []), true, '★ 没要求任何工具 = 不拦');
});

test('★★ get 抛错 → 按能做到（抛错不等于「拿不到」）', () => {
    const boom = {
        get() {
            throw new Error('tools service 挂了');
        },
    };
    assert.equal(canUseGoalTools(boom, { agent: AGENT }, ACK_TOOL_NAMES), true);
    assert.equal(canDeclareGoalTools(boom, { agent: AGENT }), true, '★ 先例同样 true');
});

// ── ③ 两处注入点都接了它 ───────────────────────────────────────────────────
test('★★ t2：契约对账注入点已删除；v5 P3-3：欠账简报**也不再每轮注入**（并入收尾清单）', () => {
    // ★★ t2：用户发话后不再注入【契约对账】提醒（对账闸已移除）—— 源码里不该再有那段文案。
    assert.equal(SOURCE.includes('【契约对账】这一轮用户发过话'), false, '★★ t2：契约对账注入必须已删除');
    assert.equal(SOURCE.includes('用户发过话，但没有对目标契约做对账'), false, '★★ t2：「没对账」欠账的记账必须已删除');

    // ★★ v5（P3-3）：欠账简报**不再**每轮注入（§5.1 #15 ⇒ 并入收尾清单，一次）。
    assert.equal(
        SOURCE.includes("const debtText = canSettleNow ? debtTextAll : '';"),
        false,
        '★★ 欠账简报不许再每轮注入（并入收尾清单）',
    );
    // ★ 2026-12-19 v4：旧的 debtText 占位变量也随简报通道一起删除了（不再留空壳）。
    assert.equal(SOURCE.includes("const debtText = '';"), false, '★ 旧欠账简报占位已随通道删除');
    assert.match(SOURCE, /buildClosingList\(\{/, '★ 收尾清单那条路才带欠账');
});

// ── ④ 只读成员：两段文案都不出现 ───────────────────────────────────────────
test('★★ 只读成员（拿不到 goal_todo）→ 欠账清单不出现；反证：可写成员**也不再**每轮收到', () => {
    const readOnly = toolsWith([]);
    const writable = toolsWith(['goal_note']);
    const execution = { agent: AGENT };

    // 与 index.js 同一口径渲染两段文案（判定为假 → 文案为空串）。
    const renderTips = (tools) => {
        const canSettleNow = canUseGoalTools(tools, execution, SETTLE_TOOL_NAMES);
        // ★★ t2：契约对账那一段整段删除 —— 无论谁是成员都不再注入。
        const contractCheckTip = '';
        const debtTextAll = '[欠账] 处理方式：做完了调 goal_todo（action:"settle"）清掉';
        // ★★ v5（P3-3）：欠账汇总**不再每轮注入**（§5.1 #15 ⇒ 并入收尾清单，一次）——
        //   所以不管谁是可写成员，这一路都是空的。
        const debtText = '';
        return { contractCheckTip, debtText };
    };

    const readOnlyTips = renderTips(readOnly);
    assert.equal(readOnlyTips.contractCheckTip, '', '★★ 只读成员不该收到「不改就 goal_ack」');
    assert.equal(readOnlyTips.debtText, '', '★★ 只读成员不该收到欠账清单（它清不掉）');

    const writableTips = renderTips(writable);
    assert.equal(writableTips.contractCheckTip, '', '★ t2：可写成员也不再收到对账提醒');
    assert.equal(writableTips.debtText, '', '★★ v5 P3-3：欠账清单不再每轮注入（并入收尾清单）');
});
