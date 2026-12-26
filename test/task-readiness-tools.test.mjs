/**
 * 任务联动「已达标·待确认」—— 工具层测试（src/tools.js：goal_milestone(list) / goal_lifecycle 回执）。
 *
 * 覆盖契约 docs/requirements-reminder-bc-20261226.md §4.4 / §4.5 / §5.3 / §7 t4：
 *   · goal_milestone(action:"list") 成功回执带 taskReadiness（只描述本次 filtered 里程碑）：
 *       ready → 「已达标·待确认」+ 通过任务 ids + 证据线索（path / pointer）+ 可照抄的 nextStep；
 *       pending → 「[待完成]」+ 任务状态；blocked → 「[被阻止]」+ status/verdict；两者不出现完整达标标签；
 *       无团队 / 无绑定项 → 不渲染任务块，旧输出逐字不变；
 *   · 注入 taskReadinessOf 优先（异步）；未注入时按会话工作区回退（readCaptainTeam → computeTaskReadiness）；
 *     回调抛错 fail-open 为 degraded 空对象，不抛穿 list；
 *   · 渲染：任务联动块追加在原有 message / nextStep 之后；完整路径的结构化 JSON 在有绑定项时附带 taskReadiness；
 *     整块 ≤2000 码点，超出用 `…另有 N 项用结构化 taskReadiness 查看` 收尾；
 *   · registerGoalTools 收下并转发 taskReadinessOf（真实注册路径）；
 *   · goal_lifecycle declare（含重复声明按修订落账）/ amend / restart（含幂等）成功回执带
 *     bindingGuidance === TASK_BINDING_GUIDANCE_TEXT 且 message 末尾附同一段；失败/拒绝回执不带；
 *   · 只读：list / declare 新增部分不写账本（无新的 accept / 无勾选变化），不改 .agent-teams 里任何文件。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions, registerGoalTools } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import {
    TASK_BINDING_GUIDANCE_TEXT,
    TASK_READINESS_LABEL,
    TASK_READINESS_MAX_NEXT_STEP_CHARS,
} from '../src/task-readiness.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：夹具全部落进它的 os-temp，
// 正常/失败/超时由共享守卫整根回收（不在系统 Temp / 仓库里留东西）。
createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/task-readiness-tools.test.mjs' });

const jsonClone = (value) => JSON.parse(JSON.stringify(value));
const workDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-task-readiness-tools-'));
const execOf = (id) => ({ agent: { session: { id } } });

// 契约夹具：m1 有两条验收条目（a1 / a2），m2、m3、m4 没有验收条目（整条里程碑算一个单元）。
const MILESTONES = [
    {
        id: 'm1',
        title: '里程碑一',
        acceptance: [
            { id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] },
            { id: 'a2', claim: '甲二', judge: 'model', rubric: ['甲二'] },
        ],
    },
    { id: 'm2', title: '里程碑二' },
    { id: 'm3', title: '里程碑三' },
    { id: 'm4', title: '里程碑四' },
];

// 团队夹具（由当前 captain 的团队提供）：
//   t2 + t4 → m1/a1 全部通过（ready）；t5 → m2 还在做（pending）；
//   t8 → m3 verdict=needs_revision（blocked）；t9 → m4 failed（blocked）。
const TEAM_TASKS = [
    {
        id: 't2', subject: '实现任务联动', kind: 'implementation', status: 'completed', coverageOf: ['m1/a1'],
        output: '实现完成，测试全绿', acceptanceResults: [{ criterion: '联动可用' }],
    },
    { id: 't4', subject: '独立验证', kind: 'verification', status: 'completed', verdict: 'pass', coverageOf: ['m1/a1'] },
    { id: 't5', subject: '还在做的任务', kind: 'implementation', status: 'in_progress', coverageOf: ['m2'] },
    { id: 't8', subject: '审查打回', kind: 'review', status: 'completed', verdict: 'needs_revision', coverageOf: ['m3'] },
    { id: 't9', subject: '失败任务', kind: 'implementation', status: 'failed', coverageOf: ['m4'] },
];

function writeTeam(workspace, teamId, team) {
    const dir = path.join(workspace, '.agent-teams', teamId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'team.json');
    fs.writeFileSync(file, JSON.stringify(team, null, 2), 'utf8');
    return file;
}

/** 写当前 captain 的团队 + 两个不应被采用的诱饵（更新的别的 captain 团队 / archive 旧团队）。 */
function seedTeams(workspace, sessionId) {
    const file = writeTeam(workspace, 'team-abc', {
        id: 'team-abc',
        name: '演示队',
        captainSessionId: sessionId,
        createdAt: 1_700_000_000_000,
        tasks: TEAM_TASKS,
    });
    // 更新的队友：captain 不是当前会话 ⇒ 不许被采用（否则 m2 会被它伪造成 ready）。
    writeTeam(workspace, 'team-zzz-other-captain', {
        captainSessionId: 'some-other-session',
        createdAt: 9_999_999_999_999,
        name: '别人的队',
        tasks: [{ id: 't-other', subject: '别的会话的任务', kind: 'implementation', status: 'completed', coverageOf: ['m2'] }],
    });
    // archive 里的旧团队：即使 captain 相同也不读（不递归 archive）。
    fs.mkdirSync(path.join(workspace, '.agent-teams', 'archive', 'team-old'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.agent-teams', 'archive', 'team-old', 'team.json'), JSON.stringify({
        captainSessionId: sessionId,
        createdAt: 9_999_999_999_998,
        tasks: [{ id: 't-archived', kind: 'implementation', status: 'completed', coverageOf: ['m2'] }],
    }), 'utf8');
    return file;
}

/** 目录树快照（只读断言：list / declare 不许写 .agent-teams）。 */
function snapshotTree(root) {
    const out = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                out.push(`d:${path.relative(root, full)}`);
                walk(full);
            } else {
                out.push(`f:${path.relative(root, full)}:${fs.readFileSync(full, 'utf8')}`);
            }
        }
    };
    walk(root);
    return out;
}

/** 注入用的规范 TaskReadiness（m2 ready；t10 通过）。 */
function injectedReadiness(over = {}) {
    return {
        version: 1,
        status: 'ready',
        teamId: 'inj-team',
        teamName: '注入队',
        teamCreatedAt: 5,
        generatedAt: 1234,
        items: [{
            targetKey: 'm2',
            kind: 'milestone',
            milestoneId: 'm2',
            acceptanceId: '',
            title: '里程碑二',
            state: 'ready',
            label: TASK_READINESS_LABEL,
            tasks: [{
                id: 't10', subject: '做里程碑二', kind: 'implementation', quality: false,
                status: 'completed', verdict: '', outcome: 'passed', reason: '',
            }],
            evidenceHints: [{
                kind: 'team-task', teamId: 'inj-team', path: '.agent-teams/inj-team/team.json',
                pointer: 'tasks[id=t10]', taskId: 't10', taskKind: 'implementation', subject: '做里程碑二',
                status: 'completed', verdict: '', outputExcerpt: 'm2 已交付', fields: ['output'],
            }],
            nextStep: '用 goal_milestone(action:"accept", milestoneId:"m2", evidence:"<引用任务 t10 的通过记录原文；见 .agent-teams/inj-team/team.json>") 提交验收；仍按既有判据判定。',
        }],
        summary: { items: 1, ready: 1, pending: 0, blocked: 0 },
        readyKeys: ['m2'],
        degraded: false,
        truncated: false,
        ...over,
    };
}

/** 建一套真实工具定义并声明目标契约（不碰 accept）。 */
async function makeEnv({ sessionId, workspace = '', taskReadinessOf = null, ledger = createLedger(memoryLedgerPort()) }) {
    const options = { ledger, downgradeApproved: async () => true, logger: { warn() {}, info() {}, debug() {}, error() {} } };
    if (workspace !== '') options.sessionWorkspace = () => workspace;
    if (taskReadinessOf !== null) options.taskReadinessOf = taskReadinessOf;
    const defs = buildGoalToolDefinitions(options);
    const exec = execOf(sessionId);
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const declared = await lifecycle.execute({ action: 'declare', objective: `目标 ${sessionId}`, milestones: jsonClone(MILESTONES) }, exec);
    return { ledger, defs, exec, lifecycle, milestone, declared };
}

const renderMilestone = (tool, args, value) => tool.output.render(args, value).map((one) => one.text).join('\n');

