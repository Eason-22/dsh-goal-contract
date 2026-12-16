/**
 * 四层空转判定（施工总纲 §8）—— 单测。
 *
 * ★ 覆盖：层1 等待态（t28 起**只认 runningSubagents**：无时间窗、无等待预算）、层2 终态、层3 四种重复模式、
 *   层4 双窗+迟滞+提示上限+停止四条件，以及总纲 §8.5 明确**不再使用**的三条口径。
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

test('★★ R10-F2（判别力）：推进标记与层3 的跳过集合**用同一份判定** ⇒ `*_subagent` 那类工具也算派活（有推进）', () => {
    // ★ 病根（t36 复审）：以前「推进标记」（idleV2WindowAdvance）只认派活后缀表 + 宿主那个 `subagent`，
    //   而层3 的跳过集合（idleV2ActionPairs）**多认**了一个 `*_subagent` 后缀
    //   ⇒ 这一类工具**被层3 跳过**（不算重复动作）却**不算推进**
    //   ⇒ 反复调用它反而撞上第三条证据「连续自说自话」⇒ 误判空转（假空转）。
    // ★ 修法：两份判定合到同一处（派活类工具**既算推进、也不进层3 重复证据**）。
    const rounds = [];
    for (let i = 0; i < 4; i += 1) {
        rounds.push(mkCallRound('defer_execute_subagent', { name: 'x' }, '已派活', { turn: i + 1 }));
    }
    const advance = idleV2.idleV2WindowAdvance(rounds);
    assert.equal(advance.length, 4, '★ 四轮');
    for (const one of advance) {
        assert.equal(one.advance, true, '★★ 派活类工具必须算推进（与层3 的跳过集合同一份判定）：' + JSON.stringify(advance));
    }
    const repeat = idleV2.idleV2RepeatEvidence(rounds, advance);
    assert.equal(
        repeat.hits.length,
        0,
        '★★ 不许命中层3 的任何证据（含「连续自说自话」）：' + JSON.stringify(repeat.evidence),
    );
});

test('层1-a（t28 判别力）：刚调过派活类工具、但宿主接口没人 running ⇒ 不算等待（不再拿工具调用记录猜）', () => {
    // ★ 旧逻辑：这一轮（NOW-60s）有 agent_teams_create_task ⇒ 判 waiting。
    //   t28 起等待态只认 runningSubagents（宿主运行态）⇒ 这里没有人 running ⇒ 当轮就回正常判定。
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 60_000,
        calls: [{ name: 'agent_teams_create_task', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds,
        teamCalls: [{ name: 'agent_teams_create_task', at: NOW }],
        runningSubagents: 0,
    });
    assert.notEqual(v.verdict, 'waiting', '★★ 派活工具调用 ≠ 有子代理在跑 ⇒ 不许 waiting');
    assert.notEqual(v.layer, 1, '★★ 不许命中层1（等待态）');
    assert.equal(v.verdict, 'not-idle');
});

test('层1-b（t28）：宿主接口报有子代理 running（runningSubagents > 0）⇒ waiting/layer1，不判空转', () => {
    const v = idleV2.detectIdleV2({ now: NOW, rounds: [], runningSubagents: 1 });
    assert.equal(v.verdict, 'waiting');
    assert.equal(v.layer, 1);
    assert.equal(v.idle, false);
    assert.equal(v.confirmed, false);
    assert.deepEqual(v.evidence, ['还有 1 个子代理正在跑'], '★ 等待时证据只来自宿主运行态');
    assert.ok(v.reason.includes('等待态'));
    assert.ok(!/派活|未终态|分钟|预算/.test(v.reason), '★ 理由里不许再出现派活窗 / 团队任务 / 预算那套说法：' + v.reason);
});

test('层1-b2（t28）：带 state（含旧状态残留的 wait 字段）也不影响 —— runningSubagents > 0 仍 waiting', () => {
    const state = idleV2.createIdleV2State();
    assert.equal(Object.prototype.hasOwnProperty.call(state, 'wait'), false, '★ 等待预算已删：状态里没有 wait 字段');
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        state: { ...state, wait: { rounds: 99, startedAt: NOW - 99 * 60_000 } },
        runningSubagents: 2,
    });
    assert.equal(v.verdict, 'waiting', '★ 只看 runningSubagents；旧 wait 字段被忽略');
    assert.equal(v.layer, 1);
    assert.deepEqual(v.evidence, ['还有 2 个子代理正在跑']);
});

test('层1-c（t28 判别力）：派活调用再近也不算等待；没有人 running 时即使旧 wait 预算"还有余额"也不 waiting', () => {
    const rounds = [mkRound({
        turn: 1,
        at: NOW - 1_000,
        calls: [{ name: 'agent_teams_send_message', args: '{}', callId: 'w1' }],
        results: [],
    })];
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds,
        runningSubagents: 0,
        state: { wait: { rounds: 1, startedAt: NOW } },
    });
    assert.equal(v.verdict, 'not-idle', '★ 没有子代理在跑 ⇒ 不等待（旧规则 + 旧预算一起删掉）');
    assert.notEqual(v.layer, 1);
});

test('层1-d（t28）：团队任务未终态不再算等待（旧来源已删）', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        teamTasks: [{ id: 't1', status: 'in_progress' }],
    });
    assert.notEqual(v.verdict, 'waiting', '★★ 团队任务状态不是等待判据');
    assert.equal(v.verdict, 'not-idle');
});

test('层1-e（t28）：有 running 就一直 waiting，没有时间窗 / 预算上限（连续 100 轮 / 过了一小时也一样）', () => {
    const v = idleV2.detectIdleV2({
        now: NOW + 60 * 60_000,
        rounds: [],
        state: { wait: { rounds: 100, startedAt: NOW - 10 * 60_000 } },
        runningSubagents: 3,
    });
    assert.equal(v.verdict, 'waiting');
    assert.deepEqual(v.evidence, ['还有 3 个子代理正在跑']);
    assert.ok(!/预算|用尽|分钟/.test(v.reason), '★ 不再有预算/时间窗文案：' + v.reason);
});

// ── 层2：终态 ─────────────────────────────────────────────────────────────

test('层2-a：里程碑全终态 + 无自有活 ⇒ terminal（与 idle 明确区分）', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }, { id: 'm2', status: 'completed' }],
        ownTasks: [],
    });
    assert.equal(v.verdict, 'terminal');
    assert.equal(v.layer, 2);
    assert.equal(v.idle, false);
    assert.notEqual(v.verdict, idleV2.IDLE_V2_VERDICT_IDLE);
    assert.ok(!v.reason.includes('空转'), '终态的文案不能写成空转：' + v.reason);
    assert.ok(v.reason.includes('完成'), '终态要说清是完成收尾：' + v.reason);
    assert.ok(!/团队任务/.test(v.reason), '★ 终态理由不再提团队任务（已不是判据）：' + v.reason);
});

test('层2-b：还有未终态的里程碑 ⇒ 不是 terminal', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }, { id: 'm2', done: false }],
        ownTasks: [],
    });
    assert.notEqual(v.verdict, 'terminal');
});

test('层2-c：还有自己能做的活 ⇒ 不是 terminal', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }],
        ownTasks: [{ id: 'x', status: 'pending' }],
    });
    assert.notEqual(v.verdict, 'terminal');
});

test('层2-d（t28 判别力）：传入未终态的团队任务也不影响 —— 里程碑全终态 + 无自有活 ⇒ terminal（不再看团队任务）', () => {
    const v = idleV2.detectIdleV2({
        now: NOW,
        rounds: [],
        milestones: [{ id: 'm1', done: true }],
        ownTasks: [],
        teamTasks: [{ id: 't1', status: 'in_progress' }],
    });
    assert.equal(v.verdict, 'terminal', '★ 团队任务状态不再参与判定（旧逻辑这里会判 waiting）');
    assert.equal(v.idle, false);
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
