// Round 17 —— 用例④（提交失败：中文原因 + 保留已填内容）＋ 用例①的「已撤销的不出现」。
// 手法：浮窗里逐张卡列出（题目 ↔ 提交按钮）→ 填其中一张 → 让 agent 撤销那条问题
//      → 服务端已不在待答清单、客户端视图未刷新 → 点那张卡的提交 → 看中文失败原因与已填内容。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.work/release-030/web';
const fs = await import('node:fs/promises');

const task = await taskSpace('goal-contract-030-web');
const page = task.page('p1');

// ① 确保浮窗是开的
let entry = await page.evaluate(() => ([...document.querySelectorAll('button')]
  .map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim())
  .find((x) => /个问题|待答问题/.test(x)) ?? null));
let submitCount = await page.evaluate(() => [...document.querySelectorAll('button')]
  .filter((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '提交').length);
if (submitCount === 0 && entry) {
  await page.click(`loc=role:button[name="${entry}"]`, { label: '打开待答问题清单' });
  await page.waitForTimeout(2500);
}
console.log('入口:', entry, '提交按钮数:', submitCount);

// ② 逐张卡列出（题目 ↔ 它的提交按钮）
const cards = await page.evaluate(() => {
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
    const radio = card.querySelector('input[type="radio"]');
    const note = card.querySelector('textarea,input[type="text"]');
    radio?.setAttribute('data-probe', `radio-${i}`);
    note?.setAttribute('data-probe', `note-${i}`);
    out.push({ i, ok: true, text: (card.textContent ?? '').trim().slice(0, 200) });
  });
  return out;
});
console.log('=== 浮窗里的卡 ===');
console.log(JSON.stringify(cards, null, 2));

// ③ 挑一张（优先「演练安排在哪个时段」，否则第一张）
const pick = cards.find((c) => c.ok && c.text.includes('演练安排在哪个时段')) ?? cards.find((c) => c.ok);
if (!pick) throw new Error('浮窗里没有卡');
console.log('选中第', pick.i, '张卡：', pick.text);

// ④ 填这张卡
await page.click(`[data-probe="radio-${pick.i}"]`, { label: '选一个选项' });
await page.waitForTimeout(500);
await page.fill(`[data-probe="note-${pick.i}"]`, '备注：先只跑浮窗用例');
await page.waitForTimeout(400);
const filled = await page.evaluate((i) => ({
  radio: [...document.querySelectorAll(`[data-probe="radio-${i}"]`)].map((r) => r.checked),
  note: document.querySelector(`[data-probe="note-${i}"]`)?.value ?? null,
}), pick.i);
console.log('=== 已填 ===', JSON.stringify(filled));
await page.screenshot({ path: `${OUT}/shot-17-提交前.png` });

// ⑤ 让 agent 撤销这条问题
const boxSel = await page.evaluate(() => {
  const list = [...document.querySelectorAll('[role="textbox"]')].filter((n) => n.offsetParent !== null);
  if (list.length !== 1) return null;
  const cls = (list[0].className || '').trim().split(/\s+/).filter(Boolean);
  return cls.length ? `[role="textbox"].${cls[0]}` : '[role="textbox"]';
});
await page.fill(boxSel, [
  '请调用 goal_ask 工具，只作废、不提问：voidCallIds 里填你挂起「',
  pick.text.includes('演练安排在哪个时段') ? '演练安排在哪个时段' : '第三个问题：请确认演练范围',
  '」那条问题的 callId（从你之前的 goal_ask 回执里取），questions 不要传。',
  '只调 goal_ask 工具，把回执贴出来。',
].join('\n'));
await page.waitForTimeout(400);
await page.click('loc=css:button[aria-label="发送消息"]', { label: '发送消息' });
await page.waitForFunction(() => /作废|撤销/.test(document.body?.innerText ?? ''), undefined, { timeout: 300000 }).catch(() => console.log('[warn] 等不到作废回执'));
await page.waitForTimeout(3500);

const stillThere = await page.evaluate((i) => !!document.querySelector(`[data-probe="submit-${i}"]`), pick.i);
console.log('=== 撤销后卡片是否还在 ===', stillThere);
await page.screenshot({ path: `${OUT}/shot-17-撤销后未刷新.png` });

// ⑥ 点那张卡的提交 → 失败态
if (stillThere) {
  await page.click(`[data-probe="submit-${pick.i}"]`, { label: '提交答案' });
  await page.waitForTimeout(3000);
  const failed = await page.evaluate((i) => {
    const whole = document.body?.innerText ?? '';
    return {
      radio: [...document.querySelectorAll(`[data-probe="radio-${i}"]`)].map((r) => r.checked),
      note: document.querySelector(`[data-probe="note-${i}"]`)?.value ?? null,
      errorTexts: (whole.match(/[^\n]*(?:不在待答清单|提交失败|服务端拒绝|已经不在|发不进去)[^\n]*/g) ?? []),
      cardText: document.querySelector(`[data-probe="note-${i}"]`)?.closest('div')?.parentElement?.textContent?.trim().slice(0, 400) ?? null,
    };
  }, pick.i);
  console.log('=== 提交失败后 ===');
  console.log(JSON.stringify(failed, null, 2));
  await page.screenshot({ path: `${OUT}/shot-17-提交失败中文原因.png` });
  const snapFail = await page.snapshot({ scope: 'full_page' });
  await fs.writeFile(`${OUT}/snapshot-17-提交失败中文原因.txt`, snapFail, 'utf8');
  console.log('=== SNAPSHOT 命中行 ===');
  console.log(snapFail.split('\n').filter((l) => /不在待答清单|提交失败|备注|上午|方案|时段/.test(l)).slice(0, 30).join('\n'));
}

// ⑦ 刷新：已撤销的那条不该再出现
await page.reload();
await page.waitForTimeout(9000);
const afterReload = await page.evaluate(() => {
  const whole = document.body?.innerText ?? '';
  return {
    entryText: ([...document.querySelectorAll('button')]
      .map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim())
      .find((x) => /个问题|待答问题/.test(x)) ?? null),
    pendingLabelInPopup: whole.includes('演练安排在哪个时段'),
  };
});
console.log('=== 刷新后 ===', JSON.stringify(afterReload, null, 2));
await page.screenshot({ path: `${OUT}/shot-17-刷新后.png` });
