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
import { createLedger, memoryLedgerPort, waitingHumanOf, reduceGoalState } from '../src/ledger.js';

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
 * 造一个假「每会话固定验收员子代理」（controller 形状）：把这一轮该回的话原样交出，
 * 并记下**它实际收到什么**。请求形状 = controller.review({ parent, prompt, signal? })，
 * prompt = 系统提示词 + '\n\n' + 用户提示词（固定验收员拿到的是整段 prompt）。
 *
 * @param {string} reply 验收员这一轮要「回」的文本（JSON 或坏格式都行）。
 * @param {{system?: string, user?: string}} seen 用来回填实际收到的提示词与请求键。
 * @returns {{review: Function}}
 */
function fakeFixedReviewer(reply, seen = {}) {
    return {
        async review(request) {
            const prompt = String(request?.prompt ?? '');
            seen.prompt = prompt;
            seen.parent = request?.parent;
            seen.signal = request?.signal;
            seen.requestKeys = request && typeof request === 'object' ? Object.keys(request).sort() : [];
            seen.maxTokens = request?.maxTokens;
            seen.hasMaxTokensKey = Boolean(request && Object.prototype.hasOwnProperty.call(request, 'maxTokens'));
            const markers = ['\n\n这条里程碑的原文：', '\n\n这条验收条目的原文：', '\n\n这条验收要证明的是：'];
            let cut = -1;
            for (const marker of markers) {
                const at = prompt.indexOf(marker);
                if (at >= 0 && (cut < 0 || at < cut)) cut = at;
            }
            seen.system = cut >= 0 ? prompt.slice(0, cut) : prompt;
            seen.user = cut >= 0 ? prompt.slice(cut + 2) : '';
            return {
                ok: true, degraded: false, text: reply, stopReason: 'completed', error: null,
                identity: {
                    parentSessionId: 'test-parent', childId: 'child-test', name: 'reviewer', label: '里程碑验收员',
                    provider: 'spawn', presetId: 'dsh-goal-contract-reviewer',
                    created: false, reused: true, coldRestore: true, persisted: true,
                },
                messageId: 'msg-test', transport: 'send', aborted: false,
            };
        },
    };
}

/** 造一个「会计数/可抛错」的假固定验收员（按调用序号回预设回复）。 */
function countingFixedReviewer(replies, { throwOn = null } = {}) {
    const calls = [];
    return {
        calls,
        async review(request) {
            calls.push(request);
            if (throwOn && throwOn(calls.length)) throw new Error('上游 503 unavailable');
            const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
            return {
                ok: true, degraded: false, text: reply, stopReason: 'completed', error: null,
                identity: { parentSessionId: 'test-parent', childId: 'child-test', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                messageId: 'msg-test', transport: 'send', aborted: false,
            };
        },
    };
}

test('★ 行为：喂一段与验收条件无关的证据，验收员返回 insufficient（不是 pass）', async () => {
    const seen = {};
    const reviewer = fakeFixedReviewer('{"verdict":"insufficient","reason":"证据是版本号，证明不了浮窗行为"}', seen);

    const review = await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭，也能手动关',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        reviewer,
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
        reviewer: fakeFixedReviewer('{"verdict":"pass","reason":"够"}', seen),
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
    // ★★ 0.5.7：模型调用改由每会话固定的 reviewer 子代理完成 —— 传给它的只有 parent + 整段 prompt；
    //   不再传 maxTokens / timeout / budget / temperature（不设输出上限、不设自动超时/预算）。
    assert.deepEqual(seen.requestKeys, ['parent', 'prompt'], '★ 固定验收员这一轮只收到 parent + prompt（没有 maxTokens/timeout/budget）');
    assert.equal(seen.hasMaxTokensKey, false, '★ 验收员调用不再传 maxTokens（不设输出上限）');
    assert.equal(seen.maxTokens, undefined, '★ 没有 2048/4096 之类的输出上限');
    assert.equal(seen.requestKeys.includes('signal'), false, '★ 没有外部取消信号时不传 signal（不自建 AbortController）');
});

test('★ 行为：任意长度输出**全文原样**送入 —— 头、中、尾全保留，不再裁剪或写「中间省略」', () => {
    const head = 'TEST-NAME-AT-THE-TOP：这是最重要的那条断言';
    const middle = 'x'.repeat(8000);
    const tail = 'tests 79 / pass 79 / fail 0';
    const output = `${head}${middle}${tail}`;
    const prompt = buildReviewerUserPrompt({
        milestone: '某条验收',
        evidence: 'node --test',
        exitCode: 0,
        output,
    });

    assert.ok(prompt.includes(head), '★ 开头必须保留（测试名、关键断言都在开头）');
    assert.ok(prompt.includes(middle), '★ 中间整段都在（不再只留头尾）');
    assert.ok(prompt.includes(tail), '★ 结尾也要保留（汇总信息）');
    assert.ok(prompt.includes(output), '★ 输出原文完整进入 prompt（一字不少）');
    assert.doesNotMatch(prompt, /中间省略/u, '★ 不再裁剪、不再写「中间省略」');
});

test('★ 行为：超长输出（几万字）也原样全文送验收员，不截断不省略', () => {
    const huge = `HEAD-MARKER-${'Q'.repeat(60000)}-MIDDLE-MARKER-${'R'.repeat(60000)}-TAIL-MARKER`;
    const prompt = buildReviewerUserPrompt({
        milestone: '某条验收',
        evidence: 'node --test',
        exitCode: 0,
        output: huge,
    });
    assert.ok(prompt.includes(huge), '★ 超长输出全文都在 prompt 里');
    assert.doesNotMatch(prompt, /中间省略|省略 \d+ 字/u);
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
            reviewer: fakeFixedReviewer(reply),
            config: {},
            logger: QUIET,
        });
        assert.equal(review.degraded, true, `★ ${label} 时必须标为「未评审」，不许假装评过`);
        assert.match(review.reason, /未评审|不是合法 JSON|没有经过/u, `${label} 的理由要说清`);
    }
});

