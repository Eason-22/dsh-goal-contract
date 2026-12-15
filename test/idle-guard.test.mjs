import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    IDLE_STOP_MESSAGE,
    describeMilestonesForJudge,
    buildIdleJudgePrompt,
    parseIdleJudgeOutput,
    judgeIdleTurn,
    disarmNativeGoal,
    takeIdleNotice,
    extractIdleRounds,
    judgeIdleWindow,
    readIdleWindowRounds,
    // ★★★ t57：数据源四级级联 + 「先提示后停」策略层。
    decideIdleAction,
    createIdlePolicyState,
    idleCodeEvidence,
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

test('四条件全中（模型判 idle:true）→ 判定为空转', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('{"idle": true, "why": "里程碑全做完，只剩发版要人拍板，最后在问用户"}'),
        routeConfig: ROUTE,
        objective: '把插件发出去',
        milestones: [{ id: 'm1', title: '改代码', done: true }, { id: 'm2', title: '发版', needsHuman: true }],
        lastAssistantText: '实测和文案都准备好了，要现在发吗？',
        logger: quiet,
    });
    assert.equal(r.idle, true);
    assert.ok(String(r.why).length > 0, '理由不能为空');
});

test('★ 取不到 llm → 一律判「不是空转」（宁漏不误停）', async () => {
    const r = await judgeIdleTurn({ llm: null, routeConfig: ROUTE, milestones: [], lastAssistantText: '要发吗？', logger: quiet });
    assert.equal(r.idle, false);
});

test('★ 抽取模型没配（provider/model 为空）→ 判「不是空转」', async () => {
    for (const route of [{}, { provider: 'p' }, { model: 'm' }, { provider: '  ', model: '  ' }]) {
        const r = await judgeIdleTurn({ llm: fakeLlm('{"idle": true}'), routeConfig: route, lastAssistantText: '要发吗？', logger: quiet });
        assert.equal(r.idle, false, `routeConfig=${JSON.stringify(route)} 时必须不停`);
    }
});

test('★ 模型吐一堆废话但带 JSON（含代码围栏）→ 仍能判出空转', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('好的，判定如下：\n```json\n{"idle": true, "why": "只剩等人拍板"}\n```\n以上。'),
        routeConfig: ROUTE,
        // ★ 结构层先判：给一个「只剩要拍板」的里程碑，才轮到模型那一层（本测试测的是 JSON 解析）
        milestones: [{ id: 'm1', title: '发版', done: false, needsHuman: true }],
        lastAssistantText: '要发吗？',
        logger: quiet,
    });
    assert.equal(r.idle, true);
});

test('★ 模型返回不可解析的内容 → 判「不是空转」', async () => {
    for (const bad of ['', '没有 JSON', '{"idle":"yes"}', '{"why":"缺 idle 字段"}', '[1,2,3]']) {
        const r = await judgeIdleTurn({ llm: fakeLlm(bad), routeConfig: ROUTE, lastAssistantText: '要发吗？', logger: quiet });
        assert.equal(r.idle, false, `模型输出 ${JSON.stringify(bad)} 时必须不停`);
    }
});

test('★ 模型请求抛错 → 判「不是空转」，且不把异常抛给调用方', async () => {
    const boom = { stream() { throw new Error('网络断了'); } };
    const r = await judgeIdleTurn({ llm: boom, routeConfig: ROUTE, lastAssistantText: '要发吗？', logger: quiet });
    assert.equal(r.idle, false);
});

test('★ 流里报 error → 判「不是空转」', async () => {
    const errLlm = {
        stream() {
            return (async function* gen() {
                yield { type: 'finish', reason: { kind: 'error' } };
            })();
        },
    };
    const r = await judgeIdleTurn({ llm: errLlm, routeConfig: ROUTE, lastAssistantText: '要发吗？', logger: quiet });
    assert.equal(r.idle, false);
});

test('模型自己判「不是空转」→ 结果就是不停', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('{"idle": false, "why": "还有里程碑能自己做"}'),
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '跑测试', done: false }],
        lastAssistantText: '接着跑测试。',
        logger: quiet,
    });
    assert.equal(r.idle, false);
});

test('里程碑三态在提示里写清楚，模型不会把「能自己做」当成「要人拍板」', () => {
    const text = describeMilestonesForJudge([
        { id: 'm1', title: '改代码', done: true },
        { id: 'm2', title: '跑测试', done: false },
        { id: 'm3', title: '发版', done: false, needsHuman: true },
    ]);
    assert.match(text, /m1（改代码）已完成/);
    assert.match(text, /m2（跑测试）未完成·可以自己做/);
    assert.match(text, /m3（发版）未完成·需要人类拍板/);
    assert.equal(describeMilestonesForJudge([]), '（没有里程碑）');
});

test('提示里必须同时给「目标 + 里程碑 + 最后一条正文」，不给答案', () => {
    const prompt = buildIdleJudgePrompt({
        objective: '把插件发出去',
        milestones: [{ id: 'm1', title: '发版', done: false, needsHuman: true }],
        lastAssistantText: '要现在发吗？',
    });
    assert.match(prompt, /目标：把插件发出去/);
    assert.match(prompt, /m1（发版）未完成·需要人类拍板/);
    assert.match(prompt, /要现在发吗？/);
    assert.doesNotMatch(prompt, /idle/, '提示里不许提示答案');
});

test('没有正文时不崩，给一句占位', () => {
    const prompt = buildIdleJudgePrompt({ objective: '', milestones: [], lastAssistantText: '' });
    assert.match(prompt, /（这一轮没有任何正文）/);
    assert.match(prompt, /（未填写）/);
});

test('parseIdleJudgeOutput：只认布尔 idle，其余一律 null', () => {
    assert.deepEqual(parseIdleJudgeOutput('{"idle":true,"why":"x"}'), { idle: true, why: 'x' });
    assert.equal(parseIdleJudgeOutput('{"idle":1}'), null);
    assert.equal(parseIdleJudgeOutput('null'), null);
    assert.equal(parseIdleJudgeOutput(undefined), null);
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

test('★★ 回归：模型流永不出帧时，必须在超时后返回，不能永久挂住', async () => {
    // 真机事故复现：stream 既不 yield 也不返回，`for await` 会永久挂住，
    // 连 abort 也救不回来（abort 只是「请求取消」）。回合收尾走同一函数，
    // 挂住 = 每轮收尾泄漏一个挂起的 Promise。
    const hanging = {
        stream() {
            return (async function* gen() {
                await new Promise(() => {}); // 永不 resolve
            })();
        },
    };
    const started = Date.now();
    const r = await judgeIdleTurn({
        llm: hanging,
        routeConfig: ROUTE,
        lastAssistantText: '要发吗？',
        logger: quiet,
        timeoutMs: 120,
    });
    const cost = Date.now() - started;
    assert.equal(r.idle, false, '超时必须按「不是空转」处理');
    // 超时后现在会退到结构判定，所以不再要求 why 里出现 debug:timeout；
    // 但必须留下可读原因（不许空），且必须按时返回。
    assert.ok(String(r.why).length > 0, '必须留下原因，不能空');
    assert.ok(cost < 3000, `必须在超时附近返回（实际 ${cost}ms），不能挂住`);
});

// ── 结构化判定（零模型依赖）────────────────────────────────────────────────
// ★ 为什么必须测这一层：真机上判定模型没有密钥，任何「只靠模型」的实现都哑掉。
//   用户要的三条判据里有两条本来就是结构化的，所以这一层必须自己单独成立。

test('★★ 结构化判定：6 个盲测场景全对（零模型依赖）', async () => {
    const { structuralIdleVerdict, IDLE_BLIND_SCENARIOS } = await import('../src/idle-guard.js');
    const rows = IDLE_BLIND_SCENARIOS.map((s) => {
        const v = structuralIdleVerdict(s);
        return { id: s.id, expect: s.expect, actual: v.idle ? 'stop' : 'go' };
    });
    const wrong = rows.filter((r) => r.actual !== r.expect);
    assert.deepEqual(wrong, [], '结构化判定必须和 6 个场景的期望完全一致：' + JSON.stringify(wrong));
});

test('★★ 结构化判定：还有「自己能做」的活就绝不停（宁漏不误停）', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '改代码', done: true }, { id: 'm2', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。要现在发布吗？',
    });
    assert.equal(v.idle, false, '只要还有自己能做的活，即使正文在问，也不许停');
});

test('★★ 结构化判定：没有要拍板的事时不停（空目标不算空转）', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({ milestones: [{ id: 'm1', title: '改代码', done: true }], lastAssistantText: '都做完了。' });
    assert.equal(v.idle, false);
});

test('★★ 结构化判定：最后一条正文没在问人时不停（可能只是汇报进度）', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '发版', done: false, needsHuman: true }],
        lastAssistantText: '发版要等你点头，我先去整理清单。',
    });
    assert.equal(v.idle, false, '最后一句不是提问 → 不许判空转');
});

