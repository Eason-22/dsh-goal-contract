// 2026-12-15 web probe round 6: open settings via account menu and verify 空转拦截 copy.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
const mark = (sel) => page.evaluate((s) => { const el = document.querySelector(s); if (el) { el.setAttribute('data-rel-x', '1'); return true; } return false; }, sel);
console.log('menu:', await mark('button[aria-label="账号菜单"]'));
await page.click('[data-rel-x="1"]', { label: '账号菜单' });
await page.waitForTimeout(2000);
const item = await page.evaluate(() => {
  const els = [...document.querySelectorAll('[role="menuitem"], button, li, a')].filter((e) => (e.textContent || '').trim().startsWith('设置'));
  if (els.length === 0) return false;
  els[0].setAttribute('data-rel-settings-item', '1');
  return (els[0].textContent || '').trim().slice(0, 30);
});
console.log('settings item:', item);
if (item) { await page.click('[data-rel-settings-item="1"]', { label: '设置菜单项' }); await page.waitForTimeout(7000); }
// goto plugin settings: look for text 目标契约 / 插件 card in settings page
let info = await page.evaluate(() => {
  const text = document.body.innerText || '';
  return { len: text.length, hasIdleRow: text.includes('空转拦截'), head: text.slice(0, 600) };
});
console.log('settings opened:', JSON.stringify({ len: info.len, hasIdleRow: info.hasIdleRow }));
console.log(info.head.slice(0, 500));
if (!info.hasIdleRow) {
  // click the 目标契约 plugin within settings page if listed
  const pick = await page.evaluate(() => {
    const els = [...document.querySelectorAll('button,[role="button"],a,[role="tab"],li')].filter((e) => (e.textContent || '').trim() === '目标契约');
    if (!els.length) return false;
    els[0].setAttribute('data-rel-pick', '1'); return true;
  });
  console.log('pick 目标契约 in settings:', pick);
  if (pick) { await page.click('[data-rel-pick="1"]', { label: '目标契约' }); await page.waitForTimeout(5000); }
}
info = await page.evaluate(() => {
  const text = document.body.innerText || '';
  const j = text.indexOf('空转拦截');
  const around = j >= 0 ? text.slice(Math.max(0, j - 40), j + 720) : '(not found)';
  const selects = [...document.querySelectorAll('select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent.trim()) }));
  const idleSelect = selects.find((s) => (s.options || []).some((o) => /轮提示|拦截/.test(o))) || null;
  return { len: text.length, around, idleSelect, hasNewSentence: text.includes('第二轮会固定有一个发 ask 卡的提示。'), hasOldLabel: text.includes('第2/3轮提示'), hasNewLabel: text.includes('第3轮提示，第4轮拦截') };
});
console.log('=== around 空转拦截 ===\n' + info.around.slice(0, 1400));
console.log('=== idleSelect ===', JSON.stringify(info.idleSelect));
console.log('=== checks ===', JSON.stringify({ len: info.len, hasNewSentence: info.hasNewSentence, hasOldLabel: info.hasOldLabel, hasNewLabel: info.hasNewLabel }));
await fs.writeFile(OUT + '/web-settings-reading.json', JSON.stringify({ info, at: new Date().toISOString() }, null, 2), 'utf8');
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
try { await page.screenshot({ path: OUT + '/web-settings.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
