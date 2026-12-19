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

test('★★★ 策略：第3/4次判空转各提示一次（**不冷却**），第5次拦截（用户 2026-12-06 拍板）', () => {
    // ★★ 2026-12-19（方案模块 3.2）：档位 detectFrom 真正生效 —— 连续判为空转的计数达到它才提示。
    //   默认档 detectFrom=3 ⇒ 第 1、2 次判空转只 continue；第 3 次提示①、第 4 次提示②（不冷却）、
    //   第 5 次四条件全中 ⇒ stop。
    const actions = [];
    const hints = [];
    let state = null;
    for (let round = 1; round <= 6; round++) {
        const p = decideIdleAction({
            verdict: idleVerdict(),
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
        '★ 第3次判空转提示①、第4次提示②（不冷却）、第5次拦截、第6次进升级冷却',
    );
    assert.equal(Object.prototype.hasOwnProperty.call(decideIdleAction({ verdict: idleVerdict(), state: null, stopEnabled: true, rhythm: 'r3-hint2-stop5' }), 'askCardText'), false, '★ 决策对象不再带 askCardText 字段');
    // ★ 强度：第 4 轮那一次**确实是第二次提示**（不是第一次被重发）。
    assert.equal(hints.length, 2, '★ 提示恰好两次');
    assert.ok(hints[0].startsWith('【空转提醒】'), '★ 第一次提示文案：' + hints[0]);
    assert.ok(hints[1].startsWith('【空转提醒·第二次】'), '★ 第二次提示文案：' + hints[1]);
});

test('★★★ 策略：停止要同时满足四个条件（缺一不可）', () => {
    // ★ 口径：连续判空转计数达到 detectFrom=3 才提示 ⇒ 第 5 次判空转才可能停。
    const run = (verdict, stopEnabled) => {
        const actions = [];
        let state = null;
        for (let round = 1; round <= 5; round++) {
            const p = decideIdleAction({
                verdict,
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
    // ★ 前四次固定是：继续、继续、提示、提示（**不许**提前停）。
    assert.deepEqual(run(base, true).slice(0, 4), ['continue', 'continue', 'hint', 'hint'], '★ 第5次之前不许停');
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
        const p = decideIdleAction({
            verdict: idleVerdict(),
            state,
            stopEnabled: false,
            rhythm: 'r3-hint2-stop5',
        });
        actions.push(p.action);
        state = p.state;
    }
    // 提示在第 3、4 次判空转；升级在第 5 次；下一次升级最早在第 13 次（5 + 8）。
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
    // ★ 默认档 detectFrom=3 ⇒ 前两次判空转只 continue；第 3 次才给第一次提示。
    for (let i = 0; i < 3; i += 1) {
        const step = decideIdleAction({ verdict: idleVerdict(), state, stopEnabled: true, rhythm: IDLE_DEFAULT_RHYTHM_ID });
        if (i < 2) assert.equal(step.action, 'continue', '★ 未到 detectFrom 只 continue：' + (i + 1));
        else assert.equal(step.action, 'hint', '★ 第 3 次判空转给第一次提示');
        state = step.state;
    }
    assert.equal(state.hintsUsed, 1);
    const reset = decideIdleAction({ verdict: { idle: false }, state, stopEnabled: true, rhythm: IDLE_DEFAULT_RHYTHM_ID });
    assert.equal(reset.action, 'continue');
    assert.equal(reset.state.hintsUsed, 0, '★ 循环断了 ⇒ 提示计数归零');
    assert.equal(reset.state.consecutive, 0, '★ 连续判空转计数也归零');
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
            // ★★ 2026-12-19：每一轮都是「连续判为空转」；档位 detectFrom 由 decideIdleAction 自己读。
            const p = decideIdleAction({
                verdict: idleVerdict(),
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

test('★★★ 节奏档位：r4-hint2-stop6 第1-3次只 continue，第4次提示①、第5次提示②、第6次 stop（读 detectFrom）', () => {
    const profile = idleRhythmProfileById('r4-hint2-stop6');
    assert.equal(profile.detectFrom, 4, '★ 档位 detectFrom 必须是 4');
    const actions = [];
    const hints = [];
    let state = null;
    let last = null;
    for (let round = 1; round <= 6; round += 1) {
        last = decideIdleAction({ verdict: idleVerdict(), state, stopEnabled: true, rhythm: 'r4-hint2-stop6' });
        actions.push(last.action);
        if (last.action === 'hint') hints.push(last.hintText);
        state = last.state;
    }
    assert.deepEqual(actions, ['continue', 'continue', 'continue', 'hint', 'hint', 'stop'], '★ 第1-3次 continue、第4/5次提示、第6次停');
    assert.equal(hints.length, 2, '★ 提示恰好两次');
    assert.ok(hints[0].startsWith('【空转提醒】') && !hints[0].includes('·第二次'), '★ 第4次是第一次提示：' + hints[0]);
    assert.ok(hints[1].startsWith('【空转提醒·第二次】'), '★ 第5次是第二次提示：' + hints[1]);
    assert.equal(last.action, 'stop');
    assert.deepEqual(last.conditions, { stopMode: true, hintsUsed: true, confirmed: true, evidence: true });
});

// ── ★★★ 2026-12-19（方案模块 3.3）：旧 goal_ask 卡提示整套已从空转移除 ─────────────

test('★★★ goal_ask 卡提示已移出空转：导出/字段/旁路全部不存在', async () => {
    const guard = await import('../src/idle-guard.js');
    for (const name of ['IDLE_ASK_CARD_PROMPT', 'IDLE_ASK_CARD_ROUND', 'idleAskCardDue', 'idleAskCardText']) {
        assert.equal(Object.prototype.hasOwnProperty.call(guard, name), false, '★ 旧 ask 卡导出必须删除：' + name);
    }
    const fsMod = await import('node:fs');
    const src = fsMod.readFileSync(new URL('../src/detect-runtime.js', import.meta.url), 'utf8');
    for (const token of ['askCardGivenStates', 'askCardAllowed', 'IDLE_ASK_CARD_ROUND', 'idleNoAdvanceTurnStreak']) {
        assert.ok(!src.includes(token), '★ detect-runtime 活代码不得残留：' + token);
    }
    const guardSrc = fsMod.readFileSync(new URL('../src/idle-guard.js', import.meta.url), 'utf8');
    assert.ok(!/IDLE_ASK_CARD_PROMPT|IDLE_ASK_CARD_ROUND|idleAskCardDue|idleAskCardText/.test(guardSrc), '★ idle-guard 活代码不得残留旧 ask 卡名字');
    const p = decideIdleAction({ verdict: idleVerdict(), state: null, stopEnabled: true, rhythm: 'r3-hint2-stop5', enabled: true, noProgressRounds: 2, askCardGiven: false, askCardAllowed: true });
    assert.equal(Object.prototype.hasOwnProperty.call(p, 'askCardText'), false, '★ 决策对象不再产出 askCardText 字段');
    assert.equal(p.action, 'continue', '★ 第1次判空转只 continue（不再被 noProgressRounds 旁路发卡）');
});

test('★★★ 运行层：连续判空转达到 detectFrom 才提示（r3-hint2-stop5 第3/4次提示、第5次停），全程不注入 goal_ask 卡提示', async () => {
    const { createDetectRuntime } = await import('../src/detect-runtime.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-detectfrom-'));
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
        for (let turnNo = 1; turnNo <= 6; turnNo += 1) {
            runtime.onUserMessage({ sessionId: 's1', turn: turnNo, decision: { messages: [] } });
            // 每回合 4 次失败的同一工具调用（无推进轮）：第 2 回合起长窗 8 轮填满 ⇒ 层4 idle；
            // 旧层3 的重复证据已删除，这里只靠层4 判空转。
            for (let i = 0; i < 4; i += 1) {
                runtime.onToolCall(
                    { sessionId: 's1', name: 'ops_grep', args: { pattern: 'x' } },
                    { content: '同样的报错', isError: true },
                );
            }
            const decision = runtime.onTurnEnd({ sessionId: 's1', turn: { id: String(turnNo) } });
            rows.push({
                turnNo,
                verdict: String(decision?.idle?.verdict?.verdict ?? ''),
                layer: Number(decision?.idle?.verdict?.layer ?? -1),
                action: String(decision?.idle?.action ?? ''),
                text: String(decision?.text ?? ''),
                hintText: String(decision?.idle?.hintText ?? ''),
                stop: decision?.idle?.stop === true,
                stopText: String(decision?.idle?.stopText ?? ''),
                hasAskCard: Object.prototype.hasOwnProperty.call(decision?.idle ?? {}, 'askCardText'),
            });
        }
        assert.equal(rows[0].verdict, 'not-idle', '★ 第1回合长窗未满 ⇒ 不判空转');
        assert.deepEqual(rows.map((r) => r.verdict), ['not-idle', 'idle', 'idle', 'idle', 'idle', 'idle'], '★ 第2回合起层4 判空转');
        assert.deepEqual(rows.slice(1).map((r) => r.layer), [4, 4, 4, 4, 4], '★★ 全部命中层4（没有旧层3）');
        assert.deepEqual(rows.map((r) => r.action), ['continue', 'continue', 'continue', 'hint', 'hint', 'stop'], '★★ detectFrom 真正生效：第3/4次判空转提示、第5次 stop');
        assert.equal(rows[0].text, ''); assert.equal(rows[1].text, ''); assert.equal(rows[2].text, '');
        assert.ok(rows[3].text.startsWith('【空转提醒】') && !rows[3].text.includes('·第二次'), '★ 第3次判空转是第一次提示：' + rows[3].text);
        assert.ok(rows[4].text.startsWith('【空转提醒·第二次】'), '★ 第4次判空转是第二次提示：' + rows[4].text);
        assert.equal(rows[5].stop, true, '★ 第5次判空转 stop');
        assert.equal(rows[5].stopText, IDLE_STOP_MESSAGE, '★ stop 用同一句暂停提示');
        assert.equal(rows[5].text, '', '★ stop 那一轮不注入空转提示正文');
        assert.ok(rows.every((r) => r.hasAskCard === false), '★★ 任何一轮都不再有 askCardText 字段');
        assert.ok(rows.every((r) => !r.text.includes('goal_ask') && !r.hintText.includes('goal_ask')), '★★ 空转提示里不再夹带 goal_ask 卡提示');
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
                verdict: idleVerdict(),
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
