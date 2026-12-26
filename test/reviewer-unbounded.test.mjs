/**
 * 0.5.7 里程碑验收员「去掉输入 / 输出 / 超时上限」的行为级验收（2026-12-20 用户拍板 A 方案）。
 *
 * 钉住的六件事：
 *   ① 证据命令采集保留**完整** stdout/stderr 给验收员；主模型失败回执仍按原 2000/4000 上限截断 + 提示；
 *   ② 多份证据合并送验收员**全文**（不被 2000/4000 截断）；主模型失败回执仍受合计上限约束；
 *   ③ 单条 / 多条证据路径送给验收员的 output 都是原文全文；buildReviewerUserPrompt 不再头尾裁剪；
 *   ④ 冻结 rubric 评审：submittedEvidence 完整、reviewHistory 全量且当时证据全文；提示词不再有 40 字截断说明；
 *   ⑤ 验收员调用不传 maxTokens；timeoutMs/budgetMs 不掐断它（外部 signal 取消才中止，且不算通过）；
 *   ⑥ 降级语义保持：provider 截断 / 非法 JSON / 取消 ⇒ degraded（未评审），工具层不落完成。
 *
 * ★ 全部走真函数 / 真工具（不靠源码字样断言）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    EVIDENCE_OUTPUT_LIMIT,
    MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT,
    buildGoalToolDefinitions,
    evidenceOutputOf,
    runEvidenceCommand,
} from '../src/tools.js';
import { buildReviewerUserPrompt, reviewMilestoneEvidence } from '../src/critic.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/reviewer-unbounded.test.mjs' });

const QUIET = { warn() {}, info() {}, debug() {}, error() {} };
const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 声明一个带 m1 里程碑（子验收 a1 可指定 judge/rubric）的会话。 */
async function declaredSession(sessionId, { judge = 'model', rubric = [] } = {}) {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger });
    const exec = { agent: { session: { id: sessionId } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare',
        objective: '0.5.7 验收员无上限验收',
        milestones: [{
            id: 'm1',
            title: '导出按钮能出文件',
            acceptance: [{ id: 'a1', claim: '点导出能出文件', judge, rubric, checks: [] }],
        }],
    }, exec);
    assert.equal(declared.ok, true, `声明必须成功（实际：${declared.message}）`);
    return { ledger, exec };
}

