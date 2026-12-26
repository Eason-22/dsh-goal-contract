/**
 * task-99：两件事的行为级用例。
 *
 * ① **取会话对象优先走宿主 sessions 服务**（`ctx.get('sessions')?.get(sessionId)`）。
 *    ★ 为什么优先它：宿主 `SessionStore.get(id)`（`dsh-session/lib/index.js:2071-2073`）
 *    返回 `this.store.get(id)?.session` —— **就是宿主驱动、投影当 key 用的那一个会话对象**；
 *    agents 那条是「活着的 agent 登记表」，agent 拆了就取不到 ⇒ sessions 是权威，agents 是兜底。
 *
 * ② **发布失败必须把异常原文落盘**（`apply-error.log`）。
 *    ★ 为什么：`logger.debug` / `logger.warn` 在托管 web 实例里**一行都不落盘** ——
 *    真机读到过 `{"appended":false,"reason":"publisher-failed"}`，而 apply-error.log 里
 *    **一条对应的异常原文都没有** ⇒ 失败原因永远查不到。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { resolveGoalContractSessionHandle } from '../src/index.js';
import { createGoalContractStatePublisher, PUBLISH_ERROR_LOG_NAME, writePublishDiagnostic } from '../src/projection.js';
import { flushBoundedAppends } from '../src/state-route.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根：诊断文件用的临时状态目录全部落进它的 os-temp，退出时统一整根回收。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/publish-diagnostic.test.mjs' });

/** 一个带 append 的假会话句柄（照着宿主 Session 的真实契约做）。 */
function fakeSessionHandle() {
    return {
        append: () => ({ type: 'goal-contract/state', seq: 1, time: 1, data: {} }),
    };
}

/** 造一个「agents 服务」（get 按 id 返回 agent）。 */
function agentsServiceOf(agentById) {
    return { get: (id) => agentById[id] ?? null };
}

/** 造一个「sessions 服务」（get 按 id 返回宿主那个会话对象）。 */
function sessionsServiceOf(sessionById) {
    return { get: (id) => sessionById[id] ?? null };
}

/** 临时状态目录（诊断文件写在这儿）。 */
function tempStateDir() {
    return mkdtempSync(path.join(tmpdir(), 'goal-contract-publish-'));
}

/**
 * 读诊断文件内容（不存在就是空串）。
 *
 * ★★ t62：诊断落盘改成**非阻塞追加**（异步 + 封顶轮转）⇒ 写完那一刻文件里还看不到，
 *   读之前必须先把挂起的追加 flush 掉。
 */
async function diagnosticText(dir) {
    await flushBoundedAppends();
    const file = path.join(dir, PUBLISH_ERROR_LOG_NAME);
    if (!existsSync(file)) return '';
    return readFileSync(file, 'utf8');
}

// ── ① 取会话对象：sessions 优先，agents 兜底 ────────────────────────────────

