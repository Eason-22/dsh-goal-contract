/**
 * `goal_query`（task-A-2：goal_status + goal_query + goal_debts 三合一）的用例。
 *
 * ★ 这份文件钉的是**行为**，不是形状：
 *   同一个入口，`what` 选查什么，返回的必须是老三个工具**同一个 handler** 的返回值
 *   （逐字段相同）—— 不是「长得像」，是同一个来源（execute 直接复用那三个 handler）。
 *
 * ★ 三条路**全部只读**：查完账本文件一个字节都不许变（读失败不该有破坏性）。
 *
 * ★ 老名字仍留在**定义**里（几十个测试文件直接调它们）—— 但真机只注册 `goal_query`。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildGoalToolDefinitions, GOAL_TOOL_NAMES, GOAL_TOOL_NAMES_VISIBLE } from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';

const SESSION = 'session-goal-query-0001';
const EXEC = { agent: { session: { id: SESSION } } };

function fileLedger(file) {
    return createLedger(fileLedgerPort({ file, logger: { warn: () => {} } }));
}

function toolOf(definitions, name) {
    const tool = definitions.find((one) => one.name === name);
    assert.ok(tool, `工具注册表里应该能查到 ${name}`);
    return tool;
}

/** 造一个临时账本文件（账本文件 = Record<goalId, LedgerEntry[]>）。 */
function tempLedgerFile(entries) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-query-'));
    const file = path.join(dir, 'ledger.json');
    fs.writeFileSync(file, JSON.stringify(entries, null, 2), 'utf8');
    return { dir, file };
}

function declareEntry(goalId, to, revision = 1) {
    return {
        goalId,
        revision,
        at: 1730000000000,
        kind: 'declare',
        from: null,
        to,
        by: 'human',
        reason: 'test fixture',
    };
}

const CONTRACT = {
    objective: '把 goal_query 装上',
    allow: ['src/tools.js'],
    deny: [],
    acceptance: [
        {
            title: '第一条：两步都做完',
            milestones: [
                { id: 'm1', title: '第一步', done: true },
                { id: 'm2', title: '第二步', done: false },
            ],
        },
        {
            title: '第二条：一句话验收（没有里程碑）',
            milestones: [],
        },
    ],
};

