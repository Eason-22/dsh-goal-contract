/**
 * task-34：面板第 2 列那个「异常提醒（纯提醒，不用处理）」分组**从上线起一直是空的**。
 *
 * 根因（已查实，不是猜的）：
 *   · `src/debts.js` 的 `DEBT_KINDS` 只有四类欠账（promise / owed / loose-end / temp-file）；
 *   · 异常提醒的类型是 `ANOMALY_KIND = 'anomaly'`（**不在**那四类里）；
 *   · `src/state-route.js` 的 `buildDebtsPayload` 与 `buildWaivedDebtsPayload` 两处
 *     都按 `DEBT_KINDS.includes(type)` 过滤 → **anomaly 被整条 continue 掉**；
 *   · 于是面板拿到的 `debts` 里一条异常提醒都没有，那个分组永远空着。
 *
 * 本文件钉住三件事（**行为级**：走真链路，不许只测纯函数）：
 *   ① 2 条异常提醒走「账本条目 → reduceDebts → buildDebtsPayload」→ **出来还是 2 条**
 *      （修前这里是 0 条 —— 这条断言在修代码前必须红）；
 *   ② **白名单过滤本身不许被拆掉**：不认识的类型仍然被滤掉（不许改成不过滤）；
 *   ③ 放行异常提醒之后，它**不进**「还有 N 条没清」那个数字
 *      （服务端 `openDebts` + 面板 `countPendingDebts` 两处口径都要对）。
 *
 * ★ 图谱闸：测试文件里**不写命名辅助函数** —— 一律用内联表达式组装
 *   （照抄 test/lane-anomaly-group.test.mjs 的口径：箭头函数挂在数组元素上，
 *   建图器认不出名字 ⇒ 图谱里不新增 fn_added）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDebtsPayload } from '../src/state-route.js';
import {
    ANOMALY_CHECK_ID,
    ANOMALY_KIND,
    DEBT_KINDS,
    TOOL_ANOMALY_CHECK_ID,
    openDebts,
    reduceDebts,
    splitDebts,
} from '../src/debts.js';
import { countPendingDebts } from '../src/client.js';

/** 固定时刻（**只当数据用**，不许改 Date.now —— 全量套件在同一个进程里跑）。 */
const AT = 1700000000000;

test('★★ task-34-① 2 条异常提醒 → reduceDebts → buildDebtsPayload → 出来还是 2 条（修前是 0 条）', () => {
    // ★ 走**真链路**：账本条目（kind:'owe'）→ 读取侧归约 → 服务端载荷 builder。
    //   第 1 条：模型自己记的提醒（type 直接写 'anomaly'）；
    //   第 2 条：**历史口径**那条（type 写的是欠账类型 + check=tool-failed-broken）
    //     —— 真实账本里那几百条就是这么写的（见 test/debts-anomaly-split.test.mjs）。
    const reduced = reduceDebts([
        {
            kind: 'owe',
            at: AT,
            by: 'model',
            debt: {
                id: 't34-anom-0001',
                type: ANOMALY_KIND,
                check: ANOMALY_CHECK_ID,
                content: '工具 pwsh 可能坏了（连续失败 3 次）',
                evidence: 'pwsh exit code 1 ×3',
                status: 'open',
            },
        },
        {
            kind: 'owe',
            at: AT + 1000,
            by: 'auto',
            debt: {
                id: 't34-anom-0002',
                type: 'loose-end',
                check: TOOL_ANOMALY_CHECK_ID,
                content: '工具 ops_bash 可能坏了（连续失败 3 次）',
                evidence: 'ops_bash exit code 1 ×3',
                status: 'open',
            },
        },
    ]);

    assert.equal(reduced.length, 2, '★ 读取侧要把这 2 条都归一成异常提醒（不是丢掉）');
    assert.equal(reduced[0].type, ANOMALY_KIND, '★ 第 1 条 type 是 anomaly');
    assert.equal(reduced[1].type, ANOMALY_KIND, '★ 第 2 条（历史口径）也归 anomaly');
    assert.equal(DEBT_KINDS.includes(ANOMALY_KIND), false, '★ anomaly 仍然**不在**四类欠账白名单里');

    // ★★★ 核心断言：服务端载荷不许把异常提醒滤掉。
    //   修前这一句会炸：`payload.length` 是 0（面板那个分组因此永远是空的）。
    const payload = buildDebtsPayload(reduced, AT);
    assert.equal(payload.length, 2, '★★ 异常提醒要进载荷（修前是 0 条 —— 面板分组因此恒空）');
    assert.deepEqual(
        payload.map((one) => one.id),
        ['t34-anom-0001', 't34-anom-0002'],
        '★★ 两条都要在，且 id 一个字不许错',
    );
    assert.equal(payload[0].type, ANOMALY_KIND, '★ type 要原样带出来（面板据此分组）');
    assert.equal(payload[0].check, ANOMALY_CHECK_ID, '★ 第 1 条的 check 原样带出（模型据此认出是哪个提醒）');
    assert.equal(payload[1].check, TOOL_ANOMALY_CHECK_ID, '★ 第 2 条的 check 原样带出（模型据此认出是哪个提醒）');
    assert.equal(payload[0].content, '工具 pwsh 可能坏了（连续失败 3 次）', '★ 内容一个字不许丢');
    assert.equal(payload[0].status, 'open', '★ 状态原样带出');
});

