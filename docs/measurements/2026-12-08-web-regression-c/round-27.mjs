// t90 round-27：右侧边栏（会话区）被收起了 ⇒ composer 不渲染。把它打开，再量 composer。
import { OUT, URL, SPACE, saveSnap, save } from './lib.mjs';

const task = await taskSpace(SPACE);
const pages = await task.pages();
const page = pages.find((p) => p.label === 'p2') || task.page('p1');
console.log('=== 用页面', page.label);

const before = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button,[role="button"]')]
    .map((b) => ({ l: (b.getAttribute('aria-label') || '').slice(0, 40), vis: !!(b.offsetParent || b.getClientRects().length),
      rect: (() => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })() }))
    .filter((x) => /右侧边栏/.test(x.l));
  return btns;
});
console.log('=== 右侧边栏相关按钮 ===', JSON.stringify(before, null, 1));

const opener = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button,[role="button"]')]
    .find((x) => /打开右侧边栏|展开右侧边栏/.test(x.getAttribute('aria-label') || ''));
  if (!b) return null;
  b.setAttribute('data-t90-openright', '1');
  return (b.getAttribute('aria-label') || '').slice(0, 40);
});
console.log('找到打开按钮:', opener);
if (opener) {
  await page.click('[data-t90-openright="1"]', { label: '打开右侧边栏' });
  await page.waitForTimeout(4000);
}

const after = await page.evaluate(() => {
  const tb = [...document.querySelectorAll('[role="textbox"]')].find((e) => (e.getAttribute('aria-label') || '').startsWith('发消息'));
  const r = tb ? tb.getBoundingClientRect() : null;
  const d = document.querySelector('.gb-dock-row-v2');
  const dr = d ? d.getBoundingClientRect() : null;
  return {
    composer: tb ? { rect: [Math.round(r.width), Math.round(r.height)], vis: !!(tb.offsetParent || tb.getClientRects().length) } : '(没有 composer)',
    dock: d ? [Math.round(dr.width), Math.round(dr.height)] : '(没有 dock 行)',
  };
});
console.log('=== 打开后 ===', JSON.stringify(after, null, 1));
await saveSnap(page, 'snapshot-47-右侧边栏打开后.txt');
await page.screenshot({ path: `${OUT}/shot-49-右侧边栏打开后.png` });