test('① 真跑证据命令：stdout/stderr 各 >2000 字 → fullText 全文留给验收员，展示版仍截断并写明省略', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-unbounded-'));
    try {
        const script = path.join(dir, 'probe.mjs');
        fs.writeFileSync(script, [
            "process.stdout.write('OUT-HEAD-' + 'a'.repeat(2500) + 'OUT-MIDDLE-MARKER' + 'b'.repeat(2500) + 'OUT-TAIL-MARKER');",
            "process.stderr.write('ERR-HEAD-' + 'c'.repeat(2500) + 'ERR-MIDDLE-MARKER' + 'd'.repeat(2500) + 'ERR-TAIL-MARKER');",
        ].join('\n'), 'utf8');
        const run = await runEvidenceCommand(`node "${script}"`, dir);
        assert.equal(run.exitCode, 0, '真实命令应跑通');
        const out = evidenceOutputOf(run);

        // 给验收员的完整原文：头、中、尾全在，长度是真实的 5000+。
        assert.ok(out.fullStdout.length > 5000, `fullStdout 应为完整长度（实际 ${out.fullStdout.length}）`);
        assert.ok(out.fullStderr.length > 5000, `fullStderr 应为完整长度（实际 ${out.fullStderr.length}）`);
        for (const marker of ['OUT-HEAD-', 'OUT-MIDDLE-MARKER', 'OUT-TAIL-MARKER', 'ERR-MIDDLE-MARKER', 'ERR-TAIL-MARKER']) {
            assert.ok(out.fullText.includes(marker), `★ 验收员原文必须包含「${marker}」`);
        }
        // 主模型展示版：仍按每路 2000 截断，带省略说明，中间大段不进主会话。
        assert.equal(out.truncated, true, '展示版必须如实标记被截断');
        assert.ok(out.stdout.length <= EVIDENCE_OUTPUT_LIMIT + 200, `展示版 stdout 必须截断（实际 ${out.stdout.length}）`);
        assert.ok(out.text.includes('中间省略'), '展示版要写明省略了多少字');
        assert.equal(out.text.includes('OUT-MIDDLE-MARKER'), false, '展示版不包含被省略的中间段');
        assert.equal(out.text.includes('ERR-MIDDLE-MARKER'), false, '展示版 stderr 也不包含被省略的中间段');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('② 多证据合并送验收员：两条命令各 >4000 字 → 验收员拿到全文；主模型失败回执仍受 4000 合计上限约束', async () => {
    const outA = `A-HEAD-${'a'.repeat(6000)}A-MIDDLE-MARKER-${'b'.repeat(6000)}-A-TAIL`;
    const outB = `B-HEAD-${'c'.repeat(6000)}B-MIDDLE-MARKER-${'d'.repeat(6000)}-B-TAIL`;
    const errA = `ERR-A-HEAD-${'e'.repeat(3000)}-ERR-A-MIDDLE-${'f'.repeat(3000)}-ERR-A-TAIL`;
    const errB = `ERR-B-HEAD-${'g'.repeat(3000)}-ERR-B-MIDDLE-${'h'.repeat(3000)}-ERR-B-TAIL`;

    // —— 全部通过：验收员看到的 output 是两条命令的完整 stdout/stderr ——
    const captured = [];
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async (command) => (String(command).includes('ONE')
            ? { exitCode: 0, stdout: outA, stderr: errA }
            : { exitCode: 0, stdout: outB, stderr: errB }),
        reviewEvidence: async (input) => { captured.push(input); return { verdict: 'pass', reason: '证据够', degraded: false }; },
    });
    const exec = { agent: { session: { id: 's-unbounded-multi-ok' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({
        action: 'declare', objective: '多证据全文', acceptance: [{ title: '根因定位', milestones: [{ id: 'm1', title: '找到根因' }] }],
    }, exec);
    assert.equal(declared.ok, true);
    const okRes = await toolOf(defs, 'goal_milestone').execute({
        action: 'accept', index: 1, milestone: 'm1',
        evidence: [{ kind: 'command', command: 'node ONE.mjs' }, { kind: 'command', command: 'node TWO.mjs' }],
    }, exec);
    assert.equal(okRes.ok, true, `全过 + 验收员通过应完成（实际：${okRes.message}）`);
    const seenOutput = String(captured[0]?.output ?? '');
    assert.ok(seenOutput.length > 30000, `★ 合并后的验收员 input.output 应是全文（实际 ${seenOutput.length} 字）`);
    for (const marker of ['A-MIDDLE-MARKER', 'A-TAIL', 'B-MIDDLE-MARKER', 'B-TAIL', 'ERR-A-MIDDLE', 'ERR-B-MIDDLE']) {
        assert.ok(seenOutput.includes(marker), `★ 验收员 output 必须含完整原文标记「${marker}」`);
    }
    assert.ok(seenOutput.includes(outA), '★ 第一条的完整 stdout 都在');
    assert.ok(seenOutput.includes(outB), '★ 第二条的完整 stdout 都在');
    assert.ok(seenOutput.includes(errA) && seenOutput.includes(errB), '★ 两条的完整 stderr 也都在');
    assert.equal(seenOutput.includes('中间省略'), false, '★ 送给验收员的输出不写「中间省略」');

    // —— 两条都失败：主模型失败回执仍按合计 4000 / 每条 2000 截断 + 提示 ——
    const ledger2 = createLedger(memoryLedgerPort());
    const defs2 = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: ledger2,
        runEvidence: async (command) => (String(command).includes('ONE')
            ? { exitCode: 1, stdout: outA, stderr: errA }
            : { exitCode: 1, stdout: outB, stderr: errB }),
    });
    const exec2 = { agent: { session: { id: 's-unbounded-multi-fail' } } };
    const declared2 = await toolOf(defs2, 'goal_lifecycle').execute({
        action: 'declare', objective: '多证据截断回执', acceptance: [{ title: '根因定位', milestones: [{ id: 'm1', title: '找到根因' }] }],
    }, exec2);
    assert.equal(declared2.ok, true);
    const failRes = await toolOf(defs2, 'goal_milestone').execute({
        action: 'accept', index: 1, milestone: 'm1',
        evidence: [{ kind: 'command', command: 'node ONE.mjs' }, { kind: 'command', command: 'node TWO.mjs' }],
    }, exec2);
    assert.equal(failRes.ok, false, '有失败就不算完成');
    const message = String(failRes.message);
    assert.equal(failRes.outputTruncated, true, '主模型回执必须如实标记被截断');
    assert.ok(message.includes(`输出合计上限 ${MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT} 字`), '要说明合计上限');
    assert.ok(message.includes(`输出单路上限 ${EVIDENCE_OUTPUT_LIMIT} 字`), '要说明单路上限');
    assert.equal(message.includes('A-MIDDLE-MARKER'), false, '★ 主模型回执不包含超长中间段 A');
    assert.equal(message.includes('B-MIDDLE-MARKER'), false, '★ 主模型回执不包含超长中间段 B');
    assert.ok(message.includes('A-TAIL') && message.includes('B-TAIL'), '截断版仍保留末尾汇总标记');
    assert.ok(
        message.length <= MULTI_EVIDENCE_OUTPUT_TOTAL_LIMIT + 2500,
        `★ 主模型消息必须被合计上限压住（实际 ${message.length} 字）`,
    );
});

test('③ 单条证据路径：验收员拿到完整 stdout/stderr 全文；主模型失败回执仍保留原截断与提示', async () => {
    const longOut = `S-HEAD-${'p'.repeat(9000)}-S-MIDDLE-MARKER-${'q'.repeat(9000)}-S-TAIL`;
    const longErr = `SE-HEAD-${'r'.repeat(4000)}-SE-MIDDLE-MARKER-${'s'.repeat(4000)}-SE-TAIL`;

    const captured = [];
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, stdout: longOut, stderr: longErr }),
        reviewEvidence: async (input) => { captured.push(input); return { verdict: 'pass', reason: '够', degraded: false }; },
    });
    const exec = { agent: { session: { id: 's-unbounded-single-ok' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '单条全文', acceptance: ['跑通测试'] }, exec);
    assert.equal(declared.ok, true);
    const okRes = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --test' }, exec);
    assert.equal(okRes.ok, true, `验收员通过应完成（实际：${okRes.message}）`);
    const seenOutput = String(captured[0]?.output ?? '');
    assert.ok(seenOutput.includes(longOut), '★ 单条路径的验收员 output 包含完整 stdout 原文');
    assert.ok(seenOutput.includes(longErr), '★ 单条路径的验收员 output 包含完整 stderr 原文');
    assert.ok(seenOutput.length > 25000, `★ 验收员原文长度真实完整（实际 ${seenOutput.length}）`);
    assert.equal(seenOutput.includes('中间省略'), false, '★ 不再写「中间省略」');

    // 失败：主模型回执仍截断、仍带「中间省略」提示，不给主会话灌完整原文。
    const ledger2 = createLedger(memoryLedgerPort());
    const defs2 = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: ledger2,
        runEvidence: async () => ({ exitCode: 1, stdout: longOut, stderr: longErr }),
    });
    const exec2 = { agent: { session: { id: 's-unbounded-single-fail' } } };
    const declared2 = await toolOf(defs2, 'goal_lifecycle').execute({ action: 'declare', objective: '单条截断回执', acceptance: ['跑通测试'] }, exec2);
    assert.equal(declared2.ok, true);
    const failRes = await toolOf(defs2, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --test' }, exec2);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.outputTruncated, true, '主模型回执必须如实标记截断');
    assert.ok(failRes.stdout.length <= EVIDENCE_OUTPUT_LIMIT + 200, `主模型 stdout 仍截断（实际 ${failRes.stdout.length}）`);
    assert.ok(failRes.stderr.length <= EVIDENCE_OUTPUT_LIMIT + 200, `主模型 stderr 仍截断（实际 ${failRes.stderr.length}）`);
    assert.ok(String(failRes.message).includes('中间省略'), '主模型回执保留截断提示');
    assert.equal(String(failRes.message).includes('S-MIDDLE-MARKER'), false, '★ 主模型回执不含超长中间段');
    assert.equal(String(failRes.message).includes('SE-MIDDLE-MARKER'), false, '★ 主模型回执不含超长 stderr 中间段');
    assert.ok(failRes.stdout.includes('S-TAIL'), '展示版保留末尾段（汇总/退出信息）');
});

