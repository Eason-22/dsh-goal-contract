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
    REVIEW_PARSE_FAILURES,
    REVIEW_RAW_EXCERPT_MAX,
    buildReviewerSystemPrompt,
    buildReviewerUserPrompt,
    describeContract,
    excerptModelText,
    parseReviewerVerdict,
    parseReviewerVerdictDetailed,
    parseRubricVerdict,
    parseRubricVerdictDetailed,
    reviewMilestoneEvidence,
    runContractCheck,
} from '../src/critic.js';
// ★★ v5（0.5.0）：**判据在声明时冻结**的判定协议 —— 这一段测的是「真跑一遍」的行为。
import { buildGoalToolDefinitions } from '../src/tools.js';
import { classifyReject } from '../src/accept-precheck.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's1' } } };

/** 按名字取工具。 */
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/**
 * 造一个「已声明契约（**带冻结判据**）」的账本。
 *
 * ★ 声明走的是**真实工具**（goal_lifecycle action=declare）——
 *   这样「判据能不能被声明进去」也是被测出来的（不是只在测试里手搓一份契约）。
 */
async function declaredWithJudgment(acceptance) {
    const ledger = createLedger(memoryLedgerPort());
    const declare = toolOf(
        buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }),
        'goal_lifecycle',
    );
    const declared = await declare.execute({
        action: 'declare',
        objective: 'v5 判定协议目标',
        acceptance,
    }, EXEC);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return ledger;
}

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

// ═══════════════ v5（0.5.0）：判据在**声明时冻结** —— 判定协议的行为级用例 ═══════════════
//
// ★ 为什么这一段在这里（而不是另开一个文件）：验收员的「判定口径」本来就是这个文件的主题；
//   v5 只是把口径从「现场生成判据」改成「**声明时冻结判据**」—— 判定还是同一件事。
//
// ★ 四条硬规矩（施工总纲 §1.6）：
//   ① machine 全过即完成（不调模型）/ model 只判冻结的 rubric / human 直接挂起；
//   ② 拒绝必须带 check id 或 rubric 序号；带不出 = 不可执行 = **不计补证次数**；
//   ③ 同一 check 连续 2 次失败 ⇒ 自动升级 needs-human；
//   ④ 未评审 / 评审不可用 / 评审返回非法 JSON ⇒ **机器判据优先**（不阻塞、不记欠账）。

/** 一条带冻结判据的验收（machine 档：一条 command check）。 */
const MACHINE_ACCEPTANCE = [{
    title: '跑通测试',
    milestones: [{
        id: 'm1',
        title: '单测全绿',
        judge: 'machine',
        checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
    }],
}];

/** 造一份「评审入口」：记录它被调了几次、它看到了什么。 */
function fakeReviewer(reply, seen = {}) {
    return async (input) => {
        seen.calls = (seen.calls ?? 0) + 1;
        seen.input = input;
        return typeof reply === 'function' ? reply(input) : reply;
    };
}

test('★★ v5：machine 判定 —— checks 全过即完成，且**不调模型**', async () => {
    const seen = {};
    const ledger = await declaredWithJudgment(MACHINE_ACCEPTANCE);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
        reviewEvidence: fakeReviewer({ verdict: 'pass', reason: '不该被调用' }, seen),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);

    assert.equal(result.ok, true, `必须判完成（实际：${result.message}）`);
    assert.equal(seen.calls ?? 0, 0, '★ machine 档不许调模型（checks 全过就是完成）');
    assert.equal(result.unreviewed, false, '★ 这次是真判过了，不是「未评审」');
    const entries = await ledger.history('s1');
    const accepted = entries.filter((one) => one.kind === 'accept');
    assert.equal(accepted.length, 1, '★ 账本里必须有一条 accept');
    assert.equal(accepted[0].accept?.acceptance, 'm1', '★ accept 记录要带验收条目 id');
});

test('★★ v5：machine 判定 —— 任一条 check 失败 ⇒ 返回 **check id + 真实输出**，且不算完成', async () => {
    const ledger = await declaredWithJudgment(MACHINE_ACCEPTANCE);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({
            exitCode: 1,
            output: 'tests 3 / pass 2 / fail 1',
            failureKind: 'failed',
        }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);

    assert.equal(result.ok, false, '★ 有 check 没过就不许算完成');
    assert.equal(result.failedCheckId, 'c1', '★ 必须报得出是哪条 check 挂了');
    assert.ok(result.message.includes('c1'), `★ 正文要点名 check（实际：${result.message}）`);
    assert.ok(
        result.message.includes('tests 3 / pass 2 / fail 1'),
        `★ 必须带**真实输出**（实际：${result.message}）`,
    );
    const entries = await ledger.history('s1');
    assert.equal(entries.filter((one) => one.kind === 'accept').length, 0, '★ 不许写 accept');
    const rejects = entries.filter((one) => one.kind === 'reject');
    assert.equal(rejects.length, 1, '★ 失败要留一条 reject（诊断用）');
    assert.ok(
        String(rejects[0].reason ?? '').includes('【check c1】'),
        `★ reject 理由里必须带得出 check id（实际：${rejects[0].reason}）`,
    );
    assert.equal(
        entries.filter((one) => one.kind === 'owe').length,
        0,
        '★ 拒绝**不生成欠账**（G-5）',
    );
});

