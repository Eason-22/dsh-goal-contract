/**
 * 检测运行层（`src/detect-runtime.js`）的单测。
 *
 * ★ 覆盖 t28 契约的六条：
 *   ① active 模式产出注入文本；legacy 模式只写审计不注入；同一时刻最多一个来源注入；
 *   ② 审计每次判定一行、字段齐全、写失败只 warn；
 *   ③ 状态只落 `<stateDir>/sentinel/`，**ledger 未被写**；
 *   ④ 异常 fail-open（ledgerRead 抛、payload 是垃圾，都不许抛）；
 *   ⑤ 去重持久化（同一句原话 30 分钟内跨 runtime 实例不重复）；
 *   ⑥ 模式只读（没有改模式的接口）。
 *
 * ★ 测试**全部用临时目录**：任何一条用例都不许碰真状态目录
 *   （插件状态目录里有老账本与老检测的状态，写坏一次要人工修）。
 * ★ `now` 一律注入固定时刻 ⇒ 同输入同输出，去重窗口可以精确验。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    DETECT_ACTION_INJECT,
    DETECT_ACTION_NONE,
    DETECT_ACTION_SKIP,
    DETECT_KIND_IDLE,
    DETECT_KIND_MESSAGE,
    INJECT_SOURCE_SENTINEL,
    buildIdleV2Rounds,
    createDetectRuntime,
    encodeFingerprintToken,
    // ★ t84（F4）：账本读的超时兜底。
    withSentinelTimeout,
} from '../src/detect-runtime.js';

const NOW = 1_700_000_000_000;
const RHYTHM = 'r3-hint2-stop5';

/** 收集 warn 的静默 logger（断言「写失败只 warn」要用）。 */
function makeLogger() {
    const warns = [];
    return {
        warns,
        logger: {
            debug() {},
            info() {},
            warn(...args) { warns.push(args.join(' ')); },
            error() {},
        },
    };
}

/** 造一个临时状态目录（用完不用管：OS 临时目录）。 */
function tempDir(tag) {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'goal-sentinel-' + tag + '-'));
}

/** 造一个 `agent/pre-step` 负载（决策里带一条用户消息）。 */
function preStep(sessionId, quote, turn = 7) {
    // ★ 原话为空 ⇒ **不带用户消息**（那是「这一轮没人说话」= 自说自话的场景）。
    //   带一条空内容的 user 消息会被采集层当成「有用户输入」⇒ 判定口径就变了。
    const messages = quote === '' ? [] : [{ role: 'user', content: quote }];
    return { sessionId, turn, decision: { messages } };
}

/** 造一个 `agent/turn-stopping` 负载。 */
function turnStopping(sessionId, turn = 7) {
    return { sessionId, turn: { id: String(turn) } };
}

/** 造一个 `session/event` 的 assistant/message 事件。 */
function assistantEvent(text, turn = 7) {
    return { type: 'assistant/message', data: { turn, message: { content: [{ text }] } } };
}

/** 造一个运行层（默认 active + 固定档位 + 静默 logger）。 */
function makeRuntime(over = {}) {
    const { warns, logger } = makeLogger();
    const stateDir = over.stateDir ?? tempDir('rt');
    const runtime = createDetectRuntime({
        stateDir,
        now: () => NOW,
        logger,
        rhythm: RHYTHM,
        idleEnabled: false, // 默认定住：消息用例不许被空转提示搅和
        ...over,
    });
    return { runtime, stateDir, warns, logger };
}

/**
 * 等审计行落盘（异步写的**唯一等待点**）。
 *
 * ★★ t76〈诊断日志封顶〉：审计走 `appendBoundedLine`（异步 + 单文件 10MB × 保留 3 份轮转）——
 *   「这一行被接受」不等于「已经落盘」。凡是「写完马上读同一个文件」的地方
 *   必须先 await 这一句，否则读到的是 0 行。
 *   ★ 为什么先 `await import(...)`：运行层是**动态** import 那个写入口模块
 *   （静态 import 会成环 ⇒ 模块加载当场炸），所以第一次写的时候那个模块
 *   可能**还在加载** —— 先等它加载完，再 flush，才真的等到了那一行。
 *
 * @returns {Promise<void>}
 */
