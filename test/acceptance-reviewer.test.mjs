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
    RUBRIC_HISTORY_EVIDENCE_MAX,
    RUBRIC_REVIEW_HISTORY_LIMIT,
    buildReviewerSystemPrompt,
    buildReviewerUserPrompt,
    buildRubricReviewPrompt,
    describeContract,
    excerptModelText,
    parseReviewerVerdict,
    parseReviewerVerdictDetailed,
    parseRubricVerdict,
    parseRubricVerdictDetailed,
    reviewMilestoneEvidence,
    rubricReviewHistoryOf,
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
    assert.match(seen.system ?? '', /不能否决这条验收条目本身/u, '★ 权力边界：不许否决用户的条件');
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
        /不能否决这条验收条目本身/u,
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
    assert.match(prompt, /这条验收条目的原文：A 真的能跑/u, '★ 老口径不变');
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

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t36：冻结判据模型验收 —— 把**提交的证据**和**前几轮评审记录**交给评审员，钉住跨次一致性
// ═══════════════════════════════════════════════════════════════════════════

/** 一条 judge=model + 冻结 rubric 的验收（无 machine checks ⇒ 以前 checkSummary/output 全空）。 */
const T36_FROZEN_MILESTONES = [{
    id: 'm1',
    title: '导出按钮能出文件',
    acceptance: [{
        id: 'a1',
        claim: '点导出能出文件',
        judge: 'model',
        rubric: ['导出命令真的被执行并成功', '输出里能读到导出文件的路径'],
        checks: [],
    }],
}];

const T36_EXEC = { agent: { session: { id: 's-t36' } } };

async function t36Declare(ledger) {
    const declare = toolOf(buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
    const declared = await declare.execute({
        action: 'declare', objective: 't36 冻结判据评审', milestones: T36_FROZEN_MILESTONES,
    }, T36_EXEC);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
}

/** 拦 prompt 的假评审：每次记录 llm 实际收到的 system/user，按给定序列回复。 */
function t36CannedLlm(replies, captures) {
    let i = 0;
    return {
        stream: (request) => {
            captures.push({
                system: String(request?.system ?? ''),
                user: String(request?.messages?.[0]?.content?.[0]?.text ?? ''),
            });
            const reply = replies[Math.min(i, replies.length - 1)];
            i += 1;
            return (async function* generate() {
                yield { type: 'text-delta', text: reply };
                yield { type: 'finish', reason: { kind: 'stop' } };
            })();
        },
    };
}

const T36_CFG = { provider: 'p', model: 'm', timeoutMs: 5000, budgetMs: 5000 };

test('★★★ t36 反证①：提交的证据原文出现在评审员输入里（真调 reviewMilestoneEvidence，拦 prompt 验证）', async () => {
    const captures = [];
    const llm = t36CannedLlm(['{"verdict":"pass","reason":"证据已回应两条判据"}'], captures);
    await reviewMilestoneEvidence({
        milestone: '点导出能出文件',
        evidence: '',
        exitCode: 0,
        output: '',
        contract: { reviewRubric: { id: 'a1', claim: '点导出能出文件', rubric: ['导出命令真的被执行并成功', '输出里能读到导出文件的路径'] } },
        llm,
        config: T36_CFG,
        logger: QUIET,
        submittedEvidence: 'SUB-1：运行 node src/export.js 退出码 0，stdout=exported C:/tmp/out.csv',
    });
    assert.equal(captures.length, 1, '应调一次评审');
    assert.ok(captures[0].user.includes('SUB-1：运行 node src/export.js 退出码 0，stdout=exported C:/tmp/out.csv'), '★ 提交的证据原文必须出现在评审员 user prompt 里');
    assert.ok(captures[0].user.includes('提交的证据'), '★ prompt 要有「提交的证据」一节');
    // ★★★ t39（F1）：system 与 user 用同一句判定口径 —— 「有材料时照样可否决」写死；
    //   「没有材料时只能判不过」只是「没有材料」这一格的结论（不是「有证据就不好判不过」的许可闸句式）。
    const JUDGE_INPUT_RULE = '有机器检查时：按机器检查结果 + 提交的证据一起判；没有机器检查时：按提交的证据逐条判（**证据不支持某一条照样判不过，并点名是第几条**）；连机器检查和提交的证据都没有时，才只能判「不过」并点名缺的是哪几条；';
    assert.ok(captures[0].user.includes(JUDGE_INPUT_RULE), '★ user prompt 要逐字含新的判定口径（有材料仍否定；无材料才只能不过）');
    assert.ok(captures[0].system.includes(JUDGE_INPUT_RULE), '★ system 要逐字含同一句判定口径');
    assert.ok(captures[0].user.includes('照样判不过'), '★ user prompt 钉住「有材料时仍可否决」');
    assert.ok(captures[0].system.includes('照样判不过'), '★ system 钉住「有材料时仍可否决」');
    assert.equal(captures[0].system.includes('才可以判「不过」'), false, '★ 旧措辞（才可以判不过）不许再出现');
    assert.equal(captures[0].user.includes('才可以判「不过」'), false, '★ user prompt 也不许再出现旧措辞');
    assert.ok(captures[0].system.includes('有材料时同样按标准判'), '★ system 保留「有材料也照标准判」的句子，与「差一条读数→fail」不打架');
});

test('★★★ t36 端到端：goal_milestone accept 的 evidence 透传给评审员（以前被静默丢弃）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    await t36Declare(ledger);
    const seen = {};
    const fake = fakeReviewer({ verdict: 'insufficient', reason: '【rubric 2】输出里没有导出路径' }, seen);
    const accept = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true, ledger, reviewEvidence: fake,
    }), 'goal_milestone');
    const result = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
        evidence: '我提交的证据原文：node src/export.js 退出码 0，stdout=exported /tmp/out.csv',
    }, T36_EXEC);
    assert.equal(result.ok, false, '评审说不过 ⇒ 不算完成');
    assert.equal(seen.input?.submittedEvidence?.includes('我提交的证据原文：node src/export.js 退出码 0'), true,
        `★ 评审入口必须拿到提交的证据原文（实际：${JSON.stringify(seen.input?.submittedEvidence)}）`);
    assert.equal(seen.input?.evidence, '', '★ 机器检查摘要仍为空（checks=[]）—— 以前这就是评审员唯一能看到的');
    assert.ok(Array.isArray(seen.input?.reviewHistory), '★ 首轮 reviewHistory 必须是数组（空数组，不伪造）');
    assert.equal(seen.input.reviewHistory.length, 0, '★ 首轮不该有历史');
});

