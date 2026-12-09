// t1 环境实测 —— snapshot / 截图的读数汇总（供验收命令直接跑）。
//
// 判据：snapshot 原文里能搜到「目标契约」页签（role:tab[name="目标契约"]），
//       并且两张截图都在盘上。
//
// 用法（Windows 侧，cmd / PowerShell 都行）：
//   node docs/measurements/2026-12-08-web-env-sentinel/check-tab.mjs
import { readFileSync, statSync } from 'node:fs';

const DIR = 'docs/measurements/2026-12-08-web-env-sentinel/';

function linesWith(file, needle) {
  const txt = readFileSync(DIR + file, 'utf8');
  return txt.split('\n').map((l, i) => `L${i + 1}: ${l.trim()}`).filter((l) => l.includes(needle));
}

console.log('=== ① 首屏 snapshot 里的「目标契约」命中行 ===');
const h1 = linesWith('snapshot-01-首屏.txt', '目标契约');
for (const l of h1) console.log(l);
console.log(`命中行数 = ${h1.length}`);

console.log('=== ② 打开页签后 snapshot 的 tab 列表 ===');
const h2 = linesWith('snapshot-02-打开目标契约页签.txt', 'role:tab');
for (const l of h2) console.log(l);

console.log('=== ③ 截图是否在盘上（字节数） ===');
for (const f of ['shot-01-首屏.png', 'shot-02-打开目标契约页签.png']) {
  console.log(`${f} = ${statSync(DIR + f).size} bytes`);
}

console.log('=== ④ 插件 HTTP 路由读数（api-routes-01.txt 的状态行） ===');
for (const l of linesWith('api-routes-01.txt', 'status=')) console.log(l);

const ok = h1.some((l) => l.includes('role:tab[name="目标契约"]'))
  && h2.some((l) => l.includes('role:tab[name="目标契约"]'));
console.log('=== 判定：「目标契约」页签在 snapshot 里出现 =', ok, '===');
if (!ok) process.exitCode = 1;
