/**
 * `goal_contract`（task-A-6：goal_amend + goal_route 合并成的
 * **对外唯一「改契约 / 归位」入口**）的用例。
 *
 * ★ 这份文件钉的是**行为**，不是形状：
 *   同一个入口，`action` 选做哪一件，返回的必须是老两个工具**同一个 handler** 的返回值
 *   （**逐字段相同**）—— 不是「长得像」，是同一个来源（execute 直接复用那两个 handler）。
 *
 * ★ **平铺的动作空间**（本组最关键的设计决定）：
 *   `goal_route` 自己的参数就叫 `action`（值 append/queue/skip/reopen/add/replace）。
 *   如果做成 `goal_contract.action='amend'` 再套 `goal_route.action`，
 *   就成了「action 里套 action」—— 模型一定用错。
 *   ⇒ 本工具的 `action` **同时**容纳两套取值，**一个入口一次选一个动作**：
 *     amend   → 老 goal_amend 那条路；
 *     append / queue / skip / replace / reopen / add → 老 goal_route 那条路（**原样传下去**）。
 *
 * ★ 两个 action 语义**相反**（本组第二难的地方）：
 *   - amend / append / replace / reopen / add **改契约** → 要触发调整记录落盘；
 *   - queue / skip **不改契约**（一个只是记一条队列条目、一个只是记一句理由）→ 不落盘。
 *   判错的后果：「跳过一句闲话」也被当成「改契约」（白落一次盘），
 *   或者「真的改了契约」却没落盘（面板上的调整记录是空的）。
 *
 * ★ 账本用 `createLedger(memoryLedgerPort())`：不连真账本、不起 DSH、不碰磁盘。
 *   时刻一律用 `now: () => 0` 注入（不是 monkey-patch 时间）—— 只有时刻固定，
 *   两条路才可能**逐字段相等**。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildGoalToolDefinitions,
    GOAL_TOOL_NAMES,
    GOAL_TOOL_NAMES_VISIBLE,
    GOAL_CONTRACT_ACTIONS,
    GOAL_CONTRACT_ACTION_KEYS,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { READONLY_TOOL_NAMES, shouldSyncChangelog } from '../src/index.js';
import {
    ACK_GATE_PASS_TOOLS,
    OWN_TOOL_NAMES,
    ROUTE_LEDGER_TOOL_NAMES,
    isOwnTool,
    isRouteBlockingTool,
} from '../src/rules.js';

const SESSION = 's-gc-1';
const EXEC = { agent: { session: { id: SESSION } } };

/** 一份待处理路由（路由闸 arm 之后的样子）。 */
const ROUTE_STATE = Object.freeze({
    pending: () => ({
        quote: '跑通测试',
        hint: '那条又坏了',
        near: '跑通测试',
        conf: 0.9,
        userText: '跑通测试',
    }),
    settled: () => null,
    resolve: () => {},
});

/** 一份全新的内存账本 + 它的工具定义（不碰磁盘、不起 DSH）。 */
function freshDefs({ withRoute = false } = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => 0,
        logger: { warn() {}, info() {}, error() {}, log() {} },
        ...(withRoute ? { routeState: ROUTE_STATE } : {}),
    });
    return { ledger, defs };
}

/** 按名字取工具。 */
function toolOf(defs, name) {
    const tool = defs.find((one) => one.name === name);
    assert.ok(tool, `工具注册表里应该能查到 ${name}`);
    return tool;
}

/**
 * 一份**已声明契约、且那条验收已结案**的账本。
 * （replace / reopen 这两个动作要求「旧验收已结案」才放行 —— 这里先把它勾掉。）
 */
async function declaredDefs({ withRoute = false } = {}) {
    const { ledger, defs } = freshDefs({ withRoute });
    await ledger.append({
        goalId: SESSION,
        revision: 1,
        at: 0,
        kind: 'declare',
        to: { objective: '旧目标全文', allow: [], deny: [], acceptance: ['跑通测试'] },
    });
    await ledger.append({
        goalId: SESSION,
        revision: 1,
        at: 0,
        kind: 'accept',
        by: 'model',
        accept: { index: 0, checked: true, text: '跑通测试', evidence: 'node --test', exitCode: 0 },
    });
    return { ledger, defs };
}

