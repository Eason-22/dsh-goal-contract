/**
 * v5（0.5.0）/ P1-1：**exec-doc 由方案自动渲染** —— 行为级用例。
 *
 * ★ 守的是什么（施工总纲 §2.6）：
 *   ① 有方案 ⇒ 执行文档**由方案渲染**（模型不用手写 markdown）；
 *   ② **五节标题逐字不变**（面板与既有读盘代码照旧认这五个）；
 *   ③ 五节**正文不许为空**（写不出内容也要有一句实话）；
 *   ④ **面板读盘兼容**：渲染出来的那份，用 changelog-store 的 readExecDoc 读得回来；
 *   ⑤ 老路径**一个字都不受影响**：没有方案时，手写 execDoc 照旧照写；
 *   ⑥ 方案与手写 execDoc **不能同时给**（两份来源对不上 ⇒ 当场拒绝）。
 *
 * ★ 夹具**不落盘**：执行文档的写入器注入的是**只记账不写文件**的探针 ——
 *   免得测试数据写进插件仓的 data/（那是用户本机目标文档的家）。
 *   唯一真的写盘的那条用临时目录（writeExecDoc + readExecDoc 的往返）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions, EXEC_DOC_SECTIONS } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { readExecDoc, writeExecDoc } from '../src/changelog-store.js';

const SILENT = { warn() {}, error() {}, info() {}, log() {} };

/** 五节标题（**逐字**，这里写死字面量 —— 实现改了要红，不许跟着改）。 */
const SECTIONS = Object.freeze([
    '## 背景与目标',
    '## 讨论过的方案',
    '## 最终定案',
    '## 排除项与原因',
    '## 关键约束',
]);

function toolOf(defs, name) {
    const found = defs.find((one) => one.name === name);
    assert.ok(found, `必须真的注册上 ${name}`);
    return found;
}

/** 造一套工具（内存账本 + 探针写入器）。 */
function setup(options = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const docs = [];
    const defs = buildGoalToolDefinitions({
        ledger,
        now: () => 1_700_000_000_000,
        logger: SILENT,
        execDocWriter: (goalId, content) => {
            docs.push({ goalId, content });
            return `/tmp/${goalId}/exec-doc.md`;
        },
        ...options,
    });
    return { ledger, defs, docs };
}

const PLAN = Object.freeze({
    objective: '把插件升到 0.5.0',
    background: '用户 2026-12-09 拍板：全做、0.5.0。',
    scope: { in: ['src/**'], out: ['面板改版'] },
    constraints: ['不改 src/index.js'],
    workItems: [{ id: 'w1', title: '验收结构改正' }],
    decisions: [{
        id: 'd1',
        decision: '里程碑为父',
        why: '用户纠正',
        alternatives: ['验收条目为父'],
        status: 'accepted',
    }],
});

const LEGACY_ACCEPTANCE = Object.freeze([
    { title: '跑通测试', milestones: [{ id: 'm1', title: 'node --test test/ 全绿' }] },
]);

// ── ① 由方案渲染 ──────────────────────────────────────────────────────────

