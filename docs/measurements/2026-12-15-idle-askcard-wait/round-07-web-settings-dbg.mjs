// 2026-12-15 web probe round 7: debug settings open (dialog? route? wait).
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
await page.evaluate(() => { document.querySelector('button[aria-label="账号菜单"]')?.setAttribute('data-rel-a', '1'); });
await page.click('[data-rel-a="1"]', { label: '账号菜单' });
await page.waitForTimeout(2000);
const r = await page.evaluate(() => {
  const els = [...document.querySelectorAll('[role="menuitem"], button, li, a')].filter((e) => (e.textContent || '').trim().startsWith('设置'));
  window.__relSet = els[0] || null;
  if (els[0]) { els[0].setAttribute('data-rel-b', '1'); return { tag: els[0].tagName, role: els[0].getAttribute('role') }; }
  return null;
});
console.log('item info:', JSON.stringify(r));
await page.click('[data-rel-b="1"]', { label: '设置' });
await page.waitForTimeout(9000);
const dump = await page.evaluate(() => ({
  href: location.href.slice(0, 120),
  textLen: (document.body.innerText || '').length,
  hasIdle: (document.body.innerText || '').includes('空转拦截'),
  head: (document.body.innerText || '').slice(0, 400).replace(/\n+/g, ' | '),
  dialogs: [...document.querySelectorAll('[role="dialog"]')].map((d) => (d.innerText || '').slice(0, 200)),
  navs: [...document.querySelectorAll('nav, [class*="settings"], [class*="Settings"]')].slice(0, 5).map((n) => (n.innerText || '').slice(0, 80)),
}));
console.log(JSON.stringify(dump, null, 1));
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
try { await page.screenshot({ path: OUT + '/web-settings.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