test('★★★ t36：契约里那条的 evidence 缺省兜底（调用方没传 evidence 时用契约里的）', async () => {
    // 契约里这条验收条目自带 evidence；调用方 accept 时不传 evidence ⇒ 评审员看到的应是契约里那条的 evidence。
    const ledger = createLedger(memoryLedgerPort());
    const declare = toolOf(buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
    const declared = await declare.execute({
        action: 'declare', objective: 't36 契约 evidence 兜底',
        milestones: [{
            id: 'm1',
            title: '导出按钮能出文件',
            acceptance: [{
                id: 'a1', claim: '点导出能出文件', judge: 'model',
                rubric: ['导出命令真的被执行并成功'], checks: [],
                evidence: 'CONTRACT-EVIDENCE：契约里这条自带的 evidence 原文',
            }],
        }],
    }, T36_EXEC);
    assert.equal(declared.ok, true, `声明必须成功（${declared.message}）`);
    const seen = {};
    const fake = fakeReviewer({ verdict: 'insufficient', reason: '【rubric 1】缺读数' }, seen);
    const accept = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true, ledger, reviewEvidence: fake,
    }), 'goal_milestone');
    // 不传 evidence：callerEvidence='' ⇒ 用契约里那条的 evidence。
    await accept.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, T36_EXEC);
    assert.equal(typeof seen.input?.submittedEvidence, 'string', '缺省时也带字段（字符串）');
    assert.equal(seen.input?.submittedEvidence, 'CONTRACT-EVIDENCE：契约里这条自带的 evidence 原文',
        '★ 调用方没传 evidence ⇒ 评审员看到的是契约里那条的 evidence');
    // 对照：两边都没有 ⇒ 空串（不编造），且没证据时评审仍 fail 带序号（见反证⑤）。
    const ledger2 = createLedger(memoryLedgerPort());
    await t36Declare(ledger2);
    const seen2 = {};
    const accept2 = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true, ledger: ledger2, reviewEvidence: fakeReviewer({ verdict: 'insufficient', reason: '【rubric 1】缺读数' }, seen2),
    }), 'goal_milestone');
    await accept2.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, T36_EXEC);
    assert.equal(seen2.input?.submittedEvidence, '', '契约里也没有 evidence ⇒ 空串（不编造）');
});

