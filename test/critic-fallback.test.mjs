/**
 * 里程碑二审的**兜底路线**（2026-11-23 加）：主路线调不通 / 两次都没回合法 JSON 时，
 * 换 config.fallback 再走一轮，而不是直接降级成「未评审 → 照常放行」。
 *
 * 真机事故背景：siliconflow/Qwen3-8B 实测两次 429 + 一次非 JSON，三次全部退化成放行，
 * 连一条「README 已写明」的不相干证据都被判过 —— 这才是必须补兜底的原因。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { reviewMilestoneEvidence } from '../src/critic.js';

const CONTRACT = {
    objective: '做目标面板',
    allow: ['src/**'],
    deny: [],
    acceptance: ['测试通过'],
};

const silentLogger = { info() {}, warn() {}, error() {} };

const streamOf = (text) => (async function* () {
    yield { type: 'text-delta', text };
}());

test('兜底：主路线抛错时自动换 fallback，并按兜底结论返回', async () => {
    const seen = [];
    const llm = {
        stream({ provider }) {
            seen.push(provider);
            if (provider === 'primary-x') throw new Error('429 TPM limit reached');
            return streamOf('{"verdict":"pass","reason":"输出证明了里程碑"}');
        },
    };
    const result = await reviewMilestoneEvidence({
        milestone: '测试全绿',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 8',
        contract: CONTRACT,
        llm,
        config: {
            provider: 'primary-x',
            model: 'm1',
            fallback: { provider: 'backup-y', model: 'm2' },
        },
        logger: silentLogger,
    });
    assert.deepEqual(seen, ['primary-x', 'primary-x', 'backup-y'], '★ t85：抛异常也先在本路线重试一次，再换兜底路线');
    assert.equal(result.degraded, false);
    assert.equal(result.verdict, 'pass');
    // ★ 「是不是兜底答的」看 provider/model 身份即可（返回值键集是安全不变量，别加字段）
    assert.equal(result.provider, 'backup-y');
    assert.equal(result.model, 'm2');
});

test('兜底：主路线两次都不是合法 JSON 时换 fallback，并保留兜底的「不够」结论', async () => {
    const llm = {
        stream({ provider }) {
            if (provider === 'primary-x') return streamOf('这不是 JSON，只是一段说明');
            return streamOf('{"verdict":"insufficient","reason":"输出没有覆盖分支"}');
        },
    };
    const result = await reviewMilestoneEvidence({
        milestone: '分支都测过',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 2',
        contract: CONTRACT,
        llm,
        config: {
            provider: 'primary-x',
            model: 'm1',
            fallback: { provider: 'backup-y', model: 'm2' },
        },
        logger: silentLogger,
    });
    assert.equal(result.degraded, false);
    assert.equal(result.verdict, 'insufficient');
    assert.equal(result.provider, 'backup-y');
    assert.equal(result.model, 'm2');
    assert.match(result.reason, /分支/);
});

test('兜底：两条路线都失败才降级，且理由点名「都试过」', async () => {
    const llm = {
        stream({ provider }) {
            if (provider === 'primary-x') throw new Error('429');
            throw new Error('503 unavailable');
        },
    };
    const result = await reviewMilestoneEvidence({
        milestone: '测试全绿',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 8',
        contract: CONTRACT,
        llm,
        config: {
            provider: 'primary-x',
            model: 'm1',
            fallback: { provider: 'backup-y', model: 'm2' },
        },
        logger: silentLogger,
    });
    assert.equal(result.degraded, true);
    assert.equal(result.verdict, 'pass');
    // 两条都试过之后，最后留在返回里的身份是兜底那条
    assert.equal(result.provider, 'backup-y');
    assert.equal(result.model, 'm2');
    assert.match(result.reason, /主路线与兜底路线都试过|都没给出有效结论/);
    assert.match(result.reason, /503/);
});

test('兜底：没配 fallback（或与主路线相同）时不会多走第二条路线（只在本路线内重试一次）', async () => {
    let calls = 0;
    const llm = {
        stream() {
            calls += 1;
            throw new Error('429');
        },
    };
    const result = await reviewMilestoneEvidence({
        milestone: '测试全绿',
        acceptanceTitle: '验收',
        evidence: 'node --test',
        exitCode: 0,
        output: 'pass 8',
        contract: CONTRACT,
        llm,
        config: { provider: 'primary-x', model: 'm1' },
        logger: silentLogger,
    });
    // ★ t85：抛异常也走「重试 + 兜底」同一条链 ⇒ 同一条路线最多调 2 次（重试一次）。
    //   但**没有第二条路线**（没配 fallback）⇒ 不会多走一条路线。
    assert.equal(calls, 2);
    assert.equal(result.degraded, true);
    // 没配 fallback → 只走主路线，返回的身份仍是主路线
    assert.equal(result.model, 'm1');
    assert.equal(result.provider, 'primary-x');
});
