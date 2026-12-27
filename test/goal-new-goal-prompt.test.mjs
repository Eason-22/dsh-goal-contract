/**
 * 里程碑 15：`goal_query(what:"status")` 的 `newGoalPrompt` —— 目标做完后，引导模型问用户要不要开新目标。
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
import { assertMatchesSchema } from './_schema-assert.mjs';
// ★★★ v5（0.5.0）/ P3-1：欠账的写入口已随老工具下线 ⇒ 夹具直接写账本（老欠账只读兼容）。
import { seedLegacyDebt, settleLegacyDebt } from './_legacy-debt.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-new-goal-prompt.test.mjs' });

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
/** 记一条欠账（**直接写账本** —— 0.4.0 的 goal_todo(action:"owe") 已随老工具下线，欠账从此只读兼容）。 */
async function oweOnce(ledger, content) {
    const debt = await seedLegacyDebt(ledger, SESSION, { content });
    return { ok: true, debtId: debt.id, message: `记一条欠账：${debt.content}` };
}

test('① 验收全做完 + 还有未清欠账 → newGoalPrompt 非空（引导问用户要不要开新目标）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const status = toolOf(fileLedger(file), 'goal_lifecycle');
        const value = await status.execute({ action: 'status', }, EXEC);
        assertMatchesSchema(value, status.output.schema);
        assert.equal(value.totalCount, 2, '前提：两条里程碑');
        assert.equal(value.doneCount, 2, '前提：验收全做完');
        assert.equal(typeof value.newGoalPrompt, 'string', '这个字段永远在，且是字符串');
        assert.notEqual(value.newGoalPrompt, '', '全做完 + 还有未清欠账 → 必须给引导');
        assert.ok(value.newGoalPrompt.includes('goal_note'), '引导要指路：去 goal_note（action:"list"）看还剩什么');
        assert.ok(value.newGoalPrompt.includes('action:"settle"'), '引导要给出「关掉就不提醒」的做法（点名 note 的 settle）');
        assert.ok(value.newGoalPrompt.includes('新目标'), '引导要说清是「开新目标」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('② 验收全做完 + 没有未清欠账 → newGoalPrompt 是空串', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        const status = toolOf(fileLedger(file), 'goal_lifecycle');
        const value = await status.execute({ action: 'status', }, EXEC);
        assertMatchesSchema(value, status.output.schema);
        assert.equal(value.doneCount, value.totalCount, '前提：验收全做完');
        assert.equal(value.newGoalPrompt, '', '没有未清欠账 → 空串（不是 null、不是缺字段）');
        const rendered = status.output.render({}, value);
        const text = Array.isArray(rendered) ? String(rendered[0]?.text ?? '') : '';
        assert.equal(text.includes('goal_note'), false, '没有引导时，渲染文本里一个字都不许多');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('③ 验收没做完（哪怕还有未清欠账）→ newGoalPrompt 是空串', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, PARTIAL_CONTRACT)] });
    try {
        await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const status = toolOf(fileLedger(file), 'goal_lifecycle');
        const value = await status.execute({ action: 'status', }, EXEC);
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
        const status = toolOf(fileLedger(file), 'goal_lifecycle');
        const value = await status.execute({ action: 'status', }, EXEC);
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
        const before = await toolOf(fileLedger(file), 'goal_lifecycle').execute({ action: 'status' }, EXEC);
        assert.notEqual(before.newGoalPrompt, '', '前提：豁免之前有引导');

        // ★★★ v5（0.5.0）/ P3-1：老欠账的销账入口只剩**面板**（note.settle 销的是 note）⇒
        //   夹具直接写那条销账事实（等于「用户已经在面板上销了它」）。
        await settleLegacyDebt(fileLedger(file), SESSION, owed.debtId, {
            action: 'waive',
            reason: '用户确认不用做',
        });

        const after = await toolOf(fileLedger(file), 'goal_lifecycle').execute({ action: 'status' }, EXEC);
        assert.equal(after.newGoalPrompt, '', '欠账豁免掉之后不该再提醒');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('渲染文本里带上引导 —— 宿主只把 render 的产物给模型（字段本身模型看不见）', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, DONE_CONTRACT)] });
    try {
        await oweOnce(fileLedger(file), '把剩下的收尾做完');
        const status = toolOf(fileLedger(file), 'goal_lifecycle');
        const value = await status.execute({ action: 'status', }, EXEC);
        assert.notEqual(value.newGoalPrompt, '', '前提：这条路径有引导');
        const rendered = status.output.render({}, value);
        const text = Array.isArray(rendered) ? String(rendered[0]?.text ?? '') : '';
        assert.ok(
            text.includes('goal_note'),
            `引导必须出现在渲染文本里（宿主只把 render 的产物给模型）；实际渲染= ${JSON.stringify(text)}`,
        );
        assert.ok(text.includes('新目标'), '渲染文本里要说清是「开新目标」');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('输出契约：newGoalPrompt 在 properties 里，且 status 路返回永远有它', async () => {
    const { dir, file } = tempLedgerFile({});
    try {
        const status = toolOf(fileLedger(file), 'goal_lifecycle');
        const schema = status.output?.schema;
        assert.ok(schema, '必须有 output.schema');
        // ★ goal_query 顶层必须是 additionalProperties:true —— 三条路（status/history/debts）
        //   返回字段完全不同，用严格 schema 会让另外两条路当场报「X is not a declared property」。
        //   newGoalPrompt 仍然必须**显式声明**，这才是本测试要守的东西。
        assert.equal(schema.additionalProperties, true, 'goal 顶层放开（三条路字段不同）');
        assert.ok(schema.properties?.newGoalPrompt, 'properties 里必须声明 newGoalPrompt');
        assert.deepEqual(schema.properties.newGoalPrompt, { type: 'string' }, 'newGoalPrompt 是字符串');
        // ★★★ goal_query 是**一个入口三条路**：status / history / debts 的返回键完全不同，
        //   所以顶层不能写死 required（实测写死会让另外两条路当场被判 invalid output）。
        //   这里守真正该守的：**status 那条路的真实返回里必须永远有 newGoalPrompt**。
        const statusValue = await status.execute({ action: 'status', }, { agent: { session: { id: 's-prompt' } } });
        assert.ok(
            Object.prototype.hasOwnProperty.call(statusValue, 'newGoalPrompt'),
            'status 路的返回里必须永远有 newGoalPrompt（空串而不是缺字段）',
        );
        assert.equal(typeof statusValue.newGoalPrompt, 'string', 'newGoalPrompt 必须是字符串');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
