// 2026-12-15 web probe round 8: settings dialog -> 内置插件 -> 目标契约 -> read 空转拦截 row.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(7000);
const clickText = async (text, tags) => {
  const ok = await page.evaluate(({ text, tags }) => {
    const sel = tags.join(',');
    const els = [...document.querySelectorAll(sel)].filter((e) => (e.textContent || '').trim() === text);
    if (!els.length) return false;
    const el = els[els.length - 1];
    el.setAttribute('data-rel-t', text);
    return true;
  }, { text, tags });
  if (!ok) return false;
  await page.click(`[data-rel-t="${text}"]`, { label: text });
  await page.waitForTimeout(2500);
  return true;
};
await page.evaluate(() => { document.querySelector('button[aria-label="账号菜单"]')?.setAttribute('data-rel-a', '1'); });
await page.click('[data-rel-a="1"]', { label: '账号菜单' });
await page.waitForTimeout(2000);
await page.evaluate(() => { const els = [...document.querySelectorAll('[role="menuitem"],button')].filter((e) => (e.textContent || '').trim().startsWith('设置')); els[0]?.setAttribute('data-rel-b', '1'); });
await page.click('[data-rel-b="1"]', { label: '设置' });
await page.waitForTimeout(6000);
console.log('内置插件 clicked:', await clickText('内置插件', ['button', '[role="tab"]', '[role="menuitem"]', 'a', 'li', 'div']));
await page.waitForTimeout(2000);
let dlg = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map((d) => d.innerText || '').join('\n---\n'));
console.log('=== dialog text after 内置插件 (first 1600) ===\n' + dlg.slice(0, 1600));
if (!dlg.includes('空转拦截')) {
  for (const label of ['目标契约', 'dsh-goal-contract']) {
    const c = await page.evaluate((t) => {
      const els = [...document.querySelectorAll('[role="dialog"] *')].filter((e) => e.childElementCount === 0 && (e.textContent || '').trim() === t);
      if (!els.length) return false; els[0].setAttribute('data-rel-t2', t); return true;
    }, label);
    console.log('try open', label, c);
    if (c) { await page.click('[data-rel-t2]', { label }); await page.waitForTimeout(3500); dlg = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map((d) => d.innerText || '').join('\n---\n')); if (dlg.includes('空转拦截')) break; }
  }
}
const info = await page.evaluate(() => {
  const dialog = [...document.querySelectorAll('[role="dialog"]')].map((d) => d.innerText || '').join('\n');
  const j = dialog.indexOf('空转拦截');
  const around = j >= 0 ? dialog.slice(Math.max(0, j - 30), j + 700) : '(not found)';
  const selects = [...document.querySelectorAll('[role="dialog"] select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => o.textContent.trim()) }));
  const idleSelect = selects.find((s) => (s.options || []).some((o) => /轮提示|拦截/.test(o))) || null;
  return { dialogLen: dialog.length, around, idleSelect, selects, hasNewSentence: dialog.includes('第二轮会固定有一个发 ask 卡的提示。'), hasOldLabel: dialog.includes('第2/3轮提示'), hasNewLabel: dialog.includes('第3轮提示，第4轮拦截') };
});
console.log('=== around 空转拦截 ===\n' + info.around.slice(0, 1500));
console.log('=== selects ===', JSON.stringify(info.selects).slice(0, 500));
console.log('=== checks ===', JSON.stringify({ dialogLen: info.dialogLen, hasNewSentence: info.hasNewSentence, hasOldLabel: info.hasOldLabel, hasNewLabel: info.hasNewLabel }));
await fs.writeFile(OUT + '/web-settings-reading.json', JSON.stringify({ info, at: new Date().toISOString() }, null, 2), 'utf8');
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
try { await page.screenshot({ path: OUT + '/web-settings.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