test('★★ v5：model 判定 —— 只读**声明时冻结的 rubric**，拒绝理由必须带 rubric 序号', async () => {
    const seen = {};
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'model',
            rubric: ['退出码是 0', '输出里有 pass 汇总'],
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
        reviewEvidence: fakeReviewer({ verdict: 'insufficient', reason: '【rubric 2】输出里没有 pass 汇总' }, seen),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);

    assert.equal(result.ok, false, '★ 评审说没过就不许算完成');
    assert.equal(seen.calls, 1, '★ model 档**要**调评审（checks 全过之后）');
    assert.deepEqual(
        seen.input?.contract?.reviewRubric?.rubric,
        ['退出码是 0', '输出里有 pass 汇总'],
        '★ 评审只能看到**冻结的那几条** rubric',
    );
    assert.deepEqual(result.rubricFailed, [2], '★ 必须报得出是第几条 rubric没过');
    const entries = await ledger.history('s1');
    const rejects = entries.filter((one) => one.kind === 'reject');
    assert.equal(rejects.length, 1);
    assert.ok(
        String(rejects[0].reason ?? '').includes('【rubric 2】'),
        `★ reject 理由里必须带 rubric 序号（实际：${rejects[0].reason}）`,
    );
});

test('★★ v5：拒绝**带不出编号** ⇒ 不可执行 ⇒ **不计补证次数**', async () => {
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'model',
            rubric: ['退出码是 0'],
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
        // ★ 评审给不出 rubric 序号（只说「不够」）⇒ 不可执行。
        reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据不够' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);

    assert.equal(result.ok, false);
    assert.deepEqual(result.rubricFailed, [], '★ 带不出编号就是没有编号');
    const entries = await ledger.history('s1');
    const rejects = entries.filter((one) => one.kind === 'reject');
    assert.equal(rejects.length, 1, '★ 仍然留痕（诊断用）');
    assert.ok(
        String(rejects[0].reason ?? '').startsWith('【不可执行】'),
        `★ 理由要标出「不可执行」（实际：${rejects[0].reason}）`,
    );
    // ★ 计数口径：诊断说「不算补证失败」⇒ 计数就真不占。
    const verdict = classifyReject(rejects[0]);
    assert.equal(verdict.countsAsRetryAttempt, false, '★ 不可执行的拒绝不占补证次数');
});

test('★★ v5：同一 check **连续 2 次**失败 ⇒ 自动升级 needs-human（不再让模型一遍遍试）', async () => {
    const ledger = await declaredWithJudgment(MACHINE_ACCEPTANCE);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 1, output: 'fail 1', failureKind: 'failed' }),
    });
    const accept = toolOf(defs, 'goal_milestone');

    const first = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(first.ok, false);
    assert.equal(first.escalated, false, '★ 第一次失败还不升级');
    assert.equal(first.waitingHuman, undefined, '★ 第一次不许直接挂起');

    const second = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(second.ok, false);
    assert.equal(second.escalated, true, '★ 同一 check 连续 2 次失败 ⇒ 自动升级');
    assert.equal(second.waitingHuman, true, '★ 升级后挂起等用户拍板');
    const entries = await ledger.history('s1');
    assert.ok(
        entries.some((one) => one.kind === 'pause'),
        '★ 要记一条「等你拍板」的 pause',
    );
});

test('★★ v5：评审不可用 / 返回非法 JSON ⇒ **机器判据优先**（记完成 + 标未评审，不阻塞、不记欠账）', async () => {
    // ★ 用 model 档（machine 档根本不调评审 —— 那是另一条用例）。
    const modelAcceptance = [{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'model',
            rubric: ['退出码是 0'],
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }];
    for (const [label, review] of [
        ['评审不可用', async () => ({ verdict: 'pass', reason: '没有 llm 服务', degraded: true })],
        ['评审返回非法 JSON', async () => ({ verdict: 'pass', reason: '返回的不是合法 JSON', degraded: true })],
        ['审法=只用代码核对', async () => ({ verdict: 'disabled', reason: '只用代码核对' })],
    ]) {
        const ledger = await declaredWithJudgment(modelAcceptance);
        const defs = buildGoalToolDefinitions({
            downgradeApproved: async () => true,
            ledger,
            runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
            reviewEvidence: review,
        });
        const accept = toolOf(defs, 'goal_milestone');
        const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);

        assert.equal(result.ok, true, `★ ${label} 时按机器判据记完成（实际：${result.message}）`);
        assert.equal(result.unreviewed, true, `★ ${label} 时必须标「未评审」（不许假装评审过）`);
        const entries = await ledger.history('s1');
        assert.equal(
            entries.filter((one) => one.kind === 'owe').length,
            0,
            `★ ${label} 时**不记欠账**（G-3）`,
        );
    }
});

