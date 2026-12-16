// 2026-12-16 web end check on the release-candidate bytes (HEAD ada347a): web plugin page renders the 0.5.3 README copy.
import fs from 'node:fs/promises';
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/docs/measurements/2026-12-15-idle-askcard-wait';
const URL = 'http://127.0.0.1:5601/?token=<redacted-local>';
const task = await taskSpace('goal-release-web-20261216');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(8000);
// open plugins page
const ok = await page.evaluate(() => { const b = document.querySelector('button[aria-label="插件"]'); if (b) { b.setAttribute('data-rel-plugins', '1'); return true; } return false; });
console.log('plugins button:', ok);
if (ok) { await page.click('[data-rel-plugins="1"]', { label: '插件' }); await page.waitForTimeout(5000); }
// click the 目标契约 "查看" button
const view = await page.evaluate(() => { const b = document.querySelector('button[aria-label="查看 目标契约"]'); if (b) { b.setAttribute('data-rel-view', '1'); return true; } return false; });
console.log('view 目标契约:', view);
if (view) { await page.click('[data-rel-view="1"]', { label: '查看 目标契约' }); await page.waitForTimeout(6000); }
const info = await page.evaluate(() => {
  const t = document.body.innerText || '';
  const checks = {
    newTierLabel: t.includes('第3轮提示，第4轮拦截'),
    oldTierLabel: t.includes('第2/3轮提示'),
    newSentence: t.includes('第二轮会固定有一个发 ask 卡的提示。'),
    completionNeedsUser: t.includes('完成要你确认') || t.includes('完成目标要你确认') || t.includes('得你点头'),
    confirmAgainHeading: t.includes('拒绝之后怎么再确认完成'),
    confirmCardCopy: t.includes('确认卡只认照抄的那张卡面') || t.includes('照抄'),
    restartNoApproval: t.includes('恢复') && (t.includes('不需要你确认') || t.includes('不用你确认') || t.includes('免确认')),
    restartRest: t.includes('restart'),
  };
  return { len: t.length, checks, head: t.slice(0, 300) };
});
console.log(JSON.stringify(info, null, 1));
try { const snap = await page.snapshot(); await fs.writeFile(OUT + '/web-final-round10-snapshot.txt', typeof snap === 'string' ? snap : JSON.stringify(snap, null, 2), 'utf8'); console.log('snap saved'); } catch (e) { console.log('snap fail ' + e.message); }
try { await page.screenshot({ path: OUT + '/web-final-round10.png' }); console.log('shot saved'); } catch (e) { console.log('shot fail ' + e.message); }
await fs.writeFile(OUT + '/web-final-round10-reading.json', JSON.stringify({ info, at: new Date().toISOString() }, null, 2), 'utf8');