test('③b buildReviewerUserPrompt：任意长度 output 原样全文送入，绝不头尾裁剪 / 写省略', () => {
    const output = `HEAD-断言失败-${'x'.repeat(50000)}-MIDDLE-关键读数-${'y'.repeat(50000)}-TAIL-pass 0 fail 1`;
    const prompt = buildReviewerUserPrompt({
        milestone: '某条验收', evidence: 'node --test', exitCode: 1, output,
    });
    assert.ok(prompt.includes(output), '★ 50000+ 字输出原样全文进入 prompt');
    assert.equal(prompt.includes('中间省略'), false, '★ 不再写「中间省略」');
    assert.ok(prompt.includes('HEAD-断言失败-') && prompt.includes('-TAIL-pass 0 fail 1'), '头尾都在');
});

test('④ 冻结 rubric：submittedEvidence 完整、reviewHistory 全量且每条当时证据全文；提示词删掉 40 字截断说明', async () => {
    const { ledger } = await declaredSession('s-unbounded-rubric', {
        judge: 'model', rubric: ['导出命令真的被执行并成功', '输出里能读到导出文件的路径'],
    });
    const historyEvidence = [];
    const seen = [];
    let round = 0;
    const reviewEvidence = async (input) => {
        seen.push(input);
        round += 1;
        if (round <= 4) return { verdict: 'insufficient', reason: `【rubric 1】第${round}轮缺可观察读数` };
        return { verdict: 'pass', reason: '第五轮够' };
    };
    const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, reviewEvidence });
    const exec = { agent: { session: { id: 's-unbounded-rubric' } } };
    for (let i = 1; i <= 5; i += 1) {
        const ev = `E${i}-HEAD-${'A'.repeat(1500)}-E${i}-MIDDLE-MARKER-${'B'.repeat(1500)}-E${i}-TAIL`;
        historyEvidence.push(ev);
        await toolOf(defs, 'goal_milestone').execute({
            action: 'accept', milestoneId: 'm1', acceptanceId: 'a1', evidence: ev,
        }, exec);
    }
    assert.equal(seen.length, 5, '五轮各调一次评审');
    const fifth = seen[4];
    assert.equal(fifth.submittedEvidence, historyEvidence[4], '★ 本次提交的证据原文完整（>3000 字也不截断）');
    assert.ok(fifth.submittedEvidence.includes('-E5-MIDDLE-MARKER-'), '★ 证据中间段也在');
    assert.equal(Array.isArray(fifth.reviewHistory), true);
    assert.equal(fifth.reviewHistory.length, 4, '★ 历史全量 4 条（不再只取最近 3 条）');
    for (let i = 0; i < 4; i += 1) {
        assert.equal(fifth.reviewHistory[i].evidenceSummary, historyEvidence[i],
            `★ 第 ${i + 1} 条历史的当时证据保留全文（>3000 字不截到 240）`);
        assert.ok(String(fifth.reviewHistory[i].reason).includes(`第${i + 1}轮缺可观察读数`), '理由原文保留');
    }

    // 真调 reviewMilestoneEvidence：抓固定验收员实际收到的整段 prompt，看提示词全文与形状。
    const captures = [];
    const fixedReviewer = {
        async review(request) {
            const prompt = String(request?.prompt ?? '');
            const markers = ['\n\n这条里程碑的原文：', '\n\n这条验收条目的原文：', '\n\n这条验收要证明的是：'];
            let cut = -1;
            for (const marker of markers) {
                const at = prompt.indexOf(marker);
                if (at >= 0 && (cut < 0 || at < cut)) cut = at;
            }
            captures.push({
                request,
                prompt,
                system: cut >= 0 ? prompt.slice(0, cut) : prompt,
                user: cut >= 0 ? prompt.slice(cut + 2) : '',
            });
            return {
                ok: true, degraded: false, text: '{"verdict":"pass","failed":[],"reason":"两条判据都有支持"}', stopReason: 'completed', error: null,
                identity: { parentSessionId: 'lead-unbounded', childId: 'child-1', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                messageId: 'msg-1', transport: 'send', aborted: false,
            };
        },
    };
    const review = await reviewMilestoneEvidence({
        milestone: '点导出能出文件', evidence: '', exitCode: 0, output: '',
        contract: { reviewRubric: { id: 'a1', claim: '点导出能出文件', rubric: ['判据一', '判据二'] } },
        reviewer: fixedReviewer,
        route: { provider: 'p', model: 'm' },
        logger: QUIET,
        submittedEvidence: `SUB-HEAD-${'X'.repeat(4000)}-SUB-MIDDLE-${'Y'.repeat(4000)}-SUB-TAIL`,
        reviewHistory: [
            { failedRubric: [1], reason: '【rubric 1】第一轮缺读数', evidenceSummary: `H1-HEAD-${'Z'.repeat(1500)}-H1-MID-${'W'.repeat(1500)}-H1-TAIL` },
            { failedRubric: [2], reason: '【rubric 2】第二轮缺读数', evidenceSummary: `H2-HEAD-${'U'.repeat(1500)}-H2-MID-${'V'.repeat(1500)}-H2-TAIL` },
            { failedRubric: [1], reason: '【rubric 1】第三轮缺读数', evidenceSummary: 'H3-EVIDENCE' },
            { failedRubric: [1], reason: '【rubric 1】第四轮缺读数', evidenceSummary: 'H4-EVIDENCE' },
        ],
    });
    assert.equal(review.degraded, false);
    assert.equal(captures.length, 1);
    assert.deepEqual(Object.keys(captures[0].request).sort(), ['parent', 'prompt'],
        '★ 固定验收员只收 parent + prompt（不传 maxTokens / timeout / budget）');
    assert.equal('maxTokens' in captures[0].request, false, '★ 冻结 rubric 路径也不传 maxTokens');
    const user = String(captures[0].user ?? '');
    const system = String(captures[0].system ?? '');
    assert.ok(user.includes(`SUB-HEAD-${'X'.repeat(4000)}-SUB-MIDDLE-${'Y'.repeat(4000)}-SUB-TAIL`), '★ 冻结 rubric prompt 含完整 submittedEvidence');
    assert.ok(user.includes(`H1-HEAD-${'Z'.repeat(1500)}-H1-MID-${'W'.repeat(1500)}-H1-TAIL`), '★ 历史证据全文进入 prompt');
    assert.ok(user.includes('H4-EVIDENCE'), '★ 第 4 条历史也在 prompt 里（不截轮数）');
    assert.equal(user.includes('不超过 40 字'), false, '★ user 提示词不再有「不超过 40 字」');
    assert.equal(system.includes('不超过 40 字'), false, '★ system 提示词不再有「不超过 40 字」');
    assert.ok(system.includes('"verdict":"pass|fail|needs-human"'), '★ 三档 verdict 的 JSON 形状不变');
    assert.ok(user.includes('"verdict":"pass|fail|needs-human","failed":[1,3],"reason":"理由"'), '★ user 的 JSON 模板仍是原形状（reason 说明改为「理由」）');
});