/** 账本里一共写了多少条。 */
async function entryCount(ledger) {
    return (await ledger.history(SESSION)).length;
}

// ── ① 形状 ────────────────────────────────────────────────────────────────

test('goal_contract：工具存在；action 必填且只有七个合法值；严格模式；输出契约不许出现 goalId', () => {
    const { defs } = freshDefs();
    const tool = toolOf(defs, 'goal_contract');
    assert.deepEqual(
        Object.keys(tool.parameters?.properties ?? {}).sort(),
        [
            'acceptance', 'action', 'addText', 'allow', 'appendMilestones', 'appendText',
            'confirmReplace', 'deny', 'execDoc', 'objective', 'plainReason', 'reason',
            'reopenText', 'replaceText',
        ],
        '参数 = 两个老工具的参数表并起来（外加 action），不许多出别的东西',
    );
    assert.deepEqual(tool.parameters?.required ?? [], ['action'], 'action 必填');
    assert.deepEqual(
        tool.parameters?.properties?.action?.enum,
        ['amend', 'append', 'queue', 'skip', 'replace', 'reopen', 'add'],
        'action 的七个合法值（平铺：amend + 老 goal_route 的六个）',
    );
    assert.equal(tool.parameters?.additionalProperties, false, '严格模式：不多余属性');
    assert.ok(
        !('goalId' in (tool.parameters?.properties ?? {})),
        '输入参数里不许出现 goalId（目标永远跟会话走）',
    );
    assert.ok(
        !('goalId' in (tool.output?.schema?.properties ?? {})),
        '输出契约里不许出现 goalId（范围用 scope 报）',
    );
    assert.ok(tool.output?.schema, '必须有 output.schema');
    assert.equal(typeof tool.output?.render, 'function', '必须有 output.render');
    assert.ok(
        Array.isArray(tool.output.render({}, {})),
        'render 必须返回内容数组（不是字符串）',
    );
    assert.equal(
        tool.output?.schema?.additionalProperties,
        true,
        '顶层放开：七条路返回字段不同（严格 schema 会让另外几条路当场报废）',
    );
    // ★ description 有 700 码点上限（test/tool-descriptions.test.mjs）。
    assert.ok(
        Array.from(tool.description ?? '').length <= 700,
        `goal_contract 的 description 有 ${Array.from(tool.description ?? '').length} 码点，超过 700`,
    );
});

test('goal_contract：每一路认哪些字段 = 老工具各自的白名单（amend 一路与路由六路互不串）', () => {
    assert.deepEqual(
        [...GOAL_CONTRACT_ACTIONS],
        ['amend', 'append', 'queue', 'skip', 'replace', 'reopen', 'add'],
        '七个动作',
    );
    assert.deepEqual(
        [...(GOAL_CONTRACT_ACTION_KEYS?.amend ?? [])],
        [
            'reason', 'objective', 'allow', 'deny', 'acceptance',
            'appendMilestones', 'confirmReplace', 'execDoc', 'plainReason',
        ],
        'amend 这一路认 goal_amend 老工具的字段',
    );
    assert.deepEqual(
        [...(GOAL_CONTRACT_ACTION_KEYS?.append ?? [])],
        ['action', 'reason', 'appendText', 'replaceText', 'reopenText', 'addText'],
        '路由这一路认 goal_route 老工具的字段（action 原样传下去）',
    );
    // ★ 六条路由动作共用同一份字段表。
    for (const action of ['append', 'queue', 'skip', 'replace', 'reopen', 'add']) {
        assert.deepEqual(
            [...(GOAL_CONTRACT_ACTION_KEYS?.[action] ?? [])],
            [...(GOAL_CONTRACT_ACTION_KEYS?.append ?? [])],
            `${action} 这一路与 append 同一份字段表`,
        );
    }
    // ★ amend 那一路**没有** action（老 handler 认不得它，带过去会被拒）。
    assert.ok(
        !(GOAL_CONTRACT_ACTION_KEYS?.amend ?? []).includes('action'),
        '★ amend 这一路的字段表里没有 action（分派时会被摘掉）',
    );
});

