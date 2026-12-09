// t90 round-12（隔离会话）：先按新 token 重新打开页面 → 新开会话 → declare（带唯一标记）→ goal_ask → 铃铛抽屉。
import { OUT, URL, SPACE, saveSnap, save, hits, scanErrors, DUMP_TEXT } from './lib.mjs';

const MARK = 't90V6-独立会话-20260909';

const task = await taskSpace(SPACE);
const page = task.page('p1');

// ★ 实例重启过 ⇒ 老页面是旧的（token 失效 / DOM 是上一轮）⇒ 必须先按新 token 重新 goto
console.log('=== 重新打开页面（带现读 token）===');
await page.goto(URL);
await page.waitForTimeout(10000);
console.log('url =', await page.url());
console.log('title =', await page.title());
const boot = await page.evaluate(DUMP_TEXT);
console.log('首屏有无「目标契约」页签:', boot.includes('目标契约'));
console.log('错误条:', JSON.stringify(scanErrors(await page.snapshot())));
await saveSnap(page, 'snapshot-23-重新打开.txt');
await page.screenshot({ path: `${OUT}/shot-24-重新打开.png` });

const isBusy = () => page.evaluate(() => [...document.querySelectorAll('button,[role="button"]')]
  .some((x) => (x.getAttribute('aria-label') || '').includes('停止生成')));
async function waitTurn(maxMs = 300000) {
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) { if (await isBusy()) break; await page.waitForTimeout(1000); }
  const s = Date.now();
  while (Date.now() - s < maxMs) { if (!(await isBusy())) return { ok: true, ms: Date.now() - s }; await page.waitForTimeout(2000); }
  return { ok: false, ms: Date.now() - s };
}
async function sendMsg(msg) {
  await page.evaluate(() => { const el = document.querySelector('[role="textbox"]'); if (el) el.setAttribute('data-t90-input', '1'); });
  if (!(await page.evaluate(() => !!document.querySelector('[data-t90-input="1"]')))) return { sent: false, why: '输入框没找到' };
  await page.fill('[data-t90-input="1"]', msg);
  await page.waitForTimeout(600);
  await page.click('[aria-label="发送消息"]', { label: '发送消息按钮' });
  const w = await waitTurn();
  await page.waitForTimeout(1500);
  return { sent: true, w };
}

// ── 0. 新建隔离会话 ──
console.log('=== 0. 新建隔离会话 ===');
const madeNew = await page.evaluate(() => {
  const el = document.querySelector('button[aria-label="新建会话"]');
  if (!el) return false;
  el.setAttribute('data-t90-new', '1');
  return true;
});
console.log('找到「新建会话」按钮:', madeNew);
if (madeNew) {
  await page.click('[data-t90-new="1"]', { label: '新建会话按钮' });
  await page.waitForTimeout(7000);
}
const first = await page.evaluate(DUMP_TEXT);
console.log('首屏引导卡关键词:', ['引导', '开始使用', '快速上手', '第一次'].filter((k) => first.includes(k)));
await saveSnap(page, 'snapshot-24-隔离会话首屏.txt');
await page.screenshot({ path: `${OUT}/shot-25-隔离会话首屏.png` });

// ── 1. declare（带唯一标记）──
console.log('=== 1. declare ===');
const r1 = await sendMsg(
  `请用目标契约插件的 goal_lifecycle 工具 declare 一个目标契约（只声明一次，不要重复声明）：`
  + `objective 是「${MARK}」；验收点两条：「node -v 能输出版本号」「插件面板的三列能打开」。`
  + `声明完成后把工具返回的原文整段贴出来。`,
);
console.log('declare 回合:', JSON.stringify(r1));
const s1 = await saveSnap(page, 'snapshot-25-declare.txt');
await page.screenshot({ path: `${OUT}/shot-26-declare.png` });
for (const h of hits(s1, '目标契约已声明', 4)) console.log(`  L${h.n}: ${h.l.slice(0, 200)}`);

// ── 2. goal_ask：挂一个问题 ──
console.log('=== 2. goal_ask ===');
const r2 = await sendMsg('请用目标契约插件的 goal_ask 工具挂一个问题（只挂一个）：问题写「请确认当前检测档位」。挂完把工具返回的原文整段贴出来，不要自己回答，等用户来答。');
console.log('goal_ask 回合:', JSON.stringify(r2));
const s2 = await saveSnap(page, 'snapshot-26-goal_ask.txt');
await page.screenshot({ path: `${OUT}/shot-27-goal_ask.png` });
for (const h of hits(s2, 'goal_ask', 5)) console.log(`  L${h.n}: ${h.l.slice(0, 220)}`);

// ── 3. 铃铛抽屉 ──
console.log('=== 3. 铃铛抽屉 ===');
const bell = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('待答问题'));
  if (!b) return { found: false };
  b.setAttribute('data-t90-bell', '1');
  return { found: true, label: (b.getAttribute('aria-label') || '').slice(0, 90) };
});
console.log('提问按钮:', JSON.stringify(bell));
if (bell.found) {
  await page.click('[data-t90-bell="1"]', { label: '提问铃铛' });
  await page.waitForTimeout(4000);
  const drawer = await page.evaluate(() => {
    const t = document.body.innerText;
    const i = t.indexOf('待答问题');
    const inputs = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')]
      .map((e, n) => ({ n, tag: e.tagName, role: e.getAttribute('role') || '', type: e.getAttribute('type') || '',
        aria: (e.getAttribute('aria-label') || '').slice(0, 70), ph: e.getAttribute('placeholder') || '',
        visible: !!(e.offsetParent || e.getClientRects().length) })).filter((x) => x.visible);
    const btns = [...document.querySelectorAll('button,[role="button"]')]
      .map((b) => ({ label: (b.getAttribute('aria-label') || '').slice(0, 60), text: (b.textContent || '').trim().slice(0, 24) }))
      .filter((b) => /回答|提交|应答|选项|确认|取消|已答|提问/.test(b.label + b.text));
    return { chunk: i >= 0 ? t.slice(i, i + 1000) : t.slice(0, 1000), inputs, btns };
  });
  console.log('=== 抽屉正文 ===\n' + drawer.chunk);
  console.log('=== 抽屉可填元素 ===', JSON.stringify(drawer.inputs, null, 1));
  console.log('=== 抽屉按钮 ===', JSON.stringify(drawer.btns, null, 1));
  await save('drawer-12-提问抽屉.json', JSON.stringify(drawer, null, 2));
  await saveSnap(page, 'snapshot-27-提问抽屉.txt');
  await page.screenshot({ path: `${OUT}/shot-28-提问抽屉.png` });
}
console.log('=== 错误条 ===', JSON.stringify(scanErrors(await page.snapshot())));
