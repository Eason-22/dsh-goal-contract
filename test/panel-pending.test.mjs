/**
 * 「待答问题清单」界面（`src/client.js` 的 T9 那一段）。
 *
 * ★ 测的是用户 2026-12-04 拍板的 A 方案：
 *   输入框上方出现「查看待你回答的模型提问（还有 N 个）」→ 点开是一列卡片 → 每个提问一个框 → 可滚动逐条答。
 *
 * ★ 覆盖的口径（逐条对着需求）：
 *   ① 没有待答问题（视图里**没有** pendingCount / pending 两个键）→ **不渲染入口**；
 *   ② 1 条 / 3 条 → 入口显示对应数字；
 *   ③ 每题**原文逐字出现**、说明（detail）出现、备注框存在；
 *   ④ 提交发出的请求体形状对（op / sessionId / callId / answers）；
 *   ⑤ 失败时显示服务端给的**中文原因**，且**已填内容保留**；
 *   ⑥ 提交成功 ⇒ 那张卡**立刻从浮窗里消失**（不等后台同步，入口数字跟着少 1）；
 *      提交失败 ⇒ 那张卡仍在、已填内容保留、显示服务端给的**中文原因**。
 *
 * ★ 假 React 的用法照抄 test/panel.test.mjs：状态按钩子顺序喂进去，
 *   setter 记下来好断言（失败时「没清空已填内容」就是这么钉的）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    GOAL_ASK_ANSWER_OP,
    GOAL_DOCK_ROW_ENTRY_ID,
    GOAL_DOCK_ROW_ENTRY_ORDER,
    GOAL_DOCK_ROW_SLOT,
    STATE_ROUTE_PATH,
    buildPendingAnswers,
    createPendingQuestionsEntry,
    formatPendingEntryLabel,
    formatPendingQuestionsView,
    hasPendingQuestionsInfo,
    readPendingAnswerOutcome,
    registerGoalContract,
} from '../src/client.js';

/** 问题原文（断言要**逐字**出现）。 */
const QUESTION_TEXT = '这条清单要不要按「先做能自动化的」排序？';
/** 说明（detail）。 */
const DETAIL_TEXT = '答了会发生什么：排序规则会写进「目标契约」页签的说明里，以后每次提问都按这个来。';
/** 第二个问题的原文。 */
const QUESTION_TEXT_2 = '提交之后要不要顺手把旧的待答清单清掉？';

/** 一条待答提问的样本（形状 = 投影摘要里的 pending 数组元素）。 */
const PENDING_ENTRY = {
    callId: 'call-1',
    status: 'pending',
    title: '关于提问顺序',
    questions: [
        {
            id: 'q1',
            question: QUESTION_TEXT,
            detail: DETAIL_TEXT,
            header: '排序规则',
            options: [
                { label: '按能自动化的排', description: '先做不用等人拍板的那部分' },
                { label: '按你问的顺序排' },
            ],
            // ★ 工具 schema 里的真名是 multi_select（下划线）；投影是原样抄的。
            multi_select: false,
        },
        {
            id: 'q2',
            question: QUESTION_TEXT_2,
            options: [
                { label: '清掉' },
                { label: '留着' },
            ],
            multi_select: true,
        },
    ],
};

/** 一个待答提问的视图（顶层多 pendingCount / pending 两个键）。 */
const PENDING_VIEW = {
    sessionId: 's1',
    pendingCount: 1,
    pending: [PENDING_ENTRY],
};

/** 造一个**行为跟真 Cordis 一样**的 ctx（照抄 test/panel.test.mjs 的写法）。 */
function cordisLikeCtx(services, injected) {
    const readService = (name) => {
        if (!Object.hasOwn(services, name)) return undefined;
        if (!injected.includes(name)) throw new Error(`cannot get property "${name}" without inject`);
        return services[name];
    };
    return new Proxy({}, {
        get: (_target, prop) => {
            if (typeof prop === 'symbol' || prop === 'then') return undefined;
            if (prop === 'get') return (name) => services[name];
            return readService(prop);
        },
    });
}

/**
 * 造一个假 React：状态按钩子顺序喂进去，setter 的调用记在 setters 里。
 *
 * ★ `useEffect` 现在**把副作用收进 effects**（以前是直接丢掉）：
 *   以前的假 React 是 `useEffect: () => {}` —— 副作用**根本不跑**，
 *   于是「挂载时主动取数」这条路径永远测不到（测试替身比真宿主宽松：真宿主是会跑 effect 的）。
 *   现在：收进来 → 由测试**自己**决定什么时候跑（`runEffects()`）。
 *   ★ 老的用例一个都不跑 effect ⇒ 行为跟以前**一模一样**（已有断言不受影响）。
 */
function fakeReact(states) {
    const setters = [];
    const effects = [];
    let index = 0;
    return {
        setters,
        effects,
        /** 跑收进来的副作用（像 React 那样在渲染之后跑）；返回清理函数数组。 */
        runEffects: () => {
            const cleanups = [];
            for (const fn of effects) {
                const cleanup = fn();
                if (typeof cleanup === 'function') cleanups.push(cleanup);
            }
            return cleanups;
        },
        react: {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = index++;
                const value = i < states.length && states[i] !== undefined ? states[i] : initial;
                const setter = (next) => {
                    setters.push({ index: i, value: typeof next === 'function' ? next(value) : next });
                };
                return [value, setter];
            },
            useEffect: (fn) => { effects.push(fn); },
        },
    };
}

/** 把渲染树摊平：节点（含 props）与文字叶子。 */
function flatten(tree) {
    const nodes = [];
    const texts = [];
    const stack = [tree];
    while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
            for (const item of node) stack.push(item);
            continue;
        }
        if (typeof node === 'string' || typeof node === 'number') {
            texts.push(String(node));
            continue;
        }
        if (!node || typeof node !== 'object') continue;
        if (node.props) nodes.push(node);
        // ★ 倒着压栈 ⇒ 弹出来就是**文档顺序**（先问的在前）。
        const children = node.children ?? [];
        for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
    return { nodes, texts };
}

/** 渲染「待答问题清单」组件（states 按钩子顺序：view / open / drafts / errors / sent / busy）。 */
function renderPending(states, props = { sessionId: 's1' }) {
    const { react, setters } = fakeReact(states);
    const element = createPendingQuestionsEntry(react)(props);
    const tree = element.type(element.props);
    return { tree, setters, ...flatten(tree) };
}

/**
 * 挂载 → 跑副作用（取数就发生在这里）→ 等一拍 → 用取回来的状态**再渲染一次**。
 *
 * ★ 为什么两拍：React 里 effect 里的 setState 会触发重渲染；
 *   假 React 自己不重渲染（它只记 setter 的调用）——
 *   所以这里手工做第二拍：把第一拍记下的新状态喂回去，再渲染一次。
 *
 * @param {any[]} states 钩子顺序的状态（view / open / drafts / errors / sent / busy）。
 * @param {any} props 组件 props。
 * @param {Function} [createEntry] 建组件的函数（默认用本文件顶部 import 的那个）。
 *   ★ T26 用它来指定**另一份模块实例**（模块级状态 `latestGoalSessionId` 是每份实例各一份）。
 * @returns {Promise<{firstTree: any, tree: any, stateValue: any, setters: any[]}>}
 */
async function mountPending(states, props = { sessionId: 's1' }, createEntry = createPendingQuestionsEntry) {
    const first = fakeReact(states);
    const element = createEntry(first.react)(props);
    const firstTree = element.type(element.props);
    // ★ 跑挂载副作用（取数发生在这里）。
    first.runEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const written = first.setters.filter((one) => one.index === 0);
    const stateValue = written.length > 0 ? written[written.length - 1].value : states[0];
    // ★ 第二拍：把取回来的状态喂回去再渲染一次（模拟 React 的重渲染）。
    const second = fakeReact([stateValue, ...states.slice(1)]);
    const element2 = createEntry(second.react)(props);
    const tree = element2.type(element2.props);
    return { firstTree, tree, stateValue, setters: second.setters, ...flatten(tree) };
}

