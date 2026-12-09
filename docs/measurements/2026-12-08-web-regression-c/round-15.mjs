// t90 round-15：面板三列（自己独立量 DOM 坐标）+ 顶部通栏 + 设置页三张卡读写 + 检测器卡 + 空转拦截行 + 原生目标同步。
import { OUT, SPACE, saveSnap, save, hits, scanErrors, DUMP_TEXT } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

async function openTab() {
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '目标契约');
    if (el) el.setAttribute('data-t90-tab', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-tab="1"]')))) return false;
  await page.click('[data-t90-tab="1"]', { label: '目标契约页签' });
  await page.waitForTimeout(4000);
  return true;
}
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
async function backToPanel() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="返回目标面板"]');
    if (el) el.setAttribute('data-t90-back', '1');
  });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-back="1"]')))) return false;
  await page.click('[data-t90-back="1"]', { label: '返回目标面板' });
  await page.waitForTimeout(3000);
  return true;
}

// ── ① 面板三列：自己独立量 DOM 坐标（不引用别人写在旧会话里的读数）──
console.log('=== 打开目标契约页签:', await openTab());
const panel = await page.evaluate(() => {
  const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"]')]
    .map((e) => ({ tag: e.tagName, text: (e.textContent || '').trim().slice(0, 40) })).filter((x) => x.text);
  // 三列：找 grid 且列数 >=3 的容器，取最窄且有文字的那个
  const grids = [...document.querySelectorAll('*')].filter((e) => {
    const cs = getComputedStyle(e);
    return cs.display === 'grid' && (cs.gridTemplateColumns || '').split(' ').length >= 3
      && (e.innerText || '').trim().length > 20;
  }).map((e) => {
    const cols = getComputedStyle(e).gridTemplateColumns.split(' ').map((v) => Math.round(parseFloat(v)));
    const rect = e.getBoundingClientRect();
    return {
      cls: (typeof e.className === 'string' ? e.className : '').slice(0, 50),
      cols, width: Math.round(rect.width),
      x: Math.round(rect.left), y: Math.round(rect.top),
      text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
    };
  }).sort((a, b) => a.width - b.width);
  const three = grids[0] || null;
  // 顶部通栏：面板顶部的当前目标条
  const banner = [...document.querySelectorAll('*')].filter((e) => {
    const t = (e.innerText || '').trim();
    return t.startsWith('当前目标：') && t.length < 300;
  }).map((e) => {
    const r = e.getBoundingClientRect();
    return { tag: e.tagName, cls: (typeof e.className === 'string' ? e.className : '').slice(0, 50), text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 160), y: Math.round(r.top), width: Math.round(r.width) };
  }).sort((a, b) => a.y - b.y)[0] || null;
  return { heads, grids: grids.slice(0, 4), three, banner };
});
console.log('=== 面板 heading ===', JSON.stringify(panel.heads, null, 1));
console.log('=== 三列容器（自己量的坐标）===');
console.log(JSON.stringify(panel.three, null, 1));
console.log('=== 候选网格 ===', JSON.stringify(panel.grids, null, 1));
console.log('=== 顶部通栏 ===', JSON.stringify(panel.banner, null, 1));
await save('panel-15-三列坐标.json', JSON.stringify(panel, null, 2));
await saveSnap(page, 'snapshot-27-面板三列.txt');
await page.screenshot({ path: `${OUT}/shot-28-面板三列.png` });

// ── ② 原生目标同步开关 ──
console.log('=== ② 原生目标同步 ===');
const sync = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').includes('同步'));
  if (!b) return { found: false };
  b.setAttribute('data-t90-sync', '1');
  return { found: true, before: (b.getAttribute('aria-label') || '').slice(0, 120) };
});
console.log('同步按钮（点之前）:', JSON.stringify(sync));
if (sync.found) {
  await page.click('[data-t90-sync="1"]', { label: '开启原生目标同步' });
  await page.waitForTimeout(4000);
  const dock = await page.evaluate(() => {
    const d = document.querySelector('.gb-dock-row-v2');
    return d ? d.innerText.replace(/\s+/g, ' ').slice(0, 200) : '(没有 dock 行)';
  });
  console.log('dock 行（点之后）:', dock);
  await saveSnap(page, 'snapshot-28-原生同步.txt');
  await page.screenshot({ path: `${OUT}/shot-29-原生同步.png` });
}

// ── ③ 设置页：三张卡 + 检测器卡 + 空转拦截行 + 真写一次 ──
console.log('=== ③ 设置页:', await openSettings());
const set = await page.evaluate(() => {
  const t = document.body.innerText;
  const cards = ['二审', '抽取模型', '轮次控制', '检测器', '空转拦截'].filter((w) => t.includes(w));
  const i = t.indexOf('检测器');
  const j = t.indexOf('空转拦截');
  return {
    cards,
    detector: i >= 0 ? t.slice(i, i + 260) : '(没有检测器卡)',
    idle: j >= 0 ? t.slice(j, j + 320) : '(没有空转拦截行)',
  };
});
console.log('=== 设置页出现的卡片/行 ===', JSON.stringify(set.cards));
console.log('=== 检测器卡 ===\n' + set.detector);
console.log('=== 空转拦截 ===\n' + set.idle);
await save('settings-15-卡片.json', JSON.stringify(set, null, 2));
await saveSnap(page, 'snapshot-29-设置页.txt');
await page.screenshot({ path: `${OUT}/shot-30-设置页.png` });

// 真写：二审「超时」+10 → 保存 → 读回 → 改回
console.log('=== ③b 设置页真写（超时 +10 → 保存 → 读回 → 改回）===');
const before = await page.evaluate(() => {
  const sp = [...document.querySelectorAll('input')].find((e) => e.type === 'number' || e.getAttribute('role') === 'spinbutton');
  if (!sp) return null;
  sp.setAttribute('data-t90-spin', '1');
  return sp.value;
});
console.log('改之前的值:', before);
if (before) {
  await page.fill('[data-t90-spin="1"]', String(Number(before) + 10));
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '保存');
    if (b) b.setAttribute('data-t90-save', '1');
  });
  await page.click('[data-t90-save="1"]', { label: '二审卡的保存按钮' });
  await page.waitForTimeout(3000);
  const saved = await page.evaluate(() => {
    const sp = document.querySelector('[data-t90-spin="1"]');
    const t = document.body.innerText;
    const msg = t.match(/已保存[^\n]{0,60}|保存失败[^\n]{0,60}/g);
    return { value: sp ? sp.value : '(没找到)', msg: msg ? msg.slice(0, 3) : [] };
  });
  console.log('保存后:', JSON.stringify(saved));
  await saveSnap(page, 'snapshot-30-设置页-写后.txt');
  await page.screenshot({ path: `${OUT}/shot-31-设置页-写后.png` });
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
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
