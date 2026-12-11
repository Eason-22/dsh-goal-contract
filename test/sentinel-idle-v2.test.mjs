/**
 * 四层空转判定（施工总纲 §8）—— 单测。
 *
 * ★ 覆盖：层1 等待态（含等待预算）、层2 终态、层3 四种重复模式、层4 双窗+迟滞+提示上限+
 *   停止四条件，以及总纲 §8.5 明确**不再使用**的三条口径。
 * ★ 判定内核是纯函数：不读盘、不调模型、不看时钟 ⇒ 同输入必然同输出。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as idleV2 from '../src/idle-v2.js';

const NOW = 1_700_000_000_000;

// ── 造数据的 helpers ───────────────────────────────────────────────────────

let seq = 0;

/** 一轮（默认：没调工具、没用户输入）。 */
function mkRound(over = {}) {
    return {
        turn: over.turn ?? 0,
        calls: [],
        results: [],
        text: '',
        userInput: false,
        ...over,
    };
}

/** 一轮：调了一个工具并拿到结果。 */
function mkCallRound(name, args, resultText, extra = {}) {
    seq += 1;
    const callId = 'c' + seq;
    const { isError, ...rest } = extra;
    return mkRound({
        calls: [{ name, args: typeof args === 'string' ? args : JSON.stringify(args ?? {}), callId }],
        results: resultText === null ? [] : [{ callId, text: resultText, isError: isError === true }],
        ...rest,
    });
}

/** 同一动作 → 同一观察（数字归一化后相同），但每轮都有新读数 ⇒ 有推进、不触发自说自话。 */
const OBS_TEXTS = [
    '共 12 处命中：src/a.js',
    '共 34 处命中：src/a.js',
    '共 56 处命中：src/a.js',
    '共 78 处命中：src/a.js',
];
function obsRound(i, extra = {}) {
    return mkCallRound('ops_grep', { pattern: 'foo' }, OBS_TEXTS[i % OBS_TEXTS.length], extra);
}

/** 同一动作 → 同一报错。 */
const ERR_TEXTS = [
    '[exit code: 1] 构建失败：12 个文件',
    '[exit code: 1] 构建失败：34 个文件',
    '[exit code: 1] 构建失败：56 个文件',
];
function errRound(i, extra = {}) {
    return mkCallRound('ops_bash', { command: 'npm test' }, ERR_TEXTS[i % ERR_TEXTS.length], { isError: true, ...extra });
}

/** 两种动作乒乓：动作在 A/B 之间来回，观察各不相同（免得撞上「同一观察」那条）。 */
const PING_WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf'];
function pingRound(i, extra = {}) {
    const name = i % 2 === 0 ? 'ops_grep' : 'ops_bash';
    const args = i % 2 === 0 ? { pattern: 'foo' } : { command: 'ls' };
    return mkCallRound(name, args, '读数 ' + (10 + i * 7) + ' 条 ' + PING_WORDS[i % PING_WORDS.length], extra);
}

/** 真写了一个文件（落盘 ⇒ 算推进）。 */
function writeRound(i, extra = {}) {
    return mkCallRound('write', { file_path: 'src/f' + i + '.js' }, '写入完成', extra);
}

/** 按「有没有推进」的图案造轮次。 */
function burnRounds(pattern) {
    return pattern.map((hasAdvance, i) => (hasAdvance
        ? mkRound({ turn: i + 1, advance: true })
        : mkRound({ turn: i + 1 })));
}

/** 把策略跑到「不再是 hint/continue」为止，返回最后一次结果。 */
function runPolicy(verdict, { stopEnabled = true } = {}) {
    let policy = idleV2.createIdleV2PolicyState();
    let last = null;
    for (let i = 0; i < 8; i++) {
        last = idleV2.decideIdleV2Action({ verdict, policy, stopEnabled });
        policy = last.state;
        if (last.action === 'stop' || last.action === 'escalate') break;
    }
    return last;
}

// ── 层1：等待态 ───────────────────────────────────────────────────────────

