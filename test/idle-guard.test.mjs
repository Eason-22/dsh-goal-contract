import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    IDLE_STOP_MESSAGE,
    disarmNativeGoal,
    takeIdleNotice,
    // ★★★ t57：数据源四级级联 + 「先提示后停」策略层。
    decideIdleAction,
    createIdlePolicyState,
    // ★★★ 2026-12-06：空转哨兵的「节奏档位」（设置页那个下拉框）。
    IDLE_RHYTHM_PROFILES,
    IDLE_DEFAULT_RHYTHM_ID,
    idleRhythmProfileById,
    normalizeIdleRhythm,
    setIdleRhythmProfile,
    readIdleRhythmProfile,
    writeIdleRhythmProfile,
    idleRhythmConfigPath,
    // ★★★ 2026-12-15：第 2 轮固定注入的 ask 卡提示。
    IDLE_ASK_CARD_PROMPT,
    IDLE_ASK_CARD_ROUND,
    idleAskCardDue,
    idleAskCardText,
    setIdleEnabled,
} from '../src/idle-guard.js';
// ★★ 2026-12-06：把本文件**钉在默认档**上 ——
//   哨兵默认读「本机那份配置」，用户在自己机器上改过档位时不该影响这里的断言
//   （每一档的行为都用显式的 rhythm 参数钉住，见下面各条）。
setIdleRhythmProfile(IDLE_DEFAULT_RHYTHM_ID);

/** 造一个只会吐固定文本的假模型。 */
function fakeLlm(output) {
    return {
        stream() {
            return (async function* gen() {
                yield { type: 'text-delta', text: output };
                yield { type: 'finish', reason: { kind: 'stop' } };
            })();
        },
    };
}
const ROUTE = { provider: 'p', model: 'm' };
const quiet = { debug() {}, warn() {}, info() {}, error() {} };

test('★ 提示语必须是用户指定的那句原文，一个字都不许改', () => {
    assert.equal(IDLE_STOP_MESSAGE, '除了需要你拍板的内容，已经没有其他的工作需要处理，先暂停目标等你避免空转');
});
test('★ 暂停原生目标：照抄 autorestart 的 goals.disarm(agent)，成功即 disarmed', async () => {
    let calledWith = null;
    const goals = { disarm(agent) { calledWith = agent; return undefined; } };
    const agent = { session: { id: 's1' } };
    const r = await disarmNativeGoal({ goals, agent, logger: quiet });
    assert.deepEqual(r, { disarmed: true, reason: 'disarmed' });
    assert.equal(calledWith, agent, '必须把 agent 原样传进去');
});

test('★ 暂停原生目标：返回 Promise 也要等它（新版本是异步的）', async () => {
    const goals = { disarm() { return Promise.resolve(); } };
    const r = await disarmNativeGoal({ goals, agent: {}, logger: quiet });
    assert.equal(r.disarmed, true);
});

test('★ 暂停原生目标：没有 goals / 没有 disarm → 不算数，也不抛错', async () => {
    for (const goals of [null, undefined, {}, { disarm: 'not-a-function' }]) {
        const r = await disarmNativeGoal({ goals, agent: {}, logger: quiet });
        assert.equal(r.disarmed, false);
        assert.equal(r.reason, 'disarm-unavailable');
    }
});

test('★ 暂停原生目标：disarm 抛错 / reject → 返回失败，绝不把异常抛出去', async () => {
    const throwing = { disarm() { throw new Error('boom'); } };
    const r1 = await disarmNativeGoal({ goals: throwing, agent: {}, logger: quiet });
    assert.equal(r1.disarmed, false);
    assert.equal(r1.reason, 'disarm-failed');

    const rejecting = { disarm() { return Promise.reject(new Error('async boom')); } };
    const r2 = await disarmNativeGoal({ goals: rejecting, agent: {}, logger: quiet });
    assert.equal(r2.disarmed, false);
    assert.equal(r2.reason, 'disarm-failed');
});

test('★ 暂停提示只显示一次：取出来就删，不会每轮刷屏', () => {
    const pending = new Map([['s1', IDLE_STOP_MESSAGE]]);
    assert.equal(takeIdleNotice(pending, 's1'), IDLE_STOP_MESSAGE);
    assert.equal(takeIdleNotice(pending, 's1'), '', '第二次必须是空串');
    assert.equal(pending.has('s1'), false, '取完就该删掉');
});

test('★ 没有待显示提示 / 表不存在 → 返回空串，不抛错', () => {
    assert.equal(takeIdleNotice(new Map(), 's1'), '');
    assert.equal(takeIdleNotice(null, 's1'), '');
    assert.equal(takeIdleNotice(undefined, 's1'), '');
    assert.equal(takeIdleNotice({}, 's1'), '');
});

