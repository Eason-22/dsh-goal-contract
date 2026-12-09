// t63 验证 V4 —— WSL web 实测 A · round-01：先摸清页面结构（不发话）
//
// 判据（本轮只做环境与结构探路）：
//   ① 页面能打开（url / title）
//   ② 能找到「发消息」的输入框与「新建会话」的入口（否则后面几轮无从下手）
//   ③ 页面没有红色错误条（首屏基线）
//   ④ 截图存档
//
// 跑之前必须现读 token：/home/fg/.dsh/storages/dsh-autorestart/access.json
//   wsl.exe -d Ubuntu-22.04 -- cat /home/fg/.dsh/storages/dsh-autorestart/access.json
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-detection-verify';
const fs = await import('node:fs/promises');

const TOKEN = 'n8VbcWmf4_7qhjFbVflVEpF9rantp4YwcMwU4VZtY00';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const task = await taskSpace('goal-contract-sentinel-t63-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(9000);

console.log('=== ① url ===', await page.url());
console.log('=== ① title ===', await page.title());

const snap = await page.snapshot();
await fs.writeFile(OUT + '/snapshot-01-首屏.txt', snap, 'utf8');
console.log('=== ① snapshot 行数 ===', snap.split('\n').length);
console.log('=== ① snapshot 前 50 行 ===');
console.log(snap.split('\n').slice(0, 50).join('\n'));

// 红色错误条：snapshot 里常见的错误措辞 + DOM 里的红色节点
const ERR_WORDS = ['cannot get required service', 'authentication required', 'Unhandled', 'TypeError', 'ReferenceError', '启动失败', '错误'];
console.log('=== ③ 首屏错误措辞命中 ===');
for (const w of ERR_WORDS) {
    const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => x.l.includes(w));
    if (hits.length > 0) console.log('  命中', w, hits.length, '处 →', hits.slice(0, 2).map((h) => 'L' + h.n).join(','));
}

// ② 找输入框与按钮
const ui = await page.evaluate(() => {
    const out = { inputs: [], buttons: [], tabs: [], textareas: 0, contenteditables: 0 };
    for (const el of document.querySelectorAll('textarea')) {
        out.textareas += 1;
        out.inputs.push({ kind: 'textarea', ph: el.getAttribute('placeholder') ?? '', aria: el.getAttribute('aria-label') ?? '', disabled: !!el.disabled });
    }
    for (const el of document.querySelectorAll('[contenteditable="true"]')) {
        out.contenteditables += 1;
        out.inputs.push({ kind: 'contenteditable', ph: el.getAttribute('data-placeholder') ?? el.getAttribute('placeholder') ?? '', aria: el.getAttribute('aria-label') ?? '' });
    }
    for (const el of document.querySelectorAll('input')) {
        out.inputs.push({ kind: 'input', type: el.type, ph: el.getAttribute('placeholder') ?? '', aria: el.getAttribute('aria-label') ?? '' });
    }
    for (const el of document.querySelectorAll('button,[role="button"]')) {
        const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
        if (label === '') continue;
        out.buttons.push({ label, disabled: !!el.disabled });
    }
    for (const el of document.querySelectorAll('[role="tab"]')) {
        out.tabs.push((el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40));
    }
    return out;
});
await fs.writeFile(OUT + '/ui-01-首屏结构.json', JSON.stringify(ui, null, 1), 'utf8');
console.log('=== ② 输入框 ===', JSON.stringify(ui.inputs, null, 1));
console.log('=== ② 按钮（前 40 个）===');
for (const b of ui.buttons.slice(0, 40)) console.log('  ', b.disabled ? '[x] ' : '[ ] ', b.label);
console.log('=== ② 页签 ===', JSON.stringify(ui.tabs));

await page.screenshot({ path: OUT + '/shot-01-首屏.png' });
console.log('=== ④ 截图已存 ===', OUT + '/shot-01-首屏.png');