test('★ v5：有方案 ⇒ 执行文档由方案渲染（五节标题逐字齐、正文非空）', async () => {
    const { defs, docs } = setup();
    const exec = { agent: { session: { id: 's-doc-1' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '把插件升到 0.5.0',
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    assert.equal(docs.length, 1, '★ 声明带方案 ⇒ 执行文档写了一次');

    const content = docs[0].content;
    const lines = content.split('\n').map((one) => one.trim());
    for (const section of SECTIONS) {
        assert.ok(lines.includes(section), `★ 五节标题必须逐字齐（缺「${section}」）：\n${content}`);
    }
    // ★ 五节**正文不许为空**（每一节后面都要有内容）。
    for (const section of SECTIONS) {
        const index = lines.indexOf(section);
        const body = lines.slice(index + 1).find((one) => one !== '' && !one.startsWith('## '));
        assert.ok(body !== undefined, `★「${section}」必须有正文`);
    }
    // ★ 内容来自方案：目标、范围、决策、约束都要在里面。
    assert.ok(content.includes('把插件升到 0.5.0'), '★ 目标要渲染进去');
    assert.ok(content.includes('用户 2026-12-09 拍板'), '★ 背景要渲染进去');
    assert.ok(content.includes('面板改版'), '★ 排除项要渲染进去');
    assert.ok(content.includes('不改 src/index.js'), '★ 约束要渲染进去');
    assert.ok(content.includes('里程碑为父'), '★ 决策要渲染进去');
});

test('★ v5：渲染出来的五节标题与面板读盘用的那五节**逐字一致**', async () => {
    const { defs, docs } = setup();
    const exec = { agent: { session: { id: 's-doc-2' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const lines = docs[0].content.split('\n').map((one) => one.trim());
    const rendered = SECTIONS.filter((one) => lines.includes(one));
    assert.deepEqual(rendered, SECTIONS, '★ 五节一字不差、顺序也不差');
    // ★ 与实现里的常量对账（面板按标题读，标题变了面板就找不到）。
    assert.deepEqual([...EXEC_DOC_SECTIONS], [...SECTIONS], '★ 与 EXEC_DOC_SECTIONS 逐字一致');
});

test('★ v5：面板读盘兼容 —— 渲染出来的那份，readExecDoc 读得回来', async () => {
    const { defs, docs } = setup();
    const exec = { agent: { session: { id: 's-doc-3' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plan-doc-'));
    try {
        const goalId = 's-doc-3';
        const written = writeExecDoc(goalId, docs[0].content, { pluginRoot: dir, logger: SILENT });
        assert.ok(written, '★ 执行文档必须写得出');
        const readBack = readExecDoc(goalId, dir);
        assert.equal(readBack, docs[0].content, '★ 读回来的必须与渲染的那份逐字相同');
        for (const section of SECTIONS) {
            assert.ok(String(readBack).includes(section), `★ 读回来的内容里必须有「${section}」`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★ v5：改方案 ⇒ 执行文档**覆盖写**成最新的（版本号跟着变）', async () => {
    const { defs, docs } = setup({ downgradeApproved: async () => true });
    const exec = { agent: { session: { id: 's-doc-4' } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const first = docs[0].content;
    assert.ok(first.includes('方案 v1'), '★ 第一版是 v1');

    const amended = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
        action: 'amend',
        reason: '用户要求把范围收窄一点，验收不变',
        allow: ['src/plan.js'],
    }, exec);
    assert.equal(amended?.ok, true, `修订必须成功：${String(amended?.message ?? '')}`);
    assert.equal(docs.length, 2, '★ 改完方案要再写一次执行文档');
    const second = docs[1].content;
    assert.ok(second.includes('方案 v2'), '★ 改了范围 ⇒ 版本 +1 ⇒ 文档里写 v2');
    assert.ok(second.includes('src/plan.js'), '★ 新的范围要渲染进去');
    assert.ok(second.includes('面板改版'), '★ 排除项还在');
});

test('★ v5：方案与手写 execDoc 同时给 ⇒ 当场拒绝（两份来源对不上）', async () => {
    const { ledger, defs } = setup();
    const exec = { agent: { session: { id: 's-doc-5' } } };
    const result = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: 'x',
        acceptance: LEGACY_ACCEPTANCE,
        plan: PLAN,
        execDoc: '## 背景与目标\nx\n## 讨论过的方案\nx\n## 最终定案\nx\n## 排除项与原因\nx\n## 关键约束\nx',
    }, exec);
    assert.equal(result?.ok, false, '★ 必须被拒');
    assert.ok(
        String(result?.message ?? '').includes('plan 与 execDoc 只能给一个'),
        `★ 文案要点名「plan 与 execDoc 只能给一个」，实际：${String(result?.message ?? '')}`,
    );
    assert.equal(await ledger.currentRevision('s-doc-5'), 0, '★ 拒绝时账本一个字都不写');
});

test('★ v5：老路径一个字都不受影响 —— 没有方案时手写 execDoc 照旧照写', async () => {
    const { defs, docs } = setup();
    const exec = { agent: { session: { id: 's-doc-6' } } };
    const handWritten = [
        '## 背景与目标', '手写的那份',
        '## 讨论过的方案', '手写的那份',
        '## 最终定案', '手写的那份',
        '## 排除项与原因', '手写的那份',
        '## 关键约束', '手写的那份',
    ].join('\n');
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, execDoc: handWritten,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    assert.equal(docs.length, 1, '★ 传了 execDoc 就要写一次');
    assert.equal(docs[0].content, handWritten, '★ 没有方案时写的就是模型手写的那份（逐字）');
});

test('★ v5：没有方案、也没传 execDoc ⇒ 执行文档一个字都不写', async () => {
    const { defs, docs } = setup();
    const exec = { agent: { session: { id: 's-doc-7' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    assert.equal(docs.length, 0, '★ 没方案也没手写 ⇒ 不写执行文档');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t136（第五次真机复验）：**amend 丢 execDoc 却回「已写入」**
//
//   真机现场：模型用 amend 传 execDoc，工具回「目标执行文档已写入」，
//   但磁盘上 exec-doc.md 正文**还是旧的**（时间戳变了、内容没变）。
//   病根：落盘那一步是 `finalNext?.plan ? renderPlanExecDoc(...) : execDocInput` ——
//   契约里有方案时手写正文被**整份丢弃**，返回却照样说已写入。
//
//   选的路（① 拦住，理由写在 planExecDocConflictMessage 的注释里）：
//   **一份来源** —— 有方案 ⇒ 执行文档由方案渲染；手写正文收不了
//   （收下就会被渲染结果覆盖 = 对模型说假话）。
// ═══════════════════════════════════════════════════════════════════════════

/** 模型手写的一份（五节齐）。 */
const HAND_WRITTEN = Object.freeze([
    '## 背景与目标', '手写：这是模型自己写的正文',
    '## 讨论过的方案', '手写：方案 A / B',
    '## 最终定案', '手写：就按 A',
    '## 排除项与原因', '手写：不做 C',
    '## 关键约束', '手写：不许动 D',
].join('\n'));

test('★★★ t136：amend 带 execDoc + 契约里有 plan ⇒ 拒（不许丢了手写正文还说「已写入」）', async () => {
    const { ledger, defs, docs } = setup({ downgradeApproved: async () => true });
    const goalId = 's-doc-t136-a';
    const exec = { agent: { session: { id: goalId } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const docsAfterDeclare = docs.length;
    assert.equal(docsAfterDeclare, 1, '★ 声明带方案 ⇒ 写了一次（前置条件）');
    const revisionBefore = await ledger.currentRevision(goalId);

    // ★ 关键：这次**只传 execDoc**、不传 plan —— 方案是契约里**本来就有**的。
    const amended = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'amend',
        reason: '把执行文档正文补上模型自己写的细节（用户要求）',
        execDoc: HAND_WRITTEN,
    }, exec);

    assert.equal(amended?.ok, false, '★★ 必须被拒（否则手写正文被静默丢弃，返回还说已写入）');
    const message = String(amended?.message ?? '');
    assert.match(message, /plan 与 execDoc 只能给一个/u, `★ 文案要点名两条路互斥：${message}`);
    assert.match(message, /整份覆盖/u, `★ 要说清「手写正文会被渲染结果整份覆盖」这个后果：${message}`);
    assert.match(message, /没有写入账本/u, '★ 要说清「拒绝了就不算执行」');
    assert.doesNotMatch(message, /已写入/u, '★★ 被拒时一个字都不许说「已写入」');
    // ★ 文档一个字都没多写（旧正文没被覆盖成渲染结果）。
    assert.equal(docs.length, docsAfterDeclare, '★ 被拒 ⇒ 文档一次都不许写');
    assert.equal(await ledger.currentRevision(goalId), revisionBefore, '★ 被拒 ⇒ 账本一字不动');
});

test('★★★ t136：重复 declare 带 execDoc + 契约里已有 plan ⇒ 同样拒（同一类缺口，不许只堵一条路）', async () => {
    const { ledger, defs, docs } = setup();
    const goalId = 's-doc-t136-b';
    const exec = { agent: { session: { id: goalId } } };
    await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, exec);
    const revisionBefore = await ledger.currentRevision(goalId);

    // ★ 重复 declare：这次没给 plan，但基线契约里有 ⇒ 手写正文照样会被整份丢弃。
    const again = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', execDoc: HAND_WRITTEN,
    }, exec);

    assert.equal(again?.ok, false, '★★ 必须被拒（declare 那条路也有同一个缺口）');
    const message = String(again?.message ?? '');
    assert.match(message, /plan 与 execDoc 只能给一个/u, `★ 文案要点名互斥：${message}`);
    assert.doesNotMatch(message, /已写入/u, '★ 被拒时不许说「已写入」');
    assert.equal(docs.length, 1, '★ 被拒 ⇒ 文档一次都不许多写');
    assert.equal(await ledger.currentRevision(goalId), revisionBefore, '★ 账本一字不动');
});

test('★★★ t136：说「已写入」就必须真写进去 —— 文案与磁盘逐字比对（有方案 / 无方案两路）', async () => {
    // ── ① 有方案：文案必须说清「按方案渲染」，且磁盘上就是那份 ──────────────
    const withPlan = setup({ downgradeApproved: async () => true });
    const goalIdA = 's-doc-t136-c1';
    const execA = { agent: { session: { id: goalIdA } } };
    await toolOf(withPlan.defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE, plan: PLAN,
    }, execA);
    const amended = await toolOf(withPlan.defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '用户要求把范围收窄一点，验收不变', allow: ['src/plan.js'],
    }, execA);
    assert.equal(amended?.ok, true, `修订必须成功：${String(amended?.message ?? '')}`);
    const message = String(amended?.message ?? '');
    assert.match(message, /目标执行文档已按方案渲染并写入/u, `★ 有方案时要说明是渲染出来的：${message}`);
    assert.doesNotMatch(message, /目标执行文档已写入/u, '★ 有方案时不许含混地说「已写入」（那份不是手写正文）');

    const contentA = withPlan.docs.at(-1).content;
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t136-doc-a-'));
    try {
        assert.ok(writeExecDoc(goalIdA, contentA, { pluginRoot: dirA, logger: SILENT }), '★ 执行文档要写得出来');
        const readBackA = readExecDoc(goalIdA, dirA);
        assert.equal(readBackA, contentA, '★★ 文案说写进去的那份 = 磁盘上读回来的那份（逐字相同）');
        assert.ok(String(readBackA).includes('src/plan.js'), '★ 磁盘上确实是这次渲染的新内容');
        for (const section of SECTIONS) {
            assert.ok(String(readBackA).includes(section), `★ 读回来的内容里必须有「${section}」`);
        }
    } finally {
        fs.rmSync(dirA, { recursive: true, force: true });
    }

    // ── ② 无方案：文案说「已写入」，磁盘上就是手写原文（逐字）────────────────
    const noPlan = setup();
    const goalIdB = 's-doc-t136-c2';
    const execB = { agent: { session: { id: goalIdB } } };
    await toolOf(noPlan.defs, 'goal_lifecycle').execute({
        action: 'declare', objective: 'x', acceptance: LEGACY_ACCEPTANCE,
    }, execB);
    const handAmended = await toolOf(noPlan.defs, 'goal_lifecycle').execute({
        action: 'amend', reason: '把执行文档正文补完整（用户要求）', execDoc: HAND_WRITTEN,
    }, execB);
    assert.equal(handAmended?.ok, true, `修订必须成功：${String(handAmended?.message ?? '')}`);
    const handMessage = String(handAmended?.message ?? '');
    assert.match(handMessage, /目标执行文档已写入/u, `★ 无方案时文案就是「已写入」：${handMessage}`);
    assert.doesNotMatch(handMessage, /按方案渲染/u, '★ 无方案时不许说「按方案渲染」');
    assert.equal(noPlan.docs.at(-1).content, HAND_WRITTEN, '★★ 文案说写进去的，就是模型手写的那份（逐字）');

    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t136-doc-b-'));
    try {
        assert.ok(writeExecDoc(goalIdB, noPlan.docs.at(-1).content, { pluginRoot: dirB, logger: SILENT }));
        assert.equal(readExecDoc(goalIdB, dirB), HAND_WRITTEN, '★★ 磁盘上读回来的 = 手写原文（逐字相同）');
    } finally {
        fs.rmSync(dirB, { recursive: true, force: true });
    }
});
