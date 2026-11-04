/**
 * 入口垫片（不是测试用例本身）。
 *
 * 为什么需要它：本机 Node（v24.22.1）的 `node --test <目录>` **不展开目录**，
 * 而是把目录当成一个入口模块直接跑（最小复现：空目录里只放 a.test.mjs，
 * `node --test test/` 会 MODULE_NOT_FOUND 报 "Cannot find module ...\test"）。
 * 于是目录解析会落到这里，由它把全部用例显式装进来，让约定的验收命令
 * 在工作区根目录照常工作：
 *
 *     node --test plugins/dsh-goal-board/test/
 *
 * 单独跑某一份也照旧：node --test plugins/dsh-goal-board/test/smoke.test.mjs
 *
 * ⚠ 防复发（这条才是本文件存在的另一半理由）
 *   目录里每多一份 `*.test.mjs`，这里就必须多一次引用。否则新用例**根本不在
 *   验收命令里**，测试全绿只是假绿灯。下面那段自检拿 fs 列目录、用正则读本
 *   文件源码对账，漏引当场 throw，让它立刻变红。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 必跑用例：一份都不能少，缺一份就是漏跑 ────────────────────────────────
import './smoke.test.mjs';
import './upstream.test.mjs';
import './ledger.test.mjs';
import './tools.test.mjs';
import './rules.test.mjs';
import './state-route.test.mjs';
import './panel.test.mjs';
import './critic.test.mjs';
import './client-boot.test.mjs';

// ── 可选用例：目录里存在才加载 ────────────────────────────────────────────
// 将来新增可选用例时写在这里；文件不存在就直接跳过，不会把垫片写崩。
const OPTIONAL_CASES = [];

const HERE = path.dirname(fileURLToPath(import.meta.url));

for (const name of OPTIONAL_CASES) {
  if (fs.existsSync(path.join(HERE, name))) {
    await import(`./${name}`);
  }
}

// ── 防复发自检：目录里的每份用例都必须被本垫片引用 ─────────────────────────
const SHIM_SOURCE = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');

/**
 * 从本文件源码里解析出「被引用」的用例名。
 *  - 静态引用：任何 './xxx.test.mjs' 形式的引号串；
 *  - 可选登记：OPTIONAL_CASES 数组里登记的 xxx.test.mjs。
 * @param {string} source
 * @returns {Set<string>}
 */
function referencedCaseNames(source) {
  const names = new Set();
  for (const m of source.matchAll(/['"]\.\/([^'"]+\.test\.mjs)['"]/g)) {
    names.add(path.basename(m[1]));
  }
  const optional = source.match(/OPTIONAL_CASES\s*=\s*\[([^\]]*)\]/);
  if (optional) {
    for (const m of optional[1].matchAll(/['"]([^'"]+\.test\.mjs)['"]/g)) {
      names.add(path.basename(m[1]));
    }
  }
  return names;
}

const referenced = referencedCaseNames(SHIM_SOURCE);
const onDisk = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs'));
const missing = onDisk.filter((f) => !referenced.has(f));

if (missing.length > 0) {
  throw new Error(
    `测试文件未被 index.js 引用: ${missing.join(', ')}`
      + '（新增用例后必须在本垫片里引用，否则验收命令 node --test '
      + 'plugins/dsh-goal-board/test/ 跑不到它）',
  );
}
