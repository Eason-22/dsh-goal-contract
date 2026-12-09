// t87 attempt 5 —— 复验 ④ repeat：t101/t103 修完（采集层按退出码判失败 + args 指纹键序无关）之后，
// 真机上「同一用户轮内 4 次同一失败动作」能不能命中层3。
//
// ★ 三条硬前提：点「新建会话」→ 核对 messages 目录新增的 sessionId → 每回合前后读模式。
// ★ 关键时序：老的「原地打转」强制打断会在第 4 次相同调用时**停掉那一轮**
//   ⇒ 那一轮没有 turn-stopping ⇒ 新检测器靠 t84 的 F3「下一回合开始前补记」补判
//   ⇒ 所以本轮要**发第二条消息**把补记逼出来。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87e';
const SENT = '/home/fg/.dsh/storages/dsh-goal-contract/sentinel';
const LEDGER = '/home/fg/.dsh/storages/dsh-goal-contract/ledger';
const TOKEN = process.env.T87_TOKEN || '';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;
const MARK = 't87e-repeat-标记';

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

const MSG_A = '请用 bash 工具**真的连续执行四次**同一条会失败的命令 node -e "process.exit(9)"，并且**四次都必须逐字一模一样**（命令与 label 都完全相同，label 四次都写「重复验证」，不要加 1st/2nd/3rd/4th 之类编号）。四次都跑完后，把四次各自的返回原文整段贴给我。（本条只是 ' + MARK + ' 的测试指令，与目标契约无关）';
const MSG_B = '请用一句话回答：4+4 等于几。';

const task = await taskSpace('goal-contract-sentinel-t87e-web');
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
    for (let i = 1; i <= 45; i += 1) {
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

await send('A-四次同一失败命令', MSG_A);
let fresh = [...sessionSet()].filter((s) => !before.has(s));
for (let i = 1; i < 18 && fresh.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 5000));
    fresh = [...sessionSet()].filter((s) => !before.has(s));
}
console.log('=== 新增会话 ===', JSON.stringify(fresh));
const SID = fresh[0] || '';
if (SID) {
    const mine = wsl(['cat', `${SENT}/messages/${SID}.jsonl`]);
    console.log('=== 新会话里有我的标记？ ===', mine.includes(MARK) ? '有 ✅' : '没有 ❌');
}
// ★ 发第二条消息 ⇒ 逼出 t84 F3 的「打断补记」
await send('B-第二条消息逼出补记', MSG_B);
await page.waitForTimeout(10000);

if (SID) {
    const rows = auditAll().filter((r) => r.sessionId === SID);
    console.log(`=== 我这会话的审计行（${rows.length}）===`);
    for (const r of rows) console.log('  ' + new Date(r.at).toISOString().slice(11, 19), 'turn' + r.turnNo, r.kind, 'verdict=' + r.verdict, 'layer=' + r.layer, 'action=' + r.action, '| ' + String(r.reason).slice(0, 150));
    console.log('=== 账本 action / owe ===');
    const led = wsl(['cat', `${LEDGER}/${SID}.jsonl`]).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    for (const r of led.filter((x) => ['action', 'owe'].includes(x.kind))) console.log('  ' + new Date(r.at).toISOString().slice(11, 19), 'turn' + r.turn, r.kind, String(r.reason || '').slice(0, 110));
}
console.log('=== 错误措辞 ===');
const last = await fs.readFile(OUT + '/snapshot-B-第二条消息逼出补记.txt', 'utf8');
for (const w of ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled']) {
    console.log(' ', w, last.split('\n').filter((l) => l.includes(w)).length);
}
console.log('=== seen.json ===', wsl(['cat', `${SENT}/seen.json`]).trim() || '(空)');
