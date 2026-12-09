// t90 round-26：新开一个页面（干净 DOM）→ 新建独立会话 → 先确认 composer 尺寸正常 → declare（标记 t90V6-L）。
import { OUT, URL, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = await task.newPage();
console.log('=== 新页面 label =', page.label);

await page.goto(URL);
await page.waitForTimeout(12000);
console.log('url =', await page.url());
console.log('title =', await page.title());

const st = await page.evaluate(() => {
  const tb = [...document.querySelectorAll('[role="textbox"]')].find((e) => (e.getAttribute('aria-label') || '').startsWith('发消息'));
  const r = tb ? tb.getBoundingClientRect() : null;
  const d = document.querySelector('.gb-dock-row-v2');
  const dr = d ? d.getBoundingClientRect() : null;
  return {
    composer: tb ? { rect: [Math.round(r.width), Math.round(r.height)], vis: !!(tb.offsetParent || tb.getClientRects().length) } : '(没有 composer)',
    dock: d ? [Math.round(dr.width), Math.round(dr.height)] : '(没有 dock 行)',
    innerWidth: innerWidth, innerHeight: innerHeight,
    tabs: [...document.querySelectorAll('[role="tab"]')].map((e) => (e.textContent || '').trim()),
    err: (() => { const t = document.body.innerText; return /cannot get required service|authentication required/.test(t); })(),
  };
});
console.log('=== 新页面状态 ===', JSON.stringify(st, null, 1));
await saveSnap(page, 'snapshot-45-新页面.txt');
await page.screenshot({ path: `${OUT}/shot-47-新页面.png` });

// ── 新建会话 ──
const made = await page.evaluate(() => {
  const b = document.querySelector('button[aria-label="新建会话"]');
  if (!b) return false;
  b.setAttribute('data-t90-new', '1');
  return true;
});
console.log('找到「新建会话」:', made);
if (made) {
  await page.click('[data-t90-new="1"]', { label: '新建会话按钮' });
  await page.waitForTimeout(7000);
}
const st2 = await page.evaluate(() => {
  const tb = [...document.querySelectorAll('[role="textbox"]')].find((e) => (e.getAttribute('aria-label') || '').startsWith('发消息'));
  const r = tb ? tb.getBoundingClientRect() : null;
  return { composer: tb ? { rect: [Math.round(r.width), Math.round(r.height)], vis: !!(tb.offsetParent || tb.getClientRects().length) } : '(没有)' };
});
console.log('新会话后 composer:', JSON.stringify(st2));
await saveSnap(page, 'snapshot-46-新页面新会话.txt');
await page.screenshot({ path: `${OUT}/shot-48-新页面新会话.png` });
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
