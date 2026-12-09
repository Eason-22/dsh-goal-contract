// t63 验证 V4 —— round-03：真实场景③ —— 把那条验收标成完成 ⇒ 下一回合应判 terminal
//
// 触发层：对话里让模型调用**插件自己的工具** goal_item accept（真跑一条命令当证据）
// 痕迹层：插件写的 sentinel/audit.jsonl（下一回合的 idle 行 verdict=terminal / layer=2）+ 消息状态
// 结果层：模型回复里贴出工具返回；页面上目标契约卡显示已勾选
//
// ★ token 每次实例重启都会变，跑之前现读：wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify';
const fs = await import('node:fs/promises');

const TOKEN = 'HFLhPOkqmzFyDVjlFCnO2vSon9uYZ8I4DbBVcE0XxdU';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const MSG = '请用 goal_item 把刚才声明的那条验收标成完成：action 用 accept，index 用 0，evidence 用一条 command（命令原文写 node --version）。工具返回原文贴给我，不要改写。';

const task = await taskSpace('goal-contract-sentinel-t63-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(8000);

await page.click('css=[contenteditable="true"]', { label: '点输入框' });
await page.waitForTimeout(600);
await page.keyboard.type(MSG);
await page.waitForTimeout(400);
await page.keyboard.press('Enter');
console.log('=== 已发送 ===', MSG.slice(0, 36), '…');

for (let i = 1; i <= 24; i += 1) {
    await page.waitForTimeout(5000);
    const st = await page.evaluate(() => {
        const txt = document.body.innerText || '';
        return { busy: /停止生成|生成中|思考中/i.test(txt), len: txt.length };
    });
    console.log(`  轮询 ${i}: busy=${st.busy} len=${st.len}`);
    if (!st.busy && i >= 3) break;
}

const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(OUT + '/snapshot-03-场景③验收标完成.txt', snap, 'utf8');
const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /goal_item|已勾选|完成|未处理的消息|空转/.test(x.l));
console.log('=== 关键命中行 ===');
for (const h of hits.slice(0, 20)) console.log(`  L${h.n}: ${h.l.trim().slice(0, 170)}`);

const ERR = ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError'];
console.log('=== 错误措辞命中 ===');
for (const w of ERR) {
    const n = snap.split('\n').filter((l) => l.includes(w)).length;
    if (n > 0) console.log('  命中', w, n, '处');
}

await page.screenshot({ path: OUT + '/shot-03-场景③验收标完成.png' });
console.log('=== 截图 ===', OUT + '/shot-03-场景③验收标完成.png');
