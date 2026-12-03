/**
 * 验收员（里程碑二审）的**行为级**测试。
 *
 * ★ 为什么这个文件必须存在（2026-11-06 验收员自己指出的）：
 *   一开始我只写了「源码里有没有这句话」的断言，验收员当场驳回：
 *   「只有一条 0.35ms 的源码字样断言，未证明能退回补证的**实际行为**」。
 *   它说得对 —— 字符串出现在文件里，跟这个功能真的会判、真的会拒，是两件事。
 *   所以这里全部是**真调用**：给一个假的 llm，看 reviewMilestoneEvidence 拿到什么、
 *   返回什么、有没有把该给模型看的材料真的递过去。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    REVIEWER_VERDICTS,
    buildReviewerSystemPrompt,
    buildReviewerUserPrompt,
    describeContract,
    parseReviewerVerdict,
    reviewMilestoneEvidence,
} from '../src/critic.js';

const QUIET = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };

/**
 * 造一个假 llm：把模型该说的话原样吐出来，并记下**它实际收到什么**。
 *
 * @param {string} reply 模型要「说」的内容。
 * @param {{system?: string, user?: string}} seen 用来回填实际收到的提示词。
 * @returns {{stream: Function}}
 */
function fakeLlm(reply, seen = {}) {
    return {
        stream: (request) => {
            seen.system = String(request?.system ?? '');
            seen.user = String(request?.messages?.[0]?.content?.[0]?.text ?? '');
            seen.maxTokens = request?.maxTokens;
            seen.temperature = request?.temperature;
            return (async function* generate() {
                // 故意拆成两段：真实的流本来就是分段来的，一次吐完测不出拼接逻辑。
                const half = Math.ceil(reply.length / 2);
                yield { type: 'text-delta', text: reply.slice(0, half) };
                yield { type: 'text-delta', text: reply.slice(half) };
                yield { type: 'finish', reason: { kind: 'stop' } };
            })();
        },
    };
}

test('★ 行为：喂一段与验收条件无关的证据，验收员返回 insufficient（不是 pass）', async () => {
    const seen = {};
    const llm = fakeLlm('{"verdict":"insufficient","reason":"证据是版本号，证明不了浮窗行为"}', seen);

    const review = await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭，也能手动关',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        llm,
        config: {},
        logger: QUIET,
    });

    assert.equal(review.verdict, 'insufficient', '★ 无关证据必须判 insufficient');
    assert.equal(review.degraded, false, '这次是有效评审，不是降级');
    assert.ok(review.reason.length > 0, '必须带回理由');
});

test('★ 行为：它实际收到的材料里，有验收条件原文、证据命令、退出码与真实输出', async () => {
    const seen = {};
    await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        llm: fakeLlm('{"verdict":"pass","reason":"够"}', seen),
        config: {},
        logger: QUIET,
    });

    assert.match(seen.system ?? '', /你是「里程碑验收员」/u, '★ 人格必须是验收员');
    assert.match(seen.system ?? '', /needs-human/u, '★ 三档口径：机器判不出真伪的那一档叫 needs-human');
    assert.doesNotMatch(
        seen.system ?? '',
        /拿不准时必须选 insufficient/u,
        '★ 老口径已删：拿不准不再一律塞进 insufficient（会把「要人来定」逼成无限补证）',
    );
    assert.match(seen.system ?? '', /不能否决这条验收条件本身/u, '★ 权力边界：不许否决用户的条件');
    assert.match(seen.user ?? '', /浮窗出现后约 3 秒自动关闭/u, '★ 必须看到这条验收条件的原文');
    assert.match(seen.user ?? '', /node --version/u, '★ 必须看到证据命令本身');
    assert.match(seen.user ?? '', /v22\.11\.0/u, '★ 必须看到命令的真实输出');
    assert.match(seen.user ?? '', /退出码：0/u, '★ 必须看到真实退出码');
    assert.equal(seen.temperature, 0, '判定类调用必须 temperature 0（可复现）');
    assert.ok(Number(seen.maxTokens) >= 800, '★ maxTokens 必须给足（300 会截断 JSON，真机踩过）');
});

