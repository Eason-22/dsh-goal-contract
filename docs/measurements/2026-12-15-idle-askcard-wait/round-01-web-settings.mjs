// 2026-12-15 release check (web end): settings page shows new idle-interceptor copy.
// Run: ego-browser nodejs -e "await import('file:///C:/.../round-01-web-settings.mjs')"
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';

const task = await taskSpace('goal-release-web-20261215');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(6000);

const opened = await page.evaluate(() => {
  const el = document.querySelector('button[aria-label^="打开设置"]');
  if (el) { el.setAttribute('data-rel-settings', '1'); return true; }
  return false;
});
console.log('settings button found:', opened);
if (opened) {
  await page.click('[data-rel-settings="1"]', { label: '设置按钮' });
  await page.waitForTimeout(7000);
}

const info = await page.evaluate(() => {
  const text = document.body.innerText || '';
  const j = text.indexOf('空转拦截');
  const around = j >= 0 ? text.slice(j - 20, j + 380) : '(空转拦截 not found)';
  const selects = [...document.querySelectorAll('select')].map((s) => ({
    value: s.value,
    options: [...s.options].map((o) => o.textContent.trim()),
  }));
  const idleSelect = selects.find((s) => (s.options || []).some((o) => /轮提示|拦截/.test(o))) || null;
  return { around, idleSelect, hasNewSentence: text.includes('第二轮会固定有一个发 ask 卡的提示。'), hasOldLabel: text.includes('第2/3轮提示'), hasNewLabel: text.includes('第3轮提示，第4轮拦截') };
});
console.log('=== around 空转拦截 ===\n' + info.around);
console.log('=== idle select ===', JSON.stringify(info.idleSelect));
console.log('=== checks ===', JSON.stringify({ hasNewSentence: info.hasNewSentence, hasOldLabel: info.hasOldLabel, hasNewLabel: info.hasNewLabel }));

try {
  const snap = await page.snapshot();
  await fs.writeFile(OUT + '/web-settings-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8');
  console.log('snapshot saved');
} catch (e) { console.log('snapshot failed: ' + e.message); }
try {
  await page.screenshot({ path: OUT + '/web-settings.png' });
  console.log('screenshot saved: ' + OUT + '/web-settings.png');
} catch (e) { console.log('screenshot failed: ' + e.message); }
await fs.writeFile(OUT + '/web-settings-reading.json', JSON.stringify({ url: URL, info, at: new Date().toISOString() }, null, 2), 'utf8');
