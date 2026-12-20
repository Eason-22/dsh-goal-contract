/**
 * t33 / C3 专用回归：**证据与条目不匹配 → 判 insufficient → 不记账**。
 *
 * 真机事故（拒绝理由原文「答非所问」）：里程碑要求「A 文件全绿」，
 * 模型拿「B 文件全绿」的证据去标完成 —— 退出码确实是 0，
 * 但这条结论根本没被证明，里程碑却被错误置为已完成。
 *
 * 两层，样本全部取自**真实实现**，不另造一套桩：
 *   ① **验收员层**（纯内存，不 spawn）：真调 `reviewMilestoneEvidence` + 假「固定具名 reviewer 子代理」
 *      （0.5.7 起唯一模型通道：`reviewer.review({ parent, prompt, signal })`；不再接受裸 llm.stream），
 *      覆盖「不匹配 → insufficient / 匹配 → pass / 拿不准 → insufficient」；
 *   ② **账本层**（要跑命令，可能 EPERM）：真调 `goal_accept`，验证 insufficient 时
 *      **账本里没有 accept 条目**（只有 reject 留痕）—— 这是「有牙齿」的证据。
 *
 * ★ 与 `acceptance-reviewer.test.mjs` 的分工：那个文件测「验收员说够 / 不够」，
 *   本文件只钉**匹配性**（证据内容与这一条里程碑对不对得上）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    REVIEWER_VERDICTS,
    parseReviewerVerdict,
    reviewMilestoneEvidence,
} from '../src/critic.js';
import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const QUIET = { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} };

/**
 * 假「每会话固定验收员子代理」（reviewer-agent 控制器形状）：把这一轮该回的文本原样交出，
 * 并从整段 prompt（系统提示词 + '\n\n' + 用户提示词）里拆出它实际收到的 system / user。
 * 0.5.7 起 `reviewMilestoneEvidence` 只走固定 reviewer 通道（不再接受裸 llm.stream）。
 */
function fakeFixedReviewer(reply, seen = {}) {
    return {
        async review(request) {
            const prompt = String(request?.prompt ?? '');
            seen.prompt = prompt;
            seen.requestKeys = request && typeof request === 'object' ? Object.keys(request).sort() : [];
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
                    parentSessionId: 'test', childId: 'child-test', name: 'reviewer', label: '里程碑验收员',
                    provider: 'spawn', presetId: 'dsh-goal-contract-reviewer',
                    created: false, reused: true, coldRestore: true, persisted: true,
                },
                messageId: 'msg-test', transport: 'send', aborted: false,
            };
        },
    };
}

const MILESTONE = 'A 文件（src/a.test.mjs）全部通过：node --test src/a.test.mjs 的 12 条全绿';

/** 真跑命令失败（沙箱 EPERM 等）时，如实跳过账本层，不假装验过。 */
const isSandboxRefusal = (message) => /EPERM|沙箱|sandbox|不允许/u.test(String(message ?? ''));

// ── ① 验收员层：不匹配 → insufficient ─────────────────────────────────────
test('★★ C3：里程碑要 A 文件，证据说的却是 B 文件 → 必须 insufficient（答非所问）', async () => {
    const seen = {};
    const reviewer = fakeFixedReviewer(
        '{"verdict":"insufficient","reason":"答非所问：里程碑要的是 A 文件全绿，证据跑的是 B 文件"}',
        seen,
    );

    const review = await reviewMilestoneEvidence({
        milestone: MILESTONE,
        evidence: 'node --test src/b.test.mjs',
        exitCode: 0,
        output: '# pass 5\n# fail 0\nB 文件（src/b.test.mjs）5 条全绿',
        reviewer,
        logger: QUIET,
    });

    assert.equal(review.verdict, 'insufficient', '★★ 不匹配的证据不许判 pass');
    assert.equal(review.degraded, false, '★ 这是一次**有效**评审，不是降级');
    assert.match(review.reason, /答非所问/u, '★ 理由要能说清是「答非所问」');
    // 提示词里必须真的把「这一条里程碑」和「这份证据」都递过去，否则验收员无从判断匹配性
    assert.match(seen.user, /A 文件/u, '★ 递过去的提示词要含该条里程碑原文');
    assert.match(seen.user, /src\/b\.test\.mjs/u, '★ 递过去的提示词要含证据命令原文');
    assert.deepEqual(seen.requestKeys, ['parent', 'prompt'], '★ 经固定 reviewer 子代理通道：只收 parent + 整段 prompt');
});

// ── ② 验收员层：匹配 → pass ────────────────────────────────────────────────
test('★★ C3：证据确实点名该条里程碑的文件与读数 → pass（反证：不能一律 insufficient）', async () => {
    const reviewer = fakeFixedReviewer('{"verdict":"pass","reason":"证据跑的正是 A 文件，12 条全绿，直接支持该条"}');

    const review = await reviewMilestoneEvidence({
        milestone: MILESTONE,
        evidence: 'node --test src/a.test.mjs',
        exitCode: 0,
        output: '# pass 12\n# fail 0\nsrc/a.test.mjs 全绿',
        reviewer,
        logger: QUIET,
    });

    assert.equal(review.verdict, 'pass', '★ 证据直接支持时不许误判成 insufficient');
    assert.equal(review.degraded, false);
});