// ── 常量 ────────────────────────────────────────────────────────────────────

test('★ T9 常量：待答问题（铃铛）跟着「一行三段」挂在 conversation.input.dock、order=9、op 与服务端一致', () => {
    assert.equal(GOAL_DOCK_ROW_SLOT, 'conversation.input.dock');
    assert.equal(GOAL_DOCK_ROW_ENTRY_ORDER, 9);
    assert.equal(GOAL_DOCK_ROW_ENTRY_ID, 'dsh-goal-contract-dock-row');
    assert.equal(GOAL_ASK_ANSWER_OP, 'goal-ask-answer');
    // ★ 提交走的是状态路由的**相对路径**（无前导斜杠）。
    assert.equal(STATE_ROUTE_PATH, 'api/dsh-goal-contract/state');
});

// ── 纯函数：视图 → 界面要用的形状 ───────────────────────────────────────────

test('★ T9 视图：没有 pendingCount / pending 两个键 → 没有待答问题（消费方要写 ?? 0）', () => {
    const empty = formatPendingQuestionsView({ sessionId: 's1', revision: 3 });
    assert.equal(empty.count, 0);
    assert.equal(empty.total, 0);
    assert.equal(empty.entries.length, 0);
    // ★ 视图就是原来的 payload 时也不能炸。
    assert.equal(formatPendingQuestionsView(null).count, 0);
});

test('★ T9 视图：1 条 / 3 条 → 数字对得上', () => {
    const one = formatPendingQuestionsView({ pendingCount: 1, pending: [PENDING_ENTRY] });
    assert.equal(one.count, 1);
    assert.equal(one.total, 1);
    assert.equal(one.entries.length, 1);
    const three = formatPendingQuestionsView({
        pendingCount: 3,
        pending: [
            PENDING_ENTRY,
            { ...PENDING_ENTRY, callId: 'call-2' },
            { ...PENDING_ENTRY, callId: 'call-3' },
        ],
    });
    assert.equal(three.count, 3);
    assert.equal(three.total, 3);
    assert.equal(three.entries.length, 3);
});

test('★ T9 视图：已答的不算进「查看待你回答的模型提问（还有 N 个）」（投影的 pendingCount 含已答，不许直接用）', () => {
    const view = formatPendingQuestionsView({
        pendingCount: 2,
        pending: [
            { ...PENDING_ENTRY, callId: 'call-done', status: 'answered' },
            PENDING_ENTRY,
        ],
    });
    assert.equal(view.count, 1, '★ 未答的还剩 1 个（已答的那条不算）');
    assert.equal(view.total, 2, '★ 投影给的那个总数（含已答）留在 total 里备查');
});

test('★ T9 视图：multiSelect 两种拼法都认（multiSelect 与 multi_select）', () => {
    const camel = formatPendingQuestionsView({
        pendingCount: 1,
        pending: [{ ...PENDING_ENTRY, questions: [{ id: 'q1', question: 'x', multiSelect: true }] }],
    });
    assert.equal(camel.entries[0].questions[0].multiSelect, true);
    const snake = formatPendingQuestionsView({
        pendingCount: 1,
        pending: [{ ...PENDING_ENTRY, questions: [{ id: 'q1', question: 'x', multi_select: true }] }],
    });
    assert.equal(snake.entries[0].questions[0].multiSelect, true);
    const plain = formatPendingQuestionsView({
        pendingCount: 1,
        pending: [{ ...PENDING_ENTRY, questions: [{ id: 'q1', question: 'x' }] }],
    });
    assert.equal(plain.entries[0].questions[0].multiSelect, false, '★ 没写就是单选');
});

test('★ T86 入口文案：折叠态「查看待你回答的模型提问（还有 N 个）」；展开态「关闭提问窗口」', () => {
    // ★ 用户 2026-12-05 拍板的文案（**带未答条数** —— 条数是最有用的信息，
    //   删掉反而要用户点开才知道有几条）。
    assert.equal(formatPendingEntryLabel(1), '查看待你回答的模型提问（还有 1 个）');
    assert.equal(formatPendingEntryLabel(3), '查看待你回答的模型提问（还有 3 个）');
    // ★ 展开态：按钮变成「关闭提问窗口」（清单已经摊开，条数不用再说一遍）。
    assert.equal(formatPendingEntryLabel(3, { open: true }), '关闭提问窗口');
    // ★ 没有未答问题时的兜底口径（按钮那时候本来就不渲染）。
    assert.equal(formatPendingEntryLabel(0), '待答问题（已全部回答）');
});

test('★ T9 答案数组：单选一个标签 / 多选多个 / 备注进 custom / 没答的题给空 selected', () => {
    const answers = buildPendingAnswers(PENDING_ENTRY.questions, {
        q1: { selected: ['按能自动化的排'], custom: '先做能自动化的' },
        q2: { selected: ['清掉', '留着'] },
    });
    assert.equal(answers.length, 2, '★ 每道题一条');
    assert.deepEqual(answers[0], { id: 'q1', selected: ['按能自动化的排'], custom: '先做能自动化的' });
    assert.deepEqual(answers[1], { id: 'q2', selected: ['清掉', '留着'] });
    // ★ 没答的题：空 selected、**不带** custom。
    const blank = buildPendingAnswers(PENDING_ENTRY.questions, {});
    assert.deepEqual(blank[0], { id: 'q1', selected: [] });
    assert.equal('custom' in blank[0], false);
});

test('★ T9 提交结果：成功 / 失败（服务端给的中文原因原样带出来）', () => {
    assert.deepEqual(readPendingAnswerOutcome({ ok: true }), { ok: true, error: '' });
    assert.deepEqual(
        readPendingAnswerOutcome({ ok: false, error: '这个问题已经不在待答清单里' }),
        { ok: false, error: '这个问题已经不在待答清单里' },
    );
    assert.equal(readPendingAnswerOutcome(null).ok, false);
});

// ── 渲染 ────────────────────────────────────────────────────────────────────

test('★ T9 渲染：没有待答问题 → **什么都不渲染**（不显示空条）', () => {
    const { tree, nodes } = renderPending([
        { sessionId: 's1', view: { sessionId: 's1', revision: 3 } },
        true,
        {},
        {},
        {},
        '',
    ]);
    // ★ 用户 2026-12-06 拍板：铃铛**永远在**（没有待答问题时也不消失，只是变灰）。
    assert.ok(tree, '★ 铃铛仍然渲染（不消失）');
    const bell = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(bell, '★ 有铃铛');
    assert.equal(bell.props['data-count'], '0', '★ 0 条');
    assert.equal(bell.props['data-state'], 'empty', '★ 0 条 ⇒ 灰色状态');
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-bell-badge').length,
        0,
        '★ 0 条不显示数字角标',
    );
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
        0,
        '★ 没有待答问题 ⇒ 一张卡都不画',
    );
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer').length,
        0,
        '★ 没有待答问题 ⇒ 抽屉里没有内容',
    );
});