test('★ 行为：没有可用的固定验收员子代理时降级放行，但如实说「没经过评审」', async () => {
    const review = await reviewMilestoneEvidence({
        milestone: '某条验收',
        evidence: 'echo ok',
        exitCode: 0,
        output: 'ok',
        reviewer: null,
        config: {},
        logger: QUIET,
    });
    assert.equal(review.degraded, true);
    assert.equal(review.verdict, 'pass', '没有二审时不该阻断确定性证据');
    assert.match(review.reason, /没有经过验收员评审|没有可用的固定验收员/u);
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
        reviewer: fakeFixedReviewer('{"verdict":"pass","reason":"够"}', seen),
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

test('★ 人格：验收员与漂移评审员必须是两套提示词，不能共用；旧的 40 字截断说明已删', () => {
    const reviewer = buildReviewerSystemPrompt(null);
    assert.match(reviewer, /里程碑验收员/u);
    assert.doesNotMatch(reviewer, /目标漂移评审员/u, '★ 不许混用漂移评审员的人格');
    assert.match(reviewer, /"verdict":"pass\|insufficient\|needs-human"/u, '★ 三档 verdict 的 JSON 形状不变');
    assert.doesNotMatch(reviewer, /40 个字以内|不超过 40 字/u, '★ 旧输出上限时代的 reason 限长说明已删');
    assert.doesNotMatch(reviewer, /太长会把 JSON 截断/u, '★ 因输出上限而来的「会被截断」话术已删');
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
        reviewer: fakeFixedReviewer('{"verdict":"pass","reason":"够"}', seen),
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
    // ★★ 死锁修复③：回执必须叫模型**马上挂确认卡**（不是「等用户先发话」），且写清合法收口路径。
    const message = String(result.message ?? '');
    assert.ok(message.includes('goal_ask(action:"ask")'), `★ 回执必须要求立刻调 goal_ask 挂确认卡（实际：${message}）`);
    assert.ok(message.includes('goal_milestone(action:"accept"'), '★ 回执要写明用户确认后怎么记完成');
    assert.ok(message.includes('byUser:true'), '★ 回执要写明用户确认后走 byUser:true');
    assert.ok(message.includes('确认通过') && message.includes('还没通过'), '★ 两个选项要写清');
    assert.ok(message.includes('单测全绿'), '★ 卡面问题要带验收原文 claim');
    assert.equal(message.includes('你处理完再发一句话让模型继续就行'), false, '★ 旧的「等用户先发话」文案必须删掉');
    // ★★ t16：F3 / F4 / 确认后自动恢复进行中。
    assert.ok(
        message.includes('goal_milestone(action:"accept", milestoneId:"m1", acceptanceId:"a1", byUser:true'),
        `★ F3：回执要给出合法定位参数（实际：${message}）`,
    );
    assert.equal(message.includes('acceptanceId:""'), false, '★ F3：不许出现空 acceptanceId 的死定位');
    assert.ok(
        message.includes('byUser 只在用户刚发话后的 10 分钟之内有效')
            && message.includes('超时被拒就重新 goal_ask 确认一次'),
        `★ F4：要写清 byUser 有效期与超时怎么办（实际：${message}）`,
    );
    assert.ok(
        message.includes('记完成后目标会自动恢复为「进行中」，继续推进'),
        '★ 记完成后目标自动恢复进行中，不用再手动 restart',
    );
    // ★★ t19（t7 第2轮必改 A）：judge=human 的「还没通过」后必须如实给出真实出路，不许误导换新证据。
    assert.ok(
        message.includes('这条声明为 human 判定 ⇒ 机器不代判，再交证据也不会自动通过（只会再 pause、再挂一张卡）'),
        `★ 要如实说清 human 判定机器永不代判（实际：${message}）`,
    );
    assert.ok(
        message.includes('真实出路只有两条') && message.includes('重新调用 goal_ask(action:"ask") 挂卡请用户再拍一次'),
        '★ 出路①：改完活后重新挂卡请用户再拍一次',
    );
    assert.ok(
        message.includes('goal_lifecycle(action:"amend")') && message.includes('把 judge 改成 machine（配 checks）或 model（配 rubric）'),
        '★ 出路②：可走 amend 把 judge 改成 machine/model',
    );
    assert.ok(
        message.includes('改验收要按现有流程让用户批准')
            && message.includes('不要自己填 approvedBy 冒充批准'),
        '★ 改验收必须走现有用户批准流程，不许编造通道',
    );
    assert.ok(
        message.includes('现在目标仍停在「等你拍板」')
            && message.includes('用户确认通过并用 byUser:true 收口后，目标会自动恢复为「进行中」'),
        '★ 要说清当前仍停在等你拍板，确认收口后才自动恢复',
    );
    assert.equal(message.includes('换一条新证据'), false, '★ judge=human 路径不许误导「换一条新证据再提交」');
    // ★ 仍 paused、未勾选：pause 条目的 state 是 paused，账本读侧仍在等用户，验收条目没被打勾。
    const pauses = entries.filter((one) => one.kind === 'pause');
    assert.equal(pauses.length, 1, '★ 仍要写一条 pause');
    assert.equal(pauses[0].state, 'paused', '★ 仍是 paused');
    assert.equal(waitingHumanOf(entries).waiting, true, '★ 读侧仍认得「等你拍板」');
    const listed = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(listed.milestones?.[0]?.acceptance?.[0]?.done, false, '★ 不许自动勾选');
});

test('★★ 死锁修复③：按回执挂 goal_ask 确认卡是合法路；用户答「确认通过」后 byUser:true 能收口并解除等待', async () => {
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'human',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    let spokeAt = 0;
    const clock = 1_700_000_000_000;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => clock,
        userSpokeAtLookup: () => spokeAt,
        runEvidence: async () => ({ exitCode: 0, output: 'pass 1', failureKind: 'ok' }),
        reviewEvidence: fakeReviewer({ verdict: 'pass', reason: '不该被调用' }, {}),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const ask = toolOf(defs, 'goal_ask');

    const result = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(result.waitingHuman, true);
    const message = String(result.message ?? '');
    // ★ 回执里实际给出的定位参数与卡面（下面照它调用，证明它不是一句空承诺）。
    assert.ok(message.includes('milestoneId:"m1"'), `★ 回执应给出里程碑 id（实际：${message}）`);
    assert.ok(message.includes('acceptanceId:"a1"'), `★ 回执应给出验收条目 id（实际：${message}）`);
    assert.ok(message.includes('里程碑「跑通测试」') && message.includes('「单测全绿」'), '★ 卡面问题要同时带里程碑标题与验收原文');

    // ① 照回执里的形状调 goal_ask(action:"ask") ⇒ 合法（pending）。
    const asked = await ask.execute({
        action: 'ask',
        questions: [{
            id: 'confirm-a1',
            header: '这条验收算通过了吗？',
            question: '里程碑「跑通测试」下的这条验收：「单测全绿」——现在能确认通过了吗？',
            options: [{ label: '确认通过' }, { label: '还没通过' }],
        }],
    }, EXEC);
    assert.equal(asked.ok, true, `★ 回执教的 goal_ask 调用必须合法（实际：${JSON.stringify(asked)}）`);
    assert.equal(asked.status, 'pending');

    // ② 用户还没回答就传 byUser:true ⇒ 被拒（回执教的是「用户确认后」才用，不是假通道）。
    const premature = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, EXEC);
    assert.equal(premature.ok, false, '★ 用户没发话时 byUser:true 必须被拒');
    const still = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(still.milestones?.[0]?.acceptance?.[0]?.done, false, '★ 被拒后仍未勾选');

    // ③ 用户真的回答了「确认通过」⇒ 照回执调 goal_milestone(action:"accept", ... byUser:true, evidence) ⇒ 记完成。
    spokeAt = clock - 1000;
    const done = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, EXEC);
    assert.equal(done.ok, true, `★ 回执教的 byUser 收口必须合法（实际：${done.message}）`);
    const after = await ledger.history('s1');
    assert.equal(waitingHumanOf(after).waiting, false, '★ 收口后不再等你拍板');
    const finalList = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(finalList.milestones?.[0]?.acceptance?.[0]?.done, true, '★ 用户确认后应记为完成');
});

test('★★ 死锁修复③：三处 judge schema 说明都写清 machine / model / human 的分工与 human 的暂停代价', () => {
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
    const lifecycle = toolOf(defs, 'goal_lifecycle');
    const milestone = toolOf(defs, 'goal_milestone');
    const descriptions = [
        lifecycle.parameters.properties.milestones.items.properties.acceptance.items.properties.judge.description,
        milestone.parameters.properties.acceptance.items.properties.judge.description,
        lifecycle.parameters.properties.acceptance.items.oneOf[1].properties.milestones.items.properties.judge.description,
    ];
    assert.equal(descriptions.length, 3);
    for (const text of descriptions) {
        assert.equal(typeof text, 'string');
        assert.match(text, /machine/u);
        assert.match(text, /model/u);
        assert.match(text, /human/u);
        assert.match(text, /优先用它/u, '★ 要写明能命令/文件验证的优先用 machine');
        assert.match(text, /冻结的 rubric/u, '★ 要写明 model 按冻结 rubric 判');
        assert.match(text, /暂停/u, '★ 要写明 human 一用 accept 会让整个目标暂停等用户');
        assert.match(text, /不要把普通验收都写成 human/u, '★ 要明确劝退滥用 human');
        // ★★ t16 F5：model 档顺序必须与 critic.js 一致 —— 先跑 checks（任一不过直接不通过、不调评审），全过再 rubric。
        assert.ok(text.includes('先跑 checks'), `★ F5：model 档要先跑 checks（实际：${text}）`);
        assert.ok(text.includes('任何一条不过就直接判不通过、不调评审'), '★ F5：checks 任一不过直接判不通过、不调评审');
        assert.ok(text.includes('全过再按冻结的 rubric 判'), '★ F5：checks 全过后再按冻结 rubric 判');
        assert.ok(
            text.indexOf('先跑 checks') < text.indexOf('全过再按冻结的 rubric'),
            '★ F5：顺序不许写反（先 checks，后 rubric）',
        );
    }
    assert.equal(new Set(descriptions).size, 1, '★ 三处口径必须逐字一致（同一份说明）');
});

