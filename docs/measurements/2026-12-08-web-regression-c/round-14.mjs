// t90 round-14：**legacy 放最后单独跑** —— 切到老判定 → 跑一个真实回合 → 用插件自己的路由/审计取证 → 切回新判定并读盘确认复原。
import { OUT, SPACE, saveSnap, save, hits, scanErrors, DUMP_TEXT } from './lib.mjs';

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

// 用**插件自己的路由**读档位（不猜、不看 UI 文案）
const readMode = () => page.evaluate(async () => {
  try {
    const r = await fetch('api/dsh-goal-contract/sentinel');
    if (!r || r.ok !== true) return { ok: false, status: r ? r.status : 'no-response' };
    return { ok: true, body: await r.json() };
  } catch (e) { return { ok: false, error: String(e) }; }
});

async function openSettings() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="打开设置"]');
    if (el) el.setAttribute('data-t90-settings', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-settings="1"]')))) return false;
  await page.click('[data-t90-settings="1"]', { label: '设置按钮' });
  await page.waitForTimeout(7000);
  return true;
}
async function clickModeButton(word) {
  const found = await page.evaluate((w) => {
    let card = null;
    for (const d of document.querySelectorAll('div,section')) {
      const t = d.innerText || '';
      if (t.includes('新判定') && t.includes('老判定')) { if (!card || d.innerText.length < card.innerText.length) card = d; }
    }
    if (!card) return { ok: false, why: '找不到检测器卡' };
    const b = [...card.querySelectorAll('button,[role="button"]')]
      .find((x) => (x.textContent || '').includes(w) || (x.getAttribute('aria-label') || '').includes(w));
    if (!b) return { ok: false, why: `卡里没有「${w}」按钮` };
    b.setAttribute('data-t90-mode', '1');
    return { ok: true, text: (b.textContent || '').trim().slice(0, 30) };
  }, word);
  if (!found.ok) return found;
  await page.click('[data-t90-mode="1"]', { label: '检测器模式按钮' });
  await page.waitForTimeout(4000);
  return found;
}
async function backToPanel() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="返回目标面板"]');
    if (el) el.setAttribute('data-t90-back', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-back="1"]')))) return false;
  await page.click('[data-t90-back="1"]', { label: '返回目标面板' });
  await page.waitForTimeout(3000);
  return true;
}

console.log('=== ① 开跑前档位（插件自己的 GET 路由）===');
const m0 = await readMode();
console.log(JSON.stringify(m0));
await save('legacy-14-读数.json', JSON.stringify({ m0 }, null, 2));

console.log('=== ② 设置页 → 切到老判定 ===');
console.log('打开设置:', await openSettings());
const c1 = await clickModeButton('切到老判定');
console.log('点按钮:', JSON.stringify(c1));
const m1 = await readMode();
console.log('切后档位（插件路由读）:', JSON.stringify(m1));
const cardTxt = await page.evaluate(() => {
  const t = document.body.innerText; const i = t.indexOf('检测器');
  return i >= 0 ? t.slice(i, i + 320) : '(页面正文里没有「检测器」)';
});
console.log('=== 卡上文案 ===\n' + cardTxt);
await saveSnap(page, 'snapshot-28-老判定.txt');
await page.screenshot({ path: `${OUT}/shot-29-老判定.png` });

console.log('=== ③ 回面板，跑一个真实回合（取证靠审计行的 mode）===');
console.log('回面板:', await backToPanel());
// ★ 切回「对话」页签，否则输入框尺寸为 0（面板打开时 composer 不渲染）
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '对话');
  if (el) el.setAttribute('data-t90-conv', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-conv="1"]'))) {
  await page.click('[data-t90-conv="1"]', { label: '对话页签' });
  await page.waitForTimeout(3000);
}
await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
if (await page.evaluate(() => !!document.querySelector('[data-t90-input="1"]'))) {
  await page.fill('[data-t90-input="1"]', '请只回一句：老判定档位下的普通回合。不调用任何工具。');
  await page.waitForTimeout(500);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const w = await waitTurn();
  console.log('回合结束:', JSON.stringify(w));
} else {
  console.log('★ 输入框没找到 —— 这回合没发出去（记未证）');
}
await saveSnap(page, 'snapshot-29-老判定回合.txt');
await page.screenshot({ path: `${OUT}/shot-30-老判定回合.png` });

console.log('=== ④ 切回新判定并读盘确认复原 ===');
console.log('打开设置:', await openSettings());
const c2 = await clickModeButton('切到新判定');
console.log('点按钮:', JSON.stringify(c2));
const m2 = await readMode();
console.log('复原后档位（插件路由读）:', JSON.stringify(m2));
await saveSnap(page, 'snapshot-30-复原.txt');
await page.screenshot({ path: `${OUT}/shot-31-复原.png` });
await save('legacy-14-读数.json', JSON.stringify({ m0, m1, m2 }, null, 2));

console.log('=== ⑤ 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
