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
test('★★ 口径照抄先例：拿不到 goal_ack / goal_settle → false（同一 agent 上先例也判 false）', () => {
    const readOnly = toolsWith([]);
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(readOnly, execution, ACK_TOOL_NAMES), false, '★ 只读成员拿不到 goal_ack');
    assert.equal(canUseGoalTools(readOnly, execution, SETTLE_TOOL_NAMES), false, '★ 只读成员拿不到 goal_settle');
    assert.equal(canDeclareGoalTools(readOnly, execution), false, '★ canDeclareGoalTools 先例同样是 false');
});

test('★★ 工具齐全 → true（可写成员照旧能对账、能清账）', () => {
    const writable = toolsWith(['goal_declare', 'goal_ack', 'goal_settle']);
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(writable, execution, ACK_TOOL_NAMES), true);
    assert.equal(canUseGoalTools(writable, execution, SETTLE_TOOL_NAMES), true);
    assert.equal(canUseGoalTools(writable, execution, ['goal_ack', 'goal_settle']), true, '★ 多个名字全都要拿得到');
    assert.equal(canDeclareGoalTools(writable, execution), true);
});

test('★★ 多名字：缺一个就算做不到（全都要有）', () => {
    const half = toolsWith(['goal_ack']);
    const execution = { agent: AGENT };
    assert.equal(canUseGoalTools(half, execution, ['goal_ack', 'goal_settle']), false,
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
test('★★ 两处注入点都接了 canUseGoalTools（少改一处 = 没修）', () => {
    const ackIndex = SOURCE.indexOf('【契约对账】这一轮用户发过话');
    assert.ok(ackIndex > 0, '★ 找不到契约对账文案');
    const ackWindow = SOURCE.slice(Math.max(0, ackIndex - 1500), ackIndex + 400);
    assert.match(ackWindow, /canUseGoalTools\(/, '★★ 契约对账注入没接 canUseGoalTools');
    assert.match(ackWindow, /ACK_TOOL_NAMES/, '★★ 契约对账注入没用 goal_ack 的名字表');
    assert.match(ackWindow, /if \(isUserTurn && canAckNow\) \{/, '★★ 只读成员仍会被要求对账');

    const debtIndex = SOURCE.indexOf('buildDebtBriefing(pending)');
    assert.ok(debtIndex > 0, '★ 找不到欠账简报');
    const debtWindow = SOURCE.slice(Math.max(0, debtIndex - 900), debtIndex + 400);
    assert.match(debtWindow, /canUseGoalTools\(/, '★★ 欠账提醒注入没接 canUseGoalTools');
    assert.match(debtWindow, /SETTLE_TOOL_NAMES/, '★★ 欠账提醒注入没用 goal_settle 的名字表');
    assert.match(debtWindow, /const debtText = canSettleNow \? debtTextAll : '';/, '★★ 清不掉欠账的成员仍会收到欠账清单');
});

// ── ④ 只读成员：两段文案都不出现 ───────────────────────────────────────────
test('★★ 只读成员（拿不到两个工具）→ 两段注入都不出现；反证：可写成员两段都出现', () => {
    const readOnly = toolsWith([]);
    const writable = toolsWith(['goal_ack', 'goal_settle']);
    const execution = { agent: AGENT };

    // 与 index.js 同一口径渲染两段文案（判定为假 → 文案为空串）。
    const renderTips = (tools) => {
        const canAckNow = canUseGoalTools(tools, execution, ACK_TOOL_NAMES);
        const canSettleNow = canUseGoalTools(tools, execution, SETTLE_TOOL_NAMES);
        const contractCheckTip = canAckNow
            ? '【契约对账】这一轮用户发过话：先确认目标契约是否仍然准确 ——'
                + '要改就 goal_amend（带理由），不改就 goal_ack（说明为什么仍然准确）。'
            : '';
        const debtTextAll = '[欠账] 处理方式：做完了调 goal_settle 清掉';
        const debtText = canSettleNow ? debtTextAll : '';
        return { contractCheckTip, debtText };
    };

    const readOnlyTips = renderTips(readOnly);
    assert.equal(readOnlyTips.contractCheckTip, '', '★★ 只读成员不该收到「不改就 goal_ack」');
    assert.equal(readOnlyTips.debtText, '', '★★ 只读成员不该收到欠账清单（它清不掉）');

    const writableTips = renderTips(writable);
    assert.match(writableTips.contractCheckTip, /goal_ack/, '★ 反证：可写成员仍收到对账提醒');
    assert.match(writableTips.debtText, /goal_settle/, '★ 反证：可写成员仍收到欠账清账指引');
});
