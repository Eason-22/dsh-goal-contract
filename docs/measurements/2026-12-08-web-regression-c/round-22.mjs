// t90 round-22：让模型**记一笔真欠账**（goal_todo action=owe）⇒ 面板里出现「欠账」行 ⇒ 找「不追究/豁免」控件并真点一次 ⇒ 用插件自己的接口读回状态。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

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
  await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-input="1"]')))) return { sent: false, why: '输入框没找到' };
  await page.fill('[data-t90-input="1"]', msg);
  await page.waitForTimeout(600);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const w = await waitTurn();
  await page.waitForTimeout(1500);
  return { sent: true, w };
}

// ── ① 记一笔真欠账（先切回「对话」页签，否则输入框尺寸为 0）──
console.log('=== ① goal_todo(owe) 记一笔欠账 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '对话');
  if (el) el.setAttribute('data-t90-conv', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-conv="1"]'))) {
  await page.click('[data-t90-conv="1"]', { label: '对话页签' });
  await page.waitForTimeout(3000);
}
const r = await sendMsg('请用目标契约插件的 goal_todo 工具记一笔欠账：action=owe，type 写 promise，content 写「t90 实测：把 web 端实测记录归档」，evidence 写「原话：t90 这轮实测记录先放着，回头归档」。记完把工具返回的原文整段贴出来。');
console.log('回合:', JSON.stringify(r));
const s = await saveSnap(page, 'snapshot-38-owe.txt');
await page.screenshot({ path: `${OUT}/shot-40-owe.png` });

// ── ② 打开面板找欠账行与豁免控件 ──
console.log('=== ② 打开面板找欠账/豁免 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
  if (el) el.setAttribute('data-t90-tab', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-tab="1"]'))) {
  await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
  await page.waitForTimeout(4000);
}
const found = await page.evaluate(() => {
  const t = document.body.innerText;
  const i = t.indexOf('未完结事项');
  const j = t.indexOf('欠账');
  // 悬停第一行待定/欠账，看按钮是否出现
  const row = [...document.querySelectorAll('div,li')].find((e) => /欠账|待定/.test(e.innerText || '') && (e.innerText || '').length < 300 && (e.innerText || '').length > 20);
  if (row) row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  const buttons = [...document.querySelectorAll('button,[role="button"]')]
    .map((b, n) => ({ n, label: (b.getAttribute('aria-label') || '').slice(0, 70), text: (b.textContent || '').trim().slice(0, 24),
      visible: !!(b.offsetParent || b.getClientRects().length) }))
    .filter((b) => /欠账|不追究|豁免|销掉|清掉|新增|待定/.test(b.label + b.text));
  return {
    hasDebtWord: /欠账/.test(t),
    pending: i >= 0 ? t.slice(i, i + 500) : '(没有未完结事项)',
    debtChunk: j >= 0 ? t.slice(Math.max(0, j - 80), j + 500) : '(页面正文里没有「欠账」二字)',
    buttons,
  };
});
console.log('=== 面板里有「欠账」二字:', found.hasDebtWord);
console.log('=== 未完结事项区 ===\n' + found.pending);
console.log('=== 欠账附近 ===\n' + found.debtChunk);
console.log('=== 欠账类按钮 ===', JSON.stringify(found.buttons, null, 1));
await save('debts-22-欠账区.json', JSON.stringify(found, null, 2));
await saveSnap(page, 'snapshot-39-欠账区.txt');
await page.screenshot({ path: `${OUT}/shot-41-欠账区.png` });

// ── ③ 悬停后再扫一遍豁免控件 ──
const waive = await page.evaluate(() => {
  const out = [];
  let i = 0;
  for (const b of document.querySelectorAll('button,[role="button"]')) {
    const l = (b.getAttribute('aria-label') || '');
    const tx = (b.textContent || '').trim();
    if (/不追究|豁免|销掉|清掉/.test(l + ' ' + tx)) { b.setAttribute('data-t90-waive', String(i)); out.push({ i, label: l.slice(0, 70), text: tx.slice(0, 20), vis: !!(b.offsetParent || b.getClientRects().length) }); }
    i += 1;
  }
  return out;
});
console.log('=== 豁免类控件 ===', JSON.stringify(waive, null, 1));
if (waive.length) {
  const target = waive.find((w) => w.vis) || waive[0];
  await page.evaluate((idx) => document.querySelector(`[data-t90-waive="${idx}"]`).click(), target.i);
  await page.waitForTimeout(4000);
  const after = await page.evaluate(() => {
    const t = document.body.innerText;
    const i = t.indexOf('未完结事项');
    return { chunk: i >= 0 ? t.slice(i, i + 600) : t.slice(0, 600), waived: /已豁免|不追究|豁免/.test(t) };
  });
  console.log('=== 点之后 ===\n' + after.chunk);
  console.log('出现豁免字样:', after.waived);
  await save('debts-22-豁免之后.txt', after.chunk);
  await saveSnap(page, 'snapshot-40-豁免之后.txt');
  await page.screenshot({ path: `${OUT}/shot-42-豁免之后.png` });
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