test('★★★ t36 反证②：第二轮输入里有上一轮的 failedRubric 与理由（真走两轮：第一轮拒 → 第二轮评审材料带历史）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    await t36Declare(ledger);
    const seen = [];
    const fake = async (input) => {
        seen.push(input);
        if (seen.length === 1) return { verdict: 'insufficient', reason: '【rubric 2】输出里没有导出路径' };
        return { verdict: 'pass', reason: '第二轮证据补上了路径' };
    };
    const accept = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true, ledger, reviewEvidence: fake,
    }), 'goal_milestone');
    const first = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
        evidence: '第一轮证据：exported 成功但没有打印路径',
    }, T36_EXEC);
    assert.equal(first.ok, false, '第一轮必须被拒');
    assert.deepEqual(first.rubricFailed, [2], '第一轮 failedRubric=[2]');

    const second = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
        evidence: '第二轮证据：exported 成功，路径=/tmp/out.csv',
    }, T36_EXEC);
    assert.equal(second.ok, true, `第二轮应通过（实际：${second.message}）`);
    assert.equal(seen.length, 2, '评审被调两次');
    const hist = seen[1].reviewHistory;
    assert.ok(Array.isArray(hist) && hist.length >= 1, '★ 第二轮必须有上一轮的历史');
    const last = hist[hist.length - 1];
    assert.deepEqual(last.failedRubric, [2], '★ 上一轮判不过的序号要进入评审材料（从 reject 记录解析）');
    assert.ok(String(last.reason).includes('【rubric 2】') && String(last.reason).includes('输出里没有导出路径'),
        `★ 上一轮的理由要进入评审材料（实际：${last.reason}）`);
    assert.ok(String(last.evidenceSummary).includes('第一轮证据：exported 成功但没有打印路径'),
        `★ 当时的证据（记录里存的那份）要进入评审材料（实际：${last.evidenceSummary}）`);
    // 第一条记录的账本 reject 记录可从账本读出（可回溯、无第二份真相）。
    const entries = await ledger.history('s-t36');
    const rejects = entries.filter((one) => one?.kind === 'reject');
    assert.equal(rejects.length, 1, '账本里有一条 reject');
    assert.equal(rejects[0].accept?.evidence, '第一轮证据：exported 成功但没有打印路径', '★ 账本 reject 记录里记的就是当时提交的证据（下一轮的来源）');
    assert.ok(String(rejects[0].reason).includes('【rubric 2】'), '★ 账本 reject 理由带 rubric 序号');
});

test('★★★ t36 反证③：一致性规则写进评审员 system 与 user 提示词', () => {
    // 通过真实评审调用抓 system（RUBRIC_REVIEW_SYSTEM 未导出 —— 用 fakeLlm 拿实物）。
    return (async () => {
        const captures = [];
        const llm = t36CannedLlm(['{"verdict":"pass","reason":"ok"}'], captures);
        await reviewMilestoneEvidence({
            milestone: '点导出能出文件', evidence: '', exitCode: 0, output: '',
            contract: { reviewRubric: { id: 'a1', claim: '点导出能出文件', rubric: ['判据一'] } },
            llm, config: T36_CFG, logger: QUIET,
            submittedEvidence: '证据',
            reviewHistory: [{ failedRubric: [1], reason: '【rubric 1】缺可观察读数', evidenceSummary: '旧证据' }],
        });
        const sys = captures[0].system;
        const user = captures[0].user;
        assert.ok(sys.includes('上一次已经判「过」的判据：如果没有新证据 / 材料变化，不得无故改判不过'), '★ system 写上轮过→无新证据不得无故改判不过');
        assert.ok(sys.includes('上一次判「不过」的判据：本次提交的新证据如果直接回应了它，应当改判为「过」'), '★ system 写上轮不过→新证据直接回应应改判过');
        assert.ok(sys.includes('必须逐条判断，给出不过的序号（failed）'), '★ system 写逐条判断并给序号');
        assert.ok(sys.includes('只允许引用冻结判据清单里的序号，不得新增、改写或合并判据'), '★ system 写只许引用冻结 rubric 序号');
        assert.ok(user.includes('一致性规则（必须遵守，同一验收条目的历次评审要前后一致）'), '★ user prompt 也要带一致性规则');
        assert.ok(user.includes('只允许引用上面冻结判据清单里的序号'), '★ user prompt 写只许引用冻结序号');
        // 历史存在时 user 里有「前几次评审记录」一节；首轮（无历史）不出现。
        assert.ok(user.includes('前几次评审记录'), '★ 有历史 ⇒ 出现「前几次评审记录」一节');
        const captures2 = [];
        await reviewMilestoneEvidence({
            milestone: '点导出能出文件', evidence: '', exitCode: 0, output: '',
            contract: { reviewRubric: { id: 'a1', claim: '点导出能出文件', rubric: ['判据一'] } },
            llm: t36CannedLlm(['{"verdict":"pass","reason":"ok"}'], captures2), config: T36_CFG, logger: QUIET,
            submittedEvidence: '证据',
        });
        assert.equal(captures2[0].user.includes('前几次评审记录'), false, '★ 首轮无历史 ⇒ 不出现「前几次评审记录」（不伪造）');
    })();
});