test('★ 会话之间互不串台：只取自己那条', () => {
    const pending = new Map([['s1', 'A'], ['s2', 'B']]);
    assert.equal(takeIdleNotice(pending, 's2'), 'B');
    assert.equal(takeIdleNotice(pending, 's1'), 'A');
});

// ── ★★★ t57：「先提示后停」的策略 ────────────────────────────────────────────

/** 一个「命中空转、判据确认了、代码有证据」的判定。
 *  ★ t41：`confirmation` 只有两个值（`structural` = 结构判据确认、`none` = 没确认）——
 *   老引擎那个 `'model'` 值随老引擎一起删了（新引擎从不产它）。
 */
function idleVerdict(overrides = {}) {
    return {
        idle: true,
        why: '判定为空转',
        confirmation: 'structural',
        codeEvidence: { hasEvidence: true, signals: ['S1同一动作重复'] },
        ...overrides,
    };
}

test('★★★ 策略：第3/4轮各提示一次（**不冷却**），第5轮拦截（用户 2026-12-06 拍板）', () => {
    // ★ 口径：**连续没进展轮数**。
    //   判定从第 3 轮才开始成立（detectFrom=3）⇒ 第 1、2 轮不是空转（continue）。
    //   第 3 轮提示①、**第 4 轮提示②（两次之间不再冷却）**、第 5 轮四条件全中 ⇒ 停。
    const actions = [];
    const hints = [];
    let state = null;
    for (let round = 1; round <= 6; round++) {
        const idle = round >= 3;
        const p = decideIdleAction({
            verdict: idle ? idleVerdict() : { idle: false },
            state,
            stopEnabled: true,
            rhythm: 'r3-hint2-stop5',
        });
        actions.push(p.action);
        if (p.action === 'hint') hints.push(p.hintText);
        state = p.state;
    }
    assert.deepEqual(
        actions,
        ['continue', 'continue', 'hint', 'hint', 'stop', 'continue'],
        '★ 第3轮提示①、第4轮提示②（不冷却）、第5轮拦截、第6轮进升级冷却',
    );
    // ★ 强度：第 4 轮那一次**确实是第二次提示**（不是第一次被重发）。
    assert.equal(hints.length, 2, '★ 提示恰好两次');
    assert.ok(hints[0].startsWith('【空转提醒】'), '★ 第一次提示文案：' + hints[0]);
    assert.ok(hints[1].startsWith('【空转提醒·第二次】'), '★ 第二次提示文案：' + hints[1]);
});

test('★★★ 策略：停止要同时满足四个条件（缺一不可）', () => {
    // ★ 口径：**连续没进展轮数**（判定从第 3 轮成立 ⇒ 第 5 轮才可能停）。
    const run = (verdict, stopEnabled) => {
        const actions = [];
        let state = null;
        for (let round = 1; round <= 5; round++) {
            const idle = round >= 3;
            const p = decideIdleAction({
                verdict: idle ? verdict : { idle: false },
                state,
                stopEnabled,
                rhythm: 'r3-hint2-stop5',
            });
            actions.push(p.action);
            state = p.state;
        }
        return actions;
    };
    const base = idleVerdict();
    // ★ 前四轮固定是：继续、继续、提示、提示（**不许**提前停）。
    assert.deepEqual(run(base, true).slice(0, 4), ['continue', 'continue', 'hint', 'hint'], '★ 第5轮之前不许停');
    // ① stop 模式关掉 ⇒ 只升级、不停
    assert.equal(run(base, false)[4], 'escalate', '★ stop 模式关掉 ⇒ 不许停');
    // ③ 没被确认 ⇒ 不许停
    assert.equal(run(idleVerdict({ confirmation: 'none' }), true)[4], 'escalate', '★ 没确认 ⇒ 不许停');
    // ④ 代码层面没证据 ⇒ 不许停
    assert.equal(run(idleVerdict({ codeEvidence: { hasEvidence: false, signals: [] } }), true)[4], 'escalate', '★ 没代码证据 ⇒ 不许停');
    // 四个条件全中 ⇒ 停
    assert.equal(run(base, true)[4], 'stop', '★ 四条件全中 ⇒ 停');
});

test('★★★ 策略：升级文案最多每 8 轮重复一次（间隔仍是 8，一轮都没改）', () => {
    const actions = [];
    let state = null;
    for (let round = 1; round <= 13; round++) {
        const idle = round >= 3;
        const p = decideIdleAction({
            verdict: idle ? idleVerdict() : { idle: false },
            state,
            stopEnabled: false,
            rhythm: 'r3-hint2-stop5',
        });
        actions.push(p.action);
        state = p.state;
    }
    // 提示在第 3、4 轮；升级在第 5 轮；下一次升级最早在第 13 轮（5 + 8）。
    assert.deepEqual(
        actions.map((a, i) => (a === 'escalate' ? i + 1 : null)).filter((x) => x !== null),
        [5, 13],
        '★ 升级最多每 8 轮重复一次（间隔 8 没改）',
    );
    // ★ 强度：两次升级之间**整整 8 轮**没有升级。
    assert.equal(actions.slice(5, 12).filter((a) => a === 'escalate').length, 0, '★ 第6~12轮不许再升级');
});

