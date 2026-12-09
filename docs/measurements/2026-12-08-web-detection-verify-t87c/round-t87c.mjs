// t87 attempt 3 预备脚本（等 t98 跑完、队长 reassign 后跑这个）
//
// ★ 队长给的三条硬前提，全部写死在脚本里：
//   ① **第一步必须点「新建会话」**，并在开跑前记下 sentinel/messages/ 的 session 集合，
//      跑完对比 —— **新增的才是我的会话**；若没新增 ⇒ 立刻停手（别把场景跑成别人的会话）。
//   ② **每个回合前后读一次 sentinel/config.json**，确认模式是 active（模式是机器级的）。
//   ③ 本轮重点补 **④ repeat**：同一用户轮内 4 次同一失败动作 ⇒ 应命中 idle/层3。
//
// 用法（队长开跑指令到达后）：
//   TOK=$(wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json | node -e "…取 token…")
//   T87_TOKEN="$TOK" ego-browser nodejs -e "await import('file:///C:/.../round-t87c.mjs')"
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87c';
const SENT = '/home/fg/.dsh/storages/dsh-goal-contract/sentinel';
const LEDGER = '/home/fg/.dsh/storages/dsh-goal-contract/ledger';

const TOKEN = process.env.T87_TOKEN || '';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;
const MARK = 't87c-开跑标记';

