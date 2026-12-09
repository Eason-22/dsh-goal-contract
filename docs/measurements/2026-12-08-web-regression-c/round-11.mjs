// t90 round-11：侧栏欠账/豁免控件 + goal_ask 提问与作答 + 老判定下的一个回合（看审计里的 mode）。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

const isBusy = () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .some((x) => (x.getAttribute('aria-label') || '').includes('停止生成')));
async function waitTurn(maxMs = 240000) {
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) { if (await isBusy()) break; await page.waitForTimeout(1000); }
  const s = Date.now();
  while (Date.now() - s < maxMs) { if (!(await isBusy())) return { ok: true, ms: Date.now() - s }; await page.waitForTimeout(2000); }
  return { ok: false, ms: Date.now() - s };
}
async function sendMsg(msg, label) {
  await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-input="1"]')))) return { sent: false, why: '输入框没找到' };
  await page.fill('[data-t90-input="1"]', msg);
  await page.waitForTimeout(500);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const w = await waitTurn();
  await page.waitForTimeout(1200);
  return { sent: true, w, label };
}

// ── A. 侧栏：欠账 / 豁免 ──
console.log('=== A. 打开侧边栏 ===');
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label="打开侧边栏"]');
  if (el) el.setAttribute('data-t90-side', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-side="1"]'))) {
  await page.click('[data-t90-side="1"]', { label: '打开侧边栏' });
  await page.waitForTimeout(3500);
}
const side = await page.evaluate(() => {
  const t = document.body.innerText;
  const btns = [...document.querySelectorAll('button,[role="button"]')]
    .map((b) => ({ label: (b.getAttribute('aria-label') || '').slice(0, 70), text: (b.textContent || '').trim().slice(0, 30) }))
    .filter((b) => /欠账|追究|豁免|销掉|清掉|新增|待定/.test(b.label + b.text));
  return { hasDebt: t.includes('欠账'), hasWaive: t.includes('不追究') || t.includes('豁免'), buttons: btns, text: t.slice(0, 2500) };
});
console.log('=== 侧栏 ===', JSON.stringify({ hasDebt: side.hasDebt, hasWaive: side.hasWaive, buttons: side.buttons }, null, 1));
await save('sidebar-11-侧栏.txt', side.text);
await saveSnap(page, 'snapshot-19-侧栏.txt');
await page.screenshot({ path: `${OUT}/shot-20-侧栏.png` });
console.log('=== 侧栏错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));

// 关掉侧栏
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label="收起侧边栏"],button[aria-label="关闭侧边栏"]');
  if (el) el.setAttribute('data-t90-sideclose', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-sideclose="1"]'))) {
  await page.click('[data-t90-sideclose="1"]', { label: '收起侧边栏' });
  await page.waitForTimeout(1500);
}

// ── B. goal_ask：挂一个问题 ──
console.log('=== B. goal_ask ===');
const r1 = await sendMsg('请用目标契约插件的 goal_ask 工具挂一个问题（只挂一个，问题写「t90 实测：老判定下请确认当前检测档位」），不要自己回答，等用户来答。挂完把返回原文整段贴出来。', 'goal_ask');
console.log('=== goal_ask 回合 ===', JSON.stringify(r1));
const snapAsk = await saveSnap(page, 'snapshot-20-goal_ask.txt');
await page.screenshot({ path: `${OUT}/shot-21-goal_ask.png` });
for (const h of hits(snapAsk, 'goal_ask', 6)) console.log(`  L${h.n}: ${h.l.slice(0, 220)}`);

// ── C. 提问抽屉（这时候该有一个待答问题）──
console.log('=== C. 提问抽屉 ===');
const bell2 = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('待答问题'));
  if (!b) return { found: false };
  b.setAttribute('data-t90-bell', '1');
  return { found: true, label: (b.getAttribute('aria-label') || '').slice(0, 90) };
});
console.log('=== 提问按钮 ===', JSON.stringify(bell2));
if (bell2.found) {
  await page.click('[data-t90-bell="1"]', { label: '提问铃铛' });
  await page.waitForTimeout(3000);
  const drawer = await page.evaluate(() => {
    const t = document.body.innerText;
    const i = t.indexOf('待答问题');
    const inputs = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')]
      .map((e) => ({ tag: e.tagName, role: e.getAttribute('role') || '', aria: (e.getAttribute('aria-label') || '').slice(0, 70), ph: e.getAttribute('placeholder') || '', visible: !!(e.offsetParent || e.getClientRects().length) }))
      .filter((x) => x.visible);
    return { chunk: i >= 0 ? t.slice(i, i + 800) : t.slice(0, 800), inputs };
  });
  console.log('=== 抽屉内容 ===\n' + drawer.chunk);
  console.log('=== 抽屉里的可填元素 ===', JSON.stringify(drawer.inputs, null, 1));
  await saveSnap(page, 'snapshot-21-提问抽屉-有待答.txt');
  await page.screenshot({ path: `${OUT}/shot-22-提问抽屉-有待答.png` });
}

// ── D. 老判定下的一个普通回合（看审计里 mode=legacy）──
console.log('=== D. 老判定下的一个回合 ===');
const r2 = await sendMsg('请只回复一句：老判定档位已确认。不��调用任何工具。', 'legacy 回合');
console.log('=== 回合 ===', JSON.stringify(r2));
await saveSnap(page, 'snapshot-22-老判定回合.txt');
await page.screenshot({ path: `${OUT}/shot-23-老判定回合.png` });
console.log('=== 最终错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
