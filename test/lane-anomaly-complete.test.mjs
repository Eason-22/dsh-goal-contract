/**
 * lane-anomaly-complete：goal_complete **成功**回执里提一嘴「异常提醒」（不挡收尾）。
 *
 * ★ 用户原话（2026-11-26）：
 *   「这种就是纯提醒，不用处理，用户看了想处理的话自行去处理就好了，
 *     就在结尾清账的时候提醒一嘴就好了」
 *
 * → 口径：
 *   ① 有异常提醒 → 成功回执末尾多一句「另有 N 条工具异常提醒，不影响收尾 —— 纯提醒：不用清账…」；
 *   ② 没有异常提醒 → **一个字都不加**（对照组：回执里连「提醒」两个字都不许出现）；
 *   ③ 异常提醒**绝不挡** goal_complete（纯提醒）；但**真欠账**照旧挡路（闸没坏）；
 *   ④ 文案里不许把异常提醒写成欠账（不许出现「欠」字），且要明说「不用清账」。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 complete-debt-coverage.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions, createDebtService } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { ANOMALY_KIND, TOOL_ANOMALY_CHECK_ID } from '../src/debts.js';

/** 不吵的 logger（别把测试输出刷满）。 */
const QUIET = { info() {}, warn() {}, debug() {}, error() {} };
// ★★★ t32（高-1）：没确认通道只会申请完成（先挂着）⇒ 本文件这些「完成以后回执长什么样」的用例
//   给一条会点头的通道，并调用 complete 两次（第一次申请、第二次用户确认后才真的完成）。
const CONFIRM_OK = async () => ({ confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' });
const completeTwice = async (tool, args, exec) => {
    await tool.execute(args, exec);
    return tool.execute(args, exec);
};

test('① 有 2 条异常提醒 → 成功回执里出现「另有 2 条工具异常提醒」且含「不影响收尾」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const debts = createDebtService({ ledger, logger: QUIET });
    const defs = buildGoalToolDefinitions({ ledger, confirmCompletion: CONFIRM_OK });
    const exec = { agent: { session: { id: 's-anomaly-note-a' } } };
    // ★ 2026-12-19（§4.5）：本条只测异常提醒回执；不声明未勾的独立里程碑。
    await defs.find((d) => d.name === 'goal_lifecycle').execute({ action: 'declare', objective: '做 ID1', acceptance: [] },
        exec,
    );
    await debts.add({
        sessionId: 's-anomaly-note-a',
        type: ANOMALY_KIND,
        content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
        evidence: 'tools/result：pwsh 连续失败 3 次',
        check: TOOL_ANOMALY_CHECK_ID,
    });
    await debts.add({
        sessionId: 's-anomaly-note-a',
        type: ANOMALY_KIND,
        content: '工具 ops 可能坏了（连续失败 4 次都没成功过）',
        evidence: 'tools/result：ops 连续失败 4 次',
        check: TOOL_ANOMALY_CHECK_ID,
    });

    const result = await completeTwice(defs.find((d) => d.name === 'goal_lifecycle'), { action: 'complete', reason: '这个目标已经做完了（测试用）' },
        exec,
    );
    assert.equal(result.ok, true, '异常提醒是纯提醒，不许挡收尾');
    const message = String(result.message ?? '');
    assert.match(message, /另有 2 条工具异常提醒/u, '★ 回执里要说清有几条异常提醒');
    assert.match(message, /不影响收尾/u, '★ 要说清它不影响收尾');
    assert.match(message, /不用清账/u, '★ 要说清不用清账');
});

test('② 对照组：没有异常提醒 → 回执里一个字都不加（连「提醒」都不出现）', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const defs = buildGoalToolDefinitions({ ledger, confirmCompletion: CONFIRM_OK });
    const exec = { agent: { session: { id: 's-anomaly-note-b' } } };
    await defs.find((d) => d.name === 'goal_lifecycle').execute({ action: 'declare', objective: '做 ID2', acceptance: [] },
        exec,
    );

    const result = await defs.find((d) => d.name === 'goal_lifecycle').execute({ action: 'complete', reason: '这条目标已经做完了（测试用）' },
        exec,
    );
    assert.equal(result.ok, true, '没有异常提醒时照常完成');
    const message = String(result.message ?? '');
    assert.doesNotMatch(message, /异常提醒/u, '★ 没有异常提醒 → 一个字都不许加');
    assert.doesNotMatch(message, /提醒/u, '★ 连「提醒」两个字都不该出现');
    assert.doesNotMatch(message, /可能坏了/u, '★ 不许提工具异常');
});

