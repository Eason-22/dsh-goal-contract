/**
 * 「上一轮工具失败简报」这条注入**已被删除**（用户 2026-11-26 拍板：删）。
 *
 * ★ 这份用例盯四件事，前三件是「删干净了」，第四件是**对照组**：
 *   - 删干净 = 生成函数、调用处、注入标记都不在了；
 *   - 对照组 = **简报通道（pendingBriefs）本身还在**，因为它还有别的消费者
 *     （t54 的「写锁已释放」通知就往同一个 Map 里写）。
 *   ★ 判据是「通道留下、那一路走了」，不是「Map 整个删掉」——
 *     把通道一起删掉会把写锁释放通知一起弄丢（那是 t54 的功能，不是这条注入）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (name) => fs.readFileSync(path.join(HERE, '..', 'src', name), 'utf8');

const INDEX_SRC = readSrc('index.js');
const DEBTS_SRC = readSrc('debts.js');

test('★ 删干净①：src/index.js 里不再有简报生成函数 buildToolFailureBrief', () => {
  assert.equal(
    INDEX_SRC.includes('buildToolFailureBrief'),
    false,
    'src/index.js 仍引用 buildToolFailureBrief（导入或调用处没删干净）',
  );
});

test('★ 删干净②：src/debts.js 里不再有简报生成函数 buildToolFailureBrief', () => {
  assert.equal(
    DEBTS_SRC.includes('buildToolFailureBrief'),
    false,
    'src/debts.js 仍导出/引用 buildToolFailureBrief（函数没删干净）',
  );
});

test('★ 删干净③：src/index.js 里不再有「【上一轮工具失败简报】」这个串', () => {
  assert.equal(
    INDEX_SRC.includes('【上一轮工具失败简报】'),
    false,
    'src/index.js 仍带「【上一轮工具失败简报】」标记（注入标记没删干净）',
  );
  // 更严一档：连不带书名号的说法也不许留在源码里（避免注释变成假话）。
  assert.equal(
    INDEX_SRC.includes('工具失败简报'),
    false,
    'src/index.js 仍提到「工具失败简报」',
  );
  assert.equal(
    DEBTS_SRC.includes('工具失败简报'),
    false,
    'src/debts.js 仍提到「工具失败简报」',
  );
});

test('★ 2026-12-19 v4：pendingBriefs 通道连同写锁释放通知一起退场（旧写锁残项清干净）', () => {
  // ★ v4 之前这里留过「通道还在，因为写锁释放通知还用它」的对照组；
  //   v4 把写锁整套删除后，pendingBriefs 已无任何消费者与生产者，整条通道随之删除。
  for (const gone of [/const pendingBriefs = new Map\(\);/u, /pendingBriefs\.set\(/u, /pendingBriefs\.get\(/u, /pendingBriefs\.delete\(/u]) {
    assert.doesNotMatch(INDEX_SRC, gone, '★ pendingBriefs 通道已删：' + gone);
  }
  assert.equal(/(?:写锁已释放|写锁冲突|lock-release|write-lock)/u.test(INDEX_SRC), false, '★ 旧写锁通知文案不再残留在 index.js');
  // source guard 看「删干净」时不受注释误导：旧工具失败简报的字面量在活代码里不存在。
  const live = INDEX_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const gone of ['buildToolFailureBrief', '【上一轮工具失败简报】', 'pendingBriefs', 'sweepWriteLocks', 'acquireWriteLock']) {
    assert.equal(live.includes(gone), false, '★ 活代码不得残留：' + gone);
  }
});