test('★★★ t36 反证④：首轮无历史时不伪造历史（buildRubricReviewPrompt 直接调用）', () => {
    const prompt = buildRubricReviewPrompt({
        claim: '点导出能出文件', rubric: ['判据一', '判据二'], checkSummary: '', output: '',
        submittedEvidence: '这次证据',
    });
    assert.equal(prompt.includes('前几次评审记录'), false, '★ 没有 history ⇒ prompt 里没有历史这一节');
    assert.ok(prompt.includes('这次证据'), '★ 提交的证据在 prompt 里');
    assert.ok(prompt.includes('(未提交证据)') === false, '有证据时不该显示未提交');
    const noEvidence = buildRubricReviewPrompt({ claim: 'c', rubric: ['r'] });
    assert.ok(noEvidence.includes('(未提交证据)'), '★ 没提交证据 ⇒ 明确写「未提交证据」而不是编一份');
    assert.equal(noEvidence.includes('前几次评审记录'), false, '首轮仍无历史');
});

test('★★★ t36 反证⑤：没提交证据时行为与现在一致（fail 带序号，不静默通过）', async () => {
    // 真调评审员（假 llm 给出 fail）—— 没有 evidence，仍必须 fail 且带 rubric 序号。
    const seen = {};
    const ledger = createLedger(memoryLedgerPort());
    await t36Declare(ledger);
    const accept = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true, ledger,
        reviewEvidence: fakeReviewer({ verdict: 'insufficient', reason: '【rubric 1】缺可观察读数' }, seen),
    }), 'goal_milestone');
    const result = await accept.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, T36_EXEC);
    assert.equal(result.ok, false, '★ 没提交证据 + 评审不过 ⇒ 必须 fail（不静默通过）');
    assert.deepEqual(result.rubricFailed, [1], '★ 仍带 rubric 序号');
    assert.ok(String(result.message).includes('【rubric 1】'), '★ 拒绝理由带序号');
});

test('★★★ t36 历史最多取最近 3 轮（按时间从早到晚，越旧越早被丢），首轮/无匹配返回空', async () => {
    // 走真链路三轮拒 + 第四轮看历史：应只带最近 3 条 reject（3 条全在 N=3 内）。
    const ledger = createLedger(memoryLedgerPort());
    await t36Declare(ledger);
    const seen = [];
    let n = 0;
    const fake = async (input) => {
        seen.push(input);
        n += 1;
        if (n <= 4) return { verdict: 'insufficient', reason: `【rubric 1】第${n}轮也没过` };
        return { verdict: 'pass', reason: 'ok' };
    };
    const accept = toolOf(buildGoalToolDefinitions({
        downgradeApproved: async () => true, ledger, reviewEvidence: fake,
    }), 'goal_milestone');
    for (let i = 1; i <= 5; i += 1) {
        await accept.execute({
            action: 'accept', milestoneId: 'm1', acceptanceId: 'a1',
            evidence: `第${i}轮提交的证据-${i}`,
        }, T36_EXEC);
    }
    // 第 5 轮之前有 4 条 reject → 最多取最近 3 条（第 2/3/4 轮），第 1 轮被丢。
    const hist = seen[4].reviewHistory;
    assert.equal(hist.length, RUBRIC_REVIEW_HISTORY_LIMIT, `最多取 ${RUBRIC_REVIEW_HISTORY_LIMIT} 轮（实际 ${hist.length}）`);
    assert.ok(hist.every((one) => String(one.reason).includes('第')), '每条都有理由');
    assert.ok(hist.some((one) => String(one.reason).includes('第2轮也没过')), '第二轮在历史里');
    assert.ok(hist.some((one) => String(one.reason).includes('第4轮也没过')), '第四轮（最近一次）在历史里');
    assert.equal(hist.some((one) => String(one.reason).includes('第1轮也没过')), false, '第一轮被最近的 3 条挤掉');
});

