/**
 * ★★ T44：多条证据里某条失败时，**给模型的**消息必须带着那条命令的**真实输出**，
 *   并且输出**合计**有上限、截了要**说明截到多少字**。
 *
 * ★ 为什么单开一个文件（不塞进 multi-evidence.test.mjs）：
 *   那一支钉的是「逐条结论 / 旧路不变 / 混合 kind」；
 *   本支钉的是**给模型的那段话**——它决定了模型是「照着真实报错改命令」
 *   还是「看不见报错只能瞎换参数重试」（真机账本里 41% 的被拒走这条路，
 *   其中一条连拒 1167 次）。
 *
 * ★ 全程调**真的工具**、拿**真的返回值**断言 ——
 *   「源码里有这几个字」不等于「运行时真的回给模型了」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    buildGoalToolDefinitions,
    EVIDENCE_OUTPUT_LIMIT,
    MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 找到某个工具定义。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 每个用例一个自己的会话 id —— goalId 就是会话 id，账本互不串。 */
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

/**
 * 造一个会话：声明一条带里程碑的验收（里程碑 id = m1），并注入假的命令执行器。
 *
 * @param {string} sessionId 会话 id。
 * @param {Function} runEvidence 注入的命令执行器。
 * @returns {Promise<{ledger: any, defs: any[], exec: any}>}
 */
async function session(sessionId, runEvidence) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        ledger,
        downgradeApproved: async () => true,
        runEvidence,
    });
    const exec = execOf(sessionId);
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '查清根因并落档',
        acceptance: [{ title: '根因定位', milestones: [{ id: 'm1', title: '找到根因' }] }],
    }, exec);
    assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
    return { ledger, defs, exec };
}

/** 调 goal_item(action=accept)。 */
const accept = (defs, args, exec) => toolOf(defs, 'goal_milestone').execute({ action: 'accept', ...args }, exec);

// ─────────────────────────────────────────────────────────────────────────
// ① 验收主线：多条证据里某条失败 → 消息里带**那条命令的真实输出**
// ─────────────────────────────────────────────────────────────────────────

test('★ 多条证据里某条失败 → 给模型的消息里带那条命令的真实输出（不止退出码）', async () => {
    const { defs, exec } = await session('t44-multi-output-1', async (command) => (
        String(command).includes('FAILME')
            ? {
                exitCode: 1,
                stdout: 'PARTIAL-STDOUT-LINE',
                stderr: 'ZZMARKERZZ: SyntaxError: unexpected token',
            }
            : { exitCode: 0, stdout: 'all green', stderr: '' }
    ));
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'command', command: 'FAILME --row-count' },
        ],
    }, exec);

    assert.equal(res.ok, false, '有一条没过就不算完成');
    const message = String(res.message);
    assert.ok(message.includes('真实输出'), `要说清这段是真实输出：${message}`);
    assert.ok(
        message.includes('ZZMARKERZZ: SyntaxError: unexpected token'),
        `失败那条的 stderr 原文必须进消息：${message}`,
    );
    assert.ok(message.includes('PARTIAL-STDOUT-LINE'), `stdout 原文也必须进消息：${message}`);
    assert.ok(message.includes('退出码 1'), `退出码也要在（与单条路径同一口径）：${message}`);
    // ★ 只有失败那条带输出；通过那条不该被拖下水。
    assert.equal(message.split('真实输出').length - 1, 1, `只有失败那条该带输出：${message}`);
});

// ─────────────────────────────────────────────────────────────────────────
// ② 截断要克制：多条一起失败 → 输出合计有上限，且**说明截到多少字**
// ─────────────────────────────────────────────────────────────────────────

