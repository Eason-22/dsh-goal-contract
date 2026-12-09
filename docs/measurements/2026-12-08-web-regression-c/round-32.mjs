// t90 round-32：找「欠账看板」（data-role=debt-board-list）在哪儿 —— 打开它并点「不追究了」。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const pages = await task.pages();
const page = pages.find((p) => p.label === 'p2') || task.page('p1');

const probe = await page.evaluate(() => {
  const boards = [...document.querySelectorAll('[data-role="debt-board-list"]')];
  const boardInfo = boards.map((b) => {
    const r = b.getBoundingClientRect();
    return { rect: [Math.round(r.width), Math.round(r.height)], vis: !!(b.offsetParent || b.getClientRects().length), rows: b.children.length, text: (b.innerText || '').replace(/\s+/g, ' ').slice(0, 200) };
  });
  // 找所有带 data-role 的元素（宿主 slot）
  const roles = [...new Set([...document.querySelectorAll('[data-role]')].map((e) => e.getAttribute('data-role')))].slice(0, 60);
  // 左侧栏里有没有「欠账」字样
  const sidebarTexts = [...document.querySelectorAll('aside,[class*="sidebar"],[class*="Sidebar"]')]
    .map((e) => (e.innerText || '').replace(/\s+/g, ' ').slice(0, 120)).filter(Boolean).slice(0, 5);
  return { boardCount: boards.length, boardInfo, roles, sidebarTexts };
});
console.log('=== 欠账看板探查 ===');
console.log(JSON.stringify(probe, null, 1).slice(0, 3000));
await save('waive-32-欠账看板.json', JSON.stringify(probe, null, 2));

// 若看板不在当前视图 ⇒ 打开左侧栏再找
const side = await page.evaluate(() => {
  const b = document.querySelector('button[aria-label="打开侧边栏"]');
  if (!b) return { found: false };
  b.setAttribute('data-t90-side', '1');
  return { found: true };
});
console.log('=== 打开左侧栏 ===', JSON.stringify(side));
if (side.found) {
  await page.click('[data-t90-side="1"]', { label: '打开侧边栏' });
  await page.waitForTimeout(4000);
  const after = await page.evaluate(() => {
    const boards = [...document.querySelectorAll('[data-role="debt-board-list"]')];
    const waivers = [...document.querySelectorAll('[aria-label="不追究这条欠账"]')].map((b) => {
      const r = b.getBoundingClientRect();
      return { rect: [Math.round(r.width), Math.round(r.height)], vis: !!(b.offsetParent || b.getClientRects().length) };
    });
    const inputs = [...document.querySelectorAll('input[placeholder*="不追究"]')].map((e) => {
      const r = e.getBoundingClientRect();
      return { ph: e.getAttribute('placeholder'), rect: [Math.round(r.width), Math.round(r.height)], vis: !!(e.offsetParent || e.getClientRects().length) };
    });
    return { boards: boards.length, waivers, inputs, hasDebtWord: /欠账/.test(document.body.innerText) };
  });
  console.log('=== 侧栏打开后 ===', JSON.stringify(after, null, 1));
  await save('waive-32-侧栏后.json', JSON.stringify(after, null, 2));
  await saveSnap(page, 'snapshot-56-欠账看板.txt');
  await page.screenshot({ path: `${OUT}/shot-58-欠账看板.png` });
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