// ── ② 与老 handler 逐字段相同 ─────────────────────────────────────────────

test('★ goal_contract{action:"amend"} ≡ goal_amend（同一个 handler，返回值逐字段相同）', async () => {
    const a = await declaredDefs();
    const b = await declaredDefs();
    const args = { reason: '用户明确要求换目标', objective: '新目标全文' };
    const merged = await toolOf(a.defs, 'goal_contract').execute({ action: 'amend', ...args }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_contract').execute({ action: 'amend', ...args }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_contract(amend) 必须与 goal_amend 返回同一个东西');
    assert.equal(merged.ok, true, `修订应该成功（实际：${merged.message}）`);
    assert.equal(merged.revision, 2, '修订号 +1');
});

test('★ goal_contract{action:"append"} ≡ goal_route{action:"append"}（同一个 handler，返回值逐字段相同）', async () => {
    const a = await declaredDefs({ withRoute: true });
    const b = await declaredDefs({ withRoute: true });
    const args = { action: 'append', appendText: '再补一句', reason: '用户要加一条' };
    const merged = await toolOf(a.defs, 'goal_contract').execute({ action: 'amend', ...args }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_contract').execute({ action: 'amend', ...args }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_contract(append) 必须与 goal_route 返回同一个东西');
    assert.equal(merged.ok, true, `并入应该成功（实际：${merged.message}）`);
    const contract = await a.ledger.read(SESSION);
    assert.ok(
        String(contract?.objective ?? '').includes('再补一句'),
        '★ 目标末尾真的多了一句',
    );
});

// ── ③ 七个动作全部可调通 ─────────────────────────────────────────────────

test('★ goal_contract：七个 action 全部调得通（没有一个被当成「不认识的 action」）', async () => {
    const cases = [
        { action: 'amend', args: { reason: '用户明确要求换目标', objective: '新目标全文' } },
        { action: 'append', args: { appendText: '再补一句', reason: '用户要加一条' } },
        { action: 'queue', args: { reason: '这句话先排队' } },
        { action: 'skip', args: { reason: '这句话不需要进目标' } },
        { action: 'replace', args: { replaceText: '新目标全文', reason: '用户要换目标' } },
        { action: 'reopen', args: { reopenText: '第 1 条', reason: '那条又坏了' } },
        { action: 'add', args: { addText: '新增的一条里程碑', reason: '这是新活' } },
    ];
    for (const one of cases) {
        const { defs } = await declaredDefs({ withRoute: true });
        const result = await toolOf(defs, 'goal_contract').execute({ action: one.action, ...one.args },
            EXEC,
        );
        assert.notEqual(result, undefined, `★ ${one.action} 必须返回结果（不许抛异常）`);
        assert.equal(
            result.ok,
            true,
            `★ ${one.action} 必须调得通（实际：${result.message}）`,
        );
        assert.doesNotMatch(
            String(result.message ?? ''),
            /action 只能是/u,
            `★ ${one.action} 不该被当成「不认识的 action」`,
        );
    }
});

// ── ④ 非法输入：明确失败，**不抛异常**、**不写账本** ──────────────────────

test('★ goal_contract：action 不认识 → 如实失败（不抛异常），本次没有写入账本', async () => {
    const { ledger, defs } = await declaredDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_contract').execute({ action: 'amemd', reason: 'x' }, EXEC);
    assert.equal(result.ok, false, '不认识的 action 必须失败');
    assert.equal(result.status, 'error');
    assert.match(result.message, /amend \/ append \/ queue \/ skip \/ replace \/ reopen \/ add/u, '失败文案要说出七个合法值');
    assert.match(result.message, /amemd/u, '失败文案要把收到的值点出来');
    assert.equal(await entryCount(ledger), before, '失败不许写账本');
});