test('★★★ t36 历史解析兜底：reject 记录没有结构化 failedRubric 字段时从 reason 的【rubric …】标记解析', () => {
    const history = [
        { kind: 'reject', accept: { acceptance: 'a1', evidence: '旧证据A' }, reason: '【rubric 1,3】没证明：缺两个读数' },
        { kind: 'reject', accept: { acceptance: 'a2', evidence: '别的条目的证据' }, reason: '【rubric 2】不是这条的' },
        { kind: 'accept', accept: { acceptance: 'a1', evidence: '通过' }, reason: '通过' },
    ];
    const out = rubricReviewHistoryOf(history, { acceptanceId: 'a1' });
    assert.equal(out.length, 1, '只取同一 acceptanceId 的 reject（不拿别的条目、不拿 accept）');
    assert.deepEqual(out[0].failedRubric, [1, 3], '从【rubric 1,3】标记解析出序号');
    assert.ok(out[0].reason.includes('缺两个读数'), '理由原文保留');
    assert.equal(out[0].evidenceSummary, '旧证据A', '证据摘要来自 reject 记录的 accept.evidence');
    // 结构化字段：**前向兼容**（现有 reject 记录不写 failedRubric 字段；若将来记录带了就优先用它）——
    // 与 critic.js 里的注释口径一致，不算第二份真相。
    const structured = rubricReviewHistoryOf([
        { kind: 'reject', failedRubric: [2], accept: { acceptance: 'a1', evidence: 'e' }, reason: '结构化序号' },
    ], { acceptanceId: 'a1' });
    assert.deepEqual(structured[0].failedRubric, [2], '若记录带结构化 failedRubric 字段则优先用它（前向兼容）');
    // 首轮 / 无匹配 ⇒ 空（不伪造）
    assert.deepEqual(rubricReviewHistoryOf([], { acceptanceId: 'a1' }), []);
    assert.deepEqual(rubricReviewHistoryOf([{ kind: 'declare' }], { acceptanceId: 'a1' }), []);
});

test('★★★ t39 O1：RUBRIC_HISTORY_EVIDENCE_MAX=240 —— ≥241 字的证据摘要截断到 240 + 「…」；≤240 不截断', () => {
    assert.equal(RUBRIC_HISTORY_EVIDENCE_MAX, 240, '证据摘要上限常量是 240');
    const long = 'A'.repeat(300);
    const outLong = rubricReviewHistoryOf([
        { kind: 'reject', accept: { acceptance: 'a1', evidence: long }, reason: '【rubric 1】太长' },
    ], { acceptanceId: 'a1' });
    const summary = outLong[0].evidenceSummary;
    assert.equal(summary.length, RUBRIC_HISTORY_EVIDENCE_MAX + 1, '摘要 = 240 字 + 省略号（241 字符）');
    assert.equal(summary, `${'A'.repeat(240)}…`, '截断到前 240 字符并加「…」');
    assert.equal(summary.endsWith('…'), true, '结尾带省略号');
    // 边界：正好 240 不截断；241 截成 240+…
    const exact = rubricReviewHistoryOf([
        { kind: 'reject', accept: { acceptance: 'a1', evidence: 'B'.repeat(240) }, reason: '【rubric 1】刚好' },
    ], { acceptanceId: 'a1' });
    assert.equal(exact[0].evidenceSummary, 'B'.repeat(240), '正好 240 字不截断（无省略号）');
    const over = rubricReviewHistoryOf([
        { kind: 'reject', accept: { acceptance: 'a1', evidence: 'C'.repeat(241) }, reason: '【rubric 1】超一字' },
    ], { acceptanceId: 'a1' });
    assert.equal(over[0].evidenceSummary, `${'C'.repeat(240)}…`, '241 字 ⇒ 240 + 「…」');
});

test('★★★ t39 O2：历史节文案不名不副实 —— 用「当时的证据（记录里存的那份）」，不称旧记录为「当时提交的证据摘要」', () => {
    const prompt = buildRubricReviewPrompt({
        claim: '点导出能出文件', rubric: ['判据一'],
        submittedEvidence: '本次提交的证据',
        reviewHistory: [{
            failedRubric: [1], reason: '【rubric 1】旧记录（当时这个字段存的是 checkSummary||claim）',
            evidenceSummary: '旧记录里存的 checkSummary 或 claim',
        }],
    });
    assert.ok(prompt.includes('当时的证据（记录里存的那份；新记录为提交的证据原文，旧记录可能为当时的检查摘要/验收文字）：'),
        '★ 历史节用「当时的证据（记录里存的那份）」标签（对新旧记录都准确）');
    assert.ok(prompt.includes('旧记录里存的 checkSummary 或 claim'), '旧记录里存的那份文字照样给评审员看');
    assert.equal(prompt.includes('当时提交的证据摘要'), false, '★ 不再把旧记录的证据称作「当时提交的证据摘要」');
    // 新记录仍称「提交的证据」（这一节讲的是本次提交的原文）。
    assert.ok(prompt.includes('提交的证据（调用方这次随验收提交的 evidence 原文'), '本次提交的证据一节照旧叫「提交的证据」');
});