test('★★★ t57 策略：不是空转 ⇒ 提示计数归零（下次循环重新给两次机会）', () => {
    let state = null;
    state = decideIdleAction({ verdict: idleVerdict(), state, stopEnabled: true, rhythm: IDLE_DEFAULT_RHYTHM_ID }).state;
    assert.equal(state.hintsUsed, 1);
    const reset = decideIdleAction({ verdict: { idle: false }, state, stopEnabled: true, rhythm: IDLE_DEFAULT_RHYTHM_ID });
    assert.equal(reset.action, 'continue');
    assert.equal(reset.state.hintsUsed, 0, '★ 循环断了 ⇒ 提示计数归零');
});

// ── ★★★ 2026-12-06：空转哨兵的「节奏档位」（设置页那个下拉框）────────────────

test('★★★ 节奏档位：四个选项的文案与默认档（用户 2026-12-06 逐字定稿）', () => {
    assert.deepEqual(
        IDLE_RHYTHM_PROFILES.map((one) => one.label),
        [
            // ★★ 2026-12-15 用户拍板：第一个档位改成「第3轮提示，第4轮拦截」。
            '第3轮提示，第4轮拦截',
            '第3/4轮提示，第5轮拦截',
            '第4/5轮提示，第6轮拦截',
            '第3轮起每轮提示，不拦截',
        ],
        '★ 四个选项的完整文案，一个字都不许差',
    );
    assert.equal(IDLE_DEFAULT_RHYTHM_ID, 'r3-hint2-stop5', '★ 默认档 = 第3/4轮提示，第5轮拦截');
    assert.equal(idleRhythmProfileById(IDLE_DEFAULT_RHYTHM_ID).label, '第3/4轮提示，第5轮拦截');
    // ★ 认不出来的 id ⇒ 回落默认档（fail-open：宁可回到用户拍板的那一档）。
    assert.equal(idleRhythmProfileById('nope').id, IDLE_DEFAULT_RHYTHM_ID, '★ 认不出来 ⇒ 默认档');
    assert.equal(idleRhythmProfileById('').id, IDLE_DEFAULT_RHYTHM_ID, '★ 空串 ⇒ 默认档');
    assert.equal(normalizeIdleRhythm({ id: 'r4-hint2-stop6' }).label, '第4/5轮提示，第6轮拦截');
    // ★ 「不拦截」那一档：拦不拦这件事必须写在档位里（界面靠它显示「只提醒」）。
    assert.equal(IDLE_RHYTHM_PROFILES.filter((one) => one.stopEnabled === false).length, 1, '★ 只有一档不拦截');
    assert.equal(IDLE_RHYTHM_PROFILES.find((one) => one.id === 'r3-hint-every-no-stop').stopEnabled, false);
    // ★ 默认档**必须会拦**（不许替用户预设「不拦截」那一档生效）。
    assert.equal(IDLE_RHYTHM_PROFILES.find((one) => one.id === IDLE_DEFAULT_RHYTHM_ID).stopEnabled, true);
});

test('★★★ 2026-12-15：第一个档位的**行为**真改成「第3轮提示、第4轮拦截」', () => {
    const first = IDLE_RHYTHM_PROFILES[0];
    assert.equal(first.id, 'r3-hint1-stop4', '★ id 跟着行为改（r2-hint2-stop4 已名不副实）');
    assert.equal(first.label, '第3轮提示，第4轮拦截', '★ 文案');
    assert.equal(first.detectFrom, 3, '★ 判定从第 3 轮才开始成立');
    assert.equal(first.maxHints, 1, '★ 只提示一次');
    assert.equal(first.stopEnabled, true, '★ 提示用完 ⇒ 下一轮拦截');
    // ★ 旧 id 保留**读取别名**（不许让老存档静默落错档）。
    assert.equal(
        idleRhythmProfileById('r2-hint2-stop4').id,
        'r3-hint1-stop4',
        '★ 旧 id 读回来仍然是第一个档位（不是默认档、也不是别的档）',
    );
    assert.equal(
        idleRhythmProfileById('r2-hint2-stop4').label,
        '第3轮提示，第4轮拦截',
        '★ 旧 id 读回来的是新文案',
    );
});

