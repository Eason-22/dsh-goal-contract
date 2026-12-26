/**
 * `goal_query（what:"status"）`（只读目标仪表盘）的用例。
 *
 * ★ 这个工具**只读**：只调 ledger.read / ledger.history / ledger.currentRevision，
 *   不 append、不 amend、不写队列、不写状态文件 —— 用例里直接断言账本文件
 *   字节数与条目数跑完前后一模一样。
 *
 * ★ 统计口径（与 src/tools.js 里 handler 的 JSDoc 一致）：
 *   - **计数单元**：一条验收带里程碑 → 按它的里程碑个数计；
 *     不带里程碑（老式一句话验收）→ 该条按 1 条计。
 *   - `totalCount` = 所有验收的计数单元总数。
 *   - `doneCount`  = 这些单元里 done === true 的个数。
 *   - `progress`   = `totalCount === 0 ? 0 : Math.round(doneCount / totalCount * 100)`。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';
import { assertMatchesSchema } from './_schema-assert.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-status.test.mjs' });

const SESSION = 'session-goal-status-0001';
const EXEC = { agent: { session: { id: SESSION } } };

function fileLedger(file) {
    return createLedger(fileLedgerPort({ file, logger: { warn: () => {} } }));
}

function statusTool(ledger) {
    const definitions = buildGoalToolDefinitions({ ledger });
    // ★ v5（0.5.0）/ P3-1：查状态归 **goal_lifecycle(action:"status")**（老 goal_query 的 what:"status" 那一路）。
    const tool = definitions.find((one) => one.name === 'goal_lifecycle');
    assert.ok(tool, '工具注册表里应该能查到 goal');
    return tool;
}

/** 造一个临时账本文件（账本文件 = Record<goalId, LedgerEntry[]>）。 */
function tempLedgerFile(entries) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-status-'));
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

