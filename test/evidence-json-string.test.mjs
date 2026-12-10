/**
 * ★ 2026-11-24：evidence 传「JSON 数组字符串」时的还原行为。
 *
 * ★ 真机踩坑（本会话实测，白试 5 次才定位）：
 *   模型把证据数组当参数传（`evidence: [{kind:'command',...}]`），但参数到达插件时
 *   已经变成**字符串** `'[{"kind":"command",...}]'`（调用链上被 JSON 序列化了一次）。
 *   于是 `Array.isArray(args.evidence)` 为 false → 掉进「字符串 = 一条命令」的老路
 *   → 整串 JSON 被当 shell 命令执行 → cmd.exe 报：
 *     `'{"kind":' 不是内部或外部命令` / `'{"expectContains":' 不是内部或外部命令`
 *   这个报错**完全指错方向**（看起来像 evidence 写法不对，实际是传参层序列化），
 *   导致每次只换个 JSON 形状再撞一次。
 *
 * ★ 修法（src/tools.js 的 goal_accept 入口）：收到形如 `[...]` 的字符串时，
 *   JSON 解析成功、且是**非空对象数组**才还原成数组；其余一律保持原样。
 *
 * ★ 本文件钉住四条边界（每条都打**真实返回值**，不打源码字样）：
 *   ① JSON 对象数组字符串 → 还原 → 按 kind 处理（里程碑能正常标完成）；
 *   ② 解析失败（`[not json`）→ **不还原** → 仍按「一条命令」跑（不吞错）；
 *   ③ 解析成功但元素是**字符串** → **不还原**（数组里字符串=命令，这条老路不能变）；
 *   ④ 普通命令字符串 → 老行为一字不变（旧调用方零感知）。
 *
 * ★ 为什么用 `node --version` 而不是别的东西当命令：
 *   它在本机必定存在、退出码 0、不产生副作用。这样「还原成功 → ok=true」
 *   与「没还原 → 把 JSON 当命令 → cmd 找不到该程序 → ok=false」就能**只靠返回值**区分，
 *   不需要注入执行器、也不依赖执行器签名。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 找到某个工具定义。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 每个用例一个自己的会话 id —— goalId 就是会话 id，账本互不串。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/** 造一个会话：一条验收、一个里程碑 m1（与 multi-evidence.test.mjs 同口径）。 */
async function session(sessionId) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
    });
    const exec = execOf(sessionId);
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare',
        objective: '验证证据数组字符串能被还原',
        acceptance: [{
            title: '一条验收',
            milestones: [{ id: 'm1', title: '一个里程碑' }],
        }],
    }, exec);
    assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    return { ledger, defs, exec };
}

/** 调 goal_accept。 */
const accept = (defs, args, exec) => toolOf(defs, 'goal_milestone').execute({ action: 'accept', ...args }, exec);

/** 账本里「已勾选」的记录数（有没有真记账的硬指标）。 */
const acceptedCount = async (ledger, sessionId) => (await ledger.history(sessionId))
    .filter((entry) => entry.kind === 'accept' && entry.accept?.checked === true).length;

// ── ① 主路径：JSON 对象数组字符串 → 还原 → 里程碑真的标完成 ────────────────
test('★★ evidence 传「JSON 数组字符串」时要还原成数组，而不是把整串当命令跑', async () => {
    const sessionId = 'ev-json-1';
    const { ledger, defs, exec } = await session(sessionId);

    // 这就是模型传数组、但到达插件时被序列化成的形状。
    const asString = JSON.stringify([{ kind: 'command', command: 'node --version' }]);

    const res = await accept(defs, { index: 1, milestone: 'm1', evidence: asString }, exec);

    assert.equal(
        res.ok,
        true,
        `传 JSON 数组字符串应被还原并按 kind 处理；实际被拒：${res.message}`,
    );
    assert.equal(await acceptedCount(ledger, sessionId), 1, '里程碑应真的记了账');
});

// ── ② 解析失败不许还原：`[not json` 仍按「一条命令」跑，把真错误报出来 ──────
test('★ 形如 [...] 但解析失败的字符串，不许被当成数组（仍按一条命令跑）', async () => {
    const sessionId = 'ev-json-2';
    const { defs, exec } = await session(sessionId);

    const res = await accept(defs, { index: 1, milestone: 'm1', evidence: '[not json' }, exec);

    // 不是合法 JSON → 不还原 → 当成一条命令 → cmd 找不到 → 必须失败（不静默通过）。
    assert.equal(res.ok, false, '非法 JSON 字符串必须被当成命令并失败，绝不能静默当证据通过');
});

// ── ③ 解析成功但元素是字符串：不许还原（数组里字符串=命令，老路不能变） ────
test('★ 解析成功但元素是字符串的数组，不许走「对象数组」还原分支', async () => {
    const sessionId = 'ev-json-3';
    const { ledger, defs, exec } = await session(sessionId);

    // 这是**真正的数组**（不是字符串），元素是命令字符串 —— 走的是数组老路，
    // 每个字符串当一条命令。用一条必定失败的命令，确认它真的被执行过（而不是被当成非法证据拒收）。
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: ['node --version', 'definitely-not-a-real-command-xyz'],
    }, exec);

    assert.equal(res.ok, false, '数组里有一条跑不通的命令 → 整条里程碑不许通过');
    assert.equal(await acceptedCount(ledger, sessionId), 0, '失败时不许记账');
});

// ── ④ 普通命令字符串：老行为一字不变 ──────────────────────────────────────
test('★ 普通命令字符串（不以 [ 开头）仍按一条命令执行', async () => {
    const sessionId = 'ev-json-4';
    const { ledger, defs, exec } = await session(sessionId);

    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: 'node --version',
    }, exec);

    assert.equal(res.ok, true, `普通命令字符串应照常执行并通过；实际：${res.message}`);
    assert.equal(await acceptedCount(ledger, sessionId), 1, '里程碑应真的记了账');
});
