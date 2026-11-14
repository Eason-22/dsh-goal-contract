/**
 * `goal_status`（只读目标仪表盘）的用例。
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

const SESSION = 'session-goal-status-0001';
const EXEC = { agent: { session: { id: SESSION } } };

function fileLedger(file) {
    return createLedger(fileLedgerPort({ file, logger: { warn: () => {} } }));
}

function statusTool(ledger) {
    const definitions = buildGoalToolDefinitions({ ledger });
    const tool = definitions.find((one) => one.name === 'goal_status');
    assert.ok(tool, '工具注册表里应该能查到 goal_status');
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
function assertMatchesSchema(value, schema, at = 'value') {
    if (schema.type === 'object') {
        assert.equal(typeof value, 'object', `${at} 应该是对象`);
        assert.notEqual(value, null, `${at} 不该是 null`);
        for (const key of Object.keys(value)) {
            assert.ok(
                Object.prototype.hasOwnProperty.call(schema.properties ?? {}, key),
                `${at}.${key} 不在 schema 声明的字段里（additionalProperties:false 会直接炸）`,
            );
        }
        for (const key of schema.required ?? []) {
            assert.ok(
                Object.prototype.hasOwnProperty.call(value, key),
                `${at}.${key} 是 required，缺了就红`,
            );
        }
        for (const [key, sub] of Object.entries(schema.properties ?? {})) {
            if (value[key] !== undefined) {
                assertMatchesSchema(value[key], sub, `${at}.${key}`);
            }
        }
        return;
    }
    if (schema.type === 'array') {
        assert.ok(Array.isArray(value), `${at} 应该是数组`);
        for (const [index, one] of value.entries()) {
            assertMatchesSchema(one, schema.items, `${at}[${index}]`);
        }
        return;
    }
    if (schema.type === 'integer') {
        assert.equal(typeof value, 'number', `${at} 应该是数字`);
        assert.equal(Number.isInteger(value), true, `${at} 应该是整数`);
        return;
    }
    if (schema.type === 'boolean') {
        assert.equal(typeof value, 'boolean', `${at} 应该是布尔`);
        return;
    }
    if (schema.type === 'string') {
        assert.equal(typeof value, 'string', `${at} 应该是字符串`);
    }
}

test('goal_status：工具注册表里有它，参数只有可选的 sessionId（契约里不许出现 goalId）', () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const tool = statusTool(fileLedger(file));
        assert.deepEqual(
            Object.keys(tool.parameters?.properties ?? {}).sort(),
            ['sessionId'],
            '参数只该有 sessionId 一个可选项（不许有写类字段）',
        );
        assert.deepEqual(tool.parameters?.required ?? [], [], '参数必须可选');
        assert.ok(
            !('goalId' in (tool.parameters?.properties ?? {})),
            '输入参数里不许出现 goalId（目标永远跟会话走）',
        );
        assert.ok(
            !('goalId' in (tool.output?.schema?.properties ?? {})),
            '输出契约里不许出现 goalId（范围用 scope 报）',
        );
        assert.equal(tool.output?.additionalProperties, undefined);
        assert.ok(tool.output?.schema, '必须有 output.schema');
        assert.equal(typeof tool.output?.render, 'function', '必须有 output.render');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('goal_status：没有目标契约 → 全 0，且不报错', async () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({}, EXEC);
        assertMatchesSchema(value, tool.output.schema);
        assert.equal(value.ok, true, '没有契约不是错误');
        assert.equal(value.hasContract, false);
        assert.equal(value.scope, SESSION);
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

test('goal_status：有契约、有完成有未完成 → 计数与百分比对得上', async () => {
    const contract = {
        objective: '把 goal_status 装上',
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
        const value = await tool.execute({}, EXEC);
        assertMatchesSchema(value, tool.output.schema);
        assert.equal(value.ok, true);
        assert.equal(value.hasContract, true);
        assert.equal(value.scope, SESSION);
        assert.equal(value.revision, 1);
        assert.equal(value.objective, '把 goal_status 装上');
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

test('goal_status：全部完成 → 100%', async () => {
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
        const value = await tool.execute({}, EXEC);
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
            const fullValue = await fullTool.execute({}, EXEC);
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

test('goal_status：只读 —— 跑完账本文件一个字节都没变', async () => {
    const contract = {
        objective: '只读校验',
        allow: [],
        deny: [],
        acceptance: [
            {
                title: '第一条',
                milestones: [{ id: 'm1', title: '第一步', done: true }],
            },
        ],
    };
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, contract)] });
    try {
        const beforeBytes = fs.statSync(file).size;
        const beforeEntries = JSON.parse(fs.readFileSync(file, 'utf8'))[SESSION].length;
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({}, EXEC);
        assert.equal(value.ok, true);
        assert.equal(value.doneCount, 1);
        const afterBytes = fs.statSync(file).size;
        const afterEntries = JSON.parse(fs.readFileSync(file, 'utf8'))[SESSION].length;
        assert.equal(afterBytes, beforeBytes, '账本文件字节数变了 → 这个工具不是只读的');
        assert.equal(afterEntries, beforeEntries, '账本条目数变了 → 这个工具不是只读的');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
