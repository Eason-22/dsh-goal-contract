/**
 * A4：amend 只做「插入 / 重排 / 删除其它条目」时，未改动的验收项必须**保住已勾选**。
 *
 * 真机实测（2026-11-09 14:0x）：同一份 accept 记录 ——
 *   契约原样 → 两项保留；中间插入一条 → **全丢**；交换顺序 → **全丢**。
 * 根因：旧实现拿 `accept.index` 去对当前契约的同一序号，序号一位移就全对不上。
 *
 * 现在的口径（见 src/ledger.js 的 reduceAcceptanceChecks）：
 *   ① 有当前契约时**文本是身份**，序号只用来消歧「同一段文本出现多次」；
 *   ② 按当前 `acceptance` 建「文本 → 出现序号队列」，历史 accept 记录按时间正序取队列里的下一个；
 *   ③ 队列空了 → 落回该文本上一次命中的位置（所以「先勾后取消」的最后一条说了算）；
 *   ④ 文本在当前契约里根本不存在 → 丢弃（**P0-3a 不回退**：旧 ✅ 绝不跟到新文本上）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { reduceAcceptanceChecks } from '../src/ledger.js';

/** 造一条 accept 账本记录（账本格式不变：{kind:'accept', accept:{index, checked, text}}）。 */
const acceptEntry = (index, text, checked = true) => ({
  kind: 'accept',
  at: 1_700_000_000_000 + index,
  accept: { index, checked, text },
});

/** 把归约结果读成「文本 → 是否勾选」的普通对象（方便断言，不依赖序号）。 */
const byText = (entries, acceptance) => {
  const map = reduceAcceptanceChecks(entries, acceptance);
  const out = {};
  for (const [index, state] of map) out[acceptance[index]] = state.checked;
  return out;
};

const CONTRACT = ['跑通测试套件', '构建产物无残留', '安检零命中'];

// ── ① 四种「文本没变」的场景必须保住勾选 ─────────────────────────────────

test('★★ 原样（契约没动）→ 两条已勾选的保持已勾选', () => {
  const entries = [acceptEntry(0, CONTRACT[0]), acceptEntry(1, CONTRACT[1])];
  const map = reduceAcceptanceChecks(entries, CONTRACT);
  assert.equal(map.size, 2);
  assert.equal(map.get(0)?.checked, true);
  assert.equal(map.get(1)?.checked, true);
  assert.deepEqual(byText(entries, CONTRACT), {
    跑通测试套件: true,
    构建产物无残留: true,
  });
});

test('★★ 中间插入一条 → 原来那两条仍然勾在**文本**上（真机上这里全丢了）', () => {
  const before = [acceptEntry(0, CONTRACT[0]), acceptEntry(1, CONTRACT[1])];
  const after = ['跑通测试套件', '新插进来的第三条', '构建产物无残留', '安检零命中'];
  const map = reduceAcceptanceChecks(before, after);
  assert.equal(map.size, 2, '★ 两条勾选都还在');
  assert.equal(map.get(0)?.checked, true, '★ 第 0 条文本没变 → 仍然勾选');
  assert.equal(map.get(2)?.checked, true, '★ 原来第 1 条现在挪到第 2 条 → 仍然勾选（按文本跟过去）');
  assert.equal(map.has(1), false, '★ 新插入的那条不该被凭空勾上');
});

test('★★ 交换顺序 → 两条都跟着自己的文本走（真机上这里也全丢了）', () => {
  const entries = [acceptEntry(0, CONTRACT[0]), acceptEntry(1, CONTRACT[1])];
  const swapped = [CONTRACT[1], CONTRACT[0], CONTRACT[2]];
  const map = reduceAcceptanceChecks(entries, swapped);
  assert.equal(map.size, 2);
  assert.equal(map.get(0)?.checked, true, '★ 「构建产物无残留」现在在第 0 位 → 勾在这里');
  assert.equal(map.get(1)?.checked, true, '★ 「跑通测试套件」现在在第 1 位 → 勾在这里');
  assert.equal(map.get(0)?.text, CONTRACT[1], '★ 落进去的 text 必须是当前契约原文');
});

test('★★ 末尾追加一条 → 已有勾选不受影响，新条目不受牵连', () => {
  const entries = [acceptEntry(0, CONTRACT[0])];
  const appended = [...CONTRACT, '新增的第四条'];
  const map = reduceAcceptanceChecks(entries, appended);
  assert.equal(map.size, 1);
  assert.equal(map.get(0)?.checked, true);
  assert.equal(map.has(3), false, '★ 新追加的条目不能被继承勾选（P0-3a）');
});