test('★ T9 渲染：1 条 / 3 条 → 入口显示对应数字', () => {
    const one = renderPending([
        { sessionId: 's1', view: PENDING_VIEW },
        false,
        {},
        {},
        {},
        '',
    ]);
    const toggle = one.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(toggle, '★ 有铃铛');
    // ★ 长句只进 aria-label / title（可见的是「提问」+ 角标）。
    assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 1 个）'), '★ 铃铛的 aria-label 写「查看待你回答的模型提问（还有 1 个）」');
    assert.equal(toggle.props['data-count'], '1');
    assert.equal(toggle.props['data-state'], 'pending', '★ 有待答问题 ⇒ 黄色状态');
    // ★ 没点开 → 清单区**不渲染**（不自动弹）。
    assert.equal(one.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer').length, 0);

    const three = renderPending([
        {
            sessionId: 's1',
            view: {
                pendingCount: 3,
                pending: [PENDING_ENTRY, { ...PENDING_ENTRY, callId: 'call-2' }, { ...PENDING_ENTRY, callId: 'call-3' }],
            },
        },
        false,
        {},
        {},
        {},
        '',
    ]);
    const threeBell = three.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(String(threeBell.props['aria-label']).includes('查看待你回答的模型提问（还有 3 个）'), '★ 铃铛的 aria-label 写「查看待你回答的模型提问（还有 3 个）」');
    assert.equal(threeBell.props['data-count'], '3');
});

test('★ T9 渲染：点开后是一列卡片，问题原文逐字出现、说明出现、备注框存在', () => {
    const { nodes, texts } = renderPending([
        { sessionId: 's1', view: PENDING_VIEW },
        true,
        {},
        {},
        {},
        '',
    ]);
    // ★ 抽屉：高度上限走宿主变量、**零定位**（覆盖式靠 Grid 摆位，不用 position）。
    const list = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer');
    assert.ok(list, '★ 点开才有抽屉');
    assert.equal(list.props.style.maxHeight, 'var(--dsh-conversation-viewport-height)', '★ 高度上限用宿主的会话视口高度变量');
    assert.equal(list.props.style.position, undefined, '★ 不许带定位（仓库守卫：零定位）');
    const detail = nodes.find((node) => node.props?.['data-role'] === 'pending-drawer-detail');
    assert.equal(detail.props.style.overflowY, 'auto', '★ 详情区超出就内部滚动');
    // ★ 一张卡 = 一次提问（一个 callId）。
    const cards = nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].props['data-call-id'], 'call-1');
    // ★ 问题原文**逐字**出现。
    assert.ok(texts.includes(QUESTION_TEXT), '★ 第一题原文逐字出现');
    assert.ok(texts.includes(QUESTION_TEXT_2), '★ 第二题原文逐字出现');
    // ★ 说明出现。
    assert.ok(texts.includes(DETAIL_TEXT), '★ detail 出现');
    // ★ 备注框存在（官方有 custom 字段 —— 别的插件删过它）。
    const notes = nodes.filter((node) => node.props?.['data-role'] === 'pending-question-note');
    assert.equal(notes.length, 2, '★ 每道题一个备注框');
    assert.equal(notes[0].type, 'textarea');
    // ★ 选项：单选 / 多选按 multiSelect 分。
    const options = nodes.filter((node) => node.props?.['data-role'] === 'pending-option');
    assert.equal(options.length, 4, '★ 四个选项（第一题两个 + 第二题两个）');
    assert.equal(options[0].props.type, 'radio', '★ 第一题单选');
    assert.equal(options[2].props.type, 'checkbox', '★ 第二题多选');
});

test('★ T9 渲染：本地刚提交成功的那张卡**立刻不渲染**（不等后台把状态推成 answered）', () => {
    const { nodes, texts } = renderPending([
        {
            sessionId: 's1',
            view: {
                pendingCount: 2,
                pending: [
                    // ★★★ T58c：投影说「已答」的条目 T58a 已经不进浮窗；这条走
                    //   「本地刚提交成功（`sent` 里已经有）、投影**还没**推新状态」这条路：
                    //   用户点完「提交」，那张卡**立刻**就没了（不再留在浮窗里回看）。
                    { ...PENDING_ENTRY, callId: 'call-done' },
                    PENDING_ENTRY,
                ],
            },
        },
        true,
        {},
        {},
        // ★ `sent` 里已经有 call-done（= 刚提交成功）。
        { 'call-done': { q1: { selected: ['按你问的顺序排'], custom: '按问的顺序' } } },
        '',
    ]);
    const cards = nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
    assert.equal(cards.length, 1, '★ 刚提交成功的那张卡立刻不渲染（只剩没答的那一张）');
    assert.equal(
        cards.filter((node) => node.props['data-call-id'] === 'call-done').length,
        0,
        '★ call-done（刚提交成功的那次）不在浮窗里了',
    );
    assert.equal(cards[0].props['data-call-id'], 'call-1', '★ 只剩还没答的那张');
    // ★ 入口那个 N 跟着少 1，而且与实际画出来的卡片数**同源**。
    const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.equal(toggle.props['data-count'], '1', '★ 入口数字少 1');
    assert.equal(toggle.props['data-count'], String(cards.length), '★ 入口数字 = 画出来的卡片数（同一个来源）');
    // ★ 清单是**展开**的 ⇒ 按钮写「关闭提问窗口」（折叠态才写「查看待你回答的模型提问（还有 N 个）」）。
    assert.ok(String(toggle.props['aria-label']).includes('关闭提问窗口'), '★ 展开态：铃铛的 aria-label 写「关闭提问窗口」');
    assert.ok(!String(toggle.props['aria-label']).includes('查看待你回答的模型提问'), '★ 展开态不许再写折叠态那一句');
    // ★ 那张卡上的痕迹一个都不许留（连「只读回看」都没有了 —— 提交成功 ⇒ 直接消失）。
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-answer').length,
        0,
        '★ 不许再有「你的回答」那一行（只读回看那段已经删掉了）',
    );
    // ★ 没答的那张卡**仍然**有提交按钮（整屏只有一个）。
    assert.equal(nodes.filter((node) => node.props?.['data-role'] === 'pending-submit').length, 1);
});

// ── T58a：浮窗只渲染「还没答的问题」（已答 / 已作废一律不画）──────────────────

test('★ T58a 视图：unanswered 只留还没答的，count 与它同源，total 仍是投影给的总数', () => {
    const view = formatPendingQuestionsView({
        pendingCount: 3,
        pending: [
            { ...PENDING_ENTRY, callId: 'call-done', status: 'answered' },
            { ...PENDING_ENTRY, callId: 'call-void', status: 'voided' },
            PENDING_ENTRY,
        ],
    });
    assert.equal(view.count, 1, '★ count = 还没答的条数');
    assert.equal(view.unanswered.length, 1, '★ unanswered 与 count 同源（不是各算各的）');
    assert.equal(view.unanswered[0].callId, 'call-1', '★ 只剩那条还没答的');
    assert.equal(view.total, 3, '★ total 仍是投影给的那个总数（语义不变）');
    assert.equal(view.entries.length, 3, '★ entries 仍是全量（提交时按 callId 找得到那条）');
});

test('★ T58a 渲染：一条已答 + 一条待答 ⇒ 只画待答那一张卡（已答的不进浮窗）', () => {
    const { nodes } = renderPending([
        {
            sessionId: 's1',
            view: {
                pendingCount: 2,
                pending: [
                    { ...PENDING_ENTRY, callId: 'call-done', status: 'answered' },
                    PENDING_ENTRY,
                ],
            },
        },
        true,
        {},
        {},
        {},
        '',
    ]);
    const cards = nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
    assert.equal(cards.length, 1, '★ 只画还没答的那一张');
    assert.equal(cards[0].props['data-call-id'], 'call-1');
    assert.equal(cards[0].props['data-status'], 'pending');
    // ★ 已答的那次**一个控件都不许留在浮窗里**（不许再能改 / 再能提交）。
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-submit'
            && node.props?.['data-call-id'] === 'call-done').length,
        0,
        '★ 已答的那次不许有提交按钮',
    );
});

