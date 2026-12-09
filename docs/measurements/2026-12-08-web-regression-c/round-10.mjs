// t90 round-10：检测器切回老判定 + 原生目标同步开关 + 铃铛（提问）抽屉 + 欠账豁免控件。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

async function openSettings() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="打开设置"]');
    if (el) el.setAttribute('data-t90-settings', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-settings="1"]')))) return false;
  await page.click('[data-t90-settings="1"]', { label: '设置按钮' });
  await page.waitForTimeout(7000);
  return true;
}

async function backToPanel() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="返回目标面板"]');
    if (el) el.setAttribute('data-t90-back', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-back="1"]')))) return false;
  await page.click('[data-t90-back="1"]', { label: '返回目标面板' });
  await page.waitForTimeout(3000);
  return true;
}

console.log('=== A. 设置页 → 检测器卡 ===', await openSettings());
const cardBefore = await page.evaluate(() => {
  const t = document.body.innerText;
  const idx = t.indexOf('检测器');
  return idx >= 0 ? t.slice(Math.max(0, idx - 120), idx + 700) : '(页面正文里没有「检测器」)';
});
console.log('=== 检测器卡（切之前）===\n' + cardBefore);
await page.screenshot({ path: `${OUT}/shot-15-检测器卡-切之前.png` });

const clicked = await page.evaluate(() => {
  let card = null;
  for (const d of document.querySelectorAll('div,section')) {
    const t = d.innerText || '';
    if (t.includes('新判定') && t.includes('老判定')) { if (!card || d.innerText.length < card.innerText.length) card = d; }
  }
  if (!card) return { ok: false, why: '找不到检测器卡' };
  const btns = [...card.querySelectorAll('button,[role="button"]')];
  const target = btns.find((b) => /切换|切到|老判定|关闭|改成/.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')));
  if (!target) {
    return { ok: false, why: '卡里没有切换按钮', buttons: btns.map((b) => ({ t: (b.textContent || '').trim().slice(0, 30), a: (b.getAttribute('aria-label') || '').slice(0, 60) })) };
  }
  target.setAttribute('data-t90-switch', '1');
  return { ok: true, text: (target.textContent || '').trim().slice(0, 40), aria: (target.getAttribute('aria-label') || '').slice(0, 80) };
});
console.log('=== 找切换按钮 ===', JSON.stringify(clicked));
if (clicked.ok) {
  await page.click('[data-t90-switch="1"]', { label: '检测器切换按钮' });
  await page.waitForTimeout(4000);
  const cardAfter = await page.evaluate(() => {
    const t = document.body.innerText;
    const idx = t.indexOf('检测器');
    return idx >= 0 ? t.slice(Math.max(0, idx - 120), idx + 700) : '(页面正文里没有「检测器」)';
  });
  console.log('=== 检测器卡（切之后）===\n' + cardAfter);
  await save('sentinel-10-切换前后.txt', `=== 切之前 ===\n${cardBefore}\n\n=== 切之后 ===\n${cardAfter}\n`);
  await saveSnap(page, 'snapshot-15-检测器切老判定.txt');
  await page.screenshot({ path: `${OUT}/shot-16-检测器切老判定.png` });
}
console.log('=== 切完错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));

console.log('=== B. 回面板 ===', await backToPanel());
const syncBefore = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').includes('同步'));
  if (!b) return { found: false };
  b.setAttribute('data-t90-sync', '1');
  return { found: true, label: (b.getAttribute('aria-label') || '').slice(0, 120) };
});
console.log('=== 同步按钮（点之前）===' , JSON.stringify(syncBefore));
if (syncBefore.found) {
  await page.click('[data-t90-sync="1"]', { label: '开启原生目标同步' });
  await page.waitForTimeout(4000);
  const dock = await page.evaluate(() => {
    const d = document.querySelector('.gb-dock-row-v2');
    return d ? d.innerText.replace(/\s+/g, ' ').slice(0, 300) : '(找不到 dock 行)';
  });
  console.log('=== dock 行（点之后）===', dock);
  await saveSnap(page, 'snapshot-16-原生同步之后.txt');
  await page.screenshot({ path: `${OUT}/shot-17-原生同步之后.png` });
}

console.log('=== C. 提问抽屉 ===');
const bell = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('待答问题'));
  if (!b) return { found: false };
  b.setAttribute('data-t90-bell', '1');
  return { found: true, label: (b.getAttribute('aria-label') || '').slice(0, 80) };
});
console.log('=== 提问按钮 ===', JSON.stringify(bell));
if (bell.found) {
  await page.click('[data-t90-bell="1"]', { label: '提问铃铛' });
  await page.waitForTimeout(3000);
  const drawer = await page.evaluate(() => {
    const t = document.body.innerText;
    const i = Math.max(t.indexOf('待答问题'), 0);
    return t.slice(i, i + 600);
  });
  console.log('=== 抽屉内容 ===\n' + drawer);
  await saveSnap(page, 'snapshot-17-提问抽屉.txt');
  await page.screenshot({ path: `${OUT}/shot-18-提问抽屉.png` });
}

console.log('=== D. 欠账 / 豁免控件 ===');
const debts = await page.evaluate(() => {
  const t = document.body.innerText;
  const words = ['欠账', '不追究', '豁免', '待定', '未完结事项'];
  const found = {};
  for (const w of words) found[w] = t.includes(w);
  const btns = [...document.querySelectorAll('button,[role="button"]')]
    .map((b) => ({ label: (b.getAttribute('aria-label') || '').slice(0, 70), text: (b.textContent || '').trim().slice(0, 30) }))
    .filter((b) => /欠账|追究|豁免|待定|销掉|清掉|新增/.test(b.label + b.text));
  return { found, btns };
});
console.log(JSON.stringify(debts, null, 1));
await save('debts-10-欠账控件.json', JSON.stringify(debts, null, 2));
const snapD = await saveSnap(page, 'snapshot-18-欠账控件.txt');
await page.screenshot({ path: `${OUT}/shot-19-欠账控件.png` });
console.log('=== 全页错误条 ===', JSON.stringify(scanErrors(snapD)));