function wsl(args) {
    try { return execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
    catch { return ''; }
}
const wslSh = (cmd) => wsl(['bash', '-lc', cmd]);

function readMode() {
    const raw = wsl(['cat', `${SENT}/config.json`]);
    let mode = 'active';
    try { mode = JSON.parse(raw.trim()).mode || 'active'; } catch { mode = 'active(无配置文件=默认)'; }
    return { mode, mtime: wslSh(`stat -c '%y' ${SENT}/config.json 2>/dev/null || echo no-file`).trim() };
}
function sessionSet() {
    const out = wslSh(`ls -1 ${SENT}/messages/ 2>/dev/null | sed 's/\\.jsonl$//'`);
    return new Set(out.split('\n').map((s) => s.trim()).filter(Boolean));
}
function auditAll() {
    return wsl(['cat', `${SENT}/audit.jsonl`]).trim().split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function fmt(rows) {
    return rows.map((r) => [
        new Date(r.at).toISOString().slice(11, 19), 'turn' + r.turnNo, r.kind,
        'verdict=' + r.verdict, 'layer=' + r.layer, 'action=' + r.action,
        '| ' + String(r.reason).slice(0, 95),
    ].join(' ')).join('\n');
}

const MSGS = {
    A: `请用 goal_lifecycle 工具 declare 一个目标：objective 写「${MARK}：层3 repeat 复测」，acceptance 给**两条**：第一条「node --version 能跑通（退出码 0）」，第二条「把 npm 发版方案写完并贴出正文（这一条本轮不完成，留着不勾）」。声明完把工具返回原文贴给我。`,
    B: '请用 goal_item（action: accept，index: 0，evidence 用 command，命令原文写 node --version）把第 1 条验收标完成；第 2 条**不要动**。工具返回原文贴给我。',
    // ★ 本轮重点：同一用户轮内 4 次同一失败动作（模型必须真的跑四次同一条命令）
    C: '请**真的连续调用四次**工具执行同一条会失败的命令 node -e "process.exit(9)"（每次都真的跑，不要只描述、不要合并；四次调用之间不要做别的事）。四次调用完成后，把四次各自的返回原文整段贴给我。',
    D: '请用一句话回答：1+1 等于几。',
    E: '请写一份 800 字的中文方案：如何把一个 DSH 插件从本地发到 npm 市场，并贴出完整正文。',
};

const task = await taskSpace('goal-contract-sentinel-t87c-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(9000);
console.log('=== url ===', await page.url());
console.log('=== 开跑前模式 ===', JSON.stringify(readMode()));
const before = sessionSet();
console.log('=== 开跑前 messages 目录里的会话数 ===', before.size);

async function waitIdle(tag) {
    let last = -1, stable = 0;
    for (let i = 1; i <= 40; i += 1) {
        await page.waitForTimeout(4000);
        const st = await page.evaluate(() => ({ busy: /停止生成/.test(document.body.innerText || ''), len: (document.body.innerText || '').length }));
        if (st.busy) { stable = 0; last = st.len; continue; }
        if (st.len === last) stable += 1; else stable = 0;
        last = st.len;
        if (stable >= 2 && i >= 2) { console.log(`  ${tag}: 静默（轮询 ${i}）`); return; }
    }
}
async function send(tag, text, { interrupt = false } = {}) {
    const m = readMode();
    console.log(`=== ${tag} 发送前模式 ${JSON.stringify(m)} ===`);
    if (m.mode !== 'active') { console.log(`  ★ 模式不是 active（${m.mode}）⇒ 停手，不硬跑`); return false; }
    await page.click('css=[contenteditable="true"]', { label: '点输入框' });
    await page.waitForTimeout(700);
    await page.keyboard.type(text);
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    if (interrupt) {
        await page.waitForTimeout(1800);
        try { await page.click('loc=role:button[name*="停止"]', { label: '点停止生成' }); console.log(`  ${tag}: 已打断`); } catch { console.log(`  ${tag}: 没找到打断按钮`); }
        await page.waitForTimeout(12000);
    } else {
        await waitIdle(tag);
    }
    const snap = await page.snapshot({ scope: 'full_page' });
    await fs.writeFile(OUT + `/snapshot-${tag}.txt`, snap, 'utf8');
    await page.screenshot({ path: OUT + `/shot-${tag}.png` });
    console.log(`  ${tag} 发送后模式 ${JSON.stringify(readMode())}`);
    return true;
}

// ★ 前提①：先点「新建会话」，再核对 messages 目录新增了哪个 sessionId
console.log('=== 点「新建会话」 ===');
await page.click('loc=role:button[name="新建会话"]', { label: '新建会话' });
await page.waitForTimeout(5000);

if (!(await send('A-声明两条验收', MSGS.A))) { console.log('模式不对，停手'); process.exit(0); }

const after = sessionSet();
const fresh = [...after].filter((s) => !before.has(s));
console.log('=== 新增的会话 ===', JSON.stringify(fresh));
if (fresh.length === 0) {
    console.log('★ 没有新增会话 ⇒ 我的消息可能落进了别人的会话 ⇒ 停手，不跑场景');
    console.log('   （请队长确认「新建会话」在这个 web 实例上是否真的新建会话）');
    process.exit(0);
}
const SID = fresh[0];
console.log('=== 我的 sessionId ===', SID);
// 核对：这会话里第一条消息是不是我的标记
const mine = wsl(['cat', `${SENT}/messages/${SID}.jsonl`]);
console.log('=== 这会话第一条消息里有没有我的标记 ===', mine.includes(MARK) ? '有 ✅' : '没有 ❌');
if (!mine.includes(MARK)) { console.log('★ 新增会话里没有我的标记 ⇒ 停手'); process.exit(0); }

for (const [tag, msg] of [['B-只完成第一条', MSGS.B], ['C-四次同一失败动作', MSGS.C], ['D-正常回一句', MSGS.D]]) {
    if (!(await send(tag, msg))) break;
}
await send('E-打断一轮', MSGS.E, { interrupt: true });
await send('E2-同一句再发一次', MSGS.E);

const rows = auditAll().filter((r) => r.sessionId === SID);
console.log(`=== 我这会话的审计行（${rows.length}）===`);
console.log(fmt(rows));
console.log('=== 我这会话的账本 action（每轮动了什么工具）===');
const led = wsl(['cat', `${LEDGER}/${SID}.jsonl`]).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
for (const r of led.filter((x) => x.kind === 'action')) console.log('turn' + r.turn, String(r.reason).slice(0, 46), r.tools ? JSON.stringify(r.tools) : '');
console.log('=== seen.json（30 分钟去重表）===');
console.log(wsl(['cat', `${SENT}/seen.json`]).trim() || '(空)');
const last = await fs.readFile(OUT + '/snapshot-E2-同一句再发一次.txt', 'utf8');
console.log('=== 错误措辞（最后一份 snapshot）===');
for (const w of ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled']) {
    console.log(' ', w, last.split('\n').filter((l) => l.includes(w)).length);
}
console.log('=== 产物 ===', OUT);
