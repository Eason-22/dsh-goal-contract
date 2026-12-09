// t90 round-07：面板（目标契约页签）+ 设置页（读）+ 输入行 dock —— 只读，不改任何设置。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

// 先把这一轮对话里所有「代码块」文本抠出来（= 插件工具返回的原文）
const blocks = await page.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('pre, code, [class*="code"], [data-role="code-block"]')) {
    const t = (el.innerText || '').trim();
    if (t.length > 20) out.push(t.slice(0, 3000));
  }
  return out;
});
await save('blocks-07-工具返回原文.json', JSON.stringify(blocks, null, 2));
console.log('=== 页面里的代码块数量 ===', blocks.length);
blocks.forEach((b, i) => console.log(`--- block ${i} ---\n${b.slice(0, 400)}\n`));

// ── ① 目标契约页签（面板三列 + 顶部通栏）──
console.log('=== 打开「目标契约」页签 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
  if (el) el.setAttribute('data-t90-tab', '1');
});
await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
await page.waitForTimeout(3500);
const snapPanel = await saveSnap(page, 'snapshot-09-面板.txt');
await page.screenshot({ path: `${OUT}/shot-09-面板.png` });
console.log('--- 面板命中 ---');
for (const kw of ['目标契约', '接下来做什么', '未完结事项', '进度', '同步', '铃铛', '提问', '检测器', '偏差单']) {
  const h = hits(snapPanel, kw, 5);
  if (h.length) { console.log(`  [${kw}] x${h.length}`); for (const x of h) console.log(`    L${x.n}: ${x.l.slice(0, 160)}`); }
}
console.log('=== 面板错误条 ===', JSON.stringify(scanErrors(snapPanel)));

// ── ② 设置页（读）──
console.log('=== 打开设置 ===');
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label^="打开设置"]');
  if (el) el.setAttribute('data-t90-settings', '1');
});
await page.click('[data-t90-settings="1"]', { label: '设置按钮' });
await page.waitForTimeout(3000);
const snapSet = await saveSnap(page, 'snapshot-10-设置页.txt');
await page.screenshot({ path: `${OUT}/shot-10-设置页.png` });
console.log('--- 设置页命中 ---');
for (const kw of ['二审', '抽取模型', '轮次', '检测器', '新判定', '老判定', '空转', '同步', '设置']) {
  const h = hits(snapSet, kw, 6);
  if (h.length) { console.log(`  [${kw}] x${h.length}`); for (const x of h) console.log(`    L${x.n}: ${x.l.slice(0, 170)}`); }
}
console.log('=== 设置页错误条 ===', JSON.stringify(scanErrors(snapSet)));