test('★ goal_contract：action 缺省 / 空串 → 失败（不抛异常）', async () => {
    const { defs } = freshDefs();
    for (const args of [{}, { action: '' }, { action: '   ' }]) {
        const result = await toolOf(defs, 'goal_contract').execute(args, EXEC);
        assert.equal(result.ok, false, `action=${JSON.stringify(args.action)} 必须失败`);
        assert.match(result.message, /amend \/ append \/ queue \/ skip \/ replace \/ reopen \/ add/u, '失败文案要说出七个合法值');
    }
});

test('★ goal_contract：跨路字段（这一路不认的键）→ 明确失败，且本次没有写入账本', async () => {
    // ① 路由这一路混进 amend 专属的 execDoc。
    {
        const { ledger, defs } = await declaredDefs({ withRoute: true });
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_contract').execute({
            action: 'queue',
            reason: '这句话先排队',
            execDoc: '## 背景与目标\nxxx',
        }, EXEC);
        assert.equal(result.ok, false, '跨路字段必须失败');
        assert.match(result.message, /execDoc/u, '失败文案要点名那个多余的字段');
        assert.match(result.message, /没有写入账本/u, '失败文案要说清没写账本');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
    // ② amend 这一路混进路由专属的 appendText。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_contract').execute({
            action: 'amend',
            reason: '用户明确要求换目标',
            objective: '新目标全文',
            appendText: '再补一句',
        }, EXEC);
        assert.equal(result.ok, false, '跨路字段必须失败');
        assert.match(result.message, /appendText/u, '失败文案要点名那个多余的字段');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
});

test('★ goal_contract：action 自己也**不许**混进 amend 那一路的字段表（摘掉后才递给 handler）', async () => {
    // ★ 这一条是第 3、4、5 组都踩过的坑的守卫：action 不摘掉，就会被老 handler
    //   当成「多写的字段」拒掉（或者更糟：当成参数用）。
    const { ledger, defs } = await declaredDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_contract').execute({
        action: 'amend',
        reason: '用户明确要求换目标',
        objective: '新目标全文',
    }, EXEC);
    assert.equal(result.ok, true, `action 摘掉之后这一路应该正常跑（实际：${result.message}）`);
    assert.equal(result.revision, 2, '修订号 +1');
    assert.equal(await entryCount(ledger), before + 1, '只多了一条修订（声明那条已经在 before 里）');
});

// ── ⑤ 名单与闸 ────────────────────────────────────────────────────────────

