// t90 round-03：新会话后的当前状态（找出输入框 / 看有没有首次引导卡 / 记录面板快照）。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

console.log('=== url ===', await page.url());
const snap = await saveSnap(page, 'snapshot-05-新会话后.txt');
await page.screenshot({ path: `${OUT}/shot-05-新会话后.png` });

console.log('=== snapshot 前 70 行 ===');
console.log(snap.split('\n').slice(0, 70).join('\n'));

console.log('=== 引导卡关键词（首次引导 / 引导 / 开始使用）===');
for (const kw of ['引导', '第一次', '首次', '开始使用', '快速上手']) {
  for (const h of hits(snap, kw, 6)) console.log(`  [${kw}] L${h.n}: ${h.l.slice(0, 200)}`);
}

console.log('=== 所有 role=textbox / textarea / contenteditable ===');
const tb = await page.evaluate(() => {
  const list = [];
  for (const el of document.querySelectorAll('[role="textbox"],textarea,[contenteditable="true"],input')) {
    list.push({
      tag: el.tagName,
      role: el.getAttribute('role') || '',
      aria: (el.getAttribute('aria-label') || '').slice(0, 80),
      ph: el.getAttribute('placeholder') || '',
      type: el.getAttribute('type') || '',
      visible: !!(el.offsetParent || el.getClientRects().length),
    });
  }
  return list;
});
console.log(JSON.stringify(tb, null, 1));

console.log('=== 所有带 aria-label 的 button ===');
const bs = await page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .map((e) => ({
    label: (e.getAttribute('aria-label') || '').slice(0, 90),
    text: (e.textContent || '').trim().slice(0, 40),
    visible: !!(e.offsetParent || e.getClientRects().length),
  })).filter((x) => x.visible));
console.log(JSON.stringify(bs, null, 1));

await save('els-05-新会话后.json', JSON.stringify({ tb, bs }, null, 2));
console.log('=== 错误条扫描 ===', JSON.stringify(scanErrors(snap)));
