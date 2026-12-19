import fs from 'node:fs';
const OUT = 'C:/Users/Administrator/AppData/Local/Temp/goal-reminder-web';
const task = await useTaskSpace('goal-reminder-web-test');
const page = task.page('p1');
await page.fill('loc=role:textbox', '今天天气不错。请只回复：好。不要调用任何工具，也不要创建目标。');
await page.click('loc=role:button[name="发送消息"]');
await page.waitForTimeout(15000);
const snap = await page.snapshot({ scope: 'full_page' });
fs.writeFileSync(OUT + '/snap-03.txt', snap);
console.log(snap.split('\n').slice(-150).join('\n'));
console.log('--- len', snap.length, 'url', await page.url());
console.log('has reminder text?', snap.includes('【目标创建提醒】'));
try { await page.screenshot({ path: OUT + '/shot-03.png' }); } catch (e) { console.log('shot err', e.message); }
