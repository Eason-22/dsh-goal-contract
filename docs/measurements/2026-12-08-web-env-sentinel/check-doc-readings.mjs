// t1 环境实测 —— 把留档文档里的「切前/切后读数」与「限制说明」原样打出来（供验收命令直接跑）。
//
// 判据：留档文档里写全了
//   ① 切前读数（symlink 目标 / pid / bootId / token）
//   ② 切后读数（symlink 目标 / pid / bootId / token）
//   ③ 限制说明（本实例 dsh 0.2.2-rc.2、桌面 0.2.2-rc.5）
//   ④ 命令原文（切前/切后/重启三段命令都在文档里）
//
// 用法：
//   node docs/measurements/2026-12-08-web-env-sentinel/check-doc-readings.mjs
import { readFileSync, statSync } from 'node:fs';

const DOC = 'docs/measurements/2026-12-08-web-env-sentinel.md';
const txt = readFileSync(DOC, 'utf8');

const st = statSync(DOC);
console.log(`=== 留档文档 === ${DOC}  ${st.size} bytes  mtime=${st.mtime.toISOString()}`);

function section(startMark, endMark) {
  const i = txt.indexOf(startMark);
  if (i < 0) return '(未找到 ' + startMark + ')';
  const j = endMark ? txt.indexOf(endMark, i + startMark.length) : txt.length;
  return txt.slice(i, j < 0 ? txt.length : j).trim();
}

console.log('\n=== ① 切前 / 切后读数对照（§0 结论速览） ===');
console.log(section('## 0. 结论速览', '## 1. 边界'));

console.log('\n=== ② 切前读数原文（§2） ===');
console.log(section('## 2. 切前读数', '## 3. 构建客户端产物'));

console.log('\n=== ③ 切后读数原文（§5 重启） ===');
console.log(section('## 5. 重启实例', '## 6. web 端实测'));

console.log('\n=== ④ 限制说明原文（§8） ===');
console.log(section('## 8. 限制', '## 9. 怎么重跑'));

const need = [
  ['切前 symlink（主工作树）', 'plugins/dsh-goal-contract\n'],
  ['切后 symlink（工作树）', 'dsh-d8193892-092e'],
  ['切前 pid', '12743'],
  ['切后 pid', '51483'],
  ['切前 bootId', 'c5b120fc-49c0-4395-ad92-79b3aa435e6e'],
  ['切后 bootId', '048108ca-ff5b-4a74-a18a-3065ccfd8a50'],
  ['切前 token 前 6 位', 'q3kutsi'],
  ['切后 token 前 6 位', 'cC25Sv'],
  ['实例版本限制', '0.2.2-rc.2'],
  ['桌面版本限制', '0.2.2-rc.5'],
];
console.log('\n=== ⑤ 关键读数是否齐全 ===');
let all = true;
for (const [label, needle] of need) {
  const ok = txt.includes(needle);
  if (!ok) all = false;
  console.log(`  ${ok ? '有' : '缺'}  ${label}  ← ${needle.replace(/\n/g, '\\n')}`);
}
console.log('=== 判定：留档写全 =', all, '===');
if (!all) process.exitCode = 1;
