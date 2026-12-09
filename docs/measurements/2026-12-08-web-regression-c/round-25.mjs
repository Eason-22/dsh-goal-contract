// t90 round-25：把底部 dock 展开（找「展开底部面板」/「折叠底部面板」按钮），让 composer 恢复尺寸。
import { OUT, SPACE, saveSnap, save } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

const find = async () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .map((b) => ({
    l: (b.getAttribute('aria-label') || '').slice(0, 60),
    vis: !!(b.offsetParent || b.getClientRects().length),
    rect: (() => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })(),
  }))
  .filter((x) => /底部面板|展开|折叠|composer|输入/i.test(x.l)));

console.log('=== 底部面板相关按钮 ===');
const btns = await find();
console.log(JSON.stringify(btns, null, 1));

const expand = btns.find((b) => /展开/.test(b.l));
if (expand) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button,[role="button"]')].find((x) => (x.getAttribute('aria-label') || '').includes('展开底部面板'));
    if (b) b.setAttribute('data-t90-expand', '1');
  });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-expand="1"]'))) {
    await page.click('[data-t90-expand="1"]', { label: '展开底部面板' });
    await page.waitForTimeout(3000);
    console.log('点了「展开底部面板」');
  }
} else {
  console.log('★ 没有「展开底部面板」按钮 —— 换一个办法：把 dock 行改成可见（去掉隐藏样式）');
  await page.evaluate(() => {
    const d = document.querySelector('.gb-dock-row-v2');
    if (!d) return;
    let p = d;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.height === '0px' || cs.visibility === 'hidden') {
        p.style.display = 'block';
        p.style.height = 'auto';
        p.style.visibility = 'visible';
        p.style.overflow = 'visible';
      }
      p = p.parentElement;
    }
  });
  await page.waitForTimeout(1500);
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
console.log('=== 处理后 ===', JSON.stringify(after, null, 1));
await saveSnap(page, 'snapshot-44-展开后.txt');
await page.screenshot({ path: `${OUT}/shot-46-展开后.png` });
