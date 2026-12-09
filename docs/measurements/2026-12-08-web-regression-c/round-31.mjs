// t90 round-31：穷举找「不追究这条欠账」控件（按 aria-label / placeholder / 文字），找到就真点一次，并用插件自己的 debts 接口读回。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const pages = await task.pages();
const page = pages.find((p) => p.label === 'p2') || task.page('p1');

// ① 先读插件自己的欠账接口（证明这笔欠账在服务端）
const debts = await page.evaluate(async () => {
  try {
    const r = await fetch('api/dsh-goal-contract/debts');
    if (!r || r.ok !== true) return { ok: false, status: r ? r.status : 'no' };
    const j = await r.json();
    const list = j?.debts ?? j?.items ?? [];
    return { ok: true, keys: Object.keys(j || {}), count: Array.isArray(list) ? list.length : '?', sample: Array.isArray(list) ? list.slice(0, 3) : list };
  } catch (e) { return { ok: false, error: String(e) }; }
});
console.log('=== ① 插件自己的 debts 接口 ===');
console.log(JSON.stringify(debts, null, 1).slice(0, 2000));

// ② 穷举找控件（在文档里全部找，含隐藏的）
const hunt = await page.evaluate(() => {
  const out = { byAria: [], byPlaceholder: [], byText: [], rowButtons: [] };
  for (const el of document.querySelectorAll('[aria-label]')) {
    const l = el.getAttribute('aria-label') || '';
    if (/不追究|豁免/.test(l)) {
      const r = el.getBoundingClientRect();
      out.byAria.push({ tag: el.tagName, l: l.slice(0, 60), rect: [Math.round(r.width), Math.round(r.height)], vis: !!(el.offsetParent || el.getClientRects().length) });
    }
  }
  for (const el of document.querySelectorAll('input,textarea')) {
    const ph = el.getAttribute('placeholder') || '';
    if (/不追究/.test(ph)) out.byPlaceholder.push({ ph: ph.slice(0, 40), type: el.type });
  }
  for (const el of document.querySelectorAll('button,[role="button"]')) {
    const t = (el.textContent || '').trim();
    if (/不追究|豁免/.test(t)) {
      const r = el.getBoundingClientRect();
      out.byText.push({ t: t.slice(0, 20), rect: [Math.round(r.width), Math.round(r.height)], vis: !!(el.offsetParent || el.getClientRects().length) });
    }
  }
  // 含「我欠你的」那一行的所有按钮
  for (const el of document.querySelectorAll('*')) {
    const t = (el.innerText || '');
    if (t.includes('我欠你的') && t.length < 400 && el.children.length <= 6) {
      out.rowButtons.push({
        tag: el.tagName, text: t.replace(/\s+/g, ' ').slice(0, 120),
        buttons: [...el.querySelectorAll('button,[role="button"]')].map((b) => ({ l: (b.getAttribute('aria-label') || '').slice(0, 40), t: (b.textContent || '').trim().slice(0, 16) })),
      });
    }
  }
  return out;
});
console.log('=== ② 穷举结果 ===');
console.log(JSON.stringify(hunt, null, 1).slice(0, 3000));
await save('waive-31-穷举.json', JSON.stringify({ debts, hunt }, null, 2));

// ③ 若在「目标契约」页签里还没渲染 ⇒ 切过去再扫一次
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
  if (el) el.setAttribute('data-t90-tab', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-tab="1"]'))) {
  await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
  await page.waitForTimeout(4000);
  const inTab = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('[aria-label],button,input,textarea')) {
      const l = el.getAttribute('aria-label') || '';
      const ph = el.getAttribute('placeholder') || '';
      const t = (el.textContent || '').trim();
      if (/不追究|豁免/.test(l + ' ' + ph + ' ' + t)) {
        const r = el.getBoundingClientRect();
        out.push({ tag: el.tagName, l: l.slice(0, 50), ph: ph.slice(0, 30), t: t.slice(0, 16), rect: [Math.round(r.width), Math.round(r.height)], vis: !!(el.offsetParent || el.getClientRects().length) });
      }
    }
    return out;
  });
  console.log('=== ③ 目标契约页签里的豁免控件 ===', JSON.stringify(inTab, null, 1));
  await save('waive-31-页签内.json', JSON.stringify(inTab, null, 2));
  await saveSnap(page, 'snapshot-55-豁免穷举.txt');
  await page.screenshot({ path: `${OUT}/shot-57-豁免穷举.png` });
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
