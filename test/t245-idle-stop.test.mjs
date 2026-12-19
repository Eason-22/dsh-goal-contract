/**
 * ★★ t12（t245）机制②：默认模式（`active`）下「空转就停」必须**真的 disarm**。
 *
 * ★ 缺陷是什么：
 *   老哨兵在 `active` 下**只记审计、不拦**（动作交给新检测器），
 *   而新检测器（`src/detect-runtime.js`）当时**只有 hint / escalate、没有 stop 分支**
 *   ⇒ 默认模式下「空转就停」这条路径**整个不可达**（插件简介里写的「stop the agent」不成立）。
 *
 * ★ 钉的是**行为**：
 *   ① 运行层在四个条件全中时**报出** stop（并给出四个条件的真值 + 老路径同一句提示）；
 *   ② 接线层在默认模式下**真的调 `goals.disarm`**（不是只写一行审计）；
 *   ③ 对照：`idle.stop=false`（用户自己关掉拦截）⇒ **不许** disarm
 *      （否则这个旋钮在默认模式下就是失灵的 —— 一个决定只留一条路）。
 *
 * ★ 判据沿用现有 idle 口径：还是老 `decideIdleAction` 的四个条件
 *   （stopMode ∧ hintsUsed≥上限 ∧ confirmed ∧ evidence），**没新造阈值**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDetectRuntime } from '../src/detect-runtime.js';
import { IDLE_STOP_MESSAGE, getIdleEnabled, getIdleRhythmProfile, setIdleEnabled, setIdleRhythmProfile } from '../src/idle-guard.js';
import { apply } from '../src/index.js';

/** 固定时刻（注入给运行层 ⇒ 同输入同输出）。 */
const NOW = 1_700_000_000_000;
/** 默认档位（用户拍板的那一档：第 3/4 轮提示、第 5 轮拦截）。 */
const RHYTHM = 'r3-hint2-stop5';

/** 不吵的 logger。 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 真人说的话。 */
const humanMessage = (text) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
/** 会话句柄。 */
const sessionOf = (sessionId) => ({ agent: { session: { id: sessionId } } });

// ══ ① 运行层：四个条件全中 ⇒ 报出 stop ═════════════════════════════════════
test('① 运行层：空转判到 stop ⇒ 报出 stop、四个条件与老路径同一句提示', () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 't245-stop-rt-'));
    try {
        const runtime = createDetectRuntime({
            stateDir,
            now: () => NOW,
            logger: quiet,
            rhythm: RHYTHM,
            idleEnabled: true,
        });
        // ① 第 1 回合：用户发话 + 模型正文回答 ⇒ 这一句已处理（不产生消息提醒）。
        runtime.onUserMessage({ sessionId: 's1', turn: 1, decision: { messages: [{ role: 'user', content: '帮我把周报发给张三' }] } });
        runtime.onAssistantText({ id: 's1' }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ text: '已经发完了。' }] } } });
        runtime.onTurnEnd({ sessionId: 's1', turn: { id: '1' } });

        // ② 之后几回合：没有新用户消息 + 同一个失败的工具（无推进轮）⇒ 层4 多窗口燃烧率判空转。
        // ★ 2026-12-19：旧层3 已删 + detectFrom 生效（默认档第3次判空转才提示、第5次停）⇒
        //   第 9 回合起才由层4 判空转（前 8 轮长窗填满）⇒ 第 13 回合才会 stop，循环上限放宽到 20。
        let stopped = null;
        for (let turnNo = 2; turnNo <= 20 && stopped === null; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            runtime.onToolCall(
                { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                { content: '同样的报错', isError: true },
            );
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            if (decision?.idle?.stop === true) stopped = decision;
        }

        assert.ok(stopped !== null, '★★ 这一组场景必须真的走到 stop 那一步（判据没生效）');
        assert.equal(stopped.idle.action, 'stop', '★ 动作就是老节奏的 stop');
        assert.equal(stopped.idle.stopText, IDLE_STOP_MESSAGE, '★★ 提示是老路径**同一句**（不另写文案）');
        assert.ok(stopped.idle.conditions !== null, '★ 要带上四个条件的真值（排障要看是哪条没中）');
        assert.deepEqual(
            stopped.idle.conditions,
            { stopMode: true, hintsUsed: true, confirmed: true, evidence: true },
            '★★ 四个条件必须全中（沿用现有 idle 口径，没新造阈值）',
        );
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

// ══ ② 接线层：默认模式下真的 disarm ═══════════════════════════════════════

/**
 * 造一个假宿主（**带一个会记账的 `goals` 服务** —— 那是 disarm 的落点）。
 *
 * @param {{idle?: object}} [options] 传给 apply() 的配置。
 * @returns {{handlers: Map<string, Function>, disarmCalls: any[], cleanup: Function}}
 */
function mountPlugin({ idle } = {}) {
    const handlers = new Map();
    const disarmCalls = [];
    const goals = {
        disarm(agent) {
            disarmCalls.push(agent ?? null);
            return true;
        },
    };
    const ctx = {
        logger: quiet,
        provide: () => {},
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        reflect: {
            get: (name) => (name === 'goals' ? goals : undefined),
        },
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 't245-stop-plugin-'));
    apply(ctx, idle === undefined ? { stateDir } : { stateDir, idle });
    return {
        handlers,
        disarmCalls,
        stateDir,
        cleanup: () => fs.rmSync(stateDir, { recursive: true, force: true }),
    };
}

