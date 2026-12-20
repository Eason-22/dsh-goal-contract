/**
 * 甲方案③（2026-11-23 用户拍板）：**判据锁契约 + 一条一断言**。
 *
 * 契约口径：验收员提示词写死「只许用契约里的判据、一次列全各断言过/不过、不得新增要求」。
 *
 * 堵的是哪个洞：验收员可以拿契约外的标准加码（比如要求测试名格式、要求某个覆盖率数字 ——
 * 契约里根本没写的东西），也可以把多条断言并成一条打钩（漏判）。
 * 现在提示词写死三条：判据只来自契约原文；断言逐条列全过/不过；不得新增要求。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 tools.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildReviewerSystemPrompt, parseReviewerVerdict, reviewMilestoneEvidence } from '../src/critic.js';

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

test('★ 判据锁契约：提示词写死「只许用契约里的判据」——契约里没写的要求一律不算判据', async () => {
    const seen = {};
    await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        reviewer: fakeLlm('{"assertions":[{"断言":"3 秒自动关","过":true}],"verdict":"pass","reason":"够"}', seen),
        config: {},
        logger: QUIET,
    });
    assert.match(seen.system ?? '', /只许用契约里的判据/u, '★ 判据来源锁死：只许用契约里的判据');
    assert.match(seen.system ?? '', /契约里没写的要求一律不算判据/u, '★ 边界：契约外的门槛不算数');
});

test('★ 判据锁契约+一条一断言：提示词写死「一次列全各断言过/不过」——不许几条并成一条打钩（合并 = 漏判）', async () => {
    const seen = {};
    await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        reviewer: fakeLlm('{"assertions":[{"断言":"3 秒自动关","过":true}],"verdict":"pass","reason":"够"}', seen),
        config: {},
        logger: QUIET,
    });
    assert.match(seen.system ?? '', /一次列全各断言过\/不过/u, '★ 一条一断言：一次列全各断言过/不过');
    assert.match(seen.system ?? '', /一条不许漏、不许几条并成一条（合并 = 漏判）/u, '★ 反例：合并打钩 = 漏判');
    assert.match(seen.system ?? '', /"assertions":/u, '★ 输出格式带逐条断言清单（不是笼统一句）');
});

test('★ 不得新增要求：提示词写死「不得新增要求」——判 insufficient 只许说「哪条断言缺什么证据」', async () => {
    const seen = {};
    await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        reviewer: fakeLlm('{"assertions":[{"断言":"3 秒自动关","过":false}],"verdict":"insufficient","reason":"缺自动关读数"}', seen),
        config: {},
        logger: QUIET,
    });
    assert.match(seen.system ?? '', /不得新增要求/u, '★ 提示词写死：不得新增要求');
    assert.match(seen.system ?? '', /不许提契约外的新条件/u, '★ 边界：只许说缺哪条断言的证据，不许加新条件');
});

test('★ 判据锁契约：结论由断言汇总——全部过才 pass，任何一条不过 → insufficient，只能由人定的 → needs-human', async () => {
    const prompt = buildReviewerSystemPrompt(null);
    assert.match(
        prompt,
        /全部过 → pass；任何一条不过 → insufficient；判不出真伪、必须由人定 → needs-human/u,
        '★ 汇总口径写死（三档）',
    );
    assert.doesNotMatch(
        prompt,
        /拿不准时必须选 insufficient/u,
        '★ 老口径已删：拿不准不再一律塞进 insufficient（会把「要人来定」逼成无限补证）',
    );
    // 对照行为：断言里有一条不过 → 模型按格式回 insufficient，解析照旧认它
    const parsed = parseReviewerVerdict('{"assertions":[{"断言":"A","过":true},{"断言":"B","过":false}],"verdict":"insufficient","reason":"B 缺证据"}');
    assert.equal(parsed?.verdict, 'insufficient', '任一断言不过 → insufficient 能被解析认出');
});

test('★ 对照：带 assertions 的新格式照旧解析 verdict/reason，返回键集不变（安全不变量不破）', async () => {
    const review = await reviewMilestoneEvidence({
        milestone: '浮窗出现后约 3 秒自动关闭',
        evidence: 'node --version',
        exitCode: 0,
        output: 'v22.11.0',
        reviewer: fakeLlm('{"assertions":[{"断言":"3 秒自动关","过":true}],"verdict":"pass","reason":"够"}', {}),
        config: {},
        logger: QUIET,
    });
    assert.equal(review.verdict, 'pass', '带 assertions 的回复照常解析');
    assert.deepEqual(
        Object.keys(review).sort(),
        ['degraded', 'model', 'provider', 'reason', 'verdict'],
        '★ 返回键集不变量：只许「够不够 + 谁审的」，不加任何能改验收条件的字段',
    );
});

test('★ 验收不把技术判断推给用户：契约写「用户确认」时，只判可观察事实，不得把技术判断题抛给用户', async () => {
    const prompt = buildReviewerSystemPrompt(null);
    assert.match(prompt, /不得把技术判断题抛给用户/u, '★ 提示词写死：技术判断题不许抛给用户');
    assert.match(prompt, /用户不判断技术结论/u, '★ 理由写清：用户不判技术');
    assert.match(prompt, /把「用户还没点头」当作证据不足的理由，不合格/u, '★ 反例：用户没点头 ≠ 证据缺口');
    const seen = {};
    await reviewMilestoneEvidence({
        milestone: '增量扩展做完了（用户确认）',
        evidence: 'node --test test/incremental.test.mjs',
        exitCode: 0,
        output: 'ok 3 tests',
        reviewer: fakeLlm('{"assertions":[{"断言":"增量做完了","过":true}],"verdict":"pass","reason":"退出码 0"}', seen),
        config: {},
        logger: QUIET,
    });
    assert.match(seen.system ?? '', /用户不判断技术结论/u, '验收员实际收到的提示词里带着这条规矩');
});