test('层1-a：10 分钟内有团队派活类调用 ⇒ waiting，不判空转', () => {
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 60_000,
        calls: [{ name: 'agent_teams_create_task', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.verdict, 'waiting');
    assert.equal(v.layer, 1);
    assert.equal(v.idle, false);
    assert.equal(v.confirmed, false);
    assert.ok(v.evidence.length > 0, '等待态要留下证据');
    assert.ok(v.reason.includes('等待态'));
});

test('层1-b：存在未终态的团队任务 ⇒ waiting，不判空转', () => {
    const v = idleV2.detectIdleV2({ now: NOW, rounds: [], teamTasks: [{ id: 't1', status: 'in_progress' }] });
    assert.equal(v.verdict, 'waiting');
    assert.equal(v.idle, false);
});

test('层1-b2（t82 回归）：**带 state**（wait.startedAt=null）+ 未终态团队任务 ⇒ 仍然 waiting/layer1', () => {
    // ★ 为什么要单独补这一条（t60 验证 V1 的 D1 红灯）：
    //   上面那些内核用例**不传 state** ⇒ 状态合并那条路根本没走到 ⇒ 假绿。
    //   运行层每一轮都会把 state 传进来（`wait.startedAt = null` = 「还没开始等」），
    //   而 `Number(null) === 0`（不是 NaN！）⇒ 合并时把 null 变成了 0
    //   ⇒ 等待预算里 `elapsed = now - 0` = 一百多年 ⇒ 预算恒「已用尽」
    //   ⇒ **层1「等待态」在真机路径上永远被整段跳过**（verdict 恒为 not-idle）。
    const state = idleV2.createIdleV2State();
    assert.equal(state.wait.startedAt, null, '★ 起始状态就是「还没开始等」（null）');
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        teamTasks: [{ id: 't1', status: 'in_progress' }],
        state,
    });
    assert.equal(v.verdict, 'waiting', '★ 带 state 也要判等待态（预算不该被误判成已用尽）');
    assert.equal(v.layer, 1);
    assert.ok(
        !String(v.reason ?? '').includes('等待预算已用尽'),
        `★ 等待预算不该被误判成「已用尽」：${String(v.reason ?? '')}`,
    );
    assert.ok(v.evidence.length > 0, '等待态要留下证据');
});

test('层1-c：派活调用在 10 分钟窗口之外 ⇒ 不判 waiting', () => {
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 11 * 60_000,
        calls: [{ name: 'agent_teams_create_task', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.verdict, 'not-idle');
});

test('层1-d：等待预算 —— 连续 12 轮 ⇒ 退出等待态、恢复判定', () => {
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 60_000,
        calls: [{ name: 'agent_teams_send_message', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds,
        teamTasks: [{ id: 't1', status: 'claimed' }],
        state: { wait: { rounds: 11, startedAt: NOW } },
    });
    assert.notEqual(v.verdict, 'waiting', '第 12 轮必须退出等待态');
    assert.equal(v.verdict, 'not-idle');
    assert.equal(v.state.wait.rounds, 0, '退出等待后计数要清零');
});

test('层1-e：等待预算 —— 超过 30 分钟 ⇒ 退出等待态、恢复判定', () => {
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 60_000,
        calls: [{ name: 'agent_teams_send_message', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds,
        teamTasks: [{ id: 't1', status: 'claimed' }],
        state: { wait: { rounds: 2, startedAt: NOW - 31 * 60_000 } },
    });
    assert.notEqual(v.verdict, 'waiting');
    assert.equal(v.verdict, 'not-idle');
});

test('层1-f：等待预算还没用完（连续 11 轮）⇒ 仍然 waiting', () => {
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 60_000,
        calls: [{ name: 'agent_teams_send_message', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds,
        teamTasks: [{ id: 't1', status: 'claimed' }],
        state: { wait: { rounds: 10, startedAt: NOW } },
    });
    assert.equal(v.verdict, 'waiting');
    assert.equal(v.state.wait.rounds, 11);
});

// ── 层2：终态 ─────────────────────────────────────────────────────────────

test('层2-a：里程碑全终态 + 无自有活 + 无团队任务 ⇒ terminal（与 idle 明确区分）', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }, { id: 'm2', status: 'completed' }],
        ownTasks: [],
        teamTasks: [],
    });
    assert.equal(v.verdict, 'terminal');
    assert.equal(v.layer, 2);
    assert.equal(v.idle, false);
    assert.notEqual(v.verdict, idleV2.IDLE_V2_VERDICT_IDLE);
    assert.ok(!v.reason.includes('空转'), '终态的文案不能写成空转：' + v.reason);
    assert.ok(v.reason.includes('完成'), '终态要说清是完成收尾：' + v.reason);
});

