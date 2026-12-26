/**
 * lane-tool-anomaly：「工具可能坏了」**不再是欠账**，是「异常提醒」（2026-11-26 用户拍板）。
 *
 * ★ 用户原话：
 *   「类型不要叫欠账，加一个类型叫异常提醒就行了，这种就是纯提醒，不用处理，
 *     用户看了想处理的话自行去处理就好了，就在结尾清账的时候提醒一嘴就好了」
 *
 * → 口径：
 *   ① 自动检查产出的那条，类型是 `anomaly`（**不是**四类欠账之一）；
 *   ② 它**不进**「还有 N 条没清」的计数，也**不挡**收尾（goal_complete / 归档）；
 *   ③ 历史那几条已经写成 kind='owe' 的「可能坏了」记录：**读取时重新归类**成 anomaly
 *      （不是丢弃、也不是继续留在欠账组里挡路）；
 *   ④ 账本 append-only：一个字节都不许因为「重新归类」被改写；
 *   ⑤ 普通欠账（promise / owed / loose-end / temp-file）**一字不动**。
 *
 * ★ 本文件只测 `src/debts.js` 这一层（纯函数 + 真实账本往返）。
 *   面板分组（src/client.js）与 goal_complete 汇总文案接线（src/tools.js）是另外两张单。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    ANOMALY_HINT,
    ANOMALY_KIND,
    DEBT_KINDS,
    TOOL_ANOMALY_CHECK_ID,
    buildAnomalyNote,
    buildDebtBriefing,
    checkToolFailed,
    isAnomalyDebt,
    newAutoDebts,
    openAnomalies,
    openDebts,
    reduceDebts,
    runDebtAutoChecks,
    splitDebts,
} from '../src/debts.js';
import { createLedger, fileLedgerPort, memoryLedgerPort } from '../src/ledger.js';
import { createDebtService } from '../src/tools.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/lane-tool-anomaly.test.mjs' });

const GOAL = 'g-anomaly-lane';

/** 不吵的 logger（别把测试输出刷满）。 */
const QUIET = { info() {}, warn() {}, debug() {}, error() {} };

/** 造一个「同一个工具连续失败 n 次」的失败序列（真失败，不是被校验拒绝）。 */
const failuresOf = (tool, n) => Array.from({ length: n }, (_, index) => ({
    tool,
    at: 1000 * (index + 1),
    message: `exit code 1: 第 ${index + 1} 次真没跑成`,
}));

/**
 * 走**真链路**：自动检查 → 判重（newAutoDebts）→ 落账（欠账服务 → 账本）。
 * 这一段就是 `src/index.js` 回合结束那段逻辑的等价物。
 */
async function runAutoCheck({ ledger, failures = [], successes = [], sessionId = GOAL }) {
    const candidates = runDebtAutoChecks({
        cwd: '',
        failures,
        successes,
        sessionId,
        run: () => ({ status: 0, stdout: '', stderr: '' }),
        exists: () => false,
        readVersion: () => '0.1.0',
    });
    const debts = createDebtService({ ledger, logger: QUIET });
    const existing = await debts.list(sessionId);
    const fresh = newAutoDebts(candidates, existing);
    for (const candidate of fresh) {
        await debts.add({
            sessionId,
            type: candidate.type,
            content: candidate.content,
            evidence: candidate.evidence,
            dueHint: candidate.dueHint ?? '',
            check: candidate.check ?? '',
            source: 'auto',
            anchor: candidate.anchor ?? null,
        });
    }
    return { candidates, fresh, debts };
}