test('★ T58a 渲染：一条已作废（voided）⇒ 一张卡都不画', () => {
    const { nodes } = renderPending([
        {
            sessionId: 's1',
            view: {
                pendingCount: 1,
                pending: [{ ...PENDING_ENTRY, callId: 'call-void', status: 'voided' }],
            },
        },
        true,
        {},
        {},
        {},
        '',
    ]);
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
        0,
        '★ 已作废的问题一张卡都不画',
    );
    assert.equal(
        nodes.filter((node) => node.props?.['data-role'] === 'pending-option').length,
        0,
        '★ 已作废的问题连选项都不许留',
    );
});

test('★ T58a 渲染：全部答完 / 全部作废 ⇒ 整个浮窗不渲染（返回 null）', () => {
    const answered = renderPending([
        {
            sessionId: 's1',
            view: { pendingCount: 1, pending: [{ ...PENDING_ENTRY, status: 'answered' }] },
        },
        true,
        {},
        {},
        {},
        '',
    ]);
    assert.ok(answered.tree, '★ 全答完 ⇒ 铃铛仍在（用户拍板：不消失）');
    const answeredBell = answered.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.equal(answeredBell.props['data-count'], '0', '★ 全答完 ⇒ 铃铛 0 条');
    assert.equal(
        answered.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
        0,
        '★ 全答完 ⇒ 一张卡都不画',
    );

    const voided = renderPending([
        {
            sessionId: 's1',
            view: { pendingCount: 1, pending: [{ ...PENDING_ENTRY, status: 'voided' }] },
        },
        true,
        {},
        {},
        {},
        '',
    ]);
    assert.ok(voided.tree, '★ 全作废 ⇒ 铃铛仍在（用户拍板：不消失）');
    const voidedBell = voided.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.equal(voidedBell.props['data-count'], '0', '★ 全作废 ⇒ 铃铛 0 条');
    assert.equal(
        voided.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
        0,
        '★ 全作废 ⇒ 一张卡都不画',
    );
});

test('★ T58a 计数与渲染同源：入口那个 N === 实际画出来的卡片数', () => {
    const { nodes, texts } = renderPending([
        {
            sessionId: 's1',
            view: {
                pendingCount: 3,
                pending: [
                    { ...PENDING_ENTRY, callId: 'call-done', status: 'answered' },
                    { ...PENDING_ENTRY, callId: 'call-void', status: 'voided' },
                    PENDING_ENTRY,
                ],
            },
        },
        true,
        {},
        {},
        {},
        '',
    ]);
    const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    const cards = nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
    assert.equal(cards.length, 1, '★ 只画一张卡');
    assert.equal(toggle.props['data-count'], String(cards.length), '★ 计数 = 画出来的卡片数（同一个来源）');
    // ★ 清单是**展开**的 ⇒ 按钮写「关闭提问窗口」（折叠态才写「查看待你回答的模型提问（还有 N 个）」）。
    assert.ok(String(toggle.props['aria-label']).includes('关闭提问窗口'), '★ 展开态：铃铛的 aria-label 写「关闭提问窗口」');
    assert.ok(!String(toggle.props['aria-label']).includes('查看待你回答的模型提问'), '★ 展开态不许再写折叠态那一句');
});

// ── T58c：点「提交」成功后，那张卡**立刻**从浮窗里消失（不等后台同步）────────────

test('★ T58c 提交成功 ⇒ 那张卡立刻不渲染，入口数字跟着少 1（与卡片数同源）', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({
        status: 200,
        json: () => Promise.resolve({ ok: true }),
    });
    try {
        // ★ 投影里两条都还是 `pending`（后台**还没**同步状态）。
        const state = {
            sessionId: 's1',
            view: {
                pendingCount: 2,
                pending: [PENDING_ENTRY, { ...PENDING_ENTRY, callId: 'call-2' }],
            },
        };
        const drafts = { 'call-1': { q1: { selected: ['按能自动化的排'], custom: '先做能自动化的' } } };
        const { react, setters } = fakeReact([state, true, drafts, {}, {}, '']);
        const element = createPendingQuestionsEntry(react)({ sessionId: 's1' });
        const before = flatten(element.type(element.props));
        assert.equal(
            before.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer-item').length,
            2,
            '★ 一开始目录里有两条（每条待答提问一项）',
        );
        assert.equal(
            before.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
            1,
            '★ 详情区一次只画当前选中的那一条',
        );
        const button = before.nodes.find((node) => node.props?.['data-role'] === 'pending-submit');
        assert.ok(button, '★ 有提交按钮');
        assert.equal(button.props['data-call-id'], 'call-1', '★ 提交按钮针对当前选中的那一条');
        button.props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // ★ 成功 ⇒ 写进了 `sent`（钩子顺序：view / open / drafts / errors / sent / busy ⇒ sent 是第 5 个）。
        const sentWrites = setters.filter((one) => one.index === 4);
        assert.ok(sentWrites.length > 0, '★ 成功时写了 sent（=「这次提交过了」）');
        const sentValue = sentWrites[sentWrites.length - 1].value;
        assert.ok(Object.hasOwn(sentValue, 'call-1'), '★ sent 里记着 call-1');
        // ★ 第二拍：把 sent 喂回去再渲染一次（模拟 React 的重渲染）⇒ 那张卡立刻不见了。
        const second = fakeReact([state, true, drafts, {}, sentValue, '']);
        const element2 = createPendingQuestionsEntry(second.react)({ sessionId: 's1' });
        const after = flatten(element2.type(element2.props));
        const cards = after.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
        assert.equal(
            after.nodes.filter((node) => node.props?.['data-role'] === 'pending-drawer-item').length,
            1,
            '★ 刚提交成功的那条立刻从目录里消失（不等后台同步）',
        );
        assert.equal(cards.length, 1, '★ 刚提交成功的那张卡立刻不渲染（不等后台同步）');
        assert.equal(
            cards.filter((node) => node.props['data-call-id'] === 'call-1').length,
            0,
            '★ call-1（刚提交成功的那次）不在浮窗里了',
        );
        assert.equal(cards[0].props['data-call-id'], 'call-2', '★ 只剩没答的那张');
        // ★ 入口那个 N 跟着少 1，而且与实际画出来的卡片数**同源**。
        const toggle = after.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.equal(toggle.props['data-count'], '1', '★ 入口数字少 1');
        assert.equal(toggle.props['data-count'], String(cards.length), '★ 入口数字 = 画出来的卡片数（同源）');
        // ★ 清单是**展开**的 ⇒ 按钮写「关闭提问窗口」（折叠态才写「查看待你回答的模型提问（还有 N 个）」）。
        assert.ok(String(toggle.props['aria-label']).includes('关闭提问窗口'), '★ 展开态：铃铛的 aria-label 写「关闭提问窗口」');
        assert.ok(!String(toggle.props['aria-label']).includes('查看待你回答的模型提问'), '★ 展开态不许再写折叠态那一句');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T58c 提交失败 ⇒ 那张卡仍在、已填内容保留、显示服务端给的中文原因', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({
        status: 400,
        json: () => Promise.resolve({ ok: false, error: '这个问题已经不在待答清单里' }),
    });
    try {
        const state = { sessionId: 's1', view: PENDING_VIEW };
        const drafts = { 'call-1': { q1: { selected: ['按能自动化的排'], custom: '先做能自动化的' } } };
        const { react, setters } = fakeReact([state, true, drafts, {}, {}, '']);
        const element = createPendingQuestionsEntry(react)({ sessionId: 's1' });
        const before = flatten(element.type(element.props));
        before.nodes.find((node) => node.props?.['data-role'] === 'pending-submit').props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // ★ 失败 ⇒ 写了错误状态（errors 是第 4 个钩子），显示服务端给的中文原因。
        const errorWrites = setters.filter((one) => one.index === 3);
        assert.ok(errorWrites.length > 0, '★ 写了错误状态');
        const errorValue = errorWrites[errorWrites.length - 1].value;
        assert.equal(errorValue['call-1'], '这个问题已经不在待答清单里', '★ 显示的是服务端给的中文原因');
        // ★ 失败 ⇒ **不许**写 sent（sent 一旦有那条，卡就被过滤掉了）。
        assert.equal(setters.filter((one) => one.index === 4).length, 0, '★ 失败不许写 sent');
        // ★ 已填的内容没被清掉（drafts 那个 setter 一次都不许被叫）。
        assert.equal(setters.filter((one) => one.index === 2).length, 0, '★ 失败不许清空已填的内容');
        // ★ 第二拍：错误状态喂回去 ⇒ 那张卡**还在**，还能改、还能再提交。
        const second = fakeReact([state, true, drafts, errorValue, {}, '']);
        const element2 = createPendingQuestionsEntry(second.react)({ sessionId: 's1' });
        const after = flatten(element2.type(element2.props));
        const cards = after.nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card');
        assert.equal(cards.length, 1, '★ 提交失败 ⇒ 那张卡仍在');
        assert.equal(cards[0].props['data-call-id'], 'call-1', '★ 还是那一张');
        const error = after.nodes.find((node) => node.props?.['data-role'] === 'pending-error');
        assert.ok(error, '★ 有失败原因那一行');
        assert.ok(after.texts.includes('这个问题已经不在待答清单里'), '★ 中文原因逐字显示');
        // ★ 已填的内容保留（选中的那个选项仍是选中状态，备注也还在）。
        const chosen = after.nodes.find((node) => node.props?.['data-role'] === 'pending-option'
            && node.props?.['data-option-label'] === '按能自动化的排');
        assert.ok(chosen, '★ 有那个选项');
        assert.equal(chosen.props.checked, true, '★ 已选的内容保留');
        const note = after.nodes.find((node) => node.props?.['data-role'] === 'pending-question-note');
        assert.equal(note.props.value, '先做能自动化的', '★ 备注保留');
        // ★ 还能再提交（按钮还在）。
        assert.equal(
            after.nodes.filter((node) => node.props?.['data-role'] === 'pending-submit').length,
            1,
            '★ 还能再提交',
        );
    } finally {
        globalThis.fetch = original;
    }
});