test('层2-b：还有未终态的里程碑 ⇒ 不是 terminal', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }, { id: 'm2', done: false }],
        ownTasks: [],
        teamTasks: [],
    });
    assert.notEqual(v.verdict, 'terminal');
});

test('层2-c：还有自己能做的活 ⇒ 不是 terminal', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }],
        ownTasks: [{ id: 'x', status: 'pending' }],
        teamTasks: [],
    });
    assert.notEqual(v.verdict, 'terminal');
});

test('层2-d：还有在跑的团队任务 ⇒ 层1 先判（waiting），更不是 terminal', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }],
        ownTasks: [],
        teamTasks: [{ id: 't1', status: 'in_progress' }],
    });
    assert.equal(v.verdict, 'waiting');
    assert.notEqual(v.verdict, 'terminal');
});

// ── 层3：证据式重复（只在同一用户轮内统计）─────────────────────────────────

test('层3-①：同一动作→同一观察 4 次命中、3 次不命中', () => {
    const hit = idleV2.detectIdleV2({ now: NOW, rounds: [obsRound(0), obsRound(1), obsRound(2), obsRound(3)] });
    assert.equal(hit.verdict, 'idle');
    assert.equal(hit.layer, 3);
    assert.equal(hit.confirmed, true);
    assert.equal(hit.hasEvidence, true);
    assert.ok(hit.evidence.some((e) => e.includes('同一动作→同一观察')));

    const miss = idleV2.detectIdleV2({ now: NOW, rounds: [obsRound(0), obsRound(1), obsRound(2)] });
    assert.notEqual(miss.verdict, 'idle', '3 次不够阈值 4');
});

test('层3-②：同一动作→同一报错 3 次命中、2 次不命中', () => {
    const hit = idleV2.detectIdleV2({ now: NOW, rounds: [errRound(0), errRound(1), errRound(2)] });
    assert.equal(hit.verdict, 'idle');
    assert.equal(hit.layer, 3);
    assert.ok(hit.evidence.some((e) => e.includes('同一动作→同一报错')));

    const miss = idleV2.detectIdleV2({ now: NOW, rounds: [errRound(0), errRound(1)] });
    assert.notEqual(miss.verdict, 'idle', '2 次不够阈值 3');
});

test('层3-③：连续自说自话 3 条命中、2 条不命中', () => {
    const selfRound = () => mkRound({});
    const hit = idleV2.detectIdleV2({ now: NOW, rounds: [selfRound(), selfRound(), selfRound()] });
    assert.equal(hit.verdict, 'idle');
    assert.equal(hit.layer, 3);
    assert.ok(hit.evidence.some((e) => e.includes('自说自话')));

    const miss = idleV2.detectIdleV2({ now: NOW, rounds: [selfRound(), selfRound()] });
    assert.notEqual(miss.verdict, 'idle', '2 条不够阈值 3');
});

test('层3-④：两种动作乒乓 6 个来回命中、5 个来回不命中', () => {
    const seven = [];
    for (let i = 0; i < 7; i++) seven.push(pingRound(i));
    const hit = idleV2.detectIdleV2({ now: NOW, rounds: seven });
    assert.equal(hit.verdict, 'idle');
    assert.equal(hit.layer, 3);
    assert.ok(hit.evidence.some((e) => e.includes('乒乓')));

    const six = [];
    for (let i = 0; i < 6; i++) six.push(pingRound(i));
    const miss = idleV2.detectIdleV2({ now: NOW, rounds: six });
    assert.notEqual(miss.verdict, 'idle', '5 个来回不够阈值 6');
});

test('层3-⑤：重复只在同一用户轮内统计（跨用户轮不算）', () => {
    const rounds = [
        obsRound(0, { userTurn: 'u1' }),
        obsRound(1, { userTurn: 'u1' }),
        obsRound(2, { userTurn: 'u2' }),
        obsRound(3, { userTurn: 'u2' }),
    ];
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.notEqual(v.verdict, 'idle', '分成两个用户轮 ⇒ 每个用户轮内只有 2 次，不够阈值');
});