async function flushAuditWrites() {
    const { flushBoundedAppends } = await import("../src/state-route.js");
    await flushBoundedAppends();
    // ★ 再冲一次：运行层 append 是在 import 之后的微任务里登记的，第一冲可能还没赶上。
    await flushBoundedAppends();
}
/** 读审计文件，返回解析后的行数组。 */
async function readAudit(stateDir) {
    // ★★ t76〈诊断日志封顶〉：审计走唯一写入口 `appendBoundedLine`（**异步**）——
    //   「这一行被接受」不等于「已经落盘」⇒ 读之前必须先等它落盘。
    await flushAuditWrites();
    const file = path.join(stateDir, 'sentinel', 'audit.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}

/**
 * 跑一个**真的能走到空转提示**的场景（2026-12-19 新口径：层4 多窗口燃烧率 + 档位 detectFrom）。
 *
 * ★ 为什么单独造这个 helper：验收要求「注入门在消息提醒与空转提示**两条路**上
 *   都成立」，而空转那条路要走满「连续几轮没进展」才触发 —— 手工拼容易写歪。
 *   这里的配方是实测能稳定走到提示的那一条：
 *   ① 第 1 回合：用户发话 + 模型正文回答 ⇒ 这一句**已处理**（不产生消息提醒）；
 *   ② 之后几回合：**没有新用户消息**（自说自话）+ 无推进的工具调用
 *      ⇒ 长窗攒满 8 轮、无推进轮占比到阈值 ⇒ 层4 判空转 ⇒ 按档位 detectFrom（默认 r3-hint2-stop5 第 3 次起）给提示。
 *   （旧层3 证据式重复已删除：重复本身不再判空转，也不再用它凑提示。）
 *
 * @param {object} runtime 运行层。
 * @param {(turnNo: number) => void} [beforeTurnEnd] 每回合结束前的钩子（用来抢注入门）。
 * @returns {object|null} 空转提示**真的产出来了**的那一回合的判定结果（没走到给 null）。
 */
function driveIdleHint(runtime, beforeTurnEnd) {
    // ① 用户发话 + 模型回答 ⇒ 已处理（这一回合没有消息提醒）
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三', 1));
    runtime.onAssistantText({ id: 's1' }, assistantEvent('已经发完了。', 1));
    runtime.onTurnEnd(turnStopping('s1', 1));

    // ② 之后几回合：没有新用户消息 + 无推进 ⇒ 攒满长窗 8 轮后连续判空转，到 detectFrom 才给提示（默认第 10 回合首次提示）。
    for (let turnNo = 2; turnNo <= 14; turnNo += 1) {
        runtime.onUserMessage(preStep('s1', '', turnNo));
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
            { content: '同样的报错', isError: true },
        );
        if (typeof beforeTurnEnd === 'function') beforeTurnEnd(turnNo);
        const decision = runtime.onTurnEnd(turnStopping('s1', turnNo));
        // ★ 判据用「**提示产出来了**」（`idle.hintText`），不是「注入成功了」——
        //   门挡住注入的那条用例要验的正是「提示有、但没注入」。
        if (String(decision.idle?.hintText ?? '') !== '') return decision;
    }
    return null;
}

// ════════════════════════════════════════════════════════════════════════════
// 一、编码器与适配器（纯函数）
// ════════════════════════════════════════════════════════════════════════════

test('编码器：结果只有小写字母（数字归一化不会碰它）', () => {
    const out = encodeFingerprintToken('u-1a2b3c-42');
    assert.ok(/^[a-z]+$/.test(out), '编码结果必须只有小写字母：' + out);
});

test('编码器：单射 —— 不同指纹不会撞成同一个键（对 ASCII 指纹成立）', () => {
    const a = encodeFingerprintToken('u-abc-1');
    const b = encodeFingerprintToken('u-abd-1');
    const c = encodeFingerprintToken('a-abc-2');
    assert.notEqual(a, b);
    assert.notEqual(a, c);
    assert.notEqual(b, c);
    // 空值也给一个稳定结果
    assert.equal(encodeFingerprintToken(null), '');
    assert.equal(encodeFingerprintToken(undefined), '');
});

test('编码器：「单射」只对 ASCII 指纹成立（非 ASCII 会撞，如实钉住）', () => {
    // ★ 编码是 `charCode % 676` ⇒ 码点相差 676 的倍数的两个字符会撞。
    //   活动指纹全是 ASCII（u-/h-/a-/r- 开头的十六进制串）⇒ 实际不受影响；
    //   但这条断言**不能**写成「任何字符串都不撞」（那是假的）。
    const zh = String.fromCharCode(0x4e00);
    const zhPlus676 = String.fromCharCode(0x4e00 + 676);
    assert.equal(
        encodeFingerprintToken(zh),
        encodeFingerprintToken(zhPlus676),
        '非 ASCII 确实会撞（这是已知口径损失，不是 bug）',
    );
    // 对照：ASCII 指纹不撞
    assert.notEqual(encodeFingerprintToken('u-abc-1'), encodeFingerprintToken('u-abc-2'));
});

test('适配器：活动回合 → idle-v2 round（calls/results 按 callId 对齐）', () => {
    const turns = [{
        turnNo: 3,
        startedAt: NOW - 1000,
        userMessages: [{ fingerprint: 'u-1-5' }],
        bodyChars: 12,
        bodyInjected: false,
        bodyFingerprint: 'h-abc-12',
        tools: [
            { tool: 'ops_grep', argsFingerprint: 'a-x-9', ok: true, resultFingerprint: 'r-y-30', wrote: false, dispatched: false },
            { tool: 'write', argsFingerprint: 'a-z-20', ok: null, resultFingerprint: '', wrote: true, dispatched: false },
        ],
    }];
    const rounds = buildIdleV2Rounds(turns);
    // ★★ t84（F2）：一个活动回合**拆成多轮** —— 每个工具调用一轮 + 一轮正文。
    //   （层3 的「同一动作→同一观察 4 次」是**按不同轮次**计的：
    //    以前一回合只成一轮 ⇒ 真机那 4 次失败调用全挤在一轮里 ⇒ 只能算 1 次 ⇒ 层3 永远打不中。）
    assert.equal(rounds.length, 3, '两个工具调用 + 一轮正文 = 三轮');
    const round = rounds[0];
    assert.equal(round.turn, 3);
    assert.equal(round.userInput, true);
    assert.equal(round.calls.length, 1, '每个工具调用各自一轮');
    assert.equal(round.results.length, 1, '只有拿到结果的那条才进 results');
    assert.equal(round.calls[0].callId, round.results[0].callId, 'callId 必须对齐');
    assert.equal(round.calls[0].name, 'ops_grep');
    // 编码后的参数里没有数字 ⇒ idle-v2 的数字归一化不会改变它
    assert.ok(/^[a-z]*$/.test(round.calls[0].args));
    // ★ 第二个工具调用各自一轮（没拿到结果 ⇒ 没有 result）。
    assert.equal(rounds[1].calls.length, 1);
    assert.equal(rounds[1].calls[0].name, 'write');
    assert.equal(rounds[1].results.length, 0);
    // ★ 正文轮：没有工具调用 ⇒ 推进标记按「用户输入 + 正文」算。
    assert.equal(rounds[2].calls.length, 0);
    assert.equal(rounds[2].advance, true);
});

test('适配器：同一用户轮内的多个模型步 ⇒ 同一个 userTurn（层3 的分组键）', () => {
    // ★★ t84（F2）：真机上「一个用户回合里连做 4 次同一件失败的事」=
    //   **一个活动回合里的 4 个工具调用** ⇒ 拆出来的 4 轮必须落在**同一个用户轮**里，
    //   否则层3 的分组每组只有 1 轮 ⇒ 真机上永远打不中。
    const rounds = buildIdleV2Rounds([{
        turnId: 'turn-7',
        turnNo: 7,
        startedAt: NOW,
        userMessages: [{ fingerprint: 'u-1-5' }],
        tools: [
            { tool: 'ops_bash', argsFingerprint: 'a-1', ok: false, errorSignature: 'e-1', wrote: false, dispatched: false },
            { tool: 'ops_bash', argsFingerprint: 'a-1', ok: false, errorSignature: 'e-1', wrote: false, dispatched: false },
            { tool: 'ops_bash', argsFingerprint: 'a-1', ok: false, errorSignature: 'e-1', wrote: false, dispatched: false },
            { tool: 'ops_bash', argsFingerprint: 'a-1', ok: false, errorSignature: 'e-1', wrote: false, dispatched: false },
        ],
    }]);
    assert.equal(rounds.length, 4, '四个工具调用 = 四轮（没有正文就不额外造正文轮）');
    const groups = new Set(rounds.map((one) => one.userTurn));
    assert.equal(groups.size, 1, '★ 同一活动回合拆出来的轮必须共用一个 userTurn（实际 ' + [...groups].join(',') + '）');
    assert.equal(rounds[0].userTurn, 'turn-7');
    // ★ 四次同一失败 ⇒ 四轮都是「无推进」（层4 的燃烧率不再恒 0）。
    for (const one of rounds) assert.equal(one.advance, false, '失败的调用不算推进');
});

test('适配器：没有用户输入的回合沿用上一个用户轮（自说自话仍算同一组）', () => {
    const rounds = buildIdleV2Rounds([
        { turnId: 't1', turnNo: 1, startedAt: NOW, userMessages: [{ fingerprint: 'u-1' }], tools: [] },
        { turnId: 't2', turnNo: 2, startedAt: NOW, userMessages: [], tools: [] },
        { turnId: 't3', turnNo: 3, startedAt: NOW, userMessages: [], tools: [] },
        { turnId: 't4', turnNo: 4, startedAt: NOW, userMessages: [{ fingerprint: 'u-2' }], tools: [] },
    ]);
    assert.equal(rounds[0].userTurn, 't1', '有用户输入 ⇒ 开一个新用户轮');
    assert.equal(rounds[1].userTurn, 't1', '没有用户输入 ⇒ 沿用上一个用户轮');
    assert.equal(rounds[2].userTurn, 't1', '同上');
    assert.equal(rounds[3].userTurn, 't4', '用户又发话了 ⇒ 另开一个用户轮');
    // ★ 自说自话的那几轮 userInput 仍是 false（层3-③ 的口径没变）。
    assert.equal(rounds[1].userInput, false);
    assert.equal(rounds[0].userInput, true);
});

// ════════════════════════════════════════════════════════════════════════════
// t84：接线缺口的回归（F2 层3/层4 可达 · F3 打断补记 · F4 审计落盘时序）
// ════════════════════════════════════════════════════════════════════════════

test('t84 F2：真机形状「一个用户轮内 4 次同一失败动作」⇒ 层3 已删除，不再单独判 idle（燃烧率读数仍可算）', () => {
    // ★ 2026-12-19 新口径（方案模块 3.1）：层3 证据式重复整条删除 ⇒ 同一动作/同一报错重复不再判空转；
    //   只有长窗 8 轮填满且燃烧率达到阈值才由层4 命中。这里同一用户轮 4 次失败调用只有 4 轮（长窗未满）⇒ not-idle。
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '连着试四次那条命令', 1));
    for (let i = 0; i < 4; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_bash', args: { command: 'node -e "process.exit(7)"' } },
            { content: '[exit code: 7] 同样的报错', isError: true },
        );
    }
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));

    assert.notEqual(decision.idle?.verdict?.layer, 3, '★★ 层3 已删除，不得再命中：' + JSON.stringify(decision.idle?.verdict));
    assert.equal(decision.idle?.verdict?.verdict, 'not-idle', '★ 只有 4 轮（长窗未满）⇒ not-idle：' + JSON.stringify(decision.idle?.verdict));
    assert.equal(decision.idle?.verdict?.idle, false);
    assert.ok(
        !String(decision.idle?.verdict?.reason ?? '').includes('层3'),
        '★ 理由里不得再出现层3：' + decision.idle?.verdict?.reason,
    );
    // ★ 燃烧率仍按窗口算出（四轮全无推进 ⇒ 1），但长窗未填满不触发。
    const verdict = decision.idle?.verdict;
    assert.equal(typeof verdict?.burnRate, 'number', '★ 燃烧率要是个数字（不是 null）');
    assert.equal(verdict?.burnRate, 1, '★ 无推进轮占比按真实读数算（4/4=1）');
    assert.equal(verdict?.windows?.full, false, '★ 长窗（8 轮）未填满');
    assert.ok(!verdict?.evidence?.some((one) => /同一动作|同一报错|自说自话|乒乓/.test(one)), '★ 旧层3 证据不得出现');
});

