/**
 * ★★ t62：看板闸改成「**隐式占用**」—— 写文件时自动登记占用，**一律放行不拦**。
 *
 * 用户口径（2026-11-26）：
 *   「这个闸做了但没人用（一周 0 命中）」—— 守着「先 claim 再写」，而**没人 claim**。
 *   新口径：「**别挡路，但要留下占用痕迹**」——
 *     ① 写文件时没 claim → **自动登记**一条占用（把这次写的路径记进占用表）；
 *     ② 别的会话已占同一个文件 → **仍然放行**，只给一条提示（谁占着、什么时候占的）。
 *
 * ★ 本文件的验收重点：**没有任何一条路径会让写文件被拒**。
 *   「不拦」是底线；提示与占用表是留痕。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { resetBoardClaims } from '../src/tools.js';

import {
    apply,
    readImplicitOccupations,
    readOccupancyHints,
    resetImplicitOccupations,
} from '../src/index.js';
import { readBoardClaims } from '../src/tools.js';

// ★★ 两张表都是**进程内**的模块级 Map → 用例之间必须自己清干净，
//   否则上一个用例留下的占用会让下一个用例误判（t60 踩过同样的坑）。
test.beforeEach(() => {
    resetBoardClaims();
    resetImplicitOccupations();
});
test.afterEach(() => {
    resetBoardClaims();
    resetImplicitOccupations();
});

/** 造一个能挂 handler 的假 ctx（和 board-claim.test.mjs 同一套写法）。 */
function makeHarness(stateDir, options = {}) {
    const handlers = new Map();
    const registered = [];
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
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
    handlers.registered = registered;
    return handlers;
}

