// 2026-12-15 web probe round 5: look inside 更多 / 账号菜单 for a settings entry.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
for (const label of ['更多', '账号菜单']) {
  const ok = await page.evaluate((lb) => {
    const el = document.querySelector(`button[aria-label="${lb}"]`);
    if (el) { el.setAttribute('data-rel-menu', lb); return true; }
    return false;
  }, label);
  if (!ok) { console.log(label, 'not found'); continue; }
  await page.click(`[data-rel-menu="${label}"]`, { label });
  await page.waitForTimeout(2500);
  const items = await page.evaluate(() => {
    const menus = [...document.querySelectorAll('[role="menu"],[role="menuitem"], [data-radix-popper-content-wrapper], .menu, [class*="menu"]')].map((e) => (e.innerText || '').trim()).filter(Boolean);
    return [...new Set(menus.join('\n').split('\n').map((s) => s.trim()).filter(Boolean))].slice(0, 40);
  });
  console.log('=== after click', label, '===\n' + JSON.stringify(items));
  await page.keyboard?.press?.('Escape');
  await page.waitForTimeout(800);
}
try { await page.screenshot({ path: OUT + '/web-menu.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
