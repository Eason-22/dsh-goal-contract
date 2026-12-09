// t90 round-19b：设置页三张卡读 + 真写一次（超时 +10 → 保存 → 读回 → 改回）；然后切回「对话」页签点原生目标同步。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

async function openSettings() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="打开设置"]');
    if (el) el.setAttribute('data-t90-settings', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-settings="1"]')))) return false;
  await page.click('[data-t90-settings="1"]', { label: '设置按钮' });
  await page.waitForTimeout(7000);
  return true;
}
async function openConvTab() {
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '对话');
    if (el) el.setAttribute('data-t90-conv', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-conv="1"]')))) return false;
  await page.click('[data-t90-conv="1"]', { label: '对话页签' });
  await page.waitForTimeout(3500);
  return true;
}

// ── ① 设置页：卡片 + 检测器卡 + 空转拦截行 ──
console.log('=== ① 设置页 ===');
console.log('打开设置:', await openSettings());
const set = await page.evaluate(() => {
  const t = document.body.innerText;
  const pick = (w, n) => { const i = t.indexOf(w); return i >= 0 ? t.slice(i, i + n) : '(没有「' + w + '」)'; };
  return {
    cards: ['二审', '抽取模型', '轮次控制', '检测器', '空转拦截'].filter((w) => t.includes(w)),
    detector: pick('检测器', 240),
    idle: pick('空转拦截', 340),
    headings: [...document.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"]')].map((e) => (e.textContent || '').trim().slice(0, 30)).filter(Boolean),
  };
});
console.log('卡片/行:', JSON.stringify(set.cards));
console.log('heading:', JSON.stringify(set.headings));
console.log('=== 检测器卡 ===\n' + set.detector);
console.log('=== 空转拦截 ===\n' + set.idle);
await save('settings-19-卡片.json', JSON.stringify(set, null, 2));
await saveSnap(page, 'snapshot-33-设置页.txt');
await page.screenshot({ path: `${OUT}/shot-35-设置页.png` });

// ── ② 真写一次 ──
console.log('=== ② 真写（超时 +10 → 保存 → 读回 → 改回）===');
const before = await page.evaluate(() => {
  const sp = [...document.querySelectorAll('input')].find((e) => e.type === 'number' || e.getAttribute('role') === 'spinbutton');
  if (!sp) return null;
  sp.setAttribute('data-t90-spin', '1');
  return sp.value;
});
console.log('改之前的值:', before);
if (before) {
  await page.fill('[data-t90-spin="1"]', String(Number(before) + 10));
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '保存');
    if (b) b.setAttribute('data-t90-save', '1');
  });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-save="1"]'))) {
    await page.click('[data-t90-save="1"]', { label: '二审卡的保存按钮' });
    await page.waitForTimeout(3500);
  }
  const saved = await page.evaluate(() => {
    const sp = document.querySelector('[data-t90-spin="1"]');
    const t = document.body.innerText;
    const msg = t.match(/已保存[^\n]{0,60}|保存失败[^\n]{0,60}/g);
    return { value: sp ? sp.value : '(没找到)', msg: msg ? msg.slice(0, 3) : [] };
  });
  console.log('保存后:', JSON.stringify(saved));
  await saveSnap(page, 'snapshot-34-设置页-写后.txt');
  await page.screenshot({ path: `${OUT}/shot-36-设置页-写后.png` });
  await page.fill('[data-t90-spin="1"]', before);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '保存');
    if (b) b.setAttribute('data-t90-save', '1');
  });
  await page.click('[data-t90-save="1"]', { label: '改回并保存' });
  await page.waitForTimeout(2500);
  const restored = await page.evaluate(() => {
    const sp = document.querySelector('[data-t90-spin="1"]');
    return sp ? sp.value : '(没找到)';
  });
  console.log('改回后的值:', restored);
}

// ── ③ 原生目标同步（切回对话页签，dock 行里那个按钮才有尺寸）──
console.log('=== ③ 原生目标同步 ===');
await page.evaluate(() => {
  const el = document.querySelector('button[aria-label^="返回目标面板"]');
  if (el) el.setAttribute('data-t90-back', '1');
});
if (await page.evaluate(() => !!document.querySelector('[data-t90-back="1"]'))) {
  await page.click('[data-t90-back="1"]', { label: '返回目标面板' });
  await page.waitForTimeout(2500);
}
console.log('切对话页签:', await openConvTab());
const syncBefore = await page.evaluate(() => {
  const list = [...document.querySelectorAll('button,[role="button"]')].filter((x) => {
    const l = (x.getAttribute('aria-label') || '');
    return l.includes('同步') && !!(x.offsetParent || x.getClientRects().length);
  });
  if (!list.length) return { found: false, all: [...document.querySelectorAll('button')].filter((x) => (x.getAttribute('aria-label') || '').includes('同步')).map((x) => ({ l: (x.getAttribute('aria-label') || '').slice(0, 80), vis: !!(x.offsetParent || x.getClientRects().length), r: (() => { const b = x.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })() })) };
  const b = list[0];
  b.setAttribute('data-t90-sync', '1');
  return { found: true, before: (b.getAttribute('aria-label') || '').slice(0, 130) };
});
console.log('同步按钮（点之前）:', JSON.stringify(syncBefore, null, 1));
if (syncBefore.found) {
  await page.click('[data-t90-sync="1"]', { label: '开启原生目标同步' });
  await page.waitForTimeout(5000);
  const dock = await page.evaluate(() => {
    const d = document.querySelector('.gb-dock-row-v2');
    const t = document.body.innerText;
    const m = t.match(/已同步[^\n]{0,30}|已创建目标[^\n]{0,45}/g);
    return { dock: d ? d.innerText.replace(/\s+/g, ' ').slice(0, 160) : '(没有 dock 行)', hits: m ? m.slice(0, 4) : [] };
  });
  console.log('dock 行（点之后）:', JSON.stringify(dock, null, 1));
  await saveSnap(page, 'snapshot-32-原生同步.txt');
  await page.screenshot({ path: `${OUT}/shot-34-原生同步.png` });
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
