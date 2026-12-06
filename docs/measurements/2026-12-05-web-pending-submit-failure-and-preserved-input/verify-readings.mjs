// verify-readings.mjs —— 把本轮证据里的每条断言变成可重跑的机器检查。
// 只读快照原文，不联网、不碰浏览器。exit 0 = 证据文件与 README 的说法一致。
// 注意：CHUNK「C」断言的是**已知缺陷仍然存在**（amend 后不刷新就还是旧数）；
//       哪天这个缺陷被修掉了，这条会 FAIL —— 那时 README 要跟着更新。
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = async (name) => readFile(join(HERE, name), 'utf8');

const CHUNKS = [
  {
    id: 'A1',
    name: '待答入口按钮存在（看得见）',
    file: 'snapshot-12-待答入口.txt',
    must: ['role:button[name="还有 1 个问题"]', 'text "还有 1 个问题"'],
  },
  {
    id: 'A2',
    name: '浮窗里那张卡有「提交」按钮（点得动）',
    file: 'snapshot-13-待答浮窗.txt',
    must: ['role:button[name="提交"]', 'text "提交"'],
  },
  {
    id: 'A3',
    name: '点提交后：那张卡与入口当场消失（同一页前后）',
    file: 'snapshot-14-提交后.txt',
    mustNot: ['role:button[name="提交"]', '个问题'],
  },
  {
    id: 'B1',
    name: '面板与进度条同源（同一帧两处一致）',
    file: 'snapshot-07-两处读数一致.txt',
    must: ['text "已完成 0/2"', 'text "0/5 点"', 'progressindicator "0/2 项 · 0/5 点"'],
  },
  {
    id: 'B2',
    name: '删一个里程碑（刷新后）两处一起变',
    file: 'snapshot-11-刷新后读数.txt',
    must: ['text "已完成 0/2"', 'text "0/4 点"', 'progressindicator "0/2 项 · 0/4 点"', 'text "修订 2 次"'],
  },
  {
    id: 'C1',
    name: '【已知缺陷】amend 后不刷新面板，两处仍是旧数 0/5',
    file: 'snapshot-09-amend后状态.txt',
    must: ['text "0/5 点"', 'progressindicator "0/2 项 · 0/5 点"', 'text "修订 1 次"'],
  },
  {
    id: 'D1',
    name: '答复送达模型、模型被唤醒接着干（回归）',
    file: 'snapshot-15-答复送达模型.txt',
    must: ['The user answered'],
  },
  {
    id: 'E1',
    name: '提交失败：中文原因 + 已填内容保留',
    file: 'snapshot-19-提交失败后内容保留.txt',
    must: ['text "这个问题已经不在待答清单里"', 'text "备注：这一条是留着看失败提示的"'],
  },
];

let failed = 0;
for (const c of CHUNKS) {
  const text = await read(c.file);
  const missMust = (c.must ?? []).filter((s) => !text.includes(s));
  const hitMustNot = (c.mustNot ?? []).filter((s) => text.includes(s));
  const ok = missMust.length === 0 && hitMustNot.length === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.name}   [${c.file}]`);
  for (const s of missMust) console.log(`      缺：${JSON.stringify(s)}`);
  for (const s of hitMustNot) console.log(`      不该有却有：${JSON.stringify(s)}`);
}
console.log(`\n${CHUNKS.length - failed}/${CHUNKS.length} 条断言通过（其中 C1 断言的是「缺陷仍存在」）`);
process.exit(failed === 0 ? 0 : 1);
