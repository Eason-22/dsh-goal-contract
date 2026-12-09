// t90 round-04：让模型**自己**调用 goal_lifecycle(declare) + goal_claim + goal_query(status)。
// 触发＝网页输入框发消息；痕迹＝插件自己写的账本 + snapshot 里的工具调用芯片。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const MSG = '请依次调用目标契约插件的这三个工具，每次调用后把工具返回的原文整段贴出来，中间不要做别的事：'
  + '① goal_lifecycle，action=declare，声明目标契约：objective 是「在 WSL web 实例上回归既有功能」，'
  + '验收点两条：「node -v 能输出版本号」「插件面板的三列能打开」；'
  + '② goal_claim，reason 写「t90 web 实测：声明目标」；'
  + '③ goal_query，what=status，查当前进度。';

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

console.log('=== 定位输入框 ===');
await page.evaluate(() => {
  const el = document.querySelector('[role="textbox"]');
  if (el) el.setAttribute('data-t90-input', '1');
});
const ok = await page.evaluate(() => !!document.querySelector('[data-t90-input="1"]'));
console.log('输入框定位:', ok);

await page.fill('[data-t90-input="1"]', MSG);
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/shot-06-消息已填.png` });
console.log('=== 发送 ===');
await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
const w = await waitTurn();
console.log('=== 回合结束 ===', JSON.stringify(w));

await page.waitForTimeout(1500);
const snap = await saveSnap(page, 'snapshot-06-三工具之后.txt');
await page.screenshot({ path: `${OUT}/shot-06-三工具之后.png` });

for (const kw of ['goal_lifecycle', 'goal_claim', 'goal_query', 'declare']) {
  console.log(`-- 关键词「${kw}」--`);
  for (const h of hits(snap, kw, 6)) console.log(`  L${h.n}: ${h.l.slice(0, 260)}`);
}
console.log('=== 错误条扫描 ===', JSON.stringify(scanErrors(snap)));
