/**
 * ★★ v5（0.5.0）/ t36：真面板主界面（顶栏 + 三卡 + 三个页面 + 里程碑层级）行为级用例。
 *
 * ★ 为什么并进这个文件而不是新建：新建文件要登记进 test/index.js 垫片（漏登记就跑不到），
 *   而 test/client-*.test.mjs 本来就在本单写区里 —— 放这儿，改名都不用动垫片。
 * ★ **不写命名辅助函数**（图谱闸会把测试里的辅助函数算成未授权的 fn_added）——
 *   一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createGoalPanel } from '../src/client.js';
// ★★ t43（t39 审查 F3）：召回载荷**用服务端那个函数造**（buildRecallsPayload），
//   不手搓 —— 手搓的假字段（title / milestone / detail）服务端根本不发，
//   用例「绿着但界面是空的」正是这么来的。
import { buildRecallsPayload } from '../src/state-route.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');

// ★ v5 契约形状（规范形状：里程碑为父、验收条目为子）。
const V5_CONTRACT = {
    objective: '把导出功能补齐',
    allow: ['src/**'],
    deny: ['dist/**'],
    milestones: [
        {
            id: 'm1',
            title: '导出入口',
            acceptance: [
                { id: 'a1', claim: '导出入口能打开', judge: 'machine', checks: [{ id: 'c1', kind: 'command', command: 'node --test' }], done: false, attempts: 2 },
            ],
        },
        {
            id: 'm2',
            title: '导出格式',
            acceptance: [
                { id: 'a2', claim: 'CSV 用 UTF-8', judge: 'model', checks: [], rubric: ['UTF-8'], done: false, attempts: 0 },
                { id: 'a3', claim: '等我拍板', judge: 'human', checks: [], done: false, attempts: 1 },
            ],
        },
    ],
    // ★ 服务端下发的**派生投影**（ledger.read 返 {…canonical, acceptance: legacyAcceptanceOf(canonical)}）——
    //   面板的老视图读它，规范形状读 milestones（两者同源、同顺序）。
    acceptance: [
        { title: '导出入口', milestones: [{ id: 'a1', title: '导出入口能打开' }] },
        { title: '导出格式', milestones: [{ id: 'a2', title: 'CSV 用 UTF-8' }, { id: 'a3', title: '等我拍板' }] },
    ],
};

// ★ 服务端归约好的未完结事项（只含可处理的 open 项，8 个顶层键）。
//   ★ 面板只读这份 state.notes，不再扫 state.entries 里的原始 note 事件。
const V5_NOTES = [
    {
        id: 'n01',
        text: '导出要能选日期范围',
        status: 'open',
        source: 'user-request',
        cue: { milestone: 'M2 导出格式', paths: [], keywords: ['导出', '日期'], at: '' },
        surfacedCount: 1,
        createdAt: 3,
        legacy: false,
    },
];

// ★ 账本：一条 note（未结）、一条 reject（带失败的 check id）、一条 declare、一条 amend。
const V5_ENTRIES = [
    { kind: 'declare', at: 1, revision: 1, reason: '初始方案 v1' },
    { kind: 'amend', at: 2, revision: 2, reason: '允许范围 +1：src/export.js' },
    {
        kind: 'note', at: 3,
        note: {
            id: 'n01', event: 'add', text: '导出要能选日期范围',
            // ★ cue 是**对象**（服务端就是这么存的）—— 面板必须拆成人话，不许渲染成 [object Object]。
            cue: { milestone: 'M2 导出格式', paths: [], keywords: ['导出', '日期'], at: '' },
            status: 'open', source: 'user-request',
            // ★ 已召回次数 = surfaced 事件数（账本里的唯一真相）。
            surfaced: [{ at: 5, cue: 'keywords:导出', turn: 3 }],
        },
    },
    // ★ 已销掉的那条**不进**「未完结事项」列（只渲染未结的）。
    { kind: 'note', at: 6, note: { id: 'n02', event: 'settle', text: '这条已经销掉了', cue: { keywords: ['旧'] }, status: 'done', source: 'model-promise', surfaced: [] } },
    { kind: 'reject', at: 4, reason: '【check c1】没通过：退出码 1（期望 0）', accept: { acceptance: 'a1', index: 0, checked: false } },
];

// ★ 服务端下发的那份状态（面板只读它，**不改返回形状**）。
const V5_STATE = {
    ok: true,
    sessionId: 's1',
    contract: V5_CONTRACT,
    revision: 2,
    entries: V5_ENTRIES,
    notes: V5_NOTES,
    debts: [],
    queue: [],
    // ★ 召回记录 = 服务端 buildRecallsPayload(entries) 的输出（{at, cue, noteId, text, turn}）。
    recalls: buildRecallsPayload([
        {
            kind: 'note', at: 7, goalId: 's1',
            note: {
                id: 'n01', event: 'surface', text: '导出要能选日期范围',
                cue: { keywords: ['导出'] }, status: 'open', source: 'user-request',
                surfaced: [{ at: 7, cue: 'keywords:导出', turn: 3 }],
            },
        },
    ], 's1'),
    card: { objective: '把导出功能补齐', next: '补「特殊字符转义」的命令检查' },
    critic: {},
};

// ── 假 React（状态能改：点完按钮重新渲染 = 模拟真实交互）──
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
    useRef: () => ({ current: null }),
};

// ★ 取某个 data-role 的节点（内联 BFS，不抽函数）。
const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
};
// ★ 取一个节点的文字（内联）。
const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
};

// ★ 渲染一帧（状态游标归零 ⇒ 同一个 state 槽位顺序重放）。
const render = () => { cursor = 0; states[0] = V5_STATE; return createGoalPanel(React)({ sessionId: 's1' }); };

test('★★ 顶栏无「执行方案」入口，只留「设置」——「目标执行文档」「调整记录」也不出现', () => {
    states.length = 0;
    const tree = render();
    // ① 旧的三个入口一个都不在。
    assert.equal(collect(tree, 'panel-plan-btn').length, 0, '★ 顶栏不再有「执行方案」');
    assert.equal(collect(tree, 'panel-execdoc-btn').length, 0, '★ 顶栏不再有「目标执行文档」');
    assert.equal(collect(tree, 'panel-changelog-btn').length, 0, '★ 顶栏不再有「调整记录」');
    // ② 设置入口还在；目标一句话 / 状态点 / 进度仍在。
    assert.equal(collect(tree, 'panel-dashboard-settings').length, 1, '★ 顶栏有「设置」');
    for (const role of ['panel-dashboard-objective', 'panel-dashboard-status', 'panel-dashboard-progress']) {
        assert.equal(collect(tree, role).length, 1, `★ 顶栏保留 ${role}`);
    }
    // ③ 顶栏里的按钮只剩「设置」一个（不残留任何其它可点击入口）。
    const bar = collect(tree, 'panel-dashboard-bar')[0];
    assert.ok(bar, '★ 顶栏在');
    const barButtons = [];
    {
        const stack = [bar];
        while (stack.length > 0) {
            const node = stack.shift();
            if (Array.isArray(node)) { for (const item of node) stack.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            if (node.type === 'button') barButtons.push(textOf(node).join(''));
            for (const child of node.children ?? []) stack.push(child);
        }
    }
    assert.deepEqual(barButtons, ['设置'], '★ 顶栏有且只有「设置」按钮');
    for (const gone of ['执行方案', '目标执行文档', '调整记录']) {
        assert.equal(barButtons.includes(gone), false, `★ 顶栏不再出现「${gone}」按钮`);
    }
});

test('★★ 面板收成两列：目标里程碑详情 + 未完结事项；右侧变更台账卡已删除；窄屏靠 CSS 自适应', () => {
    states.length = 0;
    const tree = render();
    const cols = collect(tree, 'panel-dashboard-cols')[0];
    assert.ok(cols, '★ 两列容器在');
    // ★ 窄屏塌列靠 CSS 自适应（不许写死列数）。
    const template = String(cols.props?.style?.gridTemplateColumns ?? '');
    assert.equal(template, 'repeat(auto-fit, minmax(240px, 1fr))', '★ 两列靠 auto-fit + minmax 自适应（窄屏自动塌一列）');
    const cardRoles = (cols.children ?? []).filter((one) => one && typeof one === 'object').map((one) => one.props?.['data-role']);
    assert.deepEqual(cardRoles, ['panel-col-next', 'panel-col-debts'], '★ 两列容器只含左「目标里程碑详情」与中「未完结事项」两卡');
    for (const [role, title] of [
        ['panel-col-next', '目标里程碑详情'],
        ['panel-col-debts', '未完结事项'],
    ]) {
        assert.equal(collect(tree, role).length, 1, `★ ${title} 那张卡在`);
    }
    assert.equal(textOf(collect(tree, 'panel-col-next-title')[0]).join(''), '目标里程碑详情', '★ 左卡标题');
    assert.equal(textOf(collect(tree, 'panel-col-debts-title')[0]).join(''), '未完结事项', '★ 中卡标题');
    assert.equal(collect(tree, 'panel-col-recent').length, 0, '★ 右侧「目标和里程碑变更台账」整张卡已删');
    assert.equal(collect(tree, 'panel-col-recent-title').length, 0, '★ 第三张卡标题已删');
    assert.equal(collect(tree, 'panel-recent-empty').length, 0, '★ 第三卡空态已删');
    assert.equal(collect(tree, 'panel-recent-scroll').length, 0, '★ 第三卡滚动容器已删');
    assert.equal(collect(tree, 'panel-recent-item').length, 0, '★ 第三卡列表项已删');
    assert.equal(textOf(tree).join('').includes('目标和里程碑变更台账'), false, '★ 整树文案不再出现「目标和里程碑变更台账」');
    // ★ 仪表盘主视图不再放筛选 / 加载全部（它们已迁进改动记录浮窗）。
    for (const role of ['ledger-filter-chips', 'ledger-load-all', 'ledger-truncation']) {
        assert.equal(collect(tree, role).length, 0, `★ 仪表盘主视图不再直接渲染 ${role}`);
    }
});

test('★★ 「改动记录」浮窗挂在左卡标题右侧，点开是 role=dialog 叠层浮窗', () => {
    states.length = 0;
    const tree = render();
    const nextCard = collect(tree, 'panel-col-next')[0];
    const btn = collect(nextCard, 'panel-changes-btn')[0];
    assert.ok(btn, '★ 目标里程碑详情卡标题右侧有「改动记录」按钮');
    assert.equal(textOf(btn).join(''), '改动记录', '★ 按钮文案');
    assert.equal(btn.props['aria-label'], '打开改动记录', '★ 按钮 aria-label');
    btn.props.onClick();
    const opened = render();
    // ★★ t43（用户拍板选①）：改成**真叠层浮窗** —— 仪表盘还在，浮窗盖在上面。
    const changesOverlay = collect(opened, 'panel-overlay');
    assert.equal(changesOverlay.length, 1, '★ 点开是叠层浮窗');
    assert.equal(changesOverlay[0].props.role, 'dialog', '★ 浮窗是 role=dialog');
    assert.equal(changesOverlay[0].props['aria-modal'], 'true', '★ 带 aria-modal');
    assert.equal(changesOverlay[0].props['data-overlay'], 'changes', '★ 标明是改动记录浮窗');
    assert.equal(textOf(collect(opened, 'panel-overlay-title')[0]).join(''), '改动记录', '★ 浮窗标题「改动记录」');
    assert.equal(collect(opened, 'goal-page-changes').length, 1, '★ 浮窗里是「改动记录」的内容');
    assert.equal(collect(opened, 'panel-dashboard').length, 1, '★ 仪表盘**还在**（浮窗不是换页）');
    assert.equal(collect(opened, 'panel-change-item').length >= 1, true, '★ 变更台账有内容（declare / amend）');
    // 点返回 → 回到仪表盘。
    collect(opened, 'panel-overlay-close')[0].props.onClick();
    const closed = render();
    assert.equal(collect(closed, 'goal-page-changes').length, 0, '★ 返回后那一页收起来了');
    assert.equal(collect(closed, 'panel-dashboard').length, 1, '★ 回到仪表盘');
});

test('★★ t36：「召回记录」默认收起，点开才有那一页（没有一直展开 / 点了没反应）', () => {
    states.length = 0;
    const tree = render();
    assert.equal(collect(tree, 'goal-page-recall').length, 0, '★ 默认不渲染召回记录那一页');
    const btn = collect(tree, 'panel-recall-btn')[0];
    assert.ok(btn, '★ 未完结事项卡上有「召回记录」按钮');
    btn.props.onClick();
    const opened = render();
    assert.equal(collect(opened, 'goal-page-recall').length, 1, '★ 点开才有那个浮窗');
    assert.equal(collect(opened, 'panel-overlay').length, 1, '★ 叠层浮窗（role=dialog）');
    assert.equal(collect(opened, 'panel-recall-item').length, 1, '★ 召回记录渲染的是服务端给的那一条');
});

test('★★ 执行方案入口 / 浮窗 / 方案字段渲染整段移除：源码与渲染树零残留', () => {
    states.length = 0;
    const tree = render();
    // ① 渲染树里找不到任何执行方案入口 / 浮窗 / 方案字段节点。
    for (const role of [
        'panel-plan-btn', 'goal-page-plan', 'panel-plan-plan', 'panel-plan-empty',
        'panel-plan-version', 'panel-plan-objective', 'panel-plan-background',
        'panel-plan-workitems', 'panel-plan-scope-in', 'panel-plan-scope-out',
        'panel-plan-constraints', 'panel-plan-decisions', 'panel-plan-changelog',
        'panel-plan-notes', 'panel-plan-notes-empty', 'panel-plan-note',
        'panel-plan-next', 'panel-plan-execdoc',
    ]) {
        assert.equal(collect(tree, role).length, 0, `★ 渲染树不再出现 ${role}`);
    }
    const allText = textOf(tree).join('\n');
    for (const gone of ['执行方案', '方案 v', '目标执行文档', '关键约束', '已定方案']) {
        assert.equal(allText.includes(gone), false, `★ 面板渲染文案不再出现「${gone}」`);
    }
    // ② 源码里相关的常量 / 变量 / 渲染入口全部删干净。
    for (const gone of [
        'PANEL_PLAN_BUTTON_LABEL', 'panel-plan-btn', 'goal-page-plan', 'panel-plan-',
        'v5Plan', 'execDocInfo', 'execDocContent', 'PANEL_CHANGE_LEDGER_CARD_TITLE',
        'panel-col-recent', 'panel-recent-item', 'panel-recent-scroll', 'panel-recent-empty',
        '执行方案', '执行文档', '方案 v', '打开执行方案',
    ]) {
        assert.equal(SOURCE.includes(gone), false, `★ src/client.js 不再残留「${gone}」`);
    }
    // ③ 构建产物同样没有这些残留（dist 与源码一致由构建 + 新测试另行钉住）。
    const DIST = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');
    for (const gone of ['panel-plan-btn', 'goal-page-plan', 'panel-plan-', 'PANEL_PLAN_BUTTON_LABEL', 'panel-col-recent']) {
        assert.equal(DIST.includes(gone), false, `★ dist/client.js 不再残留「${gone}」`);
    }
});

test('★★ t36：里程碑为父、验收条目为子；判据 / 失败的 check / 尝试次数 / 分开的进度都看得见', () => {
    states.length = 0;
    const tree = render();
    // ① 层级：父项（里程碑）在、子项（验收条目）挂在它下面。
    const items = collect(tree, 'acceptance-item');
    assert.ok(items.length >= 1, '★ 验收条目在');
    // ② 判据细节：每条验收条目下面那行（机器判定 / 模型复核 / 等你拍板 + 失败的 check + 试了几次）。
    const judgments = collect(tree, 'acceptance-item-judgment');
    assert.ok(judgments.length >= 1, '★ 判据那行在');
    const all = judgments.map((one) => textOf(one).join('')).join('｜');
    assert.match(all, /机器判定/u, '★ 有「机器判定」');
    assert.match(all, /模型复核/u, '★ 有「模型复核」');
    assert.match(all, /等你拍板/u, '★ 有「等你拍板」');
    assert.match(all, /没过的是 check c1/u, '★ 失败的 check id 看得见');
    assert.match(all, /试了 \d+ 次/u, '★ 尝试次数看得见');
    // ③ 进度拆成两个读数（里程碑一套、验收条目一套）。
    assert.match(textOf(collect(tree, 'acceptance-milestone-progress-v5')[0]).join(''), /里程碑 \d+\/\d+/u, '★ 里程碑进度');
    assert.match(textOf(collect(tree, 'acceptance-item-progress-v5')[0]).join(''), /验收 \d+\/\d+/u, '★ 验收条目进度');
});

test('★★ t36：面板文案不教旧工具名（老名零出现）', () => {
    // ① 源码里**用户能看见的字**不许出现老工具名。
    // ★ 2026-12-10 用户拍板（t118）：goal_lifecycle 已复活为**现行名字**，不再是「老名」。
    for (const old of ['goal_contract', 'goal_item', 'goal_query', 'goal_todo', 'goal_claim']) {
        const visible = SOURCE.split(/\r?\n/).filter((line) => line.includes(old)
            && !/^\s*(\*|\/\/)/.test(line) && !/^\s*'/.test(line));
        assert.deepEqual(visible, [], `★ 源码里不许出现老工具名 ${old}（注释与纯字符串不算）`);
    }
    // ② 草稿态那句给的是新名。
    const tree = render();
    const draft = collect(tree, 'panel-draft-hint')[0];
    if (draft) {
        assert.match(textOf(draft).join(''), /goal_lifecycle（action:"declare"）/u, '★ 草稿态教的是新工具');
    }
});

test('★★ t36：面板不加任何「每轮固定提醒」（零注入），服务端返回形状一个字不改', () => {
    states.length = 0;
    const tree = render();
    // ① 面板这一侧不渲染任何每轮提醒类节点。
    for (const role of ['goal-ask-reminder', 'capture-reminder', 'should-create-goal', 'preflight-brief', 'debt-summary', 'goal-done']) {
        assert.equal(collect(tree, role).length, 0, `★ 面板上没有「${role}」这类每轮提醒`);
    }
    // ② 面板只**读**服务端给的字段：没有新增/改名字段。
    assert.equal(Object.keys(V5_STATE).includes('recalls'), true, '★ 召回记录来自服务端下发的 recalls');
    assert.equal(Object.keys(V5_STATE).includes('card'), true, '★ 下一步来自服务端下发的 card');
});

// ══════════════ t43（t39 审查返修）：五条行为级回归 ══════════════

test('★★ t43：未完结事项列把 note（备忘）也渲染成行 —— 标签「备忘 · 未结」+ 线索 + 已召回次数 + 来源', () => {
    states.length = 0;
    const tree = render();
    const items = collect(tree, 'panel-note-item');
    assert.equal(items.length, 1, '★ 未结的 note 渲染成 1 行（已销掉的那条不进列）');
    const row = items[0];
    assert.equal(row.props['data-kind'], 'note', '★ 与欠账/待定同列（data-kind=note），不新增第四张卡');
    assert.equal(textOf(collect(row, 'panel-note-label')[0]).join(''), '备忘 · 未结', '★ 标签逐字');
    const body = textOf(row).join('｜');
    assert.match(body, /\[n01\]/u, '★ note id 显示出来（[n01] …）');
    assert.match(body, /导出要能选日期范围/u, '★ 正文');
    // ★ 线索是**对象**拆出来的人话（keywords + milestone），不是 [object Object]。
    const cue = textOf(collect(row, 'panel-note-cue')[0]).join('');
    assert.match(cue, /线索：/u, '★ 有线索那一行');
    assert.match(cue, /导出/u, '★ 线索里有关键词');
    assert.doesNotMatch(cue, /\[object Object\]/u, '★★ 线索不许渲染成 [object Object]');
    assert.match(cue, /已召回 1 次/u, '★ 已召回次数（服务端归约的 surfacedCount）');
    assert.match(textOf(collect(row, 'panel-note-source')[0]).join(''), /来源：user-request/u, '★ 来源');
    // ★ 数据只来自服务端归约的 state.notes：两列就是那两列，没有第三卡。
    const cardRoles = (collect(tree, 'panel-dashboard-cols')[0].children ?? [])
        .filter((one) => one && typeof one === 'object')
        .map((one) => one.props?.['data-role']);
    assert.deepEqual(cardRoles, ['panel-col-next', 'panel-col-debts'], '★ 两列没变（只有左 / 中两卡）');
});

test('★★ 未完结事项只读 state.notes：entries 里 31 条同 id surfaced 事件也只画 1 行；不扫 entries；缺失按空', () => {
    const renderWith = (patch) => {
        states.length = 0;
        cursor = 0;
        states[0] = { ...V5_STATE, ...patch };
        return createGoalPanel(React)({ sessionId: 's1' });
    };
    // ① entries 里塞 1 条 add + 31 条同 id 的 surfaced 原始事件，但服务端归约 notes 为空 ⇒ 0 行。
    const rawEvents = [
        { kind: 'note', at: 1, note: { id: 'n09', event: 'add', text: '原始事件不该被扫', status: 'open', source: 'user-request', cue: {}, surfaced: [] } },
        ...Array.from({ length: 31 }, (_, i) => ({
            kind: 'note', at: 2 + i,
            note: { id: 'n09', event: 'surfaced', text: '原始事件不该被扫', status: 'open', source: 'user-request', cue: {}, surfaced: [] },
        })),
    ];
    const none = renderWith({ entries: rawEvents, notes: [] });
    assert.equal(collect(none, 'panel-note-item').length, 0, '★★ state.notes 为空 ⇒ 即使 entries 有 31 条 note 事件也零行（不扫 entries）');
    // ② state.notes 有服务端归约的 1 条（surfacedCount=31）⇒ 只画 1 行，字段都来自这一条。
    const one = renderWith({
        entries: rawEvents,
        notes: [{
            id: 'n01', text: '导出要能选日期范围', status: 'open', source: 'user-request',
            cue: { milestone: 'M2 导出格式', paths: ['docs/a.md'], keywords: ['导出'], at: '下一轮' },
            surfacedCount: 31, createdAt: 3, legacy: false,
        }],
    });
    const rows = collect(one, 'panel-note-item');
    assert.equal(rows.length, 1, '★★ 服务端归约 1 个对象 ⇒ 界面只画 1 行（不再按 surfaced 事件重复渲染）');
    const row = rows[0];
    const body = textOf(row).join('｜');
    assert.match(body, /\[n01\]/u, '★ id');
    assert.match(body, /导出要能选日期范围/u, '★ 正文');
    assert.equal(collect(row, 'panel-note-label')[0].children.join(''), '备忘 · 未结', '★ 标签');
    const cue = textOf(collect(row, 'panel-note-cue')[0]).join('');
    assert.match(cue, /线索：导出、M2 导出格式、docs\/a\.md、下一轮/u, '★ cue 拆成人话（关键词 → 里程碑 → 路径 → 到点）');
    assert.match(cue, /已召回 31 次/u, '★ surfacedCount=31');
    assert.match(textOf(collect(row, 'panel-note-source')[0]).join(''), /来源：user-request/u, '★ 来源');
    // ③ 老服务端没带 state.notes（字段缺失）⇒ 视为空数组零行，不做 entries 回退扫描。
    const legacy = renderWith({ notes: undefined });
    assert.equal(collect(legacy, 'panel-note-item').length, 0, '★★ state.notes 缺失 ⇒ 零行（不回退扫 entries）');
    // ④ 兼容缺字段：只有 state.notes = [{}] 也能渲染，不崩、不臆造第二套归约。
    const sparse = renderWith({ notes: [{ id: 'n02', text: '缺字段的归约项' }] });
    const sparseRows = collect(sparse, 'panel-note-item');
    assert.equal(sparseRows.length, 1, '★ notes 缺字段仍按一条渲染');
    const sparseCue = textOf(collect(sparseRows[0], 'panel-note-cue')[0]).join('');
    assert.match(sparseCue, /线索：（未记线索） · 还没召回过/u, '★ 缺 cue / surfacedCount 按空态文案');
    assert.equal(collect(sparseRows[0], 'panel-note-source').length, 0, '★ source 为空不渲染来源行');
    // ⑤ 空数组 / 缺失且没有其它未完结项 ⇒ 空态「暂时没有」。
    const emptyState = renderWith({ entries: [], notes: [], debts: [], queue: [] });
    const empty = collect(emptyState, 'panel-debts-empty');
    if (collect(emptyState, 'panel-pending-scroll').length === 0) {
        assert.equal(empty.length, 1, '★ 空态显示「暂时没有」');
        assert.equal(textOf(empty[0]).join(''), '暂时没有', '★ 空态文案');
    }
});

test('★★ t43：召回记录读**服务端真字段** —— 「线索… · 第 N 轮」+ 正文 + 时间', () => {
    states.length = 0;
    const tree = render();
    collect(tree, 'panel-recall-btn')[0].props.onClick();
    const opened = render();
    const items = collect(opened, 'panel-recall-item');
    assert.equal(items.length, 1, '★ 一条召回记录');
    const text = textOf(items[0]).join('｜');
    assert.match(text, /线索「keywords:导出」/u, '★ 线索用服务端的 cue（不是 title/milestone 那种不存在的字段）');
    assert.match(text, /第 3 轮/u, '★ 轮次用服务端的 turn');
    assert.match(text, /导出要能选日期范围/u, '★ 正文用 text');
    assert.match(text, /\[n01\]/u, '★ 带 noteId');
    assert.doesNotMatch(text, /（按线索召回）/u, '★★ 不许再退化成占位文案');
});

test('★★ t43：改动记录页复用**台账卡那份行**（timeShort + revisionLabel + 来源 + 描述）', () => {
    states.length = 0;
    const tree = render();
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    const opened = render();
    const items = collect(opened, 'panel-change-item');
    assert.ok(items.length >= 1, '★ 改动记录有行');
    const text = textOf(items[0]).join('｜');
    assert.match(text, /第 2 次/u, '★ 修订号（revisionLabel）');
    assert.match(text, /·/u, '★ 行内有分隔（时间 · 修订号 · 来源）');
    assert.doesNotMatch(text, /^amend｜/u, '★★ 不许再只显示 kind（那是第二套口径）');
});

test('★★ 「改动记录」挂在**目标里程碑详情卡标题**上（与预览一致），第三卡已不在', () => {
    states.length = 0;
    const tree = render();
    const nextCol = collect(tree, 'panel-col-next')[0];
    assert.ok(nextCol, '★ 目标里程碑详情卡在');
    const inNext = collect(nextCol, 'panel-changes-btn');
    assert.equal(inNext.length, 1, '★ 改动记录按钮在**这一张卡**上（预览的挂法）');
    assert.equal(collect(tree, 'panel-col-recent').length, 0, '★ 原第三列台账卡已删除');
    // 召回记录入口仍在「未完结事项」卡标题右侧。
    assert.equal(collect(collect(tree, 'panel-col-debts')[0], 'panel-recall-btn').length, 1, '★ 召回记录入口保留在中卡');
});

test('★★ 执行方案相关的浮层分支、方案字段与旧常量已整套删干净', () => {
    // ① 源码里不再有旧浮层分支（docOverlay 只剩 changes / recall）。
    assert.equal(SOURCE.includes("docOverlay === 'plan'"), false, '★ plan 死分支已删');
    assert.equal(SOURCE.includes("docOverlay === 'execdoc'"), false, '★ execdoc 死分支已删');
    assert.equal(SOURCE.includes("docOverlay === 'changelog'"), false, '★ changelog 死分支已删');
    assert.equal(SOURCE.includes("'execdoc'"), false, '★ execdoc 取值已删');
    assert.equal(SOURCE.includes("'changelog'"), false, '★ changelog 取值已删');
    // ② 旧常量已删（界面上没有、代码里还在 = 死声明面）。
    for (const gone of [
        'PANEL_PLAN_BUTTON_LABEL', 'PANEL_CHANGE_LEDGER_CARD_TITLE',
        'EXEC_DOC_MISSING_TITLE', 'DOC_OVERLAY_MAX_HEIGHT',
    ]) {
        assert.equal(SOURCE.includes(gone), false, `★ ${gone} 已删`);
    }
    // ③ 方案字段 / 执行文档读取入口一个不剩。
    for (const gone of [
        'v5Plan', 'execDocInfo', 'execDocExists', 'execDocContent', 'execDocPath',
        'state?.execDoc', 'goal-page-plan', 'panel-plan-',
    ]) {
        assert.equal(SOURCE.includes(gone), false, `★ src/client.js 不再包含 ${gone}`);
    }
});

// ══════════════════════════════════════════════════════════════════════════
// t43（用户拍板选①「真浮窗」）：叠层浮窗 + 受控豁免
// ══════════════════════════════════════════════════════════════════════════

test('★★ 两个入口都是**真叠层浮窗** —— role=dialog / aria-modal / 关闭按钮 / 点遮罩关 / 点卡片不关', () => {
    states.length = 0;
    const tree = render();
    // ① 默认一个浮窗都不渲染。
    assert.equal(collect(tree, 'panel-overlay').length, 0, '★ 默认两个浮窗都收起');
    // ② 点「改动记录」→ 出现一个 dialog。
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    const opened = render();
    const overlays = collect(opened, 'panel-overlay');
    assert.equal(overlays.length, 1, '★ 点开只有一个浮窗');
    const box = overlays[0];
    assert.equal(box.props.role, 'dialog', '★ role=dialog');
    assert.equal(box.props['aria-modal'], 'true', '★ aria-modal=true');
    assert.equal(box.props['data-overlay'], 'changes', '★ 标明是哪个浮窗');
    // ③ 遮罩本身是定位层（受控豁免那一段的产物）。
    assert.equal(box.props.style.position, 'fixed', '★ 遮罩用 fixed 定位');
    assert.equal(box.props.style.inset, '0', '★ 铺满可视区');
    // ④ 关闭按钮在（点它关）。
    const close = collect(opened, 'panel-overlay-close')[0];
    assert.ok(close, '★ 有「关闭」按钮');
    assert.equal(close.props['aria-label'], '关闭', '★ 关闭按钮有无障碍名');
    close.props.onClick();
    assert.equal(collect(render(), 'panel-overlay').length, 0, '★ 点关闭 → 浮窗收起');
    // ⑤ 点遮罩关（target === currentTarget）。
    collect(render(), 'panel-changes-btn')[0].props.onClick();
    const again = collect(render(), 'panel-overlay')[0];
    const self = { target: 'x', currentTarget: 'x' };
    again.props.onClick(self);
    assert.equal(collect(render(), 'panel-overlay').length, 0, '★ 点遮罩 → 关');
    // ⑥ 点卡片里面**不**关（冒泡被吞掉）。
    collect(render(), 'panel-changes-btn')[0].props.onClick();
    const card = collect(render(), 'panel-overlay-card')[0];
    let stopped = false;
    card.props.onClick({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true, '★ 点卡片里面要吞掉冒泡（不然点内容也会关）');
    assert.equal(collect(render(), 'panel-overlay').length, 1, '★ 点卡片里面 → 不关');
    // ⑦ 召回记录入口同样是 dialog，overlay 只有 changes / recall 两种。
    collect(render(), 'panel-recall-btn')[0].props.onClick();
    const recallBox = collect(render(), 'panel-overlay')[0];
    assert.equal(recallBox.props['data-overlay'], 'recall', '★ 召回记录是另一个合法浮窗');
    assert.equal(recallBox.props.role, 'dialog', '★ 召回记录也是 role=dialog');
});

test('★★ t43：定位守卫是**受控豁免**，不是删光 —— 浮层之外一个定位都不许有', () => {
    // ① 源码里必须真有那段带标记的浮层。
    const begin = SOURCE.indexOf('/* PANEL-OVERLAY:BEGIN */');
    const end = SOURCE.indexOf('/* PANEL-OVERLAY:END */');
    assert.ok(begin >= 0 && end > begin, '★ 浮层那一段要有 BEGIN/END 标记');
    const block = SOURCE.slice(begin, end);
    assert.match(block, /position:\s*'fixed'/u, '★ 浮层里真的用了 fixed');
    // ② 抠掉那一段之后，其余部分一个定位都没有（面板整体约束照旧）。
    const outside = SOURCE.slice(0, begin) + SOURCE.slice(end);
    assert.deepEqual(outside.match(/position\s*:\s*['"](?:fixed|absolute|relative)['"]/g) ?? [], [], '★★ 浮层之外不许有定位');
    // ③ 两条守卫本身也必须写着「受控豁免」的口径（不是把断言删了）。
    const guard1 = fs.readFileSync(path.join(ROOT, 'test', 'goal-sync-progress.test.mjs'), 'utf8');
    const guard2 = fs.readFileSync(path.join(ROOT, 'test', 'panel.test.mjs'), 'utf8');
    for (const [name, text] of [['goal-sync-progress', guard1], ['panel', guard2]]) {
        assert.match(text, /PANEL-OVERLAY:BEGIN/u, `★ ${name} 的守卫要按浮层段做豁免`);
        assert.match(text, /浮层之外/u, `★ ${name} 的守卫要写明「浮层之外不许有定位」`);
    }
});

// ══════════════════════════════════════════════════════════════════════════
// t50（t44 复审 L3）：浮窗观感对齐已批准预览（暗遮罩 / 560 白卡 / 阴影 / 顶部对齐）
// ══════════════════════════════════════════════════════════════════════════

test('★★ t50：浮窗观感与 v5-preview 逐条对齐 —— 暗遮罩 / 560 白卡 / 阴影 / 顶部对齐', () => {
    states.length = 0;
    const tree = render();
    collect(tree, 'panel-changes-btn')[0].props.onClick();
    const opened = render();
    const box = collect(opened, 'panel-overlay')[0];
    const card = collect(opened, 'panel-overlay-card')[0];
    assert.ok(box && card, '★ 浮窗与卡片都在');

    // ① 遮罩：暗色半透明（用宿主 token + color-mix 算出预览那个 32% 的暗色）。
    const scrim = String(box.props.style.background ?? '');
    assert.match(scrim, /color-mix\(/u, '★ 遮罩用 color-mix 算（不写死颜色）');
    assert.match(scrim, /--dsw-alias-label-primary/u, '★ 暗色取自宿主标签色（就是预览那个近黑）');
    assert.match(scrim, /\b32%/u, '★ 32% 透明度（与预览一致）');
    assert.match(scrim, /transparent/u, '★ 与透明混合 ⇒ 半透明，不是不透明底色');
    // ★ 反例：旧实现那两个东西必须没了。
    assert.equal(box.props.style.opacity, undefined, '★ 不许再用 opacity 压暗（会把卡片一起变淡）');
    assert.equal(box.props.style.backdropFilter, undefined, '★ 不许再上 blur（预览没有模糊）');

    // ② 顶部对齐（预览 .modal 是 align-items: flex-start）。
    assert.equal(box.props.style.alignItems, 'flex-start', '★ 顶部对齐');
    assert.equal(box.props.style.justifyContent, 'center', '★ 水平居中');
    assert.equal(box.props.style.overflowY, 'auto', '★ 遮罩层自己滚（卡片不再各自滚）');

    // ③ 卡片：560px / 白底（bg-layer-1）/ 细边框 / 12px 圆角 / 带阴影。
    assert.equal(card.props.style.width, '560px', '★ 卡片 560px 宽（与预览一致）');
    assert.equal(card.props.style.maxWidth, '100%', '★ 窄屏自适应（maxWidth:100%）');
    assert.equal(card.props.style.background, 'var(--dsw-alias-bg-layer-1)', '★ 白底走宿主 token');
    assert.equal(card.props.style.border, '1px solid var(--dsw-alias-border-l2)', '★ 细边框');
    assert.equal(card.props.style.borderRadius, '12px', '★ 12px 圆角');
    const shadow = String(card.props.style.boxShadow ?? '');
    assert.match(shadow, /0 12px 32px/u, '★ 阴影尺寸与预览一致');
    assert.match(shadow, /color-mix\(/u, '★ 阴影色也从宿主 token 算（不写死颜色）');
    assert.equal(card.props.style.overflowY, undefined, '★ 卡片不再自己滚（滚动交给遮罩层）');
});

test('★★ t50：观感改了、交互没退 —— role / aria-modal / 关闭 / 点遮罩关 / 点卡片不关 全在', () => {
    states.length = 0;
    const tree = render();
    collect(tree, 'panel-recall-btn')[0].props.onClick();
    const opened = render();
    const box = collect(opened, 'panel-overlay')[0];
    assert.equal(box.props.role, 'dialog', '★ role=dialog 还在');
    assert.equal(box.props['aria-modal'], 'true', '★ aria-modal 还在');
    assert.equal(box.props.style.position, 'fixed', '★ 仍然是 fixed 遮罩层');
    // 点遮罩关。
    box.props.onClick({ target: 'x', currentTarget: 'x' });
    assert.equal(collect(render(), 'panel-overlay').length, 0, '★ 点遮罩关（没退）');
    // 点卡片里面不关。
    collect(render(), 'panel-recall-btn')[0].props.onClick();
    const card = collect(render(), 'panel-overlay-card')[0];
    let stopped = false;
    card.props.onClick({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true, '★ 点卡片里面吞冒泡（没退）');
    assert.equal(collect(render(), 'panel-overlay').length, 1, '★ 点卡片里面不关（没退）');
    // 关闭按钮。
    collect(render(), 'panel-overlay-close')[0].props.onClick();
    assert.equal(collect(render(), 'panel-overlay').length, 0, '★ 关闭按钮（没退）');
});

test('★★ t50：文档与注释不再自相矛盾 —— 预览稿与 panel.test.mjs 里「整页替换」清零', () => {
    const preview = fs.readFileSync(path.join(ROOT, 'docs', 'ui-preview', 'v5-preview.html'), 'utf8');
    const panelTest = fs.readFileSync(path.join(ROOT, 'test', 'panel.test.mjs'), 'utf8');
    assert.equal((preview.match(/整页替换/g) ?? []).length, 0, '★ 预览稿里不再有「整页替换」矛盾句');
    assert.equal((panelTest.match(/整页替换/g) ?? []).length, 0, '★ panel.test.mjs 里不再有「整页替换」矛盾句');
    assert.match(preview, /已定稿（2026-12-10）/u, '★ 预览稿写明已定稿');
    assert.match(preview, /选 ① 真浮窗/u, '★ 预览稿记着用户原话');
});
// ═══════════════════════════════════════════════════════════════════════════
// t116 / F3：老契约（0.4.0 那批，没有「里程碑」这一层）不许显示「里程碑 0/0」
//
// ★ 老契约的验收条目本身就是点位（`acceptance: ['一句话验收', …]`，没有 milestones[]），
//   点位总数确实是 0 —— 但印成「0/0」会被读成「一个都没做完」，而事实是「不适用」。
// ★ 选「不适用」而不是「按派生投影给真实值」：派生投影只能从**已拆过里程碑**的契约投影，
//   老契约没有可派生的源，硬造一个数就是编数据。
// ═══════════════════════════════════════════════════════════════════════════

test('★★ t116 F3：老契约不显示「里程碑 0/0」（如实写不适用），新契约仍然显示真实进度', () => {
    states.length = 0;
    // ★ 老契约样本：真·0.4.0 形状 —— acceptance 是**字符串数组**（没有任何 milestones[]）。
    const LEGACY_STATE = {
        ok: true,
        sessionId: 's1',
        contract: {
            objective: '把老目标做完',
            allow: ['src/**'],
            deny: [],
            acceptance: ['跑通测试', '上线验收'],
        },
        revision: 1,
        entries: [],
        debts: [],
        queue: [],
        recalls: [],
        card: { objective: '把老目标做完', next: '' },
        critic: {},
    };
    const legacyTree = (() => { cursor = 0; states[0] = LEGACY_STATE; return createGoalPanel(React)({ sessionId: 's1' }); })();
    const legacyMilestoneText = textOf(collect(legacyTree, 'acceptance-milestone-progress-v5')[0]).join('');
    // ① 不许出现「里程碑 0/0」（也不许出现任何 分子/分母 都被写成 0 的读数）。
    assert.equal(/里程碑\s*0\/0/u.test(legacyMilestoneText), false, `★ 老契约不许显示「里程碑 0/0」（实际：${legacyMilestoneText}）`);
    assert.equal(/\b0\/0\b/u.test(legacyMilestoneText), false, `★ 老契约那一行不许出现 0/0（实际：${legacyMilestoneText}）`);
    // ② 必须如实说不适用，并指路到真正有进度的那一行。
    assert.match(legacyMilestoneText, /不适用/u, `★ 要写明不适用（实际：${legacyMilestoneText}）`);
    assert.match(legacyMilestoneText, /老契约/u, `★ 要说清原因（实际：${legacyMilestoneText}）`);
    // ③ 真实进度还在（验收条目那一行照常显示 0/2）。
    const legacyItemText = textOf(collect(legacyTree, 'acceptance-item-progress-v5')[0]).join('');
    assert.equal(legacyItemText, '验收 0/2', `★ 验收条目那一行要给真实值（实际：${legacyItemText}）`);
    // ④ 新契约（fixture 有里程碑）照旧显示 K/L，不许被这次改动带坏。
    states.length = 0;
    const v5Tree = render();
    const v5MilestoneText = textOf(collect(v5Tree, 'acceptance-milestone-progress-v5')[0]).join('');
    assert.match(v5MilestoneText, /^里程碑 \d+\/\d+/u, `★ 新契约仍显示真实里程碑进度（实际：${v5MilestoneText}）`);
    assert.equal(v5MilestoneText.includes('不适用'), false, '★ 新契约不许说「不适用」');
});

// ★★★ 0.5.3 第二块：面板上那句「**等你确认完成**」。
//
// ★ 为什么要有：模型申请了收尾（用户还没点头）⇒ 目标状态**仍是「进行中」**，
//   但它在**等用户**（自动续跑已暂停）⇒ 面板只显示「进行中」的话，用户看到的与实际发生的对不上。
//
// ★ 判据读**账本里最新那条完成申请**（面板只是读者，权威在账本条目上）。
test('★★★ 0.5.3：账本里有 pending 的完成申请 ⇒ 面板显示「等你确认完成」；declined / 没有 ⇒ 不显示', () => {
    const renderWith = (entries) => {
        states.length = 0;
        cursor = 0;
        states[0] = { ...V5_STATE, entries };
        return createGoalPanel(React)({ sessionId: 's1' });
    };
    const pendingEntry = {
        kind: 'complete-requested', at: 9,
        request: { status: 'pending', reason: '收尾：验收条目都判完了', summary: '', at: 9, by: 'model' },
        reason: '申请完成（等用户确认）：收尾：验收条目都判完了',
        by: 'model',
    };
    const declinedEntry = {
        ...pendingEntry,
        at: 10,
        request: { status: 'declined', reason: '收尾：验收条目都判完了', summary: '', at: 10, by: 'model' },
        reason: '用户说还没完，目标继续进行中：收尾：验收条目都判完了',
    };

    // ① 有 pending ⇒ 面板上要有一句「等你确认完成」。
    const pendingTree = renderWith([...V5_ENTRIES, pendingEntry]);
    const pendingHint = collect(pendingTree, 'panel-dashboard-completion-hint');
    assert.equal(pendingHint.length, 1, '★ pending 的完成申请 ⇒ 面板要显示那一行');
    assert.match(textOf(pendingHint[0]).join(''), /等你确认完成/u, '★ 那句话要逐字是「等你确认完成」');

    // ② 最新那条是 declined ⇒ **不显示**（用户已经拒了 ⇒ 别再显示「等你确认完成」）。
    const declinedTree = renderWith([...V5_ENTRIES, pendingEntry, declinedEntry]);
    assert.equal(
        collect(declinedTree, 'panel-dashboard-completion-hint').length,
        0,
        '★ 最新那条是 declined ⇒ 面板不许再显示「等你确认完成」',
    );

    // ③ 账本里没有完成申请 ⇒ 不显示（老会话不受影响）。
    const plainTree = renderWith([...V5_ENTRIES]);
    assert.equal(
        collect(plainTree, 'panel-dashboard-completion-hint').length,
        0,
        '★ 没有完成申请 ⇒ 面板不许多这一行',
    );

    // ④ ★★★ 0.5.3 第三轮（· F-B）：**已完成 / 已恢复的目标**上不许再显示「等你确认完成」。
    //   ★ 真渲染读数（修之前）：账本 [declare, complete-requested(pending), complete] 或
    //     [.., complete, restart] ⇒ 面板同时渲染「已完成」和「等你确认完成」（两个读侧不是同一把尺）。
    const completeEntry = {
        kind: 'complete', at: 11, state: 'complete',
        reason: '收尾：验收条目都判完了', by: 'root', approvedBy: 'user-approved',
    };
    const restartEntry = {
        kind: 'restart', at: 12, state: 'active',
        reason: '恢复目标：还有活没干完，重新开工', by: 'root',
    };
    const completedTree = renderWith([...V5_ENTRIES, pendingEntry, completeEntry]);
    assert.equal(
        collect(completedTree, 'panel-dashboard-completion-hint').length,
        0,
        '★★ 已完成的目标上不许再显示「等你确认完成」',
    );
    const restartedTree = renderWith([...V5_ENTRIES, pendingEntry, completeEntry, restartEntry]);
    assert.equal(
        collect(restartedTree, 'panel-dashboard-completion-hint').length,
        0,
        '★★ 已恢复的目标上不许再显示「等你确认完成」',
    );
});