test('★★ 死锁修复③（续）：waitForHuman（模型复核弃权交人）回执要求立刻挂 goal_ask 确认卡，并照回执走通 byUser 收口（两种老形状）', async () => {
    const cases = [
        {
            label: '老字符串（零验收里程碑）',
            acceptance: ['跑通测试套件'],
            acceptArgs: { index: 1, evidence: 'node --version' },
            titleTexts: ['跑通测试套件'],
            expectLocator: 'milestoneId:"m1", byUser:true',
            byUserArgs: { milestoneId: 'm1' },
            hasAcceptanceEntry: false,
        },
        {
            label: '老形状带子里程碑',
            acceptance: [{ title: '父验收', milestones: [{ id: 'k1', title: '子里程碑' }] }],
            acceptArgs: { index: 1, milestone: 'k1', evidence: 'node --version' },
            titleTexts: ['父验收', '子里程碑'],
            expectLocator: 'milestoneId:"m1", acceptanceId:"a1", byUser:true',
            byUserArgs: { milestoneId: 'm1', acceptanceId: 'a1' },
            hasAcceptanceEntry: true,
        },
    ];
    for (const one of cases) {
        const ledger = await declaredWithJudgment(one.acceptance);
        let spokeAt = 0;
        const clock = 1_700_000_000_000;
        const defs = buildGoalToolDefinitions({
            downgradeApproved: async () => true,
            ledger,
            now: () => clock,
            userSpokeAtLookup: () => spokeAt,
            runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok' }),
            reviewEvidence: async () => ({ verdict: 'needs-human', reason: '这条只能由人定：读不出真伪' }),
        });
        const accept = toolOf(defs, 'goal_milestone');
        const ask = toolOf(defs, 'goal_ask');

        const result = await accept.execute({ action: 'accept', ...one.acceptArgs }, EXEC);
        assert.equal(result.ok, false, `★ ${one.label}：二审弃权交人仍不算完成`);
        assert.equal(result.waitingHuman, true, `★ ${one.label}：必须挂起等用户`);
        assert.equal(result.needsHuman, true, `★ ${one.label}：必须标 needsHuman`);
        assert.equal(result.reviewerAbstained, true, `★ ${one.label}：二审弃权交人的结构化标记照旧`);

        const message = String(result.message ?? '');
        assert.ok(message.includes('goal_ask(action:"ask")'), `★ ${one.label}：回执必须要求立刻调 goal_ask 挂确认卡（实际：${message}）`);
        assert.ok(message.includes('现在就做') && message.includes('别等用户先发话'), `★ ${one.label}：要明确叫模型现在就做、别等用户先发话`);
        assert.ok(message.includes('别只在正文里问一句就结束回合'), `★ ${one.label}：不许只在正文里问一句就结束回合`);
        assert.ok(message.includes('goal_milestone(action:"accept"'), `★ ${one.label}：回执要写明用户确认后怎么记完成`);
        assert.ok(message.includes('byUser:true'), `★ ${one.label}：回执要写明用户确认后走 byUser:true`);
        assert.ok(message.includes('确认通过') && message.includes('还没通过'), `★ ${one.label}：两个选项要写清`);
        for (const needle of one.titleTexts) {
            assert.ok(message.includes(needle), `★ ${one.label}：卡面问题要带「${needle}」（实际：${message}）`);
        }
        assert.ok(
            message.includes('需要你来拍板：这条只能由人定：读不出真伪'),
            `★ ${one.label}：卡面问题要带二审理由（实际：${message}）`,
        );
        assert.ok(message.includes(one.expectLocator), `★ ${one.label}：回执要给出该形状真正可用的定位参数（实际：${message}）`);
        if (!one.hasAcceptanceEntry) {
            assert.equal(message.includes('acceptanceId:'), false, `★ ${one.label}：零验收里程碑没有验收条目 id，不能硬套 acceptanceId`);
        }
        assert.equal(message.includes('你处理完再发一句话让模型继续就行'), false, `★ ${one.label}：旧文案必须删掉`);
        assert.equal(message.includes('想换一条证据继续试也可以'), false, `★ ${one.label}：旧文案「想换一条证据继续试也可以」也必须删掉`);
        // ★★ t16：F4 有效期 + 确认后自动恢复进行中（与 judge=human 共用同一生成器）。
        assert.ok(
            message.includes('byUser 只在用户刚发话后的 10 分钟之内有效')
                && message.includes('超时被拒就重新 goal_ask 确认一次'),
            `★ ${one.label}：F4 要写清 byUser 有效期与超时怎么办（实际：${message}）`,
        );
        assert.ok(
            message.includes('记完成后目标会自动恢复为「进行中」，继续推进'),
            `★ ${one.label}：记完成后目标自动恢复进行中`,
        );
        assert.equal(message.includes('acceptanceId:""'), false, `★ ${one.label}：不许出现空 acceptanceId 的死定位`);
        // ★★ t19（t7 第2轮必改 A）：二审（模型复核弃权）路径保留「继续修/换新证据再提交」，不走 human 专属告诫。
        assert.ok(
            message.includes('用户选「还没通过」⇒ 不要再调 accept，按用户说的继续修，或换一条新证据后再提交验收。'),
            `★ ${one.label}：waitForHuman 路径要保留「继续修/换新证据再提交」（实际：${message}）`,
        );
        assert.equal(message.includes('这条声明为 human 判定 ⇒ 机器不代判'), false, `★ ${one.label}：二审路径不该说成 human 判定永不代判`);

        // ★ 账本行为不变：仍只有一条 pause/paused，读侧 waiting=true；不写 accept/reject/owe，不自动勾选。
        const entries = await ledger.history('s1');
        const pauses = entries.filter((e) => e.kind === 'pause');
        assert.equal(pauses.length, 1, `★ ${one.label}：仍要写一条 pause`);
        assert.equal(pauses[0].state, 'paused', `★ ${one.label}：仍是 paused`);
        assert.equal(waitingHumanOf(entries).waiting, true, `★ ${one.label}：读侧仍认得「等你拍板」`);
        assert.equal(entries.filter((e) => e.kind === 'accept').length, 0, `★ ${one.label}：不许自动写 accept`);
        assert.equal(entries.filter((e) => e.kind === 'reject').length, 0, `★ ${one.label}：挂起不算补证失败（不占补证次数）`);
        assert.equal(entries.filter((e) => e.kind === 'owe').length, 0, `★ ${one.label}：挂起不记欠账`);
        const listed = await accept.execute({ action: 'list' }, EXEC);
        assert.equal(listed.milestones?.[0]?.done, false, `★ ${one.label}：不许自动勾选`);

        // ① 照回执形状调 goal_ask(action:"ask") ⇒ 合法（pending）。
        const asked = await ask.execute({
            action: 'ask',
            questions: [{
                id: `confirm-${one.byUserArgs.acceptanceId || 'm1'}`,
                header: '这条验收算通过了吗？',
                question: `${one.titleTexts.join(' / ')}——需要你来拍板：这条只能由人定：读不出真伪。现在能确认通过了吗？`,
                options: [{ label: '确认通过' }, { label: '还没通过' }],
            }],
        }, EXEC);
        assert.equal(asked.ok, true, `★ ${one.label}：回执教的 goal_ask 调用必须合法（实际：${JSON.stringify(asked)}）`);
        assert.equal(asked.status, 'pending');

        // ② 用户还没回答就传 byUser:true ⇒ 被拒（不是假通道）。
        const premature = await accept.execute({
            action: 'accept', ...one.byUserArgs, byUser: true, evidence: '用户回答确认卡：确认通过',
        }, EXEC);
        assert.equal(premature.ok, false, `★ ${one.label}：用户没发话时 byUser:true 必须被拒`);
        const still = await accept.execute({ action: 'list' }, EXEC);
        assert.equal(still.milestones?.[0]?.done, false, `★ ${one.label}：被拒后仍未勾选`);

        // ③ 用户真的回答了「确认通过」⇒ 照回执调 goal_milestone(action:"accept", ... byUser:true, evidence) ⇒ 记完成。
        spokeAt = clock - 1000;
        const done = await accept.execute({
            action: 'accept', ...one.byUserArgs, byUser: true, evidence: '用户回答确认卡：确认通过',
        }, EXEC);
        assert.equal(done.ok, true, `★ ${one.label}：回执教的 byUser 收口必须合法（实际：${done.message}）`);
        assert.ok(done.message.includes('目标已恢复为「进行中」，继续推进'), `★ ${one.label}：收口后自动恢复进行中（实际：${done.message}）`);
        const afterEntries = await ledger.history('s1');
        assert.equal(waitingHumanOf(afterEntries).waiting, false, `★ ${one.label}：收口后不再等你拍板`);
        assert.equal(reduceGoalState(afterEntries).state, 'active', `★ ${one.label}：收口后状态回到 active`);
        assert.equal(afterEntries.filter((e) => e.kind === 'restart').length, 1, `★ ${one.label}：自动补一条 restart`);
        const finalList = await accept.execute({ action: 'list' }, EXEC);
        assert.equal(finalList.milestones?.[0]?.done, true, `★ ${one.label}：用户确认后应记为完成`);
        if (one.hasAcceptanceEntry) {
            assert.equal(finalList.milestones?.[0]?.acceptance?.[0]?.done, true, `★ ${one.label}：验收条目也应记为完成`);
        }
    }
});

