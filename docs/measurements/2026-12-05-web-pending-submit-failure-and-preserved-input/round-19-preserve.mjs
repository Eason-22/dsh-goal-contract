// Round 19 —— 用例④的另一半：提交失败后**已填内容要保留**（选项仍勾着、备注字还在）。
// 读法不靠 data-probe（React 重渲染会抹掉），改成每次都从「提交」按钮往上找那张卡。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web';
const fs = await import('node:fs/promises');

const task = await taskSpace('goal-contract-030-web');
const page = task.page('p1');

const cardOf = (pg) => pg.evaluate(() => {
  const btn = [...document.querySelectorAll('button')]
    .find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '提交');
  if (!btn) return { hasCard: false };
  let card = btn.parentElement;
  for (let k = 0; k < 8 && card; k += 1) {
    if (card.querySelector('textarea,input[type="text"]')) break;
    card = card.parentElement;
  }
  if (!card) return { hasCard: false, why: 'no-card' };
  const note = card.querySelector('textarea,input[type="text"]');
  return {
    hasCard: true,
    radioChecked: [...card.querySelectorAll('input[type="radio"]')].map((r) => r.checked),
    noteValue: note?.value ?? null,
    notePlaceholder: note?.getAttribute('placeholder') ?? null,
    cardText: (card.textContent ?? '').trim().slice(0, 300),
  };
});

// ① 确保浮窗开着
const entry = await page.evaluate(() => ([...document.querySelectorAll('button')]
  .map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim())
  .find((x) => /个问题|待答问题/.test(x)) ?? null));
let card = await cardOf(page);
if (!card.hasCard && entry) {
  await page.click(`loc=role:button[name="${entry}"]`, { label: '打开待答问题清单' });
  await page.waitForTimeout(2500);
  card = await cardOf(page);
}
console.log('=== 浮窗卡 ===', JSON.stringify(card, null, 2));

// ② 填：勾第一个选项 + 写备注（用 placeholder 定位，不靠临时属性）
const filled = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')]
    .find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '提交');
  let c = btn?.parentElement;
  for (let k = 0; k < 8 && c; k += 1) { if (c.querySelector('textarea,input[type="text"]')) break; c = c.parentElement; }
  if (!c) return { ok: false };
  const radio = c.querySelector('input[type="radio"]');
  const note = c.querySelector('textarea,input[type="text"]');
  if (radio) radio.click();
  if (note) {
    note.focus();
    note.value = '备注：这条留着看失败提示还在不在';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    note.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return { ok: true, radioFound: !!radio, noteFound: !!note };
});
console.log('=== 填入 ===', JSON.stringify(filled));
await page.waitForTimeout(800);
console.log('=== 填完（提交前）===', JSON.stringify(await cardOf(page), null, 2));
await page.screenshot({ path: `${OUT}/shot-19-提交前.png` });

// ③ 点提交（服务端已拒 → 失败态）
await page.click('loc=role:button[name="提交"]', { label: '提交答案（应失败）' });
await page.waitForTimeout(3000);

const after = await cardOf(page);
const errs = await page.evaluate(() => {
  const whole = document.body?.innerText ?? '';
  return (whole.match(/[^\n]*(?:不在待答清单|提交失败|服务端拒绝|已经不在|发不进去)[^\n]*/g) ?? []);
});
console.log('=== 提交失败后：卡片状态 ===', JSON.stringify(after, null, 2));
console.log('=== 提交失败后：中文原因 ===', JSON.stringify(errs, null, 2));
await page.screenshot({ path: `${OUT}/shot-19-提交失败后内容保留.png` });

const snap = await page.snapshot({ scope: 'full_page' });
await fs.writeFile(`${OUT}/snapshot-19-提交失败后内容保留.txt`, snap, 'utf8');
console.log('=== SNAPSHOT 命中行 ===');
console.log(snap.split('\n').filter((l) => /不在待答清单|备注|提交|选项|上午|方案|时段|装的是/.test(l)).slice(0, 30).join('\n'));