test('★ 行为：长输出必须**两头都留** —— 只留末尾会把测试名全截掉（真机踩过）', () => {
    const head = 'TEST-NAME-AT-THE-TOP：这是最重要的那条断言';
    const middle = 'x'.repeat(8000);
    const tail = 'tests 79 / pass 79 / fail 0';
    const prompt = buildReviewerUserPrompt({
        milestone: '某条验收',
        evidence: 'node --test',
        exitCode: 0,
        output: `${head}${middle}${tail}`,
    });

    assert.ok(prompt.includes(head), '★ 开头必须保留（测试名、关键断言都在开头）');
    assert.ok(prompt.includes(tail), '★ 结尾也要保留（汇总信息）');
    assert.match(prompt, /中间省略 \d+ 字/u, '省略的部分要明确标出来，不能假装输出就这么多');
});

test('★ 行为：拒绝证据时它不能自己编 —— 返回不合法的形状一律按"未评审"处理', async () => {
    const cases = [
        ['完全不是 JSON', '我觉得还行吧'],
        ['verdict 不在枚举里', '{"verdict":"maybe","reason":"拿不准"}'],
        ['JSON 被截断', '{"verdict":"pass","reason":"证据支持'],
        ['空字符串', ''],
    ];
    for (const [label, reply] of cases) {
        const review = await reviewMilestoneEvidence({
            milestone: '某条验收',
            evidence: 'echo ok',
            exitCode: 0,
            output: 'ok',
            llm: fakeLlm(reply),
            config: {},
            logger: QUIET,
        });
        assert.equal(review.degraded, true, `★ ${label} 时必须标为「未评审」，不许假装评过`);
        assert.match(review.reason, /未评审|不是合法 JSON|没有经过/u, `${label} 的理由要说清`);
    }
});

test('★ 行为：没有 llm 服务时降级放行，但如实说「没经过评审」', async () => {
    const review = await reviewMilestoneEvidence({
        milestone: '某条验收',
        evidence: 'echo ok',
        exitCode: 0,
        output: 'ok',
        llm: null,
        config: {},
        logger: QUIET,
    });
    assert.equal(review.degraded, true);
    assert.equal(review.verdict, 'pass', '没有二审时不该阻断确定性证据');
    assert.match(review.reason, /没有经过验收员评审|没有 llm/u);
});

test('★ 解析器：只认三种结论，围栏与前后杂字都能剥掉', () => {
    assert.deepEqual([...REVIEWER_VERDICTS], ['pass', 'insufficient', 'needs-human']);
    assert.equal(parseReviewerVerdict('{"verdict":"pass","reason":"ok"}')?.verdict, 'pass');
    assert.equal(
        parseReviewerVerdict('```json\n{"verdict":"insufficient","reason":"不够"}\n```')?.verdict,
        'insufficient',
    );
    assert.equal(
        parseReviewerVerdict('好的，我的结论是：{"verdict":"pass","reason":"够"} 以上。')?.verdict,
        'pass',
        '模型多嘴两句也要能解析出来',
    );
    assert.equal(parseReviewerVerdict('{"verdict":"unknown"}'), null);
    assert.equal(parseReviewerVerdict('没有 JSON'), null);
});

test('★ 行为：不得否决用户的验收条件 —— 它只能要求补证或放行，改不了这条门槛本身', async () => {
    // 验收标准第⑤条的最后一句：「不得否决用户的验收条件」。
    // 这条测试名本身就写明结论 —— 因为验收员看到的只是测试名 + 通过与失败的摘要，
    // 看不到断言内容。名字写清楚，它才看得见这条被覆盖了。
    const seen = {};
    const review = await reviewMilestoneEvidence({
        milestone: '用户定的这条验收：浮窗必须 5 秒后自动关',
        evidence: 'echo ok',
        exitCode: 0,
        output: 'ok',
        llm: fakeLlm('{"verdict":"pass","reason":"够"}', seen),
        config: {},
        logger: QUIET,
    });

    // ① 提示词里必须明确禁止它动这条门槛
    assert.match(
        seen.system ?? '',
        /不能否决这条验收条件本身/u,
        '★ 人格里必须写死：不许否决用户定的验收条件',
    );
    assert.match(seen.system ?? '', /那是用户定的/u, '★ 并说明理由：那是用户的权力');
    // ② 它只有三种结论，其中没有「驳回这条验收条件」这种选项
    assert.deepEqual([...REVIEWER_VERDICTS], ['pass', 'insufficient', 'needs-human']);
    assert.ok(!REVIEWER_VERDICTS.includes('reject'), '★ 没有「驳回」这种能改条件的结论');
    // ③ 即使它判 pass，返回里也不带任何能改动验收条件的字段
    assert.equal(review.verdict, 'pass');
    assert.deepEqual(
        Object.keys(review).sort(),
        ['degraded', 'model', 'provider', 'reason', 'verdict'],
        '★ 返回值只描述「够不够」，没有任何能改验收条件的字段',
    );
});