test('t101：真机形状（4 次失败命令的耗时/临时路径/时间戳都不同）⇒ 稳定指纹相同；层3 已删除不再据此判空转', () => {
    // ★ 这条是 **t87 真机复验** 的形状：模型真跑了 4 次同一条失败命令，
    //   但每次输出里的**运行期信息**（耗时、临时路径、时间戳）都不同 ⇒ 采集层归一化后稳定指纹相同。
    //   2026-12-19 起：稳定指纹仍归一化正确，但层3 已删除 ⇒ 这个重复本身不再判空转（长窗未满 ⇒ not-idle）。
    const outputs = [
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 1.23s\n临时文件 /tmp/tmpA1B2\n2026-12-09T01:02:03.456Z',
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 9.87s\n临时文件 /tmp/tmpC3D4\n2026-12-09T01:02:44.001Z',
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 0.42s\n临时文件 /tmp/tmpE5F6\n2026-12-09T01:03:02.789Z',
        '[exit code: 7]\nnode -e "process.exit(7)"\n耗时 12.5s\n临时文件 /tmp/tmpG7H8\n2026-12-09T01:03:19.010Z',
    ];
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '连着试四次那条命令', 1));
    for (const output of outputs) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_bash', args: { command: 'node -e "process.exit(7)"' } },
            { content: output, isError: true },
        );
    }
    // ★ 采集层给出的稳定指纹：四次相同（运行层喂的就是它）。
    const tools = runtime.listTurns('s1')[0].tools;
    assert.equal(tools.length, 4, '★ 四次工具调用都要记上');
    assert.equal(
        new Set(tools.map((one) => one.resultFingerprint)).size,
        1,
        '★ 四次的稳定指纹必须相同（实际：' + JSON.stringify(tools.map((one) => one.resultFingerprint)) + '）',
    );

    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(
        decision.idle?.verdict?.layer,
        3,
        '★★ 层3 已删除：' + JSON.stringify(decision.idle?.verdict),
    );
    assert.equal(decision.idle?.verdict?.verdict, 'not-idle', '★ 4 轮无推进不满足长窗 8 轮 ⇒ not-idle');
    assert.doesNotMatch(
        String(decision.idle?.verdict?.reason ?? ''),
        /反复 4 次|层3/,
        '★ 旧层3 证据不得出现：' + decision.idle?.verdict?.reason,
    );
    // ★ 燃烧率仍按真实读数算（失败的那几次没有推进）。
    assert.equal(decision.idle?.verdict?.burnRate, 1, '★ 4 轮全无推进 ⇒ 燃烧率 1');
});

test('★★★ 新口径（替换旧 t102）：真实运行层 3 次非零退出码的正常命令（isError:false）⇒ 不算失败、不命中层3', () => {
    // ★ 2026-12-19 扩大修复：宿主把非零退出码报成 isError:false（内容里有 [exit code: 9]）
    //   是「命令跑完并返回了结果」—— 退出码是命令结果，不是工具失败。
    //   第 1 次参数键序与后 2 次不同（{"description","command"} vs {"command","description"}）
    //   只用于核对 args 指纹仍是同一个动作；关键读数：三次都是成功、没有报错签名、不判层3。
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '连着试三次那条命令', 1));
    const argsList = [
        { description: '跑一下', command: 'node -e "process.exit(9)"' },
        { command: 'node -e "process.exit(9)"', description: '跑一下' },
        { command: 'node -e "process.exit(9)"', description: '跑一下' },
    ];
    for (const args of argsList) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_bash', args },
            // ★ isError:false —— 宿主就是这么报非零退出码的（只报告、不抛错）。
            { content: '[exit code: 9]\n命令失败', isError: false },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    assert.equal(tools.length, 3, '★ 三次工具调用都要记上');
    assert.equal(
        new Set(tools.map((one) => one.argsFingerprint)).size,
        1,
        '★ 键序不同也算同一个动作（args 指纹必须相同）：' + JSON.stringify(tools.map((one) => one.argsFingerprint)),
    );
    assert.ok(
        tools.every((one) => one.ok === true && one.errorSignature === ''),
        '★ 三次都算成功且没有报错签名（退出码不是失败）：' + JSON.stringify(tools.map((one) => ({ ok: one.ok, e: one.errorSignature }))),
    );
    // 算推进：三个工具轮都带 ok=true ⇒ advance=true。
    const rounds = buildIdleV2Rounds(runtime.listTurns('s1'));
    assert.equal(rounds.length, 3, '三次工具调用 = 三轮');
    assert.ok(rounds.every((one) => one.advance === true), '★ 退出码 9 但有正常结果的命令算有推进：' + JSON.stringify(rounds.map((one) => one.advance)));

    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(
        decision.idle?.verdict?.layer,
        3,
        '★ 不算失败的正常命令不该命中层3（实际：' + JSON.stringify(decision.idle?.verdict) + '）',
    );
    assert.ok(!String(decision.idle?.verdict?.reason ?? '').includes('同一报错'), '层3 的「同一报错」证据不该出现');
});

test('★★★ 新口径：同一用户回合 8 次不同 pwsh 命令、退出码 1 但有正常输出 ⇒ 不算失败、不再判空转层4', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '把八件事各跑一遍', 1));
    const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
    for (const word of words) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'pwsh', args: { command: `Write-Output "${word}"; exit 1` } },
            // 真实命令结果：退出码 1 但有正常输出，宿主报告 isError:false。
            {
                isError: false,
                content: [{ type: 'text', text: `[cwd: resolvedFrom="C:\\\\repo"]\n${word}\n[exit code: 1]\n` }],
                value: { stdout: { text: `${word}\n`, truncated: false }, stderr: { text: '', truncated: false }, exitCode: 1 },
                meta: { opsShell: { exitCode: 1 } },
            },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    assert.equal(tools.length, 8, '8 次 pwsh 都记上了');
    assert.ok(tools.every((one) => one.ok === true && one.errorSignature === ''), '★ 8 次都不算失败、无报错签名');
    const rounds = buildIdleV2Rounds(runtime.listTurns('s1'));
    assert.equal(rounds.length, 8, '8 次工具调用 = 8 轮（同一用户回合）');
    assert.ok(rounds.every((one) => one.advance === true), '★ 8 轮都算有推进（退出码 1 不抹掉推进）');

    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(
        decision.idle?.verdict?.layer,
        4,
        '★ 8 轮都有推进 ⇒ 长窗燃烧率为 0，不该判空转层4（旧口径会因 ok=false 判层4）。实际：'
        + JSON.stringify(decision.idle?.verdict),
    );
    assert.equal(decision.idle?.verdict?.burnRate, 0, '★ 长窗燃烧率应为 0（无推进轮占比 0）');
});

test('★★★ 新口径：3 次相同命令、退出码 1 但有正常输出 ⇒ 不算失败、不判空转层3（循环对照另由轮次控制负责）', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '同一条命令跑三次', 1));
    for (let i = 0; i < 3; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'pwsh', args: { command: 'Write-Output "same"; exit 1' } },
            {
                isError: false,
                content: [{ type: 'text', text: 'same\n[exit code: 1]\n' }],
                meta: { opsShell: { exitCode: 1 } },
            },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    assert.ok(tools.every((one) => one.ok === true && one.errorSignature === ''), '3 次都是成功、无报错签名');
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(
        decision.idle?.verdict?.layer,
        3,
        '★ 退出码 1 的正常输出没有被宿主报成失败 ⇒ 不命中层3「同报错反复」（实际：'
        + JSON.stringify(decision.idle?.verdict) + '）',
    );
});