test('★★ v5：human 判定 —— 直接挂起等用户拍板，**不消耗补证次数**', async () => {
    const seen = {};
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'human',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
        reviewEvidence: fakeReviewer({ verdict: 'pass', reason: '不该被调用' }, seen),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);

    assert.equal(result.ok, false, '★ human 档机器不许代判');
    assert.equal(result.waitingHuman, true, '★ 必须挂起等用户');
    assert.equal(seen.calls ?? 0, 0, '★ human 档不调模型');
    const entries = await ledger.history('s1');
    assert.equal(entries.filter((one) => one.kind === 'reject').length, 0, '★ 挂起不算补证失败');
    assert.equal(entries.filter((one) => one.kind === 'owe').length, 0, '★ 挂起不记欠账');
});

// ═══════════════ v5 返修（t23）：F2 / F4 / F7 / F10 ═══════════════

test('★★ F2：冻结判据不许被绕过 —— **不带 milestone** 时也按冻结判据判（父条下有判据 ⇒ 不许回落老路）', async () => {
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'machine',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        // ★ 模型交的那条证据「**能过但答非所问**」；冻结的那条 check 没过。
        runEvidence: async (command) => (String(command ?? '').includes('--version')
            ? { exitCode: 0, output: 'v22.11.0', failureKind: 'ok' }
            : { exitCode: 1, output: 'tests 3 / pass 2 / fail 1', failureKind: 'failed' }),
        reviewEvidence: async () => ({ verdict: 'pass', reason: '不该被调用' }),
    });
    const accept = toolOf(defs, 'goal_milestone');

    // ① 不带 milestone：父条下面有带判据的子条目 ⇒ 走**冻结判定**（不许用模型交的证据）。
    const withoutMilestone = await accept.execute({
        action: 'accept', index: 1, evidence: 'node --version',
    }, EXEC);
    assert.equal(
        withoutMilestone.ok,
        false,
        '★ 不带 milestone 也不许回落老路（模型现场交的证据不算数）',
    );
    assert.equal(withoutMilestone.failedCheckId, 'c1', '★ 必须报得出是哪条 check 挂了');

    // ② 带 milestone：同样按冻结判据判（**另起一份账本**，免得继承上一轮的连击）。
    const ledgerB = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'machine',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    const acceptB = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: ledgerB,
        runEvidence: async (command) => (String(command ?? '').includes('--version')
            ? { exitCode: 0, output: 'v22.11.0', failureKind: 'ok' }
            : { exitCode: 1, output: 'tests 3 / pass 2 / fail 1', failureKind: 'failed' }),
        reviewEvidence: async () => ({ verdict: 'pass', reason: '不该被调用' }),
    }), 'goal_milestone');
    const withMilestone = await acceptB.execute({
        action: 'accept', index: 1, milestone: 'm1', evidence: 'node --version',
    }, EXEC);
    assert.equal(withMilestone.ok, false, '★ 带了 milestone 也是冻结判据说了算');
    assert.equal(withMilestone.failedCheckId, 'c1');
});

test('★★ F4：连击计数只被「同一条 check 的人介入」打断 —— **别的验收条目的 accept** 不算打断', async () => {
    const ledger = await declaredWithJudgment(MACHINE_ACCEPTANCE);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 1, output: 'FAILED', failureKind: 'failed' }),
    });
    const accept = toolOf(defs, 'goal_milestone');

    const first = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(first.ok, false);
    assert.notEqual(first.escalated, true, '★ 第一次还不升级');

    // ★ 夹一条**别的**验收条目的 accept（它不该把这一条的连击清零）。
    await ledger.append({
        goalId: 's1',
        revision: await ledger.currentRevision('s1'),
        at: Date.now(),
        kind: 'accept',
        from: null,
        to: null,
        reason: '别的条目已完成',
        by: 'model',
        accept: {
            index: 0, checked: true, text: '别的条目', evidence: '', exitCode: 0, acceptance: 'other-a1',
        },
    });

    const second = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(
        second.escalated,
        true,
        '★★ 别的验收条目的 accept 不许把连击清零（那是「另一条的事」）',
    );
    assert.equal(second.waitingHuman, true, '★ 第二次连续失败 ⇒ 自动升级给你');
});

test('★★ F10：拒绝理由里的 check id **只出现一次**（不重复前缀）', async () => {
    const ledger = await declaredWithJudgment(MACHINE_ACCEPTANCE);
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 1, output: 'FAILED', failureKind: 'failed' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(result.ok, false);

    const entries = await ledger.history('s1');
    const rejects = entries.filter((one) => one.kind === 'reject');
    assert.equal(rejects.length, 1);
    const reason = String(rejects[0].reason ?? '');
    assert.ok(reason.startsWith('【check c1】'), `★ 标记要在（实际：${reason}）`);
    assert.equal(
        (reason.match(/c1/gu) ?? []).length,
        1,
        `★ 拒绝理由里 check id 只出现一次（实际：${reason}）`,
    );
    // ★ 回给模型的正文里也不能把编号点两次（老写法是「【check c1】check c1 没通过」）。
    const message = String(result.message ?? '');
    assert.ok(message.includes('【check c1】'), `★ 标记要在正文里（实际：${message}）`);
    assert.doesNotMatch(
        message,
        /【check c1】\s*check c1/u,
        `★ 正文里 check id 只能出现一次（实际：${message}）`,
    );
});

