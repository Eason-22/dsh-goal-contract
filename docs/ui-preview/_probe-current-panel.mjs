import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
fs.mkdirSync(OUT, { recursive: true });

const task = await taskSpace('ui-current-panel');
const page = task.page('p1');
await page.goto('http://127.0.0.1:5601/?token=w8xMvESuudTjLQGJI6Hjz83FXgH6ac42HMm7t48fhnU');
await page.waitForTimeout(8000);
const snap = await page.snapshot();
fs.writeFileSync(OUT + '/_snapshot-current-panel.txt', snap);
console.log(snap.slice(0, 16000));
await page.screenshot({ path: OUT + '/_current-panel.png' });
console.log('SCREENSHOT=' + OUT + '/_current-panel.png');
