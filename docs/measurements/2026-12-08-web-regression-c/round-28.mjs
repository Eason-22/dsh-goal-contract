// t90 round-28：p2 新会话里 —— declare（标记 t90V6-L）→ goal_todo(owe) 记一笔真欠账 → 面板里找欠账行与「不追究/豁免」控件并真点一次。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const pages = await task.pages();
const page = pages.find((p) => p.label === 'p2') || task.page('p1');
console.log('=== 用页面', page.label);

const isBusy = () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .some((x) => (x.getAttribute('aria-label') || '').includes('停止生成')));
async function waitTurn(maxMs = 300000) {
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) { if (await isBusy()) break; await page.waitForTimeout(1000); }
  const s = Date.now();
  while (Date.now() - s < maxMs) { if (!(await isBusy())) return { ok: true, ms: Date.now() - s }; await page.waitForTimeout(2000); }
  return { ok: false, ms: Date.now() - s };
}
async function sendMsg(msg) {
  // ★ 新会话的输入框标签是「描述你想要构建的内容…」，老会话是「发消息或创建任务…」⇒ 宽松找
  const ok = await page.evaluate(() => {
    const el = [...document.querySelectorAll('[role="textbox"],textarea')]
      .find((e) => /发消息|描述你想要构建/.test(e.getAttribute('aria-label') || '')
        && (e.offsetParent || e.getClientRects().length));
    if (!el) return false;
    el.setAttribute('data-t90-input', '1');
    return true;
  });
  if (!ok) return { sent: false, why: '找不到可见的输入框' };
  await page.fill('[data-t90-input="1"]', msg);
  await page.waitForTimeout(600);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const w = await waitTurn();
  await page.waitForTimeout(1500);
  return { sent: true, w };
}

// ── ① declare ──
console.log('=== ① declare（标记 t90V6-L）===');
const r1 = await sendMsg('请用目标契约插件的 goal_lifecycle 工具 declare 一个目标契约（只声明一次）：objective 是「t90V6-L」；验收点两条：「node -v 能输出版本号」「插件面板的三列能打开」。把返回原文整段贴出来。');
console.log('declare:', JSON.stringify(r1));
const s1 = await saveSnap(page, 'snapshot-48-declare.txt');
await page.screenshot({ path: `${OUT}/shot-50-declare.png` });
for (const h of (await import('./lib.mjs')).hits(s1, '目标契约已声明', 3)) console.log(`  L${h.n}: ${h.l.slice(0, 180)}`);

// ── ② owe 一笔真欠账 ──
console.log('=== ② goal_todo(owe) ===');
const r2 = await sendMsg('请用目标契约插件的 goal_todo 工具记一笔欠账：action=owe，type 写 promise，content 写「t90 实测：把 web 端实测记录归档」，evidence 写「原话：t90 这轮实测记录先放着，回头归档」。把返回原文整段贴出来。');
console.log('owe:', JSON.stringify(r2));
const s2 = await saveSnap(page, 'snapshot-49-owe.txt');
await page.screenshot({ path: `${OUT}/shot-51-owe.png` });
for (const h of (await import('./lib.mjs')).hits(s2, '欠账', 5)) console.log(`  L${h.n}: ${h.l.slice(0, 200)}`);

// ── ③ 面板：找欠账行 + 豁免控件 ──
console.log('=== ③ 面板找欠账/豁免 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
  if (el) el.setAttribute('data-t90-tab', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-tab="1"]'))) {
  await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
  await page.waitForTimeout(4500);
}
const found = await page.evaluate(() => {
  const t = document.body.innerText;
  let box = null;
  for (const d of document.querySelectorAll('div,section')) {
    if ((d.innerText || '').includes('未完结事项')) { if (!box || d.innerText.length < box.innerText.length) box = d; }
  }
  // 悬停第一行（有些控件是 hover 才出现的）
  const row = box ? [...box.querySelectorAll('div,li')].find((e) => (e.innerText || '').length > 20 && (e.innerText || '').length < 260) : null;
  if (row) row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  const all = [...document.querySelectorAll('button,[role="button"]')].map((b, n) => ({
    n, label: (b.getAttribute('aria-label') || '').slice(0, 70), text: (b.textContent || '').trim().slice(0, 22),
    vis: !!(b.offsetParent || b.getClientRects().length),
  }));
  return {
    pending: box ? (box.innerText || '').replace(/\s+/g, ' ').slice(0, 700) : '(没有未完结事项列)',
    debtButtons: all.filter((b) => /欠账|不追究|豁免|销掉|清掉|新增/.test(b.label + b.text)),
    allLabels: all.filter((b) => b.vis).map((b) => b.label || b.text).slice(0, 40),
  };
});
console.log('=== 未完结事项列 ===\n' + found.pending);
console.log('=== 欠账/豁免类按钮 ===', JSON.stringify(found.debtButtons, null, 1));
console.log('=== 页面里可见按钮（前 40）===');
console.log(JSON.stringify(found.allLabels, null, 1));
await save('debts-28-欠账区.json', JSON.stringify(found, null, 2));
await saveSnap(page, 'snapshot-50-欠账区.txt');
await page.screenshot({ path: `${OUT}/shot-52-欠账区.png` });
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