// ═══════════════════════════════════════════════════════════════════════════
// ① 回退路径（未注入 taskReadinessOf）：真实读 .agent-teams/<teamId>/team.json
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C）回退路径：list 带 taskReadiness（ready / pending / blocked）且渲染达标标签 + 证据线索 + 可执行下一步', async () => {
    const workspace = workDir();
    const sessionId = 'bc-tools-fallback-1';
    const env = await makeEnv({ sessionId, workspace });
    assert.equal(env.declared.ok, true, '前置：声明成功');
    const teamFile = seedTeams(workspace, sessionId);
    const treeBefore = snapshotTree(workspace);
    const entriesBefore = await env.ledger.history(sessionId);

    const listed = await env.milestone.execute({ action: 'list', status: 'all' }, env.exec);

    // ── 结构化 taskReadiness ────────────────────────────────────────────────
    assert.equal(listed.ok, true);
    assert.equal(listed.status, 'listed');
    const tr = listed.taskReadiness;
    assert.equal(typeof tr, 'object');
    assert.deepEqual(jsonClone(tr), tr, 'taskReadiness 必须 JSON-safe');
    assert.equal(tr.version, 1);
    assert.equal(tr.teamId, 'team-abc', '只采用 captainSessionId === 当前会话的团队（更新的别的 captain / archive 都不算）');
    assert.equal(tr.teamName, '演示队');
    assert.equal(tr.degraded, false);
    assert.equal(tr.status, 'blocked', '全局：有 blocked ⇒ blocked（但 readyKeys 仍含通过的目标）');
    assert.deepEqual(tr.readyKeys, ['m1/a1'], '一票否决只作用于自己绑定的目标：m1/a1 仍 ready');
    assert.deepEqual(tr.items.map((one) => one.targetKey), ['m1/a1', 'm2', 'm3', 'm4'], 'items 顺序 = 契约顺序；未绑定的 m1 / m1/a2 不出现');
    assert.deepEqual(tr.summary, { items: 4, ready: 1, pending: 1, blocked: 2 });

    const ready = tr.items[0];
    assert.equal(ready.state, 'ready');
    assert.equal(ready.label, TASK_READINESS_LABEL);
    assert.equal(ready.kind, 'acceptance');
    assert.equal(ready.acceptanceId, 'a1');
    assert.equal(ready.title, '甲一');
    assert.deepEqual(ready.tasks.map((one) => [one.id, one.status, one.verdict, one.outcome]), [
        ['t2', 'completed', '', 'passed'],
        ['t4', 'completed', 'pass', 'passed'],
    ]);
    assert.equal(ready.tasks[1].quality, true, 'verification 是质量任务；verdict=pass 可通过');
    assert.deepEqual(ready.evidenceHints.map((one) => one.pointer), ['tasks[id=t2]', 'tasks[id=t4]']);
    for (const hint of ready.evidenceHints) {
        assert.equal(hint.kind, 'team-task');
        assert.equal(hint.teamId, 'team-abc');
        assert.equal(hint.path, '.agent-teams/team-abc/team.json');
        assert.equal(hint.status, 'completed');
    }
    assert.equal(ready.evidenceHints[0].taskKind, 'implementation');
    assert.equal(ready.evidenceHints[0].verdict, '');
    assert.equal(ready.evidenceHints[0].outputExcerpt, '实现完成，测试全绿', 'outputExcerpt 是 task.output 去空白后的摘要');
    assert.deepEqual(ready.evidenceHints[0].fields, ['output', 'acceptanceResults']);
    assert.equal(ready.evidenceHints[1].verdict, 'pass');
    assert.equal(ready.nextStep, '用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<引用任务 t2、t4 的通过记录原文；见 .agent-teams/team-abc/team.json>") 提交验收；仍按既有判据判定。');
    assert.ok(Array.from(ready.nextStep).length <= TASK_READINESS_MAX_NEXT_STEP_CHARS);

    const pending = tr.items[1];
    assert.equal(pending.state, 'pending');
    assert.equal(pending.label, '', 'pending 没有达标标签');
    assert.deepEqual(pending.evidenceHints, [], '非 ready 不给证据线索');
    assert.equal(pending.nextStep, '尚未达标：等待绑定任务完成（t5）。');
    assert.equal(pending.nextStep.includes(TASK_READINESS_LABEL), false);
    assert.equal(pending.nextStep.includes('action:"accept"'), false, 'pending 不给 accept 模板');

    const blockedReview = tr.items[2];
    assert.equal(blockedReview.state, 'blocked');
    assert.equal(blockedReview.label, '');
    assert.deepEqual(blockedReview.tasks.map((one) => [one.id, one.status, one.verdict, one.outcome, one.reason]), [
        ['t8', 'completed', 'needs_revision', 'blocked', 'verdict-not-pass'],
    ]);
    assert.equal(blockedReview.nextStep, '被阻止：绑定任务未通过或已失败（t8）。');
    assert.equal(blockedReview.nextStep.includes(TASK_READINESS_LABEL), false);
    assert.equal(blockedReview.nextStep.includes('action:"accept"'), false, 'blocked 不给 accept 模板');

    const blockedFailed = tr.items[3];
    assert.equal(blockedFailed.state, 'blocked');
    assert.deepEqual(blockedFailed.tasks.map((one) => [one.id, one.status, one.verdict, one.outcome, one.reason]), [
        ['t9', 'failed', '', 'blocked', 'task-failed'],
    ]);
    assert.equal(blockedFailed.nextStep, '被阻止：绑定任务未通过或已失败（t9）。');

    // ── 渲染（全局无豁免 → 早退路径；只在 nextStep 之后追加任务联动块）──────────
    const text = renderMilestone(env.milestone, { action: 'list', status: 'all' }, listed);
    assert.equal(text.startsWith(`${listed.message}\n${listed.nextStep}\n任务联动（AgentTeams，团队 team-abc；只读，不会自动勾选；验收仍走既有判据）：`), true,
        `旧 message / nextStep 必须逐字在前，任务块追加在 nextStep 之后（实际：\n${text}）`);
    const lines = text.split('\n');
    const header = '任务联动（AgentTeams，团队 team-abc；只读，不会自动勾选；验收仍走既有判据）：';
    assert.ok(lines.includes(header), '首行逐字 = 契约模板');
    // F4（t21）：ready 行紧凑形态 = 标签 + targetKey/标题 + 通过任务 + 关键证据线索（路径 → pointers）+ 完整 nextStep，
    // 整行 ≤300 码点（常规内容放得下完整 nextStep，无需压缩后缀）。
    const readyLine = `- [${TASK_READINESS_LABEL}] m1/a1 甲一 — 任务 t2、t4 已通过；证据线索：.agent-teams/team-abc/team.json → tasks[id=t2]、tasks[id=t4]；下一步：${ready.nextStep}`;
    assert.ok(lines.includes(readyLine), `ready 行必须逐字给出标签 + 标题 + 通过任务 + 证据线索 + 可照抄 nextStep（实际：\n${text}）`);
    assert.ok(Array.from(readyLine).length <= 300, `ready 整行 ≤300 码点（实际 ${Array.from(readyLine).length}）`);
    assert.equal(readyLine.endsWith(`下一步：${ready.nextStep}`), true, '常规长度：完整可照抄 nextStep 逐字保留');
    assert.ok(lines.includes('- [待完成] m2 里程碑二 — 任务 t5 in_progress；尚未达标。'), 'pending 行逐字 = 契约模板');
    assert.ok(lines.includes('- [被阻止] m3 里程碑三 — 任务 t8 completed / verdict=needs_revision；被阻止，未通过前不会达标。'), 'blocked（verdict 非 pass）行逐字 = 契约模板');
    assert.ok(lines.includes('- [被阻止] m4 里程碑四 — 任务 t9 failed / verdict=空；被阻止，未通过前不会达标。'), 'blocked（failed，verdict 空）行逐字 = 契约模板');
    // 唯一达标标签只在 ready 行；pending / blocked 行不得含完整标签（或「已达标」）。
    const labelCount = text.split(TASK_READINESS_LABEL).length - 1;
    assert.equal(labelCount, 1, `完整达标标签只能出现 1 次（实际 ${labelCount} 次）`);
    for (const line of lines.filter((one) => one.startsWith('- [待完成]') || one.startsWith('- [被阻止]'))) {
        assert.equal(line.includes(TASK_READINESS_LABEL), false, `非 ready 行不许含完整达标标签：${line}`);
        assert.equal(line.includes('已达标'), false, `非 ready 行不许含「已达标」：${line}`);
        assert.equal(line.includes('待确认'), false, `非 ready 行不许含「待确认」：${line}`);
    }
    // 早退路径不输出结构化 JSON（旧口径）；任务块整块 ≤2000 码点。
    assert.equal(text.includes('结构化（JSON）'), false, '全局无豁免走早退路径：不输出结构化 JSON');
    const block = text.slice(text.indexOf(header));
    assert.ok(Array.from(block).length <= 2000, `任务联动块 ≤2000 码点（实际 ${Array.from(block).length}）`);

    // ── 只读：不写账本 / 不自动 accept / 不改团队文件 / 不改盘点进度 ─────────────
    const entriesAfter = await env.ledger.history(sessionId);
    assert.deepEqual(entriesAfter, entriesBefore, 'list 不许写账本（entries 一条不多、一条不改）');
    assert.deepEqual(entriesAfter.filter((one) => one.kind === 'accept'), [], '没有 accept：不自动勾选');
    assert.deepEqual(snapshotTree(workspace), treeBefore, 'list 不许改 .agent-teams 下任何文件');
    assert.equal(fs.readFileSync(teamFile, 'utf8').includes('needs_revision'), true);
    const m1 = listed.milestones.find((one) => one.id === 'm1');
    assert.equal(m1.acceptance.find((one) => one.id === 'a1').done, false, 'ready 不等于已验收：账本里仍是未勾');
    assert.equal(listed.progress.done, 0, '进度计数不因 taskReadiness 改变');
    assert.equal(listed.progress.percent, 0);
    // 再次 list 仍不写账本（每次现读团队快照，不缓存、不落盘）。
    const again = await env.milestone.execute({ action: 'list' }, env.exec);
    assert.equal(again.taskReadiness.items[0].state, 'ready');
    assert.deepEqual(await env.ledger.history(sessionId), entriesBefore);
});

