// 验收员截断识别与降级（2026-12-19 复核方案 §4.3；2026-12-20 不设输出上限；0.5.7 起走固定 reviewer 子代理）：
//   · 里程碑验收员调用**不传 maxTokens**（子代理沿用 critic 配置的模型路由，由 provider 自己决定物理上限）；
//   · collectStream 只增字段：reasoningChars（思考字数）+ finishKind（finish.reason.kind）——
//     软信号二审那一路仍用它；
//   · 固定验收员这一路：provider 物理截断（子代理 stopReason=max-tokens）⇒ 未评审（degraded），
//     绝不重试加额 / 换模型 / 伪装通过；空回复 / 半截 JSON / 形状不对 / 白名单外各自如实说明；
//   · 失败原因带模型原文摘录进未评审欠账证据摘要，不往会话正文（工具回执）塞读数。
//   · 仍然：degraded=true（未评审），绝不放行。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    collectStream,
    reviewMilestoneEvidence,
    REVIEW_RAW_EXCERPT_MAX,
} from '../src/critic.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const QUIET = { warn() {}, info() {}, debug() {}, error() {} };
const ROUTE = { provider: 'p', model: 'm' };

/** 假固定验收员：返回给定的 run 结果（记录每次收到的请求）。 */
function fixedRun(run, calls = []) {
    return {
        calls,
        async review(request) {
            calls.push(request);
            return {
                ok: run.ok !== false,
                degraded: run.degraded === true,
                text: run.text ?? '',
                stopReason: run.stopReason ?? 'completed',
                error: run.error ?? null,
                identity: {
                    parentSessionId: 'lead-trunc', childId: 'child-1', name: 'reviewer', label: '里程碑验收员',
                    provider: 'spawn', presetId: 'dsh-goal-contract-reviewer',
                    created: false, reused: true, coldRestore: true, persisted: true,
                },
                messageId: 'msg-trunc', transport: 'send', aborted: run.aborted === true,
            };
        },
    };
}

test('★ collectStream：只增字段 —— 旧 text/error 不变，新增 reasoningChars 与 finishKind', async () => {
    const collected = await collectStream((async function* generate() {
        yield { type: 'reasoning-delta', index: 0, text: '先想' };
        yield { type: 'reasoning-delta', index: 0, text: '再想一步' };
        yield { type: 'text-delta', text: '{"verdict":"pass"' };
        yield { type: 'text-delta', text: ',"reason":"ok"}' };
        yield { type: 'finish', reason: { kind: 'stop' } };
    })());
    assert.equal(collected.text, '{"verdict":"pass","reason":"ok"}', '★ 旧 text 行为不变');
    assert.equal(collected.error, '', '★ 旧 error 行为不变');
    assert.equal(collected.reasoningChars, 6, '★ 思考字数 = 各 reasoning-delta 字数之和（2+4）');
    assert.equal(collected.finishKind, 'stop', '★ 记录 finish.reason.kind');

    const maxed = await collectStream((async function* generate() {
        yield { type: 'reasoning-delta', index: 0, text: '想'.repeat(30) };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
    })());
    assert.equal(maxed.text, '');
    assert.equal(maxed.error, '', '★ max-tokens 不走旧 error 字段（旧行为不变）');
    assert.equal(maxed.reasoningChars, 30);
    assert.equal(maxed.finishKind, 'max-tokens');

    const errored = await collectStream((async function* generate() {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: '上游 503' } } };
    })());
    assert.equal(errored.error, '上游 503', '★ error 仍只在 finish.kind=error 时非空');
    assert.equal(errored.finishKind, 'error');
});

