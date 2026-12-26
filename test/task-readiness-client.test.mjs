/**
 * 面板「已达标·待确认」徽章 + taskReadiness 透传（t7 / C v1）。
 *
 * 覆盖：
 *   · readTaskReadiness：合法对象 → 净化白名单形状（幂等）；坏值 / 缺失 → null；非活动清空；长度上限 / 码点安全；
 *   · pickGoalStateFields：合法 taskReadiness 透传（净化），缺失 / 坏形状不加入；
 *   · mergeGoalProjectionLive：投影更新且合法才采用，缺失 / 坏形状保留旧值，旧修订不盖；
 *   · GoalPanel 渲染：父里程碑节点 / 子验收叶子 ready 且未勾未豁免 → 徽章 + 任务依据 + data-role；
 *     已勾 / 已豁免 / 伪造 label / pending / blocked / 未匹配 / 无字段 / 坏形状一律不渲染，旧 DOM 与计数不变；
 *   · dist/client.js 与源码哈希一致且包含新徽章代码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
    checkClientArtifact,
    createGoalPanel,
    mergeGoalProjectionLive,
    pickGoalStateFields,
    readTaskReadiness,
} from '../src/client.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE_PATH = path.join(ROOT, 'src', 'client.js');
const DIST_PATH = path.join(ROOT, 'dist', 'client.js');
const LABEL = '已达标·待确认';
const LONE_SURROGATE = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u;

// ── 夹具：canonical 契约 + 0.4 派生投影（与运行时 state payload 同形）──────────

const MILESTONES = [
    {
        id: 'm1', title: '里程碑甲', trigger: '',
        acceptance: [
            { id: 'a1', claim: '验收甲一', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false },
            { id: 'a2', claim: '验收甲二（已勾）', checks: [], judge: 'model', rubric: [], done: true, doneAt: 1, evidence: 'e', attempts: 1, waived: false },
            { id: 'a3', claim: '验收甲三（已豁免）', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: true },
        ],
    },
    {
        id: 'm2', title: '里程碑乙', trigger: '',
        acceptance: [
            { id: 'b1', claim: '验收乙一', checks: [], judge: 'model', rubric: [], done: false, doneAt: 0, evidence: '', attempts: 0, waived: false },
        ],
    },
    { id: 'm3', title: '里程碑丙', trigger: '', acceptance: [] },
];

const CONTRACT = {
    objective: '验证面板徽章',
    allow: ['src/**'],
    deny: [],
    milestones: MILESTONES,
    acceptance: [
        {
            title: '里程碑甲', trigger: '',
            milestones: [
                { id: 'a1', title: '验收甲一', evidence: '', done: false, doneAt: 0 },
                { id: 'a2', title: '验收甲二（已勾）', evidence: 'e', done: true, doneAt: 1 },
                { id: 'a3', title: '验收甲三（已豁免）', evidence: '', done: true, doneAt: 0, waived: true },
            ],
        },
        {
            title: '里程碑乙', trigger: '',
            milestones: [{ id: 'b1', title: '验收乙一', evidence: '', done: false, doneAt: 0 }],
        },
        { title: '里程碑丙', trigger: '', milestones: [] },
    ],
};

const DONE_CONTRACT = {
    objective: '全部已完成',
    allow: [],
    deny: [],
    milestones: [{
        id: 'm1', title: '已完成里程碑', trigger: '',
        acceptance: [{ id: 'a1', claim: '已完成验收', checks: [], judge: 'model', rubric: [], done: true, doneAt: 1, evidence: 'e', attempts: 1, waived: false }],
    }],
    acceptance: [{ title: '已完成里程碑', trigger: '', milestones: [{ id: 'a1', title: '已完成验收', evidence: 'e', done: true, doneAt: 1 }] }],
};

function taskOf(id, outcome, extras = {}) {
    return { id, status: outcome === 'passed' ? 'completed' : (outcome === 'blocked' ? 'failed' : 'pending'), verdict: '', outcome, ...extras };
}

function itemOf(targetKey, state, extras = {}) {
    const parts = targetKey.split('/');
    return {
        targetKey,
        kind: parts.length > 1 ? 'acceptance' : 'milestone',
        milestoneId: parts[0],
        acceptanceId: parts[1] ?? '',
        title: `标题 ${targetKey}`,
        state,
        label: state === 'ready' ? LABEL : '',
        tasks: state === 'ready' ? [taskOf('t2', 'passed'), taskOf('t4', 'passed')] : [],
        evidenceHints: state === 'ready'
            ? [{ kind: 'team-task', teamId: 'team-xyz', path: '.agent-teams/team-xyz/team.json', pointer: 'tasks[id=t2]', taskId: 't2', taskKind: 'implementation', subject: '实现', status: 'completed', verdict: '', outputExcerpt: ' excerpt ', fields: ['output', 'commandsRun', 'unknown'] }]
            : [],
        nextStep: '下一步',
        ...extras,
    };
}

function readinessRaw(items, extras = {}) {
    const readyKeys = items.filter((one) => one && one.state === 'ready' && typeof one.targetKey === 'string' && one.targetKey !== '').map((one) => one.targetKey);
    return {
        version: 1,
        status: readyKeys.length > 0 ? 'ready' : 'unbound',
        teamId: 'team-xyz',
        teamName: '演示团队',
        teamCreatedAt: 1000,
        generatedAt: 1700000000000,
        items,
        summary: { items: items.length, ready: readyKeys.length, pending: 0, blocked: 0 },
        readyKeys,
        degraded: false,
        truncated: false,
        ...extras,
    };
}

function stateWith(taskReadiness, contract = CONTRACT) {
    const base = { contract, revision: 1, entries: [] };
    return taskReadiness === undefined ? base : { ...base, taskReadiness };
}

function renderPanelWith(preset) {
    const states = [];
    let cursor = 0;
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const i = cursor++;
            if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
            const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
            return [states[i], set];
        },
        useEffect: () => {},
        useRef: (initial) => ({ current: initial ?? null }),
    };
    states[0] = preset;
    const render = () => { cursor = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
    return { tree: render(), render, states };
}

function collectByRole(node, role, out = []) {
    if (Array.isArray(node)) { for (const one of node) collectByRole(one, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collectByRole(child, role, out);
    return out;
}

function textOf(node, out = []) {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const one of node) textOf(one, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
}

// ── readTaskReadiness：净化 / 白名单 / 幂等 ───────────────────────────────────

test('readTaskReadiness：合法对象 → 面板白名单形状（幂等、不抛错）；伪造 label 被强制，summary/readyKeys 由净化后 items 重算', () => {
    const raw = readinessRaw([
        itemOf('m1/a1', 'ready', {
            label: '瞎写的标签',
            tasks: [
                { id: 't2', subject: '实现', kind: 'implementation', quality: true, status: 'completed', verdict: '', outcome: 'passed', reason: '' },
                { id: 't4', status: ' completed ', verdict: ' pass ', outcome: 'passed' },
                taskOf('t8', 'blocked', { status: 'failed' }),
                taskOf('t9', 'pending'),
                { id: 'tWeird', status: 'whatever', verdict: 'maybe', outcome: '???' },
            ],
            evidenceHints: [{ kind: 'team-task', teamId: 'team-xyz', path: '.agent-teams/team-xyz/team.json', pointer: 'tasks[id=t2]', taskId: 't2', taskKind: 'implementation', subject: ' 实现 ', status: 'completed', verdict: '', outputExcerpt: '  第一行\n第二行\t第三行  ', fields: ['unknown', 'commandsRun', 'output', 'commandsRun'] }],
            nextStep: '不会透传的下一步',
            unknownField: 'drop',
        }),
        itemOf('m2/b1', 'pending', { label: LABEL, evidenceHints: [{ taskId: 'tx', subject: 'x', outputExcerpt: 'x', fields: ['output'] }] }),
        itemOf('m2', 'blocked', { label: LABEL }),
    ], { version: 999, truncated: true, unknownTop: 'drop' });

    const normalized = readTaskReadiness(raw);
    assert.ok(normalized);
    assert.deepEqual(Object.keys(normalized), ['version', 'status', 'teamId', 'teamName', 'generatedAt', 'items', 'summary', 'readyKeys', 'degraded']);
    assert.equal(normalized.version, 1);
    assert.equal(normalized.status, 'blocked', '★ 有 blocked → 全局 blocked（blocked 优先于 ready / pending）');
    assert.equal(normalized.teamId, 'team-xyz');
    assert.equal(normalized.teamName, '演示团队');
    assert.equal(normalized.generatedAt, 1700000000000);
    assert.equal(normalized.degraded, false);
    assert.equal(normalized.items.length, 3);

    const ready = normalized.items[0];
    assert.deepEqual(Object.keys(ready), ['targetKey', 'kind', 'milestoneId', 'acceptanceId', 'nodeOnly', 'pendingChildKeys', 'title', 'state', 'label', 'tasks', 'evidenceHints']);
    assert.equal(ready.nodeOnly, false, '★ 默认（无 nodeOnly / 无 pendingChildKeys）→ nodeOnly:false');
    assert.deepEqual(ready.pendingChildKeys, [], '★ 默认 pendingChildKeys:[]');
    assert.equal(ready.label, LABEL, '★ ready 项的 label 强制为逐字「已达标·待确认」');
    assert.deepEqual(ready.tasks, [
        { id: 't2', status: 'completed', verdict: '', outcome: 'passed' },
        { id: 't4', status: 'completed', verdict: 'pass', outcome: 'passed' },
        { id: 't8', status: 'failed', verdict: '', outcome: 'blocked' },
        { id: 't9', status: 'pending', verdict: '', outcome: 'pending' },
        { id: 'tWeird', status: 'whatever', verdict: 'maybe', outcome: 'pending' },
    ], '★ tasks 只留 id/status/verdict/outcome；状态与 verdict 去空白；未知 outcome → pending');
    assert.deepEqual(ready.evidenceHints, [
        { taskId: 't2', subject: '实现', outputExcerpt: '第一行 第二行 第三行', fields: ['output', 'commandsRun'] },
    ], '★ evidenceHints 只留 taskId/subject/outputExcerpt/fields；fields 按白名单过滤，excerpt 折叠空白并去首尾');
    assert.equal('nextStep' in ready, false, '★ 面板不需要 nextStep，不透传');

    const pending = normalized.items[1];
    assert.equal(pending.label, '', '★ 非 ready 项即使伪造 label 也强制为空');
    assert.deepEqual(pending.evidenceHints, [], '★ 非 ready 项不透传 evidenceHints');
    const blocked = normalized.items[2];
    assert.equal(blocked.label, '');
    assert.equal(blocked.kind, 'milestone');
    assert.equal(blocked.acceptanceId, '');

    assert.deepEqual(normalized.summary, { items: 3, ready: 1, pending: 1, blocked: 1 }, '★ summary 由净化后 items 重算');
    assert.deepEqual(normalized.readyKeys, ['m1/a1'], '★ readyKeys 只含 state=ready 的 targetKey');
    assert.deepEqual(readTaskReadiness(normalized), normalized, '★ 幂等');
    assert.deepEqual(JSON.parse(JSON.stringify(normalized)), normalized, '★ JSON-safe');
});

test('readTaskReadiness（t23）：nodeOnly / pendingChildKeys 透传净化；nodeOnly 项 label 强制为空；summary.ready 与徽章集合同口径（只数带完整标签的项）', () => {
    const longChildKey = 'x'.repeat(200);
    const raw = readinessRaw([
        itemOf('m1', 'ready', {
            label: LABEL, // 伪造：父节点即使被塞了完整标签也必须置空
            nodeOnly: true,
            pendingChildKeys: [' m1/a1 ', 'm1/a2', 'm1/a1', '', 7, longChildKey, 'm1/a3'],
        }),
        itemOf('m1/a1', 'ready'),
        itemOf('m1/a2', 'ready'),
    ], { status: 'ready' });
    const normalized = readTaskReadiness(raw);
    assert.ok(normalized);
    assert.equal(normalized.items.length, 3);
    const parent = normalized.items[0];
    assert.equal(parent.targetKey, 'm1');
    assert.equal(parent.kind, 'milestone');
    assert.equal(parent.state, 'ready');
    assert.equal(parent.nodeOnly, true, '★ nodeOnly 透传');
    assert.equal(parent.label, '', '★ nodeOnly 项（父里程碑节点）即使伪造完整 label 也强制为空');
    assert.deepEqual(parent.pendingChildKeys, ['m1/a1', 'm1/a2', `${'x'.repeat(167)}…`, 'm1/a3'], '★ pendingChildKeys：trim、去空、去重、码点截到 168');
    assert.equal(LONE_SURROGATE.test(parent.pendingChildKeys[2]), false);
    // 叶子的 label 仍完整；summary.ready 只数带完整标签的项（2 个叶子），不含 nodeOnly 父节点。
    assert.equal(normalized.items[1].label, LABEL);
    assert.equal(normalized.items[2].label, LABEL);
    assert.deepEqual(normalized.summary, { items: 3, ready: 2, pending: 0, blocked: 0 }, '★ summary.ready 与徽章同口径：只数带完整标签的项');
    assert.deepEqual(normalized.readyKeys, ['m1/a1', 'm1/a2'], '★ readyKeys 与徽章集合同口径：nodeOnly 父节点 m1 不计入');
    assert.equal(normalized.status, 'ready');
    assert.deepEqual(readTaskReadiness(normalized), normalized, '★ 含 nodeOnly / pendingChildKeys 时仍幂等');
    assert.deepEqual(JSON.parse(JSON.stringify(normalized)), normalized, '★ JSON-safe');

    // 派生规则（与服务端 normalizeTaskReadinessPayload 同口径）：
    // ① 里程碑给了 pendingChildKeys（非空）⇒ 即使没写 nodeOnly 也强制 nodeOnly:true、label ''；
    const derivedFromChildren = readTaskReadiness({ status: 'ready', items: [{ targetKey: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '节点', state: 'ready', label: LABEL, pendingChildKeys: ['m1/a1'], tasks: [taskOf('t1', 'passed')] }] });
    assert.equal(derivedFromChildren.items[0].nodeOnly, true);
    assert.equal(derivedFromChildren.items[0].label, '');
    assert.deepEqual(derivedFromChildren.summary, { items: 1, ready: 0, pending: 0, blocked: 0 }, '★ 只有 nodeOnly 父节点时 summary.ready = 0');
    assert.deepEqual(derivedFromChildren.readyKeys, [], '★ 只有 nodeOnly 父节点时 readyKeys 也为空（与徽章集合同口径）');
    // ② 里程碑显式 nodeOnly:true（即使没有 pendingChildKeys）⇒ label ''；
    const derivedFromFlag = readTaskReadiness({ status: 'ready', items: [{ targetKey: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', title: '节点', state: 'ready', label: LABEL, nodeOnly: true, tasks: [] }] });
    assert.equal(derivedFromFlag.items[0].nodeOnly, true);
    assert.equal(derivedFromFlag.items[0].label, '');
    assert.equal(derivedFromFlag.summary.ready, 0);
    // ③ 验收叶子强制 nodeOnly:false / pendingChildKeys:[]，即使服务端误传也照常给完整标签；
    const leaf = readTaskReadiness({ status: 'ready', items: [itemOf('m1/a1', 'ready', { nodeOnly: true, pendingChildKeys: ['m1/a1/x'], label: '' })] });
    assert.equal(leaf.items[0].nodeOnly, false, '★ 验收叶子强制 nodeOnly:false');
    assert.deepEqual(leaf.items[0].pendingChildKeys, [], '★ 验收叶子强制 pendingChildKeys:[]');
    assert.equal(leaf.items[0].label, LABEL, '★ 验收叶子 ready 给完整标签');
    assert.equal(leaf.summary.ready, 1);
    // ④ 非 ready 的 nodeOnly 项仍是 label ''，不改变 nodeOnly / pendingChildKeys 透传。
    const pendingParent = readTaskReadiness({ status: 'pending', items: [itemOf('m1', 'pending', { nodeOnly: true, pendingChildKeys: ['m1/a1'] })] });
    assert.equal(pendingParent.items[0].nodeOnly, true);
    assert.deepEqual(pendingParent.items[0].pendingChildKeys, ['m1/a1']);
    assert.equal(pendingParent.items[0].label, '');
    assert.deepEqual(pendingParent.summary, { items: 1, ready: 0, pending: 1, blocked: 0 });

    // pendingChildKeys 上限 20（超出丢弃末尾）；超长 emoji key 码点安全截到 168。
    const manyKeys = Array.from({ length: 25 }, (_, i) => `m1/a${i + 1}`);
    const many = readTaskReadiness({ status: 'ready', items: [{ targetKey: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', state: 'ready', nodeOnly: true, pendingChildKeys: manyKeys, tasks: [] }] });
    assert.equal(many.items[0].pendingChildKeys.length, 20, '★ pendingChildKeys 最多 20 个');
    assert.equal(many.items[0].pendingChildKeys[0], 'm1/a1');
    assert.equal(many.items[0].pendingChildKeys[19], 'm1/a20');
    const emojiChild = readTaskReadiness({ status: 'ready', items: [{ targetKey: 'm1', kind: 'milestone', milestoneId: 'm1', acceptanceId: '', state: 'ready', pendingChildKeys: ['😀'.repeat(200)], tasks: [] }] }).items[0];
    assert.equal(Array.from(emojiChild.pendingChildKeys[0]).length, 168);
    assert.equal(LONE_SURROGATE.test(emojiChild.pendingChildKeys[0]), false);
});

test('readTaskReadiness：缺失 / 坏形状 → null；抛错 getter 不抛；不污染原型', () => {
    const badOnes = [
        undefined, null, true, false, 0, 1, 'ready', [], [itemOf('m1/a1', 'ready')],
        {}, { status: 'ready' }, { items: [] }, { status: 'ready', items: 'bad' }, { status: 'ready', items: null },
        { status: 'bogus', items: [] }, { status: null, items: [] }, { status: 3, items: [] },
    ];
    for (const bad of badOnes) {
        assert.equal(readTaskReadiness(bad), null, `★ 坏值 / 缺失 → null：${JSON.stringify(bad)}`);
    }
    // null-proto 普通对象也按普通对象处理（不因原型缺失被误杀 / 不污染 Object.prototype）。
    const nullProto = Object.assign(Object.create(null), { status: 'ready', items: [] });
    const nullProtoOut = readTaskReadiness(nullProto);
    assert.ok(nullProtoOut);
    assert.equal(nullProtoOut.status, 'unbound');
    assert.equal({}.status, undefined);
    const throwing = { get status() { throw new Error('boom'); } };
    assert.doesNotThrow(() => readTaskReadiness(throwing));
    assert.equal(readTaskReadiness(throwing), null);
    const raw = JSON.parse('{"status":"ready","items":[],"__proto__":{"polluted":true},"teamId":"t"}');
    const out = readTaskReadiness(raw);
    assert.ok(out);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
    // status 允许集合全部可被接受；缺省 version / summary / readyKeys 不参与合法性判定，输出一律规范值。
    for (const status of ['ready', 'pending', 'blocked', 'unbound', 'inactive', 'no-team', 'degraded', 'unavailable']) {
        const one = readTaskReadiness({ status, items: [] });
        assert.ok(one, `状态 ${status} 合法`);
        assert.equal(one.version, 1);
        assert.deepEqual(Object.keys(one).sort(), ['degraded', 'generatedAt', 'items', 'readyKeys', 'status', 'summary', 'teamId', 'teamName', 'version'].sort());
    }
});

test('readTaskReadiness：活动态按 items 重推 status；非活动 / 降级态强制清空 items 与 readyKeys', () => {
    const pendingOnly = readTaskReadiness({ status: 'ready', items: [itemOf('m1/a1', 'pending')] });
    assert.equal(pendingOnly.status, 'pending');
    assert.equal(pendingOnly.items.length, 1);
    assert.equal(pendingOnly.items[0].label, '');
    const readyOnly = readTaskReadiness({ status: 'pending', items: [itemOf('m1/a1', 'ready')] });
    assert.equal(readyOnly.status, 'ready');
    assert.deepEqual(readyOnly.readyKeys, ['m1/a1']);
    assert.equal(readyOnly.summary.ready, 1);
    const blockedBeatsReady = readTaskReadiness({ status: 'ready', items: [itemOf('m1/a1', 'ready'), itemOf('m2/b1', 'blocked')] });
    assert.equal(blockedBeatsReady.status, 'blocked');
    assert.equal(blockedBeatsReady.summary.ready, 1);
    assert.equal(blockedBeatsReady.summary.blocked, 1);
    const emptyActive = readTaskReadiness({ status: 'ready', items: [] });
    assert.equal(emptyActive.status, 'unbound');
    assert.deepEqual(emptyActive.summary, { items: 0, ready: 0, pending: 0, blocked: 0 });
    assert.deepEqual(emptyActive.readyKeys, []);

    for (const status of ['inactive', 'unavailable', 'no-team', 'degraded']) {
        const cleared = readTaskReadiness(readinessRaw([itemOf('m1/a1', 'ready')], { status, degraded: status === 'degraded' }));
        assert.equal(cleared.status, status);
        assert.deepEqual(cleared.items, [], `★ ${status} 不带任何项`);
        assert.deepEqual(cleared.readyKeys, []);
        assert.deepEqual(cleared.summary, { items: 0, ready: 0, pending: 0, blocked: 0 });
        assert.equal(cleared.degraded, status === 'degraded' || status === 'unavailable', '★ degraded 标记：degraded/unavailable → true，其余沿用原值 false');
    }
    assert.equal(readTaskReadiness(readinessRaw([], { status: 'no-team', degraded: true })).degraded, true, '★ 原始 degraded:true 保留');
    assert.equal(readTaskReadiness(readinessRaw([], { status: 'inactive', degraded: 'yes' })).degraded, false);
});

test('readTaskReadiness：坏 item / 坏 task / 坏 hint 逐项丢弃或降级；上限 items 50 / tasks 20 / hints 20；字符串按码点截断', () => {
    const mixed = readTaskReadiness({
        status: 'ready',
        teamId: ` ${'t'.repeat(100)} `,
        teamName: `😀`.repeat(100),
        generatedAt: -5,
        items: [
            null, 3, 'x', [],
            { targetKey: '', state: 'ready', milestoneId: 'm1' },
            { targetKey: '   ', state: 'ready', milestoneId: 'm1' },
            { targetKey: 'm1/a1', state: 'bogus', milestoneId: 'm1' },
            { targetKey: 'm1/a1', state: 'ready', milestoneId: '' },
            { targetKey: 123, state: 'ready', milestoneId: 'm1' },
            {
                targetKey: '  m1/a1  ', milestoneId: ' m1 ', acceptanceId: ' a1 ', title: ` ${'很长标题'.repeat(40)} `, state: 'ready', kind: 'acceptance',
                tasks: [null, 3, 'x', {}, { id: 5, outcome: 'passed' }, { id: '   ', outcome: 'passed' }, { id: ' t1 ', status: 9, verdict: null, outcome: 'passed' }],
                evidenceHints: [null, {}, { taskId: '' }, { taskId: 5 }, { taskId: 'h1', subject: ` ${'😀'.repeat(100)} `, outputExcerpt: ` ${'摘'.repeat(200)} `, fields: 'bad' }],
            },
        ],
    });
    assert.ok(mixed);
    assert.equal(mixed.items.length, 1, '★ 只有一条合法 item 存活（其余逐项丢弃）');
    const one = mixed.items[0];
    assert.equal(one.targetKey, 'm1/a1');
    assert.equal(one.milestoneId, 'm1');
    assert.equal(one.acceptanceId, 'a1');
    assert.equal(one.kind, 'acceptance');
    assert.equal(one.title.endsWith('…'), true);
    assert.ok(Array.from(one.title).length <= 120);
    assert.equal(LONE_SURROGATE.test(one.title), false);
    assert.equal(one.tasks.length, 1, '★ 坏 task（非对象 / 无 id / 空 id）丢弃');
    assert.deepEqual(one.tasks[0], { id: 't1', status: '', verdict: '', outcome: 'passed' }, '★ task status/verdict 非字符串 → 空串');
    assert.equal(one.evidenceHints.length, 1);
    assert.equal(Array.from(one.evidenceHints[0].subject).length, 80);
    assert.equal(LONE_SURROGATE.test(one.evidenceHints[0].subject), false);
    assert.equal(Array.from(one.evidenceHints[0].outputExcerpt).length, 160);
    assert.deepEqual(one.evidenceHints[0].fields, [], '★ fields 非数组 → []');
    assert.equal(Array.from(mixed.teamId).length, 80, '★ teamId 截到 80 码点（去首尾空白后）');
    assert.equal(Array.from(mixed.teamName).length, 80, '★ teamName 截到 80 码点、emoji 安全');
    assert.equal(LONE_SURROGATE.test(mixed.teamName), false);
    assert.equal(mixed.generatedAt, 0, '★ 负 / 非有限 generatedAt → 0');

    // 上限：items 50、每项 tasks 20、就绪项 evidenceHints 20（超出丢弃末尾）。
    const manyTasks = Array.from({ length: 25 }, (_, i) => ({ id: `t${i + 1}`, status: 'completed', verdict: '', outcome: 'passed' }));
    const manyHints = Array.from({ length: 25 }, (_, i) => ({ taskId: `t${i + 1}`, subject: 's', outputExcerpt: 'o', fields: ['output'] }));
    const items = Array.from({ length: 55 }, (_, i) => itemOf(`m${i + 1}`, 'ready', { tasks: manyTasks, evidenceHints: manyHints }));
    const capped = readTaskReadiness({ status: 'ready', items });
    assert.equal(capped.items.length, 50, '★ items 截到 50');
    assert.equal(capped.summary.items, 50);
    assert.equal(capped.readyKeys.length, 50);
    assert.equal(capped.items[0].tasks.length, 20, '★ tasks 截到 20');
    assert.equal(capped.items[0].evidenceHints.length, 20, '★ evidenceHints 截到 20');
    assert.equal(capped.items[0].tasks[0].id, 't1', '★ 截断保留前面的条目');
    assert.equal(capped.items[49].targetKey, 'm50');
    // 长 id / taskId 码点安全截断且 ≤80。
    const longIdItem = readTaskReadiness({ status: 'ready', items: [{ targetKey: 'm1/a1', state: 'ready', milestoneId: 'm1', acceptanceId: 'a1', title: 't', tasks: [{ id: '😀'.repeat(100), status: 'completed', verdict: '', outcome: 'passed' }], evidenceHints: [{ taskId: '😀'.repeat(100), subject: 's', outputExcerpt: 'o', fields: ['output'] }] }] });
    assert.equal(Array.from(longIdItem.items[0].tasks[0].id).length, 80);
    assert.equal(Array.from(longIdItem.items[0].evidenceHints[0].taskId).length, 80);
    assert.equal(LONE_SURROGATE.test(longIdItem.items[0].tasks[0].id), false);
    assert.equal(LONE_SURROGATE.test(longIdItem.items[0].evidenceHints[0].taskId), false);
});

// ── 透传 / 合并 ───────────────────────────────────────────────────────────────

test('pickGoalStateFields：合法 taskReadiness 以净化形状透传；缺失 / 坏形状不加入 picked（调用方 spread 保留旧值）', () => {
    const base = { contract: { objective: 'x' }, entries: [], revision: 3, entryTotal: 5, entriesTruncated: false };
    const raw = readinessRaw([itemOf('m1/a1', 'ready')]);
    const picked = pickGoalStateFields({ ...base, taskReadiness: raw });
    assert.deepEqual(picked.taskReadiness, readTaskReadiness(raw), '★ 透传的是净化后的形状（不是原始对象）');
    assert.notEqual(picked.taskReadiness, raw);
    assert.deepEqual(Object.keys(picked).sort(), ['contract', 'entries', 'entryTotal', 'entriesTruncated', 'revision', 'taskReadiness'].sort());
    // 旧载荷（没有该字段）/ 坏形状：picked 里不出现该键 ⇒ `{...prev,...picked}` 保留 prev.taskReadiness。
    const oldPicked = pickGoalStateFields({ ...base });
    assert.deepEqual(Object.keys(oldPicked).sort(), ['contract', 'entries', 'entryTotal', 'entriesTruncated', 'revision'].sort());
    assert.equal('taskReadiness' in oldPicked, false);
    for (const bad of [null, undefined, 'x', [], {}, { status: 'nope', items: [] }, { status: 'ready', items: 'bad' }]) {
        const p = pickGoalStateFields({ ...base, taskReadiness: bad });
        assert.equal('taskReadiness' in p, false, `★ 坏形状不加入 picked：${JSON.stringify(bad)}`);
    }
    const prev = { taskReadiness: readTaskReadiness(readinessRaw([itemOf('m1/a1', 'ready')])) };
    assert.deepEqual({ ...prev, ...oldPicked }.taskReadiness, prev.taskReadiness, '★ 缺失 / 坏形状时旧值仍在');
    // 原有字段行为不变（非对象 → {}）。
    assert.deepEqual(pickGoalStateFields(null), {});
    assert.deepEqual(pickGoalStateFields('x'), {});
});

test('mergeGoalProjectionLive：投影更新且 taskReadiness 合法 → 采用净化值；缺失 / 坏形状 → 保留 base 旧值；旧修订不覆盖', () => {
    const base = {
        revision: 1,
        contract: { objective: '旧目标' },
        entries: [{ kind: 'declare', revision: 1 }],
        taskReadiness: readTaskReadiness(readinessRaw([itemOf('m1/a1', 'ready')])),
    };
    const liveReadiness = readinessRaw([itemOf('m2/b1', 'ready')]);
    const merged = mergeGoalProjectionLive(base, {
        revision: 2,
        contract: { objective: '新目标' },
        entries: [{ kind: 'amend', revision: 2 }],
        taskReadiness: liveReadiness,
    });
    assert.equal(merged.revision, 2);
    assert.deepEqual(merged.contract, { objective: '新目标' });
    assert.deepEqual(merged.entries, [{ kind: 'amend', revision: 2 }]);
    assert.deepEqual(merged.taskReadiness, readTaskReadiness(liveReadiness), '★ live 合法 → 采用净化后的新值');
    assert.notEqual(merged.taskReadiness, liveReadiness);

    // live 修订更新但 taskReadiness 缺失 / 坏形状：逐字段判空 → 保留 base 旧值，其它字段照旧更新。
    for (const bad of [undefined, null, 'x', 3, [], {}, { status: 'bogus', items: [] }, { status: 'ready', items: 'bad' }]) {
        const m = mergeGoalProjectionLive(base, { revision: 2, contract: { objective: '新目标' }, entries: [{ kind: 'amend' }], taskReadiness: bad });
        assert.equal(m.revision, 2);
        assert.deepEqual(m.contract, { objective: '新目标' });
        assert.deepEqual(m.entries, [{ kind: 'amend' }]);
        assert.deepEqual(m.taskReadiness, base.taskReadiness, `★ 坏 / 缺 taskReadiness 不覆盖旧值：${JSON.stringify(bad)}`);
    }
    // live 投影合法但修订号不更大 → 整份不采用（连 taskReadiness 也不采用）。
    for (const rev of [1, 0, -1]) {
        const same = mergeGoalProjectionLive(base, { revision: rev, contract: { objective: '旧修订' }, taskReadiness: liveReadiness });
        assert.equal(same, base, '★ 修订号不更大 → 原样返回 base');
    }
    // 两边都没有合法 taskReadiness → 合并结果不含该键（旧行为）；原有逐字段判空不变。
    const oldMerged = mergeGoalProjectionLive({ revision: 1, contract: { objective: '旧' }, entries: [{ a: 1 }] }, { revision: 2, contract: null, entries: null });
    assert.deepEqual(oldMerged, { revision: 2, contract: { objective: '旧' }, entries: [{ a: 1 }] });
    assert.equal('taskReadiness' in oldMerged, false);
    // base 没有、live 坏形状 → 仍没有该键。
    const noneMerged = mergeGoalProjectionLive({ revision: 1 }, { revision: 2, taskReadiness: 'bad' });
    assert.equal('taskReadiness' in noneMerged, false);
    // 入参不被修改。
    assert.equal(base.revision, 1);
    assert.equal(base.contract.objective, '旧目标');
    assert.deepEqual(base.entries, [{ kind: 'declare', revision: 1 }]);
});

// ── 渲染：徽章 ────────────────────────────────────────────────────────────────

test('渲染：子验收叶子 m1/a1 ready 且未勾 → 徽章含逐字标签 / data-role / data-target-key / data-task-ids / 任务依据 title，位于子 label 文本与判定之后', () => {
    const rendered = renderPanelWith(stateWith(readinessRaw([itemOf('m1/a1', 'ready', {
        tasks: [taskOf('t2', 'passed'), taskOf('t4', 'passed', { verdict: 'pass' }), taskOf('t8', 'blocked'), taskOf('t9', 'pending')],
    })])));
    const badges = collectByRole(rendered.tree, 'task-readiness-badge');
    assert.equal(badges.length, 1, '★ 只有一个 ready 未勾叶子 → 一个徽章');
    const badge = badges[0];
    assert.equal(badge.type, 'span');
    assert.equal(badge.props['data-role'], 'task-readiness-badge');
    assert.equal(badge.props['data-target-key'], 'm1/a1');
    assert.equal(badge.props['data-task-ids'], 't2,t4', '★ 只含 outcome=passed 的任务 id，逗号连接');
    assert.equal(
        badge.props.title,
        '任务依据：t2、t4 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收',
        '★ 任务依据 title 逐字',
    );
    assert.match(badge.props.title, /不会自动勾选/);
    assert.match(badge.props.title, /仍需按既有判据验收/);
    assert.deepEqual(badge.children, [LABEL], '★ 文本是纯文本节点逐字「已达标·待确认」');
    assert.equal(textOf(badge).join(''), LABEL);
    // 轻量徽章样式：颜色全部走宿主 CSS 变量（无裸 hex / rgb / hsl）。
    assert.equal(typeof badge.props.style, 'object');
    assert.match(String(badge.props.style.color), /^var\(--dsw-alias-/);
    assert.equal(/^#|rgb\(|hsl\(/u.test(JSON.stringify(badge.props.style)), false);
    assert.equal(badge.props.style.display, 'inline-flex');

    // 位置：在 data-role="acceptance-milestone" 的 label 内、文本 / 判定 span 之后。
    const labels = collectByRole(rendered.tree, 'acceptance-milestone');
    const holder = labels.find((one) => collectByRole(one, 'task-readiness-badge').length === 1);
    assert.ok(holder, '★ 徽章挂在 acceptance-milestone 子 label 内');
    const roles = (holder.children ?? []).map((child) => child?.props?.['data-role'] ?? '');
    const textIndex = roles.indexOf('acceptance-milestone-text');
    const badgeIndex = roles.indexOf('task-readiness-badge');
    assert.ok(textIndex >= 0, '该子项有文本 span');
    assert.ok(badgeIndex > textIndex, '★ 徽章在文本 span 之后');
    assert.equal(collectByRole(collectByRole(rendered.tree, 'acceptance-item-text')[0], 'task-readiness-badge').length, 0, '★ 父行文本里没有徽章（徽章不塞进文本节点）');
    const holderText = textOf(holder).join('');
    assert.ok(holderText.startsWith('验收甲一'), '★ 原有文本（标题 / 判定）仍在前面');
    assert.ok(holderText.endsWith(LABEL), '★ 徽章文字纯文本附在文本 / 判定 span 之后');
    assert.equal(collectByRole(holder, 'task-readiness-badge').length, 1);

    // 未匹配 / 已勾 / 已豁免的子项都没有徽章。
    for (const label of labels) {
        const roleText = textOf(label).join('');
        if (roleText.startsWith('验收甲二')) assert.equal(collectByRole(label, 'task-readiness-badge').length, 0, '★ 已勾子项不渲染徽章');
        if (roleText.startsWith('验收甲三')) assert.equal(collectByRole(label, 'task-readiness-badge').length, 0, '★ 已豁免子项不渲染徽章');
    }
    // 父行本身（里程碑甲）没有徽章：targetKey 只匹配 m1/a1，不会传染给父行。
    const parentItems = collectByRole(rendered.tree, 'acceptance-item');
    assert.equal(collectByRole(parentItems[0], 'task-readiness-badge').length, 1, '父行内仅其子项那一个徽章');
    assert.equal(collectByRole(parentItems[0], 'acceptance-item-row').some((row) => (row.children ?? []).some((child) => child?.props?.['data-role'] === 'task-readiness-badge')), false, '★ 父行 label 上不加徽章');
});

test('渲染（t23）：canonical 父节点 m1（nodeOnly:true / label \'\'）ready ⇒ 父行不出徽章；未勾子叶按各自状态出徽章；伪造完整 label 也不出父行徽章', () => {
    // canonical 形状：带未勾子项的父里程碑节点 = nodeOnly:true + pendingChildKeys + label ''。
    const canonicalParent = itemOf('m1', 'ready', { tasks: [taskOf('t5', 'passed'), taskOf('t7', 'passed')], nodeOnly: true, pendingChildKeys: ['m1/a1', 'm1/a2', 'm1/a3'], label: '' });
    const parentOnlyTree = renderPanelWith(stateWith(readinessRaw([canonicalParent]))).tree;
    assert.equal(collectByRole(parentOnlyTree, 'task-readiness-badge').length, 0, '★ 父节点 nodeOnly 项不进徽章集合 → 父行不得出徽章（其子叶未 ready 也都没有徽章）');
    assert.equal(JSON.stringify(parentOnlyTree).includes(`"${LABEL}"`), false, '★ 整棵树不出现完整达标标签（父节点 ready 不写成父行已达标）');
    const rowsOnly = collectByRole(parentOnlyTree, 'acceptance-item-row');
    assert.equal(textOf(rowsOnly[0]).join(''), '里程碑甲', '★ 父行文本仍是原标题，不带达标标签');

    // 反证：服务端给了父节点完整 label（伪造）—— 即使 nodeOnly 为 true，净化后 label 仍强制为空 ⇒ 不出父行徽章。
    const forgedFullLabel = itemOf('m1', 'ready', { tasks: [taskOf('t5', 'passed')], nodeOnly: true, pendingChildKeys: ['m1/a1'], label: LABEL });
    const forgedNormalized = readTaskReadiness(readinessRaw([forgedFullLabel]));
    assert.equal(forgedNormalized.items[0].label, '', '★ 伪造的父节点完整 label 被净化置空');
    assert.deepEqual(forgedNormalized.summary, { items: 1, ready: 0, pending: 0, blocked: 0 }, '★ summary.ready 与徽章集合都不含 nodeOnly 父节点');
    const forgedTree = renderPanelWith(stateWith(readinessRaw([forgedFullLabel]))).tree;
    assert.equal(collectByRole(forgedTree, 'task-readiness-badge').length, 0, '★ 服务端给父节点完整 label（伪造）也不出父行徽章');
    assert.equal(JSON.stringify(forgedTree).includes(`"${LABEL}"`), false);
    // 更强的反证：伪造项连 nodeOnly / pendingChildKeys 都漏带、只塞完整 label —— 带真实验收子项的父行仍不出徽章（渲染双重保险）。
    const forgedWithoutFlag = itemOf('m1', 'ready', { tasks: [taskOf('t5', 'passed')], label: LABEL });
    const forgedWithoutFlagTree = renderPanelWith(stateWith(readinessRaw([forgedWithoutFlag]))).tree;
    assert.equal(collectByRole(forgedWithoutFlagTree, 'task-readiness-badge').length, 0, '★ 父行含真实子项时即便伪造项漏带 nodeOnly 也不出父行徽章');

    // 父节点 nodeOnly ready + 子叶：未勾未豁免的 a1 ready 出徽章；已勾 a2 / 已豁免 a3（即使伪造 ready）不出；父行仍不出。
    const raw = readinessRaw([
        canonicalParent,
        itemOf('m1/a1', 'ready', { tasks: [taskOf('t2', 'passed'), taskOf('t3', 'passed')] }),
        itemOf('m1/a2', 'ready'),
        itemOf('m1/a3', 'ready'),
    ], { status: 'ready' });
    const rendered = renderPanelWith(stateWith(raw));
    const badges = collectByRole(rendered.tree, 'task-readiness-badge');
    assert.equal(badges.length, 1, '★ 只有未勾未豁免的叶子 m1/a1 出徽章；父行 / 已勾 a2 / 已豁免 a3 都不出');
    assert.equal(badges[0].props['data-target-key'], 'm1/a1');
    assert.equal(badges[0].props['data-task-ids'], 't2,t3');
    assert.equal(badges[0].props.title, '任务依据：t2、t3 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收');
    assert.deepEqual(badges[0].children, [LABEL]);
    const rows = collectByRole(rendered.tree, 'acceptance-item-row');
    const rowItems = collectByRole(rendered.tree, 'acceptance-item');
    assert.equal(rows.length, 3);
    assert.equal(collectByRole(rows[0], 'task-readiness-badge').length, 0, '★ 父行 label 上无徽章（nodeOnly 父节点不显示达标标签）');
    assert.equal(textOf(rows[0]).join(''), '里程碑甲', '★ 父行仍只显示原标题');
    assert.deepEqual((rowItems[0].children ?? []).map((child) => child?.props?.['data-role'] ?? ''), ['acceptance-item-row', 'acceptance-milestones'], '★ 原层级不变：父 label 后跟子项容器');
    assert.equal(collectByRole(rowItems[0], 'task-readiness-badge').length, 1, 'm1 整行只含子叶 a1 的徽章');
    assert.equal(collectByRole(rowItems[1], 'task-readiness-badge').length, 0);
});

test('渲染（t23 正例）：无子项独立里程碑 m3 ready（nodeOnly 缺省/false）仍出父行徽章，位于 item-text 之后', () => {
    const raw = readinessRaw([itemOf('m3', 'ready', { tasks: [taskOf('t9', 'passed'), taskOf('t10', 'passed')] })]);
    const normalized = readTaskReadiness(raw);
    assert.equal(normalized.items[0].nodeOnly, false, '★ 独立里程碑 not nodeOnly');
    assert.equal(normalized.items[0].label, LABEL, '★ 独立里程碑 ready 带完整标签');
    assert.equal(normalized.summary.ready, 1, '★ summary.ready 计入独立里程碑');
    const rendered = renderPanelWith(stateWith(raw));
    const badges = collectByRole(rendered.tree, 'task-readiness-badge');
    assert.equal(badges.length, 1, '★ 无子项独立里程碑 m3 仍出父行徽章');
    const badge = badges[0];
    assert.equal(badge.props['data-target-key'], 'm3');
    assert.equal(badge.props['data-task-ids'], 't9,t10');
    assert.equal(badge.props.title, '任务依据：t9、t10 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收');
    assert.deepEqual(badge.children, [LABEL]);

    const rows = collectByRole(rendered.tree, 'acceptance-item-row');
    const holder = rows.find((row) => collectByRole(row, 'task-readiness-badge').length === 1);
    assert.ok(holder, '★ 徽章在 data-role="acceptance-item-row" 父 label 内');
    const roles = (holder.children ?? []).map((child) => child?.props?.['data-role'] ?? '');
    const textIndex = roles.indexOf('acceptance-item-text');
    const badgeIndex = roles.indexOf('task-readiness-badge');
    assert.ok(textIndex >= 0 && badgeIndex === textIndex + 1, '★ 徽章紧跟 acceptance-item-text 之后（同一 label 内）');
    assert.equal(roles.includes('acceptance-milestones'), false, '★ 子项容器仍是外层 sibling（徽章未改变原层级）');
    assert.equal(textOf(holder).join(''), `里程碑丙${LABEL}`, '★ 父行 label 文本 = 标题 + 徽章文字');
    const items = collectByRole(rendered.tree, 'acceptance-item');
    assert.deepEqual((items[2].children ?? []).map((child) => child?.props?.['data-role'] ?? ''), ['acceptance-item-row', 'acceptance-milestones'], '★ m3 父行仍是 label(row) 后跟子项容器');
    assert.equal(collectByRole(items[0], 'task-readiness-badge').length, 0, 'm1/m2 未就绪不出徽章');
    assert.equal(collectByRole(items[1], 'task-readiness-badge').length, 0);
    assert.equal(badge.props.title.includes('全部完成'), false);
});

test('渲染（t23）：title 只列前 5 个 passed 任务 id + 「等 N 个」，data-task-ids 同口径截断（≤5 个保持原模板）', () => {
    // 8 个 passed + 1 blocked + 1 pending 混排：只数 / 只列 passed，顺序取原顺序，前 5 个后截断。
    const tasks8 = [
        taskOf('tb', 'blocked'),
        ...['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'].map((id) => taskOf(id, 'passed')),
        taskOf('tp', 'pending'),
    ];
    const badge8 = collectByRole(renderPanelWith(stateWith(readinessRaw([itemOf('m1/a1', 'ready', { tasks: tasks8 })]))).tree, 'task-readiness-badge')[0];
    assert.ok(badge8);
    assert.equal(badge8.props['data-task-ids'], 't1,t2,t3,t4,t5', '★ data-task-ids 只保留前 5 个 passed 任务 id（同口径截断）');
    assert.equal(
        badge8.props.title,
        '任务依据：t1、t2、t3、t4、t5 等 8 个已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收',
        '★ title 前 5 个 id + 「等 8 个」（N = passed 任务总数，不含 blocked/pending）',
    );
    for (const absent of ['t6', 't7', 't8', 'tb', 'tp']) {
        assert.equal(badge8.props['data-task-ids'].includes(absent), false, `★ data-task-ids 不含第 6 个之后的 id：${absent}`);
        assert.equal(badge8.props.title.includes(absent), false, `★ title 不含第 6 个之后 / 非 passed 的 id：${absent}`);
    }
    assert.equal(badge8.props.title.includes('等 8 个'), true);
    assert.equal(badge8.props.title.includes('等 5 个'), false, 'N 是 passed 总数而不是截断后数量');

    // 恰好 5 个 passed：全部列出、没有「等 N 个」后缀（原逐字模板不变）。
    const badge5 = collectByRole(renderPanelWith(stateWith(readinessRaw([itemOf('m1/a1', 'ready', { tasks: ['t1', 't2', 't3', 't4', 't5'].map((id) => taskOf(id, 'passed')) })]))).tree, 'task-readiness-badge')[0];
    assert.equal(badge5.props['data-task-ids'], 't1,t2,t3,t4,t5');
    assert.equal(badge5.props.title, '任务依据：t1、t2、t3、t4、t5 已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收');
    assert.equal(badge5.props.title.includes('等 '), false);

    // 恰好 6 个 passed：前 5 个 + 「等 6 个」；data-task-ids 仍是前 5 个。
    const badge6 = collectByRole(renderPanelWith(stateWith(readinessRaw([itemOf('m1/a1', 'ready', { tasks: ['t1', 't2', 't3', 't4', 't5', 't6'].map((id) => taskOf(id, 'passed')) })]))).tree, 'task-readiness-badge')[0];
    assert.equal(badge6.props['data-task-ids'], 't1,t2,t3,t4,t5');
    assert.equal(badge6.props.title, '任务依据：t1、t2、t3、t4、t5 等 6 个已通过（completed，verdict 为空或 pass）；不会自动勾选，仍需按既有判据验收');
});

test('渲染：已勾 / 已豁免 / pending / blocked / 伪造 label / 未匹配 targetKey 一律不渲染徽章（不把 ready 当 checked）', () => {
    // ready 的 m1/a2 已勾、m1/a3 已豁免；m1/a1 是 blocked 但伪造了 label；m2/b1 是 pending 但伪造了 label。
    const raw = readinessRaw([
        itemOf('m1/a2', 'ready'),
        itemOf('m1/a3', 'ready'),
        itemOf('m1/a1', 'blocked', { label: LABEL }),
        itemOf('m2/b1', 'pending', { label: LABEL }),
    ], { status: 'blocked' });
    const rendered = renderPanelWith(stateWith(raw));
    assert.equal(collectByRole(rendered.tree, 'task-readiness-badge').length, 0, '★ 已勾 / 已豁免 / 非 ready 都不渲染徽章');
    // 原始伪造的 label 也不能靠 readTaskReadiness 之外的路透传：净化后 blocked/pending label 一律 ''。
    assert.equal(collectByRole(rendered.tree, 'acceptance-item-text').some((one) => textOf(one).join('').includes(LABEL)), false);
    assert.equal(JSON.stringify(rendered.tree).includes(`"${LABEL}"`), false, '★ 整棵树不出现达标标签');
    // 所有复选框 checked 状态不受 taskReadiness 影响（不计入 checked / 不改变勾选态）。
    const checks = collectByRole(rendered.tree, 'acceptance-check').map((one) => one.props.checked);
    assert.deepEqual(checks, [false, false, false], '★ 父行均未因 taskReadiness 变勾');
    const childChecks = collectByRole(rendered.tree, 'acceptance-milestone-check').map((one) => one.props.checked);
    assert.deepEqual(childChecks, [false, true, true, false], '★ 子项勾选态只来自契约 / 账本（a2 真勾、a3 豁免显示勾）');

    // 父行已勾（全部完成契约）：即使 ready 项声称父 / 子 ready，也一个徽章都不加（双重保险）。
    const doneRendered = renderPanelWith(stateWith(readinessRaw([itemOf('m1', 'ready', { nodeOnly: true, pendingChildKeys: ['m1/a1'], label: '' }), itemOf('m1/a1', 'ready')]), DONE_CONTRACT));
    assert.equal(collectByRole(doneRendered.tree, 'task-readiness-badge').length, 0, '★ 已勾父行 / 已勾子项即使收到 ready 项也不渲染');
    const doneText = collectByRole(doneRendered.tree, 'acceptance-done');
    assert.equal(doneText.length, 1);
    assert.equal(textOf(doneText[0]).join(''), '全部里程碑 / 阶段已完成，可以结案了');

    // 未匹配 targetKey（不存在的 key / 旧式 m1/a9）→ 不渲染；无 label 匹配的伪造项（ready 但 object 非净化）→ 不渲染。
    for (const key of ['m9', 'm9/a9', 'm1/a9', 'm2/b9', 'm3/a1']) {
        const r = renderPanelWith(stateWith(readinessRaw([itemOf(key, 'ready')])));
        assert.equal(collectByRole(r.tree, 'task-readiness-badge').length, 0, `★ 未匹配的 targetKey ${key} 不渲染徽章`);
    }
    // 绕过 readTaskReadiness 直接给畸形 item（state ready 但 label 不合法 / 缺 targetKey）也不出徽章。
    const forged = { version: 1, status: 'ready', items: [{ targetKey: 'm1/a1', state: 'ready', label: '已达标', tasks: [] }, { targetKey: 'm1/a2', state: 'ready', tasks: [{ id: 't1', outcome: 'passed' }] }], summary: { ready: 2 }, readyKeys: ['m1/a1', 'm1/a2'] };
    const forgedTree = renderPanelWith(stateWith(forged)).tree;
    assert.equal(collectByRole(forgedTree, 'task-readiness-badge').length, 0, '★ label 非逐字 / 缺 label 的伪造 ready 项不出徽章（label 由净化强制，a2 虽已勾也不出）');
});

function domFingerprint(preset) {
    const tree = renderPanelWith(preset).tree;
    return {
        json: JSON.stringify(tree),
        badges: collectByRole(tree, 'task-readiness-badge').length,
        progress: collectByRole(tree, 'acceptance-progress').map((one) => textOf(one).join('')),
        milestoneProgress: collectByRole(tree, 'acceptance-milestone-progress-v5').map((one) => textOf(one).join('')),
        itemProgress: collectByRole(tree, 'acceptance-item-progress-v5').map((one) => textOf(one).join('')),
        done: collectByRole(tree, 'acceptance-done').map((one) => textOf(one).join('')),
        pending: collectByRole(tree, 'acceptance-pending').map((one) => textOf(one).join('')),
        parentChecked: collectByRole(tree, 'acceptance-check').map((one) => one.props.checked),
        childChecked: collectByRole(tree, 'acceptance-milestone-check').map((one) => one.props.checked),
    };
}

test('渲染：无字段 / 老载荷 / 坏形状 / 仅非 ready 项 → 旧 DOM、计数、勾选态逐字不变（零徽章、零达标标签）', () => {
    const baseline = domFingerprint(stateWith(undefined));
    assert.equal(baseline.badges, 0);
    assert.equal(baseline.json.includes('task-readiness-badge'), false);
    assert.equal(baseline.json.includes(LABEL), false);
    assert.deepEqual(baseline.progress, ['已完成 0/3']);
    assert.deepEqual(baseline.parentChecked, [false, false, false]);
    assert.deepEqual(baseline.childChecked, [false, true, true, false]);

    const badVariants = [
        null, undefined, 'x', 3, [], {}, { status: 'nope', items: [] }, { status: 'ready' }, { status: 'ready', items: 'bad' }, { status: 'ready', items: null },
        { status: 'ready', items: [null, 3, {}, { targetKey: '', state: 'ready' }, { targetKey: 'm1/a1', state: 'weird', milestoneId: 'm1' }, { targetKey: 'm1/a1', state: 'ready', milestoneId: '' }] },
        { status: 'ready', items: [{ targetKey: 'm1/a1', state: 'ready', tasks: [] }] },
    ];
    for (const bad of badVariants) {
        const fp = domFingerprint(stateWith(bad));
        assert.equal(fp.badges, 0, `★ 坏形状不渲染徽章：${JSON.stringify(bad)}`);
        assert.equal(fp.json, baseline.json, `★ 坏形状的整棵 DOM 与无字段时逐字相同：${JSON.stringify(bad)}`);
    }
    // 合法但只有 pending / blocked 项（没有 ready）→ 树与旧版逐字相同。
    for (const raw of [
        readinessRaw([itemOf('m1/a1', 'pending')], { status: 'pending' }),
        readinessRaw([itemOf('m1/a1', 'blocked')], { status: 'blocked' }),
        readinessRaw([], { status: 'unbound' }),
        readinessRaw([itemOf('m1/a1', 'ready')], { status: 'inactive' }),
        readinessRaw([itemOf('m1/a1', 'ready')], { status: 'degraded', degraded: true }),
    ]) {
        const fp = domFingerprint(stateWith(raw));
        assert.equal(fp.badges, 0);
        assert.equal(fp.json, baseline.json, '★ 没有可显示的 ready 项 → DOM 与旧版逐字相同（inactive/degraded 即使带 items 也不显示）');
    }
    // 合法 ready 但没有一行匹配（未绑定目标 key）→ 仍与旧 DOM 逐字相同。
    for (const key of ['m9', 'm9/a9', 'm1/a9']) {
        const fp = domFingerprint(stateWith(readinessRaw([itemOf(key, 'ready')])));
        assert.equal(fp.badges, 0);
        assert.equal(fp.json, baseline.json);
    }
});

test('渲染：ready 徽章不改变任何计数 / 完成度 / 勾选态 / 写回参数（toggleAcceptance 仍按原 index/title/checked/milestone 发请求）', async () => {
    // 两个可显示徽章的叶子（m1/a1、m2/b1）+ 一个 canonical nodeOnly 父节点（不出徽章）；计数 / 勾选 / 写回应与无徽章时逐字相同。
    const raw = readinessRaw([
        itemOf('m1', 'ready', { nodeOnly: true, pendingChildKeys: ['m1/a1', 'm1/a2', 'm1/a3'], label: '' }),
        itemOf('m1/a1', 'ready'),
        itemOf('m2/b1', 'ready'),
    ], { status: 'ready' });
    const baseline = domFingerprint(stateWith(undefined));
    const withReady = domFingerprint(stateWith(raw));
    assert.equal(withReady.badges, 2, '前提：两个未勾未豁免叶子（m1/a1、m2/b1）各一个徽章；nodeOnly 父节点不出徽章');
    assert.deepEqual(withReady.progress, baseline.progress, '★ 已完成 N/M 不变');
    assert.deepEqual(withReady.milestoneProgress, baseline.milestoneProgress, '★ 里程碑读数不变');
    assert.deepEqual(withReady.itemProgress, baseline.itemProgress, '★ 验收读数不变');
    assert.deepEqual(withReady.done, baseline.done);
    assert.deepEqual(withReady.pending, baseline.pending, '★ 仍显示「还差 … 没勾」');
    assert.deepEqual(withReady.parentChecked, baseline.parentChecked, '★ 父项勾选态不变');
    assert.deepEqual(withReady.childChecked, baseline.childChecked, '★ 子项勾选态不变（ready ≠ checked）');
    assert.equal(baseline.pending[0], '还差 3 个里程碑 / 阶段没勾');

    // 写回参数不变：点 m1/a1 未勾复选框 → 发 op=acceptance、index=0、text=父标题、checked=true、milestone='a1'（与旧逻辑一致）。
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
        let body = {};
        try { body = JSON.parse(String(init?.body ?? '{}')); } catch { body = { unparsable: true }; }
        calls.push({ url: String(url), body });
        if (body.op === 'acceptance') {
            return { ok: true, status: 200, json: async () => ({ ok: true, entry: { kind: 'accept', at: 1, accept: { index: 0, checked: true, text: '里程碑甲', milestone: 'a1' } } }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { contract: CONTRACT, revision: 2, entries: [], taskReadiness: raw } }) };
    };
    try {
        const rendered = renderPanelWith(stateWith(raw));
        const childA1 = collectByRole(rendered.tree, 'acceptance-milestone-check')[0];
        assert.equal(childA1.props.checked, false);
        assert.equal(typeof childA1.props.onChange, 'function');
        childA1.props.onChange();
        for (let i = 0; i < 50 && calls.length === 0; i += 1) await new Promise((resolve) => { setTimeout(resolve, 5); });
        assert.ok(calls.length >= 1, '★ 点击后确实发出写回请求');
        assert.deepEqual(calls[0].body, { op: 'acceptance', sessionId: 's1', index: 0, text: '里程碑甲', checked: true, milestone: 'a1' }, '★ 写回参数与旧逻辑一致（未被徽章 / taskReadiness 改动）');
        // 本地状态也照旧记上新条目（setState 更新 prev.entries），且徽章不会因此消失 / 改变写回语义。
        await new Promise((resolve) => { setTimeout(resolve, 30); });
        assert.equal(Array.isArray(rendered.states[0]?.entries), true);
        assert.equal(rendered.states[0].entries.some((one) => one?.kind === 'accept'), true);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ── 产物 ──────────────────────────────────────────────────────────────────────

test('dist/client.js：源码哈希一致、全文同步校验通过、产物包含 task-readiness-badge 与 readTaskReadiness（浏览器可直接加载）', async () => {
    const source = fs.readFileSync(SOURCE_PATH, 'utf8');
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
    const artifact = fs.readFileSync(DIST_PATH, 'utf8');
    assert.ok(artifact.startsWith(`/* source-sha256: ${hash} */\n`), '★ 产物首行源哈希与当前源码一致');
    assert.ok(artifact.includes('task-readiness-badge'));
    assert.ok(artifact.includes('readTaskReadiness'));
    assert.equal(/^\s*(export|import)\s/mu.test(artifact), false, '★ 产物是普通脚本（无 export/import）');
    const check = await checkClientArtifact({ sourcePath: SOURCE_PATH, outPath: DIST_PATH });
    assert.equal(check.ok, true, check.reason ?? '');
    assert.equal(check.hash, hash);
    assert.ok(check.bytes > 0);
});
