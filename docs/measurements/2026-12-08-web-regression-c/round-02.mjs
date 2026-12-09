// t90 round-02：新建会话，让模型**自己**调用 goal_lifecycle declare（插件工具由模型发起，不是脚本代劳）。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const MSG = '请用目标契约插件的 goal_lifecycle 工具 declare 一个目标契约（不要改措辞、不要重复声明）：'
  + '目标是「在 WSL web 实例上回归既有功能」；'
  + '验收点两条：① node -v 能输出版本号；② 插件面板的三列能打开。'
  + '声明完成后，把工具返回的原文整段贴出来。';

const task = await taskSpace(SPACE);
const page = task.page('p1');

const isBusy = () => page.evaluate(() => {
  const b = [...document.querySelectorAll('button,[role="button"]')];
  return b.some((x) => (x.getAttribute('aria-label') || '').includes('停止生成'));
});

async function waitTurn(maxMs = 240000) {
  const t0 = Date.now();
  // 先等它真的开始（按钮翻成「停止生成」）
  while (Date.now() - t0 < 20000) {
    if (await isBusy()) break;
    await page.waitForTimeout(1000);
  }
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    if (!(await isBusy())) return { ok: true, ms: Date.now() - started };
    await page.waitForTimeout(2000);
  }
  return { ok: false, ms: Date.now() - started };
}

console.log('=== 新建会话 ===');
await page.click('[aria-label="新建会话"]', { label: '新建会话按钮' });
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/shot-02-新会话空屏.png` });
console.log('新会话后 url =', await page.url());

console.log('=== 定位输入框并填入消息 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="textbox"]')]
    .find((x) => (x.getAttribute('aria-label') || '').startsWith('发消息'));
  if (el) el.setAttribute('data-t90-input', '1');
});
await page.fill('[data-t90-input="1"]', MSG);
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/shot-03-消息已填.png` });

console.log('=== 发送 ===');
await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
const w = await waitTurn();
console.log('=== 回合结束 ===', JSON.stringify(w));

await page.waitForTimeout(1500);
const snap = await saveSnap(page, 'snapshot-04-declare后.txt');
await page.screenshot({ path: `${OUT}/shot-04-declare后.png` });

console.log('=== 工具调用痕迹（goal_lifecycle / declare）===');
for (const kw of ['goal_lifecycle', 'declare', '目标契约']) {
  console.log(`-- 关键词「${kw}」--`);
  for (const h of hits(snap, kw, 8)) console.log(`  L${h.n}: ${h.l.slice(0, 300)}`);
}
console.log('=== 错误条扫描 ===', JSON.stringify(scanErrors(snap)));
await save('els-04-declare后.json', JSON.stringify(await page.evaluate(() => ({
  tabs: [...document.querySelectorAll('[role="tab"]')].map((e) => (e.textContent || '').trim()),
})), null, 2));
