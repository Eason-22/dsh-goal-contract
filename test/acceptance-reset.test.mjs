/**
 * P0-3a 回归：**amend 替换契约后，旧契约下标过的 ✅ 不许按序号长到新条目上**。
 *
 * ★ 真机事故（2026-11-09 今晚，实测复现两次）：
 *   我把契约 acceptance 从 10 条改成 13 条 → 面板显示「验收进度 10/13」。
 *   但我只真正做完 2 条 —— 那 10 个 ✅ 是 `reduceAcceptanceChecks` **只按 index 匹配**
 *   留下的：旧契约第 1~10 条标过完成，amend 换了文本，它照样算「第 1~10 条已完成」。
 *   用户当场问「为什么 P0-0 到 P2-7 都全部被标记成完成了？不是还没做吗？」
 *
 * ★ 修复：`reduceAcceptanceChecks(entries, acceptance)` 现在**逐字比对文本** ——
 *   `accept.text` 是「标这条时契约里的原文」，和当前验收条件对不上就不认。
 *   空 text 也不认（老记录无法证明标的是哪一条，宁可漏认，不可误认）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { reduceAcceptanceChecks } from '../src/ledger.js';

/**
 * 造一条 accept 记录。
 *
 * @param {number} index 验收项下标（0 基）。
 * @param {string} text 标这条时契约里的原文。
 * @param {boolean} checked 标为完成还是撤销。
 * @returns {any} 账本条目。
 */
function acceptEntry(index, text, checked = true) {
    return { kind: 'accept', accept: { index, text, checked } };
}

test('★ P0-3a：amend 换掉文本 → 旧 ✅ 不许继承（今晚那个 bug 的现场）', () => {
    // 旧契约 2 条，用户标了第 1 条完成。
    const entries = [acceptEntry(0, '问题1：定位备份进度条', true)];

    // amend 后新契约（文本全变了）—— 现在面板不该显示任何 ✅。
    const afterAmend = reduceAcceptanceChecks(entries, ['P0-0 契约对账硬闸', 'P0-1 欠账带 id']);
    assert.equal(afterAmend.size, 0, '契约换过文本，旧 ✅ 必须作废（这就是今晚凭空多出 10 个 ✅ 的根因）');

    // 而如果契约没变（文本一致），✅ 必须保留。
    const unchanged = reduceAcceptanceChecks(entries, ['问题1：定位备份进度条']);
    assert.equal(unchanged.get(0)?.checked, true, '文本一致时 ✅ 要保留（不许把正常标记也作废）');
});

test('★ P0-3a：13 条新契约 + 10 条旧 ✅ → 必须显示 0 个已完成（今晚的真实数字）', () => {
    const entries = Array.from({ length: 10 }, (_, i) => acceptEntry(i, `旧条目 ${i + 1}`, true));
    const newContract = Array.from({ length: 13 }, (_, i) => `新条目 ${i + 1}`);
    const checks = reduceAcceptanceChecks(entries, newContract);
    assert.equal(checks.size, 0, '10 条旧 ✅ 一条都不许继承到 13 条新契约上');
});

test('★ P0-3a：只换掉一部分 → 文本没变的那些 ✅ 还要保留', () => {
    const entries = [acceptEntry(0, '条目A', true), acceptEntry(1, '条目B', true)];
    const checks = reduceAcceptanceChecks(entries, ['条目A', '换成了新的']);
    assert.equal(checks.get(0)?.checked, true, 'A 没改，✅ 要留');
    assert.equal(checks.has(1), false, 'B 改了，✅ 要作废');
});

test('★ P0-3a：空 text 的老记录不认（宁可漏认，不可误认）', () => {
    const entries = [acceptEntry(0, '', true)];
    const checks = reduceAcceptanceChecks(entries, ['某条验收']);
    assert.equal(checks.size, 0, '空 text 无法证明标的是哪一条 → 不认');
});

test('★ P0-3a：撤销（checked:false）仍然生效 —— 别把撤销也搞丢了', () => {
    const entries = [acceptEntry(0, '条目A', true), acceptEntry(0, '条目A', false)];
    const checks = reduceAcceptanceChecks(entries, ['条目A']);
    assert.equal(checks.get(0)?.checked, false, '最后一条记录是撤销 → 必须算未完成');
});

test('★ P0-3a：不传 acceptance 时保持旧行为（老调用方不受影响）', () => {
    const entries = [acceptEntry(0, '条目A', true)];
    const checks = reduceAcceptanceChecks(entries);
    assert.equal(checks.get(0)?.checked, true, '不传当前契约时不做文本校验（向后兼容）');
});
