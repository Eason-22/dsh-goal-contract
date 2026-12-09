// t90 round-08：设置页深挖（检测器卡在不在 / 三张卡读）+ 面板结构（三列 / 顶部通栏）。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

// ── 设置页：先关掉可能开着的面板，重开并等久一点（等异步读模式）──
console.log('=== 设置页（等 8s，等异步读模式）===');
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label^="打开设置"]')
    || document.querySelector('button[aria-label^="返回目标面板"]');
  if (el) el.setAttribute('data-t90-settings', '1');
});
await page.click('[data-t90-settings="1"]', { label: '设置按钮' });
await page.waitForTimeout(8000);

const info = await page.evaluate(() => {
  const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"]')]
    .map((e) => ({ tag: e.tagName, text: (e.textContent || '').trim().slice(0, 40) }))
    .filter((x) => x.text);
  let root = null;
  for (const d of document.querySelectorAll('div,section,main')) {
    const t = d.innerText || '';
    if (t.includes('二审') && t.includes('抽取模型') && t.includes('轮次控制')) {
      if (!root || d.innerText.length < root.innerText.length) root = d;
    }
  }
  const btns = root ? [...root.querySelectorAll('button,[role="button"]')]
    .map((b) => ({ label: (b.getAttribute('aria-label') || '').slice(0, 80), text: (b.textContent || '').trim().slice(0, 30) })) : [];
  return {
    heads,
    settingsText: root ? root.innerText.slice(0, 5000) : '(设置根节点没找到)',
    buttons: btns,
    sentinelHits: (document.body.innerText.match(/新判定|老判定|检测器/g) || []),
  };
});
console.log('=== headings ===', JSON.stringify(info.heads, null, 1));
console.log('=== 设置页正文 ===');
console.log(info.settingsText);
console.log('=== 设置页按钮 ===', JSON.stringify(info.buttons, null, 1));
console.log('=== 「新判定/老判定/检测器」在页面里的出现次数 ===', JSON.stringify(info.sentinelHits));
await save('settings-08-设置页正文.txt', info.settingsText);
await save('settings-08-设置页按钮.json', JSON.stringify(info.buttons, null, 2));

const snapSet2 = await saveSnap(page, 'snapshot-11-设置页-深读.txt');
await page.screenshot({ path: `${OUT}/shot-11-设置页-深读.png` });
console.log('=== 设置页错误条 ===', JSON.stringify(scanErrors(snapSet2)));

// ── 面板：返回目标面板 → 看三列 / 顶部通栏 ──
console.log('=== 回目标面板 ===');
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label^="返回目标面板"]');
  if (el) el.setAttribute('data-t90-back', '1');
});
const hasBack = await page.evaluate(() => !!document.querySelector('[data-t90-back="1"]'));
if (hasBack) {
  await page.click('[data-t90-back="1"]', { label: '返回目标面板' });
  await page.waitForTimeout(3000);
}
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
  if (el) el.setAttribute('data-t90-tab', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-tab="1"]'))) {
  await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
  await page.waitForTimeout(4000);
}
const panel = await page.evaluate(() => {
  const body = document.body.innerText;
  const cols = [...document.querySelectorAll('*')].filter((e) => {
    const cs = getComputedStyle(e);
    return cs.display === 'grid' && (cs.gridTemplateColumns || '').split(' ').length >= 3;
  }).map((e) => ({
    cls: (typeof e.className === 'string' ? e.className : '').slice(0, 70),
    cols: getComputedStyle(e).gridTemplateColumns,
    text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 160),
  })).slice(0, 8);
  return {
    cols,
    bodyHas: {
      接下来做什么: body.includes('接下来做什么'),
      未完结事项: body.includes('未完结事项'),
      顶部通栏: body.includes('目标契约'),
      偏差单: body.includes('偏差单'),
      欠账: body.includes('欠账'),
      豁免: body.includes('豁免') || body.includes('不追究'),
      同步: body.includes('同步'),
    },
    bodySlice: body.slice(0, 2500),
  };
});
console.log('=== 面板：三列网格 ===', JSON.stringify(panel.cols, null, 1));
console.log('=== 面板：关键块是否存在 ===', JSON.stringify(panel.bodyHas, null, 1));
await save('panel-09-面板正文.txt', panel.bodySlice);
const snapPanel2 = await saveSnap(page, 'snapshot-12-面板-深读.txt');
await page.screenshot({ path: `${OUT}/shot-12-面板-深读.png` });
console.log('=== 面板错误条 ===', JSON.stringify(scanErrors(snapPanel2)));
