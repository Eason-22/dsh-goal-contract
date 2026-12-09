// t90 round-30：把档位**切回新判定**并读盘确认复原（先走设置页 UI；UI 找不到就退回插件自己的 POST 路由）+ 读审计行取证 mode=legacy。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const pages = await task.pages();
const page = pages.find((p) => p.label === 'p2') || task.page('p1');

const readMode = () => page.evaluate(async () => {
  try {
    const r = await fetch('api/dsh-goal-contract/sentinel');
    if (!r || r.ok !== true) return { ok: false, status: r ? r.status : 'no-response' };
    return { ok: true, body: await r.json() };
  } catch (e) { return { ok: false, error: String(e) }; }
});

console.log('=== ① 当前档位 ===');
console.log(JSON.stringify(await readMode()));

console.log('=== ② 找设置入口（多种口径）===');
const found = await page.evaluate(() => {
  const out = [];
  let i = 0;
  for (const b of document.querySelectorAll('button,[role="button"]')) {
    const l = (b.getAttribute('aria-label') || '');
    const t = (b.textContent || '').trim();
    if (/设置/.test(l + ' ' + t)) {
      const r = b.getBoundingClientRect();
      out.push({ i, l: l.slice(0, 60), t: t.slice(0, 20), rect: [Math.round(r.width), Math.round(r.height)],
        vis: !!(b.offsetParent || b.getClientRects().length) });
    }
    i += 1;
  }
  return out;
});
console.log(JSON.stringify(found, null, 1));

const opener = found.find((f) => /打开设置/.test(f.l)) || found.find((f) => f.vis && f.rect[0] > 0);
if (opener) {
  await page.evaluate((idx) => {
    const b = [...document.querySelectorAll('button,[role="button"]')].filter((x) => /设置/.test((x.getAttribute('aria-label') || '') + ' ' + (x.textContent || '')))[idx];
    if (b) b.setAttribute('data-t90-set2', '1');
  }, opener.i);
  if (await page.evaluate(() => !!document.querySelector('[data-t90-set2="1"]'))) {
    await page.click('[data-t90-set2="1"]', { label: '设置按钮' });
    await page.waitForTimeout(6000);
  }
}

const clicked = await page.evaluate(() => {
  let card = null;
  for (const d of document.querySelectorAll('div,section')) {
    const t = d.innerText || '';
    if (t.includes('新判定') && t.includes('老判定')) { if (!card || d.innerText.length < card.innerText.length) card = d; }
  }
  if (!card) return { ok: false, why: '找不到检测器卡（设置页没打开？）' };
  const b = [...card.querySelectorAll('button,[role="button"]')].find((x) => (x.textContent || '').includes('切到新判定'));
  if (!b) return { ok: false, why: '卡里没有「切到新判定」按钮' };
  b.setAttribute('data-t90-mode2', '1');
  return { ok: true, text: (b.textContent || '').trim().slice(0, 30) };
});
console.log('=== ③ 点「切到新判定」:', JSON.stringify(clicked));

if (!clicked.ok) {
  console.log('=== ③b UI 走不通 ⇒ 退回插件自己的 POST 路由（与设置页按钮同一条路）===');
  const post = await page.evaluate(async () => {
    try {
      const r = await fetch('api/dsh-goal-contract/sentinel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'active', sessionId: 't90-restore' }),
      });
      const txt = await r.text();
      return { status: r.status, body: txt.slice(0, 300) };
    } catch (e) { return { error: String(e) }; }
  });
  console.log('POST 结果:', JSON.stringify(post));
  await page.waitForTimeout(3000);
}

console.log('=== ④ 复原后档位（插件 GET 路由读）===');
const m2 = await readMode();
console.log(JSON.stringify(m2, null, 1));
await saveSnap(page, 'snapshot-54-复原后.txt');
await page.screenshot({ path: `${OUT}/shot-56-复原后.png` });
await save('legacy-30-复原读数.json', JSON.stringify(m2, null, 2));
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