test('★★ t16（t7 必改 1a）：等你拍板 paused 目标上 byUser accept 后自动补 restart → 进行中，副作用齐全，勾选/契约不变', async () => {
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [
            { id: 'm1', title: '单测全绿', judge: 'human', checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }] },
            { id: 'm2', title: '文档更新', judge: 'human', checks: [{ id: 'c2', kind: 'command', command: 'node --test test/y.test.mjs' }] },
        ],
    }]);
    let spokeAt = 0;
    const clock = 1_700_000_000_000;
    const statuses = [];
    const nativeCalls = [];
    const nativeSync = {
        enabled: true,
        resolveEnabled: () => ({ enabled: true, source: 'default' }),
        describeSource: () => 'root',
        sync: async ({ objective }) => {
            nativeCalls.push({ op: 'sync', objective: String(objective ?? '') });
            return { status: 'edited-resumed', phase: 'active' };
        },
        // 读不到原生 phase ⇒ resyncNativeGoal 用 fallbackPhase='paused'（下面断言 reason 里的 paused → active）。
        readState: async () => null,
    };
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => clock,
        userSpokeAtLookup: () => spokeAt,
        onStatusChanged: (id, status) => statuses.push({ id, ...status }),
        nativeSync,
        runEvidence: async () => ({ exitCode: 0, output: 'pass', failureKind: 'ok' }),
    });
    const declare = toolOf(defs, 'goal_lifecycle');
    const accept = toolOf(defs, 'goal_milestone');

    const human = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(human.ok, false);
    assert.equal(human.waitingHuman, true);
    let entries = await ledger.history('s1');
    assert.equal(reduceGoalState(entries).state, 'paused', '★ 先进入等你拍板暂停');
    assert.equal(waitingHumanOf(entries).waiting, true);
    const beforeContract = await ledger.read('s1');

    spokeAt = clock - 1000;
    const done = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, EXEC);
    assert.equal(done.ok, true, `★ byUser 收口必须成功（实际：${done.message}）`);
    assert.ok(done.message.includes('目标已恢复为「进行中」，继续推进'), `★ message 要明确写恢复进行中（实际：${done.message}）`);
    assert.ok(done.message.includes('不用再手动 restart'), '★ 要告诉模型/用户不用再手动 restart');

    entries = await ledger.history('s1');
    assert.equal(reduceGoalState(entries).state, 'active', '★ 状态必须回到 active（不再停在 paused）');
    assert.equal(waitingHumanOf(entries).waiting, false, '★ 不再等你拍板');
    const restarts = entries.filter((e) => e.kind === 'restart');
    assert.equal(restarts.length, 1, '★ 自动补一条 kind=restart');
    assert.equal(restarts[0].state, 'active');
    assert.equal(restarts[0].revision, 1, '★ restart 不占修订号（与 handleRestart 同口径）');
    assert.equal(restarts[0].by, 'root');
    assert.ok(String(restarts[0].reason).includes('用户当面确认通过后目标恢复为「进行中」'));
    const accepts = entries.filter((e) => e.kind === 'accept');
    assert.equal(accepts.length, 1, '★ accept 仍只有 1 条（原勾选未变）');
    assert.equal(accepts[0].accept.checked, true, '★ 原勾选仍是 checked');
    assert.deepEqual(await ledger.read('s1'), beforeContract, '★ 契约一字未改（restart 的 from=to）');
    assert.ok(
        entries.some((e) => e.kind === 'phase' && String(e.reason).includes('goal_milestone') && String(e.reason).includes('paused → active')),
        '★ 要写 phase 留痕：trigger=goal_milestone，paused → active',
    );
    assert.ok(statuses.some((s) => s.id === 's1' && s.state === 'active'), '★ 要通知状态快照 active');
    assert.ok(nativeCalls.some((c) => c.objective === 'v5 判定协议目标'), '★ 要重同步原生目标（objective 原样）');
    assert.ok(
        entries.some((e) => e.kind === 'native-resync' && String(e.reason).includes('goal_milestone')),
        '★ native-resync 留痕（action=goal_milestone，fallbackPhase=paused）',
    );
    // 进度：2 条验收只确认了 1 条 ⇒ 1/2，另一条仍未勾。
    const listed = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(listed.progress.done, 1, '★ 进度 done=1');
    assert.equal(listed.progress.total, 2, '★ 进度 total=2');
    assert.equal(listed.progress.percent, 50, '★ 进度 50%');
    assert.equal(listed.milestones[0].acceptance[0].done, true, '★ 被确认的条目 done=true');
    assert.equal(listed.milestones[0].acceptance[1].done, false, '★ 另一条未被自动勾选');
    // 已经 active 后再手动 restart 是幂等的（不再写 restart 噪音）。
    const again = await declare.execute({ action: 'restart', reason: '再点一次' }, EXEC);
    assert.equal(again.ok, true);
    assert.equal(again.restarted, false, '★ 自动恢复后 restart 幂等（不写账本）');
});