test('③ 异常提醒**不挡**收尾；对照：有真欠账时仍照旧被拒（闸没坏）', async () => {
    // ③-1：有异常提醒 → 不挡收尾。
    const ledgerA = createLedger(memoryLedgerPort());
    const debtsA = createDebtService({ ledger: ledgerA, logger: QUIET });
    const defsA = buildGoalToolDefinitions({ ledger: ledgerA, confirmCompletion: CONFIRM_OK });
    const execA = { agent: { session: { id: 's-anomaly-note-c1' } } };
    await defsA.find((d) => d.name === 'goal_lifecycle').execute({ action: 'declare', objective: '做 ID3', acceptance: [] },
        execA,
    );
    await debtsA.add({
        sessionId: 's-anomaly-note-c1',
        type: ANOMALY_KIND,
        content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
        evidence: 'tools/result：pwsh 连续失败 3 次',
        check: TOOL_ANOMALY_CHECK_ID,
    });
    const okA = await completeTwice(defsA.find((d) => d.name === 'goal_lifecycle'), { action: 'complete', reason: '这个目标已经做完了（测试用）' },
        execA,
    );
    assert.equal(okA.ok, true, '★★ 异常提醒是纯提醒，绝不许挡收尾');
    assert.equal(okA.state, 'complete', '★ 目标真的完成了');

    // ③-2：对照组 —— 有**真欠账**时必须照旧被拒（证明这次接线没把闸弄坏）。
    const ledgerB = createLedger(memoryLedgerPort());
    const debtsB = createDebtService({ ledger: ledgerB, logger: QUIET });
    const defsB = buildGoalToolDefinitions({ ledger: ledgerB, confirmCompletion: CONFIRM_OK });
    const execB = { agent: { session: { id: 's-anomaly-note-c2' } } };
    await defsB.find((d) => d.name === 'goal_lifecycle').execute({ action: 'declare', objective: '做 ID4', acceptance: [] },
        execB,
    );
    await debtsB.add({
        sessionId: 's-anomaly-note-c2',
        type: 'promise',
        content: '欠一条承诺',
        evidence: 'docs/x.md',
    });
    const blocked = await defsB.find((d) => d.name === 'goal_lifecycle').execute({ action: 'complete', reason: '这个目标已经做完了（测试用）' },
        execB,
    );
    assert.equal(blocked.ok, false, '★★ 有真欠账时必须照旧被拒（闸没坏）');
    assert.match(String(blocked.message ?? ''), /还有 1 条欠账没清/u, '★ 拒绝文案要说清还欠几条');
});

test('④ 异常提醒不许被写成欠账：回执里没有「欠」字，且明说「不用清账」', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const debts = createDebtService({ ledger, logger: QUIET });
    const defs = buildGoalToolDefinitions({ ledger, confirmCompletion: CONFIRM_OK });
    const exec = { agent: { session: { id: 's-anomaly-note-d' } } };
    await defs.find((d) => d.name === 'goal_lifecycle').execute({ action: 'declare', objective: '做 ID5', acceptance: [] },
        exec,
    );
    await debts.add({
        sessionId: 's-anomaly-note-d',
        type: ANOMALY_KIND,
        content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
        evidence: 'tools/result：pwsh 连续失败 3 次',
        check: TOOL_ANOMALY_CHECK_ID,
    });

    const result = await completeTwice(defs.find((d) => d.name === 'goal_lifecycle'), { action: 'complete', reason: '这个目标已经做完了（测试用）' },
        exec,
    );
    assert.equal(result.ok, true);
    const message = String(result.message ?? '');
    assert.match(message, /另有 1 条工具异常提醒/u, '★ 这一条提醒要出现在回执里');
    assert.doesNotMatch(message, /欠/u, '★ 异常提醒不是欠账：回执里不许出现「欠」字');
    assert.match(message, /不用清账/u, '★ 明说「不用清账」（别让人以为又欠了东西）');
    assert.match(message, /不挡收尾/u, '★ 明说「不挡收尾」');
});
