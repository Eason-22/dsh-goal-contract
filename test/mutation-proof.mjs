/**
 * task-17 的**验收辅助脚本**（不是用例 —— 文件名故意不以 `.test.mjs` 结尾，
 * 所以入口垫片的「每份 *.test.mjs 都必须被引用」自检不会把它算进去；
 * 它也不该被 index.js import —— 跑一次要起两个子进程，太重）。
 *
 * ★ 它证明什么：
 *   「amend-replace-guard.test.mjs 里那 8 条断言**真的在跑**，不是空壳」。
 *   做法 = **变异测试（mutation testing）**：
 *     ① 跑原文件 → 必须 8 条全绿、退出码 0；
 *     ② 把第 ④ 条的断言**故意改错**（`rejected.ok === false` 改成 `true`）
 *        写到临时目录里跑 → 必须**变红**（fail >= 1、退出码非 0）；
 *     ③ 临时文件删掉（不留痕）。
 *   只做 ① 的话，一份「断言全被注释掉」的测试文件也能骗过所有检查 ——
 *   ② 才是真正证明它有牙齿的那一步。
 *
 * ★ 怎么跑（从工作区根目录）：
 *     node plugins/dsh-goal-contract/test/mutation-proof.mjs
 *   退出码 0 = 证明成立；非 0 = 变体没变红（测试是空壳）或原文件不绿。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/mutation-proof.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TARGET = path.join(HERE, 'amend-replace-guard.test.mjs');

/** 从 `node --test` 的输出里读出一个计数（形如 `ℹ tests 8` / `ℹ fail 1`）。 */
const countOf = (text, key) => {
    const hit = new RegExp(`^\\u2139 ${key} (\\d+)$`, 'm').exec(String(text ?? ''));
    return hit ? Number(hit[1]) : NaN;
};

// ── ① 原文件必须真的跑出 8 条、全绿 ───────────────────────────────────────
const before = spawnSync(process.execPath, ['--test', TARGET], { encoding: 'utf8' });
if (before.status !== 0) {
    console.error('★ 原文件就没跑绿：');
    console.error(before.stdout ?? '');
    console.error(before.stderr ?? '');
    process.exit(1);
}
const beforeTests = countOf(before.stdout, 'tests');
const beforeFail = countOf(before.stdout, 'fail');
if (beforeTests !== 8 || beforeFail !== 0) {
    console.error(`★ 原文件的读数不对：tests=${beforeTests} fail=${beforeFail}（要 8 / 0）`);
    process.exit(1);
}

// ── ② 把第 ④ 条的断言改错 → 变体必须变红 ──────────────────────────────────
const NEEDLE = 'assert.equal(rejected.ok, false, `★★ 丢掉已勾进度必须被拒';
const BROKEN = 'assert.equal(rejected.ok, true, `★★ 丢掉已勾进度必须被拒';

let mutated = fs.readFileSync(TARGET, 'utf8');
if (!mutated.includes(NEEDLE)) {
    console.error('★ 没找到要改错的那条断言（文件结构变了？）');
    process.exit(1);
}
mutated = mutated.replace(NEEDLE, BROKEN);
// 相对 import 换成绝对 file URL —— 变体要放到临时目录里跑（原来的相对路径会断）。
mutated = mutated
    .replace(
        "'../src/tools.js'",
        JSON.stringify(pathToFileURL(path.join(HERE, '..', 'src', 'tools.js')).href),
    )
    .replace(
        "'../src/ledger.js'",
        JSON.stringify(pathToFileURL(path.join(HERE, '..', 'src', 'ledger.js')).href),
    );

const tmp = path.join(os.tmpdir(), `amend-replace-guard.mutation-probe.${process.pid}.mjs`);
fs.writeFileSync(tmp, mutated, 'utf8');
let after;
try {
    after = spawnSync(process.execPath, ['--test', tmp], { encoding: 'utf8' });
} finally {
    fs.rmSync(tmp, { force: true });
}

const afterFail = countOf(after.stdout, 'fail');
if (after.status === 0 || !(afterFail >= 1)) {
    console.error('★ 断言改错后居然还是绿的 —— 这 8 条测试是空壳（没有牙齿）');
    console.error(after.stdout ?? '');
    process.exit(1);
}

console.log([
    'OK：',
    `· 原文件：tests=${beforeTests} fail=${beforeFail}（全绿，退出码 0）`,
    `· 变体（把第 ④ 条断言改错）：fail=${afterFail}、退出码=${after.status}（变红）`,
    '· 结论：这 8 条断言真在跑，不是空壳。',
].join('\n'));
