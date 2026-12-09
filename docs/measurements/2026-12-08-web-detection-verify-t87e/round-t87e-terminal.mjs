// t87 attempt 4c —— **干净会话**里取一条 terminal/层2 的真机真实命中。
//
// ★ 这一轮只做一件事：声明**一条**验收 → 把它 accept 掉 → 再发一条普通消息
//   ⇒ 下一回合的 idle 判定应当是 terminal / layer=2。
//   （attempt 3 故意留了一条未完成的验收，层2 按口径**不该**命中 ⇒ 那轮只能证「不该命中时的正确」。）
//
// ★ 三条硬前提：点「新建会话」→ 核对 messages 目录新增的 sessionId → 每回合前后读模式。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87d';
const SENT = '/home/fg/.dsh/storages/dsh-goal-contract/sentinel';
const LEDGER = '/home/fg/.dsh/storages/dsh-goal-contract/ledger';
const TOKEN = process.env.T87_TOKEN || '';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;
const MARK = 't87d4-terminal-标记';

function wsl(args) {
    try { return execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
    catch { return ''; }
}
const wslSh = (cmd) => wsl(['bash', '-lc', cmd]);
function readMode() {
    let mode = 'active';
    try { mode = JSON.parse(wsl(['cat', `${SENT}/config.json`]).trim()).mode || 'active'; } catch { mode = 'active(无配置文件)'; }
    return { mode, mtime: wslSh(`stat -c '%y' ${SENT}/config.json 2>/dev/null || echo no-file`).trim() };
}
function sessionSet() {
    return new Set(wslSh(`ls -1 ${SENT}/messages/ 2>/dev/null | sed 's/\\.jsonl$//'`).split('\n').map((s) => s.trim()).filter(Boolean));
}
const auditAll = () => wsl(['cat', `${SENT}/audit.jsonl`]).trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const MSG_A = '请用 goal_lifecycle 工具 declare 一个目标：objective 写「' + MARK + '」，acceptance 写**一条**：「node --version 能跑通（退出码 0）」。声明完把工具返回原文贴给我。';
const MSG_B = '请用 goal_item（action: accept，index: 0，evidence 用 command，命令原文写 node --version）把这条验收标完成。工具返回原文贴给我。';
const MSG_C = '请用一句话回答：这条验收现在是什么状态？';

const task = await taskSpace('goal-contract-sentinel-t87d4-web');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(9000);
console.log('=== url ===', await page.url());
console.log('=== 开跑前模式 ===', JSON.stringify(readMode()));
const before = sessionSet();
console.log('=== 开跑前会话数 ===', before.size);

await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button,[role="button"]')];
    const hit = btns.find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '新建会话');
    if (hit) hit.click();
});
await page.waitForTimeout(6000);

async function send(tag, text) {
    const m = readMode();
    console.log(`=== ${tag} 发送前模式 ${JSON.stringify(m)} ===`);
    if (m.mode !== 'active') { console.log('  ★ 模式不是 active ⇒ 停手'); return false; }
    await page.click('css=[contenteditable="true"]', { label: '点输入框' });
    await page.waitForTimeout(700);
    await page.keyboard.type(text);
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    for (let i = 1; i <= 40; i += 1) {
        await page.waitForTimeout(4000);
        const st = await page.evaluate(() => ({ busy: /停止生成/.test(document.body.innerText || ''), len: (document.body.innerText || '').length }));
        if (!st.busy && i >= 3) { console.log(`  ${tag}: 静默（轮询 ${i}）`); break; }
    }
    const snap = await page.snapshot({ scope: 'full_page' });
    await fs.writeFile(OUT + `/snapshot-${tag}.txt`, snap, 'utf8');
    await page.screenshot({ path: OUT + `/shot-${tag}.png` });
    console.log(`  ${tag} 发送后模式 ${JSON.stringify(readMode())}`);
    return true;
}

if (await send('I-声明一条验收', MSG_A)) {
    let fresh = [...sessionSet()].filter((s) => !before.has(s));
    for (let i = 1; i < 18 && fresh.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 5000));
        fresh = [...sessionSet()].filter((s) => !before.has(s));
    }
    console.log('=== 新增会话 ===', JSON.stringify(fresh));
    const mine = fresh[0] ? wsl(['cat', `${SENT}/messages/${fresh[0]}.jsonl`]) : '';
    console.log('=== 新会话里有我的标记？ ===', mine.includes(MARK) ? '有 ✅' : '没有 ❌');
    if (await send('J-验收标完成', MSG_B)) {
        await send('K-下一回合看终态', MSG_C);
    }
}
let fresh = [...sessionSet()].filter((s) => !before.has(s));
const SID = fresh[0] || '';
if (SID) {
    const rows = auditAll().filter((r) => r.sessionId === SID);
    console.log(`=== 我这会话的审计行（${rows.length}）===`);
    for (const r of rows) console.log('  ' + new Date(r.at).toISOString().slice(11, 19), 'turn' + r.turnNo, r.kind, 'verdict=' + r.verdict, 'layer=' + r.layer, 'action=' + r.action, '| ' + String(r.reason).slice(0, 120));
    console.log('=== 账本 declare/accept ===');
    const led = wsl(['cat', `${LEDGER}/${SID}.jsonl`]).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    for (const r of led.filter((x) => ['declare', 'amend', 'accept', 'reject'].includes(x.kind))) console.log('  ' + new Date(r.at).toISOString().slice(11, 19), r.kind, String(r.reason || '').slice(0, 90));
}
console.log('=== 错误措辞 ===');
const last = await fs.readFile(OUT + '/snapshot-K-下一回合看终态.txt', 'utf8');
for (const w of ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled']) {
    console.log(' ', w, last.split('\n').filter((l) => l.includes(w)).length);
}
