/**
 * ★★ t55 / t56：合并闸（占用看板）+ 文案可照抄 + 写锁改观察。
 *
 * 用户原话（口径来源）：
 *   ①「锁的方案可以不用了，就用这套主代理干活/派活前先看占用面板吧，然后每次干活/派活也要在
 *      占用面板记一笔，干完还得记得清掉。」
 *   ②「能不能优化下？里面有什么自动化的空间吗？」
 *   ③「最好合并 goal_ack…我经常看到 goal_ack 反复试了几次才搞对。」
 *
 * 本文件的验收重点：**提示里的命令必须真能照抄成功**（上一版写的是 `goal_ack({goalId, note})`，
 * 那个签名根本不存在 —— 这就是「试几次才搞对」的直接原因）。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { resetBoardClaims } from '../src/tools.js';

// ★★ t60：登记表是**模块级 Map**，用例之间必须自己清干净，否则全量跑会串味。
test.beforeEach(() => { resetBoardClaims(); });
test.afterEach(() => { resetBoardClaims(); });

import { apply, readOccupancyHints } from '../src/index.js';
import {
    ACK_GATE_PASS_TOOLS,
    CONTRACT_CLAIM_TOOL_NAME,
    BOARD_GATE_MIN_ACTIVE_SESSIONS,
    ackGateNextStep,
    boardGateNextStep,
    shouldEnforceBoardGate,
} from '../src/rules.js';
import {
    SETTLE_ALLOWED_KEYS,
    buildGoalToolDefinitions,
    readBoardClaims,
    registerBoardClaim,
    releaseBoardClaim,
} from '../src/tools.js';
import { readLocksPayload } from '../src/state-route.js';

/** 造一个能挂 handler 的假 ctx（和 lock-conflict.test.mjs 同一套写法）。
 *  ★ t56：顺便把 `tools.register` 收到的定义收集起来 —— 这是「工具表里真实可调」的证据来源。
 */
function makeHarness(stateDir, options = {}) {
    const handlers = new Map();
    const registered = [];
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        // ★★ t61：让用例能注入假的宿主 agents 服务（会话谱系 `header.parentSession` 从这里来）。
        get: (name) => (name === 'agents' ? (options.agents ?? null) : null),
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => { registered.push(definition); return () => {}; },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    }, { stateDir });
    // ★ 让老调用点（handlers.get(...)）继续能用，同时把注册到的定义挂在同一个对象上。
    handlers.registered = registered;
    return handlers;
}

test('★★★ t55 文案：ackGateNextStep 的示例必须是**真实签名**（只有 reason）', () => {
    const text = ackGateNextStep();
    assert.match(text, /goal_claim\(\{ reason: "已理解用户这一轮的诉求，按这个口径继续" \}\)/u,
        '★ 必须给真实签名：只有 reason 一个必填参数（goal_claim 才是真机注册的对外入口）');
    assert.equal(/goalId/u.test(text), false, '★ 不许再出现不存在的 goalId');
    assert.equal(/\bnote:/u.test(text), false, '★ 不许再出现不存在的 note 参数');
    assert.equal(/仅提示，不拦截/u.test(text), false, '★ 不许再写「仅提示、不拦截」');
    assert.equal(/照常执行/u.test(text), false, '★ 不许再写「照常执行」');
    assert.deepEqual(SETTLE_ALLOWED_KEYS, ['id', 'how', 'why'], '（对照组：别的工具签名长什么样）');
});

