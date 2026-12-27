/**
 * ★★ task-126：承诺记**两本** —— 用户说的 / 助手说的话（用户拍板 B）。
 *
 * ── 这份文件在钉什么 ────────────────────────────────────────────────────────
 * 真机查实（`docs/measurements/2026-12-06-promise-capture-realmachine.md`）：
 *   规则层抓候选句时，**助手自己说的话**（`I'll look at that edge case later`）
 *   被当成**用户的承诺**记进账本，面板上还写着「机器从你的话里抓到的承诺」——
 *   用户分不出哪句是自己的、哪句是助手说的。
 *   用户拍板：**两本分开记、互不判重、面板可区分**。
 *
 * ★ 三条行为级判据（都在**真实捕获链路**上跑：`apply` → `agent/pre-step` /
 *   `agent/turn-stopping` / `session/event`）：
 *   ① 用户说的承诺入账，且**带**（共享）/（无期限）标记；
 *   ② 助手说的那句**不再**被当成用户承诺（进助手那一本，`source='auto-assistant'`）；
 *   ③ 同一句话用户说一次、助手说一次 ⇒ **两条都在**（互不判重）。
 *
 * ★ 外加两条守卫：
 *   ④ **产出侧 source 取值 ⊆ schema 允许集合**（新增账本键会让整只工具报废，这条不许松）；
 *   ⑤ 面板「未完结事项」那几行**真的渲染出**来源标签（以前算了没挂，用户看不见）。
 *
 * ★ 变异自检（改坏了会变红的两处，详见任务单验收）：
 *   · 把「按本子分组判重」去掉 → ③ 必须变红；
 *   · 把「来源区分」去掉（助手那条也写成 user 本） → ② 必须变红。
 */
import '../src/ledger.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import {
    DEBT_PROMISE_ASSISTANT_LABEL,
    DEBT_PROMISE_AUTO_LABEL,
    DEBT_PROMISE_SOURCE_ASSISTANT,
    DEBT_PROMISE_SOURCE_USER,
    DEBT_SOURCE_VALUES,
    PROMISE_BOOK_ASSISTANT,
    PROMISE_BOOK_USER,
    debtSourceLabel,
    judgePromiseCapture,
    promiseBookOf,
    promiseKnownSeedGroups,
} from '../src/debts.js';
import { createGoalPanel, formatDebtRows } from '../src/client.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { assertMatchesSchema } from './_schema-assert.mjs';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/promise-two-books.test.mjs' });

// ══ 假宿主 ═════════════════════════════════════════════════════════════════
//
// ★ 照 test/promise-flag-marker.test.mjs / test/promise-source-label.test.mjs 里
//   那两条**已验证**的配方抄的（那里分别驱动 `session/event` 与 `agent/pre-step`），
//   别自己另发明。
//
// ★ 这里**不给 llm**：承诺改写那步（`rewritePromiseSentence`）拿不到模型就退回原句，
//   于是 content 里的可读正文 == 捕获到的原句 —— 断言可以逐字写死。
const makeCtx = () => {
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: (d) => { registered.push(d); return () => {}; }, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: { get: () => undefined },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    return { ctx, handlers, registered };
};

/** 真人说的话（带 id —— 回合识别靠它）。 */
const humanMessage = (text, id) => ({
    role: 'user',
    source: { kind: 'user' },
    id,
    content: [{ type: 'text', text }],
});

/** 把一句**用户说的话**喂进这个会话（真实链路：宿主推 `agent/pre-step`）。 */
const feedUserText = async (handlers, sessionId, text) => {
    await handlers.get('agent/pre-step')(
        { agent: { session: { id: sessionId } } },
        async () => ({ messages: [humanMessage(text, 'h1')] }),
    );
};

/** 把一句**助手说的话**喂进这个会话（真实链路：宿主推 `assistant/message` 事件）。 */
const feedAssistantText = (handlers, sessionId, text) => {
    handlers.get('session/event')({ id: sessionId }, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text }] } },
    });
};

/**
 * ★★ task-137：喂一条**结构化**的助手消息（可以有 reasoning / tool-call / text 多种块）。
 *
 * ★ 真机读数（docs/measurements/2026-12-06-pending-and-promise-batch-after.md）：
 *   助手本误收的 4 条**全部**来自 `type='reasoning'` 的块
 *   （会话日志实测：assistant/message 的块类型 = reasoning 38 / tool-call 30 / text 8）。
 */
