// t87 attempt 3b —— 只补 ④ repeat：在**全新会话**、**没有目标契约干扰**的前提下，
// 让模型用 bash 工具连续真跑四次同一条失败命令 ⇒ 应命中 idle/层3。
//
// ★ 三条硬前提仍然写死：点「新建会话」→ 核对 messages 目录新增的 sessionId → 每回合前后读模式。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87c';
const SENT = '/home/fg/.dsh/storages/dsh-goal-contract/sentinel';
const LEDGER = '/home/fg/.dsh/storages/dsh-goal-contract/ledger';
const TOKEN = process.env.T87_TOKEN || '';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;
const MARK = 't87d-repeat-标记';

function wsl(args) {
    try { return execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
    catch { return ''; }
}
const wslSh = (cmd) => wsl(['bash', '-lc', cmd]);
function readMode() {
    const raw = wsl(['cat', `${SENT}/config.json`]);
    let mode = 'active';
    try { mode = JSON.parse(raw.trim()).mode || 'active'; } catch { mode = 'active(无配置文件)'; }
    return { mode, mtime: wslSh(`stat -c '%y' ${SENT}/config.json 2>/dev/null || echo no-file`).trim() };
}
function sessionSet() {
    return new Set(wslSh(`ls -1 ${SENT}/messages/ 2>/dev/null | sed 's/\\.jsonl$//'`).split('\n').map((s) => s.trim()).filter(Boolean));
}
const auditAll = () => wsl(['cat', `${SENT}/audit.jsonl`]).trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const MSG = `请用 bash 工具**真的连续执行四次**同一条会失败的命令：node -e "process.exit(9)"。要求：① 四次都要真的调用 bash 工具；② 不要用 goal_item 或任何别的工具代替；③ 四次调用之间不要做别的事；④ 四次都跑完后，把四次各自的返回原文整段贴给我。（本条只是 ${MARK} 的测试指令，与目标契约无关）`;

const task = await taskSpace('goal-contract-sentinel-t87d-web');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(9000);
console.log('=== url ===', await page.url());
console.log('=== 开跑前模式 ===', JSON.stringify(readMode()));
const before = sessionSet();
console.log('=== 开跑前会话数 ===', before.size);

// 点「新建会话」：按钮可能有多个同名节点（侧栏 + 面板）⇒ 取第一个可见的。
await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button,[role="button"]')];
    const hit = btns.find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '新建会话');
    if (hit) hit.click();
});
await page.waitForTimeout(6000);

await page.click('css=[contenteditable="true"]', { label: '点输入框' });
await page.waitForTimeout(700);
await page.keyboard.type(MSG);
await page.waitForTimeout(400);
await page.keyboard.press('Enter');
console.log('=== 已发送（发送前模式', JSON.stringify(readMode()), '）===');
for (let i = 1; i <= 40; i += 1) {
    await page.waitForTimeout(4000);
    const st = await page.evaluate(() => ({ busy: /停止生成/.test(document.body.innerText || ''), len: (document.body.innerText || '').length }));
    if (!st.busy && i >= 3) { console.log(`  静默（轮询 ${i}）`); break; }
}
const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(OUT + '/snapshot-F-四次失败命令-新会话.txt', snap, 'utf8');
await page.screenshot({ path: OUT + '/shot-F-四次失败命令-新会话.png' });
console.log('=== 发送后模式 ===', JSON.stringify(readMode()));

const after = sessionSet();
let fresh = [...after].filter((s) => !before.has(s));
// 上一版：会话文件是**回合结束后**才落盘 ⇒ 立刻对比会得到空数组（实测踩过）。
// 现在：轮询等它出现（最多 90 秒），等不到再报「没有新增会话」。
for (let i = 1; i < 18 && fresh.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 5000));
    fresh = [...sessionSet()].filter((s) => !before.has(s));
}
console.log('=== 新增会话 ===', JSON.stringify(fresh));
const SID = fresh[0] || '';
if (SID) {
    const rows = auditAll().filter((r) => r.sessionId === SID);
    console.log(`=== 我这会话的审计行（${rows.length}）===`);
    for (const r of rows) console.log(new Date(r.at).toISOString().slice(11, 19), 'turn' + r.turnNo, r.kind, 'verdict=' + r.verdict, 'layer=' + r.layer, 'action=' + r.action, '| ' + String(r.reason).slice(0, 110));
    console.log('=== 这会话的账本 action（每轮动了什么工具）===');
    const led = wsl(['cat', `${LEDGER}/${SID}.jsonl`]).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    for (const r of led.filter((x) => x.kind === 'action')) console.log('turn' + r.turn, String(r.reason).slice(0, 46), r.tools ? JSON.stringify(r.tools) : '');
    console.log('=== 消息状态 ===');
    console.log(wsl(['cat', `${SENT}/messages/${SID}.jsonl`]).trim().split('\n').filter(Boolean).map((l) => {
        try { const m = JSON.parse(l); return `turn${m.turnNo} ${m.state} ev=${m.evidence} remindedAtTurn=${m.remindedAtTurn} q=${String(m.quote).slice(0, 50)}`; } catch { return ''; }
    }).join('\n'));
}
console.log('=== 错误措辞 ===');
for (const w of ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled']) {
    console.log(' ', w, snap.split('\n').filter((l) => l.includes(w)).length);
}
console.log('=== 产物 ===', OUT);
