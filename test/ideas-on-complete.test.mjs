/**
 * #85（2026-11-23 用户拍板的设计）：**主目标完成后，把「未完结事项（新想法）」逐项摆出来裁决。**
 *
 * 口径：
 *   ① 目标完成**不被新想法挡住**（它们是「攒着」的，不是欠账）；
 *   ② 完成时把每一条**原文**摆出来（ideasCount + pendingIdeas + 正文清单），
 *      并要求逐项裁决：能并入里程碑的并入，不能的明确说「另开新目标」或「放弃」；
 *   ③ 没有未完结事项时不打扰（ideasCount=0、正文不出现「逐项裁决」）。
 *
 * ⚠ 本文件**不写命名辅助函数**（口径同 tools.test.mjs）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const EXEC = { agent: { session: { id: 's-ideas' } } };

test('★ #85 目标完成后：未完结事项逐条摆出来（原文 + 条数 + 正文要求逐项裁决）', async () => {
  const base = createLedger(memoryLedgerPort());
  // ★ 用 Proxy 在 history 末尾补一条 queue 条目：不必真走 goal_route 的待处理路由。
  const ledger = new Proxy(base, {
    get(target, prop) {
      if (prop === 'history') {
        return async (id, limit) => [
          ...(await target.history(id, limit)),
          { kind: 'queue', queue: { id: 'idea-1', text: '顺手把 README 补一节', status: 'open' } },
        ];
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  // ★★★ t32（高-1）：没确认通道只会申请完成（先挂着）⇒ 给「先申请、点头后才完成」的通道，并发起两次。
  let __confirmN = 0;
  const __confirm = async () => {
    __confirmN += 1;
    return __confirmN === 1
      ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
      : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, confirmCompletion: __confirm });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 ID1', acceptance: ['ID1-1 能过'] }, EXEC);

  await named('goal_lifecycle').execute({ action: 'complete', reason: '这条目标已经做完了（测试用）' }, EXEC);
  const result = await named('goal_lifecycle').execute({ action: 'complete', reason: '这条目标已经做完了（测试用）' }, EXEC);
  assert.equal(result.ok, true, '未完结事项**不挡**目标完成（它们不是欠账）');
  assert.equal(result.ideasCount, 1, '条数 = 1（摆出来时数得清）');
  assert.equal(
    result.pendingIdeas?.[0]?.text,
    '顺手把 README 补一节',
    '★ 摆出来的是**原文**，不许模型改写 / 摘要',
  );
  const message = String(result.message ?? '');
  assert.match(message, /逐项裁决/u, '正文要求逐项裁决（不能只放在 JSON 字段里）');
  assert.match(message, /另开新目标/u, '给出「不能并入里程碑」时的出口');
  assert.match(message, /顺手把 README 补一节/u, '正文逐条列出想法原文');
});

test('★ #85 没有未完结事项时：不打扰（ideasCount=0、正文不出现「逐项裁决」）', async () => {
  const base = createLedger(memoryLedgerPort());
  let __confirmN = 0;
  const __confirm = async () => {
    __confirmN += 1;
    return __confirmN === 1
      ? { confirmed: false, rejected: false, at: 0, quote: '', question: '' }
      : { confirmed: true, rejected: false, at: Date.now() + 60_000, quote: '确认收尾', question: '要不要现在收尾？' };
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: base, confirmCompletion: __confirm });
  const named = (name) => defs.find((tool) => tool.name === name);
  await named('goal_lifecycle').execute({ action: 'declare', objective: '做 ID2', acceptance: ['ID2-1 能过'] }, EXEC);

  await named('goal_lifecycle').execute({ action: 'complete', reason: '这条目标已经做完了（测试用）' }, EXEC);
  const result = await named('goal_lifecycle').execute({ action: 'complete', reason: '这条目标已经做完了（测试用）' }, EXEC);
  assert.equal(result.ok, true, '没有任何想法时照常完成');
  assert.equal(result.ideasCount, 0, '条数为 0');
  assert.deepEqual(result.pendingIdeas, [], '空数组（不是缺字段）');
  assert.doesNotMatch(String(result.message ?? ''), /逐项裁决/u, '没有想法时不要提这茬（不打扰）');
});
