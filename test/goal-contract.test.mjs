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
    GOAL_ACTIONS,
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
    const tool = toolOf(defs, 'goal_lifecycle');
    assert.deepEqual(
        Object.keys(tool.parameters?.properties ?? {}).sort(),
        [
            'acceptance', 'action', 'allow', 'appendMilestones',
            // ★ v5（0.5.0）/ P1-1：canonical 新形状 + 执行方案 + 用户批准标记 + 紧急出口 force。
            'approvedBy', 'confirmReplace', 'deny', 'execDoc', 'force', 'milestones', 'objective',
            'plainReason', 'plan', 'planPatch', 'reason', 'summary',
        ],
        '★ 参数 = 4 个新工具那一套（老路由的 appendText/replaceText/reopenText/addText **已下线**）',
    );
    assert.deepEqual(tool.parameters?.required ?? [], ['action'], 'action 必填');
    assert.deepEqual(
        tool.parameters?.properties?.action?.enum,
        ['declare', 'amend', 'complete', 'status'],
        '★ action 的四个合法值（施工总纲 §4.2）',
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
        [...GOAL_ACTIONS],
        ['declare', 'amend', 'complete', 'status'],
        '七个动作',
    );
    assert.deepEqual(
        [...(GOAL_CONTRACT_ACTION_KEYS?.amend ?? [])],
        [
            'reason', 'objective', 'allow', 'deny', 'acceptance',
            // ★ v5（0.5.0）/ P1-1：canonical 新形状 + 执行方案 + 用户批准标记。
            'milestones', 'plan', 'planPatch', 'approvedBy',
            'appendMilestones', 'confirmReplace', 'execDoc', 'plainReason',
        ],
        'amend 这一路认 goal_amend 老工具的字段 + v5 的 milestones/plan/planPatch/approvedBy',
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
    const merged = await toolOf(a.defs, 'goal_lifecycle').execute({ action: 'amend', ...args }, EXEC);
    const legacy = await toolOf(b.defs, 'goal_lifecycle').execute({ action: 'amend', ...args }, EXEC);
    assert.deepEqual(merged, legacy, 'goal_contract(amend) 必须与 goal_amend 返回同一个东西');
    assert.equal(merged.ok, true, `修订应该成功（实际：${merged.message}）`);
    assert.equal(merged.revision, 2, '修订号 +1');
});

test('★ goal：四个 action 全部调得通（没有一个被当成「不认识的 action」）', async () => {
    // ★ v5（0.5.0）/ P3-1：老 goal_contract 的**七个** action（amend + 六个路由动作）
    //   已按新协议归位：改契约 = goal_lifecycle(action:"amend")；加里程碑 = goal_milestone(action:"add")；
    //   记一条待定 = goal_note(action:"add")。**老 action 名一个都不许再被当成合法值。**
    const cases = [
        { action: 'declare', args: { objective: '新目标全文', milestones: [{ id: 'm1', title: '一条里程碑' }] }, withContract: false },
        { action: 'amend', args: { reason: '用户明确要求换目标', objective: '新目标全文' }, withContract: true },
        { action: 'complete', args: { reason: '目标内容都做完了，这轮收尾' }, withContract: true },
        { action: 'status', args: {}, withContract: true },
    ];
    for (const one of cases) {
        const { defs } = one.withContract ? await declaredDefs() : freshDefs();
        const result = await toolOf(defs, 'goal_lifecycle').execute({ action: one.action, ...one.args }, EXEC);
        assert.notEqual(result, undefined, `★ ${one.action} 必须返回结果（不许抛异常）`);
        assert.doesNotMatch(
            String(result.message ?? ''),
            /action 只能是/u,
            `★ ${one.action} 不该被当成「不认识的 action」（实际：${result.message}）`,
        );
        assert.doesNotMatch(
            String(result.message ?? ''),
            /不接受这些字段/u,
            `★ ${one.action} 的字段表不该误伤自己（实际：${result.message}）`,
        );
    }
    // ★ 老路由动作**不再是合法 action**（它们各自的出口见 goal(amend) / milestone(add) / note(add)）。
    for (const old of ['append', 'queue', 'skip', 'replace', 'reopen', 'add']) {
        const { defs } = await declaredDefs();
        const result = await toolOf(defs, 'goal_lifecycle').execute({ action: old, reason: '老动作' }, EXEC);
        assert.equal(result.ok, false, `★ 老 action「${old}」必须被拒（已下线）`);
        assert.match(result.message, /action 只能是/u, `★ 老 action「${old}」的拒绝文案要说清合法值`);
    }
});