test('层3-⑥：自说自话按「所在用户轮」逐轮核对推进标记（不拿别的用户轮的标记来判）', () => {
    // 第一个用户轮：3 轮都有推进；第二个用户轮：3 轮都没推进
    // ⇒ 自说自话必须在**第二个用户轮**里成立（不能借第一个用户轮的推进标记）
    const rounds = [
        mkRound({ turn: 1, userTurn: 'u1', advance: true }),
        mkRound({ turn: 2, userTurn: 'u1', advance: true }),
        mkRound({ turn: 3, userTurn: 'u1', advance: true }),
        mkRound({ turn: 4, userTurn: 'u2' }),
        mkRound({ turn: 5, userTurn: 'u2' }),
        mkRound({ turn: 6, userTurn: 'u2' }),
    ];
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.verdict, 'idle');
    assert.equal(v.layer, 3);
    assert.ok(v.evidence.some((e) => e.includes('自说自话')));
});

// ── 层4：多窗口 + 迟滞 ───────────────────────────────────────────────────

test('层4-a：长窗 8 轮燃烧率 > 0.6 且短窗仍无推进 ⇒ 判空转（层4）', () => {
    // 8 轮里 6 轮无推进 ⇒ 燃烧率 0.75；最后一轮仍无推进
    const rounds = burnRounds([false, false, true, false, false, true, false, false]);
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.verdict, 'idle');
    assert.equal(v.layer, 4);
    assert.equal(v.burnRate, 0.75);
    assert.equal(v.windows.long.rounds, 8);
    assert.equal(v.windows.long.noAdvance, 6);
    assert.equal(v.windows.short.noAdvance, 1);
    assert.equal(v.confirmed, true);
    assert.equal(v.hasEvidence, true);
});

test('层4-b：燃烧率按「无推进轮占比」算（真实写入信号，不是手填标记）', () => {
    // 3 轮真写了文件（有推进），5 轮什么都没有 ⇒ 燃烧率 5/8 = 0.625
    const rounds = [
        mkRound({ turn: 1 }),
        writeRound(1),
        mkRound({ turn: 3 }),
        writeRound(2),
        mkRound({ turn: 5 }),
        writeRound(3),
        mkRound({ turn: 7 }),
        mkRound({ turn: 8 }),
    ];
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.burnRate, 0.625);
    assert.equal(v.verdict, 'idle');
    assert.equal(v.layer, 4);
});

test('层4-c：短窗（最近 1 轮）有推进 ⇒ 不提示', () => {
    // 5/8 无推进（0.625 > 0.6），但最后一轮有推进
    const rounds = burnRounds([false, false, true, false, false, true, false, true]);
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.burnRate, 0.625);
    assert.equal(v.verdict, 'not-idle');
});

test('层4-d：燃烧率不到阈值 ⇒ 不提示', () => {
    const rounds = burnRounds([false, true, false, true, false, true, false, true]);
    const v = idleV2.detectIdleV2({ now: NOW, rounds });
    assert.equal(v.burnRate, 0.5);
    assert.equal(v.verdict, 'not-idle');
});

test('层4-e：迟滞 —— 燃烧率落在 0.3~0.6 之间时，已经触发过的继续触发', () => {
    // 8 轮里 4 轮无推进 ⇒ 燃烧率 0.5（落在 0.3 与 0.6 之间）；最后一轮仍无推进
    const rounds = burnRounds([false, true, false, true, false, true, true, false]);
    assert.equal(idleV2.detectIdleV2({ now: NOW, rounds }).verdict, 'not-idle', '没触发过时 0.5 不够 0.6');
    const kept = idleV2.detectIdleV2({ now: NOW, rounds, state: { burn: { active: true } } });
    assert.equal(kept.verdict, 'idle', '已经触发过 ⇒ 迟滞保持');
    assert.equal(kept.burnRate, 0.5);
});

test('层4-f：迟滞恢复 —— 燃烧率降到 0.3 以下 ⇒ 解除，不再提示', () => {
    const rounds = burnRounds([false, true, true, true, true, true, true, false]);
    const v = idleV2.detectIdleV2({ now: NOW, rounds, state: { burn: { active: true } } });
    assert.equal(v.burnRate, 0.25);
    assert.equal(v.verdict, 'not-idle');
    assert.equal(v.state.burn.active, false, '恢复后迟滞状态要复位');
});