test('★ 人格：验收员与漂移评审员必须是两套提示词，不能共用', () => {
    const reviewer = buildReviewerSystemPrompt(null);
    assert.match(reviewer, /里程碑验收员/u);
    assert.doesNotMatch(reviewer, /目标漂移评审员/u, '★ 不许混用漂移评审员的人格');
    assert.match(reviewer, /40 个字以内/u, '理由要短，否则 JSON 会被截断');
});

// ── t85（F-1）：两层契约的原文必须**真的**看得见 ─────────────────────────────
//   背景：用户抱怨「里程碑几乎从不更新」——最后一条真凶是「二审拿不到里程碑原文」：
//     ① 两层契约被 join 成 `[object Object]；[object Object]` → 二审连验收条都看不见；
//     ② goal_accept 传给二审的是**父条目标题**，里程碑自己的标题从没给过。
//   两条叠在一起 → 二审判「证据不足」→ 补证两次 → 这条里程碑**再也标不上**。

test('★ 行为：两层契约不许渲染成 [object Object] —— 要看得见「验收条 + 它的里程碑」', () => {
    const rendered = describeContract({
        objective: '把验收升级成两层',
        allow: ['src/**'],
        deny: [],
        acceptance: [
            { title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] },
            { title: '面板口径统一', milestones: [{ id: 'm2', title: '三处数字一致' }] },
        ],
    });

    assert.doesNotMatch(rendered, /\[object Object\]/u, '★ 两层契约绝不能渲染成 [object Object]');
    assert.match(rendered, /跑通测试/u, '★ 验收条的标题必须在');
    assert.match(rendered, /单测全绿/u, '★ 它下面的里程碑标题也必须在');
    assert.match(rendered, /面板口径统一/u, '★ 第二条验收条也要在');
    assert.match(rendered, /三处数字一致/u, '★ 第二条的里程碑也要在');
});

test('★ 行为：旧式字符串契约保持原样（不许被这次改动波及）', () => {
    const rendered = describeContract({
        objective: '做 A',
        allow: ['src/**'],
        deny: [],
        acceptance: ['A 真的能跑', 'B 也能跑'],
    });

    assert.doesNotMatch(rendered, /\[object Object\]/u);
    assert.match(rendered, /A 真的能跑；B 也能跑/u, '★ 扁平契约还是一行');
});

test('★ 行为：二审要同时看见**里程碑自己的原文**与**它所属的验收条**', async () => {
    const seen = {};
    await reviewMilestoneEvidence({
        milestone: '单测全绿',
        contract: {
            objective: '把验收升级成两层',
            allow: [],
            deny: [],
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
        },
        evidence: 'node --test',
        exitCode: 0,
        output: 'tests 1 / pass 1 / fail 0',
        llm: fakeLlm('{"verdict":"pass","reason":"够"}', seen),
        config: {},
        logger: QUIET,
    });

    assert.match(seen.user ?? '', /单测全绿/u, '★ 必须看到这条里程碑自己的原文');
    assert.match(seen.user ?? '', /跑通测试/u, '★ 也必须看到它属于哪条验收（上下文）');
    assert.match(seen.system ?? '', /跑通测试/u, '★ 系统提示词里是两层契约');
    assert.match(seen.system ?? '', /单测全绿/u, '★ 系统提示词里里程碑标题也在');
    assert.doesNotMatch(seen.system ?? '', /\[object Object\]/u, '★ 契约不许渲染成 [object Object]');
    assert.doesNotMatch(seen.user ?? '', /\[object Object\]/u, '★ 用户提示词里也不许有');
});

test('★ 行为：扁平契约的用户提示词与从前逐字一致（不许被这次改动波及）', () => {
    const prompt = buildReviewerUserPrompt({
        milestone: 'A 真的能跑',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
    });
    assert.match(prompt, /这条验收条件的原文：A 真的能跑/u, '★ 老口径不变');
    assert.doesNotMatch(prompt, /它所属的验收条/u, '★ 扁平契约没有父条，不该多这一行');
});