test('★★ t16：active 目标上 byUser accept 行为同旧 —— 不产生 restart 噪音条目', async () => {
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'human',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    const clock = 1_700_000_000_000;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => clock,
        userSpokeAtLookup: () => clock - 1000,
        runEvidence: async () => ({ exitCode: 0, output: 'pass', failureKind: 'ok' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const done = await accept.execute({ action: 'accept', index: 1, milestone: 'm1', byUser: true }, EXEC);
    assert.equal(done.ok, true, `★ active 上 byUser 仍成功（实际：${done.message}）`);
    assert.equal(done.message.includes('恢复为「进行中」'), false, '★ 原本 active ⇒ 不该谎称恢复了');
    const entries = await ledger.history('s1');
    assert.equal(entries.filter((e) => e.kind === 'restart').length, 0, '★ 不产生 restart 噪音条目');
    assert.equal(entries.filter((e) => e.kind === 'accept').length, 1);
    assert.equal(reduceGoalState(entries).state, 'active');
});

test('★★ t16（t7 必改 1b）：paused 仍在等你拍板 ⇒ restart 仍拒绝；byUser 收口后等待已清（自动恢复失败时）⇒ 可手动 restart 救回', async () => {
    const ledger = await declaredWithJudgment([{
        title: '跑通测试',
        milestones: [{
            id: 'm1',
            title: '单测全绿',
            judge: 'human',
            checks: [{ id: 'c1', kind: 'command', command: 'node --test test/x.test.mjs' }],
        }],
    }]);
    let spokeAt = 0;
    const clock = 1_700_000_000_000;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => clock,
        userSpokeAtLookup: () => spokeAt,
        runEvidence: async () => ({ exitCode: 0, output: 'pass', failureKind: 'ok' }),
    });
    const declare = toolOf(defs, 'goal_lifecycle');
    const accept = toolOf(defs, 'goal_milestone');

    const human = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(human.waitingHuman, true);
    // ① paused 且 waiting 仍 true ⇒ 照旧拒绝（不许把「等你拍板」顺手清掉）。
    const refused = await declare.execute({ action: 'restart', reason: '想清掉等你拍板' }, EXEC);
    assert.equal(refused.ok, false, '★ 仍在等你拍板的 paused 必须继续拒绝 restart');
    assert.match(String(refused.message), /恢复不适用/u, '★ 拒绝文案照旧说清「恢复不适用」');
    assert.equal((await ledger.state('s1')).state, 'paused');

    // ② 模拟自动恢复那条 restart 写入失败：accept 仍成功，并如实告诉模型可手动 restart。
    const realAppend = ledger.append.bind(ledger);
    let failRestartOnce = true;
    ledger.append = async (entry) => {
        if (entry?.kind === 'restart' && failRestartOnce) {
            failRestartOnce = false;
            throw new Error('模拟 restart 写入失败');
        }
        return realAppend(entry);
    };
    spokeAt = clock - 1000;
    const done = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, EXEC);
    assert.equal(done.ok, true, '★ restart 失败不许把 accept 搞挂');
    assert.ok(String(done.message).includes('没能自动恢复为「进行中」'), `★ 要如实说没恢复（实际：${done.message}）`);
    assert.ok(String(done.message).includes('goal_lifecycle(action:"restart")'), '★ 要给出可手动 restart 的下一步');
    let entries = await ledger.history('s1');
    assert.equal(reduceGoalState(entries).state, 'paused', '★ 自动恢复失败 ⇒ 仍 paused');
    assert.equal(waitingHumanOf(entries).waiting, false, '★ accept 已把「等你拍板」清掉');
    assert.equal(entries.filter((e) => e.kind === 'restart').length, 0);
    assert.equal(entries.filter((e) => e.kind === 'accept').length, 1);

    // ③ paused 且 waiting 已清 ⇒ handleRestart 现在允许恢复。
    const rescued = await declare.execute({ action: 'restart', reason: '把确认后的目标恢复回来' }, EXEC);
    assert.equal(rescued.ok, true, `★ waiting 已清的 paused 必须可恢复（实际：${rescued.message}）`);
    assert.equal(rescued.restarted, true);
    entries = await ledger.history('s1');
    assert.equal(reduceGoalState(entries).state, 'active');
    assert.equal(waitingHumanOf(entries).waiting, false);
    assert.equal(entries.filter((e) => e.kind === 'restart').length, 1);
    const listed = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(listed.milestones[0].acceptance[0].done, true, '★ 已确认的勾选没有丢');
});

test('★★ t16（t7 必改 2）：escalated + judge=human 已写 reject 记一次补证失败，回执不谎称「不算一次补证失败」', async () => {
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
        runEvidence: async () => ({ exitCode: 1, output: 'fail 1', failureKind: 'failed' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const first = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(first.ok, false);
    assert.equal(first.waitingHuman, undefined, '★ 第一次还不升级');
    const second = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
    assert.equal(second.ok, false);
    assert.equal(second.waitingHuman, true);
    assert.equal(second.escalated, true, '★ 同一 check 连续失败 2 次 ⇒ 升级');
    assert.equal(second.needsHuman, true);
    const entries = await ledger.history('s1');
    assert.ok(entries.filter((e) => e.kind === 'reject').length >= 1, '★ escalated 分支确实写了 reject 记录');
    assert.equal(entries.filter((e) => e.kind === 'pause').length, 1, '★ 仍只写一条 pause');
    assert.equal(entries.filter((e) => e.kind === 'pause')[0].state, 'paused');
    const message = String(second.message ?? '');
    assert.equal(message.includes('不算一次补证失败'), false, '★ 已写 reject ⇒ 不许再说「不算一次补证失败」');
    assert.ok(message.includes('这次失败已经记成一次补证失败'), `★ 要如实说记成一次补证失败（实际：${message}）`);
    assert.ok(message.includes('goal_ask(action:"ask")'), '★ 升级后仍要求立刻挂确认卡');
    assert.ok(message.includes('确认通过') && message.includes('还没通过'));
});

test('★★ t20（t7 终审必改）：escalated 的 judge=model/machine 回执不冒充 human 判定，给「修好 check 重交」真出路且修好后 accept 通过并自动恢复', async () => {
    for (const judge of ['model', 'machine']) {
        const ledger = await declaredWithJudgment([{
            title: '跑通测试',
            milestones: [{
                id: 'm1',
                title: '单测全绿',
                judge,
                rubric: ['命令输出 pass'],
                checks: [{ id: 'c1', kind: 'command', command: 'node --version' }],
            }],
        }]);
        let fail = true;
        const clock = 1_700_000_000_000;
        const defs = buildGoalToolDefinitions({
            downgradeApproved: async () => true,
            ledger,
            now: () => clock,
            runEvidence: async () => (fail
                ? { exitCode: 1, output: 'fail 1', failureKind: 'failed' }
                : { exitCode: 0, output: 'pass', failureKind: 'ok' }),
            reviewEvidence: async () => ({ verdict: 'pass', reason: '满足 rubric' }),
        });
        const accept = toolOf(defs, 'goal_milestone');
        const first = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
        assert.equal(first.ok, false, `★ ${judge}：第一次 check 失败`);
        assert.equal(first.waitingHuman, undefined, `★ ${judge}：第一次未升级`);
        const second = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
        assert.equal(second.ok, false, `★ ${judge}：第二次仍不算通过`);
        assert.equal(second.escalated, true, `★ ${judge}：同一 check 连续失败 2 次 ⇒ escalated`);
        assert.equal(second.waitingHuman, true);
        assert.equal(second.needsHuman, true);
        const message = String(second.message ?? '');
        for (const forbidden of ['声明为 human 判定', '机器不代判', '再交证据也不会自动通过']) {
            assert.equal(
                message.includes(forbidden),
                false,
                `★ ${judge}：回执不许出现对 model/machine 为假的「${forbidden}」（实际：${message}）`,
            );
        }
        assert.ok(message.includes('修好失败的 check'), `★ ${judge}：要写明真实出路「修好失败的 check」（实际：${message}）`);
        assert.ok(
            message.includes('重新提交验收（checks 全过即通过）'),
            `★ ${judge}：要写明修好 check 后可重新提交、checks 全过即通过（实际：${message}）`,
        );
        assert.ok(message.includes('或换一条新证据再提交'), `★ ${judge}：也允许换新证据`);
        assert.ok(message.includes('goal_ask(action:"ask")'), `★ ${judge}：仍要求立刻挂确认卡`);
        assert.ok(message.includes('这次失败已经记成一次补证失败'), `★ ${judge}：escalated 失败计数如实`);
        const beforeContract = await ledger.read('s1');
        let entries = await ledger.history('s1');
        assert.equal(entries.filter((e) => e.kind === 'pause').length, 1, `★ ${judge}：仍只写一条 pause`);
        assert.equal(entries.filter((e) => e.kind === 'pause')[0].state, 'paused');
        assert.equal(entries.filter((e) => e.kind === 'reject').length, 2, `★ ${judge}：两次失败各留一条 reject`);
        assert.equal(reduceGoalState(entries).state, 'paused');
        assert.equal(waitingHumanOf(entries).waiting, true);

        // 按回执把 check 修好后再 accept ⇒ 真能通过（judge=model 还要 rubric 评审 pass），并自动恢复进行中。
        fail = false;
        const third = await accept.execute({ action: 'accept', index: 1, milestone: 'm1' }, EXEC);
        assert.equal(third.ok, true, `★ ${judge}：修好 check 重交必须能通过（实际：${third.message}）`);
        assert.ok(String(third.message).includes('目标已恢复为「进行中」，继续推进'), `★ ${judge}：通过后自动恢复`);
        entries = await ledger.history('s1');
        assert.equal(entries.filter((e) => e.kind === 'accept').length, 1, `★ ${judge}：账本有 accept`);
        assert.equal(entries.filter((e) => e.kind === 'accept')[0].accept.checked, true);
        assert.equal(entries.filter((e) => e.kind === 'restart').length, 1, `★ ${judge}：账本有 restart`);
        assert.equal(reduceGoalState(entries).state, 'active', `★ ${judge}：状态回到 active`);
        assert.equal(waitingHumanOf(entries).waiting, false, `★ ${judge}：不再等待拍板`);
        assert.deepEqual(await ledger.read('s1'), beforeContract, `★ ${judge}：契约不变`);
        const listed = await accept.execute({ action: 'list' }, EXEC);
        assert.equal(listed.milestones[0].acceptance[0].done, true, `★ ${judge}：验收条目 done`);
    }
});

test('★★ t16（t14 审查应改 1）：waitForHuman 多证据（evidence 数组）分支同样要求立刻挂 goal_ask，照回执 byUser 收口并自动恢复', async () => {
    const ledger = await declaredWithJudgment([{
        title: '根因定位',
        milestones: [{ id: 'm1', title: '找到根因' }],
    }]);
    let spokeAt = 0;
    const clock = 1_700_000_000_000;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => clock,
        userSpokeAtLookup: () => spokeAt,
        runEvidence: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }),
        reviewEvidence: async () => ({ verdict: 'needs-human', reason: '这条只能由人定：读不出真伪' }),
    });
    const accept = toolOf(defs, 'goal_milestone');
    const ask = toolOf(defs, 'goal_ask');

    const result = await accept.execute({
        action: 'accept', index: 1, milestone: 'm1', evidence: [{ kind: 'command', command: 'node --version' }],
    }, EXEC);
    assert.equal(result.ok, false, '★ 多证据分支二审弃权交人仍不算完成');
    assert.equal(result.waitingHuman, true, '★ 必须挂起等用户');
    assert.equal(result.needsHuman, true);
    const message = String(result.message ?? '');
    assert.ok(message.includes('goal_ask(action:"ask")'), `★ 多证据分支也要立刻调 goal_ask（实际：${message}）`);
    assert.ok(message.includes('现在就做') && message.includes('别等用户先发话'), '★ 要明确叫模型现在就做、别等用户先发话');
    assert.ok(message.includes('确认通过') && message.includes('还没通过'), '★ 两个选项要写清');
    assert.ok(message.includes('根因定位') && message.includes('找到根因'), '★ 卡面要带里程碑标题与验收原文');
    assert.ok(message.includes('需要你来拍板：这条只能由人定：读不出真伪'), '★ 卡面要带二审理由');
    assert.ok(
        message.includes('milestoneId:"m1", acceptanceId:"a1", byUser:true'),
        `★ 回执要给出可用定位参数（实际：${message}）`,
    );
    assert.ok(
        message.includes('byUser 只在用户刚发话后的 10 分钟之内有效')
            && message.includes('超时被拒就重新 goal_ask 确认一次'),
        '★ F4：byUser 有效期与超时重挂卡',
    );
    assert.ok(message.includes('记完成后目标会自动恢复为「进行中」，继续推进'), '★ 确认后自动恢复进行中');
    assert.equal(message.includes('acceptanceId:""'), false, '★ 不出现空 acceptanceId');

    // 账本仍只有一条 pause（state=paused）、waiting=true；不写 accept/reject/owe。
    let entries = await ledger.history('s1');
    const pauses = entries.filter((e) => e.kind === 'pause');
    assert.equal(pauses.length, 1, '★ 多证据分支仍只写一条 pause');
    assert.equal(pauses[0].state, 'paused');
    assert.equal(waitingHumanOf(entries).waiting, true);
    assert.equal(entries.filter((e) => e.kind === 'accept').length, 0);
    assert.equal(entries.filter((e) => e.kind === 'reject').length, 0, '★ 挂起不算补证失败');
    assert.equal(entries.filter((e) => e.kind === 'owe').length, 0);

    // 照回执挂 goal_ask ⇒ pending；未发话 byUser 被拒；用户发话后 byUser 收口 → active + restart。
    const asked = await ask.execute({
        action: 'ask',
        questions: [{
            id: 'confirm-a1',
            header: '这条验收算通过了吗？',
            question: '里程碑「根因定位」的验收「找到根因」——需要你来拍板：这条只能由人定：读不出真伪。现在能确认通过了吗？',
            options: [{ label: '确认通过' }, { label: '还没通过' }],
        }],
    }, EXEC);
    assert.equal(asked.ok, true, `★ 回执教的 goal_ask 必须合法（实际：${JSON.stringify(asked)}）`);
    assert.equal(asked.status, 'pending');
    const premature = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, EXEC);
    assert.equal(premature.ok, false, '★ 用户没发话时 byUser:true 必须被拒');
    spokeAt = clock - 1000;
    const done = await accept.execute({
        action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', byUser: true, evidence: '用户回答确认卡：确认通过',
    }, EXEC);
    assert.equal(done.ok, true, `★ 照回执 byUser 收口必须成功（实际：${done.message}）`);
    assert.ok(done.message.includes('目标已恢复为「进行中」，继续推进'), '★ 收口后自动恢复进行中');
    entries = await ledger.history('s1');
    assert.equal(entries.filter((e) => e.kind === 'accept').length, 1);
    assert.equal(entries.filter((e) => e.kind === 'restart').length, 1, '★ 自动补一条 restart');
    assert.equal(reduceGoalState(entries).state, 'active');
    assert.equal(waitingHumanOf(entries).waiting, false);
    const listed = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(listed.milestones[0].acceptance[0].done, true, '★ 验收条目记为完成');
});

