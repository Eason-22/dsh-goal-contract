/**
 * ★★★ t181：**教给模型的示例必须真能跑通**（不许「照抄必被拒」）。
 *
 * ★ 为什么要有这道守卫（第八轮审查 R3 的真缺陷）：
 *   `src/rules.js` 的路由闸提示里，那条「新增一条里程碑」的示例原来教模型调
 *   **不存在的短工具名** + 传一个**不在白名单里的键**（`reason`）⇒
 *   模型照抄必然被工具当场拒。审查者实测复现过。
 *   ★ 文案「写得对」不等于「能用」—— 教模型的调用必须是**真能跑通**的调用。
 *
 * ★ 这道守卫怎么判（不是看字符串，是**真跑一遍**）：
 *   ① 从 `routeGatePrompt()` 的真实输出里**抠出**那条示例（不许另抄一份 ——
 *      抄一份就又变成两处会漂）；
 *   ② 把它解析成参数对象（JS 对象字面量语法）；
 *   ③ 拿**真工具 + 真账本**跑一遍 ⇒ 必须成功落库（`status:"milestone_added"`）。
 *
 * ★ 反证（防止这道守卫变成摆设）：
 *   把那条示例加上白名单外的 `reason` 键 ⇒ 必须被当场拒（这正是原来的缺陷）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { routeGatePrompt } from '../src/rules.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 真工具 + 真账本（内存，不碰盘）；批准通道按「用户已点头」放行。 */
function env() {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        userSpokeAtLookup: () => Date.now(),
        appendPendingSettle: () => {},
    });
    return { ledger, byName: new Map(defs.map((one) => [one.name, one])) };
}

/**
 * 从一段文本里抠出 `名字(...)` 这一次调用（括号配平，跳过字符串里的括号）。
 *
 * @param {string} text 文本。
 * @param {string} name 调用名（如 `goal_milestone`）。
 * @returns {string|null} 抠出来的调用表达式；找不到返回 null。
 */
function extractCall(text, name) {
    const start = text.indexOf(name + '(');
    if (start < 0) return null;
    let depth = 0;
    let quote = '';
    for (let i = start; i < text.length; i += 1) {
        const ch = text[i];
        if (quote !== '') {
            if (ch === '\\') { i += 1; continue; }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
        if (ch === '(' || ch === '[' || ch === '{') depth += 1;
        else if (ch === ')' || ch === ']' || ch === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(start, i + 1);
        }
    }
    return null;
}

/** 把 `名字({...})` 抠成参数对象（去掉调用名与外层括号，剩下的就是参数）。 */
function argsOf(call) {
    const inner = call.slice(call.indexOf('(') + 1, call.lastIndexOf(')'));
    // ★ 这是**本仓自己的源码里**的一段字面量（不是用户输入），按 JS 对象字面量解析。
    return new Function(`return (${inner});`)();
}

/** 路由闸「目标已经做完」那一支的提示（新增里程碑的示例在里面）。 */
function completedGatePrompt() {
    return routeGatePrompt({
        userText: '另外再加一个导出功能',
        titles: ['跑通测试'],
        completed: true,
        doneItems: [{ index: 1, title: '跑通测试' }],
    }, 'goal_lifecycle');
}

test('★★★ t181：路由闸提示里那条「新增里程碑」的示例**真能跑通**（照抄就能成功落库）', async () => {
    const prompt = completedGatePrompt();
    const call = extractCall(prompt, 'goal_milestone');
    assert.ok(call, `★ 提示里必须有一条 goal_milestone 的示例（实际提示：\n${prompt}）`);

    const args = argsOf(call);
    assert.equal(args.action, 'add', '★ 示例的动作必须是 add');
    assert.ok(typeof args.title === 'string' && args.title.trim() !== '', '★ 示例必须带 title');

    // ★ 真跑一遍：先声明契约，再照抄示例。
    const { byName } = env();
    const exec = { agent: { session: { id: 's-t181-example' } }, callId: 'call-t181' };
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '把导出功能做完',
        milestones: [{ id: 'm1', title: '跑通测试', acceptance: [{ id: 'a1', claim: '测试全绿' }] }],
    }, exec);

    const added = await byName.get('goal_milestone').execute(args, exec);
    assert.equal(added.ok, true, `★ 示例照抄必须成功（实际回执：${JSON.stringify(added).slice(0, 300)}）`);
    assert.equal(added.status, 'milestone_added', '★ 示例照抄必须真的落库');
});

test('★ t181 反证：示例里加一个白名单外的键（reason）⇒ 必须被当场拒（这就是原来的缺陷）', async () => {
    const { byName } = env();
    const exec = { agent: { session: { id: 's-t181-mut' } }, callId: 'call-t181-mut' };
    await byName.get('goal_lifecycle').execute({
        action: 'declare',
        objective: '反证用',
        milestones: [{ id: 'm1', title: '跑通测试', acceptance: [{ id: 'a1', claim: '测试全绿' }] }],
    }, exec);

    const broken = {
        action: 'add',
        title: '新增的里程碑标题',
        reason: '为什么新增',
    };
    const rejected = await byName.get('goal_milestone').execute(broken, exec);
    assert.notEqual(rejected.ok, true,
        '★ 白名单外的键（reason）必须被拒 —— 当初那条示例就是这么「照抄必被拒」的');
});

test('★ t181：提示里教的所有调用都必须是**现行注册名**（不许出现不存在的短名）', () => {
    const prompt = completedGatePrompt();
    const shortNames = ['goal', 'milestone', 'note', 'ask'];
    for (const name of shortNames) {
        const bad = new RegExp(`(?<![\\w-])${name}\\s*\\(\\s*(?:\\{|action\\b)`, 'u');
        assert.equal(bad.test(prompt), false,
            `★ 提示里不许出现把「${name}」当工具调的写法（当前提示：\n${prompt}）`);
    }
});