test('★★★ 节奏档位：四个档位各自的逐轮行为（代码判出来的，不是手推的）', () => {
    // ★ 每一档：连续没进展第 1..8 轮各发生什么。
    const expected = {
        // ★★ 2026-12-15：第一个档位 = 第3轮提示①、第4轮拦截（第 1、2 轮不是空转）。
        'r3-hint1-stop4': ['continue', 'continue', 'hint', 'stop', 'continue', 'continue', 'continue', 'continue'],
        'r3-hint2-stop5': ['continue', 'continue', 'hint', 'hint', 'stop', 'continue', 'continue', 'continue'],
        'r4-hint2-stop6': ['continue', 'continue', 'continue', 'hint', 'hint', 'stop', 'continue', 'continue'],
        'r3-hint-every-no-stop': ['continue', 'continue', 'hint', 'hint', 'hint', 'hint', 'hint', 'hint'],
    };
    assert.equal(IDLE_RHYTHM_PROFILES.length, 4, '★ 四个档位');
    for (const profile of IDLE_RHYTHM_PROFILES) {
        const actions = [];
        let state = null;
        for (let round = 1; round <= 8; round++) {
            const idle = round >= profile.detectFrom;
            const p = decideIdleAction({
                verdict: idle ? idleVerdict() : { idle: false },
                state,
                stopEnabled: true,
                rhythm: profile.id,
            });
            actions.push(p.action);
            state = p.state;
        }
        assert.deepEqual(actions, expected[profile.id], '★ 档位「' + profile.label + '」的逐轮行为');
    }
});

// ── ★★★ 2026-12-15：第 2 轮固定注入的 ask 卡提示（加出来的一条）───────────────
//
// ★ 「轮」的口径 = **连续没进展的「回合」数**（**回合级**）：
//   新判定数「整回合都没推进」的末尾连续回合（`idleNoAdvanceTurnStreak`）
//   ⇒ 设置页那句「第2轮」说的就是这件事。
//   ★★ t35：老判定（legacy）已下架 ⇒ 只有这一种口径（以前两种模式的基线不一样）。

test('★★★ 第2轮固定提示：文案与用户 2026-12-15 逐字定稿的那句一模一样', () => {
    assert.equal(
        IDLE_ASK_CARD_PROMPT,
        '【空转提醒】还在正常推进就忽略本条。需要用户拍板 → 用 goal_ask(action:"ask") 挂问题卡（别在正文里干问），先做其它不用拍板的事；没别的可做就停手等回复，别把目标标成完成。',
        '★ 一字都不许差',
    );
    assert.ok(IDLE_ASK_CARD_PROMPT.startsWith('【空转提醒】'), '★ 前缀是【空转提醒】');
    assert.ok(!IDLE_ASK_CARD_PROMPT.includes('·第二次'), '★ 不能是【空转提醒·第二次】');
    assert.ok(IDLE_ASK_CARD_PROMPT.includes('goal_ask(action:"ask")'), '★ 要写清用 goal_ask 挂问题卡');
    assert.ok(IDLE_ASK_CARD_PROMPT.includes('别把目标标成完成'), '★ 要写清别把目标标成完成');
    assert.equal(IDLE_ASK_CARD_ROUND, 2, '★ 固定在第 2 轮');
});

test('★★★ 第2轮固定提示：判据 = 「连续没进展回合数 ≥ 第2轮」且「本段没给过」', () => {
    assert.equal(idleAskCardDue({ noProgressRounds: 0 }), false, '★ 第 1 回合不给');
    assert.equal(idleAskCardDue({ noProgressRounds: 1 }), false, '★ 第 1 回合不给');
    assert.equal(idleAskCardDue({ noProgressRounds: 2 }), true, '★ 第 2 回合给');
    assert.equal(idleAskCardDue({ noProgressRounds: 3 }), true, '★ 本段还没给过 ⇒ 仍然给');
    assert.equal(idleAskCardDue({ noProgressRounds: 2, given: true }), false, '★ 本段给过了 ⇒ 不再给');
    assert.equal(idleAskCardDue({ noProgressRounds: 3, given: true }), false, '★ 本段给过了 ⇒ 不再给');
    assert.equal(idleAskCardText({ noProgressRounds: 2 }), IDLE_ASK_CARD_PROMPT, '★ 给的时候就是那句原文');
    assert.equal(idleAskCardText({ noProgressRounds: 1 }), '', '★ 不给的时候是空串');
});