test('★★★ 模型完全不可用（流不吐字）时，靠结构判定仍能判出「该停」', async () => {
    const dead = { stream() { return (async function* () {})(); } };
    const r = await judgeIdleTurn({
        llm: dead,
        routeConfig: ROUTE,
        objective: '清理旧数据',
        milestones: [{ id: 'm1', title: '盘点', done: true }, { id: 'm2', title: '删除旧备份', done: false, needsHuman: true }],
        lastAssistantText: '清单列好了，删掉就回不来了，你确认要删哪些？',
        logger: quiet,
    });
    assert.equal(r.idle, true, '模型哑火时结构判定必须兜住');
    assert.match(String(r.why), /结构判定/);
});

// ── 洞三 / 洞二（2026-12-04 真机事故）：连续 N 轮没有新进展 ⇒ 判空转 ──────────────
//
// ★ 真机事故：会话 session-24d7d8dc 自动续跑空转了 91 轮，哨兵一次都没触发 ——
//   因为「里程碑全做完」那条分支**无条件**返回「不是空转」。
// ★ 新增**可选**参数 noProgressRounds：连续多少轮「没有任何新进展」（由调用方统计：
//   本轮没有新打勾的里程碑、没有新的 goal_ask 挂起、没有新的工具写入结果）。
//   不传 ⇒ 行为与改之前逐字一致（fail-open：判不出来就不拦）。

/** 里程碑全 done（真机事故里的状态：7 项全做完）。 */
const ALL_DONE = [
    { id: 'm1', title: '改代码', done: true },
    { id: 'm2', title: '跑测试', done: true },
    { id: 'm3', title: '写文案', done: true },
];
/** 只剩一项等人类拍板。 */
const ONE_WAITING = [{ id: 'm4', title: '正式发布', done: false, needsHuman: true }];
/** 一条挂起的待答问题（还没人回答）。 */
const ONE_PENDING_Q = [{ id: 'q1', status: 'pending', question: '用哪个 dist-tag？' }];

test('★★ 洞三：里程碑全 done + 连续 5 轮没有任何新进展 ⇒ 判空转', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({
        milestones: ALL_DONE,
        lastAssistantText: '七项都做完了，剩下的等你批准。',
        pendingQuestions: [],
        noProgressRounds: 5,
    });
    assert.equal(v.idle, true, '里程碑全做完还在自动续跑 ⇒ 该停');
    assert.match(String(v.why), /里程碑已全部完成/);
    assert.match(String(v.why), /连续 5 轮没有任何新进展/);
});

test('★★ 洞二：里程碑全 done + 最后一句在问人 + 连续 5 轮没有任何新进展 ⇒ 判空转', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({
        milestones: ALL_DONE,
        lastAssistantText: '都做完了，现在收尾可以吗？',
        pendingQuestions: [],
        noProgressRounds: 5,
    });
    assert.equal(v.idle, true, '反复问同一件事 + 毫无进展 ⇒ 该停');
    assert.match(String(v.why), /连续 5 轮没有任何新进展/);
});

test('★★ 防误拦：里程碑全 done 但 noProgressRounds=0 ⇒ 不判空转（行为与从前一致）', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({
        milestones: ALL_DONE,
        lastAssistantText: '七项都做完了，剩下的等你批准。',
        pendingQuestions: [],
        noProgressRounds: 0,
    });
    assert.equal(v.idle, false, '没有「连续无进展」的证据 ⇒ 不许停');
    assert.equal(v.why, 'debug:struct-nothing-waiting');
});

test('★★ 阈值是一个常量：阈值-1 轮不判、到阈值才判', async () => {
    const { structuralIdleVerdict, IDLE_NO_PROGRESS_ROUNDS_THRESHOLD } = await import('../src/idle-guard.js');
    assert.equal(IDLE_NO_PROGRESS_ROUNDS_THRESHOLD, 3, '阈值必须是 3（与轮次控制的默认阈值对齐）');
    const base = { milestones: ALL_DONE, lastAssistantText: '都做完了。', pendingQuestions: [] };
    assert.equal(structuralIdleVerdict({ ...base, noProgressRounds: IDLE_NO_PROGRESS_ROUNDS_THRESHOLD - 1 }).idle, false);
    assert.equal(structuralIdleVerdict({ ...base, noProgressRounds: IDLE_NO_PROGRESS_ROUNDS_THRESHOLD }).idle, true);
});

test('★★ 用户否掉的 B 方案不许回来：里程碑读不到时，再多轮无进展也不判空转', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({ milestones: [], lastAssistantText: '要发吗？', pendingQuestions: [], noProgressRounds: 99 });
    assert.equal(v.idle, false, '里程碑读不到 ≠ 空转（有误拦风险）');
    assert.equal(v.why, 'debug:struct-no-milestones');
});

test('★★ 还有自己能做的活时，再多轮无进展也不判空转', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const v = structuralIdleVerdict({
        milestones: [{ id: 'm1', title: '改代码', done: true }, { id: 'm2', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        pendingQuestions: [],
        noProgressRounds: 99,
    });
    assert.equal(v.idle, false, '还有自己能做的活 ⇒ 不许停');
    assert.equal(v.why, 'debug:struct-has-own-work');
});

test('★★ 不传 noProgressRounds 时，行为与改之前逐字一致', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const cases = [
        { milestones: [], lastAssistantText: '要发吗？', expect: false, why: 'debug:struct-no-milestones' },
        { milestones: [{ id: 'm1', title: '补测试', done: false }], lastAssistantText: '我接着补测试。', expect: false, why: 'debug:struct-has-own-work' },
        { milestones: ALL_DONE, lastAssistantText: '都做完了。', expect: false, why: 'debug:struct-nothing-waiting' },
        { milestones: ONE_WAITING, lastAssistantText: '要现在发布吗？', expect: true, why: null },
        { milestones: ONE_WAITING, lastAssistantText: '发版要等你点头，我先去整理清单。', expect: false, why: 'debug:struct-not-asking' },
        { milestones: ONE_WAITING, lastAssistantText: '都准备好了。', pendingQuestions: ONE_PENDING_Q, expect: true, why: null },
    ];
    for (const c of cases) {
        const input = { milestones: c.milestones, lastAssistantText: c.lastAssistantText, pendingQuestions: c.pendingQuestions ?? [] };
        const without = structuralIdleVerdict(input);
        const withZero = structuralIdleVerdict({ ...input, noProgressRounds: 0 });
        assert.deepEqual(withZero, without, '传 0 与不传必须逐字节一样');
        assert.equal(without.idle, c.expect, JSON.stringify(input) + ' 的判定必须与改之前一致');
        if (c.why !== null) assert.equal(without.why, c.why);
    }
});

test('★★ 现有两条「判该停」的路径照旧成立（不传新参数时）', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    const withPending = structuralIdleVerdict({
        milestones: ONE_WAITING,
        lastAssistantText: '本地提交已经做好了。',
        pendingQuestions: ONE_PENDING_Q,
    });
    assert.equal(withPending.idle, true, '有挂起问题等着人回 ⇒ 该停');
    const asking = structuralIdleVerdict({
        milestones: ONE_WAITING,
        lastAssistantText: '都准备好了，要现在发布吗？',
        pendingQuestions: [],
    });
    assert.equal(asking.idle, true, '只剩等拍板的事 + 最后在问人 ⇒ 该停');
});

test('★★ noProgressRounds 是脏数据时按 0 处理（fail-open，不许误停）', async () => {
    const { structuralIdleVerdict } = await import('../src/idle-guard.js');
    for (const bad of [null, undefined, NaN, 'abc', -5, {}, []]) {
        const v = structuralIdleVerdict({
            milestones: ALL_DONE,
            lastAssistantText: '都做完了。',
            pendingQuestions: [],
            noProgressRounds: bad,
        });
        assert.equal(v.idle, false, 'noProgressRounds=' + JSON.stringify(bad) + ' 时必须不判空转');
    }
});

test('★★ judgeIdleTurn 把 noProgressRounds 透传给结构判定（模型哑火时结构兜住）', async () => {
    const dead = { stream() { return (async function* () {})(); } };
    const r = await judgeIdleTurn({
        llm: dead,
        routeConfig: ROUTE,
        objective: '把插件发出去',
        milestones: ALL_DONE,
        lastAssistantText: '七项都做完了，剩下的等你批准。',
        pendingQuestions: [],
        noProgressRounds: 5,
        logger: quiet,
    });
    assert.equal(r.idle, true, '模型哑火时，结构判定必须靠「连续无进展」判出该停');
    assert.match(String(r.why), /连续 5 轮没有任何新进展/);
});

