// t90 round-24：页面 reload（会话在服务端，不会丢）→ 确认 composer 恢复 → 若恢复就记欠账并找豁免控件。
import { OUT, URL, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

console.log('=== reload 页面 ===');
await page.reload();
await page.waitForTimeout(12000);
console.log('url =', await page.url());
console.log('title =', await page.title());

const st = await page.evaluate(() => {
  const tb = [...document.querySelectorAll('[role="textbox"]')].find((e) => (e.getAttribute('aria-label') || '').startsWith('发消息'));
  const r = tb ? tb.getBoundingClientRect() : null;
  return {
    composer: tb ? { rect: [Math.round(r.width), Math.round(r.height)], vis: !!(tb.offsetParent || tb.getClientRects().length) } : '(没有 composer)',
    tabs: [...document.querySelectorAll('[role="tab"]')].map((e) => ({ t: (e.textContent || '').trim(), sel: e.getAttribute('aria-selected') })),
    goal: (document.body.innerText.match(/当前目标：[^\n]{0,60}/g) || []).slice(0, 2),
    approval: /等待审批/.test(document.body.innerText),
  };
});
console.log('=== reload 后状态 ===', JSON.stringify(st, null, 1));
await saveSnap(page, 'snapshot-42-reload后.txt');
await page.screenshot({ path: `${OUT}/shot-44-reload后.png` });

// ── 记一笔欠账（composer 可用才做）──
if (st.composer && st.composer.rect[0] > 0) {
  console.log('=== goal_todo(owe) ===');
  const isBusy = () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
    .some((x) => (x.getAttribute('aria-label') || '').includes('停止生成')));
  await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
  await page.fill('[data-t90-input="1"]', '请用目标契约插件的 goal_todo 工具记一笔欠账：action=owe，type 写 promise，content 写「t90 实测：把 web 端实测记录归档」，evidence 写「原话：t90 这轮实测记录先放着，回头归档」。记完把工具返回的原文整段贴出来。');
  await page.waitForTimeout(600);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const t0 = Date.now();
  while (Date.now() - t0 < 300000) { if (!(await isBusy())) break; await page.waitForTimeout(2000); }
  await page.waitForTimeout(2000);
  await saveSnap(page, 'snapshot-43-owe.txt');
  await page.screenshot({ path: `${OUT}/shot-45-owe.png` });
  console.log('owe 回合完成');
} else {
  console.log('★ composer 仍不可用 —— 欠账组这步记未证');
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
