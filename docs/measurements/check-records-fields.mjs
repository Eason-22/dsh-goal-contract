#!/usr/bin/env node
// 检查 docs/measurements/ 下每份实测记录是否含 README.md 模板要求的九个字段，
// 并核对「20 条可迁声明编号」是否每条都能落到某一份记录。
//
// 用法（仓库根目录执行）：
//   node docs/measurements/check-records-fields.mjs
//
// 退出码：0 = 全过；1 = 有字段缺失 / 有编号没归属。
// 只读，不写任何文件。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// README.md 模板要求的九个字段（关键词；小节标题只要「包含」该关键词即算有）
const REQUIRED_FIELDS = [
  '日期',
  '版本',
  '环境',
  '测什么',
  '怎么跑',
  '原始读数',
  '结论',
  '证据文件',
  '限制',
];

// task-79 指定的 20 条可迁声明编号
const EXPECTED_CLAIMS = [
  1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 21, 22, 28,
];

// 两条必须带限定的声明（编号 -> 必须出现在其归属记录里的原文片段）
const REQUIRED_LIMITATIONS = [
  { claim: 22, phrase: '不是已证实的结论' },
  { claim: 18, phrase: '不是通用指标' },
];

const files = fs
  .readdirSync(here)
  .filter((f) => f.endsWith('.md') && f !== 'README.md')
  .sort();

console.log(`docs/measurements/ 下待检记录 ${files.length} 份（README.md 是模板本身，不检）`);
console.log('');

const headings = new Map(); // file -> Set(小节标题)
const claimOwner = new Map(); // claim -> [file]

for (const file of files) {
  const text = fs.readFileSync(path.join(here, file), 'utf8');
  const heads = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^#{1,6}\s+(.*)$/.exec(line);
    if (m) heads.add(m[1].trim());
  }
  headings.set(file, heads);

  for (const m of text.matchAll(/\*\*#(\d+)\*\*/g)) {
    const n = Number(m[1]);
    if (!claimOwner.has(n)) claimOwner.set(n, []);
    if (!claimOwner.get(n).includes(file)) claimOwner.get(n).push(file);
  }
}

let failed = 0;

console.log('=== 一、字段检查 ===');
for (const file of files) {
  const heads = headings.get(file);
  const missing = REQUIRED_FIELDS.filter(
    (f) => !heads.has(f) && ![...heads].some((h) => h.includes(f)),
  );
  if (missing.length === 0) {
    console.log(`  OK   ${file}  (${REQUIRED_FIELDS.length}/${REQUIRED_FIELDS.length} 字段齐)`);
  } else {
    failed += 1;
    console.log(`  FAIL ${file}  缺：${missing.join(' / ')}`);
  }
}

console.log('');
console.log('=== 二、20 条声明编号 -> 归属记录 ===');
for (const n of EXPECTED_CLAIMS) {
  const owners = claimOwner.get(n) || [];
  if (owners.length === 0) {
    failed += 1;
    console.log(`  FAIL #${n}  没有记录声明归属它`);
  } else {
    console.log(`  OK   #${n}  ->  ${owners.join(' , ')}`);
  }
}
const unexpected = [...claimOwner.keys()].filter((n) => !EXPECTED_CLAIMS.includes(n));
if (unexpected.length) {
  console.log(`  注：记录里还出现了不属于这 20 条的编号：${unexpected.join(', ')}`);
}

console.log('');
console.log('=== 三、限定原文检查 ===');
for (const { claim, phrase } of REQUIRED_LIMITATIONS) {
  const owners = claimOwner.get(claim) || [];
  const hit = owners.filter((f) =>
    fs.readFileSync(path.join(here, f), 'utf8').includes(phrase),
  );
  if (hit.length === 0) {
    failed += 1;
    console.log(`  FAIL #${claim} 的记录里找不到限定原文「${phrase}」`);
  } else {
    console.log(`  OK   #${claim}  「${phrase}」出现在：${hit.join(' , ')}`);
  }
}

console.log('');
if (failed === 0) {
  console.log(
    `全部通过：${files.length} 份记录字段齐，${EXPECTED_CLAIMS.length} 条声明都有归属，2 条限定原文都在。`,
  );
  process.exit(0);
} else {
  console.log(`不通过：${failed} 项。`);
  process.exit(1);
}
