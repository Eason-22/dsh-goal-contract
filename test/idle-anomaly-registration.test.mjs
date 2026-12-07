/**
 * 2026-12-07：把「空转拦截（已停下）」这条异常提醒**登记进归类白名单**，
 * 并补上验收员挑出的那条测试缺口（红条：归属为空的老数据仍然显示）。
 *
 * ★ 为什么要有这个文件：独立验收核出 —— 记录写进了账本、红条也读得到（走账本原始条目那条路），
 *   但**归约那一步不认这个 check** ⇒ 面板「异常提醒」分组与 goal_debts 里都读不到它。
 *   这几条断言把「必须登记」钉死：以后谁把这一行删掉，整仓测试立刻变红。
 *
 * ★ 本文件**不写命名辅助函数**（本仓约定：测试里的辅助函数也会被图谱闸算成未授权的 fn_added）
 *   —— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IDLE_INTERRUPT_CHECK_ID,
    isAnomalyDebt,
    reduceDebts,
    splitDebts,
    AUTO_CHECK_LABELS,
} from '../src/debts.js';
import { IDLE_INTERRUPT_CHECK_ID as INDEX_IDLE_ID } from '../src/index.js';
import { interruptRecordsForSession } from '../src/client.js';

test('★ 空转那条的 check id：两处常量必须永远相等（写入侧 index.js / 归类侧 debts.js）', () => {
    assert.equal(IDLE_INTERRUPT_CHECK_ID, 'idle-interrupted', '★ 归类侧常量值不许改（与前端红条白名单约定一致）');
    assert.equal(INDEX_IDLE_ID, IDLE_INTERRUPT_CHECK_ID, '★★ 写入侧与归类侧必须是同一个值 —— 不一致就等于没登记');
});

test('★ isAnomalyDebt：空转那条（类型留空 + check 是它）必须被认成异常提醒', () => {
    assert.equal(
        isAnomalyDebt({ type: '', check: IDLE_INTERRUPT_CHECK_ID, content: '空转被拦截（这一轮已经停下来了）' }),
        true,
        '★★ 不登记的话，这条既不算异常提醒、又因类型留空被整条丢掉',
    );
});

test('★ reduceDebts：空转那条不许在归约层被丢掉，必须归成 anomaly', () => {
    const reduced = reduceDebts([
        { kind: 'owe', at: 1, debt: { id: 'd-idle', type: '', check: IDLE_INTERRUPT_CHECK_ID, content: '空转被拦截', evidence: 'idle-guard', status: 'open' } },
    ]);
    const one = reduced.find((debt) => debt && debt.id === 'd-idle');
    assert.ok(one, '★★ 归约后必须还找得到它（以前 type===空 ⇒ 整条 continue 掉）');
    assert.equal(one.type, 'anomaly', '★★ 必须归成异常提醒（不是欠账）');
});

test('★ splitDebts：空转那条要进「异常提醒」那一组（面板那个分组才看得到）', () => {
    const reduced = reduceDebts([
        { kind: 'owe', at: 1, debt: { id: 'd-idle', type: '', check: IDLE_INTERRUPT_CHECK_ID, content: '空转被拦截', evidence: 'idle-guard', status: 'open' } },
    ]);
    const split = splitDebts(reduced);
    assert.equal(
        Array.isArray(split.anomalies) ? split.anomalies.length : -1,
        1,
        '★★ 面板「异常提醒」分组里必须有一条',
    );
});

test('★ AUTO_CHECK_LABELS：空转那条要有一句人话标签（面板上看得懂）', () => {
    const label = AUTO_CHECK_LABELS[IDLE_INTERRUPT_CHECK_ID];
    assert.equal(typeof label, 'string', '★★ 标签必须是字符串');
    assert.ok(label.trim() !== '', '★★ 标签不许是空串');
});

test('★★ 红条：归属为空的老数据**仍然显示**（验收员挑出的缺口：以前没有任何测试钉住它）', () => {
    const kept = interruptRecordsForSession(
        [{ id: 'old-1', check: 'loop-interrupted', content: '老数据', at: 1, status: 'open', sessionId: '' }],
        'sess-main',
    );
    assert.equal(kept.length, 1, '★★ 读不到归属时**不许把告警吞掉**（宁可多显示一条，也不能让用户以为没被拦过）');
    assert.equal(kept[0].id, 'old-1');
});

test('★ 红条：别的会话（子代理）的记录仍然被丢掉（用户口径：只通知主代理，不弹前端）', () => {
    const kept = interruptRecordsForSession(
        [{ id: 'sub-1', check: 'loop-interrupted', content: '子代理那条', at: 2, status: 'open', sessionId: 'sess-sub' }],
        'sess-main',
    );
    assert.equal(kept.length, 0, '★ 子代理的打断不许出现在用户红条上');
});