/**
 * 走几个「没有新用户消息 + 同一个失败工具」的回合（攒无推进轮 → 层4 多窗口燃烧率判空转）。
 *
 * ★ 形状照 `test/sentinel-runtime.test.mjs` 里那条**已验证**的配方：
 *   第 1 回合用户发话 + 模型回答；之后几回合没有新用户消息 + 同一个失败工具。
 * ★ 2026-12-19：旧层3 已删；第 9 回合长窗 8 轮填满后由层4 判空转，默认档 detectFrom=3、
 *   maxHints=2 ⇒ 第 11/12 次判空转提示、第 13 回合 stop ⇒ 循环跑到 20 足够覆盖。
 *
 * @param {Map<string, Function>} handlers 事件表。
 * @param {string} sessionId 会话 id。
 * @returns {Promise<void>}
 */
async function driveIdleRounds(handlers, sessionId) {
    const session = sessionOf(sessionId);
    // ① 第 1 回合：真人发话 + 模型正文回答。
    await handlers.get('agent/pre-step')({ ...session, turn: 1 }, async () => ({
        messages: [humanMessage('帮我把周报发给张三')],
    }));
    handlers.get('session/event')({ id: sessionId }, {
        type: 'assistant/message',
        data: { turn: 1, message: { content: [{ text: '已经发完了。' }] } },
    });
    await handlers.get('agent/turn-stopping')({ ...session, turn: { id: '1' } });

    // ② 之后几回合：没有新用户消息 + 同一个失败的工具调用（无推进轮，层4 在第 9 回合起判空转）。
    for (let turnNo = 2; turnNo <= 20; turnNo += 1) {
        await handlers.get('agent/pre-step')({ ...session, turn: turnNo }, async () => ({ messages: [] }));
        const execution = { sessionId, name: 'ops_grep', args: { pattern: 'x' } };
        await handlers.get('tools/pre-execute')(execution, async () => undefined);
        handlers.get('tools/result')(execution, { content: '同样的报错', isError: true });
        await handlers.get('agent/turn-stopping')({ ...session, turn: { id: String(turnNo) } });
    }
}

test('② 默认模式（active）：空转命中 ⇒ 真的 disarm 原生目标', async () => {
    // ★ 环境里的「空转拦截」开关是**模块级**的（别的用例会改它）⇒ 这里定住，
    //   测完恢复 —— 免得这条用例的结果取决于运行它的那台机器的设置。
    const beforeEnabled = getIdleEnabled();
    const beforeRhythm = getIdleRhythmProfile();
    setIdleEnabled(true);
    setIdleRhythmProfile(RHYTHM);
    const mounted = mountPlugin();
    try {
        await driveIdleRounds(mounted.handlers, 's-t245-stop-1');
        assert.ok(
            mounted.disarmCalls.length >= 1,
            '★★ 默认模式下空转命中必须真的 disarm 原生目标（以前这条路整个不可达）',
        );
    } finally {
        mounted.cleanup();
        setIdleEnabled(beforeEnabled);
        setIdleRhythmProfile(beforeRhythm.id);
    }
});

test('② 对照：用户自己关掉拦截（idle.stop=false）⇒ 不许 disarm', async () => {
    const beforeEnabled = getIdleEnabled();
    const beforeRhythm = getIdleRhythmProfile();
    setIdleEnabled(true);
    setIdleRhythmProfile(RHYTHM);
    const mounted = mountPlugin({ idle: { stop: false } });
    try {
        await driveIdleRounds(mounted.handlers, 's-t245-stop-2');
        assert.equal(
            mounted.disarmCalls.length,
            0,
            '★★ 关掉拦截就一次都不许停（这个旋钮在默认模式下也必须管用）',
        );
    } finally {
        mounted.cleanup();
        setIdleEnabled(beforeEnabled);
        setIdleRhythmProfile(beforeRhythm.id);
    }
});
