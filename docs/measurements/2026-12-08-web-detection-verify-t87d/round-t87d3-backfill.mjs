// t87 attempt 4b —— 触发 F3 的「打断补记」，看被老检测器打断的那一轮能不能被判出层3。
//
// ★ 背景：上一轮（session-1c959a38）里模型连续跑同一条失败命令，
//   **老检测器的强制打断**在第 4 次相同调用时把工具拦下了（账本 owe「循环检测被拦截（原地打转）：
//   最近 3 次调用的「参数 + 结果」完全一样」）⇒ 那一轮**没有 turn-stopping** ⇒
//   新检测器**一条审计都没写**（audit.jsonl 从 08:59:58 起没再动过）。
//
// ★ 这一轮：**不点新建会话**（回到上一个会话 session-1c959a38）⇒ 发一条普通消息 ⇒
//   F3 的补记会在「下一回合开始前」补判上一轮 ⇒ 看补记那一行有没有判出 layer=3。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify-t87d';
const SENT = '/home/fg/.dsh/storages/dsh-goal-contract/sentinel';
const TOKEN = process.env.T87_TOKEN || '';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

function wsl(args) {
    try { return execFileSync('wsl.exe', ['-d', 'Ubuntu-22.04', '--', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
    catch { return ''; }
}
const wslSh = (cmd) => wsl(['bash', '-lc', cmd]);
const readMode = () => {
    let mode = 'active';
    try { mode = JSON.parse(wsl(['cat', `${SENT}/config.json`]).trim()).mode || 'active'; } catch { mode = 'active(无配置文件)'; }
    return { mode, mtime: wslSh(`stat -c '%y' ${SENT}/config.json 2>/dev/null || echo no-file`).trim() };
};
const auditAll = () => wsl(['cat', `${SENT}/audit.jsonl`]).trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const before = auditAll();
console.log('=== 开跑前审计行数 ===', before.length, '| 模式 ===', JSON.stringify(readMode()));

const task = await taskSpace('goal-contract-sentinel-t87d3-web');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(9000);
console.log('=== url ===', await page.url());

// ★ 不点「新建会话」⇒ 落在上一个会话（被老检测器打断的那一轮所在的会话）
await page.click('css=[contenteditable="true"]', { label: '点输入框' });
await page.waitForTimeout(700);
await page.keyboard.type('请用一句话回答：3+3 等于几。');
await page.waitForTimeout(400);
await page.keyboard.press('Enter');
console.log('=== 已发送（发送前模式', JSON.stringify(readMode()), '）===');
for (let i = 1; i <= 30; i += 1) {
    await page.waitForTimeout(4000);
    const st = await page.evaluate(() => ({ busy: /停止生成/.test(document.body.innerText || ''), len: (document.body.innerText || '').length }));
    if (!st.busy && i >= 3) { console.log(`  静默（轮询 ${i}）`); break; }
}
await page.waitForTimeout(15000); // 给补记留出落盘时间
const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(OUT + '/snapshot-H-触发打断补记.txt', snap, 'utf8');
await page.screenshot({ path: OUT + '/shot-H-触发打断补记.png' });
console.log('=== 发送后模式 ===', JSON.stringify(readMode()));

const after = auditAll();
console.log('=== 开跑后审计行数 ===', after.length, '（新增 ' + (after.length - before.length) + ' 行）');
console.log('=== 新增的审计行 ===');
const seen = new Set(before.map((r) => r.at + '|' + r.sessionId + '|' + r.kind + '|' + r.turnNo));
for (const r of after) {
    const k = r.at + '|' + r.sessionId + '|' + r.kind + '|' + r.turnNo;
    if (seen.has(k)) continue;
    console.log('  ' + new Date(r.at).toISOString().slice(11, 19), r.sessionId, 'turn' + r.turnNo, r.kind, 'verdict=' + r.verdict, 'layer=' + r.layer, 'action=' + r.action, '| ' + String(r.reason).slice(0, 130));
}
console.log('=== 1c959a38 这会话的全部审计行 ===');
for (const r of after.filter((x) => x.sessionId === 'session-1c959a38-96d0-4197-9f3d-8333baa56c3a')) {
    console.log('  ' + new Date(r.at).toISOString().slice(11, 19), 'turn' + r.turnNo, r.kind, 'verdict=' + r.verdict, 'layer=' + r.layer, 'action=' + r.action, '| ' + String(r.reason).slice(0, 130));
}
console.log('=== seen.json ===', wsl(['cat', `${SENT}/seen.json`]).trim() || '(空)');
console.log('=== 错误措辞 ===');
for (const w of ['cannot get required service', 'authentication required', 'TypeError', 'ReferenceError', 'Unhandled']) {
    console.log(' ', w, snap.split('\n').filter((l) => l.includes(w)).length);
}
