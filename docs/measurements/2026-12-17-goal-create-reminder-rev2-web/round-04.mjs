import fs from 'node:fs';
const OUT = 'C:/Users/Administrator/AppData/Local/Temp/goal-reminder-web';
const task = await useTaskSpace('goal-reminder-web-test');
const page = task.page('p1');
await page.fill('loc=role:textbox', '请只回复：3。不要调用任何工具，也不要创建目标。');
await page.click('loc=role:button[name="发送消息"]');
await page.waitForTimeout(12000);
let snap = await page.snapshot({ scope: 'full_page' });
fs.writeFileSync(OUT + '/snap-04-turn3.txt', snap);
console.log('after turn3: system blocks=', (snap.match(/text "system"/g) || []).length, 'len=', snap.length);
await page.fill('loc=role:textbox', '请只回复：4。不要调用任何工具，也不要创建目标。');
await page.click('loc=role:button[name="发送消息"]');
await page.waitForTimeout(12000);
snap = await page.snapshot({ scope: 'full_page' });
fs.writeFileSync(OUT + '/snap-05-turn4.txt', snap);
console.log('after turn4: system blocks=', (snap.match(/text "system"/g) || []).length, 'len=', snap.length);
console.log(snap.split('\n').slice(-100).join('\n'));
try { await page.screenshot({ path: OUT + '/shot-05-turn4.png' }); } catch (e) { console.log('shot err', e.message); }
