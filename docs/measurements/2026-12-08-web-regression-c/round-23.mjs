// t90 round-23：诊断当前页面状态（为什么 composer 是 0 尺寸）：有没有模态/遮罩、当前在哪个页签、可见的输入框。
import { OUT, SPACE, saveSnap, save } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

const diag = await page.evaluate(() => {
  const tboxes = [...document.querySelectorAll('[role="textbox"],textarea,input')].map((e) => {
    const r = e.getBoundingClientRect();
    return {
      tag: e.tagName, role: e.getAttribute('role') || '', type: e.getAttribute('type') || '',
      aria: (e.getAttribute('aria-label') || '').slice(0, 60),
      rect: [Math.round(r.width), Math.round(r.height)],
      visible: !!(e.offsetParent || e.getClientRects().length),
    };
  });
  const modals = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog')].map((e) => ({
    text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
    rect: (() => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })(),
  }));
  const overlays = [...document.querySelectorAll('body > div')].map((e) => {
    const cs = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return { pos: cs.position, z: cs.zIndex, rect: [Math.round(r.width), Math.round(r.height)], text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 80) };
  }).filter((o) => o.pos === 'fixed' || Number(o.z) > 100);
  const tabs = [...document.querySelectorAll('[role="tab"]')].map((e) => ({
    text: (e.textContent || '').trim(), selected: e.getAttribute('aria-selected'),
    vis: !!(e.offsetParent || e.getClientRects().length),
  }));
  const approval = /等待审批/.test(document.body.innerText);
  const approvalBtns = [...document.querySelectorAll('button,[role="button"]')]
    .map((b) => ({ l: (b.getAttribute('aria-label') || '').slice(0, 40), t: (b.textContent || '').trim().slice(0, 14),
      vis: !!(b.offsetParent || b.getClientRects().length) }))
    .filter((b) => /拒绝|允许|批准|忽略/.test(b.l + b.t));
  return { url: location.href, innerWidth: innerWidth, innerHeight: innerHeight, tboxes, modals, overlays, tabs, approval, approvalBtns };
});
console.log(JSON.stringify(diag, null, 1));
await save('diag-23-页面状态.json', JSON.stringify(diag, null, 2));
await saveSnap(page, 'snapshot-41-页面状态.txt');
await page.screenshot({ path: `${OUT}/shot-43-页面状态.png` });