test('层4-g：提示上限 2 次 + 冷却', () => {
    const verdict = { verdict: 'idle', idle: true, confirmed: true, hasEvidence: true };
    let policy = idleV2.createIdleV2PolicyState();
    const actions = [];
    const reasons = [];
    for (let i = 0; i < 6; i++) {
        const r = idleV2.decideIdleV2Action({ verdict, policy });
        actions.push(r.action);
        reasons.push(r.reason);
        policy = r.state;
    }
    assert.equal(actions.filter((a) => a === 'hint').length, 2, '最多提示 2 次');
    assert.ok(reasons.some((x) => x.includes('冷却')), '两次提示之间要有冷却');
    assert.equal(policy.hintsUsed, 2);
});

test('层4-h：停止四条件 —— 四个同时成立才停，缺一个都不停', () => {
    const ok = { verdict: 'idle', idle: true, confirmed: true, hasEvidence: true };
    const stopped = runPolicy(ok);
    assert.equal(stopped.action, 'stop');
    assert.deepEqual(stopped.conditions, { stopMode: true, hintsUsed: true, confirmed: true, evidence: true });

    const noConfirm = runPolicy({ ...ok, confirmed: false });
    assert.equal(noConfirm.action, 'escalate');
    assert.equal(noConfirm.conditions.confirmed, false);

    const noEvidence = runPolicy({ ...ok, hasEvidence: false });
    assert.equal(noEvidence.action, 'escalate');
    assert.equal(noEvidence.conditions.evidence, false);

    const noStopMode = runPolicy(ok, { stopEnabled: false });
    assert.equal(noStopMode.action, 'escalate');
    assert.equal(noStopMode.conditions.stopMode, false);
});

// ── 总纲 §8.5：明确不再使用的口径 ─────────────────────────────────────────

test('「有挂起待答问题」不参与空转判定', () => {
    const rounds = [writeRound(1), writeRound(2)];
    const plain = idleV2.detectIdleV2({ now: NOW, rounds });
    const withPending = idleV2.detectIdleV2({
        now: NOW,
        rounds,
        pendingQuestions: [{ id: 'q1', status: 'pending' }],
    });
    assert.deepEqual(withPending, plain, '挂起待答问题不能改变判定');
    assert.notEqual(plain.verdict, 'idle');

    const emptyWithPending = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        pendingQuestions: [{ id: 'q1', status: 'pending' }],
    });
    assert.notEqual(emptyWithPending.verdict, 'idle', '光有挂起问题不构成空转');
});

test('「连续 N 轮」不再单独触发（必须过层4 的双窗）', () => {
    // 6 轮连续没有任何推进：老口径的「连续 3 轮无进展」早就会触发，新口径不触发
    const six = [];
    for (let i = 0; i < 6; i++) six.push(mkRound({ turn: i + 1, userInput: true }));
    const v = idleV2.detectIdleV2({ now: NOW, rounds: six });
    assert.notEqual(v.verdict, 'idle', '连续 N 轮本身不构成判据');

    // 同一批轮次凑满 8 轮（长窗）⇒ 双窗生效
    const eight = [];
    for (let i = 0; i < 8; i++) eight.push(mkRound({ turn: i + 1, userInput: true }));
    const v8 = idleV2.detectIdleV2({ now: NOW, rounds: eight });
    assert.equal(v8.verdict, 'idle');
    assert.equal(v8.layer, 4);
});

test('账本有没有新写入不作为判据', () => {
    const rounds = [writeRound(1), writeRound(2)];
    const noLedger = idleV2.detectIdleV2({ now: NOW, rounds, ledgerWrites: 0 });
    const manyLedger = idleV2.detectIdleV2({ now: NOW, rounds, ledgerWrites: 99 });
    assert.deepEqual(manyLedger, noLedger, '账本写入数不能改变判定');
    assert.notEqual(noLedger.verdict, 'idle', '有真实推进就不该判空转');

    // 只写老账本的一轮**不算**推进（§8.5：记账不是产出）
    const adv = idleV2.idleV2WindowAdvance([
        mkCallRound('goal_milestone', { action: 'milestone', what: '记了一笔' }, '已记录'),
    ]);
    assert.equal(adv[0].advance, false);
});

// ── 形状 / 确定性 / 不读盘不调模型 ────────────────────────────────────────