test('★★ F7①：写侧直接拒 —— judge=machine 却一条 check 都没有（不可完成的契约不许进账本）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const declare = toolOf(
        buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }),
        'goal_lifecycle',
    );
    const result = await declare.execute({
        action: 'declare',
        objective: 'v5 判定协议目标',
        acceptance: [{
            title: '跑通测试',
            milestones: [{ id: 'm1', title: '单测全绿', judge: 'machine' }],
        }],
    }, EXEC);
    assert.equal(result.ok, false, '★ 不可完成的契约不许进账本');
    assert.ok(
        result.message.includes('至少写一条 check'),
        `★ 要说清中文原因（实际：${result.message}）`,
    );
    const entries = await ledger.history('s1');
    assert.equal(
        entries.filter((one) => one.kind === 'declare').length,
        0,
        '★ 账本一个字节都不许写',
    );
});

test('★★ F7②：读侧遇到**非数组**的 contains / absent ⇒ 判失败并说清「必须是字符串数组」（不许当成没这条判据）', async () => {
    for (const key of ['contains', 'absent']) {
        const result = await runContractCheck(
            { id: 'c1', kind: 'command', command: 'echo hi', expect: { [key]: 'hi' } },
            { runCommand: async () => ({ exitCode: 0, output: 'hi' }) },
        );
        assert.equal(result.passed, false, `★ 非数组的 ${key} 不许被静默忽略`);
        assert.ok(
            result.reason.includes(`expect.${key} 必须是字符串数组`),
            `★ 要说清（实际：${result.reason}）`,
        );
    }
});


// ── t85：验收判定的**失败面**（原因可分辨 + 原文进 reason + 抛异常链路对称）────
//   背景（验证者 t82 确定性复现，不是偶发）：真机那次「验收判定返回的不是合法 JSON」
//   把**四种完全不同的坏法**报成同一句话 —— 空回复 / 被 token 截断 / 形状不对
//   （是 JSON 但不是 {verdict:…}）/ 结论词不在白名单 —— 用户既没法排障，
//   也看不到模型到底返回了什么（原文只进了日志前 300 字）。
//   另有一处链路不对称：调用**抛异常**只调 1 次就放弃，解析失败却重试 + 兜底。

/**
 * 造一个**会数调用次数**的假 llm（按顺序吐预设回复；命中 throwOn 的路线直接抛错）。
 *
 * @param {string[]} replies 依次吐出的回复（用完就重复最后一条）。
 * @param {{throwOn?: (provider: string) => boolean}} [options]
 * @returns {{calls: string[], stream: Function}}
 */
function countingLlm(replies, { throwOn = null } = {}) {
    const calls = [];
    return {
        calls,
        stream({ provider } = {}) {
            calls.push(provider ?? 'default');
            if (throwOn && throwOn(provider)) throw new Error('上游 503 unavailable');
            const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
            return (async function* generate() {
                yield { type: 'text-delta', text: reply };
            })();
        },
    };
}

/** 跑一次验收员评审（公共参数省得每条用例抄一遍）。 */
function reviewOnce(reply, { llm = null, contract = null, config = {} } = {}) {
    return reviewMilestoneEvidence({
        milestone: '某条验收',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 1',
        contract,
        llm: llm ?? countingLlm([reply]),
        config,
        logger: QUIET,
    });
}

test('★★ t85：失败原因①空回复 ⇒ 降级文案说清「空回复」', async () => {
    const review = await reviewOnce('');
    assert.equal(review.degraded, true, '★ 空回复必须标为「未评审」');
    assert.ok(review.reason.includes('空回复'), `★ 原因要说清是空回复（实际：${review.reason}）`);
});

test('★★ t85：失败原因②被 token 截断 ⇒ 降级文案说清「被 token 截断」', async () => {
    const review = await reviewOnce('{"verdict":"pass","reason":"证据支持');
    assert.equal(review.degraded, true, '★ 截断必须标为「未评审」');
    assert.ok(
        review.reason.includes('被 token 截断'),
        `★ 原因要说清是被截断（实际：${review.reason}）`,
    );
});

test('★★ t85：失败原因③形状不对（是 JSON 但不是 {verdict:…}）⇒ 降级文案说清「形状不对」', async () => {
    const review = await reviewOnce('我觉得还行吧');
    assert.equal(review.degraded, true, '★ 形状不对必须标为「未评审」');
    assert.ok(review.reason.includes('形状不对'), `★ 原因要说清是形状不对（实际：${review.reason}）`);
});

