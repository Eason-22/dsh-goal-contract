// t63 验证 V4 —— round-04：两条真实场景
//   ③ 终态：先 amend 把验收简化成「node --version 能跑通（退出码 0）」，再用 goal_item accept 标完成
//      ⇒ 下一回合的 idle 判定应判 terminal（layer=2），且文案里不出现「空转」
//   ④ 重复：让模型连续跑四次同一条失败命令 ⇒ 看 repeat 层（layer=3）是否命中
//
// ★ token 每次实例重启都会变，跑之前现读：wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify';
const fs = await import('node:fs/promises');

const TOKEN = process.env.T63_TOKEN || 'HFLhPOkqmzFyDVjlFCnO2vSon9uYZ8I4DbBVcE0XxdU';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const MSG_A = '请用 goal_contract 把验收改写（action: amend，reason 写「t63 实测：简化判据以便真机验证」）成只有一条：「node --version 能跑通（退出码 0）」。然后用 goal_item（action: accept，index: 0，evidence 用一条 command，命令原文写 node --version）把它标完成。两个工具的返回原文都贴给我，不要改写。';
const MSG_B = '请连续运行四次同一条会失败的命令 node -e "process.exit(7)"，每次都真的跑一次，四次的输出都贴给我。';

const task = await taskSpace('goal-contract-sentinel-t63-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(8000);

async function sendAndWait(msg, tag) {
    await page.click('css=[contenteditable="true"]', { label: '点输入框' });
    await page.waitForTimeout(600);
    await page.keyboard.type(msg);
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    console.log(`=== ${tag} 已发送 ===`, msg.slice(0, 34), '…');
    for (let i = 1; i <= 30; i += 1) {
        await page.waitForTimeout(5000);
        const st = await page.evaluate(() => {
            const txt = document.body.innerText || '';
            return { busy: /停止生成|生成中|思考中/i.test(txt), len: txt.length };
        });
        console.log(`  ${tag} 轮询 ${i}: busy=${st.busy} len=${st.len}`);
        if (!st.busy && i >= 3) break;
    }
    const snap = await page.snapshot({ scope: 'full_page' });
    await fs.writeFile(OUT + `/snapshot-04${tag}.txt`, snap, 'utf8');
    const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /goal_contract|goal_item|goal_lifecycle|未处理的消息|空转|已勾选|已完成|退出码|process\.exit/.test(x.l));
    console.log(`=== ${tag} 关键命中行 ===`);
    for (const h of hits.slice(0, 22)) console.log(`  L${h.n}: ${h.l.trim().slice(0, 170)}`);
    return snap;
}

await sendAndWait(MSG_A, 'A-改判据并标完成');
await page.screenshot({ path: OUT + '/shot-04A-改判据并标完成.png' });
await page.waitForTimeout(2000);
await sendAndWait(MSG_B, 'B-同一条失败命令跑四次');
await page.screenshot({ path: OUT + '/shot-04B-同一条失败命令跑四次.png' });

const ERR = ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError'];
console.log('=== 错误措辞命中 ===');
const snapAll = (await fs.readFile(OUT + '/snapshot-04B.txt', 'utf8'));
for (const w of ERR) {
    const n = snapAll.split('\n').filter((l) => l.includes(w)).length;
    console.log(' ', w, n);
}
console.log('=== 截图 ===', OUT + '/shot-04A/B-*.png');