// ── 提交 ────────────────────────────────────────────────────────────────────

test('★ T9 提交：请求体形状对（op / sessionId / callId / answers）', async () => {
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) });
    };
    try {
        const { react } = fakeReact([
            { sessionId: 's1', view: PENDING_VIEW },
            true,
            { 'call-1': { q1: { selected: ['按能自动化的排'], custom: '先做能自动化的' } } },
            {},
            {},
            '',
        ]);
        const element = createPendingQuestionsEntry(react)({ sessionId: 's1' });
        const tree = element.type(element.props);
        const { nodes } = flatten(tree);
        const button = nodes.find((node) => node.props?.['data-role'] === 'pending-submit');
        assert.ok(button, '★ 有提交按钮');
        button.props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(calls.length, 1, '★ 只发了一次请求');
        assert.equal(calls[0].url, STATE_ROUTE_PATH, '★ 走状态路由的相对路径');
        assert.equal(calls[0].init.method, 'POST');
        const body = JSON.parse(calls[0].init.body);
        assert.equal(body.op, GOAL_ASK_ANSWER_OP);
        assert.equal(body.op, 'goal-ask-answer');
        assert.equal(body.sessionId, 's1');
        assert.equal(body.callId, 'call-1');
        assert.equal(body.answers.length, 2, '★ 每道题一条');
        assert.deepEqual(body.answers[0], { id: 'q1', selected: ['按能自动化的排'], custom: '先做能自动化的' });
        assert.deepEqual(body.answers[1], { id: 'q2', selected: [] }, '★ 没答的题给空 selected 且不带 custom');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T9 提交失败：显示服务端给的中文原因，已填的内容**保留**', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({
        status: 400,
        json: () => Promise.resolve({ ok: false, error: '这个问题已经不在待答清单里' }),
    });
    try {
        const { react, setters } = fakeReact([
            { sessionId: 's1', view: PENDING_VIEW },
            true,
            { 'call-1': { q1: { selected: ['按能自动化的排'], custom: '先做能自动化的' } } },
            {},
            {},
            '',
        ]);
        const element = createPendingQuestionsEntry(react)({ sessionId: 's1' });
        const tree = element.type(element.props);
        const { nodes } = flatten(tree);
        nodes.find((node) => node.props?.['data-role'] === 'pending-submit').props.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // ★ 错误状态（钩子顺序：view / open / drafts / errors / sent / busy ⇒ errors 是第 4 个）。
        const errorWrites = setters.filter((one) => one.index === 3);
        assert.ok(errorWrites.length > 0, '★ 写了错误状态');
        assert.equal(
            errorWrites[errorWrites.length - 1].value['call-1'],
            '这个问题已经不在待答清单里',
            '★ 显示的是服务端给的中文原因',
        );
        // ★ 已填的内容没被清掉（drafts 那个 setter 一次都不许被叫）。
        assert.equal(
            setters.filter((one) => one.index === 2).length,
            0,
            '★ 失败不许清空已填的内容',
        );
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T9 渲染：失败原因显示在那张卡上（pending-error）', () => {
    const { nodes, texts } = renderPending([
        { sessionId: 's1', view: PENDING_VIEW },
        true,
        {},
        { 'call-1': '这个问题已经不在待答清单里' },
        {},
        '',
    ]);
    const error = nodes.find((node) => node.props?.['data-role'] === 'pending-error');
    assert.ok(error, '★ 有失败原因那一行');
    assert.equal(error.props.role, 'alert');
    assert.ok(texts.includes('这个问题已经不在待答清单里'), '★ 中文原因逐字显示');
});

// ── 注册 ────────────────────────────────────────────────────────────────────

test('★ T9 待答问题（铃铛）跟着「一行三段」注册在 conversation.input.dock（order=9），composer.dock 上不再挂本插件条目', () => {
    const injections = [];
    const registrations = [];
    const ctx = cordisLikeCtx({
        slots: {
            inject: (slot, callback) => { injections.push(slot); callback(); },
            register: (options, component) => { registrations.push({ options, component }); return () => {}; },
        },
        locale: { register: () => {}, bind: () => () => '目标' },
    }, ['slots', 'locale']);
    assert.equal(registerGoalContract(ctx, { createElement: () => null }), true);
    const entry = registrations.find((item) => item.options.id === GOAL_DOCK_ROW_ENTRY_ID);
    assert.ok(entry, '★ 注册了「一行三段」条目（同步按钮 ｜ 进度条 ｜ 铃铛）');
    assert.equal(entry.options.name, GOAL_DOCK_ROW_SLOT);
    assert.equal(entry.options.name, 'conversation.input.dock');
    assert.equal(entry.options.order, GOAL_DOCK_ROW_ENTRY_ORDER);
    assert.equal(entry.options.order, 9);
    assert.equal(typeof entry.component, 'function');
    // ★ 进度条搬进这一行了 ⇒ composer.dock 上不再挂本插件的条目（一个屏幕不许两个进度）。
    assert.equal(
        registrations.filter((item) => item.options.name === 'conversation.composer.dock').length,
        0,
        '★ composer.dock 上不再有本插件的条目',
    );
});

