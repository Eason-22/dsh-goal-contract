import fs from 'node:fs';
const OUT = 'C:/Users/Administrator/AppData/Local/Temp/goal-reminder-web';
fs.mkdirSync(OUT, { recursive: true });
const task = await createTaskSpace('goal-reminder-web-test');
const page = task.page('p1');
await page.goto('http://127.0.0.1:5602/?token=<TOKEN>');
await page.waitForTimeout(6000);
const snap = await page.snapshot({ scope: 'full_page' });
fs.writeFileSync(OUT + '/snap-01.txt', snap);
console.log(snap.split('\n').slice(0, 140).join('\n'));
console.log('--- length ---', snap.length, 'title:', await page.title(), 'url:', await page.url());
try { const shot = await page.screenshot({ path: OUT + '/shot-01.png' }); console.log('shot', shot); } catch (e) { console.log('shot err', e.message); }