/** 按 output.schema 校验返回值（严格 schema：未声明的字段直接红）。 */
test('goal_query（what:"status"）：没有目标契约 → 全 0，且不报错', async () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({ action: 'status' }, EXEC);
        assertMatchesSchema(value, tool.output.schema);
        assert.equal(value.ok, true, '没有契约不是错误');
        assert.equal(value.hasContract, false);
        // ★ v5（0.5.0）/ P3-1：**scope 的形状只剩一种**了 —— 老 goal_query 已下线，
        //   不用再兼容「会话范围字符串」那一路 ⇒ 现在就是**生效范围对象** {allow, deny}（有方案时另带 planScope）。
        assert.equal(typeof value.scope, 'object', '★ scope 是生效范围对象');
        assert.ok(Array.isArray(value.scope?.allow), '★ scope.allow 是数组');
        assert.ok(Array.isArray(value.scope?.deny), '★ scope.deny 是数组');
        assert.equal(value.revision, 0);
        assert.equal(value.objective, '');
        assert.equal(value.doneCount, 0);
        assert.equal(value.totalCount, 0);
        assert.equal(value.progress, 0);
        assert.deepEqual(value.items, []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('goal_query（what:"status"）：有契约、有完成有未完成 → 计数与百分比对得上', async () => {
    const contract = {
        objective: '把 goal_query（what:"status"） 装上',
        allow: ['src/tools.js'],
        deny: [],
        acceptance: [
            {
                title: '第一条：两步，走完一步',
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
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, contract)] });
    try {
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({ action: 'status' }, EXEC);
        assertMatchesSchema(value, tool.output.schema);
        assert.equal(value.ok, true);
        assert.equal(value.hasContract, true);
        // ★ v5（0.5.0）/ P3-1：**scope 的形状只剩一种**了 —— 老 goal_query 已下线，
        //   不用再兼容「会话范围字符串」那一路 ⇒ 现在就是**生效范围对象** {allow, deny}（有方案时另带 planScope）。
        assert.equal(typeof value.scope, 'object', '★ scope 是生效范围对象');
        assert.ok(Array.isArray(value.scope?.allow), '★ scope.allow 是数组');
        assert.ok(Array.isArray(value.scope?.deny), '★ scope.deny 是数组');
        assert.equal(value.revision, 1);
        assert.equal(value.objective, '把 goal_query（what:"status"） 装上');
        // 计数单元：2 个里程碑 + 1 条无里程碑的验收 = 3
        assert.equal(value.totalCount, 3);
        assert.equal(value.doneCount, 1, '只有 m1 完成了');
        assert.equal(value.progress, 33, 'Math.round(1 / 3 * 100)');
        assert.equal(value.items.length, 2);
        assert.equal(value.items[0].index, 1);
        assert.equal(value.items[0].title, '第一条：两步，走完一步');
        assert.equal(value.items[0].done, false, '里程碑没全做完 → 这条不算完成');
        assert.deepEqual(
            value.items[0].milestones.map((one) => one.done),
            [true, false],
        );
        assert.equal(value.items[1].index, 2);
        assert.deepEqual(value.items[1].milestones, []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('goal_query（what:"status"）：全部完成 → 100%', async () => {
    const contract = {
        objective: '全部做完',
        allow: [],
        deny: [],
        acceptance: [
            {
                title: '第一条：两步都做完',
                milestones: [
                    { id: 'm1', title: '第一步', done: true },
                    { id: 'm2', title: '第二步', done: true },
                ],
            },
            {
                title: '第二条：一句话验收（没有里程碑）',
                milestones: [],
            },
        ],
    };
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, contract)] });
    try {
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({ action: 'status' }, EXEC);
        assertMatchesSchema(value, tool.output.schema);
        assert.equal(value.hasContract, true);
        assert.equal(value.totalCount, 3);
        assert.equal(value.doneCount, 2);
        assert.equal(value.progress, 67, 'Math.round(2 / 3 * 100)');
        assert.equal(value.items[0].done, true, '里程碑全做完 → 这条也算完成');

        // 只有一条、两个里程碑、全部完成 → 100%
        const one = {
            objective: '一条就够',
            allow: [],
            deny: [],
            acceptance: [
                {
                    title: '一条：两个里程碑都做完',
                    milestones: [
                        { id: 'm1', title: '第一步', done: true },
                        { id: 'm2', title: '第二步', done: true },
                    ],
                },
            ],
        };
        const full = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, one)] });
        try {
            const fullTool = statusTool(fileLedger(full.file));
            const fullValue = await fullTool.execute({ action: 'status' }, EXEC);
            assertMatchesSchema(fullValue, fullTool.output.schema);
            assert.equal(fullValue.totalCount, 2);
            assert.equal(fullValue.doneCount, 2);
            assert.equal(fullValue.progress, 100);
            assert.equal(fullValue.items[0].done, true);
        } finally {
            fs.rmSync(full.dir, { recursive: true, force: true });
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// goal_lifecycle(action:"status")：进度汇总（无执行方案字段）
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 回执里保留：进度 / 未结事项数 / 偏差 / 下一步；不再有 plan / planVersion /
//   hasPlan / planScope / recentChanges 等方案字段。

const STATUS_REMOVED_PLAN_KEYS = ['plan', 'planVersion', 'hasPlan', 'planScope', 'recentChanges'];

test('★ status 返回进度、未结事项数、偏差、下一步；不含任何方案字段', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-status-plan-'));
    try {
        const file = path.join(dir, 'ledger.json');
        fs.writeFileSync(file, JSON.stringify({}), 'utf8');
        const ledger = fileLedger(file);
        const defs = buildGoalToolDefinitions({ ledger });
        const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
        assert.ok(lifecycle, '★ goal_lifecycle 必须注册上');

        const declared = await lifecycle.execute({
            action: 'declare',
            objective: '把插件升到 0.5.0',
            milestones: [{
                id: 'm1',
                title: '验收结构改正',
                acceptance: [
                    { id: 'a1', claim: '契约顶层键是 milestones', judge: 'human', rubric: [] },
                    { id: 'a2', claim: '老契约能迁移', judge: 'human', rubric: [] },
                ],
            }],
        }, EXEC);
        assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

        const value = await lifecycle.execute({ action: 'status' }, EXEC);
        assert.equal(value?.ok, true);
        for (const key of STATUS_REMOVED_PLAN_KEYS) {
            assert.equal(Object.prototype.hasOwnProperty.call(value, key), false, `status 不再返回 ${key}`);
        }
        assert.deepEqual(value.scope, { allow: [], deny: [] }, 'scope 只剩生效范围 {allow, deny}');
        assert.equal(value.totalCount, 2, '★ 验收条目总数');
        assert.equal(value.doneCount, 0, '★ 还没做完');
        assert.equal(typeof value.notesOpen, 'number', '★ 未结 note 数要报出来');
        assert.equal(typeof value.debtsOpen, 'number', '★ 未清欠账数要报出来');
        assert.equal(
            Object.prototype.hasOwnProperty.call(value, 'openNotes'),
            false,
            '★ 老字段 openNotes 已改名 notesOpen —— 不许同名两义',
        );
        assert.ok(Array.isArray(value.deviations), '★ 偏差要报出来');
        assert.ok(String(value.nextStep ?? '').length > 0, '★ 下一步要有一句人话');
        assert.ok(String(value.nextStep ?? '').includes('0/2'), `★ 下一步要说清进度：${String(value.nextStep ?? '')}`);
        // ★ 形状过自己的 schema。
        assertMatchesSchema(value, lifecycle.output.schema);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ 老式 acceptance 目标也能 status；同样无任何方案字段', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-status-noplan-'));
    try {
        const file = path.join(dir, 'ledger.json');
        fs.writeFileSync(file, JSON.stringify({}), 'utf8');
        const ledger = fileLedger(file);
        const defs = buildGoalToolDefinitions({ ledger });
        const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
        await lifecycle.execute({
            action: 'declare',
            objective: '老目标',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '全绿' }] }],
        }, EXEC);

        const value = await lifecycle.execute({ action: 'status' }, EXEC);
        assert.equal(value?.ok, true);
        for (const key of STATUS_REMOVED_PLAN_KEYS) {
            assert.equal(Object.prototype.hasOwnProperty.call(value, key), false, `status 不再返回 ${key}`);
        }
        assertMatchesSchema(value, lifecycle.output.schema);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
