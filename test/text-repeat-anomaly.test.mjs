// 「文本重复被拦下」那条异常提醒 —— 端到端可见性测试（2026-11-28）
//
// 为什么需要它：用户口径是「拦截了要暴露在前端」。命中后只发一条
// source=system 的 steer 消息是**看不见的**（DSH 0.1.7 起聊天区不渲染 context 类消息），
// 所以必须额外写一条「异常提醒」。这条测试盯的就是「它真的会被读回来、并进异常提醒组」。
//
// ★ 两条最容易踩的坑，都写成断言：
//   ① 异常提醒落盘时 type 是空的，身份只靠 check 认；check 没登记 → 读回来整条消失
//      （比看不见更糟：用户连「被拦过」都不知道）。
//   ② 它**不是欠账**：不许进 openDebts，不许挡收尾。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  reduceDebts,
  openAnomalies,
  openDebts,
  isAnomalyDebt,
  TEXT_REPEAT_ANOMALY_CHECK_ID,
} from '../src/debts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientSource = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8');

/** 前端那份 isAnomalyDebt 的真身（纯函数，只依赖三个常量，抽出来 eval 才能验「前端会不会显示」）。 */
function loadClientIsAnomalyDebt() {
  const body = clientSource.match(/export function isAnomalyDebt\(debt\) \{[\s\S]*?\n\}/)[0]
    .replace('export function isAnomalyDebt', 'function isAnomalyDebt');
  return new Function(
    'TOOL_ANOMALY_CHECK_ID', 'ANOMALY_CHECK_ID', 'ANOMALY_KIND',
    `${body}; return isAnomalyDebt;`,
  )('tool-failed-broken', 'tool-anomaly', 'anomaly');
}

/** 造一条「像账本里读回来的原始行」：type 留空，身份只靠 check。 */
function ledgerEntry(overrides = {}) {
  return {
    kind: 'owe',
    at: 1_700_000_000_000,
    debt: {
      id: 'tp-anomaly-1',
      type: '',
      status: 'open',
      source: 'auto',
      check: TEXT_REPEAT_ANOMALY_CHECK_ID,
      content: '文本重复被拦截（已截断本轮）：同一段输出连续重复已达上限 30 次'
        + '（到这个数就截断，不是总共只重复了这么多次），重复内容「**做。**」。'
        + '这条是纯提醒：不用清账、不挡收尾；想处理可以自行处理。',
      evidence: 'llm/stream（文本重复检测）：连续重复已达上限 30 次（配置阈值），类型 cycle',
      ...overrides,
    },
  };
}

test('⑫ 命中写的那条提醒：读回来仍在、归为异常提醒、不进欠账', () => {
  const list = reduceDebts([ledgerEntry()]);
  assert.equal(list.length, 1, '读回来必须是 1 条（0 = 整条消失，说明 check id 没登记）');
  const one = list[0];
  assert.equal(one.type, 'anomaly', '必须归为异常提醒，不是欠账');
  assert.equal(one.check, TEXT_REPEAT_ANOMALY_CHECK_ID);

  assert.equal(openAnomalies(list).length, 1, '必须出现在「异常提醒（纯提醒，不用处理）」组');
  assert.equal(openDebts(list).length, 0, '★ 它不是欠账：不许挡收尾、不进「还有 N 条没清」');
});

test('⑬ 前端那份副本也认得它（两条显示路径都通）', () => {
  const one = reduceDebts([ledgerEntry()])[0];
  const clientIsAnomaly = loadClientIsAnomalyDebt();

  // 路径一：前端拿到的通常是**归约后**的记录 → 靠 type 命中。
  assert.equal(clientIsAnomaly(one), true, '归约后的记录必须被判为异常提醒');

  // 路径二：万一将来前端直接读原始账本条目（type 留空）→ 必须靠 check 命中。
  //   这条就是 2026-11-28 验收发现的那处「两份副本失同步」的护栏。
  assert.equal(
    clientIsAnomaly({ type: '', check: TEXT_REPEAT_ANOMALY_CHECK_ID }), true,
    '前端副本必须自己认这个 check id（src/client.js 与 src/debts.js 两处要同步）',
  );

  // 负例：无关 check 不许被误认。
  assert.equal(clientIsAnomaly({ type: '', check: 'something-else' }), false);
});

test('⑭ check id 没登记就会整条消失（证明那两处白名单不是可选的）', () => {
  const ghost = ledgerEntry({ check: 'not-registered-at-all' });
  assert.equal(
    reduceDebts([ghost]).length, 0,
    '未登记的 check 会被归约丢掉 —— 这正是必须登记的原因，不是「多余优化」',
  );
});