test('★★ t85：失败原因④结论词不在白名单 ⇒ 降级文案说清「结论词不在白名单」', async () => {
    const review = await reviewOnce('{"verdict":"maybe","reason":"拿不准"}');
    assert.equal(review.degraded, true, '★ 白名单外必须标为「未评审」');
    assert.ok(
        review.reason.includes('结论词不在白名单'),
        `★ 原因要说清是结论词不在白名单（实际：${review.reason}）`,
    );
});

test('★★ t85：四种坏法的降级文案**互不相同**（不再一律「不是合法 JSON」）', async () => {
    const heads = new Set();
    for (const reply of [
        '',
        '{"verdict":"pass","reason":"证据支持',
        '我觉得还行吧',
        '{"verdict":"maybe","reason":"拿不准"}',
    ]) {
        const review = await reviewOnce(reply);
        heads.add(review.reason.split('；模型最后返回')[0]);
    }
    assert.equal(heads.size, 4, '★ 四种坏法必须给出四段**互不相同**的原因文案');
});

test('★★ t85：解析器把四种坏法**分别报出来**（不是一律 null）', () => {
    assert.equal(parseReviewerVerdictDetailed('').failure, REVIEW_PARSE_FAILURES.EMPTY);
    assert.equal(
        parseReviewerVerdictDetailed('{"verdict":"pass","reason":"证据支持').failure,
        REVIEW_PARSE_FAILURES.TRUNCATED,
    );
    assert.equal(parseReviewerVerdictDetailed('我觉得还行吧').failure, REVIEW_PARSE_FAILURES.SHAPE);
    assert.equal(parseReviewerVerdictDetailed('{"verdict":"maybe"}').failure, REVIEW_PARSE_FAILURES.VERDICT);
    // ★ 旧的对外口径不许变：解析不出来仍然是 null（调用方按「未评审」处理）。
    assert.equal(parseReviewerVerdict('我觉得还行吧'), null);
    assert.equal(parseRubricVerdict('我觉得还行吧'), null);
});

test('★★ t85：两条解析器的 verdict 大小写口径**统一**（Pass 与 pass 行为一致）', async () => {
    for (const [text, expected] of [
        ['{"verdict":"Pass","reason":"ok"}', 'pass'],
        ['{"verdict":"PASS","reason":"ok"}', 'pass'],
    ]) {
        assert.equal(parseReviewerVerdictDetailed(text)?.verdict, expected, `reviewer 解析器：${text}`);
        assert.equal(parseRubricVerdictDetailed(text)?.verdict, expected, `rubric 解析器：${text}`);
    }
    // ★ 白名单不同是**故意**的（insufficient 在 rubric 那一路归 fail），但大小写口径一样。
    assert.equal(parseReviewerVerdictDetailed('{"verdict":"Insufficient"}')?.verdict, 'insufficient');
    assert.equal(parseRubricVerdictDetailed('{"verdict":"Insufficient"}')?.verdict, 'fail');
    // ★ 端到端也一致：rubric 那一路收到 "Pass" 照样认。
    const review = await reviewOnce('{"verdict":"Pass","reason":"够"}', {
        contract: { reviewRubric: { id: 'a1', claim: '测试全绿', rubric: ['测试全绿'] } },
    });
    assert.equal(review.degraded, false, '★ rubric 那一路也认 "Pass"');
    assert.equal(review.verdict, 'pass');
});

test('★★ t85：数组输入必须判为**无效**（不许切片把数组里的对象切出来当结论）', async () => {
    const reply = '[{"verdict":"pass","reason":"看起来很合规"}]';
    for (const detail of [parseReviewerVerdictDetailed(reply), parseRubricVerdictDetailed(reply)]) {
        assert.equal(detail.ok, false, '★ 数组不是合法结论');
        assert.equal(detail.failure, REVIEW_PARSE_FAILURES.SHAPE);
    }
    const review = await reviewOnce(reply);
    assert.equal(review.degraded, true, '★ 数组不许被当成 pass（那不是模型给的结论对象）');
    assert.ok(review.reason.includes('形状不对'), `★ 原因要说清（实际：${review.reason}）`);
});

test('★★ t85：降级时 reason 带**模型原文摘录**（降级文案附上模型返回的原文）', async () => {
    const raw = '模型先说一句：\n```json\n{"verdict":"pass","reason":"证据支';
    const review = await reviewOnce(raw);
    assert.equal(review.degraded, true);
    assert.ok(review.reason.includes('模型最后返回：'), '★ 降级文案必须附上模型原文');
    assert.ok(review.reason.includes('{"verdict":"pass"'), '★ 原文本身必须看得见');
    assert.equal(excerptModelText(''), '', '★ 没原文就没有摘录');
});

