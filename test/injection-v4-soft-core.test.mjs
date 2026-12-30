/**
 * v4 注入整改 · 纯逻辑层行为测试（t3；t10 按用户最新口径删除旧 shortfall）。
 *
 * 覆盖：
 *   §3 v4 的五条软提示文案工厂逐字断言（v4 原文 + 参数替换：toolFail / loop / idle /
 *       textRepeat 提前 / textRepeat 截断后）；
 *   §2.3 createInterruptTracker：真实执行后达阈值才返回一次事件（不返回 deny/cancel），
 *        toolFail/loop 各自独立、只清自己、同调用 toolFail 优先、只读工具不参与 toolFail；
 *   §2.4 空转：同一连续 idle 段只产一次 idleReminder，恢复 non-idle 后复位、下一段再来一次；
 *   §2.5 textRepeat 两句文案同家族；
 *   §2.2 / §2.4 / §2.5 旧文案、旧策略层、旧模块（src/stuck.js、src/shortfall.js）已删干净；
 *   用户最新口径：旧「轮次控制 · 软提示」（shortfall / 交付没达到预期）整套删除 ——
 *   src/shortfall.js 不再存在，round-control-soft 不再导出 shortfallSoftText / selfAcceptSoftText
 *   （防复活断言见「五、防复活」一节）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as soft from '../src/round-control-soft.js';
import {
    createInterruptTracker,
    DEFAULT_TOOL_FAIL_MAX,
    DEFAULT_LOOP_MAX,
    isInterruptDenialText,
} from '../src/interrupt.js';
import * as idleGuard from '../src/idle-guard.js';
import * as idleV2 from '../src/idle-v2.js';
import { createDetectRuntime } from '../src/detect-runtime.js';
import * as streamBreaker from '../src/stream-breaker.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/injection-v4-soft-core.test.mjs' });

const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const NOW = 1_700_000_000_000;

function readSrc(name) {
    return fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
}

// ════════════════════════════════════════════════════════════════════════════
// 一、§3 文案逐字定稿
// ════════════════════════════════════════════════════════════════════════════

test('常量：统一头与内部审计 class', () => {
    assert.equal(soft.ROUND_CONTROL_SOFT_HEADER, '【轮次控制 · 软提示】');
    assert.equal(soft.ROUND_CONTROL_SOFT_CLASS, 'round-control');
});

test('文案工厂导出表只有 v4 五条 + 2 常量（不再有 shortfall 相关导出）', () => {
    const expectedFunctions = [
        'toolFailSoftText', 'loopSoftText', 'idleSoftText',
        'textRepeatWarningSoftText', 'textRepeatBrokenSoftText',
    ];
    for (const name of expectedFunctions) {
        assert.equal(typeof soft[name], 'function', name + ' 必须是函数');
    }
    assert.deepEqual(
        Object.keys(soft).sort(),
        [...expectedFunctions, 'ROUND_CONTROL_SOFT_CLASS', 'ROUND_CONTROL_SOFT_HEADER'].sort(),
        'round-control-soft 的导出表必须恰好是 2 常量 + 5 个文案工厂',
    );
    assert.equal(typeof soft.shortfallSoftText, 'undefined', 'shortfallSoftText 不得复活');
    assert.equal(typeof soft.selfAcceptSoftText, 'undefined', 'selfAcceptSoftText 不得复活');
    for (const name of Object.keys(soft)) {
        assert.equal(/shortfall|selfAccept/i.test(name), false, '导出名不得含 shortfall/selfAccept：' + name);
    }
});

test('toolFailSoftText：v4 原文逐字 + 工具名/次数替换', () => {
    assert.equal(
        soft.toolFailSoftText({ toolName: 'pwsh', count: 6 }),
        '【轮次控制 · 软提示】工具「pwsh」已连续 6 次报同一个错。请自行判断是否异常；若确实有问题，建议转换思路，不要原样反复尝试。',
    );
});

test('loopSoftText：v4 原文逐字 + 工具名/次数替换', () => {
    assert.equal(
        soft.loopSoftText({ toolName: 'read', count: 5 }),
        '【轮次控制 · 软提示】检测到工具「read」最近 5 次调用结果相同（或 A→B 来回摆）。请自行判断是否在原地打转；若确实如此，建议转换思路，不要原样反复尝试。',
    );
});

test('idleSoftText：逐字；同时说清「换思路」与「只用 goal_ask 挂起并停手等回复」，不宣称已拦截', () => {
    const text = soft.idleSoftText();
    assert.equal(
        text,
        '【轮次控制 · 软提示】检测到最近几轮没有新的进展。请自行判断：还有别的办法就换个思路，不要原样反复尝试；如果只能等用户（等拍板、等回复），别原地重试，还没挂起问题就先用 goal_ask(action:"ask") 把问题挂起，然后停手等回复，别把未完成标成完成。',
    );
    assert.ok(text.includes('还有别的办法就换个思路'), '有别的出路 ⇒ 换思路');
    assert.ok(text.includes('只能等用户'), '只能等用户 ⇒ 走挂起并停手分支');
    assert.equal(text.includes('重启'), false, 'F4：语义不明的重启项已删除');
    assert.ok(text.includes('goal_ask(action:"ask")'), '明确给出挂起问题的工具与动作');
    assert.ok(text.includes('停手等回复'), '挂起后停手等回复');
    assert.ok(text.includes('别把未完成标成完成'), '未完成不许标完成');
    assert.equal(/已拦截|已强制打断|已停下/.test(text), false, '不许说成已拦截/已强制打断');
});

test('textRepeatWarningSoftText：v4 原文逐字（括号只写次数与上限；上限缺省时省略括号）', () => {
    assert.equal(
        soft.textRepeatWarningSoftText({ count: 45, limit: 50 }),
        '【轮次控制 · 软提示】刚才那段输出已连续重复 45 次（上限 50 次）。请自行判断是否在重复；若确实如此，建议换个说法，不要原样再贴一遍。',
    );
    assert.equal(
        soft.textRepeatWarningSoftText({ count: 3 }),
        '【轮次控制 · 软提示】刚才那段输出已连续重复 3 次。请自行判断是否在重复；若确实如此，建议换个说法，不要原样再贴一遍。',
    );
});

test('textRepeatBrokenSoftText：v4 原文逐字；unit 不写进文案', () => {
    const text = soft.textRepeatBrokenSoftText({ count: 50, unit: '同样的错误日志又贴了一遍' });
    assert.equal(
        text,
        '【轮次控制 · 软提示】刚才那段输出因连续重复 50 次已被截断。请回到原任务，换个说法继续，不要原样反复尝试。',
    );
    assert.equal(text.includes('同样的错误日志'), false, '不得把重复片段又贴一遍');
});

test('所有软提示同一个头；缺参不抛错（次数写 ?、工具名写 ?）', () => {
    const all = [
        soft.toolFailSoftText({ toolName: 'pwsh', count: 6 }),
        soft.loopSoftText({ toolName: 'read', count: 5 }),
        soft.idleSoftText(),
        soft.textRepeatWarningSoftText({ count: 45, limit: 50 }),
        soft.textRepeatBrokenSoftText({ count: 50, unit: '' }),
    ];
    for (const one of all) {
        assert.ok(one.startsWith(soft.ROUND_CONTROL_SOFT_HEADER), '必须以统一头开头：' + one);
        assert.equal(one.includes('\n'), false, '软提示必须一行：' + one);
        assert.equal(/已拦截|强制打断|立刻停下/.test(one), false, '软提示不得说成拦截：' + one);
    }
    assert.equal(typeof soft.toolFailSoftText(), 'string');
    assert.equal(soft.toolFailSoftText().includes('「?」'), true);
    assert.equal(soft.loopSoftText({}).includes('最近 ? 次'), true);
    assert.equal(soft.textRepeatWarningSoftText({}).includes('已连续重复 ? 次。'), true);
    assert.equal(soft.textRepeatBrokenSoftText().includes('因连续重复 ? 次已被截断'), true);
});

// ════════════════════════════════════════════════════════════════════════════
// 三、interrupt.js：record(entry) 真实执行后达阈值返回一次事件
// ════════════════════════════════════════════════════════════════════════════

const failEntry = (over = {}) => ({
    toolName: 'pwsh',
    args: { command: 'node -e "process.exit(7)"' },
    isError: true,
    errorText: 'Command failed with exit code 7',
    resultText: 'Command failed with exit code 7',
    ...over,
});
const okEntry = (over = {}) => ({
    toolName: 'read',
    args: { file: 'a.txt' },
    isError: false,
    errorText: '',
    resultText: 'file content v1',
    ...over,
});

test('tracker 不再有 judge（无调用前拦截路径）；事件不含 deny/cancel 字段', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 99 } });
    assert.equal('judge' in tracker, false);
    assert.equal(typeof tracker.record, 'function');
    assert.equal(typeof tracker.reset, 'function');
    assert.equal(DEFAULT_TOOL_FAIL_MAX, 6);
    assert.equal(DEFAULT_LOOP_MAX, 3);

    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    const event = tracker.record(failEntry());
    assert.deepEqual(Object.keys(event).sort(), ['count', 'kind', 'threshold', 'toolName']);
    assert.deepEqual(event, { kind: 'toolFail', count: 3, threshold: 3, toolName: 'pwsh' });
    assert.equal('deny' in event || 'cancel' in event || 'action' in event, false);
});

test('toolFail：达阈值一次后重新累计；成功或换错会断链；被拒绝的调用不算失败', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 99 } });
    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.deepEqual(tracker.record(failEntry())?.kind, 'toolFail');
    // 命中后已清零：再来两次不触发，第三次再触发
    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.deepEqual(tracker.record(failEntry())?.kind, 'toolFail');

    // 成功一次断链
    assert.equal(tracker.record(okEntry({ toolName: 'pwsh' })), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.deepEqual(tracker.record(failEntry())?.kind, 'toolFail');

    // 换一个错：旧链断掉，新错从 1 起算（两次新错只是 2/3，再回旧错要从头累计 3 次）
    assert.equal(tracker.record(failEntry({ errorText: 'different error text' })), null);
    assert.equal(tracker.record(failEntry({ errorText: 'different error text' })), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.deepEqual(tracker.record(failEntry())?.kind, 'toolFail');

    // 被拒绝 / 拒绝回执的调用：不动 fail 链、不计失败
    const t2 = createInterruptTracker({ toolFail: { max: 2 }, loop: { max: 99 } });
    assert.equal(t2.record(failEntry({ rejected: true })), null);
    assert.equal(t2.record(failEntry({ rejected: true })), null);
    assert.equal(t2.record(failEntry({ rejected: true })), null);
    assert.equal(isInterruptDenialText('Error: 【目标契约守卫】现在不能改这个文件'), true);
    assert.equal(t2.record(failEntry({ errorText: '【目标契约守卫】现在不能改这个文件' })), null);
    assert.equal(t2.record(failEntry({ errorText: '' })), null, '报错正文空 ⇒ 旧链断掉不累计');
    assert.equal(t2.record(failEntry()), null);
    assert.deepEqual(t2.record(failEntry())?.kind, 'toolFail');
});

test('toolFail 只看连续同一个错；两个工具各自独立', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 2 }, loop: { max: 99 } });
    assert.equal(tracker.record(failEntry({ toolName: 'pwsh', errorText: 'err A' })), null);
    assert.equal(tracker.record(failEntry({ toolName: 'read', errorText: 'err A' })), null);
    assert.deepEqual(tracker.record(failEntry({ toolName: 'pwsh', errorText: 'err A' })), {
        kind: 'toolFail', count: 2, threshold: 2, toolName: 'pwsh',
    });
    assert.deepEqual(tracker.record(failEntry({ toolName: 'read', errorText: 'err A' })), {
        kind: 'toolFail', count: 2, threshold: 2, toolName: 'read',
    });
});

test('只读工具：不参与 toolFail，但 loop 仍登记', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 2 }, loop: { max: 2 } });
    const readonlyFail = failEntry({ toolName: 'read', readonly: true, errorText: 'ENOENT' });
    // 前两次：toolFail 不计；loop 窗口在第 2 次就满 ⇒ 返回 loop 事件（证明 loop 仍登记）
    assert.equal(tracker.record(readonlyFail), null);
    assert.deepEqual(tracker.record(readonlyFail), {
        kind: 'loop', count: 2, threshold: 2, toolName: 'read',
    });
    // 继续重复：永远只有 loop，不会有 toolFail
    assert.equal(tracker.record(readonlyFail), null);
    assert.deepEqual(tracker.record(readonlyFail)?.kind, 'loop');
});

test('loop：最近 N 次「归一化参数 + 结果」相同 ⇒ 第 N 次返回事件并只清自己', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 99 }, loop: { max: 3 } });
    assert.equal(tracker.record(okEntry({ args: { file: 'a.txt', ts: 1700000000001 } })), null);
    assert.equal(tracker.record(okEntry({ args: { file: 'a.txt', ts: 1700000000002 } })), null);
    const event = tracker.record(okEntry({ args: { file: 'a.txt', ts: 1700000000003 } }));
    assert.deepEqual(event, { kind: 'loop', count: 3, threshold: 3, toolName: 'read' });
    // 已清 loop 窗口：下一次重新攒
    assert.equal(tracker.record(okEntry({ args: { file: 'a.txt', ts: 1700000000004 } })), null);

    // 结果变了 = 有进展，不触发
    const t2 = createInterruptTracker({ toolFail: { max: 99 }, loop: { max: 3 } });
    assert.equal(t2.record(okEntry({ resultText: 'v1' })), null);
    assert.equal(t2.record(okEntry({ resultText: 'v2' })), null);
    assert.equal(t2.record(okEntry({ resultText: 'v3' })), null);

    // 耗时字段归一化后算同一个结果
    const t3 = createInterruptTracker({ toolFail: { max: 99 }, loop: { max: 3 } });
    assert.equal(t3.record(okEntry({ resultText: 'durationMs: 111' })), null);
    assert.equal(t3.record(okEntry({ resultText: 'durationMs: 222' })), null);
    assert.deepEqual(t3.record(okEntry({ resultText: 'durationMs: 333' }))?.kind, 'loop');
});

test('loop：来回摆 A→B→A→B 达到窗口 ⇒ 返回 loop 事件；普通 A、B 混跑不触发', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 99 }, loop: { max: 5 } });
    // loopMax=5 ⇒ 摆动窗口 span = 2 * max(2, ceil(5/2)) = 6
    const a = okEntry({ toolName: 'read', args: { file: 'a' }, resultText: 'ra' });
    const b = okEntry({ toolName: 'read', args: { file: 'b' }, resultText: 'rb' });
    for (const e of [a, b, a, b, a]) {
        assert.equal(tracker.record(e), null);
    }
    const event = tracker.record(b);
    assert.deepEqual(event, { kind: 'loop', count: 6, threshold: 5, toolName: 'read' });

    // A, B, B, A... 不交替 ⇒ 不触发
    const t2 = createInterruptTracker({ toolFail: { max: 99 }, loop: { max: 5 } });
    for (const e of [a, b, b, a, b]) assert.equal(t2.record(e), null);
    assert.equal(t2.record(a), null);
});

test('同一次调用双命中：只返回 toolFail，且 loop 窗口一并被消费（下一条不补发）', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 3 } });
    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    const event = tracker.record(failEntry());
    assert.deepEqual(event, { kind: 'toolFail', count: 3, threshold: 3, toolName: 'pwsh' });
    // 若 loop 窗口没被消费，下一条相同调用会立刻返回 loop —— 必须为 null（重新累计）
    assert.equal(tracker.record(failEntry()), null);
});

test('toolFail 命中只清自己的链，不清 loop 进度（loop 照常累计到自己的阈值）', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 3 }, loop: { max: 5 } });
    assert.equal(tracker.record(failEntry()), null);
    assert.equal(tracker.record(failEntry()), null);
    assert.deepEqual(tracker.record(failEntry())?.kind, 'toolFail'); // 第 3 次：toolFail 命中；loop 已 3/5
    assert.equal(tracker.record(failEntry()), null); // loop 4/5
    const loopEvent = tracker.record(failEntry()); // loop 5/5
    assert.deepEqual(loopEvent, { kind: 'loop', count: 5, threshold: 5, toolName: 'pwsh' });
});

test('tracker：reset 清空全部；畸形输入不抛错', () => {
    const tracker = createInterruptTracker({ toolFail: { max: 2 }, loop: { max: 2 } });
    assert.equal(tracker.record(null), null);
    assert.equal(tracker.record({}), null);
    assert.equal(tracker.record({ toolName: 'read', args: null, resultText: undefined }), null);
    assert.equal(tracker.record(failEntry()), null);
    tracker.reset();
    assert.equal(tracker.record(failEntry()), null, 'reset 后重新从 1 累计');
    assert.deepEqual(tracker.record(failEntry())?.kind, 'toolFail');
});

// ════════════════════════════════════════════════════════════════════════════
// 四、idle-v2 只判 verdict；旧策略层已删；idle-guard 只剩 disarmNativeGoal
// ════════════════════════════════════════════════════════════════════════════

test('idle-v2：策略层导出已删除，detectIdleV2 保留且等待/终态仍豁免', () => {
    assert.equal('idleV2HintText' in idleV2, false);
    assert.equal('decideIdleV2Action' in idleV2, false);
    assert.equal('createIdleV2PolicyState' in idleV2, false);
    assert.equal(typeof idleV2.detectIdleV2, 'function');
    assert.equal(typeof idleV2.createIdleV2State, 'function');
    assert.equal(typeof idleV2.idleV2ErrorSignature, 'function');
    assert.equal(typeof idleV2.idleV2ResultFingerprint, 'function');

    const waiting = idleV2.detectIdleV2({ rounds: [], runningSubagents: 2 });
    assert.equal(waiting.verdict, 'waiting');
    assert.equal(waiting.idle, false);
    assert.deepEqual(Object.keys(waiting.state), ['burn']);

    const terminal = idleV2.detectIdleV2({
        rounds: [],
        milestones: [{ title: 'a', done: true }],
        ownTasks: [],
    });
    assert.equal(terminal.verdict, 'terminal');
    assert.equal(terminal.idle, false);

    const fresh = idleV2.createIdleV2State();
    assert.deepEqual(fresh, { burn: { active: false } });
});

test('idle-guard：只导出 disarmNativeGoal（且行为不变）', () => {
    assert.deepEqual(Object.keys(idleGuard), ['disarmNativeGoal']);
    assert.equal('IDLE_STOP_MESSAGE' in idleGuard, false);
    assert.equal('takeIdleNotice' in idleGuard, false);
    assert.equal('decideIdleAction' in idleGuard, false);
    assert.equal('IDLE_RHYTHM_PROFILES' in idleGuard, false);
});

test('idle-guard.disarmNativeGoal：没有 goals 服务时返回 disarm-unavailable，绝不抛', async () => {
    assert.deepEqual(await idleGuard.disarmNativeGoal({}), { disarmed: false, reason: 'disarm-unavailable' });
    let called = 0;
    const out = await idleGuard.disarmNativeGoal({ goals: { disarm() { called += 1; } }, agent: {} });
    assert.equal(called, 1);
    assert.equal(out.disarmed, true);
});

// ════════════════════════════════════════════════════════════════════════════
// 五、detect-runtime：同一连续 idle 段只产一次 idleReminder，恢复后复位
// ════════════════════════════════════════════════════════════════════════════

function makeRuntime() {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-v4-idle-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({ stateDir, now: () => NOW, logger });
    return { runtime, stateDir };
}

function preStep(sessionId, quote, turn) {
    const messages = quote === '' ? [] : [{ role: 'user', content: quote }];
    return { sessionId, turn, decision: { messages } };
}
function turnStopping(sessionId, turn) {
    return { sessionId, turn: { id: String(turn) } };
}
function assistantEvent(text, turn) {
    return { type: 'assistant/message', data: { turn, message: { content: [{ text }] } } };
}

test('detect-runtime：连续 idle 段第一次产 idleReminder；同段后续回合不再产；恢复后新段再产一次', () => {
    const { runtime } = makeRuntime();
    const step = (turn, { quote = '', failing = true, reply = '' } = {}) => {
        runtime.onUserMessage(preStep('s1', quote, turn));
        if (reply !== '') runtime.onAssistantText({ id: 's1' }, assistantEvent(reply, turn));
        if (failing) {
            runtime.onToolCall(
                { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                { content: '同样的报错', isError: true },
            );
        }
        return runtime.onTurnEnd(turnStopping('s1', turn));
    };

    // 第 1 回合：用户发话 + 模型回答 + 无失败工具 ⇒ 有推进，不判空转
    let decision = step(1, { quote: '帮我把周报发给张三', failing: false, reply: '已经发完了。' });
    assert.equal(decision.idleReminder, '');
    assert.equal(decision.idle?.verdict?.idle, false);

    // 之后连续无推进回合：先攒满长窗，某一次首次判 idle ⇒ 只在那一次产 idleReminder
    const emittedTurns = [];
    let firstIdleTurn = -1;
    for (let turn = 2; turn <= 14; turn += 1) {
        decision = step(turn);
        if (decision.idle?.verdict?.idle === true && firstIdleTurn < 0) firstIdleTurn = turn;
        if (decision.idleReminder !== '') emittedTurns.push(turn);
        if (decision.idleReminder !== '') {
            assert.equal(decision.idleReminder, soft.idleSoftText());
            assert.equal(decision.text, soft.idleSoftText());
            assert.equal(decision.kind, 'idle');
            assert.equal(decision.injected, true, '产出了信号（是否注入由接线层按开关决定）');
            assert.equal(decision.idle.action, 'remind');
            assert.equal(decision.idle.hintText, soft.idleSoftText());
            assert.equal(decision.idle.stop, false);
            assert.equal(decision.idle.stopText, '');
            assert.equal(decision.idle.conditions, null);
        } else {
            assert.equal(decision.text, '');
            assert.equal(decision.kind, '');
            assert.equal(decision.injected, false);
            assert.equal(decision.idle.stop, false, 'v4 空转永不停轮');
        }
    }
    assert.ok(firstIdleTurn > 0, '这段配方必须能走到 idle');
    assert.deepEqual(emittedTurns, [firstIdleTurn], '一个连续 idle 段只能产一次 idleReminder');

    // 恢复：用户发新话 + 模型回答 + 工具成功（有推进）⇒ 复位
    decision = step(15, { quote: '换个新任务：统计文件数', failing: false, reply: '好的，我来统计。' });
    assert.equal(decision.idle?.verdict?.idle, false);
    assert.equal(decision.idleReminder, '');

    // 新的一段连续 idle：再次只产一次 idleReminder
    const secondSegmentEmitted = [];
    for (let turn = 16; turn <= 34; turn += 1) {
        decision = step(turn);
        if (decision.idleReminder !== '') {
            assert.equal(decision.idleReminder, soft.idleSoftText());
            secondSegmentEmitted.push(turn);
        }
    }
    assert.equal(secondSegmentEmitted.length, 1, '恢复 non-idle 后下一段重新产出一次：' + secondSegmentEmitted.join(','));
});

test('detect-runtime：消息提醒不再产出（文本只可能来自 idleReminder）；旧注入门方法已删', () => {
    const { runtime } = makeRuntime();
    assert.equal('noteInjection' in runtime, false);
    assert.equal('injectionOwner' in runtime, false);

    // 用户发话、模型沉默 —— 旧版这里可能产消息提醒；v4 起 text 恒为空（只有 idleReminder 才可能有文本）
    runtime.onUserMessage(preStep('s2', '你帮我确认一下这个问题怎么回答', 1));
    const decision = runtime.onTurnEnd(turnStopping('s2', 1));
    assert.equal(decision.text, decision.idleReminder);
    assert.equal(decision.idleReminder, '', '只跑 1 回合不会判空转，也不该有消息提醒文本');
    assert.equal(decision.kind, '');
    assert.equal(decision.injected, false);
    assert.equal(decision.idle?.stop, false);
    assert.equal(decision.idle?.stopText, '');
});

// ════════════════════════════════════════════════════════════════════════════
// 六、旧文案 / 旧模块 / 旧策略删干净（只扫 t3 负责的模块）
// ════════════════════════════════════════════════════════════════════════════

test('t3 模块源码：旧文案/旧策略名不再出现；src/stuck.js 与 src/shortfall.js 已删除', () => {
    const banned = [
        '【轮次控制 · 软提示 · 提醒】',
        '【轮次控制·预警】',
        '【轮次控制 · 已拦截这一步】',
        '【轮次控制 · 已停止本轮】',
        '【空转提醒】',
        '【空转升级】',
        '这件事累计已经没干好',
        'IDLE_STOP_MESSAGE',
        'decideIdleAction',
        'idleV2HintText',
        'decideIdleV2Action',
        'IDLE_RHYTHM',
        'noteInjection',
        'injectionOwner',
        'selfAcceptConfirmText',
        'userRejectConfirmText',
    ];
    for (const name of ['round-control-soft.js', 'interrupt.js', 'idle-guard.js', 'idle-v2.js', 'detect-runtime.js']) {
        const source = readSrc(name);
        for (const word of banned) {
            assert.equal(source.includes(word), false, name + ' 不应再出现：' + word);
        }
    }
    assert.equal(fs.existsSync(path.join(SRC_DIR, 'stuck.js')), false, '旧 src/stuck.js 必须删除');
    assert.equal(fs.existsSync(path.join(SRC_DIR, 'shortfall.js')), false, '旧 src/shortfall.js 必须删除');
    assert.equal(typeof streamBreaker.createStreamBreaker, 'function', '文本重复硬截断模块保留');
});

// ════════════════════════════════════════════════════════════════════════════
// 二、防复活：旧 shortfall（「轮次控制 · 软提示」/交付没达到预期）整套删除
// ════════════════════════════════════════════════════════════════════════════

test('shortfall 防复活：模块不在、文案工厂不存在、round-control-soft 源码不含 shortfall/selfAccept、无落盘依赖', () => {
    // 1) 模块文件已删除（不再有 shortfall 判定/计数/阈值/自我验收读取逻辑）
    assert.equal(fs.existsSync(path.join(SRC_DIR, 'shortfall.js')), false, 'src/shortfall.js 必须不存在');

    // 2) round-control-soft 导出表不含任何 shortfall / selfAccept 相关符号
    assert.equal(typeof soft.shortfallSoftText, 'undefined');
    assert.equal(typeof soft.selfAcceptSoftText, 'undefined');
    assert.equal('shortfallSoftText' in soft, false);
    assert.equal('selfAcceptSoftText' in soft, false);
    for (const name of Object.keys(soft)) {
        assert.equal(/shortfall|selfAccept/i.test(name), false, '导出名不得含 shortfall/selfAccept：' + name);
    }

    // 3) 文案源码里不再有 shortfall 字样（连历史说明都不留）
    const source = readSrc('round-control-soft.js');
    assert.equal(/shortfall/i.test(source), false, 'round-control-soft.js 不应再出现 shortfall 字样');
    assert.equal(/selfAccept/i.test(source), false, 'round-control-soft.js 不应再出现 selfAccept 字样');
    assert.equal(/未达到预期|没达到预期/.test(source), false, '旧 shortfall 文案不得残留');

    // 4) 纯文案模块不读盘/不写盘 ⇒ 不再读写 shortfall-seen.json 或任何状态文件
    assert.equal(/node:fs|from ['"]fs['"]|readFileSync|writeFileSync|shortfall-seen/.test(source), false);
    assert.equal(/import\s/.test(source), false, 'round-control-soft 必须保持零依赖纯函数');
});