// ═══════════════════════════════════════════════════════════════════════════
// ② 过滤范围 / 完整路径的 JSON payload / 无绑定项零回归
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C）：status / milestoneId 过滤后 taskReadiness 只描述 filtered 里程碑；完整路径 JSON 附带它，空范围不渲染任务块', async () => {
    const workspace = workDir();
    const sessionId = 'bc-tools-scope-1';
    const env = await makeEnv({ sessionId, workspace });
    seedTeams(workspace, sessionId);
    const tool = env.milestone;

    // ① 只看 m1：m1 下两个未处理目标，但只有 m1/a1 绑定了通过任务 ⇒ 只有它 ready；m2/m3/m4 的项必须被过滤掉。
    const byM1 = await tool.execute({ action: 'list', milestoneId: 'm1' }, env.exec);
    assert.equal(byM1.ok, true);
    assert.deepEqual(byM1.taskReadiness.items.map((one) => one.targetKey), ['m1/a1']);
    assert.deepEqual(byM1.taskReadiness.readyKeys, ['m1/a1']);
    assert.equal(byM1.taskReadiness.status, 'ready');
    assert.deepEqual(byM1.taskReadiness.summary, { items: 1, ready: 1, pending: 0, blocked: 0 });
    assert.equal(byM1.taskReadiness.teamId, 'team-abc');
    const m1Text = renderMilestone(tool, { action: 'list', milestoneId: 'm1' }, byM1);
    assert.ok(m1Text.includes(`- [${TASK_READINESS_LABEL}] m1/a1 甲一 — 任务 t2、t4 已通过`), `m1 视图渲染 ready 行：\n${m1Text}`);
    assert.equal(m1Text.includes('[待完成]'), false, '被过滤掉的 m2 不许出现');
    assert.equal(m1Text.includes('[被阻止]'), false, '被过滤掉的 m3 / m4 不许出现');
    // 可见文本里完整达标标签只出现 1 次（结构化 JSON 行里 label 字段是数据，不计入可见文案）。
    const m1VisibleText = m1Text.split('\n').filter((line) => !line.startsWith('结构化（JSON）：')).join('\n');
    assert.equal(m1VisibleText.split(TASK_READINESS_LABEL).length - 1, 1, 'm1 视图可见文案里只有一条 ready 行带达标标签');

    // ② 只看 m3：只有 blocked 项 → 没有完整达标标签、没有 accept 模板。
    const byM3 = await tool.execute({ action: 'list', milestoneId: 'm3' }, env.exec);
    assert.deepEqual(byM3.taskReadiness.items.map((one) => one.targetKey), ['m3']);
    assert.equal(byM3.taskReadiness.status, 'blocked');
    assert.deepEqual(byM3.taskReadiness.readyKeys, []);
    const m3Text = renderMilestone(tool, { action: 'list', milestoneId: 'm3' }, byM3);
    assert.ok(m3Text.includes('- [被阻止] m3 里程碑三 — 任务 t8 completed / verdict=needs_revision；被阻止，未通过前不会达标。'));
    assert.equal(m3Text.includes(TASK_READINESS_LABEL), false, 'blocked-only 视图里不许出现完整达标标签');
    assert.equal(m3Text.includes('已达标'), false);
    // 任务联动块里的 blocked 行不给 accept 模板（旧的既有 nextStep 仍照旧给出可执行的 accept 入口，不受影响）。
    const m3Block = m3Text.slice(m3Text.indexOf('任务联动（AgentTeams，团队 team-abc；'));
    assert.ok(m3Block.includes('- [被阻止] m3 '), 'm3 视图的任务块含 blocked 行');
    for (const line of m3Block.split('\n').filter((one) => one.startsWith('- [被阻止]') || one.startsWith('- [待完成]'))) {
        assert.equal(line.includes('action:"accept"'), false, `任务块的 blocked/pending 行不许给 accept 模板：${line}`);
        assert.equal(line.includes(TASK_READINESS_LABEL), false);
    }

    // ③ status:"done" → filtered 为空 ⇒ taskReadiness 空（原本有绑定 → unbound）；渲染无任务块。
    const done = await tool.execute({ action: 'list', status: 'done' }, env.exec);
    assert.equal(done.ok, true);
    assert.deepEqual(done.milestones, []);
    assert.deepEqual(done.taskReadiness.items, []);
    assert.deepEqual(done.taskReadiness.readyKeys, []);
    assert.equal(done.taskReadiness.status, 'unbound');
    assert.equal(done.taskReadiness.teamId, 'team-abc', '空范围仍如实带团队信息（不是伪造的 ready）');
    const doneText = renderMilestone(tool, { action: 'list', status: 'done' }, done);
    assert.equal(doneText.includes('任务联动'), false, '没有绑定项 → 不渲染任务块');
    assert.equal(doneText.includes(TASK_READINESS_LABEL), false);
    assert.equal(doneText.includes('[待完成]'), false);
    assert.equal(doneText.includes('[被阻止]'), false);

    // ④ status:"open"（scoped → 完整路径）：结构化 JSON 在 nextStep 之前，任务块在 nextStep 之后；payload 带 taskReadiness。
    const open = await tool.execute({ action: 'list', status: 'open' }, env.exec);
    const openText = renderMilestone(tool, { action: 'list', status: 'open' }, open);
    const jsonLineIndex = openText.split('\n').findIndex((line) => line.startsWith('结构化（JSON）：'));
    assert.ok(jsonLineIndex >= 0, '完整路径必须输出结构化 JSON');
    const nextStepIndex = openText.indexOf(`\n${open.nextStep}\n`);
    const blockIndex = openText.indexOf('\n任务联动（AgentTeams，团队 team-abc；');
    assert.ok(jsonLineIndex >= 0 && openText.indexOf('结构化（JSON）：') < nextStepIndex && nextStepIndex < blockIndex,
        `顺序必须是：结构化 JSON → nextStep → 任务联动块（实际：\n${openText}）`);
    const payload = JSON.parse(openText.split('\n')[jsonLineIndex].slice('结构化（JSON）：'.length));
    assert.deepEqual(payload.taskReadiness, open.taskReadiness, '完整路径 JSON payload 必须附带同一份 taskReadiness（非空时）');
    assert.equal(payload.taskReadiness.readyKeys.includes('m1/a1'), true);
    // 老 payload 字段原样仍在
    assert.equal(payload.status, 'listed');
    assert.equal(payload.scope.status, 'open');
    assert.equal(typeof payload.progress.done, 'number');
    // 划掉一个里程碑也不会让任务块混入它：milestoneId:"m1" + status:"open" 也走完整路径。
    const both = await tool.execute({ action: 'list', status: 'open', milestoneId: 'm1' }, env.exec);
    const bothText = renderMilestone(tool, { action: 'list', status: 'open', milestoneId: 'm1' }, both);
    assert.equal(both.taskReadiness.items.length, 1);
    assert.ok(bothText.includes(`- [${TASK_READINESS_LABEL}] m1/a1 甲一`));
    assert.equal(bothText.includes('m2 里程碑二'), false);
});

// ═══════════════════════════════════════════════════════════════════════════
// ③ 注入优先 / 异步 / 抛错 fail-open / 不虚构
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C）：注入 taskReadinessOf 优先（异步、参数是会话 id）；过滤范围照算；回调抛错 → degraded 空且 list 照常', async () => {
    const calls = [];
    const injected = injectedReadiness();
    const env = await makeEnv({
        sessionId: 'bc-tools-injected-1',
        taskReadinessOf: async (id) => {
            calls.push(id);
            return jsonClone(injected);
        },
    });
    const listed = await env.milestone.execute({ action: 'list', status: 'all' }, env.exec);
    assert.deepEqual(calls, ['bc-tools-injected-1'], '回调只按当前会话 id 调用一次（不查别的会话）');
    assert.equal(listed.ok, true);
    assert.equal(listed.taskReadiness.teamId, 'inj-team', '注入值优先于回退（回退在这里没工作区，会得到 no-team/degraded）');
    assert.equal(listed.taskReadiness.status, 'ready');
    assert.deepEqual(listed.taskReadiness.items.map((one) => one.targetKey), ['m2'], '注入值仍按 filtered 里程碑过滤（m2 保留）');
    assert.deepEqual(listed.taskReadiness.readyKeys, ['m2']);
    const text = renderMilestone(env.milestone, { action: 'list', status: 'all' }, listed);
    assert.ok(text.includes('任务联动（AgentTeams，团队 inj-team；只读，不会自动勾选；验收仍走既有判据）：'));
    const injectedLine = `- [${TASK_READINESS_LABEL}] m2 里程碑二 — 任务 t10 已通过；证据线索：.agent-teams/inj-team/team.json → tasks[id=t10]；下一步：${injected.items[0].nextStep}`;
    assert.ok(text.includes(injectedLine), `注入的 ready 项必须渲染标签 + 证据线索 + 下一步：\n${text}`);
    assert.ok(Array.from(injectedLine).length <= 300, `注入的 ready 行也 ≤300 码点（实际 ${Array.from(injectedLine).length}）`);

    // 过滤到 m1：注入的是 m2 的 ready 项 ⇒ 被过滤掉（不串范围、不虚构）。
    const onlyM1 = await env.milestone.execute({ action: 'list', milestoneId: 'm1' }, env.exec);
    assert.deepEqual(calls, ['bc-tools-injected-1', 'bc-tools-injected-1']);
    assert.deepEqual(onlyM1.taskReadiness.items, []);
    assert.deepEqual(onlyM1.taskReadiness.readyKeys, []);
    assert.equal(onlyM1.taskReadiness.status, 'unbound');
    assert.equal(onlyM1.taskReadiness.readyKeys.includes('m2'), false);
    const onlyM1Text = renderMilestone(env.milestone, { action: 'list', milestoneId: 'm1' }, onlyM1);
    assert.equal(onlyM1Text.includes('任务联动'), false);
    assert.equal(onlyM1Text.includes(TASK_READINESS_LABEL), false);

    // 回调抛错：fail-open 为 degraded 空对象，list 仍成功、旧 message/nextStep 照常、不抛、不写账本。
    const ledger = createLedger(memoryLedgerPort());
    let thrown = 0;
    const broken = await makeEnv({
        sessionId: 'bc-tools-injected-throws',
        ledger,
        taskReadinessOf: async () => {
            thrown += 1;
            throw new Error('readiness 回调炸了');
        },
    });
    const entriesBefore = await ledger.history('bc-tools-injected-throws');
    const degraded = await broken.milestone.execute({ action: 'list', status: 'all' }, broken.exec);
    assert.equal(thrown, 1);
    assert.equal(degraded.ok, true, '回调抛错不许抛穿 list');
    assert.equal(degraded.status, 'listed');
    assert.equal(degraded.taskReadiness.status, 'degraded');
    assert.equal(degraded.taskReadiness.degraded, true);
    assert.deepEqual(degraded.taskReadiness.items, []);
    assert.deepEqual(degraded.taskReadiness.readyKeys, []);
    assert.equal(typeof degraded.message, 'string');
    assert.ok(degraded.message.startsWith('里程碑 4 条'));
    assert.ok(degraded.nextStep.startsWith('下一步：'));
    const degradedText = renderMilestone(broken.milestone, { action: 'list', status: 'all' }, degraded);
    assert.equal(degradedText, `${degraded.message}\n${degraded.nextStep}`, 'degraded 时渲染与旧版逐字一致（不渲染任务块）');
    assert.equal(degradedText.includes('任务联动'), false);
    assert.equal(degradedText.includes(TASK_READINESS_LABEL), false);
    assert.deepEqual(await ledger.history('bc-tools-injected-throws'), entriesBefore, '回调抛错也不写账本');

    // 回调返回 null / 坏值：规范化为空 unavailable（不虚构 ready、不渲染）。
    const nullEnv = await makeEnv({ sessionId: 'bc-tools-injected-null', taskReadinessOf: async () => null });
    const nullListed = await nullEnv.milestone.execute({ action: 'list' }, nullEnv.exec);
    assert.equal(nullListed.ok, true);
    assert.equal(nullListed.taskReadiness.status, 'unavailable');
    assert.deepEqual(nullListed.taskReadiness.items, []);
    assert.deepEqual(nullListed.taskReadiness.readyKeys, []);
    assert.equal(renderMilestone(nullEnv.milestone, { action: 'list' }, nullListed).includes('任务联动'), false);
});

