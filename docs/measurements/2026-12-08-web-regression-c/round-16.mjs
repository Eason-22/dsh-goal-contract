// t90 round-16：切到「对话」页签 → 点铃铛（提问抽屉）→ 抽屉里应看得见那个待答问题 → **作答一次**。
import { OUT, SPACE, saveSnap, save, hits, scanErrors, DUMP_TEXT } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

// ── 切到「对话」页签（铃铛在 dock 行，面板打开时可能被遮）──
console.log('=== 切到「对话」页签 ===');
await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '对话');
  if (el) el.setAttribute('data-t90-conv', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-conv="1"]'))) {
  await page.click('[data-t90-conv="1"]', { label: '对话页签' });
  await page.waitForTimeout(3500);
}

// ── 找铃铛 ──
console.log('=== 找「待答问题」按钮 ===');
const bells = await page.evaluate(() => {
  const out = [];
  let i = 0;
  for (const b of document.querySelectorAll('button,[role="button"]')) {
    const label = (b.getAttribute('aria-label') || '');
    if (label.includes('待答') || label.includes('提问')) {
      b.setAttribute('data-t90-bell', String(i));
      out.push({ i, label: label.slice(0, 90), text: (b.textContent || '').trim().slice(0, 20) });
    }
    i += 1;
  }
  return out;
});
console.log(JSON.stringify(bells, null, 1));
if (!bells.length) {
  console.log('★ 没有找到铃铛按钮 —— 记未证');
  await saveSnap(page, 'snapshot-28-没有铃铛.txt');
  await page.screenshot({ path: `${OUT}/shot-29-没有铃铛.png` });
  process.exit(0);
}

await page.click(`[data-t90-bell="${bells[0].i}"]`, { label: '提问铃铛' });
await page.waitForTimeout(4000);
const drawer = await page.evaluate(() => {
  const t = document.body.innerText;
  const i = t.indexOf('待答');
  const inputs = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')]
    .map((e, n) => ({ n, tag: e.tagName, role: e.getAttribute('role') || '', type: e.getAttribute('type') || '',
      aria: (e.getAttribute('aria-label') || '').slice(0, 80), ph: e.getAttribute('placeholder') || '',
      visible: !!(e.offsetParent || e.getClientRects().length) })).filter((x) => x.visible);
  const btns = [...document.querySelectorAll('button,[role="button"]')]
    .map((b, n) => ({ n, label: (b.getAttribute('aria-label') || '').slice(0, 70), text: (b.textContent || '').trim().slice(0, 26),
      visible: !!(b.offsetParent || b.getClientRects().length) }))
    .filter((b) => /回答|提交|应答|选项|确认|取消|已答|发送/.test(b.label + b.text));
  return { chunk: i >= 0 ? t.slice(i, i + 900) : t.slice(0, 900), inputs, btns };
});
console.log('=== 抽屉正文 ===\n' + drawer.chunk);
console.log('=== 抽屉可填元素 ===', JSON.stringify(drawer.inputs, null, 1));
console.log('=== 抽屉按钮 ===', JSON.stringify(drawer.btns, null, 1));
await save('drawer-16-提问抽屉.json', JSON.stringify(drawer, null, 2));
await saveSnap(page, 'snapshot-28-提问抽屉.txt');
await page.screenshot({ path: `${OUT}/shot-30-提问抽屉.png` });

// ── 作答一次 ──
console.log('=== 作答一次 ===');
const answer = '当前检测档位是「新判定」（active）。';
const box = await page.evaluate(() => {
  // 找抽屉里可填的那个（textbox / textarea），标记它
  const cands = [...document.querySelectorAll('textarea,input[type="text"],[contenteditable="true"],[role="textbox"]')]
    .filter((e) => !!(e.offsetParent || e.getClientRects().length));
  const el = cands.find((e) => (e.getAttribute('aria-label') || '').match(/回答|应答|回话|输入|填/)) || cands[cands.length - 1];
  if (!el) return null;
  el.setAttribute('data-t90-answer', '1');
  return { tag: el.tagName, role: el.getAttribute('role') || '', aria: (el.getAttribute('aria-label') || '').slice(0, 70) };
});
console.log('答题框:', JSON.stringify(box));
if (box) {
  await page.fill('[data-t90-answer="1"]', answer);
  await page.waitForTimeout(400);
  const submit = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button,[role="button"]')]
      .find((x) => /提交|回答|应答|发送|确认/.test((x.getAttribute('aria-label') || '') + ' ' + (x.textContent || ''))
        && !!(x.offsetParent || x.getClientRects().length));
    if (!b) return null;
    b.setAttribute('data-t90-submit', '1');
    return { label: (b.getAttribute('aria-label') || '').slice(0, 60), text: (b.textContent || '').trim().slice(0, 20) };
  });
  console.log('提交按钮:', JSON.stringify(submit));
  if (submit) {
    await page.click('[data-t90-submit="1"]', { label: '提交回答' });
    await page.waitForTimeout(4000);
  }
  const after = await page.evaluate(() => {
    const t = document.body.innerText;
    const i = t.indexOf('待答');
    return { chunk: i >= 0 ? t.slice(i, i + 700) : t.slice(0, 700), hasAnswer: t.includes('新判定') };
  });
  console.log('=== 作答后（待答区附近）===\n' + after.chunk);
  console.log('页面里出现「新判定」:', after.hasAnswer);
  await save('drawer-16-作答后.txt', after.chunk);
  await saveSnap(page, 'snapshot-29-作答后.txt');
  await page.screenshot({ path: `${OUT}/shot-31-作答后.png` });
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