test('★★★ t55/t56 合并闸文案：一条命令，参数齐全，能照抄成功', () => {
    assert.equal(CONTRACT_CLAIM_TOOL_NAME, 'goal_claim');
    const text = boardGateNextStep({ tool: 'write' });
    assert.match(text, /goal_claim\(\{ repo: "<仓库绝对路径>", scope: \["<你要动的文件或目录>"\] \}\)/u,
        '★ 只能给这一条命令，且参数齐全能照抄');
    assert.match(text, /一条命令同时完成对账 \+ 看板 \+ 登记占用/u, '要说清「一条就够」');
    assert.equal(/goal_ack\(/u.test(text), false, '★ 合并闸的提示里不许再要求另调 goal_ack');
    assert.equal(ACK_GATE_PASS_TOOLS.includes('goal_claim'), true, 'goal_claim 必须在放行名单里');
});

test('★★ t55 多会话才拦：单会话必须完全无感', () => {
    assert.equal(BOARD_GATE_MIN_ACTIVE_SESSIONS, 2);
    assert.equal(shouldEnforceBoardGate({ activeSessions: 1 }), false, '★ 单会话不许拦');
    assert.equal(shouldEnforceBoardGate({ activeSessions: 0 }), false);
    assert.equal(shouldEnforceBoardGate({ activeSessions: 2 }), true, '多会话同时活动才启用');
    assert.equal(shouldEnforceBoardGate({}), false, '拿不到活跃数就按不拦处理（不误伤）');
});

test('★★★ t56 真实 handler：goal_contract_claim 一次调用返回 acked + board + claimed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-tool-'));
    try {
        // ★ 走**真实注册路径**：`apply()` 会把工具定义交给 `ctx.tools.register`，
        //   我把它收集下来直接调 —— 这就是「工具表里真实可调」的证据。
        const { registered } = makeHarness(dir);
        // ★★★ task-A-1：对外入口已合并成 `goal_claim`（`goal_ack` + `goal_contract_claim` 合一个）。
        //   老名字不再进真机的工具表，所以这里找的是**真机真正注册**的那个名字。
        const tool = registered.find((item) => item.name === 'goal_claim');
        assert.ok(tool, '★ goal_claim 必须被真的注册（否则提示里的命令抄了就报未知工具）');
        // ★ inputSchema 与实现逐字段一致：reason 必填 string、repo 可选 string、scope 可选 string[]、note 可选 string。
        assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['note', 'reason', 'repo', 'scope']);
        assert.deepEqual([...tool.parameters.required].sort(), ['reason']);
        assert.equal(tool.parameters.properties.reason.type, 'string');
        assert.equal(tool.parameters.properties.repo.type, 'string');
        assert.equal(tool.parameters.properties.scope.type, 'array');
        assert.equal(tool.parameters.properties.scope.items.type, 'string');
        assert.equal(tool.parameters.properties.note.type, 'string');
        // ★ output 契约必须是 {schema, render}（裸 schema 会让工具静默消失）。
        assert.ok(tool.output && tool.output.schema && typeof tool.output.render === 'function');

        // ★ 按拒绝文案里那条命令**原样**调用一次（给了 repo ⇒ 走合并闸那条路）。
        const result = await tool.execute({ action: 'amend', reason: '登记这次要动的范围', repo: dir, scope: ['src/a.js'] }, { sessionId: 'sess-t56' });
        assert.equal(result.ok, true);
        assert.equal(result.acked, true, '★ 一次调用必须同时完成对账');
        assert.equal(Array.isArray(result.board.occupations), true, '★ 要返回看板');
        assert.equal(result.board.occupations.some((row) => row.sessionId === 'sess-t56'), true, '登记要出现在看板上');
        assert.deepEqual(result.claimed, { repo: dir, scope: ['src/a.js'] }, '★ 要返回登记内容');
        // ★ 调用之后，本会话本轮写调用必须放行。
        const pre = makeHarness(dir).get('tools/pre-execute');
        assert.equal(await pre({
            name: 'write', args: { file_path: path.join(dir, 'after.txt') }, agent: { session: { id: 'sess-t56' } },
        }, async () => undefined), undefined, '★ claim 过之后必须放行');
        releaseBoardClaim('sess-t56');
    } finally {
        releaseBoardClaim('sess-t56');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t62 看板闸：多会话且别人占着同一文件 → 放行 + 给一条占用提示（不再拦）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-gate-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const write = (id) => pre(
            { name: 'write', args: { file_path: path.join(dir, 'x.txt') }, agent: { session: { id } } },
            async () => undefined,
        );

        assert.equal(await write('sess-gate-1'), undefined, '★ activeSessions=1 时必须放行');
        // 让「别的会话」先认领这个占用（走看板登记这条线），再让本会话去写同一文件。
        registerBoardClaim('sess-gate-1', dir, ['x.txt']);
        const result = await write('sess-gate-2');
        // ★★ t62：看板闸**不再拦写文件**（用户口径：别挡路，但要留下占用痕迹）。
        assert.equal(result, undefined, '★★ 多会话 + 别人占着 → 照常放行（不许 deny）');
        assert.notEqual(result?.kind, 'deny', '★★ 绝不能是 deny');
        // ★ 留痕：给一条占用提示（谁占着、什么时候占的）。
        assert.equal(readOccupancyHints('sess-gate-2').length >= 1, true, '★ 必须给一条占用提示');
        assert.match(readOccupancyHints('sess-gate-2').join('\n'), /sess-gate-1/u, '★ 提示里必须点名占用者');

        registerBoardClaim('sess-gate-2', dir, ['x.txt']);
        assert.equal(await write('sess-gate-2'), undefined, '★ claim 之后必须放行');
    } finally {
        // ★ 这条用例自己登记过 sess-gate-1，必须清掉：登记表是**进程内共享**的，
        //   留一条别人的 claim 会让后面的用例被看板闸误拦（t59 加用例后暴露出来的串味）。
        releaseBoardClaim('sess-gate-1');
        releaseBoardClaim('sess-gate-2');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t55 写锁改观察：跨会话写同一文件返回 undefined（只记账，不拒绝）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-claim-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'shared.txt');
        const call = (id) => pre(
            { name: 'write', args: { file_path: target }, agent: { session: { id } } },
            async () => undefined,
        );

        await call('sess-claim-A');
        assert.equal(await call('sess-claim-B'), undefined, '★★ t55：不再 deny（写锁拒绝行为已移除）');
        assert.equal(readLocksPayload().waiting.length >= 1, true, '★ 但观察记录要在');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** ★ 读账本里所有记录的 goalId：只看**内容**（JSON.parse 之后），不绑死落盘的缩进/紧凑格式。
 *  ★ S2b：宿主没有 storage-domain 时账本退化成**分片**后端 —— 账本落在
 *    <ledgerDir>/ledger/<goalId>.jsonl（一行一条 entry）；老的整本 <ledgerDir>/ledger.json
 *    仍然兼容（显式指定时才会出现）。两种布局都按**内容**读 goalId。
 */