// ═══════════════════════════════════════════════════════════════════════════
// ④ 真实注册路径：registerGoalTools 收下并转发 taskReadinessOf
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C）：registerGoalTools 收下并转发 taskReadinessOf（中间层漏转发 ⇒ 真机永远拿不到注入实现）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const registered = new Map();
    const ctx = {
        inject: (_deps, fn) => fn({
            tools: {
                register: (definition) => {
                    registered.set(definition.name, definition);
                    return () => {};
                },
            },
        }),
        on: () => {},
    };
    const calls = [];
    const injected = injectedReadiness();
    registerGoalTools(ctx, {
        ledger,
        logger: { warn() {}, info() {}, debug() {}, error() {} },
        taskReadinessOf: async (id) => {
            calls.push(id);
            return jsonClone(injected);
        },
    });
    const lifecycle = registered.get('goal_lifecycle');
    const milestone = registered.get('goal_milestone');
    assert.ok(lifecycle && milestone, '四个工具必须真的注册出来');
    const exec = execOf('bc-tools-registered');
    const declared = await lifecycle.execute({ action: 'declare', objective: '注册路径', milestones: jsonClone(MILESTONES) }, exec);
    assert.equal(declared.ok, true);
    const listed = await milestone.execute({ action: 'list', status: 'all' }, exec);
    assert.deepEqual(calls, ['bc-tools-registered'], '注册后的 goal_milestone(list) 必须调用注入的 taskReadinessOf');
    assert.equal(listed.ok, true);
    assert.equal(listed.taskReadiness.teamId, 'inj-team', '转发成功：taskReadiness 来自注入回调而不是回退');
    assert.deepEqual(listed.taskReadiness.readyKeys, ['m2']);
    assert.equal(listed.taskReadiness.items[0].state, 'ready');
    const text = renderMilestone(milestone, { action: 'list', status: 'all' }, listed);
    assert.ok(text.includes(`- [${TASK_READINESS_LABEL}] m2 里程碑二 — 任务 t10 已通过；证据线索：.agent-teams/inj-team/team.json → tasks[id=t10]`));
    assert.ok(text.includes(`下一步：${injected.items[0].nextStep}`));

    // 注入回调抛错 → 注册路径同样 fail-open（不抛、list 正常）。
    const ledger2 = createLedger(memoryLedgerPort());
    const registered2 = new Map();
    registerGoalTools({
        inject: (_deps, fn) => fn({ tools: { register: (definition) => { registered2.set(definition.name, definition); return () => {}; } } }),
        on: () => {},
    }, {
        ledger: ledger2,
        logger: { warn() {}, info() {}, debug() {}, error() {} },
        taskReadinessOf: async () => { throw new Error('boom'); },
    });
    const exec2 = execOf('bc-tools-registered-throws');
    await registered2.get('goal_lifecycle').execute({ action: 'declare', objective: '注册路径抛错', milestones: jsonClone(MILESTONES) }, exec2);
    const degraded = await registered2.get('goal_milestone').execute({ action: 'list' }, exec2);
    assert.equal(degraded.ok, true);
    assert.equal(degraded.taskReadiness.status, 'degraded');
    assert.deepEqual(degraded.taskReadiness.items, []);
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑤ goal_lifecycle 成功回执的 coverageOf 绑定引导
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C）：goal_lifecycle declare / 重复声明按修订 / amend / restart 成功回执带 bindingGuidance 且 message 末尾附同一段；失败回执不带；不自动 accept', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, downgradeApproved: async () => true, logger: { warn() {}, info() {}, debug() {}, error() {} } });
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const exec = execOf('bc-tools-guidance');
    const suffix = `\n\n${TASK_BINDING_GUIDANCE_TEXT}`;
    const baseDeclare = {
        action: 'declare',
        objective: '引导测试',
        milestones: [{ id: 'm1', title: '甲', acceptance: [{ id: 'a1', claim: '甲一', judge: 'model', rubric: ['甲一'] }] }],
    };

    // 引导文本本身：逐字来自 task-readiness.js，覆盖三种 coverageOf 写法 + 不自动勾选 + 质量任务 verdict 规则。
    assert.equal(TASK_BINDING_GUIDANCE_TEXT, '【任务绑定引导】如果用 AgentTeams 把里程碑分派给成员：在 agent_teams_create_task（或规划阶段的 agent_teams_edit_plan update_task）的 coverageOf 里填里程碑 id（如 "m1"）、验收键（如 "m1/a1"）或精确的里程碑标题/验收原文。绑定任务全部 completed 且质量任务（requirements / review / verification）verdict 为空或 pass 时，goal_milestone(action:"list") 与面板会显示「已达标·待确认」并给出证据线索；它不会自动勾选，验收仍按既有判据走 goal_milestone(action:"accept")。');
    assert.ok(Array.from(TASK_BINDING_GUIDANCE_TEXT).length <= 341, '引导不超过契约冻结长度（341 码点）');
    for (const needle of ['coverageOf', '"m1"', '"m1/a1"', '精确的里程碑标题/验收原文', 'requirements / review / verification', 'verdict 为空或 pass', '已达标·待确认', '不会自动勾选', 'goal_milestone(action:"accept")']) {
        assert.ok(TASK_BINDING_GUIDANCE_TEXT.includes(needle), `引导必须包含：${needle}`);
    }

    // ① declare 成功
    const declared = await lifecycle.execute(baseDeclare, exec);
    assert.equal(declared.ok, true);
    assert.equal(declared.status, 'ok');
    assert.equal(declared.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT);
    assert.ok(declared.message.startsWith('目标契约已声明（revision 1）。'), '旧 message 开头逐字不变');
    assert.ok(declared.message.endsWith(suffix), 'message 末尾必须追加同一段引导');
    assert.equal(declared.message.split(TASK_BINDING_GUIDANCE_TEXT).length - 1, 1, '引导只出现一次');
    assert.equal(lifecycle.output.render({ action: 'declare' }, declared).map((one) => one.text).join('\n'), declared.message, '渲染（交给模型的文本）必须带引导');
    assert.deepEqual((await ledger.history('bc-tools-guidance')).filter((one) => one.kind === 'accept'), [], 'declare 不自动写 accept');

    // ② 失败回执不带（空声明；重复声明无变化）
    const badDeclare = await lifecycle.execute({ action: 'declare' }, exec);
    assert.equal(badDeclare.ok, false);
    assert.equal(Object.prototype.hasOwnProperty.call(badDeclare, 'bindingGuidance'), false, '失败回执不带 bindingGuidance');
    assert.equal(String(badDeclare.message).includes('【任务绑定引导】'), false, '失败回执 message 不附引导');
    const noChange = await lifecycle.execute(baseDeclare, exec);
    assert.equal(noChange.ok, false, '重复声明没有任何变化 → 拒绝');
    assert.equal(Object.prototype.hasOwnProperty.call(noChange, 'bindingGuidance'), false);
    assert.equal(String(noChange.message).includes('【任务绑定引导】'), false);

    // ③ 重复声明按修订成功（只改 objective ⇒ 不需批准）同样带
    const redeclared = await lifecycle.execute({ ...baseDeclare, objective: '引导测试（修订目标文本）' }, exec);
    assert.equal(redeclared.ok, true, `重复声明按修订落账应成功：${redeclared.message}`);
    assert.equal(redeclared.kind, 'amend');
    assert.equal(redeclared.revision, 2);
    assert.equal(redeclared.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT);
    assert.ok(redeclared.message.startsWith('目标契约已修订（revision 2'), '重复声明的旧 message 前缀不变');
    assert.ok(redeclared.message.endsWith(suffix));

    // ④ amend 成功；amend 失败不带
    const amended = await lifecycle.execute({ action: 'amend', reason: '补充说明一下修订理由', objective: '引导测试（amend）' }, exec);
    assert.equal(amended.ok, true, `amend 应成功：${amended.message}`);
    assert.equal(amended.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT);
    assert.ok(amended.message.startsWith('目标契约已修订（revision 3，改动：objective）。理由：补充说明一下修订理由'));
    assert.ok(amended.message.endsWith(suffix), 'amend message 末尾附引导');
    assert.equal(lifecycle.output.render({ action: 'amend' }, amended).map((one) => one.text).join('\n'), amended.message);
    const badAmend = await lifecycle.execute({ action: 'amend', reason: '短' }, exec);
    assert.equal(badAmend.ok, false);
    assert.equal(Object.prototype.hasOwnProperty.call(badAmend, 'bindingGuidance'), false);
    assert.equal(String(badAmend.message).includes('【任务绑定引导】'), false);

    // ⑤ 造一个「已完成」状态（仅测试夹具：直接追加一条 complete 记录），再走 restart 成功 + 幂等 restart。
    const current = await ledger.read('bc-tools-guidance');
    await ledger.append({
        goalId: 'bc-tools-guidance',
        revision: await ledger.currentRevision('bc-tools-guidance'),
        at: 1_800_000_000_000,
        kind: 'complete',
        state: 'complete',
        from: current,
        to: current,
        reason: '测试夹具：已收尾',
        by: 'model',
    });
    assert.equal((await ledger.state('bc-tools-guidance')).state, 'complete');
    const restarted = await lifecycle.execute({ action: 'restart', reason: '还有活没干完，重新开工' }, exec);
    assert.equal(restarted.ok, true, `restart 应成功：${restarted.message}`);
    assert.equal(restarted.restarted, true);
    assert.equal(restarted.state, 'active');
    assert.equal(restarted.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT);
    assert.ok(restarted.message.startsWith('目标已恢复为「进行中」'), '旧 message 开头逐字不变');
    assert.ok(restarted.message.endsWith(suffix), 'restart message 末尾附引导');
    assert.equal(lifecycle.output.render({ action: 'restart' }, restarted).map((one) => one.text).join('\n'), restarted.message);
    const again = await lifecycle.execute({ action: 'restart', reason: '再点一次' }, exec);
    assert.equal(again.ok, true);
    assert.equal(again.restarted, false, '已在进行中 → 幂等成功不写账本');
    assert.equal(again.bindingGuidance, TASK_BINDING_GUIDANCE_TEXT, '幂等成功回执同样带引导');
    assert.ok(again.message.startsWith('这个目标已经是「进行中」，不用恢复（本次没有写入账本）。'));
    assert.ok(again.message.endsWith(suffix));

    // ⑥ restart 失败不带（没有契约）
    const noContract = await lifecycle.execute({ action: 'restart', reason: '没有目标' }, execOf('bc-tools-guidance-none'));
    assert.equal(noContract.ok, false);
    assert.equal(Object.prototype.hasOwnProperty.call(noContract, 'bindingGuidance'), false);
    assert.equal(String(noContract.message).includes('【任务绑定引导】'), false);

    // ⑦ 全程不自动 accept：账本里零条 accept；里程碑仍未勾（guide 不是完成）。
    const finalEntries = await ledger.history('bc-tools-guidance');
    assert.deepEqual(finalEntries.filter((one) => one.kind === 'accept'), [], 'lifecycle 成功回执的引导不写任何 accept');
    const listed = await milestone.execute({ action: 'list' }, exec);
    assert.equal(listed.ok, true);
    assert.equal(listed.progress.done, 0);
    assert.equal(listed.milestones[0].acceptance[0].done, false);
    assert.deepEqual(listed.taskReadiness.items, [], '没有团队 ⇒ 没有任何任务联动项（不虚构）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑥ 渲染上限：长内容整块 ≤2000 码点、超出用「…另有 N 项用结构化 taskReadiness 查看」收尾
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C + t21/F4）：任务联动块超长时整块 ≤2000 码点，放不下的目标用「…另有 N 项用结构化 taskReadiness 查看」收尾；每个 ready 行 ≤300 且保留可执行 nextStep 开头 + 关键证据线索', async () => {
    const longTitle = '很长很长的里程碑标题'.repeat(20); // 归一化会截到 ≤120 码点
    const longNextStep = `用 goal_milestone(action:"accept", milestoneId:"m2", evidence:"<引用任务 t2、t4、t6、t8、t10、t12、t14、t16 的通过记录原文；见 .agent-teams/long-team/team.json；并逐条核对 acceptanceResults 与 commandsRun 的实际退出码、输出摘要和改动文件清单，确保每条验收判据都有对应证据可查>") 提交验收；仍按既有判据判定。`;
    assert.ok(Array.from(longNextStep).length <= TASK_READINESS_MAX_NEXT_STEP_CHARS, '夹具 nextStep 本身在契约上限内');
    const makeItem = (targetKey, kind, acceptanceId, title, nextStep) => ({
        targetKey,
        kind,
        milestoneId: targetKey.split('/')[0],
        acceptanceId,
        title,
        state: 'ready',
        label: TASK_READINESS_LABEL,
        nodeOnly: false,
        pendingChildKeys: [],
        tasks: [{
            id: 't2', subject: '实现', kind: 'implementation', quality: false,
            status: 'completed', verdict: '', outcome: 'passed', reason: '',
        }],
        evidenceHints: [{
            kind: 'team-task', teamId: 'long-team', path: '.agent-teams/long-team/team.json',
            pointer: 'tasks[id=t2]', taskId: 't2', taskKind: 'implementation', subject: '实现',
            status: 'completed', verdict: '', outputExcerpt: '完成', fields: ['output'],
        }],
        nextStep,
    });
    // 只用「本身就是未勾项」的 ready 目标（验收叶子 m1/a1… 与无子项里程碑 m2/m3/m4）——
    // 父节点 m1 带未勾子验收时按父子口径不显示完整达标标签（另有专测），这里不混入。
    // 共 8 项：每行被压到 ≤300 后，整块 2000 码点仍放不下全部 ⇒ 触发溢出提示（⑥ 的溢出机制仍有判别力）。
    const targets = [
        ['m1/a1', 'acceptance', 'a1', 'milestoneId:"m1", acceptanceId:"a1"'],
        ['m1/a2', 'acceptance', 'a2', 'milestoneId:"m1", acceptanceId:"a2"'],
        ['m1/a3', 'acceptance', 'a3', 'milestoneId:"m1", acceptanceId:"a3"'],
        ['m1/a4', 'acceptance', 'a4', 'milestoneId:"m1", acceptanceId:"a4"'],
        ['m1/a5', 'acceptance', 'a5', 'milestoneId:"m1", acceptanceId:"a5"'],
        ['m2', 'milestone', '', 'milestoneId:"m2"'],
        ['m3', 'milestone', '', 'milestoneId:"m3"'],
        ['m4', 'milestone', '', 'milestoneId:"m4"'],
    ];
    const items = targets.map(([targetKey, kind, acceptanceId, locator]) => makeItem(
        targetKey,
        kind,
        acceptanceId,
        longTitle,
        longNextStep.replace('milestoneId:"m2"', locator),
    ));
    assert.equal(new Set(items.map((item) => item.nextStep)).size, targets.length, '夹具：每个目标各有自己的 nextStep');
    const full = injectedReadiness({
        status: 'ready',
        teamId: 'long-team',
        teamName: '长标题队',
        items,
        summary: { items: targets.length, ready: targets.length, pending: 0, blocked: 0 },
        readyKeys: targets.map(([targetKey]) => targetKey),
    });
    const env = await makeEnv({ sessionId: 'bc-tools-overflow', taskReadinessOf: async () => jsonClone(full) });
    const listed = await env.milestone.execute({ action: 'list', status: 'all' }, env.exec);
    assert.equal(listed.taskReadiness.items.length, targets.length, `结构化 taskReadiness 仍是全量 ${targets.length} 项（渲染才截）`);
    const text = renderMilestone(env.milestone, { action: 'list', status: 'all' }, listed);
    const header = '任务联动（AgentTeams，团队 long-team；只读，不会自动勾选；验收仍走既有判据）：';
    const block = text.slice(text.indexOf(header));
    assert.ok(block.startsWith(header), '有任务块');
    assert.ok(Array.from(block).length <= 2000, `整块必须 ≤2000 码点（实际 ${Array.from(block).length}）`);
    const lines = block.split('\n');
    const itemLines = lines.filter((line) => line.startsWith(`- [${TASK_READINESS_LABEL}] `));
    const overflow = lines.find((line) => line.startsWith('…另有 '));
    assert.ok(overflow, `超出时必须用溢出提示收尾（实际：\n${block}）`);
    assert.match(overflow, /^…另有 \d+ 项用结构化 taskReadiness 查看$/u);
    const omitted = Number(overflow.match(/…另有 (\d+) 项/u)[1]);
    assert.ok(omitted >= 1, '至少省略了 1 项');
    assert.equal(itemLines.length + omitted, targets.length, '已显示项 + 省略项 = 全部 ready 项（一项不多一项不少）');
    assert.ok(itemLines.length >= 1, '至少显示第一项（不能整块吞掉）');
    // F4：每个 ready 行整行 ≤300 码点。长 nextStep 放不下时：
    //   · 仍保留可执行调用开头 + 定位参数（goal_milestone(action:"accept", …）——模型知道该调什么；
    //   · 仍保留关键证据线索（证据文件路径 + 首个 pointer）；
    //   · 被裁的尾部用 `…` 收尾，行尾指向结构化 taskReadiness（完整 nextStep / 证据线索在那里逐字保留）。
    for (const line of itemLines) {
        const matchedTarget = targets.find(([targetKey]) => line.startsWith(`- [${TASK_READINESS_LABEL}] ${targetKey} `));
        assert.ok(matchedTarget, `显示行必须点名结构化 targetKey：${line}`);
        const [, , , locator] = matchedTarget;
        const matched = items.find((item) => line.startsWith(`- [${TASK_READINESS_LABEL}] ${item.targetKey} `));
        const length = Array.from(line).length;
        assert.ok(length <= 300, `每个 ready 行整行 ≤300 码点（实际 ${length}）：${line}`);
        assert.equal(line.isWellFormed(), true, '码点安全：不切坏代理对');
        assert.ok(line.includes(`任务 t2 已通过`), `保留任务依据：${line}`);
        assert.ok(line.includes('证据线索：.agent-teams/long-team/team.json → tasks[id=t2]'), `保留关键证据线索（路径 + pointer）：${line}`);
        assert.ok(line.includes(`下一步：用 goal_milestone(action:"accept", ${locator}, evidence:"<引用任务 t2、`), `保留可执行 nextStep 开头 + 定位参数：${line}`);
        assert.ok(line.endsWith('…（详见结构化 taskReadiness）'), `超长行用省略收尾并指向结构化 taskReadiness：${line}`);
        assert.equal(line.endsWith(`下一步：${matched.nextStep}`), false, '这一夹具的 nextStep 本身超出一行预算 ⇒ 必须省略而非撑破 300');
    }
    // 整块 ≤2000，且旧 message/nextStep 在块前。
    assert.ok(text.startsWith(`${listed.message}\n${listed.nextStep}\n${header}`));
    // 渲染截断不影响结构化数据：全量项仍各自带证据线索与完整 nextStep（逐字、≤300）。
    for (const item of listed.taskReadiness.items) {
        assert.ok(item.evidenceHints.length >= 1);
        assert.ok(Array.from(item.nextStep).length <= TASK_READINESS_MAX_NEXT_STEP_CHARS);
    }
    const shownTargetKeys = itemLines.map((line) => targets.find(([targetKey]) => line.startsWith(`- [${TASK_READINESS_LABEL}] ${targetKey} `))[0]);
    for (const [targetKey] of targets.filter(([key]) => shownTargetKeys.includes(key))) {
        const structured = listed.taskReadiness.items.find((item) => item.targetKey === targetKey);
        assert.ok(structured.nextStep.length > 200, '结构化项保留完整长 nextStep，不受渲染截断影响');
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑦ 父子节点唯一口径（2026-12-26 队长裁定 / t3 定死 / t2 canonical 同步改）：
//    带未勾子验收的父里程碑节点 m1 即使自身绑定任务全过（state 仍 ready，planner 仍提醒一次），
//    也只能渲染「节点 m1 绑定任务已通过（子验收仍未勾）」，**不显示完整达标标签**、**不引导整条 accept**；
//    只有验收叶子 / 无子项里程碑的普通 ready 才显示 [已达标·待确认] + 证据线索。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（B+C·父子节点口径）：父节点 m1 仍有未勾子验收 → 渲染「节点 m1 绑定任务已通过（子验收仍未勾）」、无完整达标标签、nextStep 逐条子验收；普通 ready 才显示 [已达标·待确认]', async () => {
    const env = await makeEnv({ sessionId: 'bc-tools-parent-node' });
    // ① 直接按 t2/t6 约定的 canonical 形状（nodeOnly / pendingChildKeys / label ''）渲染：
    //    同一次 list 里既有父节点 ready（m1，仍有 m1/a1、m1/a3 未勾）又有普通 ready（m4，无子项里程碑）。
    const parentItem = {
        targetKey: 'm1',
        kind: 'milestone',
        milestoneId: 'm1',
        acceptanceId: '',
        title: '里程碑一',
        state: 'ready',
        label: '',
        nodeOnly: true,
        pendingChildKeys: ['m1/a1', 'm1/a3'],
        tasks: [{
            id: 't20', subject: '父节点实现', kind: 'implementation', quality: false,
            status: 'completed', verdict: '', outcome: 'passed', reason: '',
        }],
        evidenceHints: [{
            kind: 'team-task', teamId: 'parent-team', path: '.agent-teams/parent-team/team.json',
            pointer: 'tasks[id=t20]', taskId: 't20', taskKind: 'implementation', subject: '父节点实现',
            status: 'completed', verdict: '', outputExcerpt: '节点任务完成', fields: ['output'],
        }],
        // t2 canonical nextStep（已去掉旧版「（已达标·待确认）」括号注记）；F3（t21）：父节点行**直接逐字渲染**它。
        nextStep: '节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、m1/a3）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。',
    };
    assert.equal(Array.from(parentItem.nextStep).length <= TASK_READINESS_MAX_NEXT_STEP_CHARS, true, 'canonical 父节点 nextStep ≤300');
    const leafItem = {
        targetKey: 'm4',
        kind: 'milestone',
        milestoneId: 'm4',
        acceptanceId: '',
        title: '里程碑四',
        state: 'ready',
        label: TASK_READINESS_LABEL,
        nodeOnly: false,
        pendingChildKeys: [],
        tasks: [{
            id: 't24', subject: '独立里程碑', kind: 'implementation', quality: false,
            status: 'completed', verdict: '', outcome: 'passed', reason: '',
        }],
        evidenceHints: [{
            kind: 'team-task', teamId: 'parent-team', path: '.agent-teams/parent-team/team.json',
            pointer: 'tasks[id=t24]', taskId: 't24', taskKind: 'implementation', subject: '独立里程碑',
            status: 'completed', verdict: '', outputExcerpt: '', fields: [],
        }],
        nextStep: '用 goal_milestone(action:"accept", milestoneId:"m4", evidence:"<引用任务 t24 的通过记录原文；见 .agent-teams/parent-team/team.json>") 提交验收；仍按既有判据判定。',
    };
    const parentReady = {
        version: 1, status: 'ready', teamId: 'parent-team', teamName: '父子队', teamCreatedAt: 1, generatedAt: 1,
        items: [parentItem, leafItem],
        summary: { items: 2, ready: 2, pending: 0, blocked: 0 },
        readyKeys: ['m1', 'm4'],
        degraded: false,
        truncated: false,
    };
    const listed = {
        ok: true,
        status: 'listed',
        message: '里程碑 2 条；真做完 0/2 条验收条目（口径：验收条目各算 1 条；没有验收条目的里程碑整条算 1 条）。',
        nextStep: '下一步：还有 2 条验收条目没判 —— goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", evidence:"<一条宿主能自己核对的断言>")；goal_milestone(action:"accept", milestoneId:"m4", evidence:"<一条宿主能自己核对的断言>")。',
        milestones: [
            {
                id: 'm1', title: '里程碑一', done: false, waived: false,
                acceptance: [
                    { id: 'a1', claim: '甲一', judge: 'model', done: false, waived: false, attempts: 0 },
                    { id: 'a3', claim: '甲三', judge: 'model', done: false, waived: false, attempts: 0 },
                ],
            },
            { id: 'm4', title: '里程碑四', done: false, waived: false, acceptance: [] },
        ],
        waived: [],
        taskReadiness: parentReady,
    };
    const text = renderMilestone(env.milestone, { action: 'list', status: 'all' }, listed);
    const lines = text.split('\n');
    const parentLine = lines.find((line) => line.startsWith('- ') && line.includes('m1 里程碑一'));
    assert.ok(parentLine, `父节点 m1 行必须渲染（实际：\n${text}）`);
    // F3（t21）：列表行标题保持节点口径「节点绑定已通过·子验收未勾」，下一步逐字等于 canonical item.nextStep。
    const expectedParentLine = `- [节点绑定已通过·子验收未勾] m1 里程碑一 — 任务 t20 已通过；证据线索：.agent-teams/parent-team/team.json → tasks[id=t20]；下一步：${parentItem.nextStep}`;
    assert.equal(parentLine, expectedParentLine, `父节点行必须 = 节点口径标签 + 任务依据 + 证据线索 + canonical item.nextStep（实际：${parentLine}）`);
    assert.equal(parentLine.endsWith(`下一步：${parentItem.nextStep}`), true, 'F3：父节点行直接渲染 canonical item.nextStep（逐字）');
    assert.ok(Array.from(parentLine).length <= 300, `父节点 ready 行整行 ≤300 码点（实际 ${Array.from(parentLine).length}）`);
    assert.equal(parentLine.includes(TASK_READINESS_LABEL), false, '父节点行不许出现完整达标标签「已达标·待确认」');
    assert.equal(parentLine.includes('已达标'), false, '父节点行不许说「已达标」');
    assert.equal(parentLine.includes('待确认'), false, '父节点行不许说「待确认」');
    assert.equal(parentLine.includes('action:"accept"'), false, '父节点行不许出现整条 accept 模板');
    assert.equal(parentLine.includes('goal_milestone(action:"accept"'), false, '父节点行不许出现 goal_milestone(action:"accept"…)');
    assert.ok(parentLine.includes('其下验收子项仍未勾（m1/a1、m1/a3）'), '父节点 nextStep 必须列出仍未勾的子验收子项');
    assert.ok(parentLine.includes('请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。'), '父节点 nextStep 必须要求逐条验收子项、不要直接 accept 整个节点');

    // 普通 ready（无子项里程碑）仍是原口径：[已达标·待确认] + 证据线索 + 可照抄 nextStep（紧凑行 ≤300）。
    const leafLine = lines.find((line) => line.startsWith('- ') && line.includes('m4 里程碑四'));
    const expectedLeafLine = `- [${TASK_READINESS_LABEL}] m4 里程碑四 — 任务 t24 已通过；证据线索：.agent-teams/parent-team/team.json → tasks[id=t24]；下一步：${leafItem.nextStep}`;
    assert.equal(leafLine, expectedLeafLine, '无子项独立里程碑保持完整达标标签 + 完整 accept nextStep');
    assert.ok(Array.from(leafLine).length <= 300, `普通 ready 行整行 ≤300 码点（实际 ${Array.from(leafLine).length}）`);
    assert.equal(leafLine.includes('goal_milestone(action:"accept", milestoneId:"m4"'), true, '普通 ready 保留可执行的 accept nextStep');
    // 可见文案里完整达标标签只出现 1 次（只属于普通 ready 的 m4）。
    assert.equal(text.split(TASK_READINESS_LABEL).length - 1, 1, '完整达标标签只属于普通 ready，不属于父节点');
    // 旧 message / nextStep 不改写（未勾计数仍含子项），任务块只追加在 nextStep 之后。
    assert.ok(text.startsWith(`${listed.message}\n${listed.nextStep}\n任务联动（AgentTeams，团队 parent-team；只读，不会自动勾选；验收仍走既有判据）：`));
    // 坏形状防御：即使旧形状没带 nodeOnly/pendingChildKeys（且 nextStep 还是带括号注记的旧文案），
    // 只要 list 的 milestones 显示 m1 仍有未勾子项，同样按父节点口径渲染；旧括号注记被剥掉 → 等值对齐 canonical。
    const legacyParent = jsonClone(parentReady);
    legacyParent.items = [{
        ...parentItem,
        label: TASK_READINESS_LABEL,
        nodeOnly: undefined,
        pendingChildKeys: undefined,
        nextStep: '节点 m1 的绑定任务已通过（已达标·待确认），但其下验收子项仍未勾（m1/a1、m1/a3）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。',
    }];
    const legacyText = renderMilestone(env.milestone, { action: 'list', status: 'all' }, { ...listed, taskReadiness: legacyParent });
    const legacyParentLine = legacyText.split('\n').find((line) => line.startsWith('- ') && line.includes('m1 里程碑一'));
    assert.equal(legacyParentLine, expectedParentLine, '旧形状：从 milestones 的未勾子项识别父节点 + 剥掉旧括号注记后等值对齐 canonical');
    assert.equal(legacyParentLine.includes(TASK_READINESS_LABEL), false);
    assert.equal(legacyParentLine.includes('已达标'), false);
    assert.equal(legacyParentLine.includes('待确认'), false);
    assert.equal(legacyParentLine.includes('action:"accept"'), false);

    // 更坏形状：旧项 nextStep 整段是「已达标·待确认 + 整条 accept 模板」→ 一律不照抄，按节点口径派生兜底。
    const hostileParent = jsonClone(parentReady);
    hostileParent.items = [{
        ...parentItem,
        nextStep: '节点 m1 已达标·待确认：用 goal_milestone(action:"accept", milestoneId:"m1", evidence:"<节点通过>") 提交验收。',
    }];
    const hostileText = renderMilestone(env.milestone, { action: 'list', status: 'all' }, { ...listed, taskReadiness: hostileParent });
    const hostileParentLine = hostileText.split('\n').find((line) => line.startsWith('- [节点绑定已通过·子验收未勾] m1 '));
    assert.ok(hostileParentLine, `坏 nextStep 也要按父节点口径渲染（实际：\n${hostileText}）`);
    assert.equal(hostileParentLine.includes('已达标'), false);
    assert.equal(hostileParentLine.includes('待确认'), false);
    assert.equal(hostileParentLine.includes('action:"accept"'), false);
    assert.equal(hostileParentLine.includes('goal_milestone(action:"accept"'), false);
    assert.ok(hostileParentLine.includes('下一步：节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、m1/a3）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。'),
        `坏 nextStep → 按与 canonical 同形的节点口径派生：${hostileParentLine}`);
    assert.ok(Array.from(hostileParentLine).length <= 300);

    // ② 真实回退路径（未注入 taskReadinessOf）：m1 级绑定任务全过 + m1/a1 仍 pending。
    //    t2/t6 canonical：父节点 m1 state 仍为 ready（planner 仍提醒一次），但 label 置空、nodeOnly:true、
    //    pendingChildKeys 列出未勾子键；子验收不被父节点传染。t4 渲染与未勾计数按上面口径。
    const workspace = workDir();
    const sessionId = 'bc-tools-parent-fallback';
    const fb = await makeEnv({ sessionId, workspace });
    writeTeam(workspace, 'team-parent', {
        captainSessionId: sessionId,
        createdAt: 100,
        name: '父子队',
        tasks: [
            { id: 't20', subject: '父节点实现', kind: 'implementation', status: 'completed', coverageOf: ['m1'], output: '父节点任务完成' },
            { id: 't21', subject: '子验收还没做', kind: 'implementation', status: 'in_progress', coverageOf: ['m1/a1'] },
        ],
    });
    const entriesBefore = await fb.ledger.history(sessionId);
    const real = await fb.milestone.execute({ action: 'list', status: 'all' }, fb.exec);
    assert.equal(real.ok, true);
    const realParent = real.taskReadiness.items.find((one) => one.targetKey === 'm1');
    assert.ok(realParent, 'm1 级绑定命中父节点（目标存在）');
    assert.equal(realParent.state, 'ready', '父节点自身绑定全部通过 → state 仍 ready（planner 仍据 readyKeys 提醒一次）');
    // t2 canonical（t6 同步改）钉住：nodeOnly/pendingChildKeys/label 置空/专用 nextStep 不含整条 accept 模板。
    assert.equal(realParent.nodeOnly, true, '父节点带未勾子验收 ⇒ canonical nodeOnly:true');
    assert.deepEqual(realParent.pendingChildKeys, ['m1/a1', 'm1/a2'], 'pendingChildKeys = 该里程碑下仍未勾/未豁免的验收子键（契约顺序）');
    assert.equal(realParent.label, '', '父节点 ready 不给完整达标标签（label 置空；徽章/通用消费者不会误当整条里程碑达标）');
    assert.equal(realParent.nextStep.includes('action:"accept"'), false, '父节点 nextStep 不含整条 accept 模板');
    assert.ok(realParent.nextStep.includes('逐条验收子项') && realParent.nextStep.includes('不要直接 accept 整个里程碑节点'), '父节点 nextStep 要求先逐条验收子项');
    assert.deepEqual(realParent.evidenceHints.map((one) => one.pointer), ['tasks[id=t20]'], '节点绑定任务的通过记录仍作为证据线索保留');
    assert.equal(real.taskReadiness.items.find((one) => one.targetKey === 'm1/a1').state, 'pending', '子验收 m1/a1 仍 pending，不被父节点传染');
    // 父节点 ready 仍进 readyKeys（供 planner 提醒一次），但 summary.ready 不代表整条里程碑已验收。
    assert.deepEqual(real.taskReadiness.readyKeys, ['m1']);
    assert.equal(real.taskReadiness.items.find((one) => one.targetKey === 'm1/a1').label, '', '子验收 pending 无标签');
    const realText = renderMilestone(fb.milestone, { action: 'list', status: 'all' }, real);
    const realLines = realText.split('\n');
    const realBlockStart = realLines.findIndex((line) => line.startsWith('任务联动（AgentTeams，团队 team-parent；'));
    assert.ok(realBlockStart > 0, `真实回退路径必须渲染任务联动块：\n${realText}`);
    const realBlockLines = realLines.slice(realBlockStart);
    const realParentLine = realBlockLines.find((line) => line.startsWith('- [节点绑定已通过·子验收未勾] m1 '));
    assert.ok(realParentLine, `真实回退路径里父节点 m1 必须降级为节点口径（实际：\n${realText}）`);
    // F3：canonical nextStep（无括号注记、无整条 accept 模板）逐字出现在「下一步：」之后。
    assert.ok(realParent.nextStep.includes('；其下验收子项仍未勾（m1/a1、m1/a2）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。'),
        `canonical nextStep 必须是新节点口径（不带括号注记）：${realParent.nextStep}`);
    assert.equal(realParent.nextStep.includes('已达标'), false);
    assert.equal(realParent.nextStep.includes('待确认'), false);
    assert.equal(realParentLine.endsWith(`下一步：${realParent.nextStep}`), true,
        `真实回退路径的父节点行必须逐字渲染 canonical item.nextStep（实际：${realParentLine}）`);
    assert.ok(realParentLine.includes('节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/a1、m1/a2）'), `必须列出未勾子键：m1/a1（pending）与 m1/a2（未勾）：${realParentLine}`);
    assert.ok(realParentLine.includes('任务 t20 已通过'));
    assert.ok(Array.from(realParentLine).length <= 300, `真实回退路径父节点行整行 ≤300 码点（实际 ${Array.from(realParentLine).length}）`);
    assert.equal(realParentLine.includes(TASK_READINESS_LABEL), false);
    assert.equal(realParentLine.includes('已达标'), false);
    assert.equal(realParentLine.includes('待确认'), false);
    assert.equal(realParentLine.includes('action:"accept"'), false);
    assert.ok(realBlockLines.includes('- [待完成] m1/a1 甲一 — 任务 t21 in_progress；尚未达标。'), '子验收 m1/a1 仍是 pending 行');
    for (const line of realBlockLines.filter((one) => one.startsWith('- '))) {
        assert.equal(line.includes(TASK_READINESS_LABEL), false, `m1 父节点 ready 不代表子验收达标：这一屏没有任何完整达标标签（实际：${line}）`);
        assert.ok(Array.from(line).length <= 300, `每个渲染行 ≤300 码点（实际 ${Array.from(line).length}）：${line}`);
    }
    assert.equal(real.progress.done, 0, '未勾计数仍含子项：不因父节点 ready 变成做完');
    assert.equal(real.milestones.find((one) => one.id === 'm1').acceptance.find((one) => one.id === 'a1').done, false);
    assert.deepEqual(await fb.ledger.history(sessionId), entriesBefore, '不自动 accept、不写账本');
});

