// 2026-12-15 release check (web end) round 3: open the 目标契约 plugin settings page and verify the new copy.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
// Step 1: open plugins page
await page.evaluate(() => { const el = document.querySelector('button[aria-label="插件"]'); if (el) el.setAttribute('data-rel-plugins', '1'); });
await page.click('[data-rel-plugins="1"]', { label: '插件' });
await page.waitForTimeout(5000);
// Step 2: find the 目标契约 plugin entry and mark it
const marked = await page.evaluate(() => {
  const all = [...document.querySelectorAll('*')].filter((e) => (e.childElementCount === 0) && (e.textContent || '').trim() === '目标契约');
  if (all.length === 0) return false;
  let el = all[0];
  let clickable = el.closest('button,[role="button"],a') || el;
  clickable.setAttribute('data-rel-goalcard', '1');
  return { tag: clickable.tagName, cls: String(clickable.className).slice(0, 60) };
});
console.log('marked 目标契约:', JSON.stringify(marked));
if (marked) {
  await page.click('[data-rel-goalcard="1"]', { label: '目标契约插件' });
  await page.waitForTimeout(6000);
}
const info = await page.evaluate(() => {
  const text = document.body.innerText || '';
  const j = text.indexOf('空转拦截');
  const around = j >= 0 ? text.slice(j - 30, j + 420) : '(空转拦截 not found)';
  const selects = [...document.querySelectorAll('select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent.trim()) }));
  const idleSelect = selects.find((s) => (s.options || []).some((o) => /轮提示|拦截/.test(o))) || null;
  return { len: text.length, around, idleSelect, hasNewSentence: text.includes('第二轮会固定有一个发 ask 卡的提示。'), hasOldLabel: text.includes('第2/3轮提示'), hasNewLabel: text.includes('第3轮提示，第4轮拦截') };
});
console.log('=== around 空转拦截 ===\n' + info.around);
console.log('=== idle select ===', JSON.stringify(info.idleSelect));
console.log('=== checks ===', JSON.stringify({ len: info.len, hasNewSentence: info.hasNewSentence, hasOldLabel: info.hasOldLabel, hasNewLabel: info.hasNewLabel }));
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
try { await page.screenshot({ path: OUT + '/web-settings.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
await fs.writeFile(OUT + '/web-settings-reading.json', JSON.stringify({ info, at: new Date().toISOString() }, null, 2), 'utf8');