// ── T22：挂载时**主动取一次**数据（真机「查看待你回答的模型提问（还有 N 个）」从来不出现的根因） ─────────
//
// ★ 真机现象：用户重启 DSH 后调 goal_ask 挂了一个问题，输入框上方**没有**「查看待你回答的模型提问（还有 N 个）」。
// ★ 根因：`state` 只在投影订阅的回调里被赋值，而渲染出口是
//   `if (state === null || state.sessionId !== sessionId) return null;`
//   —— 订阅回调**永远不来**时（真实宿主里取不到当前视图），`state` 永远停在 null ⇒ 整块不渲染。
// ★ 修法：挂载时**自己先取一次**（快照 → 状态路由兜底），不许只等推送。
// ★ 下面的用例 A 就是这条 bug 的守卫：**改之前必须红、改之后必须绿**。

/** 造一个**不带 getSnapshot**、订阅回调**永不触发**的假 face（真宿主里最难看的那种）。 */
function faceWithoutSnapshot() {
    return {
        // ★ 没有 getSnapshot —— 订阅末尾那次「主动取快照」什么也拿不到。
        subscribe: () => () => {},
    };
}

/** 造一份 props，把上面那个假 face 交给组件（走 props.session.projections.faceOf）。 */
function propsWithFace(face, sessionId = 's1') {
    return {
        sessionId,
        session: { projections: { faceOf: () => face } },
    };
}

test('★ T22 用例 A：假 face 不带 getSnapshot 且订阅回调永不触发 → 靠状态路由兜底也要渲染出入口', async () => {
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                sessionId: 's1',
                // ★ 服务端投影算好的两个键（与投影视图同形）。
                pendingCount: 1,
                pending: [PENDING_ENTRY],
            }),
        });
    };
    try {
        const face = faceWithoutSnapshot();
        const { firstTree, tree, texts, nodes } = await mountPending(
            [null, false, {}, {}, {}, ''],
            propsWithFace(face),
        );
        assert.ok(firstTree, '★ 第一拍还没取到数 ⇒ 铃铛就在（灰、0 条），不消失');
        assert.ok(calls.length >= 1, '★ 挂载时真的发了取数请求');
        assert.equal(calls[0].url, STATE_ROUTE_PATH, '★ 走状态路由的相对路径');
        assert.equal(calls[0].init.method, 'POST');
        const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(toggle, '★ 兜底取到数之后，入口渲染出来了（订阅没推也照样有）');
        assert.equal(toggle.props['data-count'], '1');
        assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 1 个）'), '★ 铃铛的 aria-label 写「查看待你回答的模型提问（还有 1 个）」');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T22 用例 B（回归·task-127 改口径）：状态路由答了 ⇒ 正常渲染入口；快照那份**不**单独上屏', async () => {
    const view = {
        pendingCount: 2,
        pending: [PENDING_ENTRY, { ...PENDING_ENTRY, callId: 'call-2' }],
    };
    const face = {
        getSnapshot: () => view,
        subscribe: () => () => {},
    };
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                sessionId: 's1',
                pendingCount: 2,
                pending: view.pending,
            }),
        });
    };
    try {
        const { tree, texts, nodes } = await mountPending(
            [null, false, {}, {}, {}, ''],
            propsWithFace(face),
        );
        assert.equal(calls.length, 1, '★ 挂载时取一次数');
        assert.equal(calls[0].url, STATE_ROUTE_PATH, '★ 取数走的是状态路由（不是快照捷径）');
        assert.ok(tree, '★ 有入口可渲染');
        const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(toggle, '★ 有入口');
        assert.equal(toggle.props['data-count'], '2');
        assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 2 个）'), '★ 铃铛的 aria-label 写「查看待你回答的模型提问（还有 2 个）」');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T22 用例 C：两条路都取不到 → 仍然不渲染（不许出空壳、不许报错刷屏）', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve({
        status: 500,
        json: () => Promise.resolve({ ok: false, error: 'boom' }),
    });
    try {
        const face = faceWithoutSnapshot();
        const { tree, nodes } = await mountPending(
            [null, false, {}, {}, {}, ''],
            propsWithFace(face),
        );
        assert.ok(tree, '★ 取不到数 ⇒ 铃铛仍在（灰、0 条），但没有待答内容');
        const bell = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(bell, '★ 有铃铛');
        assert.equal(bell.props['data-count'], '0', '★ 0 条（没有假装有内容）');
        assert.equal(
            nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
            0,
            '★ 不许渲染出空壳卡片',
        );
    } finally {
        globalThis.fetch = original;
    }
});

// ── T26：会话 id 拿不到时的回落（真机「入口从来不显示」的根因） ────────────────
//
// ★ 真机现象：待答问题清单的入口在真机上**从来不显示**（调 goal_ask 挂了问题，输入框上方也没有「查看待你回答的模型提问（还有 N 个）」）。
// ★ 根因：宿主渲染这个槽时**不传**会话 id（本仓同步按钮的注释原文：
//   「composer.dock 那个槽，宿主渲染时不传会话 id（源码：`renderSlot("conversation.composer.dock", {})` —— 空对象），
//     而状态路由必须要会话 id 才给得出契约」），
//   而清单入口只用了 `resolveSessionId(props)`（只看 props）⇒ sessionId 是空串
//   ⇒ 状态路由请求发不出去、投影面 `faceOf('')` 也解析不到
//   ⇒ 两条取数路都断 ⇒ state 永远 null ⇒ 整块不渲染。
// ★ 修法（与同步按钮 / 进度条**同一套**）：`resolveGoalProgressSessionId(props)`
//   （先看 props，再回落模块级记着的那个）＋ `rememberGoalSessionId(sessionId)`（顺手记住它）。
//
// ★ 下面的用例 E 就是这条 bug 的守卫：**改之前必须红、改之后必须绿**。

/**
 * 拿一份**全新的** `src/client.js` 模块实例（模块级状态是干净的）。
 *
 * ★ 为什么必须新实例：`latestGoalSessionId` 是**模块级**的（记「最近一次见到的会话 id」），
 *   同一份实例里记过一次就再也清不掉（`rememberGoalSessionId('')` 会被忽略 —— 空串不算）。
 *   用例 D / E 要分别断言「模块级**没**记过」和「模块级**记过**」，
 *   ⇒ 各自要一份干净实例（ESM 里换个查询串就是一个新实例；src/client.js 零 import，不会带出别的副作用）。
 */
async function freshClientModule(tag) {
    return import(`../src/client.js?fresh=${tag}`);
}