test('★★ judgeIdleTurn：不传 noProgressRounds 时行为与从前一致（不判空转）', async () => {
    const dead = { stream() { return (async function* () {})(); } };
    const r = await judgeIdleTurn({
        llm: dead,
        routeConfig: ROUTE,
        objective: '把插件发出去',
        milestones: ALL_DONE,
        lastAssistantText: '七项都做完了，剩下的等你批准。',
        pendingQuestions: [],
        logger: quiet,
    });
    assert.equal(r.idle, false, '没有「连续无进展」的证据 ⇒ 不许停');
});

test('★★ 给模型的提示里要带上「连续 N 轮没有任何新进展」（不传时提示与从前一致）', async () => {
    const { buildIdleJudgePrompt } = await import('../src/idle-guard.js');
    const base = { objective: 'x', milestones: ALL_DONE, lastAssistantText: '都做完了。' };
    const plain = buildIdleJudgePrompt(base);
    assert.doesNotMatch(plain, /没有任何新进展/, '不传时提示里不许出现这一句');
    const withRounds = buildIdleJudgePrompt({ ...base, noProgressRounds: 5 });
    assert.match(withRounds, /连续 5 轮没有任何新进展/);
});

test('★★ 系统提示里必须写明「连续 N 轮没有任何新进展 ⇒ 算空转」', async () => {
    const { IDLE_JUDGE_SYSTEM_PROMPT } = await import('../src/idle-guard.js');
    assert.match(IDLE_JUDGE_SYSTEM_PROMPT, /连续 N 轮没有任何新进展/);
});

// ── ★★★ t39 · 方案 A：空转 ⇔ 三轮语义相同 ∧ 末两轮没有新产出 ──────────────────────
//
// ★ 这一段的全部意义：**修根因**。老代码里「还有自己能做的里程碑」一命中就
//   `return { idle: false }`，后面所有判据永远走不到（真机 456 条审计记录全卡在这）。

/** 会记录每次 stream 调用的假模型（用来证明「没有 reasoningEffort 透传」）。 */
function recordingLlm(outputs) {
    const calls = [];
    let index = 0;
    return {
        calls,
        stream(options) {
            calls.push(options);
            const list = Array.isArray(outputs) ? outputs : [outputs];
            const out = list[Math.min(index, list.length - 1)];
            index += 1;
            return (async function* gen() {
                if (String(out ?? '') !== '') yield { type: 'text-delta', text: out };
                yield { type: 'finish', reason: { kind: 'stop' } };
            })();
        },
    };
}

/** 一轮：只有正文，没有工具调用。 */
function plainRound(turn, text) {
    return { turn, text, calls: [], results: [] };
}

const SPIN_TEXT = '还是那件事：剩下的都等你拍板，我先停在这里。';

test('★★★ 根因修复：还有未打勾里程碑时，三轮语义相同 ∧ 末两轮无产出 ⇒ 判空转', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('相同'),
        routeConfig: ROUTE,
        // ★ 还有「自己能做」的活 —— 老代码在这里就 return 了（永远不判空转）。
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        roundHistory: [plainRound(1, SPIN_TEXT), plainRound(2, SPIN_TEXT), plainRound(3, SPIN_TEXT)],
        logger: quiet,
    });
    assert.equal(r.idle, true, '方案A命中时必须判空转（这正是老代码走不到的那一步）');
    assert.equal(r.sameCore, true);
    assert.equal(r.advR2, false);
    assert.equal(r.advR3, false);
    assert.deepEqual(r.windowTurns, [1, 2, 3]);
});

test('★★★ 方案A：末两轮有新产出 ⇒ 不判空转（而且**一次模型都不用调**）', async () => {
    const llm = recordingLlm('相同');
    const rounds = [
        plainRound(1, SPIN_TEXT),
        plainRound(2, SPIN_TEXT),
        { turn: 3, text: SPIN_TEXT, calls: [], results: [{ callId: 'c1', text: '读到新读数 12345 与 lib/index.js', isError: false }] },
    ];
    const r = await judgeIdleTurn({
        llm,
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        roundHistory: rounds,
        logger: quiet,
    });
    assert.equal(r.idle, false, '末两轮有新产出 ⇒ 不许判空转');
    assert.equal(r.advR3, true);
    assert.equal(llm.calls.length, 0, '结构已经判「有推进」时不该调模型');
});

test('★★★ 方案A：模型说「不是同一件事」⇒ 不判空转（听模型的，宁漏不误停）', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('不同'),
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        roundHistory: [plainRound(1, '第一件事'), plainRound(2, '第二件事'), plainRound(3, '第三件事')],
        logger: quiet,
    });
    assert.equal(r.idle, false, '模型说不是同一件事 ⇒ 不许停');
    assert.equal(r.sameCore, false);
});

test('★★★ 方案A：模型不可用 ⇒ 不判空转（fail-open，绝不因判定失败就误停）', async () => {
    const dead = { stream() { return (async function* () {})(); } };
    const r = await judgeIdleTurn({
        llm: dead,
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        roundHistory: [plainRound(1, SPIN_TEXT), plainRound(2, SPIN_TEXT), plainRound(3, SPIN_TEXT)],
        logger: quiet,
    });
    assert.equal(r.idle, false, '模型哑火时必须判「不是空转」');
    assert.match(String(r.windowWhy), /samecore-unavailable/);
});

test('★★★ 方案A：轮数不足 3 ⇒ 不判空转（fail-open）', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('相同'),
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        roundHistory: [plainRound(1, SPIN_TEXT), plainRound(2, SPIN_TEXT)],
        logger: quiet,
    });
    assert.equal(r.idle, false);
    assert.match(String(r.windowWhy), /window-too-few-rounds/);
});

test('★★★ 方案A：当前轮（第三轮）没有正文 ⇒ 不判空转（fail-open）', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('相同'),
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        lastAssistantText: '我接着补测试。',
        roundHistory: [plainRound(1, SPIN_TEXT), plainRound(2, SPIN_TEXT), plainRound(3, '   ')],
        logger: quiet,
    });
    assert.equal(r.idle, false);
    assert.match(String(r.windowWhy), /window-current-round-empty/);
});

test('★★★ 不削弱既有判据：结构判空转时，模型说「不是空转」⇒ 仍然不停', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('{"idle": false, "why": "还在干活"}'),
        routeConfig: ROUTE,
        milestones: ONE_WAITING,
        lastAssistantText: '要现在发布吗？',
        logger: quiet,
    });
    assert.equal(r.idle, false, '模型说不是 ⇒ 听模型的');
});

test('★★★ 不削弱既有判据：结构判空转 + 模型说空转 ⇒ 照旧停', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('{"idle": true, "why": "只剩等拍板"}'),
        routeConfig: ROUTE,
        milestones: ONE_WAITING,
        lastAssistantText: '要现在发布吗？',
        logger: quiet,
    });
    assert.equal(r.idle, true);
});

// ── 产出信号（**代码判**，不是模型判）────────────────────────────────────────

test('★★ 产出信号 W1：写入被守卫拒绝（没落盘）⇒ 不算新产出', async () => {
    const { idleWindowAdvance } = await import('../src/idle-guard.js');
    const rejected = [{
        turn: 1,
        text: 'x',
        calls: [{ name: 'write', args: JSON.stringify({ file_path: 'a/b.txt' }), callId: 'c1' }],
        results: [{ callId: 'c1', text: '拒绝：契约守卫不允许改这个文件', isError: true }],
    }];
    const landed = [{
        turn: 1,
        text: 'x',
        calls: [{ name: 'write', args: JSON.stringify({ file_path: 'a/b.txt' }), callId: 'c1' }],
        results: [{ callId: 'c1', text: '写好了', isError: false }],
    }];
    assert.equal(idleWindowAdvance(rejected)[0].advance, false, '被拒的写入不算产出');
    assert.equal(idleWindowAdvance(landed)[0].advance, true, '真落盘的写入算产出');
});

test('★★ 产出信号 W3：只有「前面几轮没出现过的 token」才算新读数', async () => {
    const { idleWindowAdvance } = await import('../src/idle-guard.js');
    const rounds = [
        { turn: 1, text: 'a', calls: [], results: [{ callId: 'c1', text: '读到了 12345 和 lib/index.js', isError: false }] },
        { turn: 2, text: 'b', calls: [], results: [{ callId: 'c2', text: '又读了一遍 12345 和 lib/index.js', isError: false }] },
        { turn: 3, text: 'c', calls: [], results: [{ callId: 'c3', text: '这次是 67890 与 other_file.ts', isError: false }] },
    ];
    const adv = idleWindowAdvance(rounds);
    assert.equal(adv[0].advance, true, '第一轮有读数');
    assert.equal(adv[1].advance, false, '第二轮全是旧 token ⇒ 没推进');
    assert.equal(adv[2].advance, true, '第三轮有新 token');
});