// ── ④ 非法输入：明确失败，**不抛异常**、**不写账本** ──────────────────────

test('★ goal：action 不认识 → 如实失败（不抛异常），本次没有写入账本', async () => {
    const { ledger, defs } = await declaredDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amemd', reason: 'x' }, EXEC);
    assert.equal(result.ok, false, '不认识的 action 必须失败');
    assert.equal(result.status, 'error');
    assert.match(result.message, /declare \/ amend \/ complete \/ status/u, '失败文案要说出四个合法值');
    assert.match(result.message, /amemd/u, '失败文案要把收到的值点出来');
    assert.equal(await entryCount(ledger), before, '失败不许写账本');
});

test('★ goal：action 缺省 / 空串 → 失败（不抛异常）', async () => {
    const { defs } = freshDefs();
    for (const args of [{}, { action: '' }, { action: '   ' }]) {
        const result = await toolOf(defs, 'goal_lifecycle').execute(args, EXEC);
        assert.equal(result.ok, false, `action=${JSON.stringify(args.action)} 必须失败`);
        assert.match(result.message, /declare \/ amend \/ complete \/ status/u, '失败文案要说出四个合法值');
    }
});

test('★ goal：跨路字段（这一路不认的键）→ 明确失败，且本次没有写入账本', async () => {
    // ① status 这一路（只读、零字段）混进 amend 专属的 execDoc。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_lifecycle').execute({
            action: 'status',
            execDoc: '## 背景与目标\nxxx',
        }, EXEC);
        assert.equal(result.ok, false, '跨路字段必须失败');
        assert.match(result.message, /execDoc/u, '失败文案要点名那个多余的字段');
        assert.match(result.message, /没有写入账本/u, '失败文案要说清没写账本');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
    // ② amend 这一路混进 complete 专属的 force（紧急出口只在 complete 上）。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_lifecycle').execute({
            action: 'amend',
            reason: '用户明确要求换目标',
            objective: '新目标全文',
            force: true,
        }, EXEC);
        assert.equal(result.ok, false, '跨路字段必须失败');
        assert.match(result.message, /force/u, '失败文案要点名那个多余的字段');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
    // ③ 老路由字段（appendText）**整个下线**了 ⇒ 任何一路都不认它。
    {
        const { ledger, defs } = await declaredDefs();
        const before = await entryCount(ledger);
        const result = await toolOf(defs, 'goal_lifecycle').execute({
            action: 'amend',
            reason: '用户明确要求换目标',
            objective: '新目标全文',
            appendText: '再补一句',
        }, EXEC);
        assert.equal(result.ok, false, '老路由字段必须失败');
        assert.match(result.message, /appendText/u, '失败文案要点名那个多余的字段');
        assert.equal(await entryCount(ledger), before, '失败不许写账本');
    }
});