test('★ 多条证据都失败 → 输出合计有上限，且消息里说明截到多少字', async () => {
    const huge = `${'X'.repeat(EVIDENCE_OUTPUT_LIMIT * 3)}TAIL-MARKER`;
    const { defs, exec } = await session('t44-multi-output-2', async () => ({
        exitCode: 1,
        stdout: huge,
        stderr: 'boom',
    }));
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'FAIL-ONE' },
            { kind: 'command', command: 'FAIL-TWO' },
        ],
    }, exec);

    assert.equal(res.ok, false, '有失败就不算完成');
    const message = String(res.message);
    const perItem = Math.floor(MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT / 2);
    assert.ok(
        message.includes(`输出合计上限 ${MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT} 字`),
        `要说清合计上限：${message}`,
    );
    assert.ok(
        message.includes(`本次按每条 ${perItem} 字截断`),
        `要说清每条截到多少字：${message}`,
    );
    assert.equal(res.outputTruncated, true, '截过了就要如实标记（与单条路径同一个口径）');
    // ★ 总量必须真的被压住（否则「克制」只是嘴上说说）。
    assert.ok(
        message.length <= MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT + 1000,
        `消息总长不该超过合计上限太多（实际 ${message.length} 字，上限 ${MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT}）`,
    );
});

// ─────────────────────────────────────────────────────────────────────────
// ③ 只有一条失败 → 一个字都不截（老行为不变）
// ─────────────────────────────────────────────────────────────────────────

test('★ 只有一条失败 → 输出一个字都不截（老行为不变），也不该标记截断', async () => {
    const { defs, exec } = await session('t44-multi-output-3', async () => ({
        exitCode: 1,
        stdout: 'SHORT-STDOUT',
        stderr: 'SHORT-STDERR',
    }));
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [{ kind: 'command', command: 'FAILME' }],
    }, exec);

    assert.equal(res.ok, false);
    const message = String(res.message);
    assert.ok(message.includes('SHORT-STDOUT') && message.includes('SHORT-STDERR'), `原文必须完整：${message}`);
    assert.equal(res.outputTruncated, false, '没截断就不该标记截断');
    assert.ok(!message.includes('输出合计上限'), '没截断就不该说截断：' + message);
});

// ─────────────────────────────────────────────────────────────────────────
// ④ 单路超长 → 说清单路上限（模型据此知道「看到的不是全部」）
// ─────────────────────────────────────────────────────────────────────────

test('★ 单条输出超长 → 说清单路上限（模型据此知道看到的不是全部）', async () => {
    const huge = 'Y'.repeat(EVIDENCE_OUTPUT_LIMIT * 3);
    const { defs, exec } = await session('t44-multi-output-4', async () => ({
        exitCode: 1,
        stdout: huge,
        stderr: '',
    }));
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [{ kind: 'command', command: 'FAILME' }],
    }, exec);

    const message = String(res.message);
    assert.ok(
        message.includes(`输出单路上限 ${EVIDENCE_OUTPUT_LIMIT} 字`),
        `要说清单路上限：${message}`,
    );
    assert.equal(res.outputTruncated, true, '截过了就要如实标记');
});

// ─────────────────────────────────────────────────────────────────────────
// ⑤ fail-open：取不到输出时**不许因此拒得更狠**
// ─────────────────────────────────────────────────────────────────────────

test('★ 命令没打印任何东西 → 照旧拒绝并如实说没输出（不因此拒得更狠）', async () => {
    const { defs, exec } = await session('t44-multi-output-5', async (command) => (
        String(command).includes('FAILME')
            ? { exitCode: 1, stdout: '', stderr: '' }
            : { exitCode: 0, stdout: 'ok', stderr: '' }
    ));
    const res = await accept(defs, {
        index: 1,
        milestone: 'm1',
        evidence: [
            { kind: 'command', command: 'node --test test/' },
            { kind: 'command', command: 'FAILME' },
        ],
    }, exec);

    assert.equal(res.ok, false, '照旧拒绝');
    const message = String(res.message);
    assert.ok(message.includes('(无输出)'), `如实说这条没打印任何东西：${message}`);
    // ★ 拒绝的力度一个字没变（还是「不算完成 + 没有写入账本」那套说法）。
    assert.ok(message.includes('不算完成'), `拒绝力度不变：${message}`);
    assert.ok(message.includes('没有写入账本'), `拒绝力度不变：${message}`);
    assert.ok(message.includes('退出码 1'), `退出码照旧如实给：${message}`);
});
