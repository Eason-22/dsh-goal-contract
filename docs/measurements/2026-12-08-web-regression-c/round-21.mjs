// t90 round-21：原生目标同步 —— dock 行那个按钮渲染尺寸是 0（面板/侧栏把 dock 挤没了）⇒ 先收侧栏、再试真点；
// 兜底用 DOM click（同一个插件按钮、同一个 handler），并用**插件自己写的 native-sync.json** 判定是否真生效。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

console.log('=== 视口与 dock 行尺寸 ===');
console.log(JSON.stringify(await page.evaluate(() => {
  const d = document.querySelector('.gb-dock-row-v2');
  const r = d ? d.getBoundingClientRect() : null;
  return {
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    dock: d ? { w: Math.round(r.width), h: Math.round(r.height), text: (d.innerText || '').replace(/\s+/g, ' ').slice(0, 120) } : '(没有 dock 行)',
  };
}), null, 1));

// ── 收侧栏 ──
console.log('=== 收侧栏 ===');
const closed = await page.evaluate(() => {
  const b = document.querySelector('button[aria-label="收起侧边栏"],button[aria-label="关闭侧边栏"]');
  if (!b) return false;
  b.setAttribute('data-t90-close', '1');
  return true;
});
console.log('找到收起按钮:', closed);
if (closed) {
  await page.click('[data-t90-close="1"]', { label: '收起侧边栏' });
  await page.waitForTimeout(3000);
}
console.log('收侧栏后 dock 尺寸:', JSON.stringify(await page.evaluate(() => {
  const d = document.querySelector('.gb-dock-row-v2');
  if (!d) return '(没有 dock 行)';
  const r = d.getBoundingClientRect();
  const b = [...d.querySelectorAll('button,[role="button"]')].find((x) => (x.getAttribute('aria-label') || '').includes('同步'));
  const br = b ? b.getBoundingClientRect() : null;
  return { dock: [Math.round(r.width), Math.round(r.height)], syncBtn: b ? { label: (b.getAttribute('aria-label') || '').slice(0, 90), rect: [Math.round(br.width), Math.round(br.height)] } : '(没有同步按钮)' };
}), null, 1));

// ── 点同步 ──
const clicked = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button,[role="button"]')].find((x) => (x.getAttribute('aria-label') || '').includes('同步'));
  if (!b) return { ok: false, why: '没有同步按钮' };
  const r = b.getBoundingClientRect();
  b.setAttribute('data-t90-sync', '1');
  return { ok: true, label: (b.getAttribute('aria-label') || '').slice(0, 130), rect: [Math.round(r.width), Math.round(r.height)] };
});
console.log('同步按钮:', JSON.stringify(clicked, null, 1));

if (clicked.ok && clicked.rect[0] > 0) {
  console.log('=== 真点（有尺寸）===');
  await page.click('[data-t90-sync="1"]', { label: '开启原生目标同步' });
} else if (clicked.ok) {
  console.log('=== 尺寸为 0 ⇒ 改用 DOM click（同一个插件按钮、同一 handler）===');
  await page.evaluate(() => document.querySelector('[data-t90-sync="1"]').click());
}
await page.waitForTimeout(5000);

const after = await page.evaluate(() => {
  const d = document.querySelector('.gb-dock-row-v2');
  const t = document.body.innerText;
  return {
    dock: d ? d.innerText.replace(/\s+/g, ' ').slice(0, 160) : '(没有 dock 行)',
    hits: (t.match(/已同步[^\n]{0,30}|已创建目标[^\n]{0,45}/g) || []).slice(0, 4),
  };
});
console.log('=== 点之后 ===', JSON.stringify(after, null, 1));
await saveSnap(page, 'snapshot-37-原生同步.txt');
await page.screenshot({ path: `${OUT}/shot-39-原生同步.png` });
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