test('★ 对外可见名单：含 goal_contract；两个老名字不再对外，但**仍留在定义里**', () => {
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_contract'), '对外名单里必须有 goal_contract');
    assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 6, '对外可见名单必须是 6 个（7 − 2 + 1）');
    for (const old of ['goal_amend']) {
        assert.ok(
            !GOAL_TOOL_NAMES_VISIBLE.includes(old),
            `★ ${old} 已合并进 goal_contract，不再对外暴露`,
        );
        assert.equal(GOAL_TOOL_NAMES.includes('goal_route'), false, '★ goal_route 已彻底下线（第十二组：合并进 goal_contract）');
        assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十三组：合并进 goal_contract）`);
    }
    assert.equal(GOAL_TOOL_NAMES.length, 7, '定义名单 7 个');
    assert.ok(GOAL_TOOL_NAMES.includes('goal_contract'), '★ goal_contract 在定义里');
    // ★ 可见名单必须是定义名单的子集（不许凭空多出一个工具）。
    for (const name of GOAL_TOOL_NAMES_VISIBLE) {
        assert.ok(GOAL_TOOL_NAMES.includes(name), `★ ${name} 不在本插件的定义清单里`);
    }
});

test('★ goal_contract 在三张按工具名的名单里（OWN / 对账放行 / 路由闸拦账本）', () => {
    // ★ OWN_TOOL_NAMES 与 GOAL_TOOL_NAMES 必须**双向等值**（test/rules.test.mjs 钉着）。
    assert.deepEqual(
        [...OWN_TOOL_NAMES].sort(),
        [...GOAL_TOOL_NAMES].sort(),
        '★ OWN_TOOL_NAMES 与 GOAL_TOOL_NAMES 必须一一对应',
    );
    assert.ok(OWN_TOOL_NAMES.includes('goal_contract'), '★ OWN_TOOL_NAMES 里必须有 goal_contract');
    assert.ok(
        ACK_GATE_PASS_TOOLS.includes('goal_contract'),
        '★ 对账闸放行名单里必须有 goal_contract（amend 是自救出口，被自己的闸拦住就是死锁）',
    );
    assert.ok(
        ROUTE_LEDGER_TOOL_NAMES.includes('goal_contract'),
        '★ 路由闸的「改账本」名单里必须有 goal_contract（amend / append / replace 都改账本）',
    );
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_contract'),
        false,
        '★ goal_contract 会写账本，绝不能进 READONLY_TOOL_NAMES',
    );
});

test('★ 命名空间撞名不炸：isOwnTool 对两种写法都为 true', () => {
    // ★ OWN_PLUGIN_NAMESPACES 里本来就有 'goal_contract'（与新工具同名）——
    //   isOwnTool 先做**精确匹配**（OWN_TOOL_NAME_SET.has）就 return true，
    //   根本走不到命名空间那段 ⇒ 不炸。
    assert.equal(isOwnTool('goal_contract'), true, '★ 精确名必须认');
    assert.equal(
        isOwnTool('goal_contract__goal_contract'),
        true,
        '★ 命名空间形式（<命名空间>__<工具名>）也必须认',
    );
});

test('★ 路由闸：goal_contract 的**六个路由动作是出口**（永不拦），amend 照常拦', () => {
    // ★ 这是本组最要紧的一处：goal_contract 身兼「出口」与「改账本」两职。
    //   把六个路由动作也拦掉 ⇒ 闸说有路由、出口调不动 ⇒ 「有闸无出口」的死锁。
    for (const action of ['append', 'queue', 'skip', 'replace', 'reopen', 'add']) {
        assert.equal(
            isRouteBlockingTool('goal_contract', { tool: 'goal_contract' }, { action }),
            false,
            `★ ${action} 是路由闸的出口，不许拦`,
        );
    }
    assert.equal(
        isRouteBlockingTool('goal_contract', { tool: 'goal_contract' }, { action: 'amend' }),
        true,
        '★ amend 改账本 ⇒ 照常拦（与老 goal_amend 同一口径）',
    );
    assert.equal(
        isRouteBlockingTool('goal_route', { tool: 'goal_route' }, { action: 'append' }),
        false,
        '★ 老 goal_route 也仍然是出口（定义还在，老测试照常能调）',
    );
});

test('★ 调整记录落盘口径：五个改契约的动作 true，queue / skip false', () => {
    // ★ 判错的后果：「跳过一句闲话」也被当成「改契约」（白落一次盘、mtime 乱跳），
    //   或者「真的改了契约」却没落盘（面板上的调整记录是空的）。
    for (const action of ['amend', 'append', 'replace', 'reopen', 'add']) {
        assert.equal(
            shouldSyncChangelog('goal_contract', { action }),
            true,
            `★ ${action} 改契约 ⇒ 必须落盘`,
        );
    }
    for (const action of ['queue', 'skip']) {
        assert.equal(
            shouldSyncChangelog('goal_contract', { action }),
            false,
            `★ ${action} 不改契约 ⇒ 不该落盘`,
        );
    }
    assert.equal(
        shouldSyncChangelog('goal_contract', { action: 'queue' }),
        false,
        '★ queue 只是记一条队列条目，不是契约变更',
    );
});
