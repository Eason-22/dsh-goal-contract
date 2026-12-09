// t1 环境实测 —— 确认 WSL 托管 web 实例（127.0.0.1:5601）加载的是**本次工作树**的
// dsh-goal-contract，且页面里能看到「目标契约」页签。
//
// 判据：
//   ① 页面能打开（goto 成功、url 落回 /、title 非空）
//   ② snapshot 原文里出现「目标契约」（GOAL_TAB_LABEL，见 src/client.js:34）
//   ③ 截图存档
//
// 重跑方式：
//   ego-browser nodejs -e "await import('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-env-sentinel/round-01-web-env.mjs')"
//   ※ token 每次重启都会变，跑之前先读 /home/fg/.dsh/storages/dsh-autorestart/access.json 并改这里的 TOKEN。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-env-sentinel';
const fs = await import('node:fs/promises');

const TOKEN = 'cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const task = await taskSpace('goal-contract-sentinel-t1-web');
const page = task.page('p1');

await page.goto(URL);
await page.waitForTimeout(9000); // DSH web UI 首屏要几秒

console.log('=== ① url ===', await page.url());
console.log('=== ① title ===', await page.title());

const snap = await page.snapshot();
await fs.writeFile(OUT + '/snapshot-01-首屏.txt', snap, 'utf8');

console.log('=== ① snapshot 前 40 行 ===');
console.log(snap.split('\n').slice(0, 40).join('\n'));

const hits = snap.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => x.l.includes('目标契约'));
console.log('=== ② 「目标契约」命中行数 ===', hits.length);
for (const h of hits.slice(0, 12)) console.log(`  L${h.n}: ${h.l.trim()}`);

// 页签本身是 role=tab / role=button，带 aria-label=目标契约（src/client.js:9967）
const tabs = await page.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('[role="tab"],button,[role="button"]')) {
    const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
    if (label.includes('目标契约')) {
      out.push({ tag: el.tagName, role: el.getAttribute('role'), label, text: (el.textContent ?? '').trim().slice(0, 60) });
    }
  }
  return out;
});
console.log('=== ② 页签元素 ===', JSON.stringify(tabs, null, 2));

await page.screenshot({ path: OUT + '/shot-01-首屏.png' });
console.log('=== ③ 截图已存 ===', OUT + '/shot-01-首屏.png');
