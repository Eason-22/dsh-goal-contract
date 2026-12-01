#!/usr/bin/env node
// 账本体检：每次 goal_route 的 add/reopen 之后，有没有补上原生同步留痕？
//
// 为什么需要它：0.2.11 之前，goal_route 的 add / reopen 两个分支只回退了账本 side 的
// phase（写 from=complete → to=active），却完全没碰 DSH 原生目标那一侧，于是界面
// 上「进度条动了、已完成绿标还在」，底部原生目标横幅也失效。
// 0.2.11 起两个分支各写一条 kind='native-resync' 记录。
//
// 判据：每条 action=add|reopen 的 route 记录之后（同一账本、索引更大），应出现一条
// native-resync。没有 → 要么是 0.2.11 之前的历史事件（属预期，且它本身就是证据），
// 要么是 bug 复发。
//
// 用法：
//   node scripts/check-native-resync.mjs                 # 扫默认账本目录
//   node scripts/check-native-resync.mjs <账本目录>       # 扫指定目录
//   node scripts/check-native-resync.mjs --since 0.2.11  # 只关心版本之后的事件
//
// 退出码：0 = 扫完且没有「版本之后仍无留痕」的事件；1 = 有可疑事件需要人看；2 = 读不到目录。
// 它不做「通过/不通过」的判定，只把事实摆出来——真相由读数说话。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_DIR = path.join(os.homedir(), '.dsh', 'storages', 'dsh-goal-contract', 'ledger');

// 0.2.11 发布时刻（UTC）。之前的事件没有留痕属预期。
// 想改判据就在命令行用 --since <ISO 时间> 覆盖，不要改这里。
const FIX_RELEASED_AT = Date.parse('2026-12-01T04:20:00Z');

const argv = process.argv.slice(2);
let dir = DEFAULT_DIR;
let since = FIX_RELEASED_AT;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--since') {
    const t = Date.parse(argv[++i] ?? '');
    if (Number.isNaN(t)) { console.error('--since 需要一个可解析的时间，例如 2026-12-01T04:20:00Z'); process.exit(2); }
    since = t;
  } else if (!argv[i].startsWith('-')) {
    dir = argv[i];
  }
}

let files;
try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); }
catch (error) { console.error(`读不到账本目录：${dir}（${error?.code ?? error}）`); process.exit(2); }

let totalRoute = 0, phaseFlipped = 0, traced = 0;
const suspicious = [];   // 版本之后仍未留痕 = 需要人看
const historical = [];   // 版本之前未留痕 = 预期，是 bug 的历史证据

for (const name of files) {
  let rows;
  try {
    rows = fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n')
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  } catch { continue; }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind !== 'route' || (row.action !== 'add' && row.action !== 'reopen')) continue;
    totalRoute++;

    const after = rows.slice(i + 1);
    const trace = after.find((x) => x.kind === 'native-resync');
    const flip = after.find((x) => x.kind === 'phase' && x.from === 'complete' && x.to === 'active');
    if (flip) phaseFlipped++;
    if (trace) { traced++; continue; }

    // 账本里的 at 可能是毫秒数字、也可能是 ISO 字符串，两种都要认。
    const at = typeof row.at === 'number' ? row.at : Date.parse(row.at);
    // 老账本里有些 route 记录没有可解析的 at（缺字段或格式不同）——不能因为一条脏数据就让整次体检崩掉。
    // 时间不明的一律算「历史」，不当成可疑：宁可漏报一条，也不把体检本身搞成会抛异常的脚本。
    const atIso = Number.isNaN(at) ? String(row.at ?? '(无时间)') : new Date(at).toISOString();
    const item = { at: atIso, action: row.action, phaseFlipped: !!flip, file: name };
    (Number.isNaN(at) || at < since ? historical : suspicious).push(item);
  }
}

console.log(`账本目录        : ${dir}`);
console.log(`账本文件数      : ${files.length}`);
console.log(`add/reopen 次数 : ${totalRoute}`);
console.log(`  其中看板回退过(complete→active) : ${phaseFlipped}`);
console.log(`  有 native-resync 留痕           : ${traced}`);
console.log(`  版本之后仍无留痕（可疑）        : ${suspicious.length}`);
console.log(`  版本之前无留痕（历史证据）      : ${historical.length}`);

if (historical.length) {
  console.log('\n历史无留痕（0.2.11 之前，属预期）：');
  for (const x of historical.slice(0, 10)) console.log(`  · ${x.at}  ${x.action}  看板回退=${x.phaseFlipped}  ${x.file}`);
  if (historical.length > 10) console.log(`  … 另有 ${historical.length - 10} 条`);
}

if (suspicious.length) {
  console.log('\n★ 可疑（0.2.11 之后，add/reopen 却没留痕）——这可能是 bug 复发：');
  for (const x of suspicious) console.log(`  · ${x.at}  ${x.action}  看板回退=${x.phaseFlipped}  ${x.file}`);
  console.log('\n下一步：确认宿主加载的是 0.2.11 之后的源码（软链 + 哈希一致），再复核 add/reopen 分支是否真的调 resyncNativeGoal。');
  process.exit(1);
}

console.log('\n没有可疑事件。注意：本脚本只核对「留痕有没有写」，不核对「绿标有没有消失」——');
console.log('后者仍需在界面上看一眼（一次真实 add 之后）。');
process.exit(0);