test('★★★ 对照：真正的宿主失败（isError:true）同一动作同一报错反复 3 次 ⇒ 不再由已删除的层3 判空转（失败签名仍正确归一化）', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '同一条坏命令跑三次', 1));
    for (let i = 0; i < 3; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_bash', args: { command: 'node -e "process.exit(7)"' } },
            { isError: true, content: [{ type: 'text', text: 'Error: EACCES: permission denied' }], error: { message: 'EACCES: permission denied' } },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    assert.ok(tools.every((one) => one.ok === false && one.errorSignature !== ''), '★ 真失败：ok=false 且有归一化报错签名');
    assert.equal(new Set(tools.map((one) => one.errorSignature)).size, 1, '★ 三次失败签名相同（归一化仍在）');
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(decision.idle?.verdict?.layer, 3, '★★ 层3 已删除：真正的宿主失败重复也不再单独判空转（实际：' + JSON.stringify(decision.idle?.verdict) + '）');
    assert.equal(decision.idle?.verdict?.verdict, 'not-idle', '★ 只 3 轮（长窗未满）⇒ not-idle');
    assert.ok(!decision.idle?.verdict?.evidence?.some((one) => /同一报错/.test(one)), '★ 旧层3「同一报错」证据不得出现');
});

test('★★★ 空正文的真实失败（isError:true 但取不到报错正文）重复 3 次 ⇒ 不产生共用签名、不被层3 当同报错', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '同一条取不到报错正文的失败命令跑三次', 1));
    for (let i = 0; i < 3; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_bash', args: { command: 'node -e "process.exit(7)"' } },
            // 宿主报失败，但 content / error 都是空（只有 value.stdout）；旧实现会产出共用签名 e-0-0。
            { isError: true, content: [], error: {}, value: { stdout: { text: `stdout run ${i}`, truncated: false }, exitCode: 7 } },
        );
    }
    const tools = runtime.listTurns('s1')[0].tools;
    assert.equal(tools.length, 3, '三次工具调用都记上');
    assert.ok(tools.every((one) => one.ok === false), '三次都是真实失败（ok=false）');
    assert.ok(tools.every((one) => one.errorSignature === ''), '取不到报错正文 ⇒ errorSignature 为空串（不是 e-0-0）：' + JSON.stringify(tools.map((one) => one.errorSignature)));
    assert.ok(tools.every((one) => one.resultFingerprint === ''), '失败且无报错正文 ⇒ resultFingerprint 也置空，接线层不会把结果指纹当报错签名');
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(
        decision.idle?.verdict?.layer,
        3,
        '★ 空正文失败是未知：不参与「同一个错」比较，不该命中层3（实际：' + JSON.stringify(decision.idle?.verdict) + '）',
    );
});

test('★★★ 新口径后果（替换旧 t102）：只调了退出码非 0 但宿主报成功的命令 ⇒ 算「处理过」⇒ 不触发未处理提醒', () => {
    // 旧 t102 曾把非零退出码判成失败 ⇒ 只调失败命令的回合被当成「没处理」出提醒。
    // 新口径：退出码是命令结果，宿主报告 isError:false ⇒ 成功工具调用算这一轮处理过了。
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我跑一下那条命令', 1));
    runtime.onToolCall(
        { sessionId: 's1', name: 'ops_bash', args: { command: 'node -e "process.exit(9)"' } },
        { content: '[exit code: 9]\nboom', isError: false },
    );
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.equal(decision.injected, false, '★ 成功工具调用算处理过了 ⇒ 不该出「未处理」提醒');
    assert.ok(!String(decision.text ?? '').includes('帮我跑一下那条命令'), '提醒里不该再列这句话没处理：' + decision.text);
});

test('t84 F2 反证：同一用户轮内**四次不同**的失败动作 ⇒ 不许命中层3-②（不制造假空转）', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '试试四条不同的命令', 1));
    for (let i = 0; i < 4; i += 1) {
        runtime.onToolCall(
            { sessionId: 's1', name: 'ops_bash', args: { command: 'cmd-' + i } },
            { content: '[exit code: 7] 报错 ' + i, isError: true },
        );
    }
    const decision = runtime.onTurnEnd(turnStopping('s1', 1));
    assert.notEqual(decision.idle?.verdict?.layer, 3, '★ 四个不同的动作不算「同一动作反复」');
});

test('t84 F3：用户打断的那一轮 ⇒ 下一回合开始前补记（审计 + 消息状态 + 提醒）', async () => {
    // ★ 病根（t63 真机实测）：网页上点「停止生成」打断一轮 ⇒ 宿主**不发**
    //   `agent/turn-stopping` ⇒ 那一轮既没进审计、也没进消息状态 ——
    //   而它恰恰是最该提醒的一轮（模型一声不吭）。
    const { runtime, stateDir } = makeRuntime();
    // 回合 1：用户发话，模型还没干完就被打断（**没有** turn-stopping）。
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三', 1));
    // 回合 2：用户又发话了 ⇒ 上一轮被打断了 ⇒ 这一轮开始前补记。
    const backfilled = runtime.onUserMessage(preStep('s1', '算了，先做别的', 2));

    assert.ok(backfilled && typeof backfilled === 'object', '★ 补记要返回判定结果');
    const audit = (await readAudit(stateDir));
    const turn1 = audit.filter((line) => line.turnNo === 1);
    assert.equal(turn1.length, 2, '★ 被打断的那一轮必须补记两行审计（message + idle）');
    assert.equal(turn1[0].interrupted, true, '★ 补记的行要标出「这是补记的」');
    assert.match(
        String(turn1[0].reason ?? ''),
        /打断/,
        '★ 理由里要写明这一轮是被打断的：' + turn1[0].reason,
    );
    // ★ 消息状态也要有这一轮（模型一声不吭 ⇒ 该提醒）。
    assert.equal(backfilled.injected, true, '★ 打断的那一轮要出提醒');
    assert.ok(
        String(backfilled.text ?? '').includes('帮我把周报发给张三'),
        '★ 提醒里要列哪句话没处理：' + backfilled.text,
    );
});

test('t84 F3 反证：正常收尾的回合**不会**被补记（不重复记账）', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '第一句', 1));
    runtime.onTurnEnd(turnStopping('s1', 1));
    runtime.onUserMessage(preStep('s1', '第二句', 2));
    const audit = (await readAudit(stateDir));
    assert.equal(audit.filter((line) => line.turnNo === 1).length, 2, '★ 收尾过的回合只写两行');
    assert.ok(
        !audit.some((line) => line.interrupted === true),
        '★ 正常收尾不许标成「补记」',
    );
});

test('t84 F4：审计在回合结束就落盘（回合一结束立刻读得到），`at` = 回合结束时刻', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '把周报发出去', 1));
    runtime.onTurnEnd(turnStopping('s1', 1));
    // ★ 不许等（不排队、不批量）：onTurnEnd 一返回，审计就在盘上。
    const audit = (await readAudit(stateDir));
    assert.equal(audit.length, 2, '★ 回合一结束审计就有两行');
    for (const line of audit) {
        assert.equal(line.at, NOW, '★ 审计的 at = 回合结束时刻（离线按 at 对齐用）');
        assert.equal(line.turnNo, 1, '★ 审计要带回合号（按回合对齐用）');
    }
    // ★ 两行的 `at` 相同（一轮两行）⇒ 按 at 对齐不会把一轮拆成两轮。
    assert.equal(audit[0].at, audit[1].at);
});

test('t84 F4：withSentinelTimeout —— 超时给兜底值、不抛、正常值照常拿', async () => {
    assert.equal(await withSentinelTimeout(Promise.resolve(7), 1000, 'fallback'), 7, '正常值');
    assert.equal(
        await withSentinelTimeout(new Promise(() => {}), 20, 'fallback'),
        'fallback',
        '★ 超时必须给兜底值（审计不许被账本读拖住）',
    );
    assert.equal(
        await withSentinelTimeout(Promise.reject(new Error('boom')), 1000, 'fallback'),
        'fallback',
        '★ 失败也给兜底值（不抛）',
    );
});

test('适配器：推进标记 —— 写类工具算推进', () => {
    const rounds = buildIdleV2Rounds([
        { turnNo: 1, tools: [{ tool: 'write', argsFingerprint: 'a-1-2', ok: true, resultFingerprint: 'r-1-3', wrote: true, dispatched: false }] },
    ]);
    assert.equal(rounds[0].advance, true);
});

