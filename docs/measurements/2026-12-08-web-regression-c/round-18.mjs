// t90 round-18：把答案**发出去**（发送消息）→ 核对铃铛/待答状态是否变成「已回答」；顺带记这条会话的账本条数。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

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

console.log('=== 发送前：铃铛标签 ===');
const before = await page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .map((b) => (b.getAttribute('aria-label') || '')).filter((l) => /待答|提问|回答/.test(l)));
console.log(JSON.stringify(before, null, 1));

// 输入框里已经有答案（上一轮填的），直接发送
const has = await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="textbox"],textarea')]
    .find((e) => (e.getAttribute('aria-label') || '').startsWith('发消息'));
  return el ? (el.innerText || el.value || '').slice(0, 120) : null;
});
console.log('输入框内容:', JSON.stringify(has));

if (has && has.includes('新判定')) {
  await page.evaluate(() => {
    const b = document.querySelector('[aria-label="发送消息"]');
    if (b) b.setAttribute('data-t90-send', '1');
  });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-send="1"]'))) {
    await page.click('[data-t90-send="1"]', { label: '发送消息按钮' });
    const w = await waitTurn();
    console.log('回合:', JSON.stringify(w));
  }
} else {
  console.log('★ 输入框里没有答案了 —— 重新填一次');
  await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-input="1"]'))) {
    await page.fill('[data-t90-input="1"]', '当前检测档位是「新判定」（active）。');
    await page.waitForTimeout(400);
    await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
    const w = await waitTurn();
    console.log('回合:', JSON.stringify(w));
  }
}

await page.waitForTimeout(3000);
const after = await page.evaluate(() => {
  const t = document.body.innerText;
  const bells = [...document.querySelectorAll('button,[role="button"]')]
    .map((b) => (b.getAttribute('aria-label') || '')).filter((l) => /待答|提问|回答/.test(l));
  const i = t.indexOf('待答问题');
  return {
    bells,
    chunk: i >= 0 ? t.slice(i, i + 500) : '(页面里没有「待答问题」字样)',
    hasPending: /待答问题/.test(t),
    answeredWords: /已全部回答|已回答/.test(t),
  };
});
console.log('=== 发送后：铃铛标签 ===', JSON.stringify(after.bells, null, 1));
console.log('=== 发送后：待答区附近 ===\n' + after.chunk);
console.log('页面还有「待答问题」区块:', after.hasPending, '| 出现「已回答/已全部回答」:', after.answeredWords);
await save('answer-18-发送后.json', JSON.stringify(after, null, 2));
await saveSnap(page, 'snapshot-31-答案已发出.txt');
await page.screenshot({ path: `${OUT}/shot-33-答案已发出.png` });
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
