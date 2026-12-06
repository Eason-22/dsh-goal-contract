// Round 18 —— 用例④：提交失败时显示中文原因 + 保留已填内容。
// 手法：p1 里填好那张卡 → 另开 p2（同一场会话）把同一条问题答掉（服务端已不在待答清单）
//      → 回到 p1（视图未刷新、卡还在）点提交 → 服务端 404 → 应当显示中文原因、已填内容还在。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web';
const fs = await import('node:fs/promises');

const task = await taskSpace('goal-contract-030-web');
const p1 = task.page('p1');
const URL = 'http://127.0.0.1:5601/';

const readState = (page, probe) => page.evaluate((p) => {
  const whole = document.body?.innerText ?? '';
  const q = p ? document.querySelector(`[data-probe="note-${p}"]`) : null;
  return {
    entryText: ([...document.querySelectorAll('button')]
      .map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim())
      .find((x) => /个问题|待答问题/.test(x)) ?? null),
    submitCount: [...document.querySelectorAll('button')].map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim()).filter((x) => x === '提交').length,
    radio: p ? [...document.querySelectorAll(`[data-probe="radio-${p}"]`)].map((r) => r.checked) : null,
    note: q?.value ?? null,
    errorTexts: (whole.match(/[^\n]*(?:不在待答清单|提交失败|服务端拒绝|已经不在|发不进去)[^\n]*/g) ?? []),
    cardText: p ? (q?.closest('div')?.parentElement?.textContent ?? '').trim().slice(0, 260) : null,
  };
}, probe);

// ── p1：打开浮窗、认卡、填内容 ──────────────────────────────────
const entry = await readState(p1, null);
console.log('p1 入口:', JSON.stringify(entry));
if (entry.submitCount === 0 && entry.entryText) {
  await p1.click(`loc=role:button[name="${entry.entryText}"]`, { label: '打开待答问题清单' });
  await p1.waitForTimeout(2500);
}
const cards = await p1.evaluate(() => {
  const subs = [...document.querySelectorAll('button')]
    .filter((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '提交');
  const out = [];
  subs.forEach((btn, i) => {
    let card = btn.parentElement;
    for (let k = 0; k < 8 && card; k += 1) {
      if (card.querySelector('input[type="radio"]') && card.querySelector('textarea,input[type="text"]')) break;
      card = card.parentElement;
    }
    if (!card) { out.push({ i, ok: false }); return; }
    btn.setAttribute('data-probe', `submit-${i}`);
    card.querySelector('input[type="radio"]')?.setAttribute('data-probe', `radio-${i}`);
    card.querySelector('textarea,input[type="text"]')?.setAttribute('data-probe', `note-${i}`);
    out.push({ i, ok: true, text: (card.textContent ?? '').trim().slice(0, 120) });
  });
  return out;
});
console.log('p1 浮窗卡:', JSON.stringify(cards, null, 2));
const pick = cards.find((c) => c.ok);
if (!pick) throw new Error('浮窗里没有卡');

await p1.click(`[data-probe="radio-${pick.i}"]`, { label: '选一个选项' });
await p1.waitForTimeout(500);
await p1.fill(`[data-probe="note-${pick.i}"]`, '备注：这一条是留着看失败提示的');
await p1.waitForTimeout(400);
console.log('p1 已填:', JSON.stringify(await readState(p1, pick.i)));
await p1.screenshot({ path: `${OUT}/shot-18-p1提交前.png` });

// ── p2：同一场会话，把同一条问题答掉 ──────────────────────────
const p2 = await task.newPage();
await p2.goto(URL);
await p2.waitForTimeout(9000);
const e2 = await readState(p2, null);
console.log('p2 入口:', JSON.stringify(e2));
if (e2.submitCount === 0 && e2.entryText) {
  await p2.click(`loc=role:button[name="${e2.entryText}"]`, { label: '打开待答问题清单' });
  await p2.waitForTimeout(2500);
}
const cards2 = await p2.evaluate(() => {
  const subs = [...document.querySelectorAll('button')]
    .filter((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '提交');
  const out = [];
  subs.forEach((btn, i) => {
    let card = btn.parentElement;
    for (let k = 0; k < 8 && card; k += 1) {
      if (card.querySelector('input[type="radio"]') && card.querySelector('textarea,input[type="text"]')) break;
      card = card.parentElement;
    }
    if (!card) { out.push({ i, ok: false }); return; }
    btn.setAttribute('data-probe', `submit-${i}`);
    card.querySelector('input[type="radio"]')?.setAttribute('data-probe', `radio-${i}`);
    out.push({ i, ok: true, text: (card.textContent ?? '').trim().slice(0, 120) });
  });
  return out;
});
console.log('p2 浮窗卡:', JSON.stringify(cards2, null, 2));
if (cards2.some((c) => c.ok)) {
  const c2 = cards2.find((c) => c.ok);
  await p2.click(`[data-probe="radio-${c2.i}"]`, { label: '在另一个标签页作答' });
  await p2.waitForTimeout(500);
  await p2.click(`[data-probe="submit-${c2.i}"]`, { label: '另一个标签页提交' });
  await p2.waitForTimeout(3000);
  console.log('p2 提交后:', JSON.stringify(await readState(p2, null)));
  await p2.screenshot({ path: `${OUT}/shot-18-p2已作答.png` });
}

// ── 回到 p1：那张卡还在（视图未刷新）→ 点提交 → 应看到中文失败原因 ──
await p1.waitForTimeout(1500);
const still = await p1.evaluate((i) => !!document.querySelector(`[data-probe="submit-${i}"]`), pick.i);
console.log('p1 卡片是否还在:', still);
if (still) {
  await p1.click(`[data-probe="submit-${pick.i}"]`, { label: '提交答案（应失败）' });
  await p1.waitForTimeout(3000);
  const failed = await readState(p1, pick.i);
  console.log('=== p1 提交失败后 ===');
  console.log(JSON.stringify(failed, null, 2));
  await p1.screenshot({ path: `${OUT}/shot-18-提交失败中文原因.png` });
  const snapFail = await p1.snapshot({ scope: 'full_page' });
  await fs.writeFile(`${OUT}/snapshot-18-提交失败中文原因.txt`, snapFail, 'utf8');
  console.log('=== SNAPSHOT 命中行 ===');
  console.log(snapFail.split('\n').filter((l) => /不在待答清单|提交失败|备注|选项|问题/.test(l)).slice(0, 30).join('\n'));
}

// 收掉 p2（自己开的）
await p2.close();
