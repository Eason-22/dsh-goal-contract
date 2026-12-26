/**
 * T125：「作废」必须**落账**（用户报障：「回答过/作废过的问题还留在提问卡里」）。
 *
 * 根因（已查实）：把一条待答问题移出待答清单只有一条路 —— **写一条结算记录**
 * （`mergePendingSettles` 靠它才把那条标成「已作废」）。
 * 「已答」会写记录，**「作废」一条都不写** ⇒ 作废过的问题永远留在清单里。
 *
 * 五条判据（每条一个用例）：
 *   ① 作废 → 写一条 status='voided' 的结算记录；**走真实读路径**
 *      （`readPendingEntriesFrom` + `mergePendingSettles`）读出来那条已经不在「还等着答」的那堆里；
 *   ② 记录里的 status 与 projection.js 的 `PENDING_STATUS_VOIDED` **同一个值**
 *      （钉住 tools.js 里那个字面量 'voided' 不许漂移）；
 *   ③ 作废**不存在的 id** 不炸，也不影响别的待答问题；
 *   ④ **写记录失败绝不影响这一轮**（工具**不抛穿**；但按 F9 口径：没落账 ⇒ 返回 rejected，不再谎报 voided）；
 *   ⑤ 没注入写入器也不炸（老接线行为不变）；
 *   ⑥ **中间层真的转手**（走真注册路径 `registerGoalTools`）—— 同一个坑复发过三次
 *      （reviewEvidence / userSpokeAtLookup / downgradeApproved），中间层不转手 ⇒ 真机永远拿不到。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）—— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildGoalToolDefinitions, registerGoalTools } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { PENDING_STATUS_ANSWERED, PENDING_STATUS_VOIDED } from '../src/projection.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/goal-ask-void-settle.test.mjs' });

// ★★ 把 DSH_HOME 指到临时目录 —— 测试期间任何「默认路径」的写入都不许落到用户真实存储里。
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-t125-'));
process.env.DSH_HOME = TMP_HOME;

// ★ index.js 用**动态 import**：必须在 DSH_HOME 改成临时目录之后再加载。
const { readPendingEntriesFrom, readPendingSettle, appendPendingSettleEvent } = await import('../src/index.js');

/** 每次用例各自的插件状态目录（结算文件落这儿，不碰用户真实目录）。 */
const STATE_DIR = fs.mkdtempSync(path.join(TMP_HOME, 'state-'));

/** 安静一点的 logger（失败时才看得见线索）。 */
const LOGGER = { warn: () => {}, info: () => {}, debug: () => {}, error: () => {} };

/** 会话 id 与工具执行上下文（与 goal-ask.test.mjs 同一套形状）。 */
const SESSION_ID = 's-t125';
const EXEC = { agent: { session: { id: SESSION_ID } }, callId: 'call-001' };

/** 真的那个结算写入器（index.js 的 appendPendingSettleEvent，状态目录指临时目录）。 */
const realWriter = (sessionId, callId, status, answer) => appendPendingSettleEvent(
    null,
    sessionId,
    callId,
    status,
    answer,
    { stateDir: STATE_DIR, logger: LOGGER },
);

/** 读一条待答清单（走真实读路径：readPendingEntriesFrom → mergePendingSettles）。 */
const readPending = (pending) => readPendingEntriesFrom(
    SESSION_ID,
    { id: SESSION_ID },
    { handle: { stateOf: () => ({ pending }) }, logger: LOGGER, stateDir: STATE_DIR },
);

/** 「还等着答」的那一堆（与面板过滤口径同款：已答 / 已作废都不算）。 */
const stillWaiting = (list) => list.filter(
    (one) => one?.status !== PENDING_STATUS_ANSWERED && one?.status !== PENDING_STATUS_VOIDED,
);

