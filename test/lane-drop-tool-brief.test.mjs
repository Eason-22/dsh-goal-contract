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

test('★ 对照组：简报**通道**（pendingBriefs）该留的还在 —— 写锁释放通知仍走它', () => {
  // ★ 为什么留：pendingBriefs 是**通用**的「下一轮要注入的一段正文」通道，
  //   除了已删除的失败摘要，**写锁已释放通知（t54）**还往同一个 Map 里写。
  //   所以这次只删「失败摘要这一路」，通道与读/写/清三处接线全部保留。
  assert.match(
    INDEX_SRC,
    /const pendingBriefs = new Map\(\);/u,
    '★ pendingBriefs 通道本身必须留着（写锁释放通知还在用它）',
  );
  // 写：写锁释放通知写进通道（t54）—— 这条**不能**跟着删。
  assert.match(
    INDEX_SRC,
    /pendingBriefs\.set\(target/u,
    '★ 写锁释放通知仍写进 pendingBriefs（这一路必须保留）',
  );
  // 读 + 清：pre-step 取出来注入一次，注入过就清掉。
  assert.match(
    INDEX_SRC,
    /pendingBriefs\.get\(sessionId\)/u,
    '★ pre-step 仍从 pendingBriefs 取内容',
  );
  assert.match(
    INDEX_SRC,
    /pendingBriefs\.delete\(sessionId\)/u,
    '★ 注入一次后仍会清掉 pendingBriefs（不重复注入）',
  );
  // 反过来核对：被删的**只是失败摘要那一路**（它曾在这里写 sessionId + brief）。
  assert.equal(
    /pendingBriefs\.set\(sessionId,\s*brief\)/u.test(INDEX_SRC),
    false,
    '★ 失败摘要写进 pendingBriefs 的那一路必须已经删掉',
  );
});
