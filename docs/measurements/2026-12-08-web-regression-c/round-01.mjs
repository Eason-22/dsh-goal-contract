// t90 round-01：打开 WSL web 实例首屏，固定「环境三数 + 页面无错误条 + 页签枚举」的基线证据。
import { OUT, URL, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

console.log('=== spaceId ===', task.spaceId);
await page.goto(URL);
await page.waitForTimeout(9000);

console.log('=== url ===', await page.url());
console.log('=== title ===', await page.title());

const snap = await saveSnap(page, 'snapshot-01-首屏.txt');
await page.screenshot({ path: `${OUT}/shot-01-首屏.png` });

console.log('=== ① 「目标契约」命中行 ===');
for (const h of hits(snap, '目标契约', 12)) console.log(`  L${h.n}: ${h.l}`);

console.log('=== ② 页面错误条扫描 ===');
const errs = scanErrors(snap);
console.log('  命中关键词数:', errs.length);
for (const e of errs) console.log('  !!', e.key, e.lines.map((x) => `L${x.n}: ${x.l}`).join(' | '));

console.log('=== ③ 页签/按钮/输入框枚举 ===');
const els = await page.evaluate(() => {
  const pick = (el) => ({
    tag: el.tagName,
    role: el.getAttribute('role') || '',
    label: (el.getAttribute('aria-label') || '').trim(),
    text: (el.textContent || '').trim().slice(0, 60),
  });
  const tabs = [...document.querySelectorAll('[role="tab"]')].map(pick);
  const buttons = [...document.querySelectorAll('button,[role="button"]')].map(pick);
  const inputs = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')].map((el) => ({
    ...pick(el),
    type: el.getAttribute('type') || '',
    placeholder: el.getAttribute('placeholder') || '',
  }));
  return { tabs, buttons, inputs };
});
console.log('  tabs:', JSON.stringify(els.tabs, null, 1));
console.log('  buttons:', JSON.stringify(els.buttons, null, 1));
console.log('  inputs:', JSON.stringify(els.inputs, null, 1));

await save('els-01-首屏.json', JSON.stringify(els, null, 2));
console.log('=== 截图 ===', `${OUT}/shot-01-首屏.png`);
