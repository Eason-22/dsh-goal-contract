// t90 round-20：面板「未完结事项」列里的欠账行 + **豁免（不追究）控件**（真点一次，读插件自己写的状态）。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

console.log('=== 打开目标契约面板 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
  if (el) el.setAttribute('data-t90-tab', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-tab="1"]'))) {
  await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
  await page.waitForTimeout(4000);
}

// ── 找「未完结事项」那一列，列出它里面所有按钮 ──
const col = await page.evaluate(() => {
  // 未完结事项那一列 = 含「未完结事项」文字的最小容器
  let box = null;
  for (const d of document.querySelectorAll('div,section')) {
    const t = (d.innerText || '');
    if (t.includes('未完结事项')) { if (!box || d.innerText.length < box.innerText.length) box = d; }
  }
  if (!box) return { found: false };
  const btns = [...box.querySelectorAll('button,[role="button"]')].map((b, i) => ({
    i, label: (b.getAttribute('aria-label') || '').slice(0, 70), text: (b.textContent || '').trim().slice(0, 26),
    visible: !!(b.offsetParent || b.getClientRects().length),
  }));
  return { found: true, text: (box.innerText || '').replace(/\s+/g, ' ').slice(0, 900), btns };
});
console.log('=== 未完结事项列 ===');
console.log('找到列:', col.found);
if (col.found) {
  console.log('列正文:', col.text);
  console.log('列里的按钮:', JSON.stringify(col.btns, null, 1));
}
await save('debts-20-未完结事项列.json', JSON.stringify(col, null, 2));
await saveSnap(page, 'snapshot-35-未完结事项列.txt');
await page.screenshot({ path: `${OUT}/shot-37-未完结事项列.png` });

// ── 找豁免控件（在整个页面里找，不限那一列）──
const waive = await page.evaluate(() => {
  const out = [];
  let i = 0;
  for (const b of document.querySelectorAll('button,[role="button"]')) {
    const label = (b.getAttribute('aria-label') || '');
    const text = (b.textContent || '').trim();
    if (/不追究|豁免|销掉|清掉|放弃这条/.test(label + ' ' + text)) {
      b.setAttribute('data-t90-waive', String(i));
      out.push({ i, label: label.slice(0, 70), text: text.slice(0, 26), visible: !!(b.offsetParent || b.getClientRects().length) });
    }
    i += 1;
  }
  return out;
});
console.log('=== 全页里的豁免类控件 ===', JSON.stringify(waive, null, 1));

if (waive.length) {
  const target = waive.find((w) => w.visible) || waive[0];
  console.log('=== 点豁免:', JSON.stringify(target));
  await page.click(`[data-t90-waive="${target.i}"]`, { label: '欠账不追究按钮' });
  await page.waitForTimeout(4000);
  const after = await page.evaluate(() => {
    const t = document.body.innerText;
    return {
      waived: /已豁免|不追究|豁免/.test(t),
      chunk: (() => { const i = t.indexOf('未完结事项'); return i >= 0 ? t.slice(i, i + 700) : t.slice(0, 700); })(),
    };
  });
  console.log('=== 点之后 ===\n' + after.chunk);
  console.log('出现「已豁免/不追究/豁免」:', after.waived);
  await save('debts-20-豁免之后.txt', after.chunk);
  await saveSnap(page, 'snapshot-36-豁免之后.txt');
  await page.screenshot({ path: `${OUT}/shot-38-豁免之后.png` });
} else {
  console.log('★ 没有找到豁免控件 —— 记未证（控件可能在别的视图）');
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