test('① 工具连续失败 ≥3 次 → 产出的是「异常提醒」(anomaly)，不是欠账', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const { candidates, debts } = await runAutoCheck({ ledger, failures: failuresOf('pwsh', 3) });

    const anomaly = candidates.find((item) => item.check === TOOL_ANOMALY_CHECK_ID);
    assert.ok(anomaly, '连续 3 次失败要产出那条提醒');
    assert.equal(anomaly.type, ANOMALY_KIND, '类型是 anomaly');
    assert.equal(isAnomalyDebt(anomaly), true, '它算异常提醒');
    assert.equal(DEBT_KINDS.includes(anomaly.type), false, 'anomaly 不许混进欠账类型白名单');
    assert.match(anomaly.content, /工具 pwsh 可能坏了/, '内容要写清哪个工具');
    assert.match(anomaly.content, /连续失败 3 次/, '内容要写清连续失败几次');

    // 落进账本 → 再读回来：身份是 anomaly，且**不进**未清欠账。
    const list = await debts.list(GOAL);
    assert.equal(list.length, 1, '这条提醒要真的落进账本（信息不能丢）');
    assert.equal(list[0].type, ANOMALY_KIND, '读回来还是异常提醒');
    assert.equal(list[0].content, anomaly.content, '内容一个字没丢');
    assert.equal(list[0].evidence, anomaly.evidence, '证据没丢');
    assert.equal(openDebts(list).length, 0, '异常提醒不进「还有 N 条没清」');
    assert.equal(openAnomalies(list).length, 1, '但它仍然看得见（在异常提醒组里）');
});

test('② 对照组：普通欠账照旧是 owe，四类类型一个都不受影响', async () => {
    const ledger = createLedger(memoryLedgerPort());
    const debts = createDebtService({ ledger, logger: QUIET });
    for (const type of DEBT_KINDS) {
        const result = await debts.add({
            sessionId: GOAL,
            type,
            content: `一条 ${type} 欠账`,
            evidence: 'docs/x.md',
        });
        assert.equal(result.ok, true, `${type} 欠账要照旧能记下来`);
    }
    const list = await debts.list(GOAL);
    assert.equal(list.length, DEBT_KINDS.length, '四条欠账一条不少');
    for (const debt of list) {
        assert.ok(DEBT_KINDS.includes(debt.type), `普通欠账的类型不许变（${debt.type}）`);
        assert.equal(isAnomalyDebt(debt), false, '普通欠账不许被当成异常提醒');
    }
    assert.equal(openDebts(list).length, DEBT_KINDS.length, '普通欠账照旧进未清清单');
    assert.equal(openAnomalies(list).length, 0, '没有异常提醒');
});

