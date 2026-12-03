import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IDLE_STOP_MESSAGE,
    describeMilestonesForJudge,
    buildIdleJudgePrompt,
    parseIdleJudgeOutput,
    judgeIdleTurn,
    disarmNativeGoal,
    takeIdleNotice,
} from '../src/idle-guard.js';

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
