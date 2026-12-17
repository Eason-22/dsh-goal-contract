import fs from 'node:fs';
const OUT = 'C:/Users/Administrator/AppData/Local/Temp/goal-reminder-web';
const task = await useTaskSpace('goal-reminder-web-test');
const page = task.page('p1');
await page.fill('loc=role:textbox', '你好，请只回复两个字：收到。不要调用任何工具，也不要创建任何目标。');
await page.click('loc=role:button[name="发送消息"]');
await page.waitForTimeout(12000);
const snap = await page.snapshot({ scope: 'full_page' });
fs.writeFileSync(OUT + '/snap-02.txt', snap);
console.log(snap.split('\n').slice(-120).join('\n'));
console.log('--- len', snap.length, 'url', await page.url());
try { await page.screenshot({ path: OUT + '/shot-02.png' }); } catch (e) { console.log('shot err', e.message); }