// ═══════════════════════════════════════════════════════════════════════════
// ⑧ F4（t21）：每个 ready 目标整行 ≤300 码点 —— 长 nextStep / 多任务 id / 长路径 / 长标题 / 父节点长 nextStep
//    超长用省略（…）并指向结构化 taskReadiness；始终保留可执行下一步开头 + 关键证据线索。
// ═══════════════════════════════════════════════════════════════════════════

test('★★★ 2026-12-26（t21/F4）：长 nextStep、多任务 id、长路径、长标题（emoji）、父节点长 nextStep —— 每个 ready 行 ≤300 码点，保留可执行下一步 + 关键证据线索并指向结构化 taskReadiness', async () => {
    // 被压缩的行都在行尾追加这个指针（前导 `…` 由被裁字段 / 被裁 nextStep 自己带出）。
    const pointerSuffix = '（详见结构化 taskReadiness）';
    const passedTask = (id) => ({
        id, subject: '实现', kind: 'implementation', quality: false,
        status: 'completed', verdict: '', outcome: 'passed', reason: '',
    });
    const hintOf = (teamId, pathText, taskId) => ({
        kind: 'team-task', teamId, path: pathText, pointer: `tasks[id=${taskId}]`,
        taskId, taskKind: 'implementation', subject: '实现', status: 'completed',
        verdict: '', outputExcerpt: '完成', fields: ['output'],
    });
    const shortTeamPath = '.agent-teams/f4-team/team.json';

    // ① 长 nextStep：正好顶到 canonical 上限 300 码点（单它自己就塞不进 300 的整行）。
    const longHead = '用 goal_milestone(action:"accept", milestoneId:"m2", evidence:"<引用任务 t2、t4、t6、t8、t10 的通过记录原文；见 .agent-teams/f4-team/team.json；';
    const longTail = '>") 提交验收；仍按既有判据判定。';
    const longNextStepRaw = `${longHead}${'并逐条核对 acceptanceResults 与 commandsRun 的实际退出码、输出摘要和改动文件清单，确保每条验收判据都有对应证据可查；'.repeat(6)}${longTail}`;
    assert.ok(Array.from(longNextStepRaw).length > TASK_READINESS_MAX_NEXT_STEP_CHARS);
    const longNextStep = Array.from(longNextStepRaw).slice(0, TASK_READINESS_MAX_NEXT_STEP_CHARS).join('');
    assert.equal(Array.from(longNextStep).length, TASK_READINESS_MAX_NEXT_STEP_CHARS);
    assert.ok(longNextStep.startsWith('用 goal_milestone(action:"accept", milestoneId:"m2", evidence:"'));

    // ② 多任务 id：20 个绑定任务，每个 id 45 字符（规范上限内），pointer 同样一长串。
    const manyIds = Array.from({ length: 20 }, (_, index) => `task-${String(index + 1).padStart(2, '0')}-${'a'.repeat(40)}`);
    const manyNextStepRaw = `用 goal_milestone(action:"accept", milestoneId:"m3", evidence:"<引用任务 ${manyIds.join('、')} 的通过记录原文；见 ${shortTeamPath}>") 提交验收；仍按既有判据判定。`;
    const manyNextStep = Array.from(manyNextStepRaw).slice(0, TASK_READINESS_MAX_NEXT_STEP_CHARS).join('');
    assert.ok(manyNextStep.startsWith('用 goal_milestone(action:"accept", milestoneId:"m3", evidence:"<引用任务 task-01-'));

    // ③ 长路径 + 长 pointer：团队目录名 225 字符、任务 id 151 字符（都远超行内预算）。
    const longTeamId = `team-${'p'.repeat(220)}`;
    const longPath = `.agent-teams/${longTeamId}/team.json`;
    const longTaskId = `q${'q'.repeat(150)}`;
    const longPathNextStep = '用 goal_milestone(action:"accept", milestoneId:"m4", evidence:"<引用任务记录原文；见结构化 evidenceHints>") 提交验收；仍按既有判据判定。';
    assert.ok(Array.from(longPathNextStep).length < 140, '长路径夹具的 nextStep 本身很短 ⇒ 迫使 line 在证据线索阶段就压缩');

    // ④ 长标题（120 个 emoji 码点）：验证按码点截断、不切坏代理对。
    const emojiTitle = '😀'.repeat(120);
    const emojiNextStep = '用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a2", evidence:"<引用任务 e2 的通过记录原文；见 .agent-teams/f4-team/team.json>") 提交验收；仍按既有判据判定。';

    // ⑤ 父节点 canonical nextStep 顶到 300 码点（未勾子键很多）：行内同样必须裁并指向结构化项；
    //    裁后仍是节点口径（无完整达标标签、无 action:"accept" 整条父里程碑模板）。
    const longChildren = Array.from({ length: 12 }, (_, index) => `m1/child-${'c'.repeat(50)}-${index}`);
    const parentLongRaw = `节点 m1 的绑定任务已通过；其下验收子项仍未勾（${longChildren.join('、')}）：请先按既有判据逐条验收子项，不要直接 accept 整个里程碑节点。`;
    const parentLongNextStep = Array.from(parentLongRaw).slice(0, TASK_READINESS_MAX_NEXT_STEP_CHARS).join('');
    assert.equal(Array.from(parentLongNextStep).length, TASK_READINESS_MAX_NEXT_STEP_CHARS);
    assert.equal(parentLongNextStep.includes('已达标'), false);
    assert.equal(parentLongNextStep.includes('待确认'), false);
    assert.equal(/action\s*:\s*["']accept["']/u.test(parentLongNextStep), false);

    const longNextItem = {
        targetKey: 'm2', kind: 'milestone', milestoneId: 'm2', acceptanceId: '', title: '长下一步叶子',
        state: 'ready', label: TASK_READINESS_LABEL, nodeOnly: false, pendingChildKeys: [],
        tasks: [passedTask('t2')], evidenceHints: [hintOf('f4-team', shortTeamPath, 't2')], nextStep: longNextStep,
    };
    const manyIdsItem = {
        targetKey: 'm3', kind: 'milestone', milestoneId: 'm3', acceptanceId: '', title: '多任务叶子',
        state: 'ready', label: TASK_READINESS_LABEL, nodeOnly: false, pendingChildKeys: [],
        tasks: manyIds.map(passedTask),
        evidenceHints: manyIds.map((id) => hintOf('f4-team', shortTeamPath, id)),
        nextStep: manyNextStep,
    };
    const longPathItem = {
        targetKey: 'm4', kind: 'milestone', milestoneId: 'm4', acceptanceId: '', title: '长路径叶子',
        state: 'ready', label: TASK_READINESS_LABEL, nodeOnly: false, pendingChildKeys: [],
        tasks: [passedTask(longTaskId)],
        evidenceHints: [hintOf(longTeamId, longPath, longTaskId)],
        nextStep: longPathNextStep,
    };
    const emojiItem = {
        targetKey: 'm1/a2', kind: 'acceptance', milestoneId: 'm1', acceptanceId: 'a2', title: emojiTitle,
        state: 'ready', label: TASK_READINESS_LABEL, nodeOnly: false, pendingChildKeys: [],
        tasks: [passedTask('e2')], evidenceHints: [hintOf('f4-team', shortTeamPath, 'e2')], nextStep: emojiNextStep,
    };
    const parentLongItem = {
        targetKey: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '父节点长下一步',
        state: 'ready', label: '', nodeOnly: true, pendingChildKeys: longChildren,
        tasks: [passedTask('t29')], evidenceHints: [hintOf('f4-team', shortTeamPath, 't29')], nextStep: parentLongNextStep,
    };
    const full = injectedReadiness({
        status: 'ready', teamId: 'f4-team', teamName: 'F4 队', items: [longNextItem, manyIdsItem, longPathItem, emojiItem, parentLongItem],
        summary: { items: 5, ready: 5, pending: 0, blocked: 0 },
        readyKeys: ['m2', 'm3', 'm4', 'm1/a2', 'm1'],
    });
    const env = await makeEnv({ sessionId: 'bc-tools-f4-lines', taskReadinessOf: async () => jsonClone(full) });
    const listed = await env.milestone.execute({ action: 'list', status: 'all' }, env.exec);
    assert.equal(listed.ok, true);
    assert.equal(listed.taskReadiness.items.length, 5, '结构化 taskReadiness 全量 5 项（渲染压缩不影响结构化数据）');
    const text = renderMilestone(env.milestone, { action: 'list', status: 'all' }, listed);
    const header = '任务联动（AgentTeams，团队 f4-team；只读，不会自动勾选；验收仍走既有判据）：';
    const block = text.slice(text.indexOf(header));
    assert.ok(block.startsWith(header), `渲染里有任务联动块：\n${text}`);
    assert.ok(Array.from(block).length <= 2000, `整块 ≤2000 码点（实际 ${Array.from(block).length}）`);
    const blockLines = block.split('\n');
    const renderedLines = blockLines.filter((line) => line.startsWith('- '));
    assert.equal(renderedLines.length, 5, `5 个 ready 目标各渲染一行（实际：\n${block}）`);
    for (const line of renderedLines) {
        const length = Array.from(line).length;
        assert.ok(length <= 300, `每个 ready 目标整行 ≤300 码点（实际 ${length}）：${line}`);
        assert.equal(line.isWellFormed(), true, `码点安全（不切坏 emoji 代理对）：${line}`);
        assert.ok(line.includes('已通过'), '保留任务依据');
        assert.ok(line.includes('证据线索：'), '保留证据线索字段');
        assert.ok(line.includes('下一步：'), '保留可执行下一步字段');
    }

    // ① 长 nextStep：裁掉尾部 → 省略号 + 指针；开头仍是可执行的 accept 调用（含定位参数），证据线索完整保留。
    const longLine = renderedLines.find((line) => line.startsWith(`- [${TASK_READINESS_LABEL}] m2 `));
    assert.ok(longLine, `m2 长 nextStep 行必须渲染：\n${block}`);
    assert.ok(longLine.includes('任务 t2 已通过'), '保留任务依据');
    assert.ok(longLine.includes(`证据线索：${shortTeamPath} → tasks[id=t2]`), '保留关键证据线索（路径 + pointer）');
    assert.ok(longLine.includes('下一步：用 goal_milestone(action:"accept", milestoneId:"m2", evidence:"<引用任务 t2、t4、'), '保留可执行下一步开头与定位参数');
    assert.ok(longLine.endsWith(`…${pointerSuffix}`), `超长 nextStep 用省略号收尾并指向结构化 taskReadiness：${longLine}`);
    assert.equal(longLine.includes(longNextStep), false, '300 码点的 nextStep 不可能整段塞进 ≤300 的整行');
    assert.equal(listed.taskReadiness.items.find((item) => item.targetKey === 'm2').nextStep, longNextStep, '结构化项里的完整 nextStep 逐字保留');

    // ② 多任务 id：任务依据只列前几个（带省略号），首个 pointer 仍可见；完整 20 条在结构化项里。
    const manyLine = renderedLines.find((line) => line.startsWith(`- [${TASK_READINESS_LABEL}] m3 `));
    assert.ok(manyLine, `m3 多任务行必须渲染：\n${block}`);
    assert.ok(manyLine.includes(`任务 ${manyIds[0].slice(0, 6)}`), '任务依据从首个通过任务开始');
    assert.ok(manyLine.includes('…'), '多任务 id 超长必须有省略号');
    assert.ok(manyLine.includes(`证据线索：${shortTeamPath} → tasks[id=${manyIds[0].slice(0, 6)}`), '保留证据文件路径 + 首个 pointer');
    assert.ok(manyLine.includes('下一步：用 goal_milestone(action:"accept", milestoneId:"m3"'), '保留可执行下一步开头与定位参数');
    assert.ok(Array.from(manyLine).length <= 300);
    assert.ok(manyLine.endsWith(`…${pointerSuffix}`), `多任务/长 nextStep 超长 → 省略并指向结构化 taskReadiness：${manyLine}`);
    const manyStructured = listed.taskReadiness.items.find((item) => item.targetKey === 'm3');
    assert.equal(manyStructured.tasks.length, 20, '结构化项保留全部 20 个通过任务');
    assert.equal(manyStructured.evidenceHints.length, 20, '结构化项保留全部 20 条证据线索');

    // ③ 长路径 / 长 pointer：行内路径与 pointer 被码点安全截短并带省略号，仍以 `.agent-teams/` 开头、能定位到团队目录前缀。
    const longPathLine = renderedLines.find((line) => line.startsWith(`- [${TASK_READINESS_LABEL}] m4 `));
    assert.ok(longPathLine, `m4 长路径行必须渲染：\n${block}`);
    assert.ok(longPathLine.includes('证据线索：.agent-teams/team-'), `长路径保留可定位前缀：${longPathLine}`);
    assert.ok(longPathLine.includes('→ tasks[id=q'), '长 pointer 保留任务定位前缀');
    assert.ok(longPathLine.includes('…'), '长路径/长 pointer 必须用省略号');
    assert.ok(longPathLine.includes('下一步：用 goal_milestone(action:"accept", milestoneId:"m4"'), '保留完整可执行的短 nextStep');
    assert.ok(longPathLine.endsWith(pointerSuffix), `字段被截短时行尾指向结构化 taskReadiness：${longPathLine}`);
    assert.equal(longPathLine.includes(longPath), false, '不能把超长路径整段塞进行里');
    assert.equal(longPathLine.includes(longTaskId), false, '不能把超长任务 id 整段塞进行里');

    // ④ 长标题（emoji）：按码点截断，不切坏代理对；完整达标标签 + 定位参数 + 证据线索仍在。
    const emojiLine = renderedLines.find((line) => line.startsWith(`- [${TASK_READINESS_LABEL}] m1/a2 `));
    assert.ok(emojiLine, `m1/a2 emoji 标题行必须渲染：\n${block}`);
    assert.ok(emojiLine.includes('m1/a2 😀'), '标题保留 emoji（码点安全）');
    assert.ok(emojiLine.includes('下一步：用 goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a2"'), '保留可执行下一步开头与定位参数');
    assert.ok(emojiLine.includes(`证据线索：${shortTeamPath} → tasks[id=e2]`), '保留关键证据线索');
    assert.ok(emojiLine.endsWith(pointerSuffix), `长标题被截短 → 省略并指向结构化 taskReadiness：${emojiLine}`);
    assert.equal(emojiLine.includes(emojiTitle), false, '120 个 emoji 的标题不会整段塞进 ≤300 的整行');

    // ⑤ 父节点长 nextStep：F4 行宽优先裁 nextStep 尾部，但开头仍是 canonical 节点口径；
    //    不出现完整达标标签 / action:"accept"；结构化项里 canonical nextStep 仍是完整 300 码点。
    const parentLine = renderedLines.find((line) => line.startsWith('- [节点绑定已通过·子验收未勾] m1 '));
    assert.ok(parentLine, `父节点 m1 行必须渲染：\n${block}`);
    assert.ok(parentLine.includes('下一步：节点 m1 的绑定任务已通过；其下验收子项仍未勾（m1/child-cccc'), '行内直接渲染 canonical nextStep 的开头（节点口径）');
    assert.ok(parentLine.endsWith(`…${pointerSuffix}`), `父节点长 nextStep 超长 → 省略并指向结构化 taskReadiness：${parentLine}`);
    assert.equal(parentLine.includes(TASK_READINESS_LABEL), false, '父节点行不出现完整达标标签');
    assert.equal(parentLine.includes('已达标'), false);
    assert.equal(parentLine.includes('待确认'), false);
    assert.equal(parentLine.includes('action:"accept"'), false);
    assert.equal(parentLine.includes('goal_milestone(action:"accept"'), false);
    const parentStructured = listed.taskReadiness.items.find((item) => item.targetKey === 'm1');
    assert.equal(parentStructured.nextStep, parentLongNextStep, '结构化项里 canonical nextStep 完整保留（≤300）');
    assert.equal(parentStructured.nodeOnly, true);

    // 完整达标标签只属于 4 个叶子/无子项 ready（m2/m3/m4/m1/a2），不属于父节点 m1。
    assert.equal(text.split(TASK_READINESS_LABEL).length - 1, 4, '完整达标标签只出现 4 次（父节点不算）');
});

test('★★★ 2026-12-26（t21/F4）：长 output 正文 / 命令输出 / 敏感尾部不进入渲染 —— 只截结构化字段，每个 ready 行 ≤300、整块 ≤2000', async () => {
    const workspace = workDir();
    const sessionId = 'bc-tools-f4-leak';
    const env = await makeEnv({ sessionId, workspace });
    const secretTail = 'sk-live-SENSITIVE-TAIL-9f8e7d';
    const body = `公开开头 ${'正文片段'.repeat(500)} ${secretTail}`;
    const commandOutput = `命令输出 ${'y'.repeat(3000)} ${secretTail}`;
    writeTeam(workspace, 'team-leak', {
        captainSessionId: sessionId,
        createdAt: 1,
        name: '泄漏队',
        tasks: [
            {
                id: 't30', subject: '长输出任务', kind: 'implementation', status: 'completed', coverageOf: ['m2'],
                output: body, acceptanceResults: [{ criterion: '证据', evidence: body }],
                commandsRun: [{ command: `echo ${secretTail}`, exitCode: 0, output: commandOutput }],
            },
            { id: 't31', subject: '另一条长输出', kind: 'implementation', status: 'completed', coverageOf: ['m3'], output: body },
        ],
    });
    const listed = await env.milestone.execute({ action: 'list', status: 'all' }, env.exec);
    assert.equal(listed.ok, true);
    assert.equal(listed.taskReadiness.items.length, 2);
    const hint = listed.taskReadiness.items.find((item) => item.targetKey === 'm2').evidenceHints[0];
    assert.ok(Array.from(hint.outputExcerpt).length > 0 && Array.from(hint.outputExcerpt).length <= 160, '结构化 outputExcerpt 有 160 码点上限');
    assert.equal(hint.outputExcerpt.includes(secretTail), false, '敏感尾部在 excerpt 上限之外，结构化摘要里也不带');
    const text = renderMilestone(env.milestone, { action: 'list', status: 'all' }, listed);
    const header = '任务联动（AgentTeams，团队 team-leak；只读，不会自动勾选；验收仍走既有判据）：';
    const block = text.slice(text.indexOf(header));
    assert.ok(block.startsWith(header), `任务块必须渲染：\n${text}`);
    assert.ok(Array.from(block).length <= 2000, `整块 ≤2000 码点（实际 ${Array.from(block).length}）`);
    assert.equal(block.includes(secretTail), false, '不泄漏敏感尾部（output / commandsRun 的证件串）');
    assert.equal(block.includes('正文片段正文片段'), false, '不输出 output 正文');
    assert.equal(block.includes('命令输出'), false, '不输出 commandsRun 的命令输出');
    assert.equal(block.includes('公开开头'), false, '连 outputExcerpt 摘要本身也不进渲染（只渲染任务 id / 路径 / pointer）');
    assert.equal(block.includes('y'.repeat(80)), false, '不输出长命令输出片段');
    const renderedLines = block.split('\n').filter((line) => line.startsWith('- '));
    assert.equal(renderedLines.length, 2);
    for (const line of renderedLines) {
        assert.ok(Array.from(line).length <= 300, `ready 行 ≤300 码点（实际 ${Array.from(line).length}）：${line}`);
        assert.ok(line.includes('任务 t3'), '仍保留任务依据 id');
        assert.ok(line.includes('证据线索：.agent-teams/team-leak/team.json → tasks[id=t3'), '仍保留关键证据线索');
        assert.ok(line.includes('下一步：用 goal_milestone(action:"accept", milestoneId:'), '仍保留可执行下一步');
    }
});