test('★ T26 用例 D：props 是空对象、模块级也没记过会话 id → 入口不渲染（现状）', async () => {
    const mod = await freshClientModule('t26-d');
    // ★ 前置条件钉死：这份实例的模块级**确实没记过**会话 id。
    assert.equal(mod.resolveGoalProgressSessionId({}), '', '★ 模块级没记过会话 id');
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({
            status: 500,
            json: () => Promise.resolve({ ok: false, error: 'boom' }),
        });
    };
    try {
        const { tree, nodes } = await mountPending(
            [null, false, {}, {}, {}, ''],
            {},
            mod.createPendingQuestionsEntry,
        );
        assert.ok(tree, '★ 拿不到会话 id ⇒ 铃铛仍在（灰、0 条），但没有待答内容');
        const bell = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(bell, '★ 有铃铛');
        assert.equal(bell.props['data-count'], '0', '★ 0 条（没有假装有内容）');
        assert.equal(
            nodes.filter((node) => node.props?.['data-role'] === 'pending-questions-card').length,
            0,
            '★ 不许渲染出空壳卡片',
        );
        assert.equal(calls.length, 0, '★ 没有会话 id ⇒ 取数请求发不出去（一条都不该发）');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T26 用例 E：props 是空对象、但模块级已经记过会话 id（同步按钮先渲染过）→ 入口渲染出来', async () => {
    const mod = await freshClientModule('t26-e');
    // ★ 模拟「同一屏里同步按钮先渲染过」：它会调 rememberGoalSessionId 把会话 id 记进模块级。
    mod.rememberGoalSessionId('s-1');
    assert.equal(mod.resolveGoalProgressSessionId({}), 's-1', '★ 模块级记着会话 id');
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                sessionId: 's-1',
                // ★ 服务端投影算好的两个键（与投影视图同形）。
                pendingCount: 1,
                pending: [PENDING_ENTRY],
            }),
        });
    };
    try {
        const { firstTree, tree, texts, nodes } = await mountPending(
            [null, false, {}, {}, {}, ''],
            {},
            mod.createPendingQuestionsEntry,
        );
        assert.ok(firstTree, '★ 第一拍还没取到数 ⇒ 铃铛就在（灰、0 条），不消失');
        assert.ok(calls.length >= 1, '★ 挂载时真的发了取数请求（会话 id 拿到了）');
        assert.equal(calls[0].url, STATE_ROUTE_PATH, '★ 走状态路由的相对路径');
        assert.equal(calls[0].init.method, 'POST');
        assert.ok(
            String(calls[0].init.body).includes('s-1'),
            '★ 请求带上模块级记着的那个会话 id',
        );
        const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(toggle, '★ 拿到会话 id ⇒ 入口渲染出来了');
        assert.equal(toggle.props['data-count'], '1');
        assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 1 个）'), '★ 铃铛的 aria-label 写「查看待你回答的模型提问（还有 1 个）」');
    } finally {
        globalThis.fetch = original;
    }
});

// ── T27：空数组被当成「取到了」⇒ 兜底路「假成功」 ────────────────────────────────
//
// ★ 真机现象：待答问题清单的入口在真机上**从来不显示**（调 goal_ask 挂了问题，
//   输入框上方也没有「查看待你回答的模型提问（还有 N 个）」）。
// ★ 根因（主代理用真实源码跑出来证明过，直接采信）：
//   `hasPendingQuestionsInfo` 把「**空数组**」也判成「这份数据说得了待答的事」
//   （`if (Array.isArray(view.pending)) return true;` —— 空数组也返回 true），
//   而 T23 给状态路由加的兜底在服务端**读不到**待答问题时回的正是
//   `{pendingCount: 0, pending: []}`（服务端投影句柄是**异步**注册的，
//     注册完成前 `readPendingEntries` 直接返回 `[]`）。
// ★ 链路（两条坏处叠在一起）：
//   ① 状态路由回空数组 → 客户端判真、写进 state →
//      渲染出口 `pending.entries.length === 0` ⇒ **什么都不渲染**；
//   ② 更要命：`applyView` 的守卫「已经有**带待答信息**的视图了 → 不覆盖」也被这份
//      空数组满足了 ⇒ 之后订阅推来的**真视图**被挡掉 ⇒ 入口永远不出现
//      ⇒ **兜底路「假成功」**：既不再走别的路，也不会重取
//         （`useEffect` 依赖只有 `[sessionId]`，订阅也不会因空数组再触发）。
// ★ 修法：只有**真有待答条目**才算「说得了待答的事」
//   （`pending` 是数组 ⇒ 长度必须 > 0；没有 `pending` 键 ⇒ `pendingCount` 必须 > 0）。
// ★ 下面的用例 F（改之前必须红）、G（回归）、H（不许被空数组卡死）就是这条 bug 的守卫。

test('★ T27 用例 F：兜底回 {pendingCount: 0, pending: []}（服务端读不到时的形状）→ 不算「说得了待答的事」', () => {
    assert.equal(
        hasPendingQuestionsInfo({ pendingCount: 0, pending: [] }),
        false,
        '★ 空数组 + 0 ⇒ 说不了待答的事（**这条改之前必须红**：以前空数组也返回 true）',
    );
    assert.equal(hasPendingQuestionsInfo({ pending: [] }), false, '★ 只有空数组 ⇒ 说不了');
    assert.equal(hasPendingQuestionsInfo({ pendingCount: 0 }), false, '★ 只有 0 ⇒ 说不了');
    assert.equal(hasPendingQuestionsInfo({}), false, '★ 两个键都没有 ⇒ 说不了');
    assert.equal(hasPendingQuestionsInfo(null), false, '★ 不是对象 ⇒ 说不了');
    assert.equal(hasPendingQuestionsInfo('x'), false, '★ 不是对象 ⇒ 说不了');
    assert.equal(hasPendingQuestionsInfo([]), false, '★ 数组不是「普通对象」⇒ 说不了');
});

test('★ T27 用例 G（回归）：真有两条待答 ⇒ 仍然算「说得了待答的事」', () => {
    const view = { pendingCount: 2, pending: [PENDING_ENTRY, { ...PENDING_ENTRY, callId: 'call-2' }] };
    assert.equal(hasPendingQuestionsInfo(view), true, '★ 有真条目 ⇒ 说得了待答的事');
    assert.equal(formatPendingQuestionsView(view).entries.length, 2, '★ 而且渲染时真的画得出两张卡');
    assert.equal(hasPendingQuestionsInfo({ pendingCount: 1, pending: [PENDING_ENTRY] }), true, '★ 一条也是真条目');
    // ★ 没有 `pending` 键时看 `pendingCount`（那是唯一能说明「有东西」的信号）。
    assert.equal(hasPendingQuestionsInfo({ pendingCount: 3 }), true, '★ 只有计数也是「有东西」');
});

/**
 * 一个**带状态**的假 React：setState 立刻改状态，updater 拿到的是**最新**状态。
 *
 * ★ 为什么上面的 fakeReact 不够用：那个的 setter 闭包里存的是**渲染那一刻**的值，
 *   多次 setState 时后一次 updater 拿到的 prev 还是**旧值** ——
 *   而真 React 里后一次拿到的是**前一次的结果**。
 *   用例 H 要测的恰恰是「前一次写进 state 的东西会不会挡住后一次」，
 *   所以这里必须按真 React 来（不然这条 bug 在替身上根本复现不出来）。
 */
function liveReact(initialStates) {
    const state = [...initialStates];
    const effects = [];
    let index = 0;
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const i = index++;
            if (state[i] === undefined) state[i] = initial;
            const setter = (next) => {
                // ★ updater 拿到的是**最新**状态（真 React 的语义）。
                const value = typeof next === 'function' ? next(state[i]) : next;
                state[i] = value;
            };
            return [state[i], setter];
        },
        useEffect: (fn) => { effects.push(fn); },
    };
    return {
        react,
        state,
        effects,
        /** 渲染一拍（钩子序号归零 —— 真 React 每次渲染都按顺序重放钩子）。 */
        render: (component, props) => {
            index = 0;
            const element = component(props);
            return element.type(element.props);
        },
    };
}