test('★★ t19（t7 第2轮必改 B）：等你拍板 paused 期间 judge=model 冻结判据通过（证据提交）⇒ 自动补 restart 回 active、契约/勾选不变', async () => {
    const ledger = await declaredWithJudgment([{
        title: '父验收',
        milestones: [
            { id: 'm1', title: '人工项', judge: 'human', checks: [{ id: 'c1', kind: 'command', command: 'node --version' }] },
            { id: 'm2', title: '模型项', judge: 'model', rubric: ['命令输出 pass'], checks: [{ id: 'c2', kind: 'command', command: 'node --version' }] },
        ],
    }]);
    const clock = 1_700_000_000_000;
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        now: () => clock,
        runEvidence: async () => ({ exitCode: 0, output: 'pass', failureKind: 'ok' }),
        reviewEvidence: async () => ({ verdict: 'pass', reason: '满足 rubric' }),
    });
    const accept = toolOf(defs, 'goal_milestone');

    // 先让目标进入「等你拍板」暂停：对人工项调 accept（human 永不代判）。
    const human = await accept.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a1' }, EXEC);
    assert.equal(human.ok, false);
    assert.equal(human.waitingHuman, true);
    assert.equal((await ledger.state('s1')).state, 'paused');
    assert.equal(waitingHumanOf(await ledger.history('s1')).waiting, true);
    const beforeContract = await ledger.read('s1');

    // 暂停期间，judge=model 的条目靠冻结判据（checks 全过 + rubric 通过）普通 accept 成功：
    // 必须自动补 restart 回到 active（不只 byUser 那条路）。
    const model = await accept.execute({ action: 'accept', milestoneId: 'm1', acceptanceId: 'a2' }, EXEC);
    assert.equal(model.ok, true, `★ 冻结判据通过应记完成（实际：${model.message}）`);
    assert.ok(
        String(model.message).includes('目标已恢复为「进行中」，继续推进'),
        `★ 暂停期间普通 accept 通过也要自动恢复（实际：${model.message}）`,
    );
    const entries = await ledger.history('s1');
    assert.equal(reduceGoalState(entries).state, 'active', '★ 状态必须回到 active');
    assert.equal(waitingHumanOf(entries).waiting, false, '★ 不再等你拍板');
    assert.equal(entries.filter((e) => e.kind === 'restart').length, 1, '★ 账本多一条 restart');
    assert.equal(entries.filter((e) => e.kind === 'accept').length, 1, '★ 只有这一条 accept（原勾选只有它）');
    assert.equal(entries.filter((e) => e.kind === 'accept')[0].accept.checked, true);
    assert.deepEqual(await ledger.read('s1'), beforeContract, '★ 契约一字未改');
    const listed = await accept.execute({ action: 'list' }, EXEC);
    assert.equal(listed.milestones[0].acceptance[0].done, false, '★ 人工项仍未被自动勾选');
    assert.equal(listed.milestones[0].acceptance[1].done, true, '★ 通过的那条模型项记完成');
});