test('⑤ 工具层取消：exec.signal 透传给固定验收员（含 parent）；用户取消 ⇒ 未评审、不落完成、记欠账', async () => {
    // 老口径（acceptance 是 string[]）会话。
    const ledger2 = createLedger(memoryLedgerPort());
    const controller = new AbortController();
    let sawSignal = null;
    let sawParent = null;
    const hangingReviewer = {
        review(request) {
            return new Promise((resolve) => {
                const finish = () => resolve({
                    ok: false, degraded: true, text: '', stopReason: 'aborted',
                    error: '评审已取消（等待验收员子代理结果时外部取消）',
                    identity: { parentSessionId: 's-unbounded-cancel-2', childId: 'child-1', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                    messageId: 'msg-cancel', transport: 'send', aborted: true,
                });
                if (request.signal?.aborted) { finish(); return; }
                request.signal?.addEventListener('abort', finish, { once: true });
            });
        },
    };
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger: ledger2,
        runEvidence: async () => ({ exitCode: 0, output: 'v22.11.0' }),
        reviewEvidence: (input, callContext) => {
            sawSignal = input.signal ?? null;
            sawParent = callContext?.parent ?? null;
            return reviewMilestoneEvidence({
                ...input, reviewer: hangingReviewer, parent: callContext?.parent ?? null,
                route: { provider: 'p', model: 'm' }, logger: QUIET,
            });
        },
    });
    const exec2 = { agent: { session: { id: 's-unbounded-cancel-2' } }, signal: controller.signal };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '取消不算完成', acceptance: ['跑通测试'] }, exec2);
    assert.equal(declared.ok, true);
    setTimeout(() => controller.abort(), 30);
    const startedAt = Date.now();
    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, exec2);
    const elapsed = Date.now() - startedAt;
    assert.equal(sawSignal, controller.signal, '★ 工具层把 exec.signal 透传给验收员');
    assert.equal(sawParent, exec2.agent, '★ 工具层把当前 parent Agent 走第二参数传给验收员（payload 键集不变）');
    assert.equal(result.ok, false, '★★ 被用户取消 ⇒ 不算完成');
    assert.equal(result.reviewerDown, true, '★ 按验收员未评审处理（记欠账，不是通过）');
    assert.match(String(result.message), /取消/u, `回执要说清是取消（实际：${result.message}）`);
    assert.ok(elapsed < 3000, `★ 取消及时结束（实测 ${elapsed}ms）`);
    const history = await ledger2.history('s-unbounded-cancel-2');
    assert.equal(history.filter((one) => one.kind === 'accept').length, 0, '★ 账本里没有完成记录');
    const listed = await toolOf(defs, 'goal_note').execute({ action: 'list' }, exec2);
    assert.equal(listed.debts.length, 1, '★ 记一条未评审欠账');
});

