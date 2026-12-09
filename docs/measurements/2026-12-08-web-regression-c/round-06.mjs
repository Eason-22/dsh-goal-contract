// t90 round-06：goal_contract(skip) + goal_todo(owe/settle) + goal_query(history/debts)。
// skip/queue 只在「这一轮用户发话被闸挂起」时才有待处理路由 ⇒ 本轮用一句挂不上验收条的话把闸拉起来。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const MSG = '桌面端的回归先不追了，这轮只测 web。'
  + '请依次调用目标契约插件的工具，每次调用后把返回原文整段贴出来：'
  + '① goal_contract，action=skip，reason 写「桌面端不在本轮范围」；'
  + '② goal_todo，action=owe，type 写 promise，content 写「t90：把 web 端实测记录归档」，evidence 写「原话：t90 这轮实测记录先放着，回头归档」；'
  + '③ goal_todo，action=settle，id 用上一步返回的欠账 id，how 写 done；'
  + '④ goal_query，what=history；'
  + '⑤ goal_query，what=debts。';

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

await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
await page.fill('[data-t90-input="1"]', MSG);
await page.waitForTimeout(600);
await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
const w = await waitTurn();
console.log('=== 回合结束 ===', JSON.stringify(w));

await page.waitForTimeout(1500);
const snap = await saveSnap(page, 'snapshot-08-skip-todo-query.txt');
await page.screenshot({ path: `${OUT}/shot-08-skip-todo-query.png` });

for (const kw of ['skip', 'goal_todo', 'owe', 'settle', 'history', 'debts', '待处理的路由', '归档']) {
  const h = hits(snap, kw, 5);
  if (h.length) {
    console.log(`-- 「${kw}」命中 ${h.length} 处 --`);
    for (const x of h) console.log(`  L${x.n}: ${x.l.slice(0, 320)}`);
  }
}
console.log('=== 错误条扫描 ===', JSON.stringify(scanErrors(snap)));