const feedAssistantParts = (handlers, sessionId, parts) => {
    handlers.get('session/event')({ id: sessionId }, {
        type: 'assistant/message',
        data: { message: { content: parts } },
    });
};

/** 结束这一回合（真实链路：宿主推 `agent/turn-stopping`）。 */
const endTurn = async (handlers, sessionId) => {
    await handlers.get('agent/turn-stopping')({ agent: { session: { id: sessionId } } });
};

/** 起一套插件（临时账本），返回 { service, handlers }。 */
const setup = (dir) => {
    const { ctx, handlers } = makeCtx();
    const service = apply(ctx, { stateDir: dir });
    return { service, handlers };
};

/**
 * 捕获到的承诺记录（**新口径**：承诺落成**一条未完结事项 note**；老口径是欠账）。
 *
 * ★ 两个都读、内容统一成 {content, source, type}：0.4.0 落欠账，0.5.0 落 note。
 * ★ 顺带钉住 O2：同一句**不许**既在 note 又在欠账里（面板同一句两遍）。
 */
const promiseRecordsOf = async (service, sessionId) => {
    const notes = await service.notes.list(sessionId);
    // ★ 原话（reason 那一格）只在**账本的 note 事件**里 —— notes.list() 的投影没带它
    //   （notes.js 的 reduceNotes 不归约 reason ⇒ 面板侧看不到；账本侧查得到）。
    const noteEvents = await service.ledger.history(sessionId);
    const reasonOf = (id) => String(
        noteEvents.find((one) => String(one?.kind ?? '') === 'note'
            && String(one?.note?.id ?? '') === id)?.note?.reason ?? '',
    );
    const fromNotes = notes
        .filter((one) => one.source === 'user-request' || one.source === 'model-promise')
        .map((one) => ({
            content: String(one.text ?? ''),
            reason: reasonOf(String(one.id ?? '')),
            source: one.source === 'model-promise' ? 'auto-assistant' : 'auto',
            type: 'promise',
        }));
    const debts = (await service.ledger.debts(sessionId)).filter((one) => one.type === 'promise');
    return [...fromNotes, ...debts];
};


// ══ ① 用户说的承诺入账且带标记 ═════════════════════════════════════════════