test('★★ t85：原文摘录**长度有固定上限**（固定长度 240 字，超长以**省略号**结尾）', async () => {
    const long = 'x'.repeat(REVIEW_RAW_EXCERPT_MAX + 500);
    const review = await reviewOnce(long);
    // ★ 固定长度：摘录 = 240 字 + 1 个省略号。
    assert.equal(excerptModelText(long).length, REVIEW_RAW_EXCERPT_MAX + 1, '★ 摘录长度必须是固定上限 + 省略号');
    assert.ok(review.reason.endsWith('…'), '★ 超长必须以省略号结尾');
    // ★ reason 总长有界（不许把整段原文无界拼进去）。
    assert.ok(
        review.reason.length <= 400,
        `★ reason 长度必须有界（实测 ${review.reason.length} 字，原文 ${long.length} 字）`,
    );
    assert.ok(review.reason.length < long.length, '★ 原文不许整段无界拼进 reason');
});

test('★★ t85：原文里的**换行与围栏**被压成一行（reason 不许多行、不许带围栏标记）', async () => {
    const raw = '模型先说一句：\n```json\n{"verdict":"pass","reason":"证据支';
    const review = await reviewOnce(raw);
    assert.equal((review.reason.match(/\n/gu) || []).length, 0, '★ 原文里的换行不许把 reason 撑成多行');
    assert.ok(!review.reason.includes('```'), '★ 围栏标记不许进 reason');
});

test('★★ t85：调用次数钉死（有效 1 次 / 解析失败 2 次 / 主+兜底 4 次 / 抛异常 2 次与 4 次）', async () => {
    const base = {
        milestone: '某条验收',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 1',
        logger: QUIET,
    };
    const twoRoutes = { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' } };

    // ① 有效 ⇒ 1 次且不降级。
    {
        const llm = countingLlm(['{"verdict":"pass","reason":"够"}']);
        const review = await reviewMilestoneEvidence({ ...base, llm });
        assert.equal(llm.calls.length, 1, '★ 有效结论不许重试（省 token）');
        assert.equal(review.degraded, false);
        assert.equal(review.verdict, 'pass');
    }
    // ② 解析失败 ⇒ 2 次（重试一次）。
    {
        const llm = countingLlm(['不是 JSON']);
        const review = await reviewMilestoneEvidence({ ...base, llm });
        assert.equal(llm.calls.length, 2, '★ 解析失败重试一次');
        assert.equal(review.degraded, true);
    }
    // ③ 主+兜底 ⇒ 4 次。
    {
        const llm = countingLlm(['不是 JSON']);
        const review = await reviewMilestoneEvidence({ ...base, llm, config: twoRoutes });
        assert.equal(llm.calls.length, 4, '★ 两条路线 × 每条两次 = 4 次');
        assert.equal(review.degraded, true);
    }
    // ④ 抛异常（单路线）⇒ 2 次（**原来只调 1 次就放弃**）。
    {
        const llm = countingLlm(['never'], { throwOn: () => true });
        const review = await reviewMilestoneEvidence({ ...base, llm });
        assert.equal(llm.calls.length, 2, '★ 抛异常也必须重试一次（不许只调一次就放弃）');
        assert.equal(review.degraded, true);
        assert.match(review.reason, /调用失败：上游 503 unavailable/u);
    }
    // ⑤ 抛异常（主+兜底）⇒ 4 次（与解析失败同一条链）。
    {
        const llm = countingLlm(['never'], { throwOn: () => true });
        const review = await reviewMilestoneEvidence({ ...base, llm, config: twoRoutes });
        assert.equal(llm.calls.length, 4, '★ 抛异常也必须走「重试 + 兜底」同一条链');
        assert.equal(review.degraded, true);
    }
});

test('★★ t85：主+兜底 4 次时的降级文案**逐字**钉死（原因 + 原文摘录）', async () => {
    const llm = countingLlm(['不是 JSON']);
    const review = await reviewMilestoneEvidence({
        milestone: '某条验收',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 1',
        llm,
        config: { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' } },
        logger: QUIET,
    });
    assert.equal(llm.calls.length, 4);
    assert.equal(review.degraded, true);
    assert.equal(
        review.reason,
        '验收员主路线与兜底路线都没给出有效结论（最后失败：返回的不是合法 JSON（形状不对：要的是 {verdict:…} 这个对象））'
        + '，这份证据没有经过有效评审；模型最后返回：不是 JSON',
        '★ 降级文案逐字钉死',
    );
});

test('★★ t85：抛异常但兜底成功 ⇒ 用兜底的结论（不降级）', async () => {
    const llm = countingLlm(['{"verdict":"pass","reason":"兜底答的"}'], { throwOn: (p) => p === 'p' });
    const review = await reviewMilestoneEvidence({
        milestone: '某条验收',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 1',
        llm,
        config: { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' } },
        logger: QUIET,
    });
    assert.equal(llm.calls.length, 3, '★ 主路线抛错 → 重试一次 → 换兜底（兜底一次就成）');
    assert.equal(review.degraded, false);
    assert.equal(review.provider, 'f');
    assert.equal(review.reason, '兜底答的');
});

test('★★ t85：验收员挂掉时**不落完成**这条闸不许被放宽（失败面收口 ≠ 放宽口径）', async () => {
    // ★ 语义型里程碑在验收员挂掉时**不落完成**是设计如此（未评审 ≠ 通过）：
    //   本单只把「为什么没评审」说清楚、把机器判据那条路走通，不许顺手放宽。
    const review = await reviewOnce('我觉得还行吧');
    assert.equal(review.degraded, true, '★ 没评审成功就不许当成评过了');
    assert.equal(review.verdict, 'pass', '★ 降级只影响「有没有评审」，不改硬证据那一层');
    assert.ok(review.reason.includes('没有经过有效评审'), '★ 但必须如实说「没经过有效评审」');
});

// ══════════════════════════════════════════════════════════════════════════
// t137：**豁免了验收却收不了尾** —— 显式豁免必须是能收尾的合法出口
//
// 施工总纲 §4.2.3③ 明写：「全部做完 **或 goal_milestone.waive 显式豁免** ⇒ 可以收尾」。
// 真缺陷（t135 复现）：declare → milestone.add → waive（ok=true，账本有 accept(checked:false)
// + deviation）⇒ 契约里那条仍是 waived:false ⇒ complete 报「验收还没做完…那条还没完成」。
// ══════════════════════════════════════════════════════════════════════════

/** t137：带 canonical 里程碑的契约（canonical 形状 = milestones[] + 子验收条目）。 */
const T137_MILESTONES = [
    {
        id: 'm1',
        title: '导出入口',
        acceptance: [{
            id: 'a1',
            claim: '点导出能出文件',
            checks: [{ id: 'c1', kind: 'command', command: 'node --version', expect: { exit: 0 } }],
            judge: 'machine',
            rubric: [],
        }],
    },
    {
        id: 'm2',
        title: '导出格式',
        acceptance: [{
            id: 'a2',
            claim: '导出格式支持 CSV',
            checks: [{ id: 'c2', kind: 'command', command: 'node --version', expect: { exit: 0 } }],
            judge: 'machine',
            rubric: [],
        }],
    },
];

/** t137：起一套真工具（宿主批准一律通过 —— 豁免本身要批准，那是另一条闸的用例）。 */
function t137Tools(ledger, extra = {}) {
    return buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'v24.15.0', failureKind: 'ok' }),
        reviewEvidence: fakeReviewer({ verdict: 'pass', reason: 't137 默认通过' }),
        ...extra,
    });
}