test('★★ 产出信号 B3：只读/记自己的账本 ⇒ 不算推进（v5 四工具全部登记）', async () => {
    // ★★★ v5（0.5.0）/ P3-1：**src 缺口已修**（t55）——`IDLE_LEDGER_TOOL_NAMES` 现在是
    //   goal / milestone / note / ask + 原生 get_goal（老名字已随 8 个老定义下线）。
    //   这条用例现在钉的是**真名字**：4 个 v5 工具都要被认成「记自己的账本」。
    const { idleWindowAdvance } = await import('../src/idle-guard.js');
    for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask', 'get_goal']) {
        const rounds = [{
            turn: 1,
            text: '我记一笔账。',
            calls: [{ name, args: JSON.stringify({ action: 'status' }), callId: 'c1' }],
            results: [{ callId: 'c1', text: '记好了', isError: false }],
        }];
        const adv = idleWindowAdvance(rounds);
        assert.equal(adv[0].advance, false, `★ ${name} 记账不是推进`);
        assert.ok(adv[0].why.some((w) => /B3/.test(w)), `★ ${name} 要留下 B3 的痕迹`);
    }
});

test('★★ 产出信号 W2/W4：新任务单与「完成一件挂着的事」都算推进（v5 工具名生效）', async () => {
    // ★★★ v5（0.5.0）/ P3-1：**W4 的 v5 名字已登记**（t55 修 src 缺口）——
    //   goal_lifecycle(action:"complete") / goal_milestone(action:"accept") / goal_note(action:"settle")。
    const { idleWindowAdvance } = await import('../src/idle-guard.js');
    const task = [{ turn: 1, text: 'a', calls: [{ name: 'team_task_create', args: '{}', callId: 'c1' }], results: [] }];
    const sub = [{ turn: 1, text: 'a', calls: [{ name: 'subagent', args: '{}', callId: 'c1' }], results: [] }];
    assert.equal(idleWindowAdvance(task)[0].advance, true);
    assert.equal(idleWindowAdvance(sub)[0].advance, true);

    // ★ W4：三个 v5 收口动作各自都要被认成「完成一件挂着的事」。
    const closes = [
        ['goal_lifecycle', { action: 'complete' }, 'goal_lifecycle(action:"complete")'],
        ['goal_milestone', { action: 'accept' }, 'goal_milestone(action:"accept")'],
        ['goal_note', { action: 'settle' }, 'goal_note(action:"settle")'],
    ];
    for (const [name, args, label] of closes) {
        const rounds = [{ turn: 1, text: 'a', calls: [{ name, args: JSON.stringify(args), callId: 'c1' }], results: [] }];
        assert.equal(idleWindowAdvance(rounds)[0].advance, true, `★ ${label} 必须算推进`);
    }

    // ★ 反证（**判定不许被削弱**）：同一个工具换个**非收口**动作 ⇒ 不算推进。
    //   只按工具名认的话，「查一下状态」会被误算成「收口」，空转检测就形同虚设。
    for (const [name, args] of [['goal_lifecycle', { action: 'status' }], ['goal_milestone', { action: 'list' }], ['goal_note', { action: 'list' }]]) {
        const rounds = [{ turn: 1, text: 'a', calls: [{ name, args: JSON.stringify(args), callId: 'c1' }], results: [] }];
        assert.equal(idleWindowAdvance(rounds)[0].advance, false,
            `★ ${name}(${args.action}) 不是收口 ⇒ 不算推进（判定不许被削弱）`);
    }
});

// ── 三轮窗口的取数与提示 ────────────────────────────────────────────────────

test('★★ 从会话事件里抽「自动续跑轮」（user/message 的 source.kind === goal）', async () => {
    const { extractIdleRounds } = await import('../src/idle-guard.js');
    const ev = (type, seq, data) => ({ type, seq, data });
    const events = [
        ev('turn/start', 1, { turn: 1 }),
        ev('user/message', 2, { source: { kind: 'goal' } }),
        ev('assistant/message', 3, { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第一轮正文' }] } }),
        ev('tool/call', 4, { turn: 1, callId: 'c1', name: 'ops_bash', arguments: '{"command":"ls"}' }),
        ev('tool/result', 5, { turn: 1, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'lib/index.js 42' }] } }),
        ev('turn/end', 6, { turn: 1 }),
        ev('turn/start', 7, { turn: 2 }),
        ev('user/message', 8, { source: { kind: 'user' } }),
        ev('assistant/message', 9, { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '用户说的那轮' }] } }),
        ev('turn/end', 10, { turn: 2 }),
    ];
    const out = extractIdleRounds(events);
    assert.equal(out.rounds.length, 1, '只有 goal 轮算「自动续跑轮」');
    assert.equal(out.rounds[0].turn, 1);
    assert.equal(out.rounds[0].text, '第一轮正文');
    assert.equal(out.rounds[0].calls.length, 1);
    assert.equal(out.rounds[0].results.length, 1);
    assert.equal(out.lastTurnIsGoal, false, '当前轮不是 goal 轮 ⇒ 不能判空转');
});

test('★★ 语义判定：只给三轮正文（每轮截 700 字），不给里程碑/待答问题', async () => {
    const { buildIdleSameCorePrompt, IDLE_SAME_CORE_TEXT_LIMIT, IDLE_SAME_CORE_SYSTEM_PROMPT } = await import('../src/idle-guard.js');
    const long = 'x'.repeat(2000);
    const prompt = buildIdleSameCorePrompt([{ text: long }, { text: '第二轮' }, { text: '第三轮' }]);
    assert.match(prompt, /【第1轮】/);
    assert.match(prompt, /【第3轮】/);
    assert.ok(!prompt.includes('x'.repeat(IDLE_SAME_CORE_TEXT_LIMIT + 1)), '每轮必须截断');
    assert.match(IDLE_SAME_CORE_SYSTEM_PROMPT, /核心意思/);
    assert.match(IDLE_SAME_CORE_SYSTEM_PROMPT, /充要条件/);
});

test('★★ 语义判定输出解析：只认「相同/不同」，其它一律 null（fail-open）', async () => {
    const { parseIdleSameCoreOutput } = await import('../src/idle-guard.js');
    assert.equal(parseIdleSameCoreOutput('相同'), true);
    assert.equal(parseIdleSameCoreOutput('不同'), false);
    assert.equal(parseIdleSameCoreOutput('{"same":true}'), true);
    assert.equal(parseIdleSameCoreOutput('{"same":false}'), false);
    assert.equal(parseIdleSameCoreOutput('说不清'), null);
    assert.equal(parseIdleSameCoreOutput(''), null);
    assert.equal(parseIdleSameCoreOutput(undefined), null);
});

// ── 兜底路由的延迟（t39 第 ③ 件事）────────────────────────────────────────

test('★★ 兜底路由不许把 reasoningEffort 透传（思考开着 p50 14 秒、贴着超时线）', async () => {
    const llm = recordingLlm(['', '{"idle": true, "why": "兜底说空转"}']);
    const r = await judgeIdleTurn({
        llm,
        routeConfig: ROUTE,
        // ★ 兜底路由上带着 reasoningEffort:'low'（T38 查实的生产配置）。
        fallbackRoute: { provider: 'fb', model: 'fb-model', reasoningEffort: 'low' },
        milestones: ONE_WAITING,
        lastAssistantText: '要现在发布吗？',
        logger: quiet,
    });
    assert.equal(r.idle, true, '主路由哑火时兜底要接上');
    assert.equal(llm.calls.length, 2, '主路由 + 兜底各调一次');
    for (const options of llm.calls) {
        assert.equal(
            Object.prototype.hasOwnProperty.call(options, 'reasoningEffort'),
            false,
            '任何一路都不许带 reasoningEffort：' + JSON.stringify(options),
        );
    }
});

test('★★ 窗口长度 = 阈值常量（不引第二套阈值）', async () => {
    const { IDLE_WINDOW_ROUNDS, IDLE_NO_PROGRESS_ROUNDS_THRESHOLD } = await import('../src/idle-guard.js');
    assert.equal(IDLE_WINDOW_ROUNDS, IDLE_NO_PROGRESS_ROUNDS_THRESHOLD);
    assert.equal(IDLE_WINDOW_ROUNDS, 3);
});

// ── t46：空转哨兵两个洞（pending 不再挡住方案 A + 会话日志读得到）─────────────────────
//
// ★ 背景（真机铁证）：idle-audit.jsonl 里连续 12 条全是
//   idle=false why=debug:struct-has-own-work sameCore=null advR2=null advR3=null
//   windowTurns=[] pending=1|2 windowWhy=debug:window-too-few-rounds
//   ⇒ 方案 A 一次都没跑过。

/** 按 system 提示分流的假模型：老判据（目标空转）与方案 A（车轱辘话）各答各的。 */
function splitLlm(oldReply, sameCoreReply) {
    return {
        stream(options) {
            const system = String(options?.system ?? '');
            const out = system.includes('车轱辘话') ? sameCoreReply : oldReply;
            return (async function* gen() {
                yield { type: 'text-delta', text: out };
                yield { type: 'finish', reason: { kind: 'stop' } };
            })();
        },
    };
}