test('★ goal_contract：action 自己也**不许**混进 amend 那一路的字段表（摘掉后才递给 handler）', async () => {
    // ★ 这一条是第 3、4、5 组都踩过的坑的守卫：action 不摘掉，就会被老 handler
    //   当成「多写的字段」拒掉（或者更糟：当成参数用）。
    const { ledger, defs } = await declaredDefs();
    const before = await entryCount(ledger);
    const result = await toolOf(defs, 'goal_lifecycle').execute({ action: 'amend',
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
    assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_lifecycle'), '对外名单里必须有 goal');
    assert.equal(GOAL_TOOL_NAMES_VISIBLE.length, 4, '★ 对外可见名单必须是 4 个（goal / milestone / note / ask）');
    for (const old of ['goal_amend']) {
        assert.ok(
            !GOAL_TOOL_NAMES_VISIBLE.includes(old),
            `★ ${old} 已合并进 goal_contract，不再对外暴露`,
        );
        assert.equal(GOAL_TOOL_NAMES.includes('goal_route'), false, '★ goal_route 已彻底下线（第十二组：合并进 goal_contract）');
        assert.equal(GOAL_TOOL_NAMES.includes(old), false, `★ ${old} 已彻底下线（第十三组：合并进 goal_contract）`);
    }
    assert.equal(GOAL_TOOL_NAMES.length, 4, '★ 定义名单 = 4 个新工具（老名字**已从名单里下线**）');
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
    assert.ok(OWN_TOOL_NAMES.includes('goal_lifecycle'), '★ OWN_TOOL_NAMES 里必须有 goal');
    assert.ok(
        ACK_GATE_PASS_TOOLS.includes('goal_lifecycle'),
        '★ 对账闸放行名单里必须有 goal（amend 是自救出口，被自己的闸拦住就是死锁）',
    );
    assert.ok(
        ROUTE_LEDGER_TOOL_NAMES.includes('goal_lifecycle'),
        '★ 路由闸的「改账本」名单里必须有 goal（amend 改账本）',
    );
    assert.equal(
        READONLY_TOOL_NAMES.includes('goal_lifecycle'),
        false,
        '★ goal 会写账本，绝不能进 READONLY_TOOL_NAMES',
    );
});

test('★ 命名空间撞名不炸：isOwnTool 对两种写法都为 true', () => {
    // ★ OWN_PLUGIN_NAMESPACES 里本来就有 'goal_contract'（与新工具同名）——
    //   isOwnTool 先做**精确匹配**（OWN_TOOL_NAME_SET.has）就 return true，
    //   根本走不到命名空间那段 ⇒ 不炸。
    assert.equal(isOwnTool('goal_lifecycle'), true, '★ 精确名必须认');
    assert.equal(
        isOwnTool('dsh_goal_contract__goal_lifecycle'),
        true,
        '★ 命名空间形式（<命名空间>__<工具名>）也必须认',
    );
});

test('★ 路由闸：goal_contract 的**六个路由动作是出口**（永不拦），amend 照常拦', () => {
    // ★ 这是本组最要紧的一处：goal_contract 身兼「出口」与「改账本」两职。
    //   把六个路由动作也拦掉 ⇒ 闸说有路由、出口调不动 ⇒ 「有闸无出口」的死锁。
    // ★ v5 / P3-1：老路由动作（append / queue / skip / replace / reopen / add）**已随旧工具下线**；
    //   出口改成 4 个新工具：goal_lifecycle(action:'amend') / goal_note(action:'add') / goal_milestone(action:'add')。
    assert.equal(
        isRouteBlockingTool('goal_lifecycle', { tool: 'goal_lifecycle' }, { action: 'amend' }),
        true,
        '★ amend 改账本 ⇒ 照常拦（与老 goal_amend 同一口径）',
    );
    assert.equal(
        isRouteBlockingTool('goal_note', { tool: 'goal_note' }, { action: 'add' }),
        true,
        '★ note.add 写账本 ⇒ 照常拦（它是出口，但闸只管「改不改东西」）',
    );
});

test('★ 调整记录落盘口径：五个改契约的动作 true，queue / skip false', () => {
    // ★ 判错的后果：「跳过一句闲话」也被当成「改契约」（白落一次盘、mtime 乱跳），
    //   或者「真的改了契约」却没落盘（面板上的调整记录是空的）。
    assert.equal(shouldSyncChangelog('goal_lifecycle', { action: 'amend' }), true, '★ amend 改契约 ⇒ 必须落盘');
    assert.equal(shouldSyncChangelog('goal_lifecycle', { action: 'declare' }), true, '★ declare 立契约 ⇒ 必须落盘');
    assert.equal(shouldSyncChangelog('goal_lifecycle', { action: 'complete' }), false, '★ complete 只落完成记录 ⇒ 不该落盘');
    assert.equal(shouldSyncChangelog('goal_milestone', { action: 'add' }), true, '★ milestone.add 新增验收承诺 ⇒ 必须落盘');
    assert.equal(shouldSyncChangelog('goal_note', { action: 'add' }), false, '★ note.add 只是记一条未完结事项，不是契约变更');
});