/** t137：declare 一个带 canonical 里程碑的契约。 */
async function t137Declare(defs, sessionId) {
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: 't137：豁免要能收尾',
        milestones: T137_MILESTONES,
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);
    return exec;
}

test('★★★ t137 ①：waive 一条验收条目后 ⇒ 契约里体现「已豁免」，且 complete **能成功收尾**', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t137Tools(ledger);
    const exec = await t137Declare(defs, 's-t137-a');

    const waived = await toolOf(defs, 'goal_milestone').execute({
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    }, exec);
    assert.equal(waived?.ok, true, `豁免必须成功：${String(waived?.message ?? '')}`);

    // ①a：canonical 条目要体现「已豁免」（不是靠猜、也不是只看账本）
    const afterWaive = await ledger.read('s-t137-a');
    const entry = afterWaive.milestones
        .find((one) => one.id === 'm1')
        .acceptance.find((one) => one.id === 'a1');
    assert.equal(entry.waived, true, '★ canonical 验收条目必须带 waived:true（以前恒 false ⇒ 收尾闸看不见）');
    assert.equal(entry.done, false, '★ 豁免**不算 done**（don≠waived：面板不能把豁免说成做完了）');

    // ② 先把另一条做完（这样「只剩豁免那条」是唯一的未完成项）
    const accepted = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', milestoneId: 'm2', acceptanceId: 'a2',
    }, exec);
    assert.equal(accepted?.ok, true, `m2/a2 必须能判完成：${String(accepted?.message ?? '')}`);

    // ③ 收尾必须成功（以前这里被拒：「验收还没做完（还差 1 个里程碑）」）
    const completed = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '豁免了 m1/a1（判据写错），m2/a2 已做完',
    }, exec);
    assert.equal(completed?.ok, true, `★ 豁免是合法出口 ⇒ 收尾必须成功（实际：${String(completed?.message ?? '')}）`);
});

test('★★★ t137 ②：对照组 —— 没 waive 就 complete ⇒ **照旧被拦**，并点名还差哪条', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t137Tools(ledger);
    const exec = await t137Declare(defs, 's-t137-b');

    const completed = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '什么都没做就想收尾，应该被拦下来',
    }, exec);
    assert.equal(completed?.ok, false, '★ 没做完也没豁免 ⇒ 必须拦住（这条闸不许放宽）');
    const message = String(completed?.message ?? '');
    assert.match(message, /验收还没做完/u, `★ 拒绝理由要说清是验收没做完（实际：${message}）`);
    // 点名：那一条验收（老形状投影的叶子 id = 验收条目 id）+ 它挂在哪条里程碑下（标题）
    assert.match(message, /a1/u, `★ 要点名还差哪一条验收（实际：${message}）`);
    assert.match(message, /点导出能出文件/u, `★ 要点名那一条的内容（实际：${message}）`);
    assert.match(message, /导出入口/u, `★ 要点名它挂在哪条里程碑下（实际：${message}）`);
});

