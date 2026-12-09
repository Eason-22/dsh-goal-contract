// t90 round-29（★ legacy 放最后）：插件自己的 sentinel GET 路由读档位 → 切到老判定 → 跑一个真实回合 → 取证靠 sentinel/audit.jsonl 的 mode=legacy → 切回新判定 → 同一路由读盘确认复原。
import { OUT, SPACE, saveSnap, save, scanErrors } from './lib.mjs';

const task = await taskSpace(SPACE);
const pages = await task.pages();
const page = pages.find((p) => p.label === 'p2') || task.page('p1');
console.log('=== 用页面', page.label);

// 用**插件自己的路由**读档位（不拿 UI 文案当证据）
const readMode = () => page.evaluate(async () => {
  try {
    const r = await fetch('api/dsh-goal-contract/sentinel');
    if (!r || r.ok !== true) return { ok: false, status: r ? r.status : 'no-response' };
    return { ok: true, body: await r.json() };
  } catch (e) { return { ok: false, error: String(e) }; }
});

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
async function clickModeButton(word) {
  const found = await page.evaluate((w) => {
    let card = null;
    for (const d of document.querySelectorAll('div,section')) {
      const t = d.innerText || '';
      if (t.includes('新判定') && t.includes('老判定')) { if (!card || d.innerText.length < card.innerText.length) card = d; }
    }
    if (!card) return { ok: false, why: '找不到检测器卡' };
    const b = [...card.querySelectorAll('button,[role="button"]')].find((x) => (x.textContent || '').includes(w));
    if (!b) return { ok: false, why: `卡里没有「${w}」按钮` };
    b.setAttribute('data-t90-mode', '1');
    return { ok: true, text: (b.textContent || '').trim().slice(0, 30) };
  }, word);
  if (!found.ok) return found;
  await page.click('[data-t90-mode="1"]', { label: '检测器模式按钮' });
  await page.waitForTimeout(4500);
  return found;
}
async function backToConv() {
  await page.evaluate(() => {
    const b = document.querySelector('button[aria-label^="返回目标面板"]');
    if (b) b.setAttribute('data-t90-back', '1');
  });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-back="1"]'))) {
    await page.click('[data-t90-back="1"]', { label: '返回目标面板' });
    await page.waitForTimeout(2500);
  }
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[role="tab"]')].find((e) => (e.textContent || '').trim() === '对话');
    if (el) el.setAttribute('data-t90-conv', '1');
  });
  if (await page.evaluate(() => !!document.querySelector('[data-t90-conv="1"]'))) {
    await page.click('[data-t90-conv="1"]', { label: '对话页签' });
    await page.waitForTimeout(3000);
  }
}

// ── ① 开跑前档位 ──
console.log('=== ① 开跑前档位（插件 GET 路由）===');
const m0 = await readMode();
console.log(JSON.stringify(m0));

// ── ② 切到老判定 ──
console.log('=== ② 切到老判定 ===');
console.log('打开设置:', await openSettings());
const c1 = await clickModeButton('切到老判定');
console.log('点按钮:', JSON.stringify(c1));
const m1 = await readMode();
console.log('切后档位（插件路由读）:', JSON.stringify(m1));
const cardTxt = await page.evaluate(() => {
  const t = document.body.innerText; const i = t.indexOf('检测器');
  return i >= 0 ? t.slice(i, i + 200) : '(没有检测器卡)';
});
console.log('=== 卡上文案 ===\n' + cardTxt);
await saveSnap(page, 'snapshot-51-老判定.txt');
await page.screenshot({ path: `${OUT}/shot-53-老判定.png` });

// ── ③ 跑一个真实回合（取证靠审计行）──
console.log('=== ③ 老判定下跑一个真实回合 ===');
await backToConv();
const okInput = await page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="textbox"],textarea')]
    .find((e) => /发消息|描述你想要构建/.test(e.getAttribute('aria-label') || '') && (e.offsetParent || e.getClientRects().length));
  if (!el) return false;
  el.setAttribute('data-t90-input', '1');
  return true;
});
console.log('找到输入框:', okInput);
if (okInput) {
  const isBusy = () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
    .some((x) => (x.getAttribute('aria-label') || '').includes('停止生成')));
  await page.fill('[data-t90-input="1"]', '请只回一句：老判定档位下的普通回合。不调用任何工具。');
  await page.waitForTimeout(500);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const t0 = Date.now();
  let ok = false;
  while (Date.now() - t0 < 300000) { if (!(await isBusy())) { ok = true; break; } await page.waitForTimeout(2000); }
  console.log('回合结束:', ok ? '正常' : '超时');
}
await page.waitForTimeout(6000); // 等审计落盘
await saveSnap(page, 'snapshot-52-老判定回合.txt');
await page.screenshot({ path: `${OUT}/shot-54-老判定回合.png` });

// ── ④ 切回新判定并读盘确认复原 ──
console.log('=== ④ 切回新判定 ===');
console.log('打开设置:', await openSettings());
const c2 = await clickModeButton('切到新判定');
console.log('点按钮:', JSON.stringify(c2));
const m2 = await readMode();
console.log('复原后档位（插件路由读）:', JSON.stringify(m2));
await saveSnap(page, 'snapshot-53-复原.txt');
await page.screenshot({ path: `${OUT}/shot-55-复原.png` });
await save('legacy-29-档位读数.json', JSON.stringify({ m0, m1, m2 }, null, 2));
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