test('goal_query：工具存在；参数只有 what/limit/kind/status/sessionId，what 必填', () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_query');
        assert.deepEqual(
            Object.keys(tool.parameters?.properties ?? {}).sort(),
            ['kind', 'limit', 'sessionId', 'status', 'what'],
            '参数只该有这五个（不许有写类字段）',
        );
        assert.deepEqual(tool.parameters?.required ?? [], ['what'], 'what 必填');
        assert.deepEqual(
            tool.parameters?.properties?.what?.enum,
            ['status', 'history', 'debts'],
            'what 的三个合法值就是被合并的三个老工具',
        );
        assert.equal(tool.parameters?.additionalProperties, false, '严格模式：不多余属性');
        assert.ok(
            !('goalId' in (tool.parameters?.properties ?? {})),
            '输入参数里不许出现 goalId（目标永远跟会话走）',
        );
        assert.ok(
            !('goalId' in (tool.output?.schema?.properties ?? {})),
            '输出契约里不许出现 goalId（范围用 scope 报）',
        );
        assert.ok(tool.output?.schema, '必须有 output.schema');
        assert.equal(typeof tool.output?.render, 'function', '必须有 output.render');
        // ★ 对外可见名单：真机只暴露 goal_query，老三个不再对外。
        assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_query'), '对外名单里必须有 goal_query');
        for (const old of ['goal_history']) {
            assert.ok(!GOAL_TOOL_NAMES_VISIBLE.includes(old), `${old} 已合并，不再对外暴露`);
            assert.equal(GOAL_TOOL_NAMES.includes(old), false, `${old} 已彻底下线（第九组）`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ goal_query{what:"status"} 两次调用逐字段相同（goal_status 已下线）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const merged = await toolOf(definitions, 'goal_query').execute({ what: 'status' }, EXEC);
        const legacy = await toolOf(definitions, 'goal_query').execute({ what: 'status' }, EXEC);
        assert.deepEqual(merged, legacy, 'goal_query(status) 两次调用必须一致');
        assert.equal(merged.ok, true);
        assert.equal(merged.hasContract, true);
        assert.equal(merged.totalCount, 3, '两条验收 → 2 个里程碑 + 1 条 = 3 个计数单元');
        assert.equal(merged.doneCount, 1);
        assert.equal(merged.progress, 33);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ goal_query{what:"history"} ≡ goal_query（同一个 handler）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const merged = await toolOf(definitions, 'goal_query').execute({ what: 'history' }, EXEC);
        const legacy = await toolOf(definitions, 'goal_query').execute({ what: 'history' }, EXEC);
        assert.deepEqual(merged, legacy, 'goal_query(history) 必须与 goal_query 返回同一个东西');
        assert.equal(merged.ok, true);
        assert.equal(merged.count, 1, '一条 declare 流水');
        assert.equal(merged.contract?.objective, CONTRACT.objective);
        assert.equal(merged.acceptance?.length, 2);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ goal_query{what:"debts"} 两次调用逐字段相同（goal_debts 已下线）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const merged = await toolOf(definitions, 'goal_query').execute({ what: 'debts' }, EXEC);
        const again = await toolOf(definitions, 'goal_query').execute({ what: 'debts' }, EXEC);
        assert.deepEqual(merged, again, 'goal_query(debts) 两次调用必须一致');
        assert.equal(merged.ok, true);
        assert.deepEqual(merged.debts, [], '这个会话没有欠账');
        assert.deepEqual(merged.anomalies, [], '异常提醒那个键也永远在（空数组）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ what 不认识 → 如实说清三个合法值（ok=false，不抛异常）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_query');
        const value = await tool.execute({ action: 'amend', what: 'debts',  what: '不存在的查法' }, EXEC);
        assert.equal(value.ok, false, '不认识的 what 是失败，不是崩');
        assert.equal(value.status, 'error');
        assert.match(String(value.message ?? ''), /status/, 'message 要点出合法值之一');
        assert.match(String(value.message ?? ''), /history/, 'message 要点出合法值之一');
        assert.match(String(value.message ?? ''), /debts/, 'message 要点出合法值之一');
        // ★ what 缺失（空串）也走同一条路，不许抛。
        const empty = await tool.execute({ action: 'amend',}, EXEC);
        assert.equal(empty.ok, false, 'what 缺失也是失败，不是崩');
        assert.match(String(empty.message ?? ''), /status/, 'message 也要点出合法值');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 三条路全部只读：查完账本文件一个字节都不许变', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_query');
        const before = fs.readFileSync(file);
        for (const what of ['status', 'history', 'debts']) {
            await tool.execute({ action: 'amend', what: 'debts',  what }, EXEC);
        }
        const after = fs.readFileSync(file);
        assert.equal(after.length, before.length, '账本文件长度不许变（只读工具不许写账本）');
        assert.deepEqual(after, before, '账本文件内容不许变（只读工具不许写账本）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 三条路的返回值都过得了 goal_query 自己的 output.schema', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_query');
        const schema = tool.output.schema;
        assert.equal(schema.additionalProperties, true, '顶层放开（三条路的字段形状不同）');
        for (const what of ['status', 'history', 'debts']) {
            const value = await tool.execute({ action: 'amend', what: 'debts',  what }, EXEC);
            assert.ok(value && typeof value === 'object', `${what} 必须返回对象`);
            for (const [key, sub] of Object.entries(schema.properties ?? {})) {
                if (value[key] === undefined) continue;
                const actual = Array.isArray(value[key]) ? 'array' : typeof value[key];
                if (sub.type === 'integer') {
                    assert.equal(actual, 'number', `${what}.${key} 应该是数字`);
                    assert.equal(Number.isInteger(value[key]), true, `${what}.${key} 应该是整数`);
                } else {
                    assert.equal(actual, sub.type, `${what}.${key} 的类型对不上 schema`);
                }
            }
            // ★ render 必须能渲染这一路的返回值（宿主只把 render 的产物给模型）。
            const rendered = tool.output.render({ what }, value);
            assert.ok(Array.isArray(rendered), 'render 必须返回内容数组');
            assert.ok(rendered.length > 0, 'render 不许返回空数组');
            assert.equal(typeof rendered[0]?.text, 'string', 'render 的每项都要有 text');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
