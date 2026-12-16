// round 9: on plugins page, list buttons around 目标契约 card (looking for its settings entry).
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
await page.evaluate(() => { document.querySelector('button[aria-label="插件"]')?.setAttribute('data-rel-plugins', '1'); });
await page.click('[data-rel-plugins="1"]', { label: '插件' });
await page.waitForTimeout(5000);
const btns = await page.evaluate(() => {
  const out = [];
  for (const b of document.querySelectorAll('button,[role="button"],a')) {
    const t = (b.textContent || '').trim().slice(0, 20);
    const a = b.getAttribute('aria-label') || '';
    if (/目标契约|goal-contract|设置/.test(t + ' ' + a)) out.push({ t, a, tag: b.tagName });
  }
  return out;
});
console.log('buttons:', JSON.stringify(btns, null, 1));
// find card containing 目标契约 and its buttons
const card = await page.evaluate(() => {
  const all = [...document.querySelectorAll('*')].filter((e) => e.childElementCount === 0 && (e.textContent || '').trim() === '目标契约');
  if (!all.length) return null;
  let el = all[0]; let box = el;
  for (let i = 0; i < 6 && el.parentElement; i++) { el = el.parentElement; if (el.querySelector('button')) { box = el; if ((el.innerText || '').length > 40) break; } }
  box.setAttribute('data-rel-card', '1');
  return { text: (box.innerText || '').slice(0, 200), buttons: [...box.querySelectorAll('button')].map((b) => ({ txt: (b.textContent || '').trim().slice(0, 20), aria: b.getAttribute('aria-label') || '' })) };
});
console.log('card:', JSON.stringify(card));
if (card) {
  const hasGear = await page.evaluate(() => {
    const box = document.querySelector('[data-rel-card="1"]');
    const b = [...box.querySelectorAll('button')].find((x) => /设置/.test((x.textContent || '') + (x.getAttribute('aria-label') || '')));
    if (!b) return false; b.setAttribute('data-rel-gear', '1'); return true;
  });
  if (hasGear) {
    await page.click('[data-rel-gear="1"]', { label: '插件设置' });
    await page.waitForTimeout(5000);
    const info = await page.evaluate(() => {
      const text = document.body.innerText || '';
      const j = text.indexOf('空转拦截');
      const around = j >= 0 ? text.slice(Math.max(0, j - 30), j + 700) : '(not found)';
      const selects = [...document.querySelectorAll('select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent.trim()) }));
      return { len: text.length, around, selects, hasNewSentence: text.includes('第二轮会固定有一个发 ask 卡的提示。') };
    });
    console.log('after gear: len', info.len, '| hasNewSentence', info.hasNewSentence);
    console.log(info.around.slice(0, 1200));
    await fs.writeFile(OUT + '/web-settings-reading.json', JSON.stringify({ info, at: new Date().toISOString() }, null, 2), 'utf8');
  }
}
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