test('★★★ 第2轮固定提示：每个档位都在第 2 回合给一次（含「不拦截」那一档）', () => {
    for (const profile of IDLE_RHYTHM_PROFILES) {
        // ★ 口径：连续没进展的回合数 = 那一回合的序号（与档位文案「第N轮」同一层）。
        const given = [];
        let asked = false;
        let state = null;
        for (let round = 1; round <= 8; round += 1) {
            const idle = round >= profile.detectFrom;
            const p = decideIdleAction({
                verdict: idle ? idleVerdict() : { idle: false },
                state,
                stopEnabled: true,
                rhythm: profile.id,
                enabled: true,
                noProgressRounds: round,
                askCardGiven: asked,
            });
            if (p.askCardText !== '') { given.push(round); asked = true; }
            state = p.state;
        }
        assert.deepEqual(given, [2], '★ 档位「' + profile.label + '」只在第 2 回合给那一条');
    }
});

test('★★★ 第2轮固定提示：不占 hintsUsed、不改现有提示的轮次与文案、不改 stop 条件', () => {
    const actions = [];
    const hints = [];
    const askCards = [];
    let state = null;
    let asked = false;
    for (let round = 1; round <= 6; round += 1) {
        const idle = round >= 3;
        const p = decideIdleAction({
            verdict: idle ? idleVerdict() : { idle: false },
            state,
            stopEnabled: true,
            rhythm: 'r3-hint2-stop5',
            enabled: true,
            noProgressRounds: round,
            askCardGiven: asked,
        });
        actions.push(p.action);
        if (p.action === 'hint') hints.push(p.hintText);
        if (p.askCardText !== '') { askCards.push(round); asked = true; }
        state = p.state;
    }
    assert.deepEqual(
        actions,
        ['continue', 'continue', 'hint', 'hint', 'stop', 'continue'],
        '★ 逐轮行为（默认档）与改之前逐字一致',
    );
    assert.equal(hints.length, 2, '★ 现有提示仍然两次');
    assert.ok(hints[0].startsWith('【空转提醒】最近几轮看起来在重复同一件事'), '★ 第一次提示文案没变');
    assert.ok(hints[1].startsWith('【空转提醒·第二次】'), '★ 第二次提示文案没变');
    assert.deepEqual(askCards, [2], '★ 固定那条只在第 2 轮给');
    assert.equal(state.hintsUsed, 2, '★ 固定那条**不占** hintsUsed（还是 2）');
});

test('★★★ 第2轮固定提示：每段只给一次；段断了（有进展）下一段重新给', () => {
    // 段1：连续没进展 1、2、3 回合 ⇒ 第 2 回合给一次。
    // 段2：第 4 回合**有进展**（没进展回合数归零 ⇒ 段断了）⇒ 第 5、6 回合又连着没进展 ⇒ 第 6 回合再给一次。
    const rounds = [1, 2, 3, 0, 1, 2, 3];
    const given = [];
    let asked = false;
    let state = null;
    for (const round of rounds) {
        const p = decideIdleAction({
            verdict: { idle: false },
            state,
            stopEnabled: true,
            rhythm: 'r3-hint2-stop5',
            enabled: true,
            noProgressRounds: round,
            askCardGiven: asked,
        });
        if (p.askCardText !== '') { given.push(round); asked = true; }
        // ★ 段断了 ⇒ 「本段给过了」清零（这一步由**调用方**做，见下面两条接线用例）。
        if (round < IDLE_ASK_CARD_ROUND) asked = false;
        state = p.state;
    }
    assert.deepEqual(given, [2, 2], '★ 两段各给一次（段内不再重复）');
});

test('★★★ 第2轮固定提示：空转拦截那个开关关着 ⇒ 一条都不给', () => {
    const off = decideIdleAction({
        verdict: { idle: false },
        state: null,
        stopEnabled: true,
        rhythm: 'r3-hint2-stop5',
        enabled: false,
        noProgressRounds: 2,
        askCardGiven: false,
    });
    assert.equal(off.askCardText, '', '★ 开关关着 ⇒ 不给（整个空转拦截不参与）');
    assert.equal(off.action, 'continue', '★ 行为与从前一致');
});

test('★★★ 第2轮固定提示：**新判定（active）**里真的注入了那一条，且只注入一次', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 4; turnNo += 1) {
            // ★ 每一轮：没有用户消息 + 一次**失败**的工具调用 ⇒ 这一轮「没有推进」
            //   （idle-v2 的推进标记：失败的工具调用不算推进）⇒ 连续无推进轮数 +1。
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            runtime.onToolCall(
                { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                { content: '同样的报错', isError: true },
            );
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                text: String(decision?.text ?? ''),
                askCard: String(decision?.idle?.askCardText ?? ''),
                hint: String(decision?.idle?.hintText ?? ''),
            });
        }
        assert.equal(rows[0].askCard, '', '★ 第 1 轮（连续第 1 轮没推进）不给');
        assert.equal(rows[1].askCard, IDLE_ASK_CARD_PROMPT, '★ 第 2 轮（连续第 2 轮没推进）给那条');
        assert.equal(rows[1].text, IDLE_ASK_CARD_PROMPT, '★ 第 2 轮注入的就是它');
        assert.equal(rows[1].hint, '', '★ 它**不占**现有那三条提示的位置（那一轮现有提示还没开始给）');
        assert.equal(rows[2].askCard, '', '★ 第 3 轮不再给（本段只给一次）');
        assert.equal(rows[3].askCard, '', '★ 第 4 轮不再给');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ★★★ t34：老判定（legacy）已下架 ⇒ 「老判定那一侧也接上同一个判据」这条用例作废
