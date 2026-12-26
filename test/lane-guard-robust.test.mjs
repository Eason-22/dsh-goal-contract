/**
 * 守卫（ctx.tools.guard）必须对**任何**入参都不抛 —— 抛一次就是整个会话瘫痪。
 *
 * ★ 为什么这条必须有（2026-11-27 真机事故）：
 *   `ctx.tools.guard` 是**全局、同步**的，每一次工具调用都要先过它。它内部要调十几
 *   个模块函数（actionFromExecution / goalIdOf / evaluateAction / formatDenial /
 *   contractIsEmpty / collectorCoverage / reduceGoalState / reviewSoftSignal …），
 *   其中任何一处抛异常都会冒到宿主，宿主的表现是
 *   **Error: tool call aborted before dispatch**，而且**所有工具一起中止**。
 *
 * ★ 为什么以前没人发现：仓库里所有 harness 都把 guard 写成 `guard: () => () => {}`
 *   —— **回调根本没被保存**，所以这个回调从来没有被测过。本文件自己造 harness，
 *   把回调抓出来逐个喂畸形入参。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/lane-guard-robust.test.mjs' });

/**
 * 造一个**能拿到 guard 回调**的假 ctx。
 * @param {string} stateDir 临时状态目录。
 * @returns {() => Function|null} 取 guard 回调的函数。
 */
function makeGuardHarness(stateDir) {
    let guardCb = null;
    apply({
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: () => null,
        inject: (_deps, cb) => cb({
            tools: {
                register: () => () => {},
                guard: (fn) => {
                    guardCb = fn;
                    return () => {};
                },
            },
            effect: () => {},
        }),
        on: () => () => {},
    }, { stateDir });
    return () => guardCb;
}

/** 一次工具调用的最小合法形状。 */
const ok = { name: 'ops_bash', args: { command: 'ls' }, agent: { session: { id: 's1' } } };

/**
 * 畸形入参清单：每一条都是「宿主真有可能传进来、而守卫不该因此崩溃」的形状。
 * ★ 名字用 getter 抛错那条最关键：守卫第一行就读 `execution?.name`，
 *   没有保护时必然抛 —— 这正是事故的形状。
 */
const WEIRD = [
    ['null', null],
    ['undefined', undefined],
    ['空对象', {}],
    ['name 是 null', { name: null, args: {} }],
    ['args 是 null', { name: 'ops_bash', args: null }],
    ['args 是数组', { name: 'ops_bash', args: [1, 2, 3] }],
    ['args 是字符串', { name: 'ops_bash', args: 'not-an-object' }],
    ['agent 里没有 session', { name: 'ops_bash', args: {}, agent: {} }],
    ['session.id 是数字', { name: 'ops_bash', args: {}, agent: { session: { id: 42 } } }],
    ['goal_ 工具 + 空 args', { name: 'goal_amend', args: {}, agent: { session: { id: 's1' } } }],
    ['name 是 getter，一读就抛', Object.defineProperty({}, 'name', {
        get() { throw new Error('读 name 时炸了'); },
        enumerable: true,
    })],
    ['args 是 getter，一读就抛', Object.defineProperty({ name: 'ops_bash' }, 'args', {
        get() { throw new Error('读 args 时炸了'); },
        enumerable: true,
    })],
];

test('★★★ 守卫对畸形入参不许抛 —— 抛一次就是所有工具都 aborted before dispatch', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-robust-'));
    try {
        const getGuard = makeGuardHarness(dir);
        const guard = getGuard();
        assert.equal(typeof guard, 'function', '必须拿到 guard 回调；拿不到说明本文件的 harness 没接对');

        // 对照组：正常入参当然不许抛。
        assert.doesNotThrow(() => guard(ok), '正常入参不该抛');

        for (const [label, exec] of WEIRD) {
            assert.doesNotThrow(
                () => guard(exec),
                `入参「${label}」让守卫抛了 —— 真机上这会让所有工具报 aborted before dispatch`,
            );
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ 守卫出错时返回 null（放行），不是返回一句话当拒绝、也不是抛出去', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-robust2-'));
    try {
        const guard = makeGuardHarness(dir)();
        assert.equal(typeof guard, 'function');
        // 「name 是 getter，一读就抛」必走 catch 分支。
        const boom = Object.defineProperty({}, 'name', {
            get() { throw new Error('读 name 时炸了'); },
            enumerable: true,
        });
        const verdict = guard(boom);
        assert.equal(
            verdict,
            null,
            '守卫自身出错必须 return null（放行）；返回字符串会被当成拒绝理由，返回 undefined 会让宿主无法判断',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