test('③ 「还有 N 条没清」的计数不含异常提醒（2 条欠账 + 3 条异常提醒 → 还有 2 条）', () => {
    const list = [
        { id: 'd1', type: 'promise', content: '欠一条承诺', evidence: 'e1', status: 'open', at: 1000 },
        { id: 'd2', type: 'owed', content: '欠一次交付', evidence: 'e2', status: 'open', at: 2000 },
        { id: 'a1', type: ANOMALY_KIND, content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）', evidence: 'x1', check: TOOL_ANOMALY_CHECK_ID, status: 'open', at: 3000 },
        { id: 'a2', type: ANOMALY_KIND, content: '工具 ops 可能坏了（连续失败 4 次都没成功过）', evidence: 'x2', check: TOOL_ANOMALY_CHECK_ID, status: 'open', at: 4000 },
        { id: 'a3', type: ANOMALY_KIND, content: '工具 read 可能坏了（连续失败 5 次都没成功过）', evidence: 'x3', check: TOOL_ANOMALY_CHECK_ID, status: 'open', at: 5000 },
    ];
    assert.equal(openDebts(list).length, 2, '只有 2 条是真欠账');
    assert.equal(openAnomalies(list).length, 3, '3 条是异常提醒');
    const split = splitDebts(list);
    assert.equal(split.debts.length, 2, '分组：欠账 2 条');
    assert.equal(split.anomalies.length, 3, '分组：异常提醒 3 条');
    const text = buildDebtBriefing(list);
    assert.match(text, /还有 2 条没清/, '简报里的计数只数真欠账');
    assert.equal(text.includes('可能坏了'), false, '异常提醒不进欠账简报');
});

test('④ 历史 kind=\'owe\' 且内容含「可能坏了」的记录：读取时归类为 anomaly（不消失、也不留在欠账组）', () => {
    const entries = [
        {
            kind: 'owe',
            at: 1000,
            revision: 0,
            reason: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
            by: 'auto',
            debt: {
                id: 'old-1',
                type: 'loose-end',
                content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）',
                evidence: 'tools/result：pwsh 连续失败 3 次',
                status: 'open',
                source: 'auto',
                check: 'tool-failed-broken',
            },
        },
        {
            kind: 'owe',
            at: 2000,
            revision: 0,
            reason: '欠一次交付',
            by: 'model',
            debt: {
                id: 'old-2',
                type: 'owed',
                content: '欠一次交付',
                evidence: 'docs/x.md',
                status: 'open',
                source: 'model',
            },
        },
    ];
    const list = reduceDebts(entries);
    assert.equal(list.length, 2, '历史记录一条都不许消失');
    const old = list.find((item) => item.id === 'old-1');
    assert.ok(old, '那条「可能坏了」必须还在（用户要看得见）');
    assert.equal(old.type, ANOMALY_KIND, '读取时归类成异常提醒');
    assert.equal(old.content, '工具 pwsh 可能坏了（连续失败 3 次都没成功过）', '内容一个字没改');
    assert.equal(openDebts(list).length, 1, '它不进未清欠账（不再挡收尾）');
    assert.equal(openAnomalies(list).length, 1, '它在异常提醒组里');
    assert.equal(list.find((item) => item.id === 'old-2').type, 'owed', '普通欠账不受影响');
});

test('⑤ 收尾汇总文案里出现异常提醒的那一句', () => {
    const list = [
        { id: 'a1', type: ANOMALY_KIND, content: '工具 pwsh 可能坏了（连续失败 3 次都没成功过）', evidence: 'x1', check: TOOL_ANOMALY_CHECK_ID, status: 'open', at: 3000 },
        { id: 'a2', type: ANOMALY_KIND, content: '工具 ops 可能坏了（连续失败 4 次都没成功过）', evidence: 'x2', check: TOOL_ANOMALY_CHECK_ID, status: 'open', at: 4000 },
    ];
    const note = buildAnomalyNote(list);
    assert.match(note, /2 条工具异常提醒/, '条数要说清');
    assert.match(note, /不影响收尾/, '要说清不影响收尾');
    assert.match(note, /可能坏了/, '要带上是哪条提醒');
    // ★ 2026-11-26：buildAnomalyNote 拼接时会去掉 ANOMALY_HINT 句尾那个「。」——
    //   否则会拼出「…可以自行处理。：工具 pwsh…」（句号紧跟冒号，读起来是断的）。
    //   所以这里比对的是去掉句号后的版本；「纯提醒 / 不用清账」这几个字一个都没少。
    assert.ok(note.includes(ANOMALY_HINT.replace(/。\s*$/, '')), '要说明这是纯提醒（不用清账）');
    assert.equal(buildAnomalyNote([]), '', '没有提醒时什么都不加');
    assert.equal(buildAnomalyNote([
        { id: 'a1', type: ANOMALY_KIND, content: '工具 pwsh 可能坏了', evidence: 'x1', check: TOOL_ANOMALY_CHECK_ID, status: 'done', at: 3000 },
    ]), '', '已经清掉的提醒不再提');
});

test('⑥ 账本文件本身没被改写（append-only：读一遍不改一个字节）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-anomaly-'));
    const file = path.join(dir, 'ledger.json');
    try {
        const ledger = createLedger(fileLedgerPort({ file, logger: QUIET }));
        const { debts } = await runAutoCheck({ ledger, failures: failuresOf('pwsh', 3) });
        const before = fs.readFileSync(file, 'utf8');
        assert.ok(before.includes('可能坏了'), '提醒确实写进账本文件了');

        // 读一遍：面板 / goal_debts / 开工前简报 / 收尾文案都走这条路。
        const list = await debts.list(GOAL);
        const open = openDebts(list);
        const anomalies = openAnomalies(list);
        const brief = buildDebtBriefing(list);
        const note = buildAnomalyNote(list);

        const after = fs.readFileSync(file, 'utf8');
        assert.equal(after, before, '读一遍不许改账本文件一个字节（append-only）');
        assert.equal(open.length, 0, '异常提醒不进未清欠账');
        assert.equal(anomalies.length, 1, '但它仍然查得到');
        assert.equal(brief, '', '只有异常提醒时，欠账简报是空的（不吵）');
        assert.match(note, /1 条工具异常提醒/, '收尾时提一嘴');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