test('适配器：推进标记 —— 派活类工具算推进', () => {
    const rounds = buildIdleV2Rounds([
        { turnNo: 1, tools: [{ tool: 'agent_teams_create_task', argsFingerprint: 'a-1-2', ok: null, wrote: false, dispatched: true }] },
    ]);
    assert.equal(rounds[0].advance, true);
    assert.equal(rounds[0].newDispatch, true);
});

test('适配器：推进标记 —— 只有成功的工具算推进，失败的不算', () => {
    const ok = buildIdleV2Rounds([
        { turnNo: 1, tools: [{ tool: 'ops_grep', argsFingerprint: 'a-1-2', ok: true, resultFingerprint: 'r-1-3', wrote: false, dispatched: false }] },
    ]);
    assert.equal(ok[0].advance, true, '成功的工具调用算推进');
    const bad = buildIdleV2Rounds([
        { turnNo: 1, tools: [{ tool: 'ops_grep', argsFingerprint: 'a-1-2', ok: false, errorSignature: 'e-1-4', wrote: false, dispatched: false }] },
    ]);
    assert.equal(bad[0].advance, false, '失败的工具调用不算推进');
});

test('适配器：推进标记 —— 有用户输入 + 正文算推进；只有正文（自说自话）不算', () => {
    const answered = buildIdleV2Rounds([
        { turnNo: 1, userMessages: [{ fingerprint: 'u-1-5' }], bodyChars: 20, bodyInjected: false, bodyFingerprint: 'h-1-20', tools: [] },
    ]);
    assert.equal(answered[0].advance, true, '用户问、模型答 = 推进');
    const selfTalk = buildIdleV2Rounds([
        { turnNo: 2, userMessages: [], bodyChars: 20, bodyInjected: false, bodyFingerprint: 'h-1-20', tools: [] },
    ]);
    assert.equal(selfTalk[0].advance, false, '没用户输入只有正文 = 自说自话，不算推进');
});

test('适配器：注入的正文不算「非空正文」', () => {
    const rounds = buildIdleV2Rounds([
        { turnNo: 1, userMessages: [{ fingerprint: 'u-1-5' }], bodyChars: 30, bodyInjected: true, bodyFingerprint: 'h-1-30', tools: [] },
    ]);
    assert.equal(rounds[0].advance, false, '注入的消息不算模型推进');
});

// ════════════════════════════════════════════════════════════════════════════
// 二、active 模式：产出注入文本
// ════════════════════════════════════════════════════════════════════════════

test('active：用户发话、模型什么也没干 ⇒ 产出注入文本', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));

    assert.equal(decision.injected, true, 'active 模式必须注入');
    assert.equal(decision.source, INJECT_SOURCE_SENTINEL);
    assert.ok(decision.text.length > 0, '注入文本不能是空串');
    assert.ok(decision.text.includes('周报'), '提醒里要列哪句话没处理：' + decision.text);

    const audit = (await readAudit(stateDir));
    assert.ok(audit.some((line) => line.kind === DETECT_KIND_MESSAGE && line.action === DETECT_ACTION_INJECT));
});

test('t28：走**运行层**（它每轮都传 state）+ 宿主运行态报 runningSubagents=1 ⇒ waiting/layer1，证据只说还有子代理在跑', async () => {
    // ★ t82 的旧回归（未终态团队任务 / 派活窗）已随 t28 删除 —— 等待态唯一来源是宿主运行态。
    //   这里钉住：运行层路径（每轮都传 state）上，runningSubagents=1 ⇒ waiting，不提示；
    //   没有 runningSubagents ⇒ 即使是「刚派过活」也不 waiting（另见 idle-subagent-waiting.test.mjs）。
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '这事交给团队做'));
    const decision = runtime.onTurnEnd(turnStopping('s1'), { runningSubagents: 1 });

    assert.equal(decision.idle?.verdict?.verdict, 'waiting', '★ 运行层路径上也要判等待态');
    assert.equal(Number(decision.idle?.verdict?.layer ?? 0), 1, '★ 命中的是层1');
    assert.deepEqual(decision.idle?.verdict?.evidence, ['还有 1 个子代理正在跑'], '★ 证据只来自宿主运行态');
    assert.ok(
        !/派活|未终态|预算|分钟/.test(String(decision.idle?.verdict?.reason ?? '')),
        `★ 理由里不许再有旧口径措辞：${String(decision.idle?.verdict?.reason ?? '')}`,
    );
    assert.equal(String(decision.idle?.hintText ?? ''), '', '★ 等待态不给任何空转提示文案');

    const idleLine = (await readAudit(stateDir)).find((line) => line.kind === DETECT_KIND_IDLE);
    assert.equal(idleLine?.verdict, 'waiting', '★ 审计里也要记成 waiting（不是 not-idle）');
    assert.equal(Number(idleLine?.layer ?? 0), 1);
    assert.deepEqual(idleLine?.evidence, ['还有 1 个子代理正在跑']);
    assert.ok(!JSON.stringify(idleLine).includes('派活类调用'), '★ 审计里不再有「最近 N 分钟内有团队派活类调用」');
});

test('active：用户发话、模型正文回答了 ⇒ 不注入（已处理）', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    runtime.onAssistantText({ id: 's1' }, assistantEvent('已经把周报发给张三了，抄送了李四。'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));

    assert.equal(decision.injected, false, '正文回答 = 已处理，不该提醒');
    assert.equal(decision.text, '');
    assert.ok(Array.isArray(decision.message.handled) && decision.message.handled.length === 1);
});

test('active：纯应答（好/嗯）⇒ 不注入', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '好'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(decision.injected, false, '纯应答豁免，不该提醒');
});

// ════════════════════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════════════════════
// 三、t34：老判定（legacy）已下架 ⇒ 没有「只写审计不注入」那一档
// ════════════════════════════════════════════════════════════════════════════

test('t34：运行层没有模式 —— 同一个场景永远走新判定（注入 + 审计两行）', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));

    assert.equal(decision.injected, true, '★ 只有一套判定 ⇒ 照旧注入');
    assert.equal(decision.source, INJECT_SOURCE_SENTINEL);
    assert.equal('mode' in decision, false, '★★ 判定结果里不再有 mode 字段');

    const audit = (await readAudit(stateDir));
    const messageLine = audit.find((line) => line.kind === DETECT_KIND_MESSAGE);
    assert.ok(messageLine, '★ 审计里照样有这一行');
    assert.equal(messageLine.action, DETECT_ACTION_INJECT);
    assert.equal('mode' in messageLine, false, '★★ 审计行里不再有 mode 字段');
});

// 四、注入门：同一时刻最多一个来源注入（双向）
// ════════════════════════════════════════════════════════════════════════════

test('注入门：新检测先注入 ⇒ 老检测器必须让路', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(decision.injected, true);

    // 接线层随后要注入老检测器的文本 —— 门必须拒绝
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), false, '本回合已经有来源注入过了');
    assert.equal(runtime.injectionOwner('s1'), INJECT_SOURCE_SENTINEL);
});

test('注入门：老检测器先注入 ⇒ 新检测这一回合不许注入', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    // 老检测器抢先认领本回合
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), true, '没人认领时应当允许');

    const decision = runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(decision.injected, false, '门被老检测器占了，新检测不许再注入');
    assert.equal(decision.text, '');
    assert.ok(decision.reason.includes('注入门'), '要说清为什么没注入：' + decision.reason);
});

test('注入门：同一来源重复认领是允许的（幂等）', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '随便'));
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), true);
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), true);
});

test('注入门：换回合就换人（上一回合的归属不影响这一回合）', () => {
    const { runtime } = makeRuntime();
    // 回合 1：老检测器注入
    runtime.onUserMessage(preStep('s1', '第一件事', 1));
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), true);
    runtime.onTurnEnd(turnStopping('s1', 1), { pendingQuestions: [] });

    // 回合 2：换了一句新话 ⇒ 新回合 ⇒ 新检测应当能注入
    runtime.onUserMessage(preStep('s1', '第二件事，完全不同的要求', 2));
    const decision = runtime.onTurnEnd(turnStopping('s1', 2));
    assert.equal(decision.injected, true, '新回合不该被上一回合的归属挡住');
});

test('注入门：没有归属时 injectionOwner 给空串', () => {
    const { runtime } = makeRuntime();
    assert.equal(runtime.injectionOwner('nobody'), '');
});