test('★ 固定验收员调用**不传 maxTokens / timeout / budget**（不设输出上限；只此一路）', async () => {
    const calls = [];
    const reviewer = fixedRun({ text: '{"verdict":"pass","reason":"够"}' }, calls);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1 能过', evidence: 'node --version', exitCode: 0, output: 'v22',
        reviewer, route: ROUTE, logger: QUIET,
    });
    assert.equal(review.degraded, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(calls[0]).sort(), ['parent', 'prompt'],
        '★ 固定验收员只收 parent + prompt（没有 maxTokens / timeout / budget / temperature）');
    assert.equal('maxTokens' in calls[0], false, '★ 验收员调用不带 maxTokens（没有 2048/4096 上限）');
    assert.equal(review.model, 'm');
    assert.equal(review.provider, 'p');
});

test('★ 截断①：子代理因 provider 物理上限截断（stopReason=max-tokens）⇒ 未评审，不叫空回复、不加额重试', async () => {
    const warnings = [];
    const calls = [];
    const reviewer = fixedRun({
        ok: false, degraded: true, text: '', stopReason: 'max-tokens',
        error: '验收员子代理未正常完成（stopReason=max-tokens）',
    }, calls);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1 能过', evidence: 'node --version', exitCode: 0, output: 'v22',
        reviewer, route: ROUTE, logger: { warn: (m) => warnings.push(String(m)), info() {} },
    });
    assert.equal(review.degraded, true, '★ 截断仍归「未评审」');
    assert.equal(review.verdict, 'pass', '★ degraded 形状不变（调用方按未评审记账）');
    assert.ok(review.reason.includes('stopReason=max-tokens'), `★ 必须报出截断的 stopReason（实际：${review.reason}）`);
    assert.ok(review.reason.includes('没有经过有效评审'), '★ 如实说没经过有效评审');
    assert.ok(!review.reason.includes('空回复'), `★ 不叫空回复（实际：${review.reason}）`);
    assert.equal(calls.length, 1, '★ 截断不重试、不换模型（没有截断加额重试）');
    const allWarnings = warnings.join('\n');
    assert.ok(allWarnings.includes('stopReason=max-tokens'), '★ 失败告警带截断原因');
    assert.ok(allWarnings.includes('childId=child-1'), '★ 失败告警带固定 reviewer 的 childId');
    assert.ok(allWarnings.includes('reviewer'), '★ 失败告警带固定 reviewer 名称');
    assert.equal(allWarnings.includes('maxTokens'), false, '★ 告警里不再有 maxTokens（输出上限已取消）');
    assert.equal(review.reason.includes('maxTokens'), false, '★ reason 里不再有 maxTokens');
});

test('★ 截断②：正常完成但正文是半截 JSON ⇒ 仍归「被 token 截断」，未评审', async () => {
    const reviewer = fixedRun({ text: '{"verdict":"pass","reason":"证据支持' });
    const review = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', reviewer, route: ROUTE, logger: QUIET,
    });
    assert.equal(review.degraded, true);
    assert.ok(review.reason.includes('被 token 截断'), `★ 半截 JSON 要说清是截断（实际：${review.reason}）`);
    assert.ok(review.reason.includes('模型最后返回：'), '★ 降级原因附原文摘录');
    assert.ok(review.reason.includes('{"verdict":"pass"'), '★ 原文看得见');
});

test('★ 截断③：正常完成但正文为空才叫「空回复：模型什么也没回」', async () => {
    const reviewer = fixedRun({ text: '' });
    const review = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', reviewer, route: ROUTE, logger: QUIET,
    });
    assert.equal(review.degraded, true);
    assert.ok(review.reason.includes('空回复：模型什么也没回'), `★ 空正文 = 空回复（实际：${review.reason}）`);
    assert.ok(!review.reason.includes('被 token 截断'));
});