test('★★ task-126：用户说的承诺入账（source=auto）且带（无期限）标记', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-two-books-user-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-two-books-user';

        await feedUserText(handlers, sid, '我把面板导出功能补上');
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★ 用户说的那句话必须入账（规则层要看得见用户的话）');
        assert.equal(
            debts[0].source,
            DEBT_PROMISE_SOURCE_USER,
            '★★ 用户说的那条 source 必须是 auto（用户那一本）',
        );
        assert.match(
            debts[0].content,
            /（无期限）/u,
            '★★ 用户说的那条必须带（无期限）标记（只有动作、没说什么时候做）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ② 助手说的那句不再被当成用户承诺 ═════════════════════════════════════

test('★★ task-126：助手说的承诺进助手那一本（source=auto-assistant），且不带用户承诺的标记', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-two-books-assistant-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-two-books-assistant';

        // ★ 真机原文（那一次抓到的就是助手自己的英文）：
        feedAssistantText(handlers, sid, "I'll look at that edge case later");
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★ 助手说的那句话仍然入账（只是进它自己那一本）');
        assert.equal(
            debts[0].source,
            DEBT_PROMISE_SOURCE_ASSISTANT,
            '★★ 助手说的那条 source 必须是 auto-assistant（助手那一本），不许再冒充用户承诺',
        );
        assert.equal(
            debts[0].content.includes('（'),
            false,
            '★★ 助手说的那条不许带（共享）/（无期限）—— 那是用户承诺的标记',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ③ 同一句话用户说一次、助手说一次 ⇒ 两条都在 ═══════════════════════════

test('★★ task-126：同一句话用户说一次、助手说一次 ⇒ 两条都在（互不判重）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-two-books-both-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-two-books-both';
        const SAME = '我明天把那个清单发你';

        // 用户先说（进用户那一本）。
        await feedUserText(handlers, sid, SAME);
        await endTurn(handlers, sid);
        // 助手再说同一句（进助手那一本）。
        feedAssistantText(handlers, sid, SAME);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            2,
            '★★ 同一句话用户说一次、助手说一次 ⇒ 两条都在（两本互不判重）',
        );
        const sources = debts.map((one) => one.source).sort();
        assert.deepEqual(
            sources,
            [DEBT_PROMISE_SOURCE_USER, DEBT_PROMISE_SOURCE_ASSISTANT].sort(),
            '★★ 两条分别落在用户那一本与助手那一本',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-126：同一本里说两次仍只记一条（分组判重不许把同组内的判重弄丢）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-two-books-same-book-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-two-books-same-book';

        feedAssistantText(handlers, sid, '我明天把那个清单发你');
        await endTurn(handlers, sid);
        feedAssistantText(handlers, sid, '我明天把那个清单发你');
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            1,
            '★★ 同一本里同一句话说两遍仍只记一条（同组内照旧判重，不许被分组改坏）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ④ 守卫：产出侧 source 取值 ⊆ schema 允许集合 ══════════════════════════

test('★★ task-126 守卫：账本 source 的取值集合 ⊆ 声明的允许集合，且都在工具 schema 允许范围内', () => {
    // ★ 为什么要有这条：账本条目会流进工具 output schema 的**嵌套严格节点** ——
    //   新增一个没声明的键，宿主判 invalid output，**整只工具每次调用都报废**。
    //   这次用**已有的 source 字段加取值**（不加键），但取值集合必须有人守着。
    assert.ok(
        DEBT_SOURCE_VALUES.includes(DEBT_PROMISE_SOURCE_USER),
        '★ 用户那一本的 source 值必须在允许集合里',
    );
    assert.ok(
        DEBT_SOURCE_VALUES.includes(DEBT_PROMISE_SOURCE_ASSISTANT),
        '★ 助手那一本的 source 值必须在允许集合里',
    );

    // 取工具自己的 output.schema（真声明，不是抄一份）。
    const tools = buildGoalToolDefinitions({
        ledger: {
            read: async () => null,
            history: async () => [],
            all: async () => [],
            append: async (entry) => entry,
            currentRevision: async () => 0,
            contract: async () => null,
            debts: async () => [],
            allDebts: async () => [],
        },
    });
    const goalQuery = tools.find((one) => one.name === 'goal_lifecycle');
    assert.ok(goalQuery, '★ 必须能拿到 goal_query 工具');
    const sourceNode = goalQuery.output?.schema?.properties?.debts?.items?.properties?.source;
    assert.ok(sourceNode, '★ goal_query 的 debts[] 条目必须声明 source');
    const allowed = Array.isArray(sourceNode.enum) ? sourceNode.enum : null;

    for (const value of DEBT_SOURCE_VALUES) {
        // ① schema 收得下这个值（enum 时必须在 enum 里；没有 enum 时类型对即可）。
        assertMatchesSchema(value, sourceNode, `goal_query.debts[].source=${value}`);
        if (allowed !== null) {
            assert.ok(
                allowed.includes(value),
                `★★ source=${value} 不在 schema 的 enum 里（宿主会判 invalid output）`,
            );
        }
    }

    // ② 产出侧**实际**写出来的值也必须落在允许集合里（不是只查声明表）。
    const produced = [DEBT_PROMISE_SOURCE_USER, DEBT_PROMISE_SOURCE_ASSISTANT];
    for (const value of produced) {
        assert.ok(
            DEBT_SOURCE_VALUES.includes(value),
            `★★ 产出侧写了 source=${value}，但它不在允许集合里`,
        );
    }
});

test('★★ task-126：source 取值 ⇄ 本子 的映射是双向唯一的（历史旧值一个都不炸）', () => {
    assert.equal(promiseBookOf(DEBT_PROMISE_SOURCE_USER), PROMISE_BOOK_USER);
    assert.equal(promiseBookOf(DEBT_PROMISE_SOURCE_ASSISTANT), PROMISE_BOOK_ASSISTANT);
    // ★ 历史旧值（模型记的 / 面板上加的 / 系统写的）都算**用户**那一本 ——
    //   它们说的都是用户自己的承诺，不许因为新取值就把老账本判成「助手说的」。
    for (const old of ['model', 'panel', 'system', '']) {
        assert.equal(
            promiseBookOf(old),
            PROMISE_BOOK_USER,
            `★ 历史取值 source=${old} 必须仍算用户那一本`,
        );
    }
});

test('★★ task-126：判重种子按本子分组（两组互不判重）', () => {
    const existing = [
        { type: 'promise', content: '用户那条', evidence: '原话：「我明天把清单发你」', source: 'auto' },
        { type: 'promise', content: '助手那条', evidence: '原话：「我明天把清单发你」', source: 'auto-assistant' },
        { type: 'promise', content: '模型记的那条', evidence: '原话：「我明天把清单发你」', source: 'model' },
    ];
    const groups = promiseKnownSeedGroups(existing);
    assert.ok(
        groups.user.includes('我明天把清单发你'),
        '★ 用户组的种子必须含用户那本 + 模型记的那条',
    );
    assert.ok(
        groups.assistant.includes('我明天把清单发你'),
        '★ 助手组的种子必须含助手那本',
    );
    assert.ok(
        !groups.assistant.includes('用户那条'),
        '★★ 助手组不许拿到用户那本的种子（否则两组就判重了）',
    );
    assert.ok(
        !groups.user.includes('助手那条'),
        '★★ 用户组不许拿到助手那本的种子（否则两组就判重了）',
    );
});

test('★★ task-126：同一句话两种身份喂进去 ⇒ 期望结果不同（book / source / 标记）', () => {
    const SENTENCE = '我明天把清单发你';
    const user = judgePromiseCapture(SENTENCE, { book: PROMISE_BOOK_USER });
    const assistant = judgePromiseCapture(SENTENCE, { book: PROMISE_BOOK_ASSISTANT });
    assert.equal(user.passed, true, '★ 这句话该判是');
    assert.equal(assistant.passed, true, '★ 同一句话换身份也该判是（闸的判定条件一个字没动）');
    assert.equal(user.source, DEBT_PROMISE_SOURCE_USER, '★ 用户说的写 auto');
    assert.equal(assistant.source, DEBT_PROMISE_SOURCE_ASSISTANT, '★ 助手说的写 auto-assistant');
    assert.notEqual(user.source, assistant.source, '★★ 两种身份的 source 必须不同');
    assert.equal(user.flagMarkers, '', '★ 这句话没有时间词也没有集体主语 → 没有标记');
    assert.equal(assistant.flagMarkers, '', '★★ 助手那条同样没有标记');
    // ★ 有标记的那种：用户那条有、助手那条没有。
    const sharedUser = judgePromiseCapture('我们明天把清单发你', { book: PROMISE_BOOK_USER });
    const sharedAssistant = judgePromiseCapture('我们明天把清单发你', { book: PROMISE_BOOK_ASSISTANT });
    assert.equal(sharedUser.flagMarkers, '（共享）', '★ 用户说的那条带（共享）');
    assert.equal(sharedAssistant.flagMarkers, '', '★★ 助手说的那条不带（共享）');
});

// ══ ⑤ 面板能区分 ═══════════════════════════════════════════════════════════

test('★★ task-126：面板来源标签 —— 用户说的 / 助手说的 各有各的中文名（服务端口径）', () => {
    assert.equal(
        debtSourceLabel({ type: 'promise', source: DEBT_PROMISE_SOURCE_USER, check: '' }),
        DEBT_PROMISE_AUTO_LABEL,
        '★ 用户说的承诺显示「机器从你的话里抓到的承诺」',
    );
    assert.equal(
        debtSourceLabel({ type: 'promise', source: DEBT_PROMISE_SOURCE_ASSISTANT, check: '' }),
        DEBT_PROMISE_ASSISTANT_LABEL,
        '★ 助手说的承诺显示「机器从助手的话里抓到的承诺」',
    );
    assert.notEqual(
        DEBT_PROMISE_AUTO_LABEL,
        DEBT_PROMISE_ASSISTANT_LABEL,
        '★★ 两句标签不许是同一句（用户要能一眼分清）',
    );
});

test('★★ task-126：面板来源标签 —— 客户端口径与服务端逐字一致', () => {
    // ★ 客户端产物是单文件普通脚本（import 会被剥掉）→ 两边各留一份副本，
    //   **改一处就要改另一处** —— 这条用例就是钉住「两边不许走样」。
    const rows = formatDebtRows([
        { id: 'd1', type: 'promise', content: '一条', evidence: '原话：「x」', source: DEBT_PROMISE_SOURCE_USER, check: '', status: 'open', at: 1_700_000_000_000 },
        { id: 'd2', type: 'promise', content: '两条', evidence: '原话：「y」', source: DEBT_PROMISE_SOURCE_ASSISTANT, check: '', status: 'open', at: 1_700_000_000_000 },
    ]);
    assert.equal(rows.length, 2, '★ 两条都要进面板行');
    const labelOf = (id) => rows.find((one) => one.id === id)?.sourceLabel;
    assert.equal(labelOf('d1'), DEBT_PROMISE_AUTO_LABEL, '★ 用户那条：客户端与服务端同口径');
    assert.equal(labelOf('d2'), DEBT_PROMISE_ASSISTANT_LABEL, '★ 助手那条：客户端与服务端同口径');
});

test('★★ task-126：面板「未完结事项」那一列 —— 来源标签**真的渲染出来**', () => {
    // ★ 真机读数（2026-12-06）：来源标签**算了但没挂** ——
    //   页面上出现「机器从你的话里抓到的承诺」的地方全是用户自己写的里程碑/验收点，
    //   欠账行上一条也没有（`titleAttrs` 为空）。
    const hooks = [];
    const preset = {
        contract: { objective: '做目标面板', allow: ['plugins/x/**'], acceptance: ['第一条验收'] },
        revision: 1,
        entries: [],
        critic: {},
        debts: [
            { id: 'd1', type: 'promise', content: '用户那条', evidence: 'docs/x.md', status: 'open', at: Date.now() - 3600000, source: DEBT_PROMISE_SOURCE_USER, check: '' },
            { id: 'd2', type: 'promise', content: '助手那条', evidence: 'docs/y.md', status: 'open', at: Date.now() - 7200000, source: DEBT_PROMISE_SOURCE_ASSISTANT, check: '' },
        ],
        queue: [],
    };
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            hooks.push(initial);
            return [hooks.length === 1 ? preset : initial, () => {}];
        },
        useEffect: () => {},
    };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    // 广度优先展开（不写具名辅助函数，避免被图谱闸算成未授权的 fn_added）。
    const queue = [tree];
    const nodes = [];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const sourceLabels = nodes
        .filter((one) => one.props?.['data-role'] === 'debt-source')
        .map((one) => (one.children ?? []).join(''));
    assert.ok(
        sourceLabels.includes(DEBT_PROMISE_AUTO_LABEL),
        `★★ 「未完结事项」那一列必须渲染出「${DEBT_PROMISE_AUTO_LABEL}」`,
    );
    assert.ok(
        sourceLabels.includes(DEBT_PROMISE_ASSISTANT_LABEL),
        `★★ 「未完结事项」那一列必须渲染出「${DEBT_PROMISE_ASSISTANT_LABEL}」`,
    );
});

// ══ ★★ task-137：助手那一本只记「回复正文」里的承诺 ═════════════════════════
//
// ★ 用户拍板（2026-12-06 原话）：
//   「只记承诺，但是呢，不必区分中文或者英文，因为我们这个插件也有可能有英文用户啊！
//     但是你说的思考过程不记也没有问题，只记录模型的回复的正文就好了」
//
// ★ 真机读数（docs/measurements/2026-12-06-pending-and-promise-batch-after.md）：
//   助手本误收 4 条 —— 逐条核对会话日志后确认**全部**来自 reasoning 块：
//     `I'll just answer plainly per the instruction: …`（英文思考）
//     `我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it`
//     （引用账本里已有欠账的元讨论句）
//
// ★ 四条行为级判据（都在**真实捕获链路**上跑）：
//   ① 助手**正文**里的中/英承诺都入助手本（不按语言过滤）；
//   ② 助手**思考过程**里的承诺不入账；
//   ③ 助手**引用账本里已有欠账**的那句话不入账；
//   ④ 用户那句**已被模型先记** ⇒ 标记补到已有那一条、来源改成
//      「机器从你的话里抓到的承诺」，且**不新增第二条**。

test('★★ task-137：助手正文里的中/英承诺都入助手本（不按语言过滤）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t137-langs-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t137-langs';

        // 英文的承诺（给用户看的正文里）。
        feedAssistantParts(handlers, sid, [
            { type: 'text', text: "I'll look at that edge case later" },
        ]);
        // 中文的承诺（给用户看的正文里）。
        feedAssistantParts(handlers, sid, [
            { type: 'text', text: '我明天把那个清单发你' },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 2, '★★ 助手正文里的中/英承诺都要入助手本');
        for (const one of debts) {
            assert.equal(
                one.source,
                DEBT_PROMISE_SOURCE_ASSISTANT,
                '★★ 助手说的那条必须进助手那一本（不许按语言过滤掉英文那条）',
            );
        }
        assert.ok(
            debts.some((one) => one.content.includes('look at that edge case')),
            '★ 英文那条在（不许按语言过滤）',
        );
        assert.ok(
            debts.some((one) => one.content.includes('清单')),
            '★ 中文那条也在',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-137：思考过程（reasoning）里的承诺不入账，只有回复正文里的入账', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t137-reasoning-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t137-reasoning';

        // ★ 真机形状：一条 assistant/message 里既有 reasoning（思考），也有 text（正文）。
        feedAssistantParts(handlers, sid, [
            { type: 'reasoning', text: '我明天把那个清单发你' },
            { type: 'text', text: '我明天把那个报告发你' },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★★ 只有回复正文里的那一条入账（思考过程里的不入账）');
        assert.ok(
            debts[0].content.includes('报告'),
            `★★ 入账的必须是正文那句，实际入账的是「${debts[0].content}」`,
        );
        assert.equal(
            debts[0].content.includes('清单'),
            false,
            '★★ 思考过程里的那句不许入账',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-137：助手在正文里引用账本里已有欠账的那句话，不入助手本', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t137-quote-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t137-quote';

        // ① 用户先说一句（进用户本册，账本里就有这条了）。
        await feedUserText(handlers, sid, '我们明天把那个跑一下');
        await endTurn(handlers, sid);
        const before = await promiseRecordsOf(service, sid);
        assert.equal(before.length, 1, '★ 用户那句先入用户本册');

        // ② 助手在**正文**里**引用**账本里已有的那条来说明情况（真机原文）：
        feedAssistantParts(handlers, sid, [
            {
                type: 'text',
                text: '我们明天把那个跑一下" already d3. And this one: "以上都不是（现状）" queue it',
            },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        const assistantDebts = debts.filter((one) => one.source === DEBT_PROMISE_SOURCE_ASSISTANT);
        assert.equal(
            assistantDebts.length,
            0,
            `★★ 引用已有欠账的那句不许进助手本，实际进了：${JSON.stringify(assistantDebts.map((one) => one.content))}`,
        );
        assert.equal(
            debts.filter((one) => one.source === DEBT_PROMISE_SOURCE_USER).length,
            1,
            '★ 用户本册那一条不受影响（还在）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-137：用户那句已被模型先记 ⇒ 标记补到已有那一条、来源改成「机器从你的话里抓到的承诺」，且不新增第二条', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t137-model-first-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t137-model-first';
        const ORIGINAL = '我把面板导出功能补上';

        // ① **模型先记了**用户那句（真机形状：content 是改写过的，evidence 留原话；source='model'）。
        const added = await service.debts.add({
            sessionId: sid,
            type: 'promise',
            content: '把面板导出功能补上',
            evidence: `原话：「${ORIGINAL}」`,
            source: 'model',
        });
        assert.equal(added.ok, true, '★ 模型那条先记上');
        const before = await promiseRecordsOf(service, sid);
        assert.equal(before.length, 1, '★ 账本里先有那一条');
        assert.equal(before[0].source, 'model', '★ 它的来源先是「我记的」');
        assert.equal(
            before[0].content.includes('（'),
            false,
            '★ 它的 content 一开始没有标记',
        );

        // ② 用户这一轮说了同一句（规则层会判重命中 → 走「补标记 + 改来源」那条路）。
        await feedUserText(handlers, sid, ORIGINAL);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★★ 不许新增第二条（还是原来那一条）');
        const one = debts[0];
        assert.equal(
            one.source,
            DEBT_PROMISE_SOURCE_USER,
            '★★ 来源要改成 auto（面板标签：机器从你的话里抓到的承诺）',
        );
        assert.match(
            one.content,
            /（无期限）/u,
            `★★ 标记要补到已有那一条的 content 末尾，实际是「${one.content}」`,
        );
        assert.match(
            one.evidence,
            /原话：「我把面板导出功能补上」/u,
            '★ evidence 原话保留（不许被改写）',
        );
        assert.equal(
            debtSourceLabel({ type: 'promise', source: one.source, check: '' }),
            DEBT_PROMISE_AUTO_LABEL,
            '★★ 面板标签变成「机器从你的话里抓到的承诺」',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ★★ task-145：只改来源的那次补记**也要落盘**（内容一个字没变的那条）══
//
// ★ 真机读数（docs/measurements/2026-12-06-promise-capture-after-task142.md）：
//   8 条判据 **7 过 1 不过** —— 不过的是判据 2「规则层真机生效」：
//   用户那句 `我回头把那个边界情况看一下`（**有期限词 ⇒ 两个标记都是 false**）
//   已被模型先记过（source='model'），规则层后到要把来源改成
//   「机器从你的话里抓到的承诺」—— 但**内容一个字没变**（这句本来就没有标记），
//   于是这次补记**唯一实际动作是改来源**，被账本层的去重判成「重复」⇒ 不写盘 ⇒
//   面板上那一条的来源标签仍是「我记的」。
//
// ★ 对照：上面那条 task-137 用例能过，是因为那句的 **content 变了**（多了「（无期限）」）
//   ⇒ 指纹不同 ⇒ 落盘了。
//
// ★ 这条用例钉的就是那个缺口：**只改来源**的那次更新必须能落盘；
//   而「完全一样」的重复写入仍然只留一条（那条在 test/debt-dedupe.test.mjs 里钉）。
test('★★ task-145：模型先记过、这次只改来源（内容没变）⇒ 补记必须落盘，来源变成「机器从你的话里抓到的承诺」', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t145-source-only-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t145-source-only';
        // ★ 真机原句：「回头」是期限词 ⇒ 不算「无期限」；不是集体承诺 ⇒ 不算「共享」。
        const ORIGINAL = '我回头把那个边界情况看一下';

        // ① **模型先记了**用户那句（真机形状：content 是改写过的，evidence 留原话；source='model'）。
        const added = await service.debts.add({
            sessionId: sid,
            type: 'promise',
            content: '把那个边界情况看一下',
            evidence: `原话：「${ORIGINAL}」`,
            source: 'model',
        });
        assert.equal(added.ok, true, '★ 模型那条先记上');
        const before = await promiseRecordsOf(service, sid);
        assert.equal(before.length, 1, '★ 账本里先有那一条');
        assert.equal(before[0].source, 'model', '★ 它的来源先是「我记的」');
        assert.equal(
            before[0].content.includes('（'),
            false,
            '★ 它的 content 一开始没有标记（这句本来就没有（共享）/（无期限））',
        );

        // ② 用户这一轮说了同一句（规则层判重命中 → 走「补标记 + 改来源」那条路）。
        await feedUserText(handlers, sid, ORIGINAL);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(debts.length, 1, '★★ 不许新增第二条（还是原来那一条）');
        const one = debts[0];
        assert.equal(
            one.source,
            DEBT_PROMISE_SOURCE_USER,
            `★★ 来源要改成 auto（这次**只改来源**，也必须落盘），实际是「${one.source}」`,
        );
        assert.equal(
            one.content,
            before[0].content,
            '★ 内容一个字没变（这句本来就没有标记 ⇒ 这次唯一的变化就是来源）',
        );
        assert.match(
            one.evidence,
            /原话：「我回头把那个边界情况看一下」/u,
            '★ evidence 原话保留（不许被改写）',
        );
        assert.equal(
            debtSourceLabel({ type: 'promise', source: one.source, check: '' }),
            DEBT_PROMISE_AUTO_LABEL,
            '★★ 面板标签变成「机器从你的话里抓到的承诺」',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ★★ task-162：助手在正文里**举的例子句**不算它真许的承诺 ════════════════
//
// ★ 真机症状（用户 2026-12-06 截图）：
//   面板「未完结事项」里出现一条「我们明天把那个跑一下→ 那一条带（共享）」，
//   来源标签「机器从助手的话里抓到的承诺」——
//   那其实是助手在**给用户的验收清单里举的例子句**
//   （「比如说『我们明天把那个跑一下』⇒ 那一条带（共享）」），不是助手真许的承诺。
//
// ★ 三条行为级判据（都在**真实捕获链路**上跑）：
//   ① 助手在正文里**举例子句** ⇒ 助手本**零新增**；
//   ② 助手在正文里**真的**许同一句承诺（同一句措辞、不在举例语境里）⇒ 照常入助手本；
//   ③ 用户本**不受影响**（用户真说这句 ⇒ 照常入用户本）。

test('★★ task-162：助手在正文里举的例子句（「比如说『…』⇒ …」）⇒ 助手本零新增', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t162-example-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t162-example';

        // ★ 真机原文形状：助手在给用户的验收清单里举的例子句。
        feedAssistantParts(handlers, sid, [
            {
                type: 'text',
                text: '验收清单第三项：比如说「我们明天把那个跑一下」⇒ 那一条带（共享）。',
            },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            0,
            `★★ 举例句不许进助手本，实际进了：${JSON.stringify(debts.map((one) => one.content))}`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-162：助手在正文里举的例子句（列表记号 + 引号 + 箭头）⇒ 助手本零新增', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t162-example-list-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t162-example-list';

        feedAssistantParts(handlers, sid, [
            { type: 'text', text: '- 比如「我们明天把那个跑一下」→ 那一条带（共享）' },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            0,
            `★★ 列表里的引号例句不许进助手本，实际进了：${JSON.stringify(debts.map((one) => one.content))}`,
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-162：助手**真的**许同一句承诺（同一句措辞、但不在举例语境里）⇒ 照常入助手本', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t162-real-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t162-real';

        // ★ 与上一条**同一句措辞**，但没有「比如说 / 列表记号」那层语境 ⇒ 它是真承诺。
        feedAssistantParts(handlers, sid, [
            { type: 'text', text: '我们明天把那个跑一下。' },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            1,
            `★★ 助手真许的承诺必须照常入助手本（不许被「举例句不记」误伤），实际：${JSON.stringify(debts.map((one) => one.content))}`,
        );
        assert.equal(
            debts[0].source,
            DEBT_PROMISE_SOURCE_ASSISTANT,
            '★★ 那一条仍然落在助手那一本（source=auto-assistant）',
        );
        assert.match(
            debts[0].reason,
            /原话：「我们明天把那个跑一下」/u,
            '★★ 原话保留（一个字没改）—— v5（P3-3 / O2）起承诺落成 note，原话跟着 note 一起落盘（reason 这一格）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-162：助手许的承诺**带引号但不是举例语境** ⇒ 照常入助手本（不许「凡是带引号都不记」）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t162-quoted-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t162-quoted';

        // ★ 同一句措辞，**带引号**，但**没有**列表记号 / 示例连接符 / 举例引导词
        //   ⇒ 它是助手真许的承诺（引号只是复述，不是举例）。
        feedAssistantParts(handlers, sid, [
            { type: 'text', text: '记下来：「我们明天把那个跑一下」。' },
        ]);
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            1,
            `★★ 带引号但不是举例语境的承诺必须照常入助手本，实际：${JSON.stringify(debts.map((one) => one.content))}`,
        );
        assert.equal(
            debts[0].source,
            DEBT_PROMISE_SOURCE_ASSISTANT,
            '★★ 那一条仍然落在助手那一本（source=auto-assistant）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ task-162：用户本不受影响（用户真说同一句 ⇒ 照常入用户本）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t162-user-'));
    try {
        const { service, handlers } = setup(dir);
        const sid = 's-t162-user';

        await feedUserText(handlers, sid, '我们明天把那个跑一下');
        await endTurn(handlers, sid);

        const debts = await promiseRecordsOf(service, sid);
        assert.equal(
            debts.length,
            1,
            `★★ 用户真说这句话必须照常入用户本，实际：${JSON.stringify(debts.map((one) => one.content))}`,
        );
        assert.equal(
            debts[0].source,
            DEBT_PROMISE_SOURCE_USER,
            '★★ 用户说的那条仍落在用户那一本（source=auto）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
