// t1 环境实测 round-02 ——
//   ② 点开「目标契约」页签，确认面板真的渲染出来（不是只有页签壳）
//   ③ 哈希反证：宿主实际下发的 client bundle 与**工作树**的 dist/client.js 同哈希，
//      与**主工作树**的 dist/client.js 不同哈希 → 证明跑的确实是工作树这份代码。
//
// 重跑方式见 round-01-web-env.mjs 顶部注释。
const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/docs/measurements/2026-12-08-web-env-sentinel';
const fs = await import('node:fs/promises');
const crypto = await import('node:crypto');

const TOKEN = 'cC25SvstNOLTA5q4qSFIj-XOb8TvzU9L8LbdAXm12fk';
const URL = `http://127.0.0.1:5601/?token=${TOKEN}`;

const WORKTREE_DIST = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-d8193892-092e/dist/client.js';
const MAIN_DIST = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/dist/client.js';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const task = await taskSpace('goal-contract-sentinel-t1-web');
const page = task.page('p1');
await page.goto(URL);
await page.waitForTimeout(9000);

const before = await page.snapshot();
console.log('=== ② 页签存在 ===', /role:tab\[name="目标契约"\]/.test(before));
await page.click('loc=role:tab[name="目标契约"]', { label: '打开目标契约页签' });
await page.waitForTimeout(2500);

const snap2 = await page.snapshot();
await fs.writeFile(OUT + '/snapshot-02-打开目标契约页签.txt', snap2, 'utf8');
console.log('=== ② 打开后 snapshot 前 60 行 ===');
console.log(snap2.split('\n').slice(0, 60).join('\n'));

await page.screenshot({ path: OUT + '/shot-02-打开目标契约页签.png' });
console.log('=== ② 截图已存 ===', OUT + '/shot-02-打开目标契约页签.png');

// ── ③ 哈希反证：宿主下发的 bundle vs 工作树 / 主工作树 ──────────────────────
const urls = await page.evaluate(() => {
  const set = new Set();
  for (const s of document.querySelectorAll('script[src]')) set.add(s.getAttribute('src'));
  for (const r of performance.getEntriesByType('resource')) {
    if (/goal-contract/i.test(r.name)) set.add(r.name);
  }
  return [...set];
});
console.log('=== ③ 页面里与 goal-contract 相关的资源 ===');
for (const u of urls) console.log('  ' + u);

const wtBuf = await fs.readFile(WORKTREE_DIST);
let mainBuf = null;
try { mainBuf = await fs.readFile(MAIN_DIST); } catch { mainBuf = null; }
console.log('=== ③ 工作树 dist/client.js sha256 ===', sha(wtBuf), 'bytes=', wtBuf.length);
console.log('=== ③ 主工作树 dist/client.js sha256 ===', mainBuf ? sha(mainBuf) : '(读不到)', 'bytes=', mainBuf ? mainBuf.length : '-');

for (const u of urls) {
  if (!/goal-contract/i.test(u)) continue;
  let abs = u;
  if (abs.startsWith('/')) abs = 'http://127.0.0.1:5601' + abs;
  try {
    const res = await fetch(abs, { headers: { cookie: 'dsh_token=' + TOKEN } });
    const buf = Buffer.from(await res.arrayBuffer());
    const h = sha(buf);
    console.log('=== ③ 宿主下发 ===', abs);
    console.log('    status=', res.status, 'bytes=', buf.length, 'sha256=', h);
    console.log('    与工作树一致？', h === sha(wtBuf));
    console.log('    与主工作树一致？', mainBuf ? h === sha(mainBuf) : '(主工作树无 dist)');
    await fs.writeFile(OUT + '/served-client-bundle.sha256', `served  ${h}  ${abs}\nworktree ${sha(wtBuf)}  ${WORKTREE_DIST}\nmain     ${mainBuf ? sha(mainBuf) : 'NA'}  ${MAIN_DIST}\n`, 'utf8');
  } catch (e) {
    console.log('=== ③ 取 bundle 失败 ===', abs, String(e));
  }
}