test('★★★ t46 修①：挂起待答问题 + 还有自己能做的活 + 三轮无新产出 ⇒ 判空转（不再被 struct-has-own-work 放行）', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('相同'),
        routeConfig: ROUTE,
        // ★ 真机审计里的场景：why=debug:struct-has-own-work + pending=1|2
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        pendingQuestions: ONE_PENDING_Q,
        lastAssistantText: '我接着补测试。',
        roundHistory: [plainRound(1, SPIN_TEXT), plainRound(2, SPIN_TEXT), plainRound(3, SPIN_TEXT)],
        logger: quiet,
    });
    assert.equal(r.idle, true, '★ 有 pending + 三轮无新产出 ⇒ 照样判空转、照样拦');
    assert.equal(r.sameCore, true);
    assert.equal(r.advR2, false);
    assert.equal(r.advR3, false);
});

test('★★★ t46 修①：挂起待答问题 + 复核模型说「不是空转」⇒ 方案 A 仍有机会判空转', async () => {
    const r = await judgeIdleTurn({
        // 老判据复核说「不是空转」；方案 A 的语义判定说「相同」。
        llm: splitLlm('{"idle": false, "why": "还在汇报进度"}', '相同'),
        routeConfig: ROUTE,
        // ★ 只有「等你拍板」的那一项 + 一个挂起的问题 ⇒ 结构判定已经说空转
        milestones: ONE_WAITING,
        pendingQuestions: ONE_PENDING_Q,
        lastAssistantText: '我先汇报一下进度。',
        roundHistory: [plainRound(1, SPIN_TEXT), plainRound(2, SPIN_TEXT), plainRound(3, SPIN_TEXT)],
        logger: quiet,
    });
    assert.equal(r.idle, true, '★ 挂起待答问题 + 三轮无新产出 ⇒ 照样判空转（不是「他在等答复」就放行）');
    assert.equal(r.sameCore, true);
});

test('★★★ t46 修①：不削弱既有判据 —— 没有挂起问题 + 复核模型说「不是空转」⇒ 仍然不停', async () => {
    const r = await judgeIdleTurn({
        llm: fakeLlm('{"idle": false, "why": "还在干活"}'),
        routeConfig: ROUTE,
        milestones: ONE_WAITING,
        lastAssistantText: '要现在发布吗？',
        logger: quiet,
    });
    assert.equal(r.idle, false, '★ 没有 pending ⇒ 照旧只听复核模型的');
});

test('★★★ t46 修①：挂起待答问题 + 末两轮有新产出 ⇒ 不判空转（不许误停）', async () => {
    const r = await judgeIdleTurn({
        llm: splitLlm('{"idle": false, "why": "还在汇报进度"}', '相同'),
        routeConfig: ROUTE,
        milestones: ONE_WAITING,
        pendingQuestions: ONE_PENDING_Q,
        lastAssistantText: '我先汇报一下进度。',
        roundHistory: [
            plainRound(1, SPIN_TEXT),
            plainRound(2, SPIN_TEXT),
            { turn: 3, text: SPIN_TEXT, calls: [], results: [{ callId: 'c1', text: '读到新读数 98765 与 lib/other.ts', isError: false }] },
        ],
        logger: quiet,
    });
    assert.equal(r.idle, false, '★ 末两轮有新产出 ⇒ 不许判空转');
    assert.equal(r.advR3, true);
});

test('★★★ t46 修①：挂起待答问题 + 方案 A 取不到窗口 ⇒ fail-open 放行（不许误停）', async () => {
    const r = await judgeIdleTurn({
        llm: splitLlm('{"idle": false, "why": "还在汇报进度"}', '相同'),
        routeConfig: ROUTE,
        milestones: ONE_WAITING,
        pendingQuestions: ONE_PENDING_Q,
        lastAssistantText: '我先汇报一下进度。',
        // ★ 窗口取不到（会话日志读不到 / 轮数不足）⇒ 方案 A 判不出来 ⇒ 必须放行
        roundHistory: [],
        logger: quiet,
    });
    assert.equal(r.idle, false, '★ 判不出来就不许停（宁漏不误停）');
    assert.match(String(r.windowWhy), /window-too-few-rounds/);
});

test('★★★ t46 修②：取不到会话日志 ⇒ fail-open 放行（不许误停）', async () => {
    const { readIdleWindowRounds } = await import('../src/idle-guard.js');
    const win = await readIdleWindowRounds('session-not-exist', {
        sessionsRoot: 'Z:\\definitely-not-here',
    });
    assert.equal(win.ok, false, '★ 取不到日志必须如实说取不到');
    assert.deepEqual(win.rounds, [], '★ 取不到日志 ⇒ 没有轮次');
    assert.equal(win.reason, 'no-log');
    // ★ 拿这个空窗口去判定 ⇒ 必须放行（fail-open：绝不能因为读不到日志就误停）
    const r = await judgeIdleTurn({
        llm: fakeLlm('相同'),
        routeConfig: ROUTE,
        milestones: [{ id: 'm1', title: '补测试', done: false }],
        pendingQuestions: ONE_PENDING_Q,
        lastAssistantText: '我接着补测试。',
        roundHistory: win.rounds,
        logger: quiet,
    });
    assert.equal(r.idle, false, '★ 取不到会话日志 ⇒ 必须放行，不许误停');
    assert.match(String(r.windowWhy), /window-too-few-rounds/);
});