function readLedgerGoalIds(ledgerDir) {
    const shardDir = path.join(ledgerDir, 'ledger');
    if (fs.existsSync(shardDir)) {
        const entries = [];
        for (const name of fs.readdirSync(shardDir)) {
            if (!name.endsWith('.jsonl')) continue;
            const raw = fs.readFileSync(path.join(shardDir, name), 'utf8');
            for (const line of raw.split('\n')) {
                if (line.trim() === '') continue;
                entries.push(JSON.parse(line));
            }
        }
        return entries
            .map((entry) => entry && entry.goalId)
            .filter((value) => value !== undefined && value !== null);
    }
    const ledgerFile = path.join(ledgerDir, 'ledger.json');
    if (!fs.existsSync(ledgerFile)) return [];
    const raw = fs.readFileSync(ledgerFile, 'utf8').trim();
    if (raw === '') return [];
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed) ? parsed : Object.values(parsed).flat();
    return entries
        .map((entry) => entry && entry.goalId)
        .filter((value) => value !== undefined && value !== null);
}

test('★★★ t59 会话 id 走 goalIdOf：登记进看板 + 账本 goalId 是本会话（不是 unknown）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sid-'));
    try {
        const handlers = makeHarness(dir);
        const tool = handlers.registered.find((item) => item.name === 'goal_claim');
        assert.ok(tool, '必须先注册到 goal_claim');
        // ★ 真实执行上下文形状：会话 id 在 `exec.agent.session.id`（goalIdOf 就是这么读的）。
        const result = await tool.execute({ action: 'amend', repo: dir, scope: ['src/ledger.js'] }, { agent: { session: { id: 'sess-t59' } } });
        assert.equal(result.ok, true, '★ 有会话 id 时必须成功');
        assert.equal(result.acked, true, '★ 对账必须真的记下');
        // ★ 登记生效：看板里能看到自己。
        assert.equal(
            result.board.occupations.some((row) => row.sessionId === 'sess-t59'),
            true,
            '★★ 看板 occupations 里必须能看到本会话自己（t59 之前这里是空的）',
        );
        // ★ 对账生效：账本里新增记录的 goalId 必须是本会话，不是 unknown。
        // ★ S2b：退化端口已换成**分片**后端 —— 账本落在 <dir>/ledger/<goalId>.jsonl。
        const shardDir = path.join(dir, 'ledger');
        const legacyLedgerFile = path.join(dir, 'ledger.json');
        assert.equal(
            fs.existsSync(shardDir) || fs.existsSync(legacyLedgerFile),
            true,
            '账本文件应该被写出来',
        );
        // ★ 断言只看**内容**（JSON.parse 之后的 goalId），不绑死落盘格式：
        //   账本落盘改成紧凑 JSON / 分片 jsonl 后，原始文本正则断言会误伤（落盘格式不是这条用例的考点）。
        const goalIds = readLedgerGoalIds(dir);
        assert.equal(goalIds.includes('sess-t59'), true, '★ 账本记录的 goalId 必须是本会话 id');
        assert.equal(goalIds.includes('unknown'), false, '★ 不许再出现 goalId=unknown 的脏记录');
        releaseBoardClaim('sess-t59');
    } finally {
        releaseBoardClaim('sess-t59');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t59 拿不到会话 id：返回 ok:false，且账本条目一条都不增加', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-nosid-'));
    try {
        const handlers = makeHarness(dir);
        const tool = handlers.registered.find((item) => item.name === 'goal_claim');
        const ledgerFile = path.join(dir, 'ledger.json');
        const shardDir = path.join(dir, 'ledger');
        const countEntries = () => {
            // ★ S2b：分片布局下「一条记录」= 一个 <goalId>.jsonl 文件（一个目标一个文件）。
            if (fs.existsSync(shardDir)) {
                return fs.readdirSync(shardDir).filter((name) => name.endsWith('.jsonl')).length;
            }
            if (!fs.existsSync(ledgerFile)) return 0;
            const raw = fs.readFileSync(ledgerFile, 'utf8').trim();
            if (raw === '') return 0;
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed.length;
                if (parsed && typeof parsed === 'object') return Object.keys(parsed).length;
            } catch { /* 读不出来按 0 条算 */ }
            return 0;
        };
        const before = countEntries();
        // ★ 空执行上下文：拿不到任何会话 id。
        const result = await tool.execute({ action: 'amend', repo: dir, scope: ['src/a.js'] }, {});
        assert.equal(result.ok, false, '★★ 拿不到会话 id 时必须明确失败（不许静默写脏数据）');
        assert.match(String(result.message), /拿不到当前会话标识/u, '要说清为什么没登记');
        assert.equal(countEntries(), before, '★★ 账本条目数不许增加（不许写 goalId=unknown）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t59 连续调用两次：不产生重复脏记录（每条 goalId 都是本会话）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-twice-'));
    try {
        const handlers = makeHarness(dir);
        const tool = handlers.registered.find((item) => item.name === 'goal_claim');
        const exec = { agent: { session: { id: 'sess-twice' } } };
        await tool.execute({ action: 'amend', repo: dir, scope: ['src/a.js'] }, exec);
        const second = await tool.execute({ action: 'amend', repo: dir, scope: ['src/b.js'] }, exec);
        assert.equal(second.ok, true);
        // 登记表按会话去重：同一会话只留一条（不会越点越多）。
        assert.equal(
            second.board.occupations.filter((row) => row.sessionId === 'sess-twice').length,
            1,
            '★ 同一会话只占一条登记，不许重复堆',
        );
        // ★ 同样只看内容（JSON.parse 之后的 goalId），不绑死落盘格式。
        const goalIds = readLedgerGoalIds(dir);
        assert.equal(goalIds.includes('unknown'), false, '★ 两次调用都不许产生 unknown 脏记录');
        assert.equal(goalIds.every((id) => id === 'sess-twice'), true, '★ 每条记录的 goalId 都必须是本会话 id');
        releaseBoardClaim('sess-twice');
    } finally {
        releaseBoardClaim('sess-twice');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/** ★★ t61：假宿主 agents 服务 —— 只回答会话谱系（`session.header.parentSession`）。 */
function fakeAgents(parents = {}) {
    return {
        get: (id) => {
            if (!Object.prototype.hasOwnProperty.call(parents, id)) return null;
            const parent = parents[id];
            return { session: { header: parent === '' ? {} : { parentSession: parent } } };
        },
    };
}

test('★★★ t61 父会话不被自己子会话的 claim 拦（同一棵会话树）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-lineage-'));
    // 谱系：sess-parent 是根；sess-child 的父会话是它。
    const agents = fakeAgents({ 'sess-parent': '', 'sess-child': 'sess-parent' });
    try {
        const handlers = makeHarness(dir, { agents });
        const pre = handlers.get('tools/pre-execute');
        const write = (id) => pre(
            { name: 'write', args: { file_path: path.join(dir, 'same.txt') }, agent: { session: { id } } },
            async () => undefined,
        );
        // 父会话先动一次（让「活跃会话数 ≥ 2」这条前提成立，并占住锁）。
        await write('sess-parent');
        // ★ 子会话（子代理）登记了同一批文件。
        registerBoardClaim('sess-child', dir, ['same.txt']);
        // 子会话自己写过：它有 claim，放行。
        assert.equal(await write('sess-child'), undefined, '子会话自己有 claim，不许拦');
        // ★★ 关键断言：父会话再写同一文件 —— 子会话的 claim **不是别人**，必须放行。
        assert.equal(await write('sess-parent'), undefined, '★★ 父会话不许被自己子会话的 claim 拦住');
        releaseBoardClaim('sess-child');
    } finally {
        releaseBoardClaim('sess-child');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t61 另一棵无关会话树 claim 过 → 仍然算「别人」（给提示，不拦）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-othertree-'));
    // 两棵互不相干的树：sess-root-a 与 sess-other（各自是根）。
    const agents = fakeAgents({ 'sess-root-a': '', 'sess-other': '' });
    try {
        const handlers = makeHarness(dir, { agents });
        const pre = handlers.get('tools/pre-execute');
        const write = (id) => pre(
            { name: 'write', args: { file_path: path.join(dir, 'shared.txt') }, agent: { session: { id } } },
            async () => undefined,
        );
        await write('sess-other');
        registerBoardClaim('sess-other', dir, ['shared.txt']);
        const result = await write('sess-root-a');
        // ★★ t62：不再拦（照常放行），只给一条占用提示。
        assert.equal(result, undefined, '★★ 无关会话 claim 过同一批文件 → 照常放行');
        assert.notEqual(result?.kind, 'deny', '★★ 绝不能是 deny');
        assert.match(readOccupancyHints('sess-root-a').join('\n'), /sess-other/u, '★ 提示里必须点名占用者');
        releaseBoardClaim('sess-other');
    } finally {
        releaseBoardClaim('sess-other');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t61 拿不到会话谱系 → 降级为「按别人处理」（给提示，不拦）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-nolineage-'));
    try {
        // ★ 故意不给 agents（宿主没这个服务 / 会话已归档）→ 谱系一律不明。
        const handlers = makeHarness(dir, { agents: null });
        const pre = handlers.get('tools/pre-execute');
        const write = (id) => pre(
            { name: 'write', args: { file_path: path.join(dir, 'ghost.txt') }, agent: { session: { id } } },
            async () => undefined,
        );
        await write('sess-ghost-claim');
        registerBoardClaim('sess-ghost-claim', dir, ['ghost.txt']);
        const result = await write('sess-blank');
        // ★★ t62：谱系不明时按「别人」处理 → 仍然给提示，但**不拦**。
        assert.equal(result, undefined, '★★ 谱系不明时按「别人」处理：给提示，不拦');
        assert.notEqual(result?.kind, 'deny', '★★ 绝不能是 deny');
        releaseBoardClaim('sess-ghost-claim');
    } finally {
        releaseBoardClaim('sess-ghost-claim');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t55 自动登记 / 自动清除：create_task 带 inScope 时登记，任务终结即清除', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-auto-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const send = (name, args, id = 'sess-auto') => pre(
            { name, args, agent: { session: { id, cwd: dir } } },
            async () => undefined,
        );

        await send('agent_teams_create_task', { task_id: 't-auto-1', inScope: ['src/a.js', 'src/b.js'] });
        assert.equal(
            readLocksPayload().activeHolds.some((hold) => hold.taskId === 't-auto-1'),
            true,
            '★ create_task 带 inScope 必须自动登记占用',
        );
        await send('agent_teams_update_task', { task_id: 't-auto-1', status: 'completed' });
        assert.equal(
            readLocksPayload().activeHolds.some((hold) => hold.taskId === 't-auto-1'),
            false,
            '★ 任务终结必须自动清除',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t55 单会话不拦：只有本会话活动时，写调用一律放行', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-single-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const write = () => pre({
            name: 'write',
            args: { file_path: path.join(dir, 'a.txt') },
            agent: { session: { id: 'sess-alone' } },
        }, async () => undefined);
        assert.equal(await write(), undefined, '★ 单会话：第一次写放行');
        assert.equal(await write(), undefined, '★ 单会话：同文件再写也放行（必须完全无感）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
