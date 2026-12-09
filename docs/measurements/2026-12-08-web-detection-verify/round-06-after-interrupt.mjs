// t63 验证 V4 —— round-06：打断/改判据之后，sentinel 的审计还在不在写？
//   判据：再发一条普通消息 ⇒ 审计应当**新增两行**（message + idle）。
//   若不新增 ⇒ 新检测的接线在这之后没再被喂到（老账本照常写 ⇒ 不是整个插件挂了）。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify';
const fs = await import('node:fs/promises');

const TOKEN = process.env.T63_TOKEN || 'HFLhPOkqmzFyDVjlFCnO2vSon9uYZ8I4DbBVcE0XxdU';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const task = await taskSpace('goal-contract-sentinel-t63-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(8000);

await page.click('css=[contenteditable="true"]', { label: '点输入框' });
await page.waitForTimeout(600);
await page.keyboard.type('请用一句话回答：1+1 等于几。');
await page.waitForTimeout(400);
await page.keyboard.press('Enter');
console.log('=== 已发送（普通消息）===');

for (let i = 1; i <= 24; i += 1) {
    await page.waitForTimeout(5000);
    const st = await page.evaluate(() => ({ busy: /停止生成|生成中|思考中/i.test(document.body.innerText || '') }));
    console.log(`  轮询 ${i}: busy=${st.busy}`);
    if (!st.busy && i >= 3) break;
}
const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(OUT + '/snapshot-06-打断后再发一条.txt', snap, 'utf8');
const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /未处理的消息|空转|1\+1|等于/.test(x.l));
console.log('=== 关键命中行 ===');
for (const h of hits.slice(0, 12)) console.log(`  L${h.n}: ${h.l.trim().slice(0, 140)}`);
await page.screenshot({ path: OUT + '/shot-06-打断后再发一条.png' });
console.log('=== 截图 ===', OUT + '/shot-06-打断后再发一条.png');