test('T125-① 作废 → 写一条「已作废」结算记录，读出来那条已经不在还等着答的那堆里', async () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
        appendPendingSettle: realWriter,
    }).find((definition) => definition.name === 'goal_ask');

    const result = await ask.execute({ action: 'void', voidCallIds: ['call-void-1'] }, EXEC);
    assert.equal(result.status, 'voided', '★ 作废这一路照旧返回 voided');
    assert.deepEqual(result.callIds, ['call-void-1'], '★ 返回的 callIds 是被作废的那条');

    // ★ 走**真实读路径**：readPendingEntriesFrom → mergePendingSettles（不重写判定逻辑）。
    const list = readPending([
        { callId: 'call-void-1', status: 'pending', title: '要按哪套方案继续？', questions: [{ id: 'q1', question: '要按哪套方案继续？' }] },
        { callId: 'call-keep-1', status: 'pending', title: '这条不该被动', questions: [{ id: 'q2', question: '这条不该被动' }] },
    ]);

    const voided = list.find((one) => one?.callId === 'call-void-1');
    assert.ok(voided, '★ 读出来的清单里要还能找到那条（它是被标成已作废，不是凭空消失）');
    assert.equal(voided.status, PENDING_STATUS_VOIDED, '★ 那条必须被标成「已作废」');

    const waiting = stillWaiting(list).map((one) => one?.callId);
    assert.equal(
        waiting.includes('call-void-1'),
        false,
        `★★ 作废过的问题不许再留在「还等着答」的那堆里（实际：${JSON.stringify(waiting)}）`,
    );
    assert.equal(
        waiting.includes('call-keep-1'),
        true,
        '★ 没被作废的那条必须还在「还等着答」的那堆里',
    );
});

test('T125-② 结算记录里的 status 就是 projection.js 的 PENDING_STATUS_VOIDED（字面量不许漂移）', async () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
        appendPendingSettle: realWriter,
    }).find((definition) => definition.name === 'goal_ask');

    await ask.execute({ action: 'void', voidCallIds: ['call-void-2'] }, EXEC);

    const bucket = readPendingSettle(STATE_DIR, SESSION_ID, { logger: LOGGER });
    const record = bucket['call-void-2'];
    assert.ok(record, '★ 结算文件里必须有这一条');
    assert.equal(record.status, PENDING_STATUS_VOIDED, '★ status 必须与 PENDING_STATUS_VOIDED 逐字相同');
    assert.equal(record.answer, null, '★ 作废没有答复原文');
    assert.ok(Number.isFinite(record.at) && record.at > 0, '★ 必须带记录时刻');
});

test('T125-③ 作废不存在的 id 不炸，也不影响别的待答问题', async () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
        appendPendingSettle: realWriter,
    }).find((definition) => definition.name === 'goal_ask');

    const result = await ask.execute({ action: 'void', voidCallIds: ['call-does-not-exist'] }, EXEC);
    assert.equal(result.status, 'voided', '★ 作废不存在的 id 照旧返回 voided（不抛）');
    assert.deepEqual(result.callIds, ['call-does-not-exist'], '★ callIds 原样回显');

    const list = readPending([
        { callId: 'call-keep-2', status: 'pending', title: '还在等', questions: [{ id: 'q3', question: '还在等' }] },
    ]);
    assert.equal(
        stillWaiting(list).map((one) => one?.callId).includes('call-keep-2'),
        true,
        '★ 作废一条不存在的，不许把别的待答问题也带走',
    );
});

test('T125-④ 写记录失败绝不抛穿，且**不许谎报 voided**（没落账 ⇒ rejected）', async () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
        appendPendingSettle: () => { throw new Error('settle-write-boom'); },
        logger: LOGGER,
    }).find((definition) => definition.name === 'goal_ask');

    let result = null;
    // ★ v5：ask 工具的 execute 是 async —— 这里接住那个 Promise，
    //   「不许抛穿」由工具内部自己兜住（写结算失败只 warn）。
    assert.doesNotThrow(() => {
        result = ask.execute({ action: 'void', voidCallIds: ['call-void-3'] }, EXEC);
    }, '★★ 写结算记录抛错不许把这一轮搞崩');
    result = await result;
    // ★★★ 口径变更（2026-12-11，队长裁决 ①；依据：合并前审查 t145 F9）：
    //   原先断言 `status === 'voided'`（写失败也算成功）；**改成 rejected** ——
    //   没落账就不许回 voided（否则面板/召回还会把这问题当待答，用户却以为已作废），
    //   但「不许抛穿」那半**一个字没松**（上面的 assert.doesNotThrow 原样保留）。
    //   ★ 这不是把断言改松：改的是「写失败该算什么」的口径；下面还多钉了一条「文案必须说清没落账」。
    assert.equal(result.status, 'rejected', '★★ 写失败不许谎报 voided（F9：没落账就不算作废）');
    assert.match(
        String(result.error ?? ''),
        /没有落账/u,
        '★★ 文案要说清「作废没有落账」（用户/模型据此知道还得重试）',
    );
    assert.deepEqual(result.callIds, ['call-void-3'], '★ callIds 原样回显');
});

