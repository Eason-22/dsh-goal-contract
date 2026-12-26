/**
 * 验收条目上的**可选** `trigger`（用户原话摘录）。
 *
 * 目的：每条验收/里程碑都要能回答「这是用户哪句话让你加的」。
 * 口径：
 * - 写侧 `normalizeAcceptanceItem` 收下它；读侧 `acceptanceItems` 也带得回来（往返不丢）。
 * - 上限 200 个**码点**（不是 UTF-16 码元）——emoji 不会被劈成半个。
 * - 没写 / 写歪了（非字符串）一律当空串，**不许抛**。
 * - 不写 trigger 时，`goal_status` 的渲染文本必须跟改前**逐字相同**。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import * as rules from '../src/rules.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, fileLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/acceptance-trigger.test.mjs' });

const SESSION = 'session-acceptance-trigger-0001';
const EXEC = { agent: { session: { id: SESSION } } };
/** trigger 的长度上限（码点）。规则侧导出同一个常量，这里独立写死一份当判据。 */
const TRIGGER_MAX = 200;

function fileLedger(file) {
    return createLedger(fileLedgerPort({ file, logger: { warn: () => {} } }));
}

function statusTool(ledger) {
    const definitions = buildGoalToolDefinitions({ ledger });
    // ★ v5（0.5.0）/ P3-1：查状态归 goal_lifecycle(action:"status")（老 goal_query 的 what:"status" 那一路）。
    const tool = definitions.find((one) => one.name === 'goal_lifecycle');
    assert.ok(tool, '注册表里必须有 goal');
    return tool;
}

function tempLedgerFile(entries) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-trigger-'));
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

/** 一条**不带** trigger 的契约 —— 用来盯住「渲染逐字不变」。 */
const CONTRACT_WITHOUT_TRIGGER = {
    objective: '验收条目要能回溯到用户原话',
    allow: ['src/tools.js'],
    deny: [],
    acceptance: [
        {
            title: '第一条验收',
            milestones: [{ id: 'm1', title: '第一步', done: false }],
        },
    ],
};

/**
 * 改前（HEAD）`goal_status` 对上面那份契约渲染出来的文本，**逐字**抄在这里。
 * 改后 trigger 为空时必须还是这串 —— 一个字都不许多。
 *
 * ★★★ t177（2026-12-11）：**有意变更** —— 这一档（**有契约 + 还有待办**）现在多**一行**
 *   「下一步：按里程碑往下做（0/1）」。
 *   口径由船长拍板：**`goal_lifecycle(action:"status")` 的渲染一律追加「下一步」**，
 *   不再只限「正文里没有待办条目时」（那三档是：空会话 / 全做完 / 全豁免）。
 *   理由：**模型在任何状态下都该看到「下一步做什么」**，而不是只在没事可做时看到；
 *   有清单时多一行指引不影响理解。
 *   ★ **本次唯一的期望文本变更就是上面加的这一行**；前四行**逐字未动**，
 *     断言仍然是**全文逐字相等**（不许改成「只匹配前缀」那种弱断言）。
 */
const EXPECTED_RENDER_WITHOUT_TRIGGER = [
    '目标：验收条目要能回溯到用户原话',
    '完成度：0/1（0%）',
    '[ ] 1. 第一条验收',
    '    [ ] 第一步',
    // ★ t177（2026-12-11 有意变更）：多了这一行「下一步」—— 理由见上面的说明。
    '下一步：按里程碑往下做（0/1）',
].join('\n');

test('写侧 normalizeAcceptanceItem：收下 trigger 并去掉首尾空白', () => {
    const item = rules.normalizeAcceptanceItem({
        title: '第一条验收',
        milestones: [],
        trigger: '  用户原话：「这条要能证明行为」  ',
    });
    assert.equal(item.title, '第一条验收');
    assert.equal(item.trigger, '用户原话：「这条要能证明行为」');
});

test('读侧 acceptanceItems：把 trigger 一起带回来（往返不丢）', () => {
    const written = rules.normalizeAcceptanceItem({
        title: '第一条验收',
        milestones: [{ id: 'm1', title: '第一步' }],
        trigger: '用户原话：「验收要能证明行为」',
    });
    const read = rules.acceptanceItems([written])[0];
    assert.equal(read.title, '第一条验收');
    assert.equal(read.trigger, '用户原话：「验收要能证明行为」', '写进去的 trigger 读回来必须还在');
    assert.equal(read.milestones.length, 1, '里程碑不受影响');
});

test('没写 trigger / 写歪了 → 空串，而且绝不抛', () => {
    // 写侧
    assert.equal(rules.normalizeAcceptanceItem('一句话验收').trigger, '');
    assert.equal(rules.normalizeAcceptanceItem({ title: 'x', milestones: [] }).trigger, '');
    assert.equal(rules.normalizeAcceptanceItem({ title: 'x', milestones: [], trigger: 42 }).trigger, '');
    assert.equal(rules.normalizeAcceptanceItem({ title: 'x', milestones: [], trigger: null }).trigger, '');
    // 读侧（脏数据也不抛）
    assert.equal(rules.acceptanceItems(['一句话验收'])[0].trigger, '');
    assert.equal(rules.acceptanceItems([{ title: 'x', milestones: [] }])[0].trigger, '');
    assert.equal(rules.acceptanceItems([null])[0].trigger, '');
    assert.equal(rules.acceptanceItems([42])[0].trigger, '');
    assert.equal(rules.acceptanceItems([{ title: 'x', milestones: [], trigger: 42 }])[0].trigger, '');
    assert.equal(rules.acceptanceItems([{ title: 'x', milestones: [], trigger: '  ' }])[0].trigger, '');
});

