/**
 * ★★★ v5（0.5.0）/ P3-1：**目标文本的长度口径**（老 goal_route(replace/append) → goal_lifecycle(action:"amend")）。
 *
 * ★ 前身：`goal-route-replace-length.test.mjs`（老 replaceText 的 100 码点上限）。
 *   v5 归位表：replace / append 两个路由动作**下线** ⇒ 那道「replaceText ≤ 100 码点」的闸
 *   随它们一起下线（那是**路由动作**的长度口径，不是目标文本本身的口径）。
 *
 * ★ 新口径（本文件钉的）：
 *   · `replace` / `append` 两个 action **不再暴露**；
 *   · 整段替换目标走 **goal_lifecycle(action:"amend") + objective**；
 *   · objective **没有 100 码点的硬上限**（码点算，不是 .length —— 100 个 emoji 仍是 100 个码点）；
 *   · 只加不删走 **appendMilestones**（同样不受那道老闸管）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const REASON = '用户明确要求把目标整段换掉';

function makeTools(ledger) {
    return buildGoalToolDefinitions({
        ledger,
        // ★ 改验收/改范围要用户批准（闸只认宿主记录的那一份）⇒ 这里注入「用户点头了」。
        downgradeApproved: async () => true,
    });
}

test('★★ t32：老 replace / append 动作已下线（action 枚举里不许再有）', () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const actions = tool?.parameters?.properties?.action?.enum ?? [];
    assert.ok(!actions.includes('replace'), '★ replace 已下线');
    assert.ok(!actions.includes('append'), '★ append 已下线');
    assert.ok(
        tool?.parameters?.properties?.objective,
        '★ 整段替换目标的新入口是 objective（goal_lifecycle(action:"amend")）',
    );
});

test('★★ t32：正好 100 个汉字 → 放行，目标就等于它（码点算）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-t32-a' } } };
    await tool.execute({ action: 'declare', objective: '旧目标', acceptance: ['一条'] }, exec);

    const exactly100 = '汉'.repeat(100);
    assert.equal([...exactly100].length, 100);
    const replaced = await tool.execute({ action: 'amend', objective: exactly100, reason: REASON }, exec);
    assert.equal(replaced?.ok, true, `★ 放行（实际：${replaced?.message}）`);
    const contract = await ledger.read('s-t32-a');
    assert.equal(contract?.objective, exactly100, '★ 目标就等于它');
});

test('★★ t32：101 个汉字 → 也放行（老 replaceText 的 100 码点闸随那个动作一起下线了）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-t32-b' } } };
    await tool.execute({ action: 'declare', objective: '旧目标', acceptance: ['一条'] }, exec);

    const tooLong = '汉'.repeat(101);
    const replaced = await tool.execute({ action: 'amend', objective: tooLong, reason: REASON }, exec);
    assert.equal(replaced?.ok, true, `★ 放行（实际：${replaced?.message}）`);
    const contract = await ledger.read('s-t32-b');
    assert.equal([...String(contract?.objective ?? '')].length, 101, '★ 目标一字不少');
});

test('★★ t32：100 个 emoji（各占 2 个 UTF-16 码元）→ 放行（按码点算，不是按 .length）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-t32-c' } } };
    await tool.execute({ action: 'declare', objective: '旧目标', acceptance: ['一条'] }, exec);

    const emoji100 = '😀'.repeat(100);
    assert.equal(emoji100.length, 200, '★ 前提：UTF-16 长度是 200');
    assert.equal([...emoji100].length, 100, '★ 前提：码点长度是 100');
    const replaced = await tool.execute({ action: 'amend', objective: emoji100, reason: REASON }, exec);
    assert.equal(replaced?.ok, true, `★ 放行（实际：${replaced?.message}）`);
    const contract = await ledger.read('s-t32-c');
    assert.equal([...String(contract?.objective ?? '')].length, 100, '★ 按码点算仍是 100');
});

test('★★ t32：只加不删（appendMilestones）→ 不受那道老闸管，照样成功', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const tool = makeTools(ledger).find((one) => one.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's-t32-d' } } };
    await tool.execute({ action: 'declare', objective: '旧目标', acceptance: ['一条'] }, exec);

    const long300 = '补'.repeat(300);
    const appended = await tool.execute({
        action: 'amend',
        reason: REASON,
        appendMilestones: [{ title: long300 }],
    }, exec);
    assert.equal(appended?.ok, true, `★ 放行（实际：${appended?.message}）`);
    const contract = await ledger.read('s-t32-d');
    const items = Array.isArray(contract?.acceptance) ? contract.acceptance : [];
    assert.equal(items.length, 2, '★ 追加一条，不许动已有的');
});
