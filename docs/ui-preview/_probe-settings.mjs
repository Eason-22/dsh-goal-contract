import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const task = await taskSpace('ui-current-panel');
const page = task.page('p1');

await page.evaluate(() => {
  const b = document.querySelector('[aria-label="打开设置（二审与轮次控制）"]');
  if (b) b.click();
});
await page.waitForTimeout(900);
const snap = await page.snapshot();
fs.writeFileSync(OUT + '/_settings-snapshot.txt', snap);
const html = await page.evaluate(() => {
  const dlg = document.querySelector('[role="dialog"]');
  return dlg ? dlg.outerHTML : (document.querySelector('[aria-label="打开设置（二审与轮次控制）"]') ? document.body.outerHTML : '');
});
fs.writeFileSync(OUT + '/_settings.html', html);
console.log('LEN=' + html.length);
console.log(snap.slice(0, 12000));
