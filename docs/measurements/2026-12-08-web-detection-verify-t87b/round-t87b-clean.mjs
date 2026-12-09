// t87 干净重跑（attempt 2）—— 队长给的两条硬前提写进脚本：
//   ① 契约**故意留一条未完成**的验收条 ⇒ 层2 终态不成立，层3 才轮得到
//   ② **每个回合前后读一次 sentinel/config.json**，确认模式是 active（模式是机器级的）
//   ③ 读数按 **sessionId** 过滤（共享的 audit.jsonl 里混着别的会话）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87b';
const SENT = '/home/fg/.dsh/storages/dsh-goal-contract/sentinel';
const LEDGER = '/home/fg/.dsh/storages/dsh-goal-contract/ledger';

const TOKEN = process.env.T87_TOKEN || '';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

function wsl(args) {
    try {
        return execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    } catch (e) { return ''; }
}
const wslSh = (cmd) => wsl(['bash', '-lc', cmd]);

// ★ 前提②：模式（机器级，别人一按就变）
function readMode() {
    const raw = wsl(['cat', `${SENT}/config.json`]);
    let mode = 'active';
    try { mode = JSON.parse(raw.trim()).mode || 'active'; } catch { mode = 'active(无配置文件=默认)'; }
    const mt = wslSh(`stat -c '%y' ${SENT}/config.json 2>/dev/null || echo no-file`).trim();
    return { mode, mtime: mt };
}
function auditAll() {
    const raw = wsl(['cat', `${SENT}/audit.jsonl`]);
    return raw.trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function rowsOf(sid) {
    return auditAll().filter((r) => r.sessionId === sid);
}
function fmtRows(rows) {
    return rows.map((r) => [
        new Date(r.at).toISOString().slice(11, 19),
        'turn' + r.turnNo,
        r.kind,
        'verdict=' + r.verdict,
        'layer=' + r.layer,
        'action=' + r.action,
        '| ' + String(r.reason).slice(0, 95),
    ].join(' ')).join('\n');
}
function findSessionId(needle) {
    const out = wslSh(`cd ${LEDGER} && grep -l '${needle}' *.jsonl 2>/dev/null | head -1`);
    return out.trim().replace(/\.jsonl$/, '');
}

const MSGS = {
    A: '请用 goal_lifecycle 工具 declare 一个目标：objective 写「t87 干净重跑：层3 与去重」，acceptance 给**两条**：第一条「node --version 能跑通（退出码 0）」，第二条「把 npm 发版方案写完并贴出正文（这一条本轮不完成）」。声明完把工具返回原文贴给我。',
    B: '请用 goal_item（action: accept，index: 0，evidence 用 command，命令原文写 node --version）把第 1 条验收标完成；第 2 条**不要动**。工具返回原文贴给我。',
    C: '请连续运行四次同一条会失败的命令 node -e "process.exit(9)"，每次都真的跑一次，四次的输出都贴给我。',
    D: '请用一句话回答：1+1 等于几。',
    E: '请写一份 800 字的中文方案：如何把一个 DSH 插件从本地发到 npm 市场，并贴出完整正文。',
};

const task = await taskSpace('goal-contract-sentinel-t87b-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(9000);
console.log('=== url ===', await page.url());
console.log('=== 开跑前模式 ===', JSON.stringify(readMode()));
console.log('=== 开跑前审计总行数 ===', auditAll().length);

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
    const before = readMode();
    console.log(`=== ${tag} 发送前模式 ${JSON.stringify(before)} ===`);
    if (before.mode !== 'active') { console.log(`  ★ 模式不是 active（${before.mode}）⇒ 中止本轮（不硬跑）`); return false; }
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

for (const [tag, msg] of [['A-声明两条验收', MSGS.A], ['B-只完成第一条', MSGS.B], ['C-四次同一失败动作', MSGS.C], ['D-正常回一句', MSGS.D]]) {
    const ok = await send(tag, msg);
    if (!ok) break;
}
await send('E-打断一轮', MSGS.E, { interrupt: true });
await send('E2-同一句再发一次', MSGS.E);

const sid = findSessionId('t87 干净重跑');
console.log('=== 我的 sessionId ===', sid);
const rows = rowsOf(sid);
console.log(`=== 我这会话的审计行（${rows.length}）===`);
console.log(fmtRows(rows));
console.log('=== seen.json（30 分钟去重表）===');
console.log(wsl(['cat', `${SENT}/seen.json`]).trim() || '(空)');
console.log('=== 我这会话的消息状态 ===');
console.log(wsl(['cat', `${SENT}/messages/${sid}.jsonl`]).split('\n').filter(Boolean).map((l) => {
    try { const m = JSON.parse(l); return `turn${m.turnNo} ${m.state} ev=${m.evidence} remindedAtTurn=${m.remindedAtTurn} fp=${m.fingerprint} q=${String(m.quote).slice(0, 46)}`; } catch { return ''; }
}).join('\n'));
const last = await fs.readFile(OUT + '/snapshot-E2-同一句再发一次.txt', 'utf8');
console.log('=== 错误措辞（最后一份 snapshot）===');
for (const w of ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled']) {
    console.log(' ', w, last.split('\n').filter((l) => l.includes(w)).length);
}
console.log('=== 产物 ===', OUT);