test('超长 trigger 按**码点**截到 200（emoji 不被劈成半个）', () => {
    assert.equal(rules.ACCEPTANCE_TRIGGER_MAX, TRIGGER_MAX, '规则侧导出的上限常量必须是 200');

    // ① emoji：一个 emoji = 1 个码点，但占 2 个 UTF-16 码元。
    const emoji = rules.normalizeAcceptanceItem({
        title: 'x',
        milestones: [],
        trigger: '😀'.repeat(300),
    }).trigger;
    assert.equal(Array.from(emoji).length, TRIGGER_MAX, '码点数必须正好 200');
    assert.equal(emoji.length, TRIGGER_MAX * 2, 'UTF-16 码元数应该是 400（200 个双码元 emoji）');
    assert.ok(
        Array.from(emoji).every((one) => one === '😀'),
        '每一个都必须是完整的 emoji —— 按码元切会切出半个代理对',
    );
    assert.equal(
        String.fromCodePoint(...Array.from(emoji).map((one) => one.codePointAt(0))),
        emoji,
        '整串必须是良构的（没有落单的代理对）',
    );

    // ② 中文（BMP，单码元）：码点数与码元数一致。
    const han = rules.normalizeAcceptanceItem({
        title: 'x',
        milestones: [],
        trigger: '验'.repeat(300),
    }).trigger;
    assert.equal(Array.from(han).length, TRIGGER_MAX);
    assert.equal(han.length, TRIGGER_MAX);
});

test('goal_lifecycle(action:"status")：把 trigger 原样回显（输出契约里也声明了它）', async () => {
    const contract = {
        objective: '验收条目要能回溯到用户原话',
        allow: ['src/tools.js'],
        deny: [],
        acceptance: [
            {
                title: '第一条验收',
                milestones: [{ id: 'm1', title: '第一步', done: false }],
                trigger: '用户原话：「验收要能证明行为」',
            },
            {
                title: '第二条验收',
                milestones: [],
            },
        ],
    };
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, contract)] });
    try {
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({ action: 'status' }, EXEC);
        assert.equal(value.ok, true);
        assert.equal(value.items.length, 2);
        assert.equal(value.items[0].trigger, '用户原话：「验收要能证明行为」', 'goal_status 必须回显 trigger');
        assert.equal(value.items[1].trigger, '', '没写 trigger 的条目回显空串（不是 undefined）');
        for (const item of value.items) {
            assert.ok(
                Object.prototype.hasOwnProperty.call(item, 'trigger'),
                '每个 item 都必须自带 trigger 这个键（严格输出契约要求 required）',
            );
            assert.equal(typeof item.trigger, 'string');
        }
        // 输出契约：properties 里声明了 trigger，required 里也列了它。
        const itemSchema = tool.output.schema.properties.items.items;
        assert.ok(itemSchema.properties.trigger, '输出契约里必须声明 trigger');
        assert.ok(itemSchema.required.includes('trigger'), '输出契约的 required 里必须列 trigger');
        assert.equal(itemSchema.additionalProperties, false, '严格模式：多出来的字段会被判非法');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('渲染：不写 trigger 时跟改前逐字相同；写了就能看见用户原话', async () => {
    const { dir, file } = tempLedgerFile({ [SESSION]: [declareEntry(SESSION, CONTRACT_WITHOUT_TRIGGER)] });
    try {
        const tool = statusTool(fileLedger(file));
        const value = await tool.execute({ action: 'status' }, EXEC);
        const rendered = tool.output.render({}, value);
        assert.equal(rendered[0].text, EXPECTED_RENDER_WITHOUT_TRIGGER,
            'trigger 为空时逐字相同（t177 有意变更：多一行「下一步」，其余逐字未动）');
        // ★ 注意：判据是渲染器追加的那个标记「（用户原话：」，不是「用户原话」四个字本身
        //   （fixture 的目标标题里就有「用户原话」这四个字，判据写宽了就永远为真）。
        assert.ok(!rendered[0].text.includes('（用户原话：'), 'trigger 为空时不该出现「（用户原话：…）」');

        // 有 trigger 时：标题后面挂上用户原话。
        const withTrigger = {
            ...value,
            items: [{
                index: 1,
                title: '第一条验收',
                done: false,
                milestones: [{ title: '第一步', done: false }],
                trigger: '用户说「这条要能证明行为」',
            }],
        };
        const renderedWith = tool.output.render({}, withTrigger);
        assert.ok(
            renderedWith[0].text.includes('[ ] 1. 第一条验收（用户原话：用户说「这条要能证明行为」）'),
            `有 trigger 时要能看见用户原话，实际输出：\n${renderedWith[0].text}`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