// ── F2（t54 复审）：回合绑定有洞 ⇒ 同一回合两头注入 ─────────────────────────
// ★ 复现方式：先在「没有回合」时认领（归属被记成空串），或用一个运行层不认的
//   回合号认领 ⇒ 以前都会被放行 ⇒ 随后新检测那一回合也能注入 ⇒ 两头注入。

test('注入门：回合外认领（还没有回合）⇒ 归属空串，并挡住下一个回合的别来源', () => {
    const { runtime } = makeRuntime();
    // 还没有回合时认领 ⇒ 运行层认不出它落在哪个回合 ⇒ 归属记成空串
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), true, '回合外认领本身允许');
    assert.equal(runtime.injectionOwner('s1'), 'waiting-human', '归属记下来了（来源可查）');

    // ★ 它「可能就落在接下来这个回合上」⇒ 新检测这一回合**不许**再注入
    //   （宁可少一条新提醒，也绝不容忍两头注入 —— 这是 F2 的核心）
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(decision.injected, false, '★ 回合外认领挡住了这一回合的新检测（不双注入）');
    assert.equal(decision.text, '');
    assert.ok(decision.reason.includes('注入门'), '要说清为什么没注入：' + decision.reason);

    // 换回合 ⇒ 重新开（老检测器那一回合的归属不影响下一回合）
    runtime.onUserMessage(preStep('s1', '第二件事，完全不同的要求', 8));
    const next = runtime.onTurnEnd(turnStopping('s1', 8));
    assert.equal(next.injected, true, '换回合就重新开（这一回合新检测照常注入）');
});

test('注入门：回合号对不上（运行层不认这个回合）⇒ 拒绝', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    assert.equal(
        runtime.noteInjection('s1', 'waiting-human', 'turn-A'),
        false,
        '★ 认领的回合运行层不认 ⇒ 无法保证不双注入 ⇒ 必须拒绝',
    );
    assert.equal(runtime.injectionOwner('s1'), '', '被拒的认领不许留下归属');
});

test('注入门：回合号对不上的认领被拒 ⇒ 新检测这一回合仍能注入（不双注入）', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    assert.equal(runtime.noteInjection('s1', 'waiting-human', 'turn-A'), false);

    const decision = runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(decision.injected, true, '新检测这一回合照常注入');
    assert.equal(runtime.injectionOwner('s1'), INJECT_SOURCE_SENTINEL);
});

// ── F3（t54 复审）：空转提示那条路也要有回归用例 ────────────────────────────
// ★ 验收要求「注入门在消息提醒与空转提示两条路上都成立」——
//   以前只测了消息提醒那条路，空转那条路没人守。

test('注入门：空转提示那条路注入 ⇒ 老检测器问门必须被拒', () => {
    const { runtime } = makeRuntime({ idleEnabled: true });
    const fired = driveIdleHint(runtime);
    assert.ok(fired !== null, '★ 这一组场景必须真的走到「空转提示」那条路');
    assert.equal(fired.injected, true, '这一回合确实注入的是空转提示');
    assert.equal(fired.kind, DETECT_KIND_IDLE);

    // 这一回合是老检测器想注入 ⇒ 门必须拒绝
    assert.equal(
        runtime.noteInjection('s1', 'waiting-human'),
        false,
        '★ 空转提示这条路也要挡住老检测器（否则两条提醒同时插进会话）',
    );
    assert.equal(runtime.injectionOwner('s1'), INJECT_SOURCE_SENTINEL);
});

test('注入门：老检测器先认领同一回合 ⇒ 空转提示那条路不许注入', () => {
    const { runtime } = makeRuntime({ idleEnabled: true });
    // 先跑几回合把空转攒出来（不注入），再在「提示要来的那一回合」让老检测器抢先
    const fired = driveIdleHint(runtime, (turnNo) => {
        if (turnNo >= 3) runtime.noteInjection('s1', 'waiting-human');
    });
    assert.ok(fired !== null, '这一组场景必须真的走到「空转提示」那条路');
    assert.equal(fired.injected, false, '★ 老检测器先认领 ⇒ 空转提示这一回合不许再注入');
    assert.equal(fired.text, '', '没注入就不许给文本');
    assert.ok(fired.reason.includes('注入门'), '要说清为什么没注入：' + fired.reason);
});

// ════════════════════════════════════════════════════════════════════════════
// 五、审计：一次判定一行、字段齐全、写失败只 warn
// ════════════════════════════════════════════════════════════════════════════

test('审计：一次回合写两行（message + idle），字段齐全', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    runtime.onTurnEnd(turnStopping('s1'));

    const audit = (await readAudit(stateDir));
    assert.equal(audit.length, 2, '一次回合应当两行（消息 1 + 空转 1）');
    assert.deepEqual(audit.map((line) => line.kind).sort(), [DETECT_KIND_IDLE, DETECT_KIND_MESSAGE]);

    const expected = ['action', 'at', 'evidence', 'kind', 'layer', 'reason', 'sessionId', 'turnNo', 'verdict'];
    for (const line of audit) {
        assert.deepEqual(Object.keys(line).sort(), expected, '字段名必须逐字对上：' + Object.keys(line).join(','));
        assert.equal(typeof line.at, 'number');
        assert.equal(line.sessionId, 's1');
        assert.ok(Array.isArray(line.evidence), 'evidence 必须是数组');
        assert.equal(typeof line.reason, 'string');
        // ★ turnNo：审计要能按回合对齐（影子模式差异清单靠它，不能只靠 at 猜）
        assert.equal(typeof line.turnNo, 'number', 'turnNo 要是数字：' + JSON.stringify(line));
        assert.equal(line.turnNo, 7, '这一轮的回合号要对得上：' + JSON.stringify(line));
    }
});

test('★★★ t76〈诊断日志封顶〉：审计是异步写的 ⇒ 不 flush 读不到，await runtime.flushAudit() 之后读得到', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    runtime.onTurnEnd(turnStopping('s1'));
    // ★ 「被接受」≠「已落盘」：这一刻还没 flush ⇒ 盘上读不到这一行。
    const file = path.join(stateDir, 'sentinel', 'audit.jsonl');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    assert.equal(before.trim(), '', '★ 还没 flush 就读不到这一行（钉住「被接受 ≠ 已落盘」）');
    // ★ 显式 flush 暴露点：await 之后那一行确实在盘上、读得到。
    await runtime.flushAudit();
    const after = fs.readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
    assert.equal(after.length, 2, '★ flush 之后两行审计都在盘上');
    assert.deepEqual(after.map((line) => line.kind).sort(), [DETECT_KIND_IDLE, DETECT_KIND_MESSAGE]);
});

test('审计：一次回合只写一次（不是每个事件都写）', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '第一句'));
    runtime.onToolCall({ sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } }, { content: 'ok', isError: false });
    runtime.onAssistantText({ id: 's1' }, assistantEvent('查到了'));
    runtime.onTurnEnd(turnStopping('s1'));
    // 中间那三个事件都不写审计，只有回合结束写两行
    assert.equal((await readAudit(stateDir)).length, 2);
});

test('审计：目录不可写 ⇒ 只 warn、不抛、判定照常返回', () => {
    const stateDir = tempDir('nowrite');
    // 用一个**文件**占住 sentinel 这个名字 ⇒ mkdir 必然失败
    fs.writeFileSync(path.join(stateDir, 'sentinel'), 'not a directory', 'utf8');
    const { warns, logger } = makeLogger();
    const runtime = createDetectRuntime({
        stateDir,
        now: () => NOW,
        logger,
        rhythm: RHYTHM,
        idleEnabled: false,
    });

    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    let decision;
    assert.doesNotThrow(() => { decision = runtime.onTurnEnd(turnStopping('s1')); }, '审计写失败绝不许抛');
    assert.ok(decision && typeof decision === 'object', '判定结果照样要返回');
    assert.ok(warns.length > 0, '至少要 warn 一句');
    assert.ok(warns.some((text) => text.includes('审计写失败')), 'warn 要指出是审计写失败：' + warns.join(' | '));
});

