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
import './debts.test.mjs';
import './debts-query.test.mjs';
import './board.test.mjs';
import './tabs.test.mjs';
import './closed.test.mjs';
import './tool-failed.test.mjs';
import './max-goal-rounds.test.mjs';
import './goal-change-gate.test.mjs';
// 验收员（里程碑二审）的**行为级**用例：真调用 reviewMilestoneEvidence，不只看源码字样。
import './acceptance-reviewer.test.mjs';
// 承诺自动取证（契约第⑥条）：宿主扫模型自己说过的话。
import './promise-capture.test.mjs';
// 会话日志取证（契约第⑥条的真正数据源）：从 session.v4.jsonl.zstd 读最后一轮助手输出。
import './sessionlog.test.mjs';
// 卡住闸（契约第⑩条）：同一问题连续 N 轮没进展 → 强制按配置执行动作。
import './stuck.test.mjs';
// 卡住闸的端到端接线（纯逻辑单测证明不了「事件接对了没有」）。
import './stuck-wiring.test.mjs';
// ★ 契约第⑥条**行为实测**（2026-11-07 验收员点名要的）：
//   欠账没清就每 3 轮反复提醒（方案 C），清空后停止 —— 真的跑 7 轮看注入几次。
import './reminder.test.mjs';
// 动作轨迹采集（2026-11-07 用户拍板「先采数据」）：证明工具调用真的落进账本。
import './action-trace.test.mjs';
// 「同一动作反复重试」判据（第⑩条第二种）：拿真实账本数据当回归样本。
import './repetition.test.mjs';
// P0-1 / P0-2 的验收测试（欠账带 id、临时文件实时核对）。
import './debt-id.test.mjs';
import './temp-file-gone.test.mjs';
// P0-3a：amend 换契约后，旧 ✅ 不许按序号继承。
import './acceptance-reset.test.mjs';
// P0-5：目标变更闸在重启后不许锁死会话。
import './gate-after-restart.test.mjs';
// 上架通用性（契约第⑧条）：源码零生态名、依赖零他人插件、多端两半都在。
import './universality.test.mjs';
import './fallback-schema.test.mjs';
import './platform-portability.test.mjs';
import './contract-freshness.test.mjs';
import './contract-trace.test.mjs';
import './reviewer-parse.test.mjs';
import './reviewer-retry.test.mjs';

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