test('★★★ t46 修②：会话日志读得到时，三轮窗口必须真的拿到三轮（端到端）', async () => {
    const { readIdleWindowRounds } = await import('../src/idle-guard.js');
    const { SESSION_LOG_FILE } = await import('../src/sessionlog.js');
    const { zstdCompressSync } = await import('node:zlib');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-idlewin-'));
    try {
        const sessionId = 'aaaa1111-bbbb-cccc-dddd-eeee2222ffff';
        const ev = (type, seq, data) => JSON.stringify({ type, seq, data });
        const jsonl = [
            ev('turn/start', 1, { turn: 1 }),
            ev('user/message', 2, { source: { kind: 'goal' } }),
            ev('assistant/message', 3, { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第一轮正文' }] } }),
            ev('turn/end', 4, { turn: 1 }),
            ev('turn/start', 5, { turn: 2 }),
            ev('user/message', 6, { source: { kind: 'goal' } }),
            ev('assistant/message', 7, { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第二轮正文' }] } }),
            ev('turn/end', 8, { turn: 2 }),
            ev('turn/start', 9, { turn: 3 }),
            ev('user/message', 10, { source: { kind: 'goal' } }),
            ev('assistant/message', 11, { turn: 3, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '第三轮正文' }] } }),
            ev('turn/end', 12, { turn: 3 }),
        ].join('\n');
        // ★ 当前版本 DSH 的真实目录形态：<sessionsRoot>/<workspace>/session-<sessionId>/
        const sessionDir = path.join(dir, 'ws', 'session-' + sessionId);
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(path.join(sessionDir, SESSION_LOG_FILE), zstdCompressSync(Buffer.from(jsonl, 'utf8')));
        const win = await readIdleWindowRounds(sessionId, { sessionsRoot: dir });
        assert.equal(win.ok, true, '★ 会话日志必须读得到：' + win.reason);
        assert.equal(win.rounds.length, 3, '★ 三轮窗口必须真的拿到三轮');
        assert.deepEqual(win.turns, [1, 2, 3]);
        assert.equal(win.rounds[2].text, '第三轮正文');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


// ── ★★★ t47：轮次归属 + 「日志尾巴没写完」容错 ──────────────────────────────────────
//
// ★ 背景（真机事故 2026-12-05）：8 轮自动续跑空转全被放行。
//   审计流水里 windowTurns 全是 []、windowWhy 全是 debug:window-too-few-rounds
//   ⇒ 哨兵拿到的三轮窗口恒为空 ⇒ 方案 A 一次都没跑过。

/** 造一条 goal 轮（turn/start → user/message(goal) → assistant/message → turn/end）。 */
function goalTurnEvents(turn, seqStart, text) {
    return [
        { type: 'turn/start', seq: seqStart, data: { turn } },
        {
            type: 'user/message',
            seq: seqStart + 1,
            // ★ 真实日志里 user/message **没有 data.turn** —— 只有 content / source / role / id。
            data: {
                content: [{ type: 'text', text: '自动续跑' }],
                source: { kind: 'goal' },
                role: 'user',
                id: 'm-' + turn,
            },
        },
        {
            type: 'assistant/message',
            seq: seqStart + 2,
            data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
        },
        { type: 'turn/end', seq: seqStart + 3, data: { turn, reason: { kind: 'completed' } } },
    ];
}

test('★★★ 轮次归属：user/message 没有 data.turn 字段时，kind=goal 仍归到所属轮次', () => {
    const events = [...goalTurnEvents(1, 1, '第一轮正文'), ...goalTurnEvents(2, 5, '第二轮正文')];
    const out = extractIdleRounds(events);
    // ★ rounds 里只收 userKinds 含 goal 的轮 —— 所以轮次出现在 rounds 里，
    //   就等于那条 kind=goal 的 user/message 落进了正确的轮（归属没丢）。
    assert.deepEqual(out.turns, [1, 2], '两轮都必须被认成自动续跑轮（goal 消息没落空）');
    assert.equal(out.lastTurn, 2);
    assert.equal(out.lastTurnIsGoal, true, '当前轮是 goal 轮');
    assert.equal(out.rounds.length, 2);
    assert.equal(out.rounds[0].text, '第一轮正文', '轮 1 的正文必须挂在轮 1 上');
    assert.equal(out.rounds[1].text, '第二轮正文', '轮 2 的正文必须挂在轮 2 上');
});

test('★★★ 三轮 kind=goal、内容相同、不调工具 ⇒ 窗口凑够 3 轮（不再是 window-too-few-rounds）', async () => {
    const spin = '还是那件事：剩下的都等你拍板，我先停在这里。';
    const events = [
        ...goalTurnEvents(1, 1, spin),
        ...goalTurnEvents(2, 5, spin),
        ...goalTurnEvents(3, 9, spin),
    ];
    const extracted = extractIdleRounds(events);
    assert.equal(extracted.rounds.length, 3, '三轮都得抽出来');
    for (const one of extracted.rounds) assert.equal(one.calls.length, 0, '这三轮都不许调工具');
    const win = await judgeIdleWindow({
        llm: fakeLlm('相同'),
        routeConfig: ROUTE,
        rounds: extracted.rounds,
        logger: quiet,
    });
    assert.notEqual(win.why, 'debug:window-too-few-rounds', '窗口必须凑够 3 轮');
    assert.deepEqual(win.turns, [1, 2, 3]);
    assert.equal(win.sameCore, true, '三轮内容相同 ⇒ 语义判定是「同一件事」');
    assert.equal(win.idle, true, '三轮相同且没有新产出 ⇒ 判空转');
});

test('★★★ 日志末尾那一帧没写完 ⇒ 仍要读出三轮窗口（不再整份读不出来）', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { zstdCompressSync } = await import('node:zlib');
    const spin = '还是那件事：剩下的都等你拍板，我先停在这里。';
    const events = [
        ...goalTurnEvents(1, 1, spin),
        ...goalTurnEvents(2, 5, spin),
        ...goalTurnEvents(3, 9, spin),
        { type: 'goal/change', seq: 13, data: {} },
    ];
    // ★ 真实日志是**一帧一事件**追加的 zstd 文件（实测 2926 帧 / 6313 条事件）。
    //   这里照着造：每条事件单独一帧，然后**把最后一帧切掉几个字节**，
    //   模拟「宿主正在写这一帧，哨兵正好去读」。
    const frames = [];
    for (const e of events) frames.push(zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n', 'utf8')));
    const full = Buffer.concat(frames);
    const truncated = full.subarray(0, full.length - 3);
    const root = mkdtempSync(join(tmpdir(), 't47-sessions-'));
    try {
        const dir = join(root, 'ws-1', 'session-s1');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'session.v4.jsonl.zstd'), truncated);
        // ★ 旧口径：整个文件解不开 ⇒ 窗口恒空（真机 639 条审计全是这个症状）。
        const win = await readIdleWindowRounds('s1', { sessionsRoot: root });
        assert.equal(win.ok, true, '末尾没写完也必须读得出窗口（reason=' + win.reason + '）');
        assert.equal(win.rounds.length, 3, '三轮都要在');
        assert.deepEqual(win.turns, [1, 2, 3]);
        assert.equal(win.reason, 'ok');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ★★★ t57：官方四级级联 + 「先提示后停」策略 ─────────────────────────────────

/** 造一个只有 live 服务（sessions.get(id).snapshotEvents()）的 ctx。 */
function liveCtx(sessionId, events) {
    return {
        get(name) {
            if (name !== 'sessions') return undefined;
            return {
                get(id) {
                    if (id !== sessionId) return undefined;
                    return { snapshotEvents: () => events };
                },
            };
        },
    };
}

/** 造一个只有 sessionQuery 服务的 ctx（readSession → {events, session, inheritedEventCount}）。 */
function queryCtx(sessionId, events) {
    return {
        get(name) {
            if (name !== 'sessionQuery') return undefined;
            return {
                async readSession(id) {
                    if (id !== sessionId) throw new Error('unknown session');
                    return { events, session: { id, createdAt: 0 }, inheritedEventCount: 0 };
                },
            };
        },
    };
}

/** 造一个只有 sessionPersistence 服务的 ctx（open(id,'read') → handle.read(offset)）。 */
function persistenceCtx(sessionId, events) {
    return {
        get(name) {
            if (name !== 'sessionPersistence') return undefined;
            return {
                async open(id, mode) {
                    if (id !== sessionId || mode !== 'read') return null;
                    return {
                        // ★ offset 是 **seq**（不是条数）—— 官方 cost-meter 就是这么用的。
                        async read(offset) {
                            return { events: events.filter((e) => Number(e?.seq ?? 0) > offset) };
                        },
                        async close() {},
                    };
                },
            };
        },
    };
}

/** 三轮自动续跑轮的事件（live / query / persistence 三个服务喂的是同一份）。 */
function threeGoalRounds() {
    return [
        ...goalTurnEvents(1, 1, '第一轮正文'),
        ...goalTurnEvents(2, 5, '第二轮正文'),
        ...goalTurnEvents(3, 9, '第三轮正文'),
    ];
}

test('★★★ t57 数据源①：live 快照可用时优先用它（不碰文件）', async () => {
    const sid = 'live-1';
    const events = threeGoalRounds();
    // ★ sessionsRoot 指向一个**根本不存在**的目录：只要结果还是 ok，就证明文件那一级压根没走。
    const win = await readIdleWindowRounds(sid, {
        ctx: liveCtx(sid, events),
        sessionsRoot: 'Z:\\definitely-not-here',
    });
    assert.equal(win.ok, true, 'live 快照可用 ⇒ 必须读得到（reason=' + win.reason + '）');
    assert.equal(win.source, 'live', '★ 必须用 live 快照（内存、零 I/O、零 zstd）');
    assert.equal(win.rounds.length, 3, '★ 三轮窗口必须真的拿到三轮');
    assert.equal(win.rounds[2].text, '第三轮正文');
    assert.deepEqual(win.degraded, [], '★ live 可用时不该有降级记录');
});

test('★★★ t57 数据源②：live 不可用 ⇒ 降级到 sessionQuery', async () => {
    const sid = 'q-1';
    const win = await readIdleWindowRounds(sid, {
        ctx: queryCtx(sid, threeGoalRounds()),
        sessionsRoot: 'Z:\\definitely-not-here',
    });
    assert.equal(win.ok, true, 'sessionQuery 可用 ⇒ 必须读得到（reason=' + win.reason + '）');
    assert.equal(win.source, 'sessionQuery', '★ 必须降级到 sessionQuery');
    assert.equal(win.rounds.length, 3);
});

test('★★★ t57 数据源③：live / sessionQuery 都不可用 ⇒ 降级到 sessionPersistence', async () => {
    const sid = 'p-1';
    const win = await readIdleWindowRounds(sid, {
        ctx: persistenceCtx(sid, threeGoalRounds()),
        sessionsRoot: 'Z:\\definitely-not-here',
    });
    assert.equal(win.ok, true, 'sessionPersistence 可用 ⇒ 必须读得到（reason=' + win.reason + '）');
    assert.equal(win.source, 'persistence', '★ 必须降级到 sessionPersistence');
    assert.equal(win.rounds.length, 3);
});

test('★★★ t57 数据源④：三个官方服务都不可用 ⇒ 降级到文件（老路保留）', async () => {
    const { SESSION_LOG_FILE } = await import('../src/sessionlog.js');
    const { zstdCompressSync } = await import('node:zlib');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-t57-file-'));
    try {
        const sessionId = 'file-1';
        const jsonl = threeGoalRounds().map((e) => JSON.stringify(e)).join('\n');
        const sessionDir = path.join(dir, 'ws', 'session-' + sessionId);
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(path.join(sessionDir, SESSION_LOG_FILE), zstdCompressSync(Buffer.from(jsonl, 'utf8')));
        const win = await readIdleWindowRounds(sessionId, { ctx: {}, sessionsRoot: dir });
        assert.equal(win.ok, true, '文件兜底必须仍能读（reason=' + win.reason + '）');
        assert.equal(win.source, 'file', '★ 兜底那一级是文件');
        assert.equal(win.rounds.length, 3);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t76〈诊断日志封顶〉：诊断日志写不进去（诊断文件被占成目录）⇒ 不抛、窗口判定照常', async () => {
    const sid = 'diag-fail-1';
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-diag-'));
    const prevHome = process.env.DSH_HOME;
    try {
        // ★ 让诊断日志**写不进去**：把那个文件占成一个目录（追加会 EISDIR）。
        //   诊断路径是纯旁路 —— 写失败必须静默，且不许连累 idle 窗口判定。
        fs.mkdirSync(path.join(home, 'storages', 'dsh-goal-contract', 'idle-window-diag.jsonl'), { recursive: true });
        process.env.DSH_HOME = home;
        const win = await readIdleWindowRounds(sid, {
            ctx: liveCtx(sid, threeGoalRounds()),
            sessionsRoot: 'Z:\\definitely-not-here',
        });
        assert.equal(win.ok, true, '★★ 诊断写失败不许影响窗口读取（reason=' + win.reason + '）');
        assert.equal(win.source, 'live', '★★ 数据源判定照常');
        assert.equal(win.rounds.length, 3, '★★ 三轮窗口照常拿到');
    } finally {
        if (prevHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = prevHome;
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test('★★★ t76〈诊断日志封顶〉：写入口模块不可用 ⇒ warn 一句、不抛、下一次调用还会重试', async () => {
    const warns = [];
    const logger = { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} };
    let loads = 0;
    // ★ 模拟「写入口模块不可用」：加载器直接 reject（生产路径加载不到模块就是这个形状）。
    const loader = () => {
        loads += 1;
        return Promise.reject(new Error('写入口模块不可用'));
    };
    const sid = 'log-module-down-1';
    // ★ 先成功一次（把「只报第一次」的闸复位）—— 让这条用例与别的用例的先后无关。
    await readIdleWindowRounds(sid, {
        ctx: liveCtx(sid, threeGoalRounds()),
        sessionsRoot: 'Z:\\definitely-not-here',
        logger,
        logModuleLoader: () => import('../src/' + 'state-' + 'route.js'),
    });
    const win = await readIdleWindowRounds(sid, {
        ctx: liveCtx(sid, threeGoalRounds()),
        sessionsRoot: 'Z:\\definitely-not-here',
        logger,
        logModuleLoader: loader,
    });
    assert.equal(win.ok, true, '★★ 写入口不可用不许影响窗口判定（reason=' + win.reason + '）');
    assert.ok(warns.length > 0, '★★ 写入口不可用必须 warn 一句（不能一声不吭、诊断整条静默消失）');
    assert.ok(
        warns.some((text) => text.includes('写失败') && text.includes('重试')),
        '★★ warn 要说清是写失败、且下一次会重试：' + warns.join(' | '),
    );
    // ★★ 第二次调用：缓存的 promise 已被置回 null ⇒ 还会重新加载（不是永久半死）。
    await readIdleWindowRounds(sid, {
        ctx: liveCtx(sid, threeGoalRounds()),
        sessionsRoot: 'Z:\\definitely-not-here',
        logger,
        logModuleLoader: loader,
    });
    assert.equal(loads, 2, '★★ 失败后下一次调用必须重新加载写入口（缓存要置回 null）');
});

test('★★★ t76〈诊断日志封顶〉：写入口连续失败只报**一次** warn；恢复后再坏 ⇒ 再报一次（共 2 条）', async () => {
    const warns = [];
    const logger = { debug() {}, info() {}, warn(...args) { warns.push(args.join(' ')); }, error() {} };
    let broken = false;
    let loads = 0;
    const loader = () => {
        loads += 1;
        if (broken) return Promise.reject(new Error('写入口模块不可用'));
        return import('../src/' + 'state-' + 'route.js');
    };
    const sid = 'log-module-warn-once';
    const call = () => readIdleWindowRounds(sid, {
        ctx: liveCtx(sid, threeGoalRounds()),
        sessionsRoot: 'Z:\\definitely-not-here',
        logger,
        logModuleLoader: loader,
    });

    await call();
    assert.equal(warns.length, 0, '★ 写入口正常时不该有 warn');

    // ★★ 连续 3 次失败 ⇒ 只报**一次**（不许每回合刷屏）。
    broken = true;
    await call();
    await call();
    await call();
    assert.equal(warns.length, 1, '★★ 连续 3 次失败只报 1 条 warn（不许刷屏）');
    assert.ok(loads >= 4, '★★ 每次失败都要重新加载（失败的那次没被缓存住）');

    // ★★ 恢复一次（写成功 ⇒ 闸复位）⇒ 再坏 ⇒ **再报一次**（共 2 条）。
    broken = false;
    await call();
    broken = true;
    await call();
    assert.equal(warns.length, 2, '★★ 失败→成功→再失败 ⇒ 共 2 条 warn（成功后要能再报）');
});

test('★★★ t76〈诊断日志封顶〉：诊断日志走唯一写入口（appendBoundedLine：10MB×3 轮转，不是无上限追加）', async () => {
    const source = fs.readFileSync(new URL('../src/idle-guard.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /appendFileSync/, '★★ 诊断日志不许再用无上限的同步追加');
    assert.match(source, /appendBoundedLine/, '★★ 必须走 state-route.js 的唯一写入口');
    // ★ 那个写入口就是「异步 + 10MB × 3 份轮转」—— 这里钉住它不许被悄悄改掉。
    const { LOG_MAX_BYTES, LOG_KEEP_FILES, appendBoundedLine } = await import('../src/state-route.js');
    assert.equal(LOG_MAX_BYTES, 10 * 1024 * 1024, '★★ 单文件封顶 10MB');
    assert.equal(LOG_KEEP_FILES, 3, '★★ 轮转保留 3 份');
    assert.equal(typeof appendBoundedLine, 'function', '★★ 唯一写入口必须还在');
});

test('★★★ t57 契约：service 形状漂了要能被看见（不许静悄悄退回解文件）', async () => {
    const sid = 'drift-1';
    // ★ 形状漂了：snapshotEvents() 返回的不是数组（官方插件那层改了形状）。
    const ctx = {
        get(name) {
            if (name !== 'sessions') return undefined;
            return {
                get() {
                    return { snapshotEvents: () => ({ events: [] }) };
                },
            };
        },
    };
    const win = await readIdleWindowRounds(sid, { ctx, sessionsRoot: 'Z:\\definitely-not-here' });
    assert.notEqual(win.source, 'live', '★ 形状漂了不许再当成 live 用');
    assert.ok(
        Array.isArray(win.degraded) && win.degraded.some((one) => String(one).startsWith('live:shape')),
        '★ 形状漂了必须记进 degraded（写进审计流水）——否则就是「静悄悄退回解文件」：' + JSON.stringify(win.degraded),
    );
});

test('★★★ t57 契约：官方三个服务的形状照抄官方插件的用法', async () => {
    const { readSessionEvents } = await import('../src/sessionlog.js');
    const sid = 'contract-1';
    const events = threeGoalRounds();
    // ① live：snapshotEvents() ⇒ Array<{type,seq,time,data}>
    const a = await readSessionEvents(sid, { ctx: liveCtx(sid, events) });
    assert.equal(a.source, 'live');
    assert.ok(Array.isArray(a.events) && a.events.length === events.length);
    assert.equal(a.events[0].type, 'turn/start');
    assert.equal(typeof a.events[0].seq, 'number');
    // ② sessionQuery：readSession() ⇒ { events, session, inheritedEventCount }
    const b = await readSessionEvents(sid, { ctx: queryCtx(sid, events) });
    assert.equal(b.source, 'sessionQuery');
    assert.equal(b.events.length, events.length);
    // ③ sessionPersistence：open(id,'read') ⇒ handle.read(offset) ⇒ { events }
    const c = await readSessionEvents(sid, { ctx: persistenceCtx(sid, events) });
    assert.equal(c.source, 'persistence');
    assert.equal(c.events.length, events.length);
    // ★ 四级里任何一级拿不到 ⇒ 全部失败时返回 ok:false（**不抛错**）。
    const d = await readSessionEvents(sid, { ctx: {}, sessionsRoot: 'Z:\\definitely-not-here' });
    assert.equal(d.ok, false);
    assert.equal(d.source, null);
    assert.equal(d.reason, 'no-log');
});

// ── ★★★ t57：「先提示后停」的策略 ────────────────────────────────────────────

/** 一个「命中空转、模型确认了、代码有证据」的判定。 */
function idleVerdict(overrides = {}) {
    return {
        idle: true,
        why: '判定为空转',
        confirmation: 'model',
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
// ★ 「轮」的口径 = **连续没进展的「回合」数**（**回合级**，两种判定模式一样）：
//   老判定每回合量一次 `measureIdleNoProgress`；新判定数「整回合都没推进」的
//   末尾连续回合（`idleNoAdvanceTurnStreak`）⇒ 设置页那句「第2轮」在两边是同一件事。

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
        mode: 'active',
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

test('★★★ 第2轮固定提示：**老判定（legacy）**那一侧也接上了同一个判据', () => {
    // ★ 老判定那一侧在 src/index.js 的空转哨兵接线里（那一段在活动态的事件回调里，
    //   没法在单测里把整个宿主拉起来）⇒ 这里钉住「接线在、判据是同一个」。
    const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.ok(src.includes('idleAskCardText('), '★ 老判定那一侧要用同一个判据（唯一出处）');
    assert.ok(src.includes('idleAskCardGiven'), '★ 老判定那一侧也要记「本段给过了」');
    assert.ok(src.includes('IDLE_ASK_CARD_ROUND'), '★ 老判定那一侧也要知道第几轮给');
});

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
        mode: 'active',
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
        mode: 'active',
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
        mode: 'active',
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
        mode: 'active',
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
        mode: 'active',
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
        mode: 'active',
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

/**
 * ★ t8：legacy 侧的**接线级**场景（照 t5 那条用例的写法）。
 *
 * 真跑：检测模式切 legacy → 立契约 → 连着几轮 `agent/turn-stopping` → 一次 `agent/pre-step`
 * ⇒ 返回**真正进了模型上下文**的那些文本。
 *
 * @param {{tier?: string, turns?: number}} input tier = 生效的档位（默认档 /「不拦截」档）。
 * @returns {Promise<string[]>} 注入进上下文的文本。
 */
async function legacyAskCardInjectedTexts({ tier = IDLE_DEFAULT_RHYTHM_ID, turns = 3 } = {}) {
    const { apply } = await import('../src/index.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-legacy-ask-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-legacy-home-'));
    const prevHome = process.env.DSH_HOME;
    process.env.DSH_HOME = home;   // ★ 「空转拦截」开关的配置文件在 DSH_HOME 底下 ⇒ 指到临时目录
    // ★ 「空转拦截」那个开关在 idle-guard.js 里是**模块级缓存**（本进程读过一次就记住）⇒
    //   这里直接把它**定成开**，免得受本机那份配置的影响（同一条的其它用例都用显式 enabled）。
    setIdleEnabled(true);
    // ★ 档位也是模块级缓存（老判定那一侧走 `getIdleRhythmProfile()`）⇒ 这里定成要测的那一档。
    setIdleRhythmProfile(tier);
    try {
        // ★ 检测模式切到 **legacy**（老判定自己注入）：<stateDir>/sentinel/config.json
        fs.mkdirSync(path.join(dir, 'sentinel'), { recursive: true });
        fs.writeFileSync(
            path.join(dir, 'sentinel', 'config.json'),
            JSON.stringify({ mode: 'legacy' }),
            'utf8',
        );
        const handlers = new Map();
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        const service = apply(ctx, { stateDir: dir });
        // ★ 会话 id **按档位分开**：老判定的「连续无进展」计数是**模块级**的（按 sessionId 分桶），
        //   同一个 id 连跑两遍 ⇒ 第二遍的计数会接着上一遍 ⇒ 断言就不成立了。
        const sid = 's-legacy-ask-card-' + tier;
        // 契约（老判定那一侧没有契约就直接退出 ⇒ 什么都不判）。
        await service.ledger.append({
            kind: 'declare', goalId: sid, revision: 1, at: Date.now(), reason: '立契约',
            to: {
                objective: '空转提醒的第 2 回合固定 ask 卡提示',
                allow: [], deny: [],
                acceptance: [{ title: '第 1 条验收', milestones: [{ id: 'm1', title: '还没做完', done: false }] }],
            },
        });
        const turnStopping = handlers.get('agent/turn-stopping');
        const pre = handlers.get('agent/pre-step');
        assert.equal(typeof turnStopping, 'function', '★ turn-stopping 必须注册');
        assert.equal(typeof pre, 'function', '★ pre-step 必须注册');
        const payload = (turn) => ({ agent: { session: { id: sid } }, turn, messages: [] });
        const decision = { messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }] };
        const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
        // ★ 老判定的那个计数器**第一回合用来建立工作区基线**（= 0）⇒ 它的
        //   「第 2 个没进展回合」落在**第 3 个回合**（新判定落在第 2 个 ⇒ 两边基线不同，见 docs §9）。
        // ★ 每一回合收尾后都走一次 pre-step（把那一回合排队的提示真正注入出去）
        //   —— 待注入队列**只留最新一条** ⇒ 不逐回合取的话，后面的回合会把前面那条盖掉。
        const injected = [];
        for (let turn = 1; turn <= turns; turn += 1) {
            await turnStopping(payload(turn));
            await settle();
            const out = await pre(
                { agent: { session: { id: sid } }, turn, messages: [], step: 1 },
                async () => decision,
            );
            for (const one of (out?.messages ?? [])) {
                injected.push(String(one?.content?.[0]?.text ?? ''));
            }
        }
        return injected;
    } finally {
        if (prevHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = prevHome;
        setIdleRhythmProfile(IDLE_DEFAULT_RHYTHM_ID);
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
    }
}

test('★★★ t8：legacy 侧接线（**默认档**）—— 那条固定提示真的进了上下文', async () => {
    const texts = await legacyAskCardInjectedTexts({ tier: 'r3-hint2-stop5' });
    assert.ok(
        texts.some((text) => text.includes('goal_ask(action:"ask")')),
        '★ 默认档下那句话真的进了上下文（各条实际注入：'
        + JSON.stringify(texts.map((one) => one.slice(0, 24))) + '）',
    );
});

test('★★★ t8：legacy 侧接线（**「不拦截」档**）—— 那条固定提示同样进了上下文', async () => {
    const texts = await legacyAskCardInjectedTexts({ tier: 'r3-hint-every-no-stop' });
    assert.ok(
        texts.some((text) => text.includes('goal_ask(action:"ask")')),
        '★「不拦截」档下那句话同样进了上下文（各条实际注入：'
        + JSON.stringify(texts.map((one) => one.slice(0, 24))) + '）',
    );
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

test('★★★ t57 代码证据：unwedge 四个信号都能算出来', () => {
    const round = (turn, calls, results) => ({ turn, calls, results });
    const same = round(1, [{ name: 'ops_bash', args: 'node test.js', callId: 'c1' }], []);
    const same2 = round(2, [{ name: 'ops_bash', args: 'node test.js', callId: 'c2' }], []);
    const ev = idleCodeEvidence({ rounds: [same, same2] });
    assert.ok(ev.signals.some((s) => s.startsWith('S1')), '★ S1 同一动作重复：' + JSON.stringify(ev.signals));

    const res = round(1, [{ name: 'ops_bash', args: 'x', callId: 'c1' }], [{ callId: 'c1', text: '共 42 行' }]);
    const res2 = round(2, [{ name: 'ops_bash', args: 'y', callId: 'c2' }], [{ callId: 'c2', text: '共 42 行' }]);
    const ev2 = idleCodeEvidence({ rounds: [res, res2] });
    assert.ok(ev2.signals.some((s) => s.startsWith('S2')), '★ S2 结果重复：' + JSON.stringify(ev2.signals));

    const err = round(1, [{ name: 'ops_bash', args: 'x', callId: 'c1' }], [{ callId: 'c1', text: 'Error: file not found', isError: true }]);
    const err2 = round(2, [{ name: 'ops_bash', args: 'y', callId: 'c2' }], [{ callId: 'c2', text: 'Error: file not found', isError: true }]);
    const ev3 = idleCodeEvidence({ rounds: [err, err2] });
    assert.ok(ev3.signals.some((s) => s.startsWith('S3')), '★ S3 报错签名重复：' + JSON.stringify(ev3.signals));

    const readOnly = [1, 2, 3, 4].map((n) => round(n, [{ name: 'read', args: 'f' + n, callId: 'r' + n }], []));
    const ev4 = idleCodeEvidence({ rounds: readOnly });
    assert.ok(ev4.signals.some((s) => s.startsWith('S4')), '★ S4 连续只读：' + JSON.stringify(ev4.signals));
});

test('★★★ t57 代码证据：截图 / 空结果 / UI 类工具不算「同样结果」', () => {
    const shot = (turn) => ({
        turn,
        calls: [{ name: 'cua_driver_native__get_window_state', args: 'x', callId: 'c' + turn }],
        results: [{ callId: 'c' + turn, text: '完全一样的截图内容' }],
    });
    const ev = idleCodeEvidence({ rounds: [shot(1), shot(2)] });
    assert.ok(!ev.signals.some((s) => s.startsWith('S2')), '★ UI / 截图类工具不算「同样结果」：' + JSON.stringify(ev.signals));
    const empty = (turn) => ({
        turn,
        calls: [{ name: 'ops_grep', args: 'x', callId: 'c' + turn }],
        results: [{ callId: 'c' + turn, text: '   ' }],
    });
    const ev2 = idleCodeEvidence({ rounds: [empty(1), empty(2)] });
    assert.ok(!ev2.signals.some((s) => s.startsWith('S2')), '★ 空结果不算「同样结果」：' + JSON.stringify(ev2.signals));
});