test('★ 截断④：stopReason=aborted / error 各按各的，不混成空回复；都归未评审', async () => {
    const aborted = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', route: ROUTE, logger: QUIET,
        reviewer: fixedRun({ ok: false, degraded: true, stopReason: 'aborted', error: '验收员子代理未正常完成（stopReason=aborted）' }),
    });
    assert.equal(aborted.degraded, true);
    assert.ok(aborted.reason.includes('stopReason=aborted'), `★ 中止要按中止说（实际：${aborted.reason}）`);
    assert.ok(!aborted.reason.includes('空回复'));
    assert.ok(aborted.reason.includes('没有经过有效评审'));

    const errored = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', route: ROUTE, logger: QUIET,
        reviewer: fixedRun({ ok: false, degraded: true, stopReason: 'error', error: '验收员子代理未正常完成（stopReason=error）；上游 503' }),
    });
    assert.equal(errored.degraded, true);
    assert.ok(errored.reason.includes('上游 503'), `★ 错误原文要带出来（实际：${errored.reason}）`);
    assert.ok(!errored.reason.includes('空回复'));
});

test('★ 截断⑤：原文摘录长度仍有固定上限（240 字，超长以省略号结尾）——reason 不被撑爆', async () => {
    const long = 'x'.repeat(REVIEW_RAW_EXCERPT_MAX + 500);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', route: ROUTE, logger: QUIET,
        reviewer: fixedRun({ text: long }),
    });
    assert.equal(review.degraded, true);
    assert.ok(review.reason.includes(`${'x'.repeat(REVIEW_RAW_EXCERPT_MAX)}…`), '★ 原文摘录超长以省略号结尾');
    assert.ok(review.reason.length <= 520, `★ reason 长度有界（实测 ${review.reason.length}）`);
    assert.ok(review.reason.length < long.length, '★ 原文不许整段无界拼进 reason');
});

test('★ 未评审留痕：真实验收员截断 → 欠账证据摘要带原因与 childId；工具回执（会话正文）不塞关键读数', async () => {
    const warnings = [];
    const ledger = createLedger(memoryLedgerPort());
    const truncating = fixedRun({
        ok: false, degraded: true, text: '', stopReason: 'max-tokens',
        error: '验收员子代理未正常完成（stopReason=max-tokens）',
    });
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'v22' }),
        reviewEvidence: (input, callContext) => reviewMilestoneEvidence({
            ...input,
            reviewer: truncating,
            parent: callContext?.parent ?? null,
            route: ROUTE,
            logger: { warn: (m) => warnings.push(String(m)), info() {} },
        }),
    });
    const lifecycle = defs.find((one) => one.name === 'goal_lifecycle');
    const milestone = defs.find((one) => one.name === 'goal_milestone');
    const note = defs.find((one) => one.name === 'goal_note');
    const exec = { agent: { session: { id: 's-trunc-debt' } } };
    await lifecycle.execute({ action: 'declare', objective: '截断留痕', acceptance: ['跑通测试'] }, exec);
    const result = await milestone.execute({ action: 'accept', index: 1, evidence: 'node --version' }, exec);
    assert.equal(result.ok, false, '★ 截断仍不算完成');
    assert.equal(result.reviewerDown, true);
    assert.equal(truncating.calls.length, 1, '★ 截断只发一轮（不再有同路线/兜底重试）');
    assert.ok(!String(result.message).includes('关键读数'), '★ 关键读数不往会话正文（工具回执）塞');
    assert.ok(!String(result.message).includes('maxTokens'), '★ 回执不出现 maxTokens');
    assert.ok(String(result.message).includes('同一份证据可以原样再交'), '★ 回执仍说清未评审≠被拒');

    const listed = await note.execute({ action: 'list' }, exec);
    assert.equal(listed.debts.length, 1);
    const evidence = String(listed.debts[0].evidence);
    assert.ok(evidence.includes('stopReason=max-tokens'), '★ 欠账证据摘要带截断原因');
    assert.ok(evidence.includes('没有经过有效评审'), '★ 欠账证据摘要说清未评审');
    assert.equal(evidence.includes('maxTokens'), false, '★ 欠账证据摘要里没有 maxTokens');
    const allWarnings = warnings.join('\n');
    assert.ok(allWarnings.includes('childId=child-1'), '★ 失败告警带固定 reviewer 身份 childId');
    assert.ok(allWarnings.includes('stopReason=max-tokens'), '★ 失败告警带截断原因');
});
