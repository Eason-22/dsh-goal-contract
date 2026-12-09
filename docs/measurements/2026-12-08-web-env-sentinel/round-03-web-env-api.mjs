// t1 环境实测 round-03 —— 验插件**服务端**在这次重启后确实活着（不是只有前端页签壳）。
//
// 判据：
//   ④ 在浏览器会话里 fetch 插件自己的 HTTP 路由 /api/dsh-goal-contract/state 与 /debts，
//      期望 200 + 真数据（浏览器自带鉴权 cookie；裸 curl 拿不到 cookie 会是 401）。
//
// 重跑方式见 round-01-web-env.mjs 顶部注释。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-env-sentinel';
const fs = await import('node:fs/promises');

const TOKEN = 'cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const task = await taskSpace('goal-contract-sentinel-t1-web');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(8000);

const lines = [];

// ④-b 先从页面自己的请求里捞出当前会话 id（UI 一定带过 ?sessionId=）
const stateUrls = await page.evaluate(() =>
  performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.includes('/api/dsh-goal-contract/state'))
);
console.log('=== ④-b UI 自己的 state 请求 ===');
for (const u of stateUrls.slice(0, 3)) console.log('  ' + u);
const sid = (stateUrls[0] || '').match(/sessionId=([^&]+)/)?.[1]
  // UI 的 state 请求不带 query（走 POST），所以回退用本实例自己账本里出现过的会话 id（GET 只读，不写账本）
  ?? 'session-106ab23c-ef49-47ab-bb10-284a3f85e8db';
console.log('=== ④-b 当前 sessionId ===', sid);

const targets = [
  '/api/dsh-goal-contract/state',
  '/api/dsh-goal-contract/debts',
  ...(sid ? [`/api/dsh-goal-contract/state?sessionId=${encodeURIComponent(sid)}`] : []),
];
for (const p of targets) {
  const r = await page.evaluate(async (path) => {
    try {
      const res = await fetch(path, { credentials: 'include' });
      const body = await res.text();
      return { ok: true, status: res.status, len: body.length, body };
    } catch (e) {
      return { ok: false, status: -1, len: 0, body: String(e) };
    }
  }, p);
  const line = `=== ④ ${p} === status=${r.status} bytes=${r.len} ok=${r.ok}`;
  console.log(line);
  lines.push(line);
  lines.push(r.body.slice(0, 1200));
}

const out = lines.join('\n');
await fs.writeFile(OUT + '/api-routes-01.txt', out, 'utf8');
console.log('=== ④ 路由读数已存 ===', OUT + '/api-routes-01.txt');
console.log(out.slice(0, 2000));
