// 2026-12-15 release check (web end) round 2: open Plugins page to find the plugin settings entry.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
const clicked = await page.evaluate(() => {
  const el = document.querySelector('button[aria-label="插件"]');
  if (el) { el.setAttribute('data-rel-plugins', '1'); return true; }
  return false;
});
console.log('插件 button:', clicked);
if (clicked) { await page.click('[data-rel-plugins="1"]', { label: '插件' }); await page.waitForTimeout(6000); }
const text = await page.evaluate(() => document.body.innerText || '');
console.log('=== text head 1500 ===\n' + text.slice(0, 1500));
const j = text.indexOf('dsh-goal-contract');
console.log('=== around dsh-goal-contract ===\n' + (j >= 0 ? text.slice(Math.max(0, j - 200), j + 500) : '(not found)'));
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-plugins-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
try { await page.screenshot({ path: OUT + '/web-plugins.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
