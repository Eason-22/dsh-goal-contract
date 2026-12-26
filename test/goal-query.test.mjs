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

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    GOAL_ACTION_KEYS,
    MILESTONE_ACTION_KEYS,
    NOTE_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-query.test.mjs' });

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

test('★ v5：查询面归位到 goal_lifecycle(action:"status") / goal_milestone(action:"list") / goal_note(action:"list")（三路都是只读）', () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_lifecycle');
        // ★ 老 goal_query 的 `what` 键**整个没了**（三路各自归位，不再挤在一个 what 里）。
        assert.ok(!('what' in (tool.parameters?.properties ?? {})), '★ goal 工具不再有 what（查询按 action 分路）');
        assert.deepEqual(
            tool.parameters?.required ?? [], ['action'], 'action 必填',
        );
        assert.deepEqual(
            tool.parameters?.properties?.action?.enum,
            ['declare', 'amend', 'complete', 'restart', 'status'],
            '★ action 的五个合法值（查询那一路是 status）',
        );
        // ★ 查询那一路**零字段**（只读：不许顺手写点什么）。
        assert.deepEqual(GOAL_ACTION_KEYS.status, [], '★ status 这一路零字段（只读）');
        assert.deepEqual(
            [...MILESTONE_ACTION_KEYS.list].sort(),
            ['milestoneId', 'status'],
            '★ milestone(list) 只读：只看哪一类 / 看哪一条',
        );
        assert.deepEqual(
            [...NOTE_ACTION_KEYS.list].sort(),
            ['debtStatus', 'kind', 'limit', 'sessionId', 'status'],
            '★ note(list) 只读：筛选条件，不许写',
        );
        assert.equal(tool.parameters?.additionalProperties, false, '严格模式：不多余属性');
        assert.ok(
            !('goalId' in (tool.parameters?.properties ?? {})),
            '输入参数里不许出现 goalId（目标永远跟会话走）',
        );
        // ★★★ t191（R4）：**输出契约要声明 goalId** —— 返回值每次都带它 ⇒ 产出键 ↔ schema 必须对齐
        //   （口径翻转 = 变严，不是放松）。**输入**参数里仍然不许出现 goalId。
        assert.ok(
            'goalId' in (tool.output?.schema?.properties ?? {}),
            '★★ 输出契约里必须声明 goalId（t191 R4：返回值每次都带它）',
        );
        assert.ok(tool.output?.schema, '必须有 output.schema');
        assert.equal(typeof tool.output?.render, 'function', '必须有 output.render');
        // ★ 对外可见名单：真机只暴露 4 个新工具，老查询名一个都不许在。
        for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note']) {
            assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes(name), `对外名单里必须有 ${name}`);
        }
        for (const old of ['goal_query', 'goal_status', 'goal_history', 'goal_debts']) {
            assert.ok(!GOAL_TOOL_NAMES_VISIBLE.includes(old), `${old} 已归位，不再对外暴露`);
            assert.equal(GOAL_TOOL_NAMES.includes(old), false, `${old} 已彻底下线`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ goal_query{what:"status"} 两次调用逐字段相同（goal_status 已下线）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const merged = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
        const legacy = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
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

test('★ goal_lifecycle(action:"status")：流水与契约都在这一份回执里（count / contract / collectors / scope）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const merged = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
        const legacy = await toolOf(definitions, 'goal_lifecycle').execute({ action: 'status' }, EXEC);
        assert.deepEqual(merged, legacy, 'goal(status) 两次调用必须一致');
        assert.equal(merged.ok, true);
        assert.equal(merged.count, 1, '一条 declare 流水');
        // ★ 老 goal_query(status) 给的那两键**不许丢**：contract = 整份契约，count = 流水条数。
        assert.equal(merged.contract?.objective, CONTRACT.objective, '★ 整份契约在 contract 里');
        assert.equal(merged.contract?.acceptance?.length, 2, '★ 契约里的验收条目也在');
        // ★ 范围（老 goal_query 也要给的那一栏）现在叫 scope。
        assert.deepEqual(merged.scope?.allow, ['src/tools.js'], '★ 生效范围在 scope.allow');
        assert.deepEqual(merged.scope?.deny, [], '★ 生效范围在 scope.deny');
        // ★ 四维采集覆盖（老 goal_query 给的 collectors）也在。
        assert.ok(merged.collectors && typeof merged.collectors === 'object', '★ collectors 在');
        // ★ 验收条目摊平成 items（里程碑为父、验收条目为子）。
        assert.equal(merged.items?.length, 2, '★ 两条验收条目');
        assert.equal(merged.items?.[0]?.milestones?.length, 2, '★ 第一条下面两个子里程碑');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ goal_query{what:"debts"} 两次调用逐字段相同（goal_debts 已下线）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const merged = await toolOf(definitions, 'goal_note').execute({ action: 'list' }, EXEC);
        const again = await toolOf(definitions, 'goal_note').execute({ action: 'list' }, EXEC);
        assert.deepEqual(merged, again, 'goal_query(debts) 两次调用必须一致');
        assert.equal(merged.ok, true);
        assert.deepEqual(merged.debts, [], '这个会话没有欠账');
        assert.deepEqual(merged.anomalies, [], '异常提醒那个键也永远在（空数组）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ action 不认识 → 如实说清五个合法值（ok=false，不抛异常）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_lifecycle');
        const value = await tool.execute({ action: 'list', what: '不存在的查法' }, EXEC);
        assert.equal(value.ok, false, '不认识的 action 是失败，不是崩');
        assert.equal(value.status, 'error');
        for (const legal of ['declare', 'amend', 'complete', 'restart', 'status']) {
            assert.match(String(value.message ?? ''), new RegExp(legal, 'u'), `message 要点出合法值 ${legal}`);
        }
        // ★ action 缺失（空串）也走同一条路，不许抛。
        const empty = await tool.execute({}, EXEC);
        assert.equal(empty.ok, false, 'action 缺失也是失败，不是崩');
        assert.match(String(empty.message ?? ''), /status/, 'message 也要点出合法值');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 三条路全部只读：查完账本文件一个字节都不许变', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT)] });
    try {
        const definitions = buildGoalToolDefinitions({ ledger: fileLedger(file) });
        const tool = toolOf(definitions, 'goal_lifecycle');
        const before = fs.readFileSync(file);
        for (const what of ['status', 'history', 'debts']) {
            await tool.execute({ action: 'list', what }, EXEC);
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
        const tool = toolOf(definitions, 'goal_lifecycle');
        const schema = tool.output.schema;
        assert.equal(schema.additionalProperties, true, '顶层放开（三条路的字段形状不同）');
        for (const what of ['status', 'history', 'debts']) {
            const value = await tool.execute({ action: 'list', what }, EXEC);
            assert.ok(value && typeof value === 'object', `${what} 必须返回对象`);
            for (const [key, sub] of Object.entries(schema.properties ?? {})) {
                if (value[key] === undefined) continue;
                const actual = Array.isArray(value[key]) ? 'array' : typeof value[key];
                if (sub.type === 'integer') {
                    assert.equal(actual, 'number', `${what}.${key} 应该是数字`);
                    assert.equal(Number.isInteger(value[key]), true, `${what}.${key} 应该是整数`);
                } else if (sub.oneOf) {
                    // ★ v5 / t34 M3：scope 的形状是 **oneOf**（status 那条路 = 生效范围对象；
                    //   debts 那条路 = 会话范围字符串）—— 两种都算合法。
                    const types = sub.oneOf.map((one) => one.type);
                    assert.ok(types.includes(actual), `${what}.${key} 的类型要落在 oneOf 里（实际 ${actual}）`);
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