test('★★ task-34-② 白名单过滤本身不许被拆掉：不认识的类型仍然被滤掉（不许改成不过滤）', () => {
    const payload = buildDebtsPayload([
        { id: 't34-ok-0001', type: 'promise', content: 'A', evidence: 'a.md', status: 'open', at: AT },
        { id: 't34-weird-0001', type: 'weird-kind', content: 'B', evidence: 'b.md', status: 'open', at: AT },
        { id: '', type: 'promise', content: 'C', evidence: 'c.md', status: 'open', at: AT },
    ], AT);
    assert.equal(payload.length, 1, '★ 只放行白名单里的类型（外加 anomaly）；怪类型、id 为空的照旧丢掉');
    assert.equal(payload[0].id, 't34-ok-0001', '★ 放行的是那条真欠账');
});

test('★★ task-34-③ 「还有 N 条没清」不许把异常提醒算进去（服务端 openDebts + 面板 countPendingDebts）', () => {
    const reduced = reduceDebts([
        {
            kind: 'owe',
            at: AT,
            by: 'model',
            debt: {
                id: 't34-debt-0001',
                type: 'promise',
                content: '补 README',
                evidence: 'docs/README.md',
                status: 'open',
            },
        },
        {
            kind: 'owe',
            at: AT + 1000,
            by: 'model',
            debt: {
                id: 't34-anom-0001',
                type: ANOMALY_KIND,
                check: ANOMALY_CHECK_ID,
                content: '工具 pwsh 可能坏了（连续失败 3 次）',
                evidence: 'pwsh exit code 1 ×3',
                status: 'open',
            },
        },
        {
            kind: 'owe',
            at: AT + 2000,
            by: 'auto',
            debt: {
                id: 't34-anom-0002',
                type: 'loose-end',
                check: TOOL_ANOMALY_CHECK_ID,
                content: '工具 ops_bash 可能坏了（连续失败 3 次）',
                evidence: 'ops_bash exit code 1 ×3',
                status: 'open',
            },
        },
    ]);
    const payload = buildDebtsPayload(reduced, AT);
    assert.equal(payload.length, 3, '★ 载荷里 3 条都在（1 条真欠账 + 2 条异常提醒）');

    // ★ 服务端口径（src/debts.js 的 openDebts —— 「还有 N 条没清」的唯一真相）。
    assert.equal(openDebts(payload).length, 1, '★★ 服务端口径：只有 1 条真欠账（异常提醒不计入）');
    const split = splitDebts(payload);
    assert.equal(split.debts.length, 1, '★★ 欠账组 1 条');
    assert.equal(split.anomalies.length, 2, '★★ 异常提醒组 2 条（这一组现在真的有内容了）');

    // ★ 面板口径（src/client.js 的 countPendingDebts —— 界面上那个 N）。
    assert.equal(countPendingDebts(payload), 1, '★★ 面板那个「还有 N 条没清」是 1（异常提醒不计入）');
});
