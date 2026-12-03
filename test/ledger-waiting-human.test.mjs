/**
 * 「等你拍板」标记的读侧口径：WAITING_HUMAN_MARK + waitingHumanReasonOf + waitingHumanOf。
 *
 * ★ 设计前提（别改）：账本**没有**新 kind，「等你拍板」是复用 `kind='pause'`、
 *   靠 reason 开头的固定标记认出来的（见 src/ledger.js 里 WAITING_HUMAN_MARK 的注释）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WAITING_HUMAN_MARK,
  waitingHumanOf,
  waitingHumanReasonOf,
} from '../src/ledger.js';

test('等你拍板：标记字面量写死，读侧才认得出', () => {
  // ★ 有人改了这个字面量，写入端与读侧就对不上了 —— 这条是防手滑的钉子。
  assert.equal(WAITING_HUMAN_MARK, '等你拍板');
});

test('等你拍板：普通暂停不算在等人', () => {
  const result = waitingHumanOf([
    { kind: 'declare', at: 1000, reason: '开跑' },
    { kind: 'pause', at: 2000, reason: '用户暂停' },
  ]);
  assert.equal(result.waiting, false);
  assert.equal(result.at, null);
  assert.equal(result.reason, '');
});

test('等你拍板：带标记的暂停认得出来，正文里已剥掉前缀', () => {
  const result = waitingHumanOf([
    { kind: 'pause', at: 2000, reason: '等你拍板 需要你选方案' },
  ]);
  assert.equal(result.waiting, true);
  assert.equal(result.at, 2000);
  assert.equal(result.reason, '需要你选方案');
  // ★ 正文里**不许**再留着标记前缀（否则读侧会把标记显示两遍）。
  assert.equal(result.reason.includes(WAITING_HUMAN_MARK), false);
  assert.equal(
    waitingHumanReasonOf({ kind: 'pause', reason: '等你拍板 需要你选方案' }),
    '需要你选方案',
  );
});

test('等你拍板：多条时取最后一条', () => {
  const result = waitingHumanOf([
    { kind: 'pause', at: 1000, reason: '等你拍板 第一次' },
    { kind: 'pause', at: 2000, reason: '等你拍板 第二次' },
    { kind: 'pause', at: 3000, reason: '等你拍板 第三次' },
  ]);
  assert.equal(result.waiting, true);
  assert.equal(result.at, 3000);
  assert.equal(result.reason, '第三次');
});

test('等你拍板：at 是非法值时取不到就 null，不抛错', () => {
  const result = waitingHumanOf([
    { kind: 'pause', at: '不是时间', reason: '等你拍板 坏时间' },
  ]);
  assert.equal(result.waiting, true);
  assert.equal(result.at, null);
  assert.equal(result.reason, '坏时间');
});

test('等你拍板：后来重新开工（declare）就不算在等人', () => {
  const result = waitingHumanOf([
    { kind: 'pause', at: 1000, reason: '等你拍板 等你选方案' },
    { kind: 'declare', at: 2000, reason: '重新开工' },
  ]);
  assert.equal(result.waiting, false);
});

test('等你拍板：后来有人勾了里程碑（accept）就不算在等人', () => {
  const result = waitingHumanOf([
    { kind: 'pause', at: 1000, reason: '等你拍板 等你选方案' },
    { kind: 'accept', at: 2000, reason: '勾了第一条' },
  ]);
  assert.equal(result.waiting, false);
});

test('等你拍板：后来 amend / complete 同样不算在等人', () => {
  assert.equal(waitingHumanOf([
    { kind: 'pause', at: 1000, reason: '等你拍板 等你选方案' },
    { kind: 'amend', at: 2000, reason: '改了目标' },
  ]).waiting, false);
  assert.equal(waitingHumanOf([
    { kind: 'pause', at: 1000, reason: '等你拍板 等你选方案' },
    { kind: 'complete', at: 2000, reason: '做完了' },
  ]).waiting, false);
});

test('等你拍板：中间夹着无关条目不影响认出来', () => {
  // ★ 从后往前扫，「先遇到谁算谁」——中间的 ack / milestone / 普通 pause 都要跳过。
  const result = waitingHumanOf([
    { kind: 'pause', at: 1000, reason: '等你拍板 等你选方案' },
    { kind: 'ack', at: 1100, reason: '收到' },
    { kind: 'milestone', at: 1200, reason: '干了一半' },
    { kind: 'pause', at: 1300, reason: '普通暂停' },
  ]);
  assert.equal(result.waiting, true);
  assert.equal(result.at, 1000);
  assert.equal(result.reason, '等你选方案');
});

test('等你拍板：畸形入参一律 waiting:false 且不抛错', () => {
  assert.equal(waitingHumanOf(null).waiting, false);
  assert.equal(waitingHumanOf(undefined).waiting, false);
  assert.equal(waitingHumanOf('不是数组').waiting, false);
  assert.equal(waitingHumanOf(42).waiting, false);
  assert.equal(waitingHumanOf([null, undefined, '字符串条目', 42]).waiting, false);
  assert.equal(waitingHumanOf([{ kind: 'pause', reason: 12345 }]).waiting, false);
  assert.equal(waitingHumanOf([{ kind: 'pause', reason: null }]).waiting, false);
  assert.equal(waitingHumanOf([{ kind: 'pause' }]).waiting, false);
  assert.equal(waitingHumanReasonOf(null), '');
  assert.equal(waitingHumanReasonOf(undefined), '');
  assert.equal(waitingHumanReasonOf('字符串条目'), '');
  assert.equal(waitingHumanReasonOf({ kind: 'pause', reason: 12345 }), '');
  // ★ 不是 pause 的条目，就算 reason 带标记也不算（标记只在 pause 语境里有意义）。
  assert.equal(waitingHumanReasonOf({ kind: 'declare', reason: '等你拍板 假的' }), '');
  assert.equal(waitingHumanOf([{ kind: 'declare', at: 1, reason: '等你拍板 假的' }]).waiting, false);
});

test('等你拍板：纯函数不改入参', () => {
  const entries = [{ kind: 'pause', at: 1000, reason: '等你拍板 等你选方案' }];
  const before = JSON.stringify(entries);
  waitingHumanOf(entries);
  waitingHumanReasonOf(entries[0]);
  assert.equal(JSON.stringify(entries), before);
});

// ★★ 2026-12-03 真机端到端抓到的瑕疵：写入端写 `等你拍板：<理由>`，
//   只按标记长度切会留下孤零零的「：」，读侧拿到「：界面好不好看…」。
//   单测当时只断言「不含标记」所以照样绿 —— 这条补上，钉住「分隔符也要剥掉」。
test('等你拍板：剥离标记时连分隔冒号一起剥（读侧理由开头不许是「：」）', () => {
    const out = waitingHumanReasonOf({ kind: 'pause', reason: '等你拍板：界面好不好看只能人来定' });
    assert.equal(out, '界面好不好看只能人来定', '★ 冒号必须一起剥掉');
    assert.ok(!out.startsWith('：') && !out.startsWith(':'), '★ 开头不许残留分隔符');
    // 英文冒号 / 破折号 / 多余空白同样要干净（将来写入端改标点也不漏）
    assert.equal(waitingHumanReasonOf({ kind: 'pause', reason: '等你拍板: 用英文冒号' }), '用英文冒号');
    assert.equal(waitingHumanReasonOf({ kind: 'pause', reason: '等你拍板——破折号' }), '破折号');
    assert.equal(waitingHumanReasonOf({ kind: 'pause', reason: '等你拍板' }), '', '只有标记没正文 → 空');
});