//   （那一侧**已经不存在**了：第 2 轮固定提示现在只有新判定那一条路，见上面的运行层用例）。

// ════════════════════════════════════════════════════════════════════════════
// ★★★ t5（2026-12-15 复审修①）：「本段给过了」**只在真的注入时**才置位
// ════════════════════════════════════════════════════════════════════════════
//
// ★ 复审发现（t3）：以前是「该给就记上」（不等注入）⇒ 那一轮如果槽位被占
//   （消息提醒 / 现有提示 / 暂停提示先到），那条固定提示就**永远丢了**：
//   标记已经记了 ⇒ 同一段的后续轮次不会再给。
//   ⇒ 现在：**真的注入出去了**才记；没注入就**不记** ⇒ 同一段后续轮次仍能补上。

test('★★★ t5：同一轮现有提示占位（idle verdict 成立）⇒ 这一段仍会补上那条固定提示', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-slot-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 5; turnNo += 1) {
            // 每一回合：没有用户消息 + 一次**失败**的工具调用 + 一句正文 ⇒ 这一回合「整回合没推进」
            //   （失败的工具调用不算推进；没有用户消息时正文也不算推进）。
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            runtime.onToolCall(
                { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                { content: '同样的报错', isError: true },
            );
            runtime.onAssistantText(
                { id: 's1' },
                { type: 'assistant/message', data: { turn: turnNo, message: { content: [{ text: '我再看看' }] } } },
            );
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                text: String(decision?.text ?? ''),
                hint: String(decision?.idle?.hintText ?? ''),
                askCard: String(decision?.idle?.askCardText ?? ''),
            });
        }
        // ★ 第 2 个回合：idle verdict 成立（层3「连续自说自话」4 条）⇒ 现有提示占着槽位
        //   ⇒ t8 起，那条固定提示**跟它同一条**送出去（不再被顺延 / 不再被吃掉）。
        assert.equal(rows[1].askCard, IDLE_ASK_CARD_PROMPT, '★ 第 2 个回合它到期了');
        assert.match(rows[1].hint, /^【空转提醒】/, '★ 第 2 个回合给的是现有提示：' + rows[1].hint);
        assert.ok(rows[1].text.includes(rows[1].hint), '★ 现有提示的原文一字不改地留在同一条注入文本里：' + rows[1].text);
        assert.ok(rows[1].text.includes(IDLE_ASK_CARD_PROMPT), '★ 那条固定提示**同一条**送达（接在现有提示后面）：' + rows[1].text);
        assert.ok(
            rows[1].text.indexOf(rows[1].hint) < rows[1].text.indexOf(IDLE_ASK_CARD_PROMPT),
            '★ 顺序：现有提示在前、ask 卡提示在后',
        );
        assert.ok(
            !rows.slice(2).some((one) => one.text.includes(IDLE_ASK_CARD_PROMPT)),
            '★ 同一段里不会重复送（各回合实际注入：'
            + JSON.stringify(rows.map((one) => one.text.slice(0, 14))) + '）',
        );
        // ★ t8：它**在到期的那一回合**就送出去了 ⇒ 同一段里不会重复送、也不会丢。
        const later = rows.find((one) => one.text.includes(IDLE_ASK_CARD_PROMPT));
        assert.ok(
            later,
            '★ 那条固定提示确实送达了（各回合实际注入：'
            + JSON.stringify(rows.map((one) => one.text.slice(0, 14))) + '）',
        );
        assert.equal(later.turnNo, 2, '★ 就在**到期的那一回合**送达（不是被顺延到后面）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t5：「第2轮」是**回合级**（一个回合里失败调用+正文仍只算 1 个没推进的回合）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-turn-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 2; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            runtime.onToolCall(
                { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                { content: '同样的报错', isError: true },
            );
            // ★ 这一回合**还有正文**（idle-v2 把它拆成第二个子轮）——
            //   若按**子轮**数，第 1 个回合就会被数成 2 轮 ⇒ 提示提前一个回合冒出来。
            runtime.onAssistantText(
                { id: 's1' },
                { type: 'assistant/message', data: { turn: turnNo, message: { content: [{ text: '我再看看' }] } } },
            );
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                text: String(decision?.text ?? ''),
                askCard: String(decision?.idle?.askCardText ?? ''),
            });
        }
        // ★ 第 1 个回合：整回合没推进（哪怕它有 2 个子轮）⇒ **第 1 个回合不到期**。
        assert.equal(rows[0].askCard, '', '★ 第 1 个没推进的回合不到期（哪怕这一回合里有 2 个子轮）');
        // ★ 第 2 个没推进的回合：到期（判据 = 连续没推进的**回合**数 ≥ 2）。
        assert.equal(rows[1].askCard, IDLE_ASK_CARD_PROMPT, '★ 第 2 个没推进的回合才到期');
        // ★ 这一回合的注入槽位被现有提示占着（idle verdict 成立）⇒ 那条固定提示
        //   **跟它同一条**送出去（t8）⇒ 注入文本里两句都在。
        assert.ok(rows[1].text.includes(IDLE_ASK_CARD_PROMPT), '★ 第 2 个回合它跟现有提示同一条送达：' + rows[1].text);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t8：槽位被**消息提醒**占住 ⇒ 那句没送出去，但「给过了」**没被吃掉**（后面还能补上）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-msg-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        const quotes = ['帮我把周报发给张三', '还有别的吗', '那我等等'];
        for (let turnNo = 1; turnNo <= 3; turnNo += 1) {
            // ★ 用户每一回合都说了**新**的一句话、模型**什么都没做**（没正文、没工具调用）
            //   ⇒ 消息提醒先占住槽位；这一回合也**整回合没推进**
            //   （有用户输入但没有正文 ⇒ 正文轮不算推进）。
            runtime.onUserMessage({
                sessionId: 's1',
                turn: turnNo,
                decision: {
                    messages: [{
                        role: 'user',
                        source: { kind: 'user' },
                        content: [{ type: 'text', text: quotes[turnNo - 1] }],
                    }],
                },
            });
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                text: String(decision?.text ?? ''),
                askCard: String(decision?.idle?.askCardText ?? ''),
            });
        }
        // ★ 第 2 个回合它到期了，但槽位被消息提醒占着 ⇒ **没送出去**。
        assert.equal(rows[1].askCard, IDLE_ASK_CARD_PROMPT, '★ 第 2 个回合它到期了');
        assert.ok(!rows[1].text.includes(IDLE_ASK_CARD_PROMPT), '★ 槽位被占 ⇒ 这一回合没送出去：' + rows[1].text);
        // ★ 但「给过了」**没有被吃掉** ⇒ 第 3 个回合它**仍然到期**（后面还能补上）。
        assert.equal(rows[2].askCard, IDLE_ASK_CARD_PROMPT, '★ 下一回合它仍然到期（标记没被吃掉）');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