test('★★ t19（t7 第2轮必改 B）：等你拍板 paused 期间 legacy 证据 accept 通过（单条/多条）⇒ 自动补 restart 回 active、契约/勾选不变', async () => {
    for (const mode of ['single', 'multi']) {
        const ledger = await declaredWithJudgment([{
            title: '父验收',
            milestones: [{ id: 'k1', title: '子里程碑' }],
        }]);
        const clock = 1_700_000_000_000;
        let reviewMode = 'needs-human';
        const defs = buildGoalToolDefinitions({
            downgradeApproved: async () => true,
            ledger,
            now: () => clock,
            runEvidence: async () => ({ exitCode: 0, output: 'ok', stdout: 'ok', stderr: '' }),
            reviewEvidence: async () => (reviewMode === 'needs-human'
                ? { verdict: 'needs-human', reason: '这条只能由人定：读不出真伪' }
                : { verdict: 'pass', reason: '够了' }),
        });
        const accept = toolOf(defs, 'goal_milestone');
        const evidence = mode === 'single' ? 'node --version' : [{ kind: 'command', command: 'node --version' }];

        // 先让二审弃权交人 ⇒ waitForHuman 写 pause/paused + waiting。
        const first = await accept.execute({ action: 'accept', index: 1, milestone: 'k1', evidence }, EXEC);
        assert.equal(first.ok, false, `★ ${mode}：第一次二审弃权应失败`);
        assert.equal(first.waitingHuman, true, `★ ${mode}：应进入等你拍板`);
        assert.equal((await ledger.state('s1')).state, 'paused');
        assert.equal(waitingHumanOf(await ledger.history('s1')).waiting, true);
        const beforeContract = await ledger.read('s1');

        // 暂停期间换一轮二审通过、legacy 证据 accept 写入成功 ⇒ 必须自动恢复进行中。
        reviewMode = 'pass';
        const second = await accept.execute({ action: 'accept', index: 1, milestone: 'k1', evidence }, EXEC);
        assert.equal(second.ok, true, `★ ${mode}：legacy 证据通过应记完成（实际：${second.message}）`);
        assert.ok(
            String(second.message).includes('目标已恢复为「进行中」，继续推进'),
            `★ ${mode}：暂停期间 legacy 证据通过也要自动恢复（实际：${second.message}）`,
        );
        const entries = await ledger.history('s1');
        assert.equal(reduceGoalState(entries).state, 'active', `★ ${mode}：状态必须回到 active`);
        assert.equal(waitingHumanOf(entries).waiting, false, `★ ${mode}：不再等你拍板`);
        assert.equal(entries.filter((e) => e.kind === 'restart').length, 1, `★ ${mode}：账本多一条 restart`);
        assert.equal(entries.filter((e) => e.kind === 'accept').length, 1, `★ ${mode}：一条 accept 记录`);
        assert.equal(entries.filter((e) => e.kind === 'reject').length, 0, `★ ${mode}：弃权与通过都不写 reject`);
        assert.deepEqual(await ledger.read('s1'), beforeContract, `★ ${mode}：契约一字未改`);
        const listed = await accept.execute({ action: 'list' }, EXEC);
        assert.equal(listed.milestones[0].acceptance[0].done, true, `★ ${mode}：验收条目记完成`);
    }
});

