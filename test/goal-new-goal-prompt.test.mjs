/**
 * 里程碑 15：`goal_status` 的 `newGoalPrompt` —— 目标做完后，引导模型问用户要不要开新目标。
 *
 * ★ 这个字段只是**引导**，不是闸：它给模型一句建议，**不拦任何工具调用、不改任何状态**。
 *   四种情形里只有一种非空，其余一律 `''`（空串，**不是** null、**不是**缺字段）。
 * ★ 「没清」的口径与 `goal_debts` 面板里 `status='open'` 的过滤**完全一致**
 *   （同一个 `matchesDebtQueryStatus(debt,'open')`）。
 *
 * 四种情形（本文件逐个断言）：
 *   ① 验收全做完 + 还有未清欠账 → 非空
 *   ② 验收全做完 + 没有未清欠账 → `''`
 *   ③ 验收没做完（哪怕还有未清欠账）→ `''`
 *   ④ 没有目标契约 → `''`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';

const SESSION = 'session-goal-new-goal-prompt-0001';
const EXEC = { agent: { session: { id: SESSION } } };

function fileLedger(file) {
    return createLedger(fileLedgerPort({ file, logger: { warn: () => {} } }));
}

function tempLedgerFile(entries) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-new-goal-prompt-'));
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

/**
 * 全做完的契约。
 *
 * ★ 每条验收**都必须带里程碑**：没有里程碑的验收条永远算「没做完」
 *   （handler 只认 `milestones[].done` 与账本里的 accept 记录）。
 */
const DONE_CONTRACT = {
    objective: '把新目标引导装上',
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
    ],
};

/** 还没做完的契约：第二个里程碑没勾。 */
const PARTIAL_CONTRACT = {
    objective: '还有一半没做',
    allow: [],
    deny: [],
    acceptance: [
        {
            title: '第一条：两步只做了一步',
            milestones: [
                { id: 'm1', title: '第一步', done: true },
                { id: 'm2', title: '第二步', done: false },
            ],
        },
    ],
};

function toolOf(ledger, name) {
    const definitions = buildGoalToolDefinitions({ ledger });
    const tool = definitions.find((one) => one.name === name);
    assert.ok(tool, `工具注册表里应该能查到 ${name}`);
    return tool;
}

/** 按 output.schema 校验返回值（严格 schema：未声明的字段 / 缺 required 都直接红）。 */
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

/** 记一条欠账（走真实工具路径，不手造账本条目）。 */
async function oweOnce(ledger, content) {
    const owe = toolOf(ledger, 'goal_owe');
    const result = await owe.execute({
        type: 'loose-end',
        content,
        evidence: 'C:/tmp/goal-new-goal-prompt-evidence.txt',
    }, EXEC);
    assert.equal(result.ok, true, `记欠账应当成功：${JSON.stringify(result?.message ?? result)}`);
    return result;
}

test('① 验收全做完 + 还有未清欠账 → newGoalPrompt 非空（引导问用户要不要开新目标）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const status = toolOf(fileLedger(file), 'goal_status');
        const value = await status.execute({}, EXEC);
        assertMatchesSchema(value, status.output.schema);
        assert.equal(value.totalCount, 2, '前提：两条里程碑');
        assert.equal(value.doneCount, 2, '前提：验收全做完');
        assert.equal(typeof value.newGoalPrompt, 'string', '这个字段永远在，且是字符串');
        assert.notEqual(value.newGoalPrompt, '', '全做完 + 还有未清欠账 → 必须给引导');
        assert.ok(value.newGoalPrompt.includes('goal_query'), '引导要指路：去 goal_query 看还剩什么');
        assert.ok(value.newGoalPrompt.includes('goal_todo'), '引导要给出「关掉就不提醒」的做法（点名 goal_todo）');
        assert.ok(value.newGoalPrompt.includes('新目标'), '引导要说清是「开新目标」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('② 验收全做完 + 没有未清欠账 → newGoalPrompt 是空串', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        const status = toolOf(fileLedger(file), 'goal_status');
        const value = await status.execute({}, EXEC);
        assertMatchesSchema(value, status.output.schema);
        assert.equal(value.doneCount, value.totalCount, '前提：验收全做完');
        assert.equal(value.newGoalPrompt, '', '没有未清欠账 → 空串（不是 null、不是缺字段）');
        const rendered = status.output.render({}, value);
        const text = Array.isArray(rendered) ? String(rendered[0]?.text ?? '') : '';
        assert.equal(text.includes('goal_query'), false, '没有引导时，渲染文本里一个字都不许多');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 验收没做完（哪怕还有未清欠账）→ newGoalPrompt 是空串', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, PARTIAL_CONTRACT)] });
    try {
        await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const status = toolOf(fileLedger(file), 'goal_status');
        const value = await status.execute({}, EXEC);
        assertMatchesSchema(value, status.output.schema);
        assert.equal(value.doneCount, 1);
        assert.equal(value.totalCount, 2);
        assert.equal(value.newGoalPrompt, '', '还没做完 → 不该引导开新目标');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('④ 没有目标契约 → newGoalPrompt 是空串', async () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const status = toolOf(fileLedger(file), 'goal_status');
        const value = await status.execute({}, EXEC);
        assertMatchesSchema(value, status.output.schema);
        assert.equal(value.hasContract, false);
        assert.equal(value.newGoalPrompt, '', '没有契约 → 空串');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('把欠账豁免掉之后 → 引导自己消失（关掉即不再提醒）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        const owed = await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const before = await toolOf(fileLedger(file), 'goal_status').execute({}, EXEC);
        assert.notEqual(before.newGoalPrompt, '', '前提：豁免之前有引导');

        const settle = toolOf(fileLedger(file), 'goal_settle');
        const settled = await settle.execute({
            id: owed.debtId,
            how: 'waive',
            why: '用户确认不用做',
        }, EXEC);
        assert.equal(settled.ok, true, `豁免应当成功：${JSON.stringify(settled?.message ?? settled)}`);

        const after = await toolOf(fileLedger(file), 'goal_status').execute({}, EXEC);
        assert.equal(after.newGoalPrompt, '', '欠账豁免掉之后不该再提醒');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('渲染文本里带上引导 —— 宿主只把 render 的产物给模型（字段本身模型看不见）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const status = toolOf(fileLedger(file), 'goal_status');
        const value = await status.execute({}, EXEC);
        assert.notEqual(value.newGoalPrompt, '', '前提：这条路径有引导');
        const rendered = status.output.render({}, value);
        const text = Array.isArray(rendered) ? String(rendered[0]?.text ?? '') : '';
        assert.ok(
            text.includes('goal_query'),
            `引导必须出现在渲染文本里（宿主只把 render 的产物给模型）；实际渲染= ${JSON.stringify(text)}`,
        );
        assert.ok(text.includes('新目标'), '渲染文本里要说清是「开新目标」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('输出契约：newGoalPrompt 在 properties 与 required 里（严格 schema 缺一不可）', () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const status = toolOf(fileLedger(file), 'goal_status');
        const schema = status.output?.schema;
        assert.ok(schema, '必须有 output.schema');
        assert.equal(schema.additionalProperties, false, '严格 schema');
        assert.ok(schema.properties?.newGoalPrompt, 'properties 里必须声明 newGoalPrompt');
        assert.deepEqual(schema.properties.newGoalPrompt, { type: 'string' }, 'newGoalPrompt 是字符串');
        assert.ok(
            (schema.required ?? []).includes('newGoalPrompt'),
            'required 里必须有 newGoalPrompt（漏了宿主会判 invalid output）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
