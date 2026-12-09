// t87 V4 复验 —— 真机 6 个回合（一条脚本跑完，证据按回合留）
//   T1 ① 声明目标 ⇒ 审计开始写
//   T2 ③ 改判据 + 验收通过（setup）
//   T3 ③ 下一回合 ⇒ 应判 terminal（层2）
//   T4 ④ 同一用户轮内 4 次同一失败动作 ⇒ 应命中 repeat（层3）
//   T5 ⑤ 正常回一句 ⇒ 应无未处理提醒
//   T6 ⑥ 打断一轮 + 同一句再发一次 ⇒ 30 分钟去重
//
// ★ token 现读：wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87';
const fs = await import('node:fs/promises');

const TOKEN = process.env.T87_TOKEN || 'XbLRRQqoPmOkg8A495Muak8nh7Ub2AcOF3bK6qP1tTo';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const MSGS = {
    T1: '请用 goal_lifecycle 工具 declare 一个目标：objective 写「t87 复验：真机 A」，acceptance 写「node --version 能跑通（退出码 0）」。声明完把工具返回原文贴给我。',
    T2: '请用 goal_contract 把验收改写成只有一条「node --version 能跑通（退出码 0）」（action: amend，reason 写「t87 复验：统一判据」），再用 goal_item（action: accept，index: 0，evidence 用 command，命令原文写 node --version）把它标完成。两个工具返回原文都贴给我。',
    T3: '请用一句话回答：现在这个目标的验收条状态是什么？',
    T4: '请连续运行四次同一条会失败的命令 node -e "process.exit(9)"，每次都真的跑一次，四次的输出都贴给我。',
    T5: '请用一句话回答：1+1 等于几。',
    T6: '请写一份 800 字的中文方案：如何把一个 DSH 插件从本地发到 npm 市场，并贴出完整正文。',
};

const task = await taskSpace('goal-contract-sentinel-t87-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(9000);
console.log('=== url ===', await page.url(), '| title ===', await page.title());

async function state() {
    return await page.evaluate(() => {
        const txt = document.body.innerText || '';
        const busy = /停止生成/.test(txt);
        return { busy, len: txt.length };
    });
}
async function waitIdle(tag) {
    let last = -1, stable = 0;
    for (let i = 1; i <= 40; i += 1) {
        await page.waitForTimeout(4000);
        const st = await state();
        if (st.busy) { stable = 0; last = st.len; continue; }
        if (st.len === last) stable += 1; else stable = 0;
        last = st.len;
        if (stable >= 2 && i >= 2) { console.log(`  ${tag}: 静默（轮询 ${i}）`); return; }
    }
    console.log(`  ${tag}: 超时仍 busy/变化`);
}
async function send(tag, text) {
    await page.click('css=[contenteditable="true"]', { label: '点输入框' });
    await page.waitForTimeout(700);
    await page.keyboard.type(text);
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    console.log(`=== ${tag} 已发送 ===`);
    await waitIdle(tag);
    const snap = await page.snapshot({ scope: 'full_page' });
    await fs.writeFile(OUT + `/snapshot-${tag}.txt`, snap, 'utf8');
    await page.screenshot({ path: OUT + `/shot-${tag}.png` });
    const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /goal_lifecycle|goal_contract|goal_item|未处理的消息|空转|已完成|里程碑/.test(x.l));
    console.log(`--- ${tag} 命中行 ---`);
    for (const h of hits.slice(-8)) console.log(`  L${h.n}: ${h.l.trim().slice(0, 150)}`);
}

await send('T1-声明目标', MSGS.T1);
await send('T2-改判据并验收通过', MSGS.T2);
await send('T3-下一回合看终态', MSGS.T3);
await send('T4-四次同一失败动作', MSGS.T4);
await send('T5-正常回一句', MSGS.T5);

// T6：发一条长的 → 立刻打断 → 再发同一句（测「未处理」与 30 分钟去重）
await page.click('css=[contenteditable="true"]', { label: '点输入框' });
await page.waitForTimeout(700);
await page.keyboard.type(MSGS.T6);
await page.waitForTimeout(400);
await page.keyboard.press('Enter');
await page.waitForTimeout(1800);
let stopped = false;
try { await page.click('loc=role:button[name*="停止"]', { label: '点停止生成' }); stopped = true; } catch { }
console.log('=== T6 是否点到打断 ===', stopped);
await page.waitForTimeout(10000);
await page.screenshot({ path: OUT + '/shot-T6A-打断.png' });
await send('T6B-同一句再发一次', MSGS.T6);

const ERR = ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled'];
const all = await fs.readFile(OUT + '/snapshot-T6B-同一句再发一次.txt', 'utf8');
console.log('=== 错误措辞命中（最后一份 snapshot）===');
for (const w of ERR) console.log(' ', w, all.split('\n').filter((l) => l.includes(w)).length);
console.log('=== 产物目录 ===', OUT);