test('★★ t137 ③：已 done 的条目不受豁免影响（豁免一条不许把别的条目的勾冲掉）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t137Tools(ledger);
    const exec = await t137Declare(defs, 's-t137-c');

    const accepted = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', milestoneId: 'm2', acceptanceId: 'a2',
    }, exec);
    assert.equal(accepted?.ok, true, `先做完 m2/a2：${String(accepted?.message ?? '')}`);

    const waived = await toolOf(defs, 'goal_milestone').execute({
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    }, exec);
    assert.equal(waived?.ok, true, `豁免 m1/a1：${String(waived?.message ?? '')}`);

    const contract = await ledger.read('s-t137-c');
    const doneEntry = contract.milestones
        .find((one) => one.id === 'm2')
        .acceptance.find((one) => one.id === 'a2');
    assert.notEqual(doneEntry.waived, true, '★ 已做完的那条不许被标成豁免');
    const waivedEntry = contract.milestones
        .find((one) => one.id === 'm1')
        .acceptance.find((one) => one.id === 'a1');
    assert.equal(waivedEntry.waived, true, '★ 被豁免的那条带 waived:true');
    // ★ 已做完那一条的勾选态**没被豁免冲掉**：账本里它的 accept(checked:true) 还在，
    //   而且收尾能过（豁免那条放行 + 做完那条放行 ⇒ 两条都不是「未完成」）。
    const entries = await ledger.history('s-t137-c');
    assert.ok(
        entries.some((one) => one.kind === 'accept' && one.accept?.acceptance === 'a2' && one.accept?.checked === true),
        '★ 已做完那一条的 accept(checked:true) 不许丢',
    );
    const completed = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '一条做完、一条显式豁免，两条都合法',
    }, exec);
    assert.equal(completed?.ok, true, `★ 做完的 + 豁免的 ⇒ 收尾必须成功（实际：${String(completed?.message ?? '')}）`);
});

test('★★ t137 ④：豁免后的既有留痕（accept(checked:false) + deviation）一条都不许丢', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t137Tools(ledger);
    const exec = await t137Declare(defs, 's-t137-d');

    const waived = await toolOf(defs, 'goal_milestone').execute({
        action: 'waive', milestoneId: 'm1', acceptanceId: 'a1', reason: '这条判据本身写错了，本轮不做',
    }, exec);
    assert.equal(waived?.ok, true, `豁免必须成功：${String(waived?.message ?? '')}`);

    const entries = await ledger.history('s-t137-d');
    assert.ok(
        entries.some((one) => one.kind === 'accept' && one.accept?.checked === false && one.accept?.exitCode === -1),
        '★ 豁免的 accept(checked:false, exitCode:-1) 留痕不许丢',
    );
    assert.ok(entries.some((one) => one.kind === 'deviation'), '★ 偏差单不许丢');
});

test('★★ t137 ⑤：没给 acceptanceId（整条里程碑豁免）⇒ 它底下每条验收都标「已豁免」，收尾照旧能过', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = t137Tools(ledger);
    const exec = { agent: { session: { id: 's-t137-e' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: 't137：整条里程碑豁免也要能收尾',
        milestones: [{
            id: 'm1',
            title: '导出入口',
            acceptance: [
                { id: 'a1', claim: '点导出能出文件', judge: 'machine', checks: [{ id: 'c1', kind: 'command', command: 'node --version', expect: { exit: 0 } }], rubric: [] },
                { id: 'a2', claim: '导出文件名带日期', judge: 'machine', checks: [{ id: 'c2', kind: 'command', command: 'node --version', expect: { exit: 0 } }], rubric: [] },
            ],
        }],
    }, exec);
    assert.equal(declared?.ok, true, `声明必须成功：${String(declared?.message ?? '')}`);

    const waived = await toolOf(defs, 'goal_milestone').execute({
        action: 'waive', milestoneId: 'm1', reason: '这条里程碑整体判据写错了，整条豁免',
    }, exec);
    assert.equal(waived?.ok, true, `整条里程碑豁免必须成功：${String(waived?.message ?? '')}`);

    const contract = await ledger.read('s-t137-e');
    const entries = contract.milestones.find((one) => one.id === 'm1').acceptance;
    assert.deepEqual(entries.map((one) => one.waived), [true, true], '★ 整条豁免 ⇒ 底下每条都带 waived:true');

    const completed = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'complete', reason: '整条里程碑已显式豁免，没有别的未完成项',
    }, exec);
    assert.equal(completed?.ok, true, `★ 整条豁免也是合法出口 ⇒ 收尾必须成功（实际：${String(completed?.message ?? '')}）`);
});