test('审计：审计文件路径就在 stateDir/sentinel 下', () => {
    const stateDir = tempDir('paths');
    const { runtime } = makeRuntime({ stateDir });
    assert.equal(runtime.auditPath(), path.join(stateDir, 'sentinel', 'audit.jsonl'));
    // ★ 名字是 sentinelDirPath 不是 stateDirPath：后者 index.js 已经导出了，
    //   同名会被全仓接线守卫（t39）当成「调了别人的导出却没 import」。
    assert.equal(runtime.sentinelDirPath(), path.join(stateDir, 'sentinel'));
});

// ── F1（t54 复审）：「已注入」必须挂在本行自己的路上 ─────────────────────────
// ★ 一次回合**只注入一条**（消息提醒优先于空转提示）⇒ 两行里只有一行注入。
//   以前两行都看全局 injected ⇒ 两行都写「已注入」⇒ 审计分不出「谁在提醒」。

test('审计：只有空转提示注入时 ⇒ message 行不许写「已注入」', async () => {
    const { runtime, stateDir } = makeRuntime({ idleEnabled: true });
    const fired = driveIdleHint(runtime);
    assert.ok(fired !== null, '这一组场景必须真的走到「空转提示注入」那条路');

    const audit = (await readAudit(stateDir));
    const last = audit.slice(-2);
    const messageLine = last.find((line) => line.kind === DETECT_KIND_MESSAGE);
    const idleLine = last.find((line) => line.kind === DETECT_KIND_IDLE);
    assert.ok(messageLine && idleLine, '最后一回合要两行审计');

    assert.ok(
        !String(messageLine.reason).includes('已注入'),
        '★ 这一回合注入的是空转提示 ⇒ message 行不许写「已注入」：' + messageLine.reason,
    );
    assert.ok(
        String(messageLine.reason).includes('空转提示'),
        'message 行要说清「这一回合注入的是空转提示」：' + messageLine.reason,
    );
    assert.ok(
        String(idleLine.reason).includes('已注入'),
        '★ 真正注入的那一行必须写「已注入」：' + idleLine.reason,
    );
});

test('审计：消息提醒注入时 ⇒ idle 行不许写「已注入」', async () => {
    // ★★★ t121（2026-12-10）：这条用例**曾经用测试开关绕过「不可达」**，现在改成**自然可达**。
    //
    //   t115 当时这么写的：`idleOptions: { requireFullWindow: false }` —— 把空转提示
    //   硬提前到第 1/2 轮，好让它和「消息提醒」撞在同一回合。那是**测试造时序**：
    //   生产里 `requireFullWindow` 默认就是 true（src/idle-v2.js:115），没人会关它；
    //   关掉之后测的是一个**生产不会发生**的时序。
    //
    //   ★ 为什么默认配置下真的不可达（这才是要写清楚的事实）：
    //     · 提醒上限 = 同会话 3 次（t115 加的 `REMINDER_MAX_TIMES_PER_SESSION`）；
    //     · 默认节奏 `r3-hint2-stop5` 的空转提示只落在**第 3/4 轮**（两轮就停）；
    //     · 而第 3/4 轮时**还没有待提醒的消息**（用户那两轮没说话，没登记新消息）
    //       ⇒ 「两条同时存在」在默认配置下**永远等不到**。
    //
    //   ★ 现在的做法（不用任何测试专用开关，`requireFullWindow` 保持默认 true）：
    //     换一个**生产里真实存在、用户在设置页能选**的节奏档位
    //     `r3-hint-every-no-stop`（src/idle-guard.js:1551，「第3轮起每轮提示，不拦截」）。
    //     它每轮都提示 ⇒ 前 8 轮先让空转节奏跑起来（**这几轮没人说话 ⇒ 不登记消息、
    //     不消耗 3 次提醒额度**），第 9 轮起用户说话且模型不干活 ⇒
    //     「消息提醒（第 1 次）+ 空转提示」**在同一回合自然出现**。
    //     实测：第 9/10/11 轮都是 R1I1（提醒 + 空转提示同时在），不是造出来的。
    //
    //   ★ 断言一条没动（与 t115 之前逐字相同）—— 改的是**怎么到达那个回合**，
    //     不是「到达之后要求什么」。
    const { runtime, stateDir } = makeRuntime({ idleEnabled: true, rhythm: 'r3-hint-every-no-stop' });

    // 前 8 轮：没人说话（只攒空转节奏；不登记消息 ⇒ 不消耗提醒额度）
    for (let turnNo = 1; turnNo <= 8; turnNo += 1) {
        runtime.onUserMessage(preStep('s1', '', turnNo));
        runtime.onTurnEnd(turnStopping('s1', turnNo));
    }
    // 第 9 轮起：用户说话、模型什么都不干 ⇒ 消息提醒与空转提示同回合
    let found = null;
    for (let turnNo = 9; turnNo <= 12 && found === null; turnNo += 1) {
        runtime.onUserMessage(preStep('s1', '第 ' + turnNo + ' 件事：请把报表发出去', turnNo));
        const decision = runtime.onTurnEnd(turnStopping('s1', turnNo));
        if (decision.message?.reminder && decision.idle?.hintText) found = decision;
    }
    assert.ok(found !== null, '这一组场景必须真的走到「提醒 + 空转提示同时存在」那一回合');

    const audit = (await readAudit(stateDir));
    const last = audit.slice(-2);
    const messageLine = last.find((line) => line.kind === DETECT_KIND_MESSAGE);
    const idleLine = last.find((line) => line.kind === DETECT_KIND_IDLE);

    assert.equal(messageLine.action, DETECT_ACTION_INJECT, '这一回合注入的是消息提醒');
    assert.ok(String(messageLine.reason).includes('已注入'), 'message 行写「已注入」：' + messageLine.reason);
    assert.ok(
        !String(idleLine.reason).includes('已注入'),
        '★ 空转提示没被注入 ⇒ idle 行不许写「已注入」：' + idleLine.reason,
    );
    assert.ok(
        String(idleLine.reason).includes('消息提醒'),
        'idle 行要说清「这一回合注入的是消息提醒」：' + idleLine.reason,
    );
});

test('审计：两行都不许写「已注入」（老检测器让路那一回合）', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    // 老检测器抢先认领本回合 ⇒ 新检测这一回合不许注入
    assert.equal(runtime.noteInjection('s1', 'waiting-human'), true);
    runtime.onTurnEnd(turnStopping('s1'));

    const audit = (await readAudit(stateDir));
    const last = audit.slice(-2);
    for (const line of last) {
        assert.ok(
            !String(line.reason).includes('已注入'),
            '★ 这一回合谁都没注入 ⇒ 两行都不许写「已注入」：' + line.reason,
        );
    }
    assert.ok(
        last.some((line) => String(line.reason).includes('注入门')),
        '要写清是注入门挡住的：' + last.map((l) => l.reason).join(' | '),
    );
});

// ════════════════════════════════════════════════════════════════════════════
// 六、状态隔离：只落 sentinel/，绝不写 ledger
// ════════════════════════════════════════════════════════════════════════════

test('隔离：跑几个回合后，stateDir 下只该出现 sentinel/', () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '第一件事'));
    runtime.onTurnEnd(turnStopping('s1'));
    runtime.onUserMessage(preStep('s1', '第二件事呢', 8));
    runtime.onTurnEnd(turnStopping('s1', 8));

    const entries = fs.readdirSync(stateDir).sort();
    assert.deepEqual(entries, ['sentinel'], 'stateDir 下只许有 sentinel/，实际：' + entries.join(','));
    assert.equal(fs.existsSync(path.join(stateDir, 'ledger')), false, '绝不许创建 ledger 目录');
    // 消息状态也确实写进去了
    assert.ok(fs.existsSync(path.join(stateDir, 'sentinel', 'messages')), '消息状态要落在 sentinel/messages');
    assert.ok(fs.existsSync(path.join(stateDir, 'sentinel', 'seen.json')), '去重指纹要落在 sentinel/seen.json');
});

test('隔离：运行层源码不 import 老账本（连读都不读）', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(path.join(here, '..', 'src', 'detect-runtime.js'), 'utf8');
    assert.ok(!/from\s+['"][^'"]*ledger\.js['"]/.test(source), '不许 import src/ledger.js');
    assert.ok(!/import\s*\(\s*['"][^'"]*ledger\.js['"]/.test(source), '不许动态 import src/ledger.js');
});