test('T125-⑤ 没注入写入器也不炸（老接线行为不变：这一路只是什么都不写）', async () => {
    const ask = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: createLedger(memoryLedgerPort()),
    }).find((definition) => definition.name === 'goal_ask');

    let result = null;
    assert.doesNotThrow(() => {
        result = ask.execute({ action: 'void', voidCallIds: ['call-void-4'] }, EXEC);
    }, '★★ 没注入写入器不许炸');
    result = await result;
    // ★★★ t158（第三轮审查 K9）**口径变更**：没有写入器 ≠ 作废成功。
    //   以前断言 `status === 'voided'`（接线缺失也谎报作废）；现在与「写失败」同口径
    //   —— 如实 rejected 并说清「没有落账通道」，callIds 仍原样回显（知道是哪几条没落账）。
    //   ★ 这不是把断言改松：`voided` 那一档由 T125-① ③ ⑥ 用**真写入器**继续钉着。
    assert.equal(result.status, 'rejected', '★★ 没有落账通道不许回 voided（K9：假成功）');
    assert.deepEqual(result.callIds, ['call-void-4'], '★ callIds 原样回显');
    assert.match(String(result.error ?? ''), /没有落账通道/u, '★★ 必须说清「没有落账通道」（不是「作废成功」）');
    assert.match(String(result.error ?? ''), /别对用户说/u, '★ 文案要明确交代「别对用户说已作废」');
});

test('T125-⑥ 中间层真的转手：走真注册路径（registerGoalTools）时写入器能到工具手里', async () => {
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

    registerGoalTools(ctx, {
        ledger: createLedger(memoryLedgerPort()),
        logger: LOGGER,
        appendPendingSettle: realWriter,
    });

    const ask = registered.get('goal_ask');
    assert.ok(ask, '★ goal_ask 要被真注册出来');
    const result = await ask.execute({ action: 'void', voidCallIds: ['call-void-5'] }, { agent: { session: { id: SESSION_ID } }, callId: 'call-002' });
    assert.equal(result.status, 'voided', '★ 作废照旧成功');

    const bucket = readPendingSettle(STATE_DIR, SESSION_ID, { logger: LOGGER });
    assert.ok(
        bucket['call-void-5'],
        '★★ 中间层（registerGoalTools）必须把写入器转手下去 —— 删掉那行，真机作废就不落账（这条就是那行断线的探针）',
    );
    assert.equal(bucket['call-void-5'].status, PENDING_STATUS_VOIDED, '★ 真注册路径下写的也是「已作废」');
});

test('T125-⑦ index.js 的 registerGoalTools 调用真的注入了写入器（源码级）', () => {
    const source = fs.readFileSync(
        new URL('../src/index.js', import.meta.url),
        'utf8',
    );
    const callAt = source.indexOf('registerGoalTools(ctx, {');
    assert.ok(callAt > 0, '★ index.js 里要能找到 registerGoalTools(ctx, { 调用');
    const callEnd = source.indexOf('\n      });', callAt);
    assert.ok(callEnd > callAt, '★ index.js 的调用块要有明确的收尾');
    const block = source.slice(callAt, callEnd);
    assert.ok(
        /\n {8}appendPendingSettle\s*:/.test(block),
        '★★ index.js 必须真的注入 appendPendingSettle（不注入 ⇒ 真机作废不落账）',
    );
});