test('★★ t19（t7 第2轮必改 B）：active 目标上冻结判据通过 / legacy 证据通过都不追加 restart 噪音', async () => {
    const cases = [
        {
            label: '冻结判据（judge=model 通过）',
            acceptance: [{
                title: '跑通测试',
                milestones: [{
                    id: 'm1',
                    title: '模型项',
                    judge: 'model',
                    rubric: ['通过'],
                    checks: [{ id: 'c1', kind: 'command', command: 'node --version' }],
                }],
            }],
            acceptArgs: { index: 1, milestone: 'm1' },
        },
        {
            label: 'legacy 证据（二审通过）',
            acceptance: [{ title: '父验收', milestones: [{ id: 'k1', title: '子里程碑' }] }],
            acceptArgs: { index: 1, milestone: 'k1', evidence: 'node --version' },
        },
    ];
    for (const one of cases) {
        const ledger = await declaredWithJudgment(one.acceptance);
        const defs = buildGoalToolDefinitions({
            downgradeApproved: async () => true,
            ledger,
            now: () => 1_700_000_000_000,
            runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok', stdout: 'ok', stderr: '' }),
            reviewEvidence: async () => ({ verdict: 'pass', reason: '够了' }),
        });
        const accept = toolOf(defs, 'goal_milestone');
        const result = await accept.execute({ action: 'accept', ...one.acceptArgs }, EXEC);
        assert.equal(result.ok, true, `★ ${one.label}：active 上应正常通过（实际：${result.message}）`);
        assert.equal(String(result.message).includes('恢复为「进行中」'), false, `★ ${one.label}：原 active 不该谎称恢复`);
        const entries = await ledger.history('s1');
        assert.equal(entries.filter((e) => e.kind === 'restart').length, 0, `★ ${one.label}：不产生 restart 噪音条目`);
        assert.equal(entries.filter((e) => e.kind === 'accept').length, 1);
        assert.equal(reduceGoalState(entries).state, 'active');
    }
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

/** 跑一次验收员评审（公共参数省得每条用例抄一遍；固定验收员子代理通道）。 */
function reviewOnce(reply, { reviewer = null, contract = null } = {}) {
    return reviewMilestoneEvidence({
        milestone: '某条验收',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 1',
        contract,
        reviewer: reviewer ?? fakeFixedReviewer(reply),
        route: { provider: 'p', model: 'm' },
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
    assert.ok(
        review.reason.includes(`${'x'.repeat(REVIEW_RAW_EXCERPT_MAX)}…`),
        '★ 原文摘录超长必须以省略号结尾（2026-12-19 起 reason 末尾还附关键读数）',
    );
    // ★ reason 总长有界（不许把整段原文无界拼进去；+关键读数约 80 字）。
    assert.ok(
        review.reason.length <= 520,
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

test('★★ 0.5.7 改写：固定验收员每次验收只发一轮 —— 有效 1 次 / 非 JSON 1 次 / 抛错 1 次；不重试、不换模型兜底', async () => {
    const base = {
        milestone: '某条验收',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 1',
        logger: QUIET,
    };
    // ① 有效 ⇒ 1 次且不降级。
    {
        const reviewer = countingFixedReviewer(['{"verdict":"pass","reason":"够"}']);
        const review = await reviewMilestoneEvidence({ ...base, reviewer, route: { provider: 'p', model: 'm' } });
        assert.equal(reviewer.calls.length, 1, '★ 有效结论只发一轮');
        assert.equal(review.degraded, false);
        assert.equal(review.verdict, 'pass');
    }
    // ② 非 JSON ⇒ 仍只 1 次（旧式「同路线重试一次」已随裸 llm 路径删除）；直接未评审。
    {
        const reviewer = countingFixedReviewer(['不是 JSON']);
        const review = await reviewMilestoneEvidence({ ...base, reviewer, route: { provider: 'p', model: 'm' } });
        assert.equal(reviewer.calls.length, 1, '★ 非 JSON 不再重试：直接如实未评审');
        assert.equal(review.degraded, true);
        assert.match(review.reason, /不是合法 JSON/u);
    }
    // ③ 抛错 ⇒ 1 次（不重试、不换兜底路线），未评审。
    {
        const reviewer = countingFixedReviewer(['never'], { throwOn: () => true });
        const review = await reviewMilestoneEvidence({ ...base, reviewer, route: { provider: 'p', model: 'm' } });
        assert.equal(reviewer.calls.length, 1, '★ 抛错也只发一轮：不重试、不换模型');
        assert.equal(review.degraded, true);
        assert.match(review.reason, /调用出错.*上游 503 unavailable/u);
        assert.match(review.reason, /没有经过有效评审/u);
    }
    // ④ 即便旧调用方传了 config.fallback，也不会换第二条路线：固定验收员只走配置里的那个模型（route 仅用于标注）。
    {
        const reviewer = countingFixedReviewer(['不是 JSON']);
        const review = await reviewMilestoneEvidence({
            ...base, reviewer, route: { provider: 'p', model: 'm' },
            config: { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' } },
        });
        assert.equal(reviewer.calls.length, 1, '★ 不再有兜底路线：换模型 = 换人');
        assert.equal(review.degraded, true);
    }
});

test('★★ 0.5.7 改写：固定验收员未完成（run.ok=false）时把它的 error 原文带进 degraded 理由，不伪装通过', async () => {
    const reviewer = {
        calls: 0,
        async review() {
            this.calls += 1;
            return {
                ok: false, degraded: true, text: '{"verdict":"pass","reason":"半截"}', stopReason: 'error',
                error: '冷恢复/继续验收员子代理失败（不会新建第二个 reviewer）：子代理会话已不可恢复',
                identity: { parentSessionId: 'p', childId: 'child-1', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                messageId: null, transport: 'send', aborted: false,
            };
        },
    };
    const review = await reviewMilestoneEvidence({
        milestone: '某条验收', evidence: 'node --test', exitCode: 0, output: 'pass 1',
        reviewer, route: { provider: 'p', model: 'm' }, logger: QUIET,
    });
    assert.equal(reviewer.calls, 1);
    assert.equal(review.degraded, true, '★ 失败 run 的 text 即使看着像 pass 也绝不当成有效结论');
    assert.equal(review.verdict, 'pass', '★ degraded 口径不变（形状兼容；调用方按未评审记账）');
    assert.match(review.reason, /验收员子代理未完成评审/u);
    assert.match(review.reason, /子代理会话已不可恢复/u);
    assert.match(review.reason, /没有经过有效评审/u);
    assert.deepEqual(Object.keys(review).sort(), ['degraded', 'model', 'provider', 'reason', 'verdict'], '★ 返回键集不变量不变');
});

test('★★ 0.5.7 改写：固定验收员链路不再把 sessionId / maxTokens / 兜底 route 透传给模型；只有 parent + prompt（可选 signal）', async () => {
    const calls = [];
    const reviewer = {
        async review(request) {
            calls.push(request);
            return { ok: true, degraded: false, text: '{"verdict":"pass","reason":"够"}', stopReason: 'completed', error: null, identity: null, messageId: 'm1', transport: 'create', aborted: false };
        },
    };
    const review = await reviewMilestoneEvidence({
        milestone: '甲-1', acceptanceTitle: '甲', evidence: 'exit 0', exitCode: 0,
        reviewer, parent: { id: 'lead-x' }, route: { provider: 'p', model: 'm' },
        sessionId: 'session-abc-123',
        config: { provider: 'p', model: 'm', fallback: { provider: 'f', model: 'fm' }, timeoutMs: 1, budgetMs: 1 },
        logger: QUIET,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(calls[0]).sort(), ['parent', 'prompt'], '★ 固定验收员请求只有 parent + prompt（不传 maxTokens/timeout/budget/sessionId）');
    assert.equal(calls[0].parent.id, 'lead-x', '★ 调用方 Agent 原样传给固定验收员');
    assert.ok(calls[0].prompt.includes('甲-1') && calls[0].prompt.includes('exit 0'), '★ 完整 prompt（验收条目 + 证据）交给固定验收员');
    assert.equal(review.degraded, false);
    assert.equal(review.provider, 'p');
    assert.equal(review.model, 'm');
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

/** 拦 prompt 的假固定验收员：每次从整段 prompt 拆出 system/user 记录下来，按给定序列回复。 */
function t36CannedReviewer(replies, captures) {
    let i = 0;
    return {
        async review(request) {
            const prompt = String(request?.prompt ?? '');
            const markers = ['\n\n这条里程碑的原文：', '\n\n这条验收条目的原文：', '\n\n这条验收要证明的是：'];
            let cut = -1;
            for (const marker of markers) {
                const at = prompt.indexOf(marker);
                if (at >= 0 && (cut < 0 || at < cut)) cut = at;
            }
            captures.push({
                prompt,
                system: cut >= 0 ? prompt.slice(0, cut) : prompt,
                user: cut >= 0 ? prompt.slice(cut + 2) : '',
            });
            const reply = replies[Math.min(i, replies.length - 1)];
            i += 1;
            return {
                ok: true, degraded: false, text: reply, stopReason: 'completed', error: null,
                identity: { parentSessionId: 'test-parent', childId: 'child-test', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                messageId: 'msg-test', transport: 'send', aborted: false,
            };
        },
    };
}

const T36_CFG = { provider: 'p', model: 'm', timeoutMs: 5000, budgetMs: 5000 };

test('★★★ t36 反证①：提交的证据原文出现在评审员输入里（真调 reviewMilestoneEvidence，拦 prompt 验证）', async () => {
    const captures = [];
    const reviewer = t36CannedReviewer(['{"verdict":"pass","reason":"证据已回应两条判据"}'], captures);
    await reviewMilestoneEvidence({
        milestone: '点导出能出文件',
        evidence: '',
        exitCode: 0,
        output: '',
        contract: { reviewRubric: { id: 'a1', claim: '点导出能出文件', rubric: ['导出命令真的被执行并成功', '输出里能读到导出文件的路径'] } },
        reviewer,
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
        const reviewer = t36CannedReviewer(['{"verdict":"pass","reason":"ok"}'], captures);
        await reviewMilestoneEvidence({
            milestone: '点导出能出文件', evidence: '', exitCode: 0, output: '',
            contract: { reviewRubric: { id: 'a1', claim: '点导出能出文件', rubric: ['判据一'] } },
            reviewer, config: T36_CFG, logger: QUIET,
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
            reviewer: t36CannedReviewer(['{"verdict":"pass","reason":"ok"}'], captures2), config: T36_CFG, logger: QUIET,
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

test('★★★ 历史**全量**给评审员（不再只取最近 3 轮；按时间从早到晚）', async () => {
    // 走真链路：前 4 轮都拒，第 5 轮看历史 —— 应带全部 4 条 reject（第 1 轮也不再被丢）。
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
    const hist = seen[4].reviewHistory;
    assert.equal(hist.length, 4, `★ 4 条 reject 全部保留（实际 ${hist.length}）`);
    assert.ok(hist.every((one) => String(one.reason).includes('第')), '每条都有理由');
    for (const round of [1, 2, 3, 4]) {
        assert.ok(hist.some((one) => String(one.reason).includes(`第${round}轮也没过`)), `★ 第${round}轮在历史里`);
    }
    assert.ok(String(hist[0].reason).includes('第1轮也没过'), '★ 最早一条排在最前（按时间从早到晚）');
    assert.ok(String(hist[3].reason).includes('第4轮也没过'), '★ 最近一次排在最后');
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

test('★★★ 历史证据保留**完整原文**（不再截成 240 字、不加省略号）；旧上限常量已删', async () => {
    const criticModule = await import('../src/critic.js');
    assert.equal('RUBRIC_HISTORY_EVIDENCE_MAX' in criticModule, false, '★ RUBRIC_HISTORY_EVIDENCE_MAX 已删');
    assert.equal('RUBRIC_REVIEW_HISTORY_LIMIT' in criticModule, false, '★ RUBRIC_REVIEW_HISTORY_LIMIT 已删');
    const long = 'A'.repeat(300);
    const outLong = rubricReviewHistoryOf([
        { kind: 'reject', accept: { acceptance: 'a1', evidence: long }, reason: '【rubric 1】太长' },
    ], { acceptanceId: 'a1' });
    const summary = outLong[0].evidenceSummary;
    assert.equal(summary, long, '★ 300 字证据原样保留，不截断不加省略号');
    assert.equal(summary.endsWith('…'), false, '★ 不再有截断省略号');
    const exact = rubricReviewHistoryOf([
        { kind: 'reject', accept: { acceptance: 'a1', evidence: 'B'.repeat(240) }, reason: '【rubric 1】刚好' },
    ], { acceptanceId: 'a1' });
    assert.equal(exact[0].evidenceSummary, 'B'.repeat(240), '240 字原样保留');
    const over = rubricReviewHistoryOf([
        { kind: 'reject', accept: { acceptance: 'a1', evidence: 'C'.repeat(241) }, reason: '【rubric 1】超一字' },
    ], { acceptanceId: 'a1' });
    assert.equal(over[0].evidenceSummary, 'C'.repeat(241), '★ 241 字也原样保留（不再 240 + 「…」）');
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
