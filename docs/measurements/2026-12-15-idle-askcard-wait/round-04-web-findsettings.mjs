// 2026-12-15 web probe round 4: find and open the plugin settings page.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
// expand sidebar
const ib = await page.evaluate(() => { const el = document.querySelector('button[aria-label="打开侧边栏"]'); if (el) { el.setAttribute('data-rel-openbar', '1'); return true; } return false; });
console.log('openbar:', ib);
if (ib) { await page.click('[data-rel-openbar="1"]', { label: '打开侧边栏' }); await page.waitForTimeout(3000); }
const labels = await page.evaluate(() => [...document.querySelectorAll('button,[role="button"],a')].map((b) => b.getAttribute('aria-label') || (b.textContent || '').trim().slice(0, 30)).filter(Boolean));
console.log('labels sample:', JSON.stringify(labels.slice(0, 80)));
const settingsBtn = await page.evaluate(() => {
  const el = document.querySelector('button[aria-label^="打开设置"]') || [...document.querySelectorAll('button,[role="button"]')].find((b) => /设置/.test((b.getAttribute('aria-label') || '') + (b.textContent || '')));
  if (el) { el.setAttribute('data-rel-settings', '1'); return el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30); }
  return null;
});
console.log('settings btn:', settingsBtn);
if (settingsBtn) {
  await page.click('[data-rel-settings="1"]', { label: '设置' });
  await page.waitForTimeout(7000);
  const info = await page.evaluate(() => {
    const text = document.body.innerText || '';
    const j = text.indexOf('轮次控制');
    const around = j >= 0 ? text.slice(Math.max(0, j - 50), j + 700) : text.slice(0, 500);
    const selects = [...document.querySelectorAll('select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent.trim()) }));
    const idleSelect = selects.find((s) => (s.options || []).some((o) => /轮提示|拦截/.test(o))) || null;
    return { len: text.length, around, idleSelect, hasNewSentence: text.includes('第二轮会固定有一个发 ask 卡的提示。'), hasOldLabel: text.includes('第2/3轮提示'), hasNewLabel: text.includes('第3轮提示，第4轮拦截') };
  });
  console.log('=== around 轮次控制 ===\n' + info.around.slice(0, 1200));
  console.log('=== idleSelect ===', JSON.stringify(info.idleSelect));
  console.log('=== checks ===', JSON.stringify({ len: info.len, hasNewSentence: info.hasNewSentence, hasOldLabel: info.hasOldLabel, hasNewLabel: info.hasNewLabel }));
  await fs.writeFile(OUT + '/web-settings-reading.json', JSON.stringify({ info, at: new Date().toISOString() }, null, 2), 'utf8');
  try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
  try { await page.screenshot({ path: OUT + '/web-settings.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
}
