// 验收员截断识别与关键读数（2026-12-19 复核方案 §4.3）：
//   · 里程碑验收员额度 800 ⇒ 2048；
//   · collectStream 只增字段：reasoningChars（思考字数）+ finishKind（finish.reason.kind）；
//   · finishKind=max-tokens 且正文空/不合法 ⇒ 报「输出被上限截断（思考 X 字、正文 Y 字）」，
//     不再叫「空回复：模型什么也没回」；正常 stop 空正文才叫空回复；被中止/错误各按各的；
//   · 关键读数写进失败告警与未评审欠账证据摘要（不往会话正文塞、不加 UI）。
//   · 仍然：degraded=true（未评审），绝不放行。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    collectStream,
    reviewMilestoneEvidence,
    REVIEWER_MAX_TOKENS,
    REVIEW_RAW_EXCERPT_MAX,
} from '../src/critic.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const QUIET = { warn() {}, info() {}, debug() {}, error() {} };

/** 假流：按给定 chunks 原样吐出；同时记录每次调用收到的参数。 */
function streamLlm(chunks, calls = []) {
    return {
        calls,
        stream(options) {
            calls.push(options);
            return (async function* generate() {
                for (const chunk of chunks) yield chunk;
            })();
        },
    };
}

/** 按调用序号返回不同 chunks 的假 llm（记录参数）。 */
function sequencedLlm(replyChunks, calls = []) {
    return {
        calls,
        stream(options) {
            const index = calls.length;
            calls.push(options);
            const chunks = replyChunks[Math.min(index, replyChunks.length - 1)];
            return (async function* generate() {
                for (const chunk of chunks) yield chunk;
            })();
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

test('★ 里程碑验收员额度：从 800 抬到 2048（只此一路）', async () => {
    const calls = [];
    const llm = streamLlm([
        { type: 'text-delta', text: '{"verdict":"pass","reason":"够"}' },
        { type: 'finish', reason: { kind: 'stop' } },
    ], calls);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1 能过', evidence: 'node --version', exitCode: 0, output: 'v22', llm, logger: QUIET,
    });
    assert.equal(review.degraded, false);
    assert.equal(REVIEWER_MAX_TOKENS, 2048, '★ 验收员额度常量 = 2048');
    assert.equal(calls[0].maxTokens, 2048, '★ 实际传给模型的 maxTokens 必须是 2048');
    assert.equal(calls[0].reasoningEffort, undefined, '★ 不强行关思考：不传 reasoningEffort（保持配置原值）');
});

test('★ 截断识别①：finish=max-tokens + 只有思考 + 正文 0 字 ⇒ 报「输出被上限截断」，不叫空回复', async () => {
    const warnings = [];
    const llm = streamLlm([
        { type: 'reasoning-delta', index: 0, text: '我想了很久很久' },
        { type: 'reasoning-delta', index: 0, text: '还是没写出来' },
        { type: 'finish', reason: { kind: 'max-tokens' } },
    ]);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1 能过', evidence: 'node --version', exitCode: 0, output: 'v22',
        llm, logger: { warn: (m) => warnings.push(String(m)), info() {} },
    });
    assert.equal(review.degraded, true, '★ 截断仍归「未评审」');
    assert.ok(
        review.reason.includes('输出被上限截断（思考 13 字、正文 0 字）'),
        `★ 必须报截断 + 思考/正文字数（实际：${review.reason}）`,
    );
    assert.ok(review.reason.includes('思考占满了额度'), '★ 正文为空要说「思考占满了额度」');
    assert.ok(!review.reason.includes('空回复'), `★ 不再叫空回复（实际：${review.reason}）`);
    assert.ok(!review.reason.includes('模型什么也没回'), '★ 不再说模型什么也没回');
    // 截断类会触发同路线加额重试（第 2 次 4096）；两次的读数都应进失败告警。
    const allWarnings = warnings.join('\n');
    assert.ok(allWarnings.includes('关键读数：'), '★ 失败告警必须带关键读数');
    for (const needle of ['路线=主路线', '第1次', '第2次', '耗时=', 'maxTokens=2048', 'maxTokens=4096', 'finish=max-tokens', '思考=13字', '正文=0字', `原文摘录上限=${REVIEW_RAW_EXCERPT_MAX}字`]) {
        assert.ok(allWarnings.includes(needle), `★ 失败告警缺读数「${needle}」`);
    }
    // reason（=未评审欠账证据摘要来源）带最后一次尝试的关键读数。
    for (const needle of ['路线=主路线', '第2次', '耗时=', 'maxTokens=4096', 'finish=max-tokens', '思考=13字', '正文=0字', `原文摘录上限=${REVIEW_RAW_EXCERPT_MAX}字`]) {
        assert.ok(review.reason.includes(needle), `★ 未评审 reason（欠账证据摘要来源）缺读数「${needle}」`);
    }
});