test('★ 删掉一条别的 → 剩下的勾选还在', () => {
  const entries = [acceptEntry(0, CONTRACT[0]), acceptEntry(1, CONTRACT[1]), acceptEntry(2, CONTRACT[2])];
  const trimmed = [CONTRACT[0], CONTRACT[2]];
  const map = reduceAcceptanceChecks(entries, trimmed);
  assert.equal(map.size, 2);
  assert.equal(map.get(0)?.checked, true);
  assert.equal(map.get(1)?.checked, true);
  assert.equal(map.get(1)?.text, CONTRACT[2]);
});

// ── ② 文本真的变了 → 必须重置（P0-3a 不回退）──────────────────────────────

test('★★ 文本改了一个字 → 该条**不勾**（旧 ✅ 不许跟到新文本上）', () => {
  const entries = [acceptEntry(0, '跑通测试套件')];
  const amended = ['跑通全部测试套件']; // 同序号、文本变了
  const map = reduceAcceptanceChecks(entries, amended);
  assert.equal(map.size, 0, '★★ 文本变了就是新条目，旧勾选不得继承（P0-3a）');
});

test('★★ 全部文本都换了 → 一条都不勾', () => {
  const entries = [acceptEntry(0, CONTRACT[0]), acceptEntry(1, CONTRACT[1])];
  const map = reduceAcceptanceChecks(entries, ['全新的甲', '全新的乙']);
  assert.equal(map.size, 0);
});

// ── ③ 空 text / 重复文本 / 先勾后取消 ──────────────────────────────────────

test('★★ 空 text 的旧记录仍然不认', () => {
  const entries = [
    { kind: 'accept', accept: { index: 0, checked: true, text: '' } },
    { kind: 'accept', accept: { index: 1, checked: true } },
    acceptEntry(2, CONTRACT[2]),
  ];
  const map = reduceAcceptanceChecks(entries, CONTRACT);
  assert.equal(map.has(0), false, '★ 空 text 无法证明标的是哪一条 → 不认');
  assert.equal(map.has(1), false, '★ 没有 text 字段同样不认');
  assert.equal(map.get(2)?.checked, true, '★ 正常的照认');
});

test('★★ 重复文本：按出现顺序一一对应，不会把一个勾选复制到两条上', () => {
  const repeated = ['同一条文案', '同一条文案', '另一条'];
  // 只有一条历史记录 → 只勾**第一个**出现
  const one = reduceAcceptanceChecks([acceptEntry(0, '同一条文案')], repeated);
  assert.equal(one.size, 1);
  assert.equal(one.get(0)?.checked, true);
  assert.equal(one.has(1), false, '★★ 不能把一次勾选复制到两条同名项上');
  // 两条历史记录（一勾一不勾）→ 按顺序分别落到第 0、第 1 个出现
  const two = reduceAcceptanceChecks(
    [acceptEntry(0, '同一条文案', true), acceptEntry(1, '同一条文案', false)],
    repeated,
  );
  assert.equal(two.size, 2);
  assert.equal(two.get(0)?.checked, true);
  assert.equal(two.get(1)?.checked, false);
  assert.equal(two.has(2), false, '★ 别的文本不受牵连');
});

test('★★ 先勾后取消 → 最后一条说了算（取消不能被丢掉）', () => {
  const entries = [
    acceptEntry(0, CONTRACT[0], true),
    acceptEntry(1, CONTRACT[1], true),
    acceptEntry(0, CONTRACT[0], false),
  ];
  const map = reduceAcceptanceChecks(entries, CONTRACT);
  assert.equal(map.get(0)?.checked, false, '★ 同一文本的后一条（取消）必须覆盖前一条');
  assert.equal(map.get(1)?.checked, true);
});

// ── ④ 老调用方（没给当前契约）行为不变 ─────────────────────────────────────

test('★ 没给 acceptance（老调用方）→ 保持旧行为：只按 index 落，不做文本校验', () => {
  const entries = [acceptEntry(1, '随便什么文本'), acceptEntry(0, '')];
  const map = reduceAcceptanceChecks(entries);
  assert.equal(map.size, 2);
  assert.equal(map.get(1)?.checked, true);
  assert.equal(map.get(0)?.checked, true);
});

test('★ 空输入 / 坏数据不炸', () => {
  assert.equal(reduceAcceptanceChecks([], CONTRACT).size, 0);
  assert.equal(reduceAcceptanceChecks(null, CONTRACT).size, 0);
  assert.equal(
    reduceAcceptanceChecks([null, 42, { kind: 'declare' }, { kind: 'accept' }, { kind: 'accept', accept: null }], CONTRACT).size,
    0,
  );
});
