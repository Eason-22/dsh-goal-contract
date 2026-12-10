/**
 * t22 / M7（P1-4）：**欠账去重**。
 *
 * 口径：同类型 + 归一化内容相同 + 时间窗内 → 只留一条；
 *   「尾巴」（loose-end）同来源同秒 → 也只留一条；其余情况一律各自保留。
 * ★ 铁律：去重只决定「这次要不要新增」，**绝不修改/删除账本里已有的条目**。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  DEBT_DEDUPE_WINDOW_MS,
  findDuplicateDebt,
  normalizeDebtContent,
} from '../src/debts.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const OWE = (over) => ({ goalId: 'g1', revision: 0, kind: 'owe', by: 'model', debt: over });

// ── ① 归一化：证明「同义才算重」────────────────────────────────────────────
test('★ 归一化：空白/大小写/句末标点不同的两句 → 归一化后相同（同义）', () => {
  assert.equal(normalizeDebtContent('把  发布流程\n补齐。'), '把 发布流程 补齐');
  assert.equal(normalizeDebtContent('把 发布流程 补齐'), '把 发布流程 补齐');
  assert.equal(normalizeDebtContent('把 发布流程 补齐！'), '把 发布流程 补齐');
  assert.equal(normalizeDebtContent('  FIX   the doc. '), 'fix the doc');
});

// ── ② 三条同时满足才算重复 ─────────────────────────────────────────────────
test('★★ 同类型 + 同内容 + 窗口内 → 判重；反证：内容不同 / 类型不同 / 超出窗口 → 各自保留', () => {
  const t0 = 1_700_000_000_000;
  const existing = [OWE({ id: 'd1', type: 'promise', content: '把发布流程补齐。', source: 'model', at: t0 })];

  const hit = findDuplicateDebt(existing, { type: 'promise', content: '把发布流程补齐', at: t0 + 60_000, source: 'model' });
  assert.equal(hit?.debt?.id, 'd1', '★★ 同类型同内容窗口内必须判重');

  assert.equal(
    findDuplicateDebt(existing, { type: 'promise', content: '把发布流程回滚', at: t0 + 60_000, source: 'model' }),
    null,
    '★ 内容不同不能合并',
  );
  assert.equal(
    findDuplicateDebt(existing, { type: 'owed', content: '把发布流程补齐', at: t0 + 60_000, source: 'model' }),
    null,
    '★ 类型不同不能合并',
  );
  assert.equal(
    findDuplicateDebt(existing, { type: 'promise', content: '把发布流程补齐', at: t0 + DEBT_DEDUPE_WINDOW_MS + 60_000, source: 'model' }),
    null,
    '★ 超出时间窗不能合并',
  );
  assert.equal(
    findDuplicateDebt(
      [OWE({ id: 'd2', type: 'promise', content: '同一句', at: t0 })],
      { type: 'promise', content: '同一句', at: t0 + 60_000 },
      { windowMs: 30_000 },
    ),
    null,
    '★ 窗口必须可配置',
  );
});

// ── ③ 尾巴特例：同来源 + 同秒 → 只留一条 ───────────────────────────────────
test('★★ 「尾巴」同来源同秒 → 判重；来源不同则保留（不受 30 分钟窗口限制）', () => {
  const t0 = 1_700_000_000_400;
  const existing = [OWE({ id: 'd1', type: 'loose-end', content: '还有一处没验证。', source: 'auto', at: t0 })];
  assert.equal(
    findDuplicateDebt(existing, { type: 'loose-end', content: '还有一处没验证', at: t0 + 300, source: 'auto' })?.debt?.id,
    'd1',
    '★★ 同来源同秒的尾巴只留一条',
  );
  assert.equal(
    findDuplicateDebt(existing, { type: 'loose-end', content: '还有一处没验证', at: t0 + 300, source: 'model' }),
    null,
    '★ 来源不同不能合并',
  );
});

// ── ④ 账本层：重复不再新增，且历史一条不删 ─────────────────────────────────
test('★★ 账本层去重：同一件事写两次只落一条，返回里看得出「合并到哪条」', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const first = await ledger.append(OWE({
    id: 'd-first', type: 'promise', content: '把发布流程补齐。', evidence: 'docs/x.md', source: 'model', at: Date.now(),
  }));
  assert.equal(first.deduped, undefined, '第一条正常写入');

  const second = await ledger.append(OWE({
    id: 'd-second', type: 'promise', content: ' 把发布流程补齐 ', evidence: 'docs/x.md', source: 'model', at: Date.now(),
  }));
  assert.equal(second.deduped, true, '★★ 重复条目必须被判重（不新增）');
  assert.equal(second.mergedInto, 'd-first', '★ 返回里要能看出合并到哪条');

  const history = await ledger.history('g1');
  assert.equal(history.length, 1, '★★ 账本里只留一条（历史不被删、也不重复）');

  await ledger.append(OWE({
    id: 'd-third', type: 'promise', content: '把发布流程回滚', evidence: 'docs/y.md', source: 'model', at: Date.now(),
  }));
  assert.equal((await ledger.history('g1')).length, 2, '★ 内容不同必须各自保留');
});

// ── ⑤ 工具层：goal_owe 命中重复时给「已合并」提示 ──────────────────────────
// ★★★ t148（§16「删掉机制，连名字一起删」）：这条**源码守卫**测的是旧 `goal_owe`
//   handler 的返回文案（`已合并到既有欠账`）—— 那个 handler 随旧工具整套删掉了，
//   再对 tools.js 做字符串断言等于「测一段不存在的代码」⇒ 跟着删。
//   ★ 去重行为本身**仍有覆盖**：本文件 ①–④ 直接测 `findDuplicateDebt` / 账本层去重
//     （`src/ledger.js` 的 append 走同一把尺），一行断言都没少。
// ★ 什么条件下该把这层加回来：等 `goal_note.add` 真的接上「命中重复就回一句合并到哪条」
//   之后 —— 那时按**新入口**重写这条守卫（不是恢复旧字符串）。

// ── ⑥ 施工单 ①：**已清 / 已豁免的内容不许再记**（waiver 之后同指纹重生） ──────
test('★★ 豁免 / 已完成的内容，下一轮再提交不会被重记（不受时间窗限制）', async () => {
  const { findDuplicateDebt, collectClosedDebtContents, closedDebtContentsFromDebts } =
    await import('../src/debts.js');

  const debt = { id: 'd1', type: 'loose-end', content: '工具 X 可能坏了', source: 'check' };
  const entries = [
    { kind: 'owe', at: 1_000, debt },
    { kind: 'settle', at: 2_000, debt: { id: 'd1', action: 'waive' } },
  ];
  const closed = collectClosedDebtContents(entries);
  assert.equal(closed.size, 1, '★ 豁免过的那条要进「闭卷」集合');

  // 隔了 10 分钟、来源也换了 —— 老规则下这会被当成一条新欠账（真机就是这么重生的）
  const dup = findDuplicateDebt(
    [{ kind: 'owe', at: 61_000_000, debt }],
    { type: 'loose-end', content: '工具 X 可能坏了', at: 62_000_000, source: 'check' },
    { closedContents: closed },
  );
  assert.ok(dup && dup.closed === true, '★★ 豁免过就不许再记第二次（waive 后同指纹重生）');

  // 对照组：没豁免过 → 照旧按时间窗判，不同秒的尾巴不算重复（不能误杀）
  const notClosed = findDuplicateDebt(
    [{ kind: 'owe', at: 61_000_000, debt }],
    { type: 'loose-end', content: '工具 X 可能坏了', at: 62_000_000, source: 'check' },
    { closedContents: new Set() },
  );
  assert.equal(notClosed, null, '★ 对照组：没豁免就按老规则判，不许把不同秒的同类尾巴当重复');

  // 投影版（goal_owe 工具手里那份）也要认 done / waived
  const fromDebts = closedDebtContentsFromDebts([
    { id: 'd2', type: 'owed', content: '把发布流程回滚', status: 'done' },
    { id: 'd3', type: 'owed', content: '还在做的', status: 'doing' },
  ]);
  assert.equal(fromDebts.size, 1, '★ 从欠账对象算闭卷集合：done 算，doing 不算');
});

// ── ⑦ task-145：防刷屏的去重**不许被削弱** ───────────────────────────────────
//
// ★ task-145 让「只改来源的那次补记」能落盘（账本层去重多了一个很窄的例外：
//   同一条欠账、内容没变、但来源要升成 'auto' ⇒ 面板上那条会变 ⇒ 必须写进账本）。
//   这一条钉住那个例外**不许变成「什么都写」**：
//   内容 / 来源 / 原话全都一样的重复写入，**仍然只留一条**；
//   跨轮重复记账（换个 id、内容来源原话都一样）**仍然挡着**。
test('★★ task-145：内容/来源/原话全都一样的重复写入仍然只留一条（防刷屏去重没退化）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const same = (over) => OWE({
    id: 'd1',
    type: 'promise',
    content: '把发布流程补齐。',
    evidence: 'docs/x.md',
    source: 'model',
    at: Date.now(),
    ...over,
  });

  const first = await ledger.append(same({}));
  assert.equal(first.deduped, undefined, '★ 第一条正常写入');

  // ① 内容 / 来源 / 原话全都一样的第二次写入 → 判重、不落盘。
  const second = await ledger.append(same({}));
  assert.equal(second.deduped, true, '★★ 完全相同的重复写入必须判重（不新增）');
  assert.equal(second.mergedInto, 'd1', '★ 返回里要能看出合并到哪条');
  assert.equal((await ledger.history('g1')).length, 1, '★★ 账本里只留一条（不许多出第二条）');

  // ② 跨轮重复记账：换个 id、内容 / 来源 / 原话还是一样 → 仍然挡着。
  const third = await ledger.append(same({ id: 'd2' }));
  assert.equal(third.deduped, true, '★★ 跨轮重复记账仍然必须挡住');
  assert.equal((await ledger.history('g1')).length, 1, '★★ 账本里仍然只留一条');

  // ③ ★ 反证：只改来源的那次补记**要**落盘（这正是 task-145 修的那条）。
  //   来源从 'model' 升成 'auto' ⇒ 面板上那条的来源标签会变 ⇒ 不许被去重挡掉。
  const upgrade = await ledger.append(same({ source: 'auto' }));
  assert.equal(upgrade.deduped, undefined, '★★ 只改来源的那次补记必须落盘（不许被判重挡掉）');
  assert.equal((await ledger.history('g1')).length, 2, '★ 账本里多一条（append-only：改那一条靠后一条覆盖）');

  // ④ ★ 再补一次同样的来源升级 → 面板上已经不会变了 ⇒ 照旧判重（不许每轮都长一条）。
  const again = await ledger.append(same({ source: 'auto' }));
  assert.equal(again.deduped, true, '★★ 来源已经升过之后，再写同样的就必须是重复（不许刷屏）');
  assert.equal((await ledger.history('g1')).length, 2, '★★ 账本里仍然只有两条');
});