test('★★★ t10：真实形态（第1回合把同一个文件读 4 次 ⇒ 有推进 + 重复证据）⇒ 第2回合的提示里带上 ask 卡那句', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-read4-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
    });
    try {
        const rows = [];
        for (let turnNo = 1; turnNo <= 3; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            // ★ 这一回合把**同一个文件读了 4 次**（成功的读）⇒
            //   ① 第一次读到了新内容 ⇒ 内核算「有推进」（连续没推进回合数 = 0）；
            //   ② 四次「同样的动作 → 同样的观察」⇒ 层3「证据式重复」命中 ⇒ 判空转。
            //   ★ 这正是真机上抓到的形态：第1回合就开始判空转，但「没推进回合数」还没到 2。
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_read', args: { path: 'a.txt' } },
                    { content: '文件内容：42 行' },
                );
            }
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                text: String(decision?.text ?? ''),
                action: String(decision?.idle?.action ?? ''),
            });
        }
        // ★ 第1回合：第1次提示（**还没到期** ⇒ 不带 ask 卡那句）。
        assert.equal(rows[0].action, 'hint', '★ 第1回合给第1次提示');
        assert.ok(!rows[0].text.includes(IDLE_ASK_CARD_PROMPT), '★ 第1次提示里没有那句（还没到期）：' + rows[0].text);
        // ★★ 第2回合：**连续第 2 次判空转** ⇒ 到期 ⇒ 跟第2条现有提示**同一条**送出。
        assert.equal(rows[1].action, 'hint', '★ 第2回合给第2次提示');
        assert.ok(rows[1].text.includes('【空转提醒·第二次】'), '★ 现有第2条提示原文一字不改：' + rows[1].text);
        assert.ok(rows[1].text.includes(IDLE_ASK_CARD_PROMPT), '★★ 那句 ask 卡提示同一条送达：' + rows[1].text);
        // ★ 第3回合：提示用完 ⇒ stop（那一回合**不带**它 —— 已经给过了，标记没被吃掉）。
        assert.equal(rows[2].action, 'stop', '★ 第3回合进拦截轮');
        assert.ok(!rows[2].text.includes(IDLE_ASK_CARD_PROMPT), '★ 拦截轮不带它：' + rows[2].text);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t10：「不拦截」档也一样到期（第2次判空转就带上那句）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-nostop-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint-every-no-stop',
        idleEnabled: true,
    });
    try {
        const texts = [];
        for (let turnNo = 1; turnNo <= 2; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_read', args: { path: 'a.txt' } },
                    { content: '文件内容：42 行' },
                );
            }
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            texts.push(String(decision?.text ?? ''));
        }
        assert.ok(!texts[0].includes(IDLE_ASK_CARD_PROMPT), '★ 第1次判空转还不带它');
        assert.ok(texts[1].includes(IDLE_ASK_CARD_PROMPT), '★★ 「不拦截」档第2次判空转就带上它：' + texts[1]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t10：空转段断了 ⇒ 「给过了」清零 ⇒ 下一段的第2次判空转还能再给（同一段只给一次）', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-ask-card-segment-'));
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    // ★ 第3回合是**段断的那一回合**：那一回合目标已终态 ⇒ 判定内核第 2 层给「终态」
    //   （verdict=terminal、idle=false）⇒ **那一回合不是空转** ⇒ 空转段断了。
    let turn = 0;
    const runtime = createDetectRuntime({
        stateDir: dir,
        now: () => 1_700_000_000_000,
        logger,
        rhythm: 'r3-hint2-stop5',
        idleEnabled: true,
        milestones: () => (turn === 3
            ? [{ id: 'm1', title: '这件事做完了', done: true }]
            : []),
    });
    try {
        const rows = [];
        for (turn = 1; turn <= 5; turn += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn, decision: { messages: [] } });
            // ★ 每一回合把**同一个文件读 4 次** ⇒ 层3「同一动作→同一观察」命中 ⇒ 判空转。
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_read', args: { path: 'a.txt' } },
                    { content: '文件内容：42 行' },
                );
            }
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turn) } });
            rows.push({
                turnNo: turn,
                text: String(decision?.text ?? ''),
                action: String(decision?.idle?.action ?? ''),
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
            });
        }
        assert.ok(rows[1].text.includes(IDLE_ASK_CARD_PROMPT), '★ 第一段第2次判空转 ⇒ 给了：' + rows[1].text);
        assert.equal(rows[2].verdict, 'terminal', '★ 第3回合判的是「终态」（不是空转 ⇒ 段断了）：' + rows[2].verdict);
        assert.ok(!rows[2].text.includes(IDLE_ASK_CARD_PROMPT), '★ 段断的那一回合不给');
        assert.ok(!rows[3].text.includes(IDLE_ASK_CARD_PROMPT), '★ 新段的第1次判空转不给：' + rows[3].text);
        assert.ok(rows[4].text.includes(IDLE_ASK_CARD_PROMPT), '★★ 新段的第2次判空转又给了（标记清零了）：' + rows[4].text);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