test('★ 截断识别②：finish=max-tokens + 正文半截 JSON ⇒ 仍叫「输出被上限截断」', async () => {
    const llm = streamLlm([
        { type: 'reasoning-delta', index: 0, text: '思考了五个字' },
        { type: 'text-delta', text: '{"verdict":"pass","reason":"证据支持' },
        { type: 'finish', reason: { kind: 'max-tokens' } },
    ]);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', llm, logger: QUIET,
    });
    assert.equal(review.degraded, true);
    assert.ok(
        review.reason.includes('输出被上限截断（思考 6 字、正文 32 字）'),
        `★ 有正文但被截断也报截断（实际：${review.reason}）`,
    );
    assert.ok(!review.reason.includes('思考占满了额度'), '★ 正文非空不说思考占满');
    assert.ok(!review.reason.includes('空回复'));
});

test('★ 截断识别③：正常 stop 空正文才叫「空回复：模型什么也没回」', async () => {
    const llm = streamLlm([{ type: 'finish', reason: { kind: 'stop' } }]);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', llm, logger: QUIET,
    });
    assert.equal(review.degraded, true);
    assert.ok(review.reason.includes('空回复：模型什么也没回'), `★ stop 空正文 = 空回复（实际：${review.reason}）`);
    assert.ok(!review.reason.includes('输出被上限截断'));
    assert.ok(review.reason.includes('finish=stop'), '★ 读数记录 finish=stop');
});

test('★ 截断识别④：被中止 / 错误各按各的，不混成空回复', async () => {
    const aborted = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok',
        llm: streamLlm([{ type: 'reasoning-delta', text: '想了' }, { type: 'finish', reason: { kind: 'aborted' } }]),
        logger: QUIET,
    });
    assert.equal(aborted.degraded, true);
    assert.ok(aborted.reason.includes('被中止'), `★ 中止要按中止说（实际：${aborted.reason}）`);
    assert.ok(!aborted.reason.includes('空回复'));
    assert.ok(aborted.reason.includes('finish=aborted'));

    const errored = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok',
        llm: streamLlm([{ type: 'finish', reason: { kind: 'error', failure: { message: '上游 503' } } }]),
        logger: QUIET,
    });
    assert.equal(errored.degraded, true);
    assert.ok(errored.reason.includes('调用失败：上游 503'), `★ 错误要按调用失败说（实际：${errored.reason}）`);
    assert.ok(!errored.reason.includes('空回复'));
    assert.ok(errored.reason.includes('finish=error'));
});

test('★ 关键读数落盘：真实验收员截断 → 未评审欠账证据摘要含读数；工具回执（会话正文）不塞读数', async () => {
    const warnings = [];
    const ledger = createLedger(memoryLedgerPort());
    const llm = {
        stream: () => (async function* generate() {
            yield { type: 'reasoning-delta', index: 0, text: '想'.repeat(120) };
            yield { type: 'finish', reason: { kind: 'max-tokens' } };
        })(),
    };
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'v22' }),
        reviewEvidence: (input) => reviewMilestoneEvidence({
            ...input, llm, logger: { warn: (m) => warnings.push(String(m)), info() {} },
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
    assert.ok(!String(result.message).includes('关键读数'), '★ 关键读数不往会话正文（工具回执）塞');
    assert.ok(String(result.message).includes('同一份证据可以原样再交'), '★ 回执仍说清未评审≠被拒');

    const listed = await note.execute({ action: 'list' }, exec);
    assert.equal(listed.debts.length, 1);
    const evidence = String(listed.debts[0].evidence);
    assert.ok(evidence.includes('输出被上限截断'), '★ 欠账证据摘要带截断分类');
    assert.ok(evidence.includes('关键读数：'), '★ 欠账证据摘要带关键读数');
    for (const needle of ['路线=主路线', '第2次', 'maxTokens=4096', 'finish=max-tokens', '思考=120字', '正文=0字', `原文摘录上限=${REVIEW_RAW_EXCERPT_MAX}字`]) {
        assert.ok(evidence.includes(needle), `★ 欠账证据摘要缺读数「${needle}」`);
    }
    assert.ok(warnings.join('\n').includes('关键读数：'), '★ 失败告警带关键读数');
});

test('★ 截断识别⑤：重试后仍被截断（同路线第 2 次已加额到 4096）仍如实说截断且未评审', async () => {
    const calls = [];
    const llm = sequencedLlm([
        [
            { type: 'reasoning-delta', text: '想'.repeat(10) },
            { type: 'finish', reason: { kind: 'max-tokens' } },
        ],
        [
            { type: 'reasoning-delta', text: '想'.repeat(20) },
            { type: 'finish', reason: { kind: 'max-tokens' } },
        ],
    ], calls);
    const review = await reviewMilestoneEvidence({
        milestone: 'M1', evidence: 'echo ok', exitCode: 0, output: 'ok', llm, logger: QUIET,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].maxTokens, 2048);
    assert.equal(calls[1].maxTokens, 4096);
    assert.equal(review.degraded, true, '★ 仍是未评审，绝不放行');
    assert.ok(review.reason.includes('输出被上限截断（思考 20 字、正文 0 字）'));
    assert.ok(review.reason.includes('第2次'), '★ 读数记录最后一次是第 2 次');
    assert.ok(review.reason.includes('maxTokens=4096'), '★ 读数记录最后一次 4096');
});