test('隔离：ledgerRead 只被当成「读」——不传也照常跑', () => {
    const { runtime } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    const decision = runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(decision.injected, true, '没有 ledgerRead 也要能判');
});

// ════════════════════════════════════════════════════════════════════════════
// 七、fail-open：任何异常都不许把回合弄崩
// ════════════════════════════════════════════════════════════════════════════

test('fail-open：ledgerRead 抛异常 ⇒ 不抛、照常判定', () => {
    const { warns, logger } = makeLogger();
    const stateDir = tempDir('throw');
    const runtime = createDetectRuntime({
        stateDir,
        now: () => NOW,
        logger,
        rhythm: RHYTHM,
        idleEnabled: false,
        ledgerRead: () => { throw new Error('账本读炸了'); },
    });
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    let decision;
    assert.doesNotThrow(() => { decision = runtime.onTurnEnd(turnStopping('s1')); });
    assert.ok(decision && typeof decision === 'object');
    assert.ok(warns.some((text) => text.includes('账本增量读取失败')), '要说清是账本读失败：' + warns.join(' | '));
});

test('fail-open：上下文提供器抛异常 ⇒ 不抛、照常判定', () => {
    const { warns, logger } = makeLogger();
    const stateDir = tempDir('provider');
    const runtime = createDetectRuntime({
        stateDir,
        now: () => NOW,
        logger,
        rhythm: RHYTHM,
        idleEnabled: false,
        milestones: () => { throw new Error('里程碑读炸了'); },
    });
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    let decision;
    assert.doesNotThrow(() => { decision = runtime.onTurnEnd(turnStopping('s1')); });
    assert.ok(decision);
    assert.ok(warns.some((text) => text.includes('上下文读取失败')), warns.join(' | '));
});

test('fail-open：垃圾 payload ⇒ 返回空判定、不抛', () => {
    const { runtime } = makeRuntime();
    const cases = [null, undefined, {}, { sessionId: 123 }, { sessionId: '' }, 0, 'x', []];
    for (const payload of cases) {
        let decision;
        assert.doesNotThrow(() => {
            runtime.onUserMessage(payload);
            runtime.onToolCall(payload, {});
            runtime.onAssistantText(payload, payload);
            decision = runtime.onTurnEnd(payload);
        }, 'payload 是垃圾也不许抛：' + JSON.stringify(payload));
        assert.ok(decision && typeof decision === 'object', '总要返回一个对象');
        assert.equal(decision.injected, false, '垃圾 payload 不许注入');
    }
});

test('fail-open：logger 自己也坏掉 ⇒ 仍然不抛', () => {
    const stateDir = tempDir('badlogger');
    const runtime = createDetectRuntime({
        stateDir,
        now: () => NOW,
        logger: { warn() { throw new Error('logger 也炸了'); }, debug() {}, info() {}, error() {} },
        rhythm: RHYTHM,
        idleEnabled: false,
        ledgerRead: () => { throw new Error('boom'); },
    });
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    assert.doesNotThrow(() => runtime.onTurnEnd(turnStopping('s1')));
});

// ════════════════════════════════════════════════════════════════════════════
// 八、去重持久化（seen.json 跨 runtime 实例）
// ════════════════════════════════════════════════════════════════════════════

test('去重：同一句原话 30 分钟内换个 runtime 实例也不重复提醒', () => {
    const stateDir = tempDir('dedup');
    const first = makeRuntime({ stateDir });
    first.runtime.onUserMessage(preStep('s1', '请把部署脚本更新一下'));
    const d1 = first.runtime.onTurnEnd(turnStopping('s1'));
    assert.equal(d1.injected, true, '第一次要提醒');

    // 新实例（= 插件重启），同一个状态目录，同一句原话，另一个会话
    const second = makeRuntime({ stateDir });
    second.runtime.onUserMessage(preStep('s2', '请把部署脚本更新一下'));
    const d2 = second.runtime.onTurnEnd(turnStopping('s2'));
    assert.equal(d2.injected, false, '30 分钟内同一句原话不许再提醒（跨实例也要生效）');
});

test('去重：过了 30 分钟会重新提醒（证明窗口是时间相关的）', () => {
    const stateDir = tempDir('dedup2');
    const first = makeRuntime({ stateDir });
    first.runtime.onUserMessage(preStep('s1', '请把部署脚本更新一下'));
    assert.equal(first.runtime.onTurnEnd(turnStopping('s1')).injected, true);

    const LATER = NOW + 31 * 60 * 1000;
    const second = makeRuntime({ stateDir, now: () => LATER });
    second.runtime.onUserMessage(preStep('s2', '请把部署脚本更新一下'));
    assert.equal(second.runtime.onTurnEnd(turnStopping('s2')).injected, true, '过了 30 分钟应当重新提醒');
});

test('去重：不同原话照常提醒（对照组）', () => {
    const stateDir = tempDir('dedup3');
    const first = makeRuntime({ stateDir });
    first.runtime.onUserMessage(preStep('s1', '请把部署脚本更新一下'));
    first.runtime.onTurnEnd(turnStopping('s1'));

    const second = makeRuntime({ stateDir });
    second.runtime.onUserMessage(preStep('s2', '另外把测试也补上'));
    assert.equal(second.runtime.onTurnEnd(turnStopping('s2')).injected, true, '换了句话就该提醒');
});

// ════════════════════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════════════════════
// 九、t34：运行层没有模式（只有一个判定）
// ════════════════════════════════════════════════════════════════════════════

test('运行层：没有 getMode / 改模式的接口（只有一个判定 ⇒ 没有档位）', () => {
    const { runtime } = makeRuntime();
    for (const name of ['getMode', 'setMode', 'switchMode', 'useMode', 'toggleMode']) {
        assert.equal(typeof runtime[name], 'undefined', '运行层不许有模式接口：' + name);
    }
});

// 十、其他契约
// ════════════════════════════════════════════════════════════════════════════

test('reset：清空内存但不删审计（审计是留档，不是内存）', async () => {
    const { runtime, stateDir } = makeRuntime();
    runtime.onUserMessage(preStep('s1', '第一件事'));
    runtime.onTurnEnd(turnStopping('s1'));
    assert.equal((await readAudit(stateDir)).length, 2);
    assert.ok(runtime.listTurns('s1').length > 0);

    runtime.reset();
    assert.deepEqual(runtime.listTurns('s1'), [], '内存回合要清空');
    assert.equal((await readAudit(stateDir)).length, 2, '审计文件不许被删');
});

test('listTurns：没有会话给空数组（不抛）', () => {
    const { runtime } = makeRuntime();
    assert.deepEqual(runtime.listTurns('nope'), []);
    assert.deepEqual(runtime.listTurns(null), []);
});

test('回放入口：recordUserMessage / recordAssistantText / recordToolResult 都能走', () => {
    const { runtime } = makeRuntime();
    assert.ok(runtime.recordUserMessage('s1', { quote: '回放这句话' }));
    assert.ok(runtime.recordAssistantText('s1', { text: '回放时的正文' }));
    assert.ok(runtime.recordToolResult('s1', { tool: 'write', args: { file_path: 'a.js' }, isError: false, result: 'ok' }));
    // 没会话的垃圾输入不许抛
    assert.equal(runtime.recordUserMessage('', { quote: 'x' }), null);
    assert.equal(runtime.recordAssistantText('', { text: 'x' }), null);
    assert.equal(runtime.recordToolResult('', {}), null);
});

test('空转判定也进了审计（kind=idle），字段带着层与裁决', async () => {
    const { runtime, stateDir } = makeRuntime({ idleEnabled: true });
    runtime.onUserMessage(preStep('s1', '帮我把周报发给张三'));
    runtime.onTurnEnd(turnStopping('s1'));
    const idleLine = (await readAudit(stateDir)).find((line) => line.kind === DETECT_KIND_IDLE);
    assert.ok(idleLine, '要有空转审计行');
    assert.ok(typeof idleLine.verdict === 'string' && idleLine.verdict !== '', 'verdict 要有值');
    assert.ok(Number.isInteger(idleLine.layer), 'layer 要是整数');
    assert.ok(['continue', 'hint', 'escalate', 'stop'].includes(idleLine.action), 'action 要是老节奏的四种之一：' + idleLine.action);
});
