// t63 验证 V4 —— round-02：真实场景① —— 新建会话 + 用插件自己的工具声明目标
//
// 触发层：对话里让模型调用**插件自己的工具** goal_lifecycle declare
// 痕迹层：插件自己写的 sentinel/audit.jsonl（turn-stopping 每轮两行）+ 账本 declare 记录
// 结果层：页面出现目标契约卡、模型回复里贴出工具返回
//
// ★ token 每次重启都会变，跑之前现读：wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify';
const fs = await import('node:fs/promises');

const TOKEN = 'n8VbcWmf4_7qhjFbVflVEpF9rantp4YwcMwU4VZtY00';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const MSG = '请用 goal_lifecycle 工具 declare 一个目标：objective 写「t63 实测：验证新检测的审计与真机场景」，acceptance 写「node --test test/ 全绿」。声明完把工具返回结果原文贴给我，不要改写。';

const task = await taskSpace('goal-contract-sentinel-t63-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(8000);

// ① 新建会话
await page.click('loc=role:button[name="新建会话"]', { label: '新建会话' });
await page.waitForTimeout(4000);
console.log('=== 新建会话后 url ===', await page.url());

// ② 在输入框里打字并回车
await page.click('css=[contenteditable="true"]', { label: '点输入框' });
await page.waitForTimeout(600);
await page.keyboard.type(MSG);
await page.waitForTimeout(500);
await page.keyboard.press('Enter');
console.log('=== 已发送 ===', MSG.slice(0, 40), '…');

// ③ 等模型跑完（轮询「停止/生成中」按钮消失 或 文本出现）
for (let i = 1; i <= 24; i += 1) {
    await page.waitForTimeout(5000);
    const st = await page.evaluate(() => {
        const txt = document.body.innerText || '';
        const busy = /停止生成|生成中|思考中|Interrupt/i.test(txt);
        return { busy, len: txt.length, head: txt.slice(0, 120).replace(/\s+/g, ' ') };
    });
    console.log(`  轮询 ${i}: busy=${st.busy} len=${st.len}`);
    if (!st.busy && i >= 3) break;
}

const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(OUT + '/snapshot-02-场景①声明目标.txt', snap, 'utf8');
console.log('=== snapshot 行数 ===', snap.split('\n').length);

const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /goal_lifecycle|t63 实测|目标契约|未处理的消息|空转/.test(x.l));
console.log('=== 关键命中行 ===');
for (const h of hits.slice(0, 25)) console.log(`  L${h.n}: ${h.l.trim().slice(0, 160)}`);

const ERR = ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled'];
console.log('=== 错误措辞命中 ===');
for (const w of ERR) {
    const n = snap.split('\n').filter((l) => l.includes(w)).length;
    if (n > 0) console.log('  命中', w, n, '处');
}

await page.screenshot({ path: OUT + '/shot-02-场景①声明目标.png' });
console.log('=== 截图 ===', OUT + '/shot-02-场景①声明目标.png');
console.log('=== 结束 url ===', await page.url());
