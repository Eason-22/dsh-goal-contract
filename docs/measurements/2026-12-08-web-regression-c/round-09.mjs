// t90 round-09：设置页真读 + 真写（超时值改一下再改回来）+ 检测器卡（legacy 切换）。
import { OUT, SPACE, saveSnap, save, hits, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const page = task.page('p1');

async function openSettings() {
  await page.evaluate(() => {
    const el = document.querySelector('button[aria-label^="打开设置"]');
    if (el) el.setAttribute('data-t90-settings', '1');
  });
  const ok = await page.evaluate(() => !!document.querySelector('[data-t90-settings="1"]'));
  if (!ok) return false;
  await page.click('[data-t90-settings="1"]', { label: '设置按钮' });
  await page.waitForTimeout(8000);
  return true;
}

function dumpSettings() {
  return page.evaluate(() => {
    let root = null;
    for (const d of document.querySelectorAll('div,section,main')) {
      const t = d.innerText || '';
      if (t.includes('二审') && t.includes('抽取模型')) {
        if (!root || d.innerText.length < root.innerText.length) root = d;
      }
    }
    const btns = root ? [...root.querySelectorAll('button,[role="button"]')].map((b, i) => ({
      i,
      label: (b.getAttribute('aria-label') || '').slice(0, 90),
      text: (b.textContent || '').trim().slice(0, 30),
    })) : [];
    const spins = root ? [...root.querySelectorAll('input[type="number"],input[role="spinbutton"],spinbutton')].map((e) => ({
      tag: e.tagName, type: e.getAttribute('type') || '', value: e.value ?? '',
      aria: (e.getAttribute('aria-label') || '').slice(0, 60),
    })) : [];
    const checks = root ? [...root.querySelectorAll('input[type="checkbox"],checkbox,[role="checkbox"]')].map((e) => ({
      tag: e.tagName, checked: e.checked ?? e.getAttribute('aria-checked'),
      aria: (e.getAttribute('aria-label') || '').slice(0, 80),
    })) : [];
    return {
      text: root ? root.innerText.slice(0, 6000) : '(设置根节点没找到)',
      buttons: btns, spins, checks,
      sentinelWords: (document.body.innerText.match(/新判定|老判定|检测器|检测模式/g) || []),
    };
  });
}

console.log('=== 打开设置 ===', await openSettings());
const s1 = await dumpSettings();
console.log('=== 设置页正文 ===');
console.log(s1.text);
console.log('=== 按钮 ===', JSON.stringify(s1.buttons, null, 1));
console.log('=== 数字框 ===', JSON.stringify(s1.spins, null, 1));
console.log('=== 勾选框 ===', JSON.stringify(s1.checks, null, 1));
console.log('=== 「新判定/老判定/检测器/检测模式」出现 ===', JSON.stringify(s1.sentinelWords));
await save('settings-09-正文.txt', s1.text);
await save('settings-09-按钮.json', JSON.stringify(s1.buttons, null, 2));
await saveSnap(page, 'snapshot-13-设置页-三读.txt');
await page.screenshot({ path: `${OUT}/shot-13-设置页-三读.png` });

// ── 写：把「超时」从当前值改成 +10，点该卡的「保存」，等写入，读回来 ──
console.log('=== 写：超时 +10 并保存 ===');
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
  // 找到二审那张卡的「保存」按钮（第一个「保存」）
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '保存');
    if (b) b.setAttribute('data-t90-save', '1');
  });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-save="1"]'))) {
    await page.click('[data-t90-save="1"]', { label: '二审卡的保存按钮' });
    await page.waitForTimeout(2500);
  }
  const after = await page.evaluate(() => {
    const sp = document.querySelector('[data-t90-spin="1"]');
    return sp ? sp.value : '(没找到)';
  });
  console.log('保存后页面上的值:', after);
  const reason = await page.evaluate(() => {
    const t = document.body.innerText;
    const m = t.match(/已保存[^\n]{0,40}|保存失败[^\n]{0,60}|保存[^\n]{0,30}/g);
    return m ? m.slice(0, 5) : [];
  });
  console.log('页面上与「保存」有关的文案:', JSON.stringify(reason));
  // 改回去
  await page.fill('[data-t90-spin="1"]', before);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '保存');
    if (b) b.setAttribute('data-t90-save', '1');
  });
  await page.click('[data-t90-save="1"]', { label: '改回并保存' });
  await page.waitForTimeout(2000);
  const restored = await page.evaluate(() => {
    const sp = document.querySelector('[data-t90-spin="1"]');
    return sp ? sp.value : '(没找到)';
  });
  console.log('改回后的值:', restored);
}
await page.screenshot({ path: `${OUT}/shot-14-设置页-写后.png` });
const snapW = await saveSnap(page, 'snapshot-14-设置页-写后.txt');
console.log('=== 写后错误条 ===', JSON.stringify(scanErrors(snapW)));