// ── ③ 验收员层：拿不准 → 必须 insufficient（偏严格）────────────────────────
test('★★ C3 反证：证据只沾一点边（拿不准）→ 必须 insufficient，不许默认放过', async () => {
    const reviewer = fakeFixedReviewer('{"verdict":"insufficient","reason":"只看到目录列表，看不到 12 条测试结果，拿不准"}');

    const review = await reviewMilestoneEvidence({
        milestone: MILESTONE,
        evidence: 'node -e "console.log(1)"',
        // 提到了文件名，但没有「12 条全绿」这个读数 —— 正是「拿不准」的形状
        output: 'src/a.test.mjs\nsrc/b.test.mjs',
        exitCode: 0,
        reviewer,
        logger: QUIET,
    });

    assert.equal(review.verdict, 'insufficient', '★★ 拿不准必须退回补证（偏严格）');
    assert.equal(REVIEWER_VERDICTS.includes(review.verdict), true, '★ 判定值必须在该实现声明的白名单里');
});

test('★ 口径自证：白名单是 pass / insufficient / needs-human 三档；非结构化回答不许被当成 pass', () => {
    assert.deepEqual([...REVIEWER_VERDICTS], ['pass', 'insufficient', 'needs-human'], '★ 白名单是三档');
    assert.equal(parseReviewerVerdict('我觉得还行'), null, '★ 非结构化回答解析不出结论（调用方按「未评审」处理）');
    assert.deepEqual(parseReviewerVerdict('{"verdict":"insufficient","reason":"x"}'),
        { verdict: 'insufficient', reason: 'x' });
});

// ── ④ 账本层：insufficient 时账本里没有 accept ────────────────────────────
const makeTools = (ledger, reviewEvidence) => buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    reviewEvidence,
    syncNativeGoal: async () => '原生目标已同步',
    approvalLookup: () => null,
    onApprovalMissing: () => {},
    notifyContractChanged: () => {},
});

test('★★ C3 有牙齿：验收员说 insufficient → goal_accept 失败，且账本里**没有 accept**条目', async (t) => {
    const port = memoryLedgerPort();
    const defs = makeTools(createLedger(port), async () => ({
        verdict: 'insufficient',
        reason: '答非所问：里程碑要 A 文件全绿，证据跑的是 B 文件',
        degraded: false,
    }));
    const declare = defs.find((def) => def.name === 'goal_lifecycle');
    const accept = defs.find((def) => def.name === 'goal_milestone');
    const EXEC = { agent: { session: { id: 's-c3' } } };

    await declare.execute({ action: 'declare', objective: 'C3：证据与条目必须匹配', acceptance: [MILESTONE, '第二条'] }, EXEC);

    // ★ 证据命令必须**真的跑成功**（退出码 0）—— 这正是 C3 的形态：
    //   退出码 0 只证明「命令跑通了」，不证明「跑通的命令证明了这条结论」。
    //   所以这里故意跑一个「能成功、但说的是 B 文件」的命令。
    const mismatchEvidence = 'node -e "console.log(\'src/b.test.mjs: B 文件 5 passed, 0 failed\')"';
    const result = await accept.execute({ action: 'accept', index: 1, evidence: mismatchEvidence }, EXEC);

    if (isSandboxRefusal(result?.message)) {
        t.skip('本环境不能 spawn 子进程（EPERM）：账本层的「不写入 accept」由 handleAccept 的 insufficient 分支保证，'
            + 'insufficient 语义已在验收员层完整验证');
        return;
    }

    assert.equal(result.ok, false, '★★ 验收员说不够时 goal_accept 必须失败');
    assert.match(String(result.message), /验收员说这份证据不够/u, '★ 拒绝理由要说明是验收员判定不够');
    assert.match(String(result.message), /没有写入账本/u, '★ 文案要明说没有记账');

    const entries = await createLedger(port).history('s-c3');
    assert.equal(entries.filter((entry) => entry.kind === 'accept').length, 0,
        '★★ 账本里不许有 accept 条目（这就是「有牙齿」）');
    assert.ok(entries.filter((entry) => entry.kind === 'reject').length >= 1,
        '★ 但必须留下 reject 留痕（补证次数要能数）');
});

test('★ 反证：同样的证据、验收员改判 pass → 才允许写入 accept（证明上一组不是「永远写不进」）', async (t) => {
    const port = memoryLedgerPort();
    const defs = makeTools(createLedger(port), async () => ({
        verdict: 'pass',
        reason: '证据直接命中该条',
        degraded: false,
    }));
    const declare = defs.find((def) => def.name === 'goal_lifecycle');
    const accept = defs.find((def) => def.name === 'goal_milestone');
    const EXEC = { agent: { session: { id: 's-c3-ok' } } };

    await declare.execute({ action: 'declare', objective: 'C3 反证', acceptance: [MILESTONE] }, EXEC);
    const result = await accept.execute({ action: 'accept',
        index: 1,
        // 同样退出码 0，但这次输出点名的就是 A 文件与「12 条全绿」这个读数。
        evidence: 'node -e "console.log(\'src/a.test.mjs: 12 passed, 0 failed\')"',
    }, EXEC);

    if (isSandboxRefusal(result?.message)) {
        t.skip('本环境不能 spawn 子进程（EPERM）：跳过账本层反证（验收员层的 pass 分支已在上面验证）');
        return;
    }

    assert.equal(result.ok, true, '★ 验收员判 pass 时应当记账成功');
    const entries = await createLedger(port).history('s-c3-ok');
    assert.equal(entries.filter((entry) => entry.kind === 'accept').length, 1, '★ 这次必须有且只有一条 accept');
});