test('★★★ 节奏档位：写盘 → 读回 → 哨兵真读到（下拉框不是摆设）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-rhythm-'));
    try {
        // ① 读不到 ⇒ 默认档（fail-open）。
        assert.equal(readIdleRhythmProfile(dir).id, IDLE_DEFAULT_RHYTHM_ID, '★ 没有配置文件 ⇒ 默认档');
        // ② 写进去。
        const written = writeIdleRhythmProfile('r4-hint2-stop6', { stateDir: dir });
        assert.equal(written.id, 'r4-hint2-stop6');
        assert.ok(fs.existsSync(idleRhythmConfigPath(dir)), '★ 配置文件真的写出来了');
        // ③ 读回来（读的是**盘上那份**）。
        assert.equal(readIdleRhythmProfile(dir).id, 'r4-hint2-stop6', '★ 读回的就是写进去的那一档');
        // ④ 哨兵按这一档跑（第4/5轮提示、第6轮拦截）。
        const actions = [];
        let state = null;
        for (let round = 1; round <= 6; round++) {
            const p = decideIdleAction({
                verdict: round >= 4 ? idleVerdict() : { idle: false },
                state,
                stopEnabled: true,
                rhythm: 'r4-hint2-stop6',
            });
            actions.push(p.action);
            state = p.state;
        }
        assert.deepEqual(
            actions,
            ['continue', 'continue', 'continue', 'hint', 'hint', 'stop'],
            '★ 哨兵按读回来的那一档跑',
        );
    } finally {
        // ★ 恢复内存里那一档（别把这一条测出来的档位漏给后面的用例）。
        setIdleRhythmProfile(IDLE_DEFAULT_RHYTHM_ID);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