test('等人类拍板不算空转（一次新的提问算「把球交给用户」）—— v5 的 ask 也登记了', () => {
    // 8 轮里每轮都向用户提一个**不同的**问题（除了提问没有别的推进）⇒
    // 旧口径会当成「连续没进展」，新口径里「把球交给用户」是推进 ⇒ 不判空转
    // （总纲 §5.3：待答问题不作判据）。
    const words = ['预算', '工期', '范围', '顺序', '人手', '上线', '回滚', '验收'];
    // ★★★ v5（0.5.0）/ P3-1：**src 缺口已修**（t55）——`IDLE_V2_QUESTION_TOOL_NAMES`
    //   现在含 **`ask`**（v5 的提问工具）+ 宿主的 ask_user_question。
    //   ★★ t59：老名 goal_ask 已从那张表里删掉（它随 8 个老定义下线、不再注册，
    //     留着只会让「这个名字还能用」的错觉继续存在）⇒ 用例的循环跟着收，
    //     钉住的仍是**现在真的会发生的两种提问入口**。
    for (const toolName of ['goal_ask', 'ask_user_question']) {
        const rounds = words.map((w) => mkCallRound(toolName, { question: '需要你拍板：' + w }, '已挂起', { userInput: true }));
        const v = idleV2.detectIdleV2({ now: NOW, rounds });
        assert.notEqual(v.verdict, 'idle', `★ 用 ${toolName} 提问必须算「把球交给用户」（不判空转）`);

        // 关掉这个口径 ⇒ 同样这批轮次会被层4 的双窗判成空转（口径是显式开关，不是暗改）
        const off = idleV2.detectIdleV2({ now: NOW, rounds, options: { questionCallsCountAsProgress: false } });
        assert.equal(off.verdict, 'idle', `★ 关掉开关后 ${toolName} 照样判空转（判定不许被削弱）`);
        assert.equal(off.layer, 4);
    }
});

test('verdict 结构完整（verdict/layer/evidence/reason/burnRate/windows/confirmed/hasEvidence）', () => {
    const v = idleV2.detectIdleV2({ now: NOW, rounds: [] });
    for (const key of ['verdict', 'layer', 'evidence', 'reason', 'burnRate', 'windows', 'confirmed', 'hasEvidence']) {
        assert.ok(Object.prototype.hasOwnProperty.call(v, key), 'verdict 缺少字段：' + key);
    }
    assert.ok(Array.isArray(v.evidence));
    assert.equal(typeof v.reason, 'string');
});

test('同输入两次结果完全一致（纯函数、可复现）', () => {
    const rounds = burnRounds([false, false, true, false, false, true, false, false]);
    const input = { now: NOW, rounds };
    // ★★★ t198：原来写成 `assert.deepEqual(detectIdleV2(input), detectIdleV2(input))` ——
    //   那是**自指断言**（两侧同一个表达式 ⇒ 恒过）。
    //   现在两次**分别**调用、断言两个结果相等 ⇒ 真的在验「同输入同输出」。
    const verdictOnce = idleV2.detectIdleV2(input);
    const verdictTwice = idleV2.detectIdleV2(input);
    assert.deepEqual(verdictOnce, verdictTwice);
    const verdict = idleV2.detectIdleV2(input);
    const a = idleV2.decideIdleV2Action({ verdict, policy: idleV2.createIdleV2PolicyState() });
    const b = idleV2.decideIdleV2Action({ verdict, policy: idleV2.createIdleV2PolicyState() });
    assert.deepEqual(a, b);
});

test('判定内核不读盘、不调模型、不看时钟', () => {
    const src = readFileSync(new URL('../src/idle-v2.js', import.meta.url), 'utf8');
    // ★ 判定内核**一个 import 都不许有**（不读盘、不依赖宿主 ⇒ 也不可能偷偷调模型）。
    assert.ok(!/^\s*import\s/m.test(src), 'idle-v2.js 不该有 import 语句');
    assert.ok(!/require\s*\(/.test(src), 'idle-v2.js 不该有 require');
    const forbidden = [
        'node:fs', 'readFileSync(', 'appendFileSync(', 'mkdirSync(',
        'Date.now', 'new Date(', 'Math.random', 'fetch(', 'http.request', 'llm',
    ];
    for (const token of forbidden) {
        assert.ok(!src.includes(token), 'idle-v2.js 不该出现：' + token);
    }
});
