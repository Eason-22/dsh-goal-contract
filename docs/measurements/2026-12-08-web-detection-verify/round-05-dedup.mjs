// t63 验证 V4 —— round-05：真实场景⑥ —— 同一句 30 分钟内不重复提醒
//   步骤：① 发送 MSG_X 后立刻打断（这一轮模型没交出正文 ⇒ 判定「没处理」⇒ 下一轮应出现【未处理的消息】）
//         ② 再发**同一句** MSG_X ⇒ 30 分钟去重 ⇒ 不该再提醒
//   观察：sentinel/audit.jsonl 的 message 行 + sentinel/messages/*.jsonl + sentinel/seen.json
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify';
const fs = await import('node:fs/promises');

const TOKEN = process.env.T63_TOKEN || 'HFLhPOkqmzFyDVjlFCnO2vSon9uYZ8I4DbBVcE0XxdU';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;
const MSG_X = '请写一份 800 字的中文方案：如何把一个 DSH 插件从本地发到 npm 上市场，并贴出完整正文。';

const task = await taskSpace('goal-contract-sentinel-t63-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(8000);

async function send(msg) {
    await page.click('css=[contenteditable="true"]', { label: '点输入框' });
    await page.waitForTimeout(600);
    await page.keyboard.type(msg);
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    console.log('=== 已发送 ===', msg.slice(0, 30), '…');
}

// 找「停止/中断」按钮
async function stopButtons() {
    return await page.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('button,[role="button"]')) {
            const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ');
            if (/停止|中断|打断|interrupt|stop/i.test(label)) out.push(label.slice(0, 30));
        }
        return out;
    });
}

console.log('=== 打断按钮候选（发送前）===', JSON.stringify(await stopButtons()));

// ① 发送后立刻打断
await send(MSG_X);
await page.waitForTimeout(1500);
const btns = await stopButtons();
console.log('=== 打断按钮候选（发送后）===', JSON.stringify(btns));
if (btns.length > 0) {
    const sel = 'loc=role:button[name*="停止"]';
    let clicked = false;
    try { await page.click(sel, { label: '点停止' }); clicked = true; } catch { /* 换 aria 精确名 */ }
    if (!clicked) {
        try { await page.click('loc=role:button[name*="中断"]', { label: '点中断' }); clicked = true; } catch { /* 放弃 */ }
    }
    console.log('=== 是否点到了打断按钮 ===', clicked);
} else {
    console.log('=== 没有打断按钮（本轮不打断了）===');
}
await page.waitForTimeout(12000);
await page.screenshot({ path: OUT + '/shot-05A-打断后.png' });

// ② 再发同一句
await send(MSG_X);
for (let i = 1; i <= 24; i += 1) {
    await page.waitForTimeout(5000);
    const st = await page.evaluate(() => ({ busy: /停止生成|生成中|思考中/i.test(document.body.innerText || '') }));
    console.log(`  轮询 ${i}: busy=${st.busy}`);
    if (!st.busy && i >= 3) break;
}
const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(OUT + '/snapshot-05-同一句再发一次.txt', snap, 'utf8');
const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /未处理的消息|空转|请写一份 800 字/.test(x.l));
console.log('=== 关键命中行 ===');
for (const h of hits.slice(0, 18)) console.log(`  L${h.n}: ${h.l.trim().slice(0, 150)}`);
await page.screenshot({ path: OUT + '/shot-05B-同一句再发一次.png' });
console.log('=== 截图 ===', OUT + '/shot-05A/B-*.png');
