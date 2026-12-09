// t90 round-05：goal_contract(amend/append/queue/skip) + goal_item(milestone/round/accept) 各真实调一次。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const MSG = '继续调用目标契约插件的工具（不要重新声明目标，也不要改已声明的验收措辞），依次调这七个，每次调用后把返回原文整段贴出来：'
  + '① goal_contract，action=amend，reason 写「t90 web 实测：补一条里程碑」，用 appendMilestones 追加一条里程碑：id=m2，title=「node -v 能输出版本号」；'
  + '② goal_contract，action=append，appendText 写「本轮只做只读回归，不改实现」；'
  + '③ goal_contract，action=queue，text 写「t90 未证项：首次引导卡待复核」；'
  + '④ goal_contract，action=skip，reason 写「t90 口径澄清：桌面端不在本轮范围」；'
  + '⑤ goal_item，action=milestone，what 写「t90：目标契约已声明，既有功能开始逐项回归」；'
  + '⑥ goal_item，action=round，intent 写「t90：逐项回归既有功能」，outcome 写 progressed；'
  + '⑦ goal_item，action=accept，index=1，evidence 用 kind=command，command 写 node --version。';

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
const snap = await saveSnap(page, 'snapshot-07-七工具之后.txt');
await page.screenshot({ path: `${OUT}/shot-07-七工具之后.png` });

for (const kw of ['goal_contract', 'goal_item', 'amend', 'append', 'queue', 'skip', 'milestone', 'round', 'accept']) {
  const h = hits(snap, kw, 4);
  if (h.length) {
    console.log(`-- 「${kw}」命中 ${h.length} 处 --`);
    for (const x of h) console.log(`  L${x.n}: ${x.l.slice(0, 200)}`);
  }
}
console.log('=== 错误条扫描 ===', JSON.stringify(scanErrors(snap)));