test('★★★ task-99：sessions 服务能取到会话 ⇒ **优先用它**（不走 agents 那条）', () => {
    const fromSessions = fakeSessionHandle();
    const fromAgents = fakeSessionHandle();
    const ctx = {
        reflect: {
            get: (name) => {
                if (name === 'sessions') return sessionsServiceOf({ 'session-abc': fromSessions });
                if (name === 'agents') return agentsServiceOf({ 'session-abc': { session: fromAgents } });
                return undefined;
            },
        },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.ok(handle, '★ 必须取到会话句柄');
    assert.strictEqual(handle, fromSessions, '★★ 必须是 **sessions.get() 那个对象**（宿主驱动、投影当 key 的那个）');
    assert.notStrictEqual(handle, fromAgents, '★ 不许用 agents 那条（agent 拆了会话还在时就取不到）');
});

test('★★★ task-99：sessions 服务走 **ctx.get(\'sessions\')** 入口也能取到', () => {
    const fromSessions = fakeSessionHandle();
    const ctx = {
        reflect: { get: () => undefined },
        get: (name) => (name === 'sessions' ? sessionsServiceOf({ 'session-abc': fromSessions }) : null),
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.strictEqual(handle, fromSessions, '★ 第二个入口也要能用（reflect 取不到 ⇒ 走 ctx.get）');
});

test('★★ task-99：**没有 sessions 服务** ⇒ 退回 agents 那条（兜底不许丢）', () => {
    const fromAgents = fakeSessionHandle();
    const ctx = {
        reflect: {
            get: (name) => (name === 'agents' ? agentsServiceOf({ 'session-abc': { session: fromAgents } }) : undefined),
        },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.strictEqual(handle, fromAgents, '★ sessions 拿不到 ⇒ 必须退回 agents 的结果');
});

test('★★ task-99：sessions.get 返回的对象**没有 append** ⇒ 退回 agents 那条', () => {
    const fromAgents = fakeSessionHandle();
    const ctx = {
        reflect: {
            get: (name) => {
                if (name === 'sessions') return sessionsServiceOf({ 'session-abc': { nope: 1 } });
                if (name === 'agents') return agentsServiceOf({ 'session-abc': { session: fromAgents } });
                return undefined;
            },
        },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.strictEqual(handle, fromAgents, '★ sessions 那个对象不能写事件 ⇒ 必须退回 agents');
});

test('★★ task-99：sessions 服务抛异常 ⇒ 降级成 agents（**绝不抛穿**）', () => {
    const fromAgents = fakeSessionHandle();
    const ctx = {
        reflect: {
            get: (name) => {
                if (name === 'sessions') throw new Error('sessions 服务炸了');
                if (name === 'agents') return agentsServiceOf({ 'session-abc': { session: fromAgents } });
                return undefined;
            },
        },
    };
    const handle = resolveGoalContractSessionHandle(ctx, 'session-abc');
    assert.strictEqual(handle, fromAgents, '★ sessions 那条炸了 ⇒ 降级到 agents，不许把异常抛给发布器');
});

// ── ② 发布器**不再往会话写事件** ⇒ 失败分支整条走不到（2026-12-06 新口径） ──
//
// ★ 为什么口径变了（背景已核实，这里不重新论证）：
//   宿主读会话日志的硬规则是「事件类型不在宿主已知清单里、且没有 \`ignorable:true\`
//   ⇒ **整份日志拒绝解释**（会话下次打不开）」；普通 \`session.append(type, data)\`
//   **写不出** \`ignorable\` ⇒ 写一条就把这个会话写坏。
//   ⇒ 发布器**一个字都不许往会话里写** ⇒ 它原来那几条失败分支
//     （取会话抛异常 / 拿不到会话 / append 抛异常 / 没落地）**整条都走不到**。
//
// ★ 这一组用例改成钉**新口径**：
//   ① 发布器**压根不碰会话**（不 append、不取会话、不读状态）；
//   ② 「失败原因必须落盘」这个能力**仍然在** —— 由 \`writePublishDiagnostic\` 保证
//     （src/index.js 里还有别的调用点在用它）。

test('★★★ task-99：发布器**压根不碰会话**（不 append、不取会话、不读状态）', async () => {
    const dir = tempStateDir();
    let appended = 0;
    let resolved = 0;
    let payloadReads = 0;
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => {
            payloadReads += 1;
            return { sessionId: 's1', revision: 1, contract: {}, entries: [] };
        },
        resolveSession: () => {
            resolved += 1;
            return { append: () => { appended += 1; return { type: 'x', seq: 1, time: 1, data: {} }; } };
        },
        logger: { warn() {}, debug() {}, info() {} },
        diagnosticDir: dir,
    });

    const result = await publisher.publish('s1');
    assert.strictEqual(result.appended, false, '★★ 绝不许再写会话事件');
    assert.strictEqual(result.reason, 'session-event-write-disabled', '★ 原因码是 session-event-write-disabled');
    assert.strictEqual(appended, 0, '★★ session.append 一次都不许被调');
    assert.strictEqual(resolved, 0, '★★ 连会话对象都不许去取');
    assert.strictEqual(payloadReads, 0, '★★ 连状态都不许读');
    assert.strictEqual((await diagnosticText(dir)), '', '★ 没有失败 ⇒ 不许写诊断文件（没失败就不许刷屏）');
});

test('★★★ task-99：**取会话对象抛异常** ⇒ 异常原文落盘（apply-error.log）', async () => {
    // ★ 发布器那条路走不到了 ⇒ 这条能力由 \`writePublishDiagnostic\` 直接保证。
    const dir = tempStateDir();
    const ok = writePublishDiagnostic(dir, {
        stage: 'publish-resolve-session',
        error: new TypeError('resolveSession 炸了'),
        detail: '[dsh-goal-contract] 取会话对象失败 sessionId=s1',
    });
    assert.strictEqual(ok, true, '★ 写成功要回报 true');

    const text = (await diagnosticText(dir));
    assert.ok(text.length > 0, '★★ 诊断文件必须存在（原来只有 logger.debug ⇒ 一行都不落盘）');
    assert.ok(text.includes('TypeError'), '★ 异常**名**要落盘');
    assert.ok(text.includes('resolveSession 炸了'), '★ 异常 **message** 要落盘');
    assert.ok(text.includes('s1'), '★ **sessionId** 要落盘');
    assert.ok(/at\s/.test(text), '★ **堆栈**要落盘');
    assert.ok(text.includes('stage=publish-resolve-session'), '★ 要能一眼看出卡在哪一步');
});

test('★★★ task-99：拿不到带 append 的会话对象 ⇒ 异常原文落盘（含会话 id 与形状）', async () => {
    const dir = tempStateDir();
    const ok = writePublishDiagnostic(dir, {
        stage: 'publish-no-session-handle',
        error: new Error(
            '拿不到带 append 的会话对象：sessionId=s1 got=null hasAppend=undefined',
        ),
        detail: '[dsh-goal-contract] 拿不到会话对象 sessionId=s1',
    });
    assert.strictEqual(ok, true, '★ 写成功要回报 true');

    const text = (await diagnosticText(dir));
    assert.ok(text.includes('stage=publish-no-session-handle'), '★ 要能一眼看出卡在哪一步');
    assert.ok(text.includes('s1'), '★ 会话 id 要落盘');
    assert.ok(text.includes('hasAppend'), '★ 拿到的形状也要落盘（下次不用再猜）');
});

test('★★★ task-99：append 抛异常 ⇒ 异常原文落盘（名 + message + 堆栈）', async () => {
    const dir = tempStateDir();
    const ok = writePublishDiagnostic(dir, {
        stage: 'publish-append-failed',
        error: new RangeError('宿主 append 炸了'),
        detail: '[dsh-goal-contract] 状态事件写入失败 sessionId=s1',
    });
    assert.strictEqual(ok, true, '★ 写成功要回报 true');

    const text = (await diagnosticText(dir));
    assert.ok(text.includes('stage=publish-append-failed'), '★ 要能一眼看出卡在哪一步');
    assert.ok(text.includes('RangeError'), '★ 异常名要落盘');
    assert.ok(text.includes('宿主 append 炸了'), '★ 异常 message 要落盘');
    assert.ok(/at\s/.test(text), '★ 堆栈要落盘');
});

test('★★ task-99：append **没落地**（宿主空写）⇒ 落盘（含 seq 前后与会话 id）', async () => {
    const dir = tempStateDir();
    const ok = writePublishDiagnostic(dir, {
        stage: 'publish-append-not-landed',
        error: new Error(
            '状态事件没有落地：append 的返回值不是事件或会话序号没前进'
            + ' sessionId=s1 seqBefore=0 seqAfter=0 returned=[]',
        ),
        detail: '[dsh-goal-contract] 状态事件没有落地 sessionId=s1',
    });
    assert.strictEqual(ok, true, '★ 写成功要回报 true');

    const text = (await diagnosticText(dir));
    assert.ok(text.includes('stage=publish-append-not-landed'), '★ 要能一眼看出卡在哪一步');
    assert.ok(text.includes('s1'), '★ 会话 id 要落盘');
    assert.ok(text.includes('seqBefore'), '★ 会话序号前后要落盘（这是「没落地」的判据）');
});

test('★★ task-99：**正常路径不许写诊断文件**（没失败就不许刷屏）', async () => {
    const dir = tempStateDir();
    const publisher = createGoalContractStatePublisher({
        readPayload: async () => ({ sessionId: 's1', revision: 1, contract: {}, entries: [] }),
        resolveSession: () => ({
            get seq() { return 0; },
            append: (type, data) => ({ type, seq: 0, time: 1000, data }),
        }),
        logger: { warn() {}, debug() {}, info() {} },
        diagnosticDir: dir,
    });

    const result = await publisher.publish('s1');
    assert.strictEqual(result.appended, false, '★ 不写会话事件（所以也不写诊断）');
    assert.strictEqual((await diagnosticText(dir)), '', '★ 没失败 ⇒ 不许写诊断文件');
});

test('★★ task-99：诊断落盘**自己失败时也不抛**（写不进去就返回 false）', () => {
    const dir = tempStateDir();
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'not a directory', 'utf8');
    const ok = writePublishDiagnostic(path.join(blocker, 'nested'), {
        stage: 'publish-read',
        error: new Error('炸了'),
    });
    assert.strictEqual(ok, false, '★ 写不进去就返回 false，绝不抛');
});
