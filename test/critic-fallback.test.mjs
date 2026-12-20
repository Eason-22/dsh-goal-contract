/**
 * 兜底路线（config.fallback）在 0.5.7 的边界：
 *
 * ★★ 里程碑验收员 = 每个会话固定的具名 reviewer 子代理 —— **换模型 = 换人**，违反「每次同一人」：
 *   固定验收员这一路**不再有兜底路线**：子代理失败 / 非 JSON / 被取消 ⇒ 直接 degraded（未评审），
 *   绝不换 config.fallback 的模型再问一遍，也不退回裸 llm.stream。
 * ★ 软信号二审 / 问句卡审批二审是旧用途（不改）：软信号二审仍保留「主路线失败 → config.fallback」兜底；
 *   这里留一条对照用例钉住它没被顺手改坏。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { reviewMilestoneEvidence, reviewSoftSignal } from '../src/critic.js';

const CONTRACT = {
    objective: '做目标面板',
    allow: ['src/**'],
    deny: [],
    acceptance: ['测试通过'],
};

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

const streamOf = (text) => (async function* () {
    yield { type: 'text-delta', text };
    yield { type: 'finish', reason: { kind: 'stop' } };
}());

test('固定验收员：不再换 config.fallback 兜底（换模型 = 换人）—— 只发一轮，失败直接未评审', async () => {
    const calls = [];
    const reviewer = {
        async review(request) {
            calls.push(request);
            return {
                ok: false, degraded: true, text: '', stopReason: 'error',
                error: '验收员子代理未正常完成（stopReason=error）',
                identity: {
                    parentSessionId: 'lead-fb', childId: 'child-1', name: 'reviewer', label: '里程碑验收员',
                    provider: 'spawn', presetId: 'dsh-goal-contract-reviewer',
                    created: false, reused: true, coldRestore: true, persisted: true,
                },
                messageId: 'msg-fb', transport: 'send', aborted: false,
            };
        },
    };
    const result = await reviewMilestoneEvidence({
        milestone: '测试全绿',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 8',
        contract: CONTRACT,
        reviewer,
        route: { provider: 'primary-x', model: 'm1' },
        config: {
            provider: 'primary-x',
            model: 'm1',
            fallback: { provider: 'backup-y', model: 'm2' },
        },
        logger: silentLogger,
    });
    assert.equal(calls.length, 1, '★ 固定验收员只发一轮：不重试、不换第二条路线（换模型=换人）');
    assert.equal(result.degraded, true, '★ 子代理失败 ⇒ 未评审（绝不伪装 pass）');
    assert.equal(result.verdict, 'pass', '★ degraded 口径形状不变（调用方按未评审记账）');
    assert.equal(result.provider, 'primary-x', '★ 结果身份仍是 critic 配置的主路线（没有换到 backup-y）');
    assert.equal(result.model, 'm1');
    assert.match(result.reason, /验收员子代理未完成评审/u);
    assert.match(result.reason, /没有经过有效评审/u);
    assert.equal(/backup-y|兜底路线/u.test(result.reason), false, '★ 理由里不再出现「切到兜底路线」');
});

test('固定验收员：非合法 JSON 也不再换 fallback 模型重问 —— 直接未评审', async () => {
    let calls = 0;
    const reviewer = {
        async review() {
            calls += 1;
            return {
                ok: true, degraded: false, text: '这不是 JSON，只是一段说明', stopReason: 'completed', error: null,
                identity: { childId: 'child-1', name: 'reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                messageId: 'm2', transport: 'send', aborted: false,
            };
        },
    };
    const result = await reviewMilestoneEvidence({
        milestone: '分支都测过',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 2',
        contract: CONTRACT,
        reviewer,
        route: { provider: 'primary-x', model: 'm1' },
        config: { provider: 'primary-x', model: 'm1', fallback: { provider: 'backup-y', model: 'm2' } },
        logger: silentLogger,
    });
    assert.equal(calls, 1, '★ 同一固定验收员只收一轮；不换模型重问');
    assert.equal(result.degraded, true);
    assert.equal(result.provider, 'primary-x');
    assert.equal(result.model, 'm1');
    assert.match(result.reason, /不是合法 JSON/u);
});

test('对照：软信号二审仍保留兜底路线（主路线抛错 → 换 config.fallback 重试一次）', async () => {
    const seen = [];
    const llm = {
        stream({ provider }) {
            seen.push(provider);
            if (provider === 'primary-x') throw new Error('429 TPM limit reached');
            return streamOf('{"verdict":"none","reason":"","suggestion":""}');
        },
    };
    const result = await reviewSoftSignal({
        signal: { rule: 'no-progress', detail: '6 轮没进展', tool: 'write_file', goalId: 's-fallback' },
        contract: CONTRACT,
        llm,
        config: { provider: 'primary-x', model: 'm1', fallback: { provider: 'backup-y', model: 'm2' } },
        logger: silentLogger,
    });
    assert.deepEqual(seen, ['primary-x', 'backup-y'], '★ 软信号二审（旧用途不改）仍走主路线 → 兜底路线');
    assert.equal(result.degraded, false);
    assert.equal(result.provider, 'backup-y');
    assert.equal(result.model, 'm2');
});
