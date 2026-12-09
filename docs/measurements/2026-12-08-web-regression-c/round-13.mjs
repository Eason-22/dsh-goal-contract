// t90 round-13：侧栏里的欠账清单 + 「不追究/豁免」控件（真点一次，读插件自己写的状态）。
import { OUT, SPACE, saveSnap, save, hits, scanErrors, DUMP_TEXT, TAG_BTN } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

console.log('=== 打开侧边栏 ===');
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label="打开侧边栏"]');
  if (el) el.setAttribute('data-t90-side', '1');
});
const has = await page.evaluate(() => !!document.querySelector('[data-t90-side="1"]'));
if (!has) { console.log('★ 没有「打开侧边栏」按钮 —— 记未证'); }
else {
  await page.click('[data-t90-side="1"]', { label: '打开侧边栏' });
  await page.waitForTimeout(4000);
}

const side = await page.evaluate(() => {
  const t = document.body.innerText;
  const words = ['欠账', '不追究', '豁免', '销掉', '清掉', '新增', '待定', '未完结事项'];
  const found = {};
  for (const w of words) found[w] = t.includes(w);
  // 侧栏里所有看起来像「欠账区」的容器
  const boxes = [...document.querySelectorAll('div,section')]
    .filter((d) => /欠账|不追究|豁免/.test(d.innerText || ''))
    .map((d) => ({ cls: (typeof d.className === 'string' ? d.className : '').slice(0, 60), text: (d.innerText || '').replace(/\s+/g, ' ').slice(0, 260) }))
    .sort((a, b) => a.text.length - b.text.length)
    .slice(0, 6);
  return { found, boxes, text: t.slice(0, 3000) };
});
console.log('=== 侧栏关键词命中 ===', JSON.stringify(side.found, null, 1));
console.log('=== 疑似欠账区容器 ===');
for (const b of side.boxes) console.log(`  [${b.cls}] ${b.text}`);
await save('sidebar-13-侧栏正文.txt', side.text);
await saveSnap(page, 'snapshot-26-侧栏.txt');
await page.screenshot({ path: `${OUT}/shot-27-侧栏.png` });

console.log('=== 侧栏里可点的「欠账/不追究/豁免」按钮 ===');
const btns = await page.evaluate(TAG_BTN, '欠账|不追究|豁免|销掉|清掉|新增');
console.log(JSON.stringify(btns, null, 1));
await save('sidebar-13-按钮.json', JSON.stringify(btns, null, 2));

if (btns.length) {
  // 点第一个像「不追究/豁免」的（豁免不可撤销的点一次）
  const waive = btns.find((b) => /不追究|豁免/.test(b.label + b.text));
  if (waive) {
    console.log('=== 点「不追究/豁免」===');
    await page.click(`[data-t90-btn="${waive.i}"]`, { label: '欠账不追究按钮' });
    await page.waitForTimeout(3500);
    const after = await page.evaluate(() => document.body.innerText);
    const i = after.indexOf('豁免');
    console.log('=== 点之后的正文（豁免附近）===\n' + (i >= 0 ? after.slice(Math.max(0, i - 300), i + 500) : after.slice(0, 600)));
    await save('sidebar-13-豁免之后.txt', after);
    await saveSnap(page, 'snapshot-27-豁免之后.txt');
    await page.screenshot({ path: `${OUT}/shot-28-豁免之后.png` });
  } else {
    console.log('★ 有欠账相关按钮，但没有「不追究/豁免」');
  }
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
