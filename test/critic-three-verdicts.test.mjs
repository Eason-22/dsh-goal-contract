/**
 * 二审（里程碑验收员）结论**三档**：pass / insufficient / needs-human。
 *
 * ★ 为什么要有第三档（2026-12-03 用户拍板）：
 *   老口径只有「够 / 不够」两档，于是「界面好不好看」「用户满不满意」这种
 *   **机器判不出真伪**的结论只能被硬塞进「不够」→ 变成「再补一条证据」，
 *   可它永远补不上（补出来的还是一句主观描述）。
 *   那是把「机器判不了」错当成「证据不够」，逼着人无限补证。
 *   needs-human 这一档专门装「得由人来定」—— 它**不再要补证**。
 *
 * ★ 本文件钉三件事：
 *   ① 白名单恰好是三档（不多不少）；
 *   ② 解析器认第三档，但**瞎编的值仍然不认**（白名单不是摆设）；
 *   ③ 「连续 2 次 insufficient 自动升级人档」这个纯函数的行为。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 critic-locked-criteria.test.mjs）——
 *   假 llm 一律用内联常量表达。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    REVIEWER_VERDICTS,
    buildReviewerSystemPrompt,
    escalateAfterInsufficient,
    parseReviewerVerdict,
    reviewMilestoneEvidence,
} from '../src/critic.js';

const QUIET = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };
// 内联假「固定验收员子代理」：吐回固定回复，并把**实际收到的 system / user 提示词**记下来
//（0.5.7 起整段 prompt = system + '\n\n' + user 交给同一固定 reviewer；照 acceptance-reviewer.test.mjs 口径）。
const fakeLlm = (reply, seen = {}) => ({
    async review(request) {
        const prompt = String(request?.prompt ?? '');
        const markers = ['\n\n这条里程碑的原文：', '\n\n这条验收条目的原文：', '\n\n这条验收要证明的是：'];
        let cut = -1;
        for (const marker of markers) {
            const at = prompt.indexOf(marker);
            if (at >= 0 && (cut < 0 || at < cut)) cut = at;
        }
        seen.prompt = prompt;
        seen.system = cut >= 0 ? prompt.slice(0, cut) : prompt;
        seen.user = cut >= 0 ? prompt.slice(cut + 2) : '';
        return {
            ok: true, degraded: false, text: reply, stopReason: 'completed', error: null,
            identity: { childId: 'child-test', name: 'reviewer', created: false, reused: true, coldRestore: true, persisted: true },
            messageId: 'msg-test', transport: 'send', aborted: false,
        };
    },
});

test('★ 三档白名单：结论只有 pass / insufficient / needs-human 三档', () => {
    assert.deepEqual([...REVIEWER_VERDICTS], ['pass', 'insufficient', 'needs-human']);
    assert.equal(REVIEWER_VERDICTS.length, 3, '★ 只有三档（多一档少一档都不行）');
    assert.ok(REVIEWER_VERDICTS.includes('needs-human'), '★ 第三档必须在白名单里');
});

test('★ 解析器：needs-human 是合法结论，且理由原样带回', () => {
    const parsed = parseReviewerVerdict('{"verdict":"needs-human","reason":"界面好不好看要人来定"}');
    assert.equal(parsed?.verdict, 'needs-human', '★ 第三档必须能被解析认出（不是 null）');
    assert.equal(parsed?.reason, '界面好不好看要人来定', '★ 理由原样带回（调用方要拿它给人看）');
});

test('★ 解析器：瞎编的值仍然不认（白名单不是摆设）', () => {
    assert.equal(parseReviewerVerdict('{"verdict":"maybe"}'), null);
    assert.equal(parseReviewerVerdict('{"verdict":"need-human"}'), null, '★ 差一个连字符也不行');
    assert.equal(parseReviewerVerdict('{"verdict":"reject"}'), null, '★ 永远没有「否决」这一档');
});

test('★ 升级规则：连续 1 次不足还只是 insufficient，连续 2 次才升级人档', () => {
    assert.equal(
        escalateAfterInsufficient({ verdict: 'insufficient', consecutiveInsufficient: 1 }),
        'insufficient',
        '★ 第 1 次还够不上升级（先让它自己补一条证据）',
    );
    assert.equal(
        escalateAfterInsufficient({ verdict: 'insufficient', consecutiveInsufficient: 2 }),
        'needs-human',
        '★ 第 2 次连续不足 → 升级成人档（补证补不动了）',
    );
    assert.equal(
        escalateAfterInsufficient({ verdict: 'insufficient', consecutiveInsufficient: 9 }),
        'needs-human',
        '★ 连续更多次也是人档（不会回落回 insufficient）',
    );
});

test('★ 升级规则：pass 与 needs-human 原样返回，不许被改成人档', () => {
    assert.equal(
        escalateAfterInsufficient({ verdict: 'pass', consecutiveInsufficient: 9 }),
        'pass',
        '★ 已经判过的通过不许偷偷改成人档',
    );
    assert.equal(
        escalateAfterInsufficient({ verdict: 'needs-human', consecutiveInsufficient: 0 }),
        'needs-human',
        '★ 已经是人档就还是人档（不重复升级）',
    );
});

test('★ 升级规则是纯函数：不改入参、同样输入永远同样输出、畸形入参不抛错', () => {
    const input = { verdict: 'insufficient', consecutiveInsufficient: 2 };
    const first = escalateAfterInsufficient(input);
    const second = escalateAfterInsufficient(input);
    assert.equal(first, second, '★ 同样输入永远同样输出');
    assert.deepEqual(input, { verdict: 'insufficient', consecutiveInsufficient: 2 }, '★ 不许改入参');
    assert.equal(
        escalateAfterInsufficient({ verdict: 'insufficient' }),
        'insufficient',
        '★ 缺省连续次数为 0 → 不升级',
    );
    assert.doesNotThrow(() => escalateAfterInsufficient({}), '★ 畸形入参不抛错');
});

test('★ 提示词：三档口径都在场，老的「拿不准一律 insufficient」硬口径已删', () => {
    const prompt = buildReviewerSystemPrompt(null);
    assert.match(prompt, /- pass：/u, '★ pass 那档在');
    assert.match(prompt, /- insufficient：/u, '★ insufficient 那档在');
    assert.match(prompt, /- needs-human：/u, '★ needs-human 那档在');
    assert.doesNotMatch(
        prompt,
        /拿不准时必须选 insufficient/u,
        '★ 老硬口径已删（它会把「要人来定」逼成无限补证）',
    );
    assert.match(
        prompt,
        /"verdict":"pass\|insufficient\|needs-human"/u,
        '★ JSON 模板给出三档（模型才知道能这么判）',
    );
});

test('★ 行为：模型判出 needs-human 时，二审如实透传这一档（不是降级、不是 pass）', async () => {
    const seen = {};
    const review = await reviewMilestoneEvidence({
        milestone: '这个界面对用户来说看着舒服',
        evidence: 'echo 看起来还行',
        exitCode: 0,
        output: '看起来还行',
        reviewer: fakeLlm('{"verdict":"needs-human","reason":"好不好看只能人来定"}', seen),
        config: {},
        logger: QUIET,
    });

    assert.equal(review.verdict, 'needs-human', '★ 第三档要原样透传');
    assert.equal(review.degraded, false, '★ 这是有效评审，不是降级放行');
    assert.equal(review.reason, '好不好看只能人来定', '★ 理由要带回（调用方要拿它给人看）');
    assert.match(seen.system ?? '', /needs-human/u, '★ 提示词里得写清第三档（模型才知道能这么判）');
});