test('⑥ 去掉输出/超时上限不等于放宽：provider 截断或非法 JSON 仍 degraded，工具层不落完成', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const calls = [];
    const truncatedReviewer = {
        async review(request) {
            calls.push(request);
            return {
                ok: false, degraded: true, text: '', stopReason: 'max-tokens',
                error: '验收员子代理未正常完成（stopReason=max-tokens）',
                identity: { parentSessionId: 's-unbounded-degrade', childId: 'child-1', name: 'reviewer', label: '里程碑验收员', provider: 'spawn', presetId: 'dsh-goal-contract-reviewer', created: false, reused: true, coldRestore: true, persisted: true },
                messageId: 'msg-1', transport: 'send', aborted: false,
            };
        },
    };
    const defs = buildGoalToolDefinitions({
        downgradeApproved: async () => true,
        ledger,
        runEvidence: async () => ({ exitCode: 0, output: 'v22' }),
        reviewEvidence: (input, callContext) => reviewMilestoneEvidence({
            ...input, reviewer: truncatedReviewer, parent: callContext?.parent ?? null,
            route: { provider: 'p', model: 'm' }, logger: QUIET,
        }),
    });
    const exec = { agent: { session: { id: 's-unbounded-degrade' } } };
    const declared = await toolOf(defs, 'goal_lifecycle').execute({ action: 'declare', objective: '截断仍不通过', acceptance: ['跑通测试'] }, exec);
    assert.equal(declared.ok, true);
    const result = await toolOf(defs, 'goal_milestone').execute({ action: 'accept', index: 1, evidence: 'node --version' }, exec);
    assert.equal(result.ok, false, '★ provider 物理截断 ⇒ 不算完成');
    assert.equal(result.reviewerDown, true, '★ 记未评审（欠账）');
    assert.equal(calls.length, 1, '★ 固定验收员只发一轮：截断不重试、不换模型');
    assert.deepEqual(Object.keys(calls[0]).sort(), ['parent', 'prompt'], '★ 每次调用都不传 maxTokens / timeout / budget');
    assert.ok(String(calls[0].prompt).length > 0, '提示词照常送出（全文证据）');
    assert.ok(String(calls[0].prompt).includes('node --version'), '提示词里有证据命令');
    const history = await ledger.history('s-unbounded-degrade');
    assert.equal(history.filter((one) => one.kind === 'accept').length, 0, '★ 账本里没有完成记录');
});