test('★★★ t62 ① 没 claim 直接写文件：不拦（放行）+ 占用表里出现该路径', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-implicit-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'a.txt');
        const result = await pre(
            { name: 'write', args: { file_path: target }, agent: { session: { id: 'sess-implicit-1' } } },
            async () => undefined,
        );
        // ★★ 底线：写文件**绝不被拦**（undefined = 放行）。
        assert.equal(result, undefined, '★★ 写文件必须放行（不许返回任何决策）');
        assert.notEqual(result?.kind, 'deny', '★★ 绝不能是 deny');
        // ★ 留痕：占用表里出现「这个会话正在改这些路径」。
        const rows = readImplicitOccupations().filter((row) => row.sessionId === 'sess-implicit-1');
        assert.equal(rows.length, 1, '★ 占用表里必须出现这个会话');
        assert.equal(rows[0].paths.length, 1, '★ 占用表里必须出现这一条路径');
        assert.match(rows[0].paths[0].key, /a\.txt$/u, '★ 占用表里记的就是这次写的那个文件');
        assert.equal(rows[0].paths[0].tool, 'write', '★ 占用记录里要带上是哪个工具写的');
        // 对照组：隐式占用与显式 claim 是**两套账**，互不连坐。
        assert.equal(
            readBoardClaims().some((row) => row.sessionId === 'sess-implicit-1'),
            false,
            '★ 隐式占用不许写进显式登记表（两套账互不连坐）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t62 ② 另一会话占用同一文件：仍放行 + 给一条含占用者与时间的提示', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-conflict-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'shared.txt');
        const write = (id) => pre(
            { name: 'write', args: { file_path: target }, agent: { session: { id } } },
            async () => undefined,
        );

        assert.equal(await write('sess-occupy-a'), undefined, '★ A 先写：放行');
        const result = await write('sess-occupy-b');
        // ★★ 冲突也**照常放行** —— 这是本单最要紧的一条。
        assert.equal(result, undefined, '★★ B 再写同一文件：仍然放行（不许拦）');
        assert.notEqual(result?.kind, 'deny', '★★ 冲突也绝不能 deny');

        // ★ 提示：谁占着 + 什么时候占的。
        const hints = readOccupancyHints('sess-occupy-b');
        assert.equal(hints.length >= 1, true, '★ B 必须收到一条占用提示');
        const hint = hints.join('\n');
        assert.match(hint, /sess-occupy-a/u, '★ 提示里必须点名占用者');
        assert.match(hint, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}Z/u, '★ 提示里必须带占用时间');
        assert.match(hint, /已经放行/u, '★ 提示要写清「已经放行」（别让模型以为被拦了）');
        // 占用者自己的那条提示不许串味。
        assert.equal(
            readOccupancyHints('sess-occupy-a').some((one) => one.includes('sess-occupy-b')),
            false,
            '★ A 不该收到关于 B 的提示',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t62 ③ 对照组：显式 claim 入口已下线（goal_claim / goal_contract_claim 注册表里查不到）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ctl-'));
    try {
        const handlers = makeHarness(dir);
        const { registered } = handlers;
        // ★★★ v5（0.5.0）/ P3-1：**跨会话占用看板随 goal_claim 一起下线**
        //   （施工总纲 §4.6 归位表：goal_claim（对账 + 看板 + 登记占用）→ 删除，
        //    理由②「跨会话占用看板不属于目标契约职责，移出交 agent-teams」）。
        //   ⇒ 显式 claim 入口**不再注册**，注册表里查不到它。
        for (const old of ['goal_claim', 'goal_contract_claim', 'goal_ack']) {
            assert.equal(registered.find((item) => item.name === old), undefined,
                `★ 老工具「${old}」不再注册（注册表里查不到）`);
        }
        // ★ 对照：看板现在**只有隐式占用这一条来源**（写文件时自动登记）。
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'a.txt');
        const result = await pre(
            { name: 'write', args: { file_path: target }, agent: { session: { id: 'sess-claim-ctl' } } },
            async () => undefined,
        );
        assert.equal(result, undefined, '★★ 写文件必须放行（不许返回任何决策）');
        assert.equal(
            readImplicitOccupations().some((row) => row.sessionId === 'sess-claim-ctl'),
            true,
            '★ 隐式占用照旧登记（看板的唯一来源）',
        );
        // ★ 显式登记表（tools.js）不再被任何工具写 —— 两套账互不连坐的老口径不许被改坏。
        assert.equal(
            readBoardClaims().some((row) => row.sessionId === 'sess-claim-ctl'),
            false,
            '★ 显式登记表不许多出占用（显式 claim 入口已下线）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t62 ④ 幂等：同一会话反复写同一文件，占用表不重复膨胀', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-idem-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'same.txt');
        const write = () => pre(
            { name: 'write', args: { file_path: target }, agent: { session: { id: 'sess-idem' } } },
            async () => undefined,
        );

        await write();
        const first = readImplicitOccupations().filter((row) => row.sessionId === 'sess-idem');
        assert.equal(first.length, 1, '★ 同一个会话只占一条登记');
        assert.equal(first[0].paths.length, 1, '★ 同一个文件只占一条');
        const firstAt = first[0].paths[0].at;

        await write();
        await write();
        const after = readImplicitOccupations().filter((row) => row.sessionId === 'sess-idem');
        assert.equal(after.length, 1, '★ 反复写不许多出会话条目');
        assert.equal(after[0].paths.length, 1, '★ 反复写同一个文件不许膨胀（幂等）');
        assert.equal(
            after[0].paths[0].at,
            firstAt,
            '★ 首次占用时刻不许被刷新（提示里的「什么时候占的」以它为准）',
        );
        // ★ 写**别的**文件才新增一条。
        await pre(
            { name: 'write', args: { file_path: path.join(dir, 'other.txt') }, agent: { session: { id: 'sess-idem' } } },
            async () => undefined,
        );
        const grown = readImplicitOccupations().filter((row) => row.sessionId === 'sess-idem');
        assert.equal(grown[0].paths.length, 2, '★ 写别的文件才新增一条占用');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t62 ⑤ 只读操作（read / grep）不登记占用', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-ro-'));
    try {
        const handlers = makeHarness(dir);
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'a.txt');

        await pre(
            { name: 'read', args: { file_path: target }, agent: { session: { id: 'sess-ro' } } },
            async () => undefined,
        );
        await pre(
            { name: 'grep', args: { path: dir, pattern: 'x' }, agent: { session: { id: 'sess-ro' } } },
            async () => undefined,
        );
        const rows = readImplicitOccupations().filter((row) => row.sessionId === 'sess-ro');
        assert.equal(rows.length, 0, '★★ 只读操作不许登记占用（只登记真写过的路径）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