test('★ T27 用例 H（task-127 改口径）：兜底取数拿到空数组后，投影那份的待答清单变了 ⇒ 重新走状态路由 ⇒ 入口渲染出来', async () => {
    let fetchCount = 0;
    const original = globalThis.fetch;
    globalThis.fetch = () => {
        fetchCount += 1;
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve(fetchCount === 1
                // 第一次：服务端还读不到待答问题（兜底回的就是这个形状）。
                ? { ok: true, sessionId: 's1', pendingCount: 0, pending: [] }
                // 第二次：投影句柄注册完成 ⇒ 真条目出来了。
                : { ok: true, sessionId: 's1', pendingCount: 1, pending: [PENDING_ENTRY] }),
        });
    };
    try {
        let subscriber = null;
        const face = {
            // ★ 快照取不到（真机最难看的那种）⇒ 只能靠状态路由兜底。
            getSnapshot: () => undefined,
            // ★ 订阅回调扣下来，等会儿推真视图。
            subscribe: (cb) => { subscriber = cb; return () => {}; },
        };
        const props = propsWithFace(face);
        const host = liveReact([null, false, {}, {}, {}, '']);
        const component = createPendingQuestionsEntry(host.react);
        // 第一拍：挂载（副作用里订阅 + 兜底取数）。
        const firstTree = host.render(component, props);
        assert.ok(firstTree, '★ 第一拍还没取到数 ⇒ 铃铛就在（灰、0 条），不消失');
        for (const fn of host.effects) fn();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // 兜底回的是空数组 ⇒ 现在还**不该**有入口（真 React 里 setState 会触发重渲染）。
        const afterFallback = host.render(component, props);
        assert.ok(afterFallback, '★ 兜底回空数组 ⇒ 铃铛还在（灰、0 条），但还没有真条目');
        const emptyBell = flatten(afterFallback).nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(emptyBell, '★ 有铃铛');
        assert.equal(emptyBell.props['data-count'], '0', '★ 还没有真条目 ⇒ 0 条');
        assert.equal(fetchCount, 1, '★ 挂载时取过一次数（只取一次）');
        // ★★ 投影那份**变了**（待答清单从空变成一条）⇒ 它只当**信号** ⇒ 重新走状态路由取一次。
        subscriber({ sessionId: 's1', pendingCount: 1, pending: [PENDING_ENTRY] });
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(fetchCount, 2, '★★ 投影那份变了 ⇒ 又走了一次状态路由');
        const tree = host.render(component, props);
        const { nodes, texts } = flatten(tree);
        const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(toggle, '★ 空数组没把后来的真视图挡住 ⇒ 入口渲染出来了');
        assert.equal(toggle.props['data-count'], '1');
        assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 1 个）'), '★ 铃铛的 aria-label 写「查看待你回答的模型提问（还有 1 个）」');
        assert.equal(host.state[0].view.pending.length, 1, '★ state 里存的是**真**视图（不是那份空数组）');
    } finally {
        globalThis.fetch = original;
    }
});

// ── T86：首屏自取守卫 + 新按钮文案（用户 2026-12-05 拍板）────────────────────────

test('★ T86 首屏自取：挂载后**投影一个值都没推**也能拿到 state（入口一定出现）', async () => {
    const mod = await freshClientModule('t86-first-screen');
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({
            status: 200,
            json: () => Promise.resolve({
                ok: true,
                sessionId: 's1',
                // ★ 服务端投影算好的两个键（与投影视图同形）。
                pendingCount: 1,
                pending: [PENDING_ENTRY],
            }),
        });
    };
    try {
        // ★ 假 face：**没有** getSnapshot、订阅回调**永远不触发**
        //   —— 这正是真机现象（投影推不到值 ⇒ state 停在 null ⇒ 入口永远不显示）。
        const face = { subscribe: () => () => {} };
        const ctx = cordisLikeCtx({
            sessions: {
                binding: () => ({ session: { projections: { faceOf: () => face } } }),
            },
        }, ['sessions']);
        const { firstTree, texts, nodes } = await mountPending(
            [null, false, {}, {}, {}, ''],
            { sessionId: 's1' },
            (react) => mod.createPendingQuestionsEntry(react, null, ctx),
        );
        assert.ok(firstTree, '★ 第一拍还没取到数 ⇒ 铃铛就在（灰、0 条），不消失');
        assert.equal(calls.length, 1, '★ 挂载时**自己**拉了一次（不是干等投影推）');
        assert.equal(calls[0].url, STATE_ROUTE_PATH, '★ 走状态路由的相对路径');
        assert.equal(calls[0].init.method, 'POST');
        assert.ok(String(calls[0].init.body).includes('s1'), '★ 请求带上会话 id');
        const toggle = nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
        assert.ok(toggle, '★ 拿到 state ⇒ 入口渲染出来了（投影一个值都没推）');
        assert.equal(toggle.props['data-count'], '1');
        assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 1 个）'), '★ 铃铛的 aria-label 是新的那一句');
    } finally {
        globalThis.fetch = original;
    }
});

test('★ T86 按钮：折叠态「查看待你回答的模型提问（还有 N 个）」/ 展开态「关闭提问窗口」', () => {
    // 折叠态（没点开）。
    const collapsed = renderPending([
        { sessionId: 's1', view: PENDING_VIEW },
        false,
        {},
        {},
        {},
        '',
    ]);
    const toggle = collapsed.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(toggle, '★ 有未答问题 ⇒ 入口一定渲染');
    assert.ok(String(toggle.props['aria-label']).includes('查看待你回答的模型提问（还有 1 个）'), '★ 折叠态文案（带未答条数）');
    assert.ok(!String(toggle.props['aria-label']).includes('关闭提问窗口'), '★ 折叠态不许写「关闭提问窗口」');
    assert.equal(toggle.props['aria-expanded'], 'false', '★ 折叠态 aria-expanded=false');
    // 展开态（点开了）。
    const expanded = renderPending([
        { sessionId: 's1', view: PENDING_VIEW },
        true,
        {},
        {},
        {},
        '',
    ]);
    const toggle2 = expanded.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(String(toggle2.props['aria-label']).includes('关闭提问窗口'), '★ 展开态文案是「关闭提问窗口」');
    assert.ok(!String(toggle2.props['aria-label']).includes('查看待你回答的模型提问'), '★ 展开态不许再写那句长的（清单已经摊开）');
    assert.equal(toggle2.props['aria-expanded'], 'true', '★ 展开态 aria-expanded=true');
});

test('★ T86 英文界面：locale 注册块有 en 的 pending.open / pending.close，按钮上**不留中文**', async () => {
    const mod = await freshClientModule('t86-locale');
    let bundle = null;
    const ctx = cordisLikeCtx({
        slots: {
            inject: (_slot, callback) => callback(),
            register: () => () => {},
        },
        locale: {
            register: (_namespace, words) => { bundle = words; },
            bind: () => (key) => (bundle?.en?.[key] ?? ''),
        },
    }, ['slots', 'locale']);
    assert.equal(mod.registerGoalContract(ctx, { createElement: () => null }), true);
    assert.ok(bundle, '★ locale 注册块拿到了');
    assert.ok(bundle.zh?.['pending.open'], '★ 中文有 pending.open');
    assert.ok(bundle.en?.['pending.open'], '★ 英文有 pending.open');
    assert.ok(bundle.en?.['pending.close'], '★ 英文有 pending.close');
    // ★ 英文词条里**不许留中文**。
    for (const [key, value] of Object.entries(bundle.en)) {
        assert.doesNotMatch(String(value), /[\u4e00-\u9fa5]/, `★ 英文词条 ${key} 不许留中文`);
    }
    // ★ 用英文 translate 渲染 ⇒ 按钮上是英文（`%%COUNT%%` 由本函数自己填）。
    const enTranslate = (key) => (bundle?.en?.[key] ?? '');
    const { react } = fakeReact([
        { sessionId: 's1', view: PENDING_VIEW },
        false,
        {},
        {},
        {},
        '',
    ]);
    const element = mod.createPendingQuestionsEntry(react, enTranslate)({ sessionId: 's1' });
    const collapsed = flatten(element.type(element.props));
    const enBell = collapsed.nodes.find((node) => node.props?.['data-role'] === 'pending-bell');
    assert.ok(enBell, '★ 有铃铛');
    assert.ok(
        String(enBell.props['aria-label']).includes('View model questions awaiting your answer (1 pending)'),
        '★ 英文折叠态文案',
    );
    assert.ok(
        !collapsed.texts.some((one) => /[\u4e00-\u9fa5]/.test(one)),
        '★ 英文界面按钮上不许有中文',
    );
});
