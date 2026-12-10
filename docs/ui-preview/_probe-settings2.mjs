import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const task = await taskSpace('ui-current-panel');
const page = task.page('p1');

const html = await page.evaluate(() => {
  const back = document.querySelector('[aria-label="返回目标面板"]');
  let el = back;
  for (let i = 0; i < 12 && el; i += 1) {
    const t = el.textContent || '';
    if (t.includes('二审') && t.includes('轮次控制') && t.includes('保存')) break;
    el = el.parentElement;
  }
  return el ? el.outerHTML : '';
});
fs.writeFileSync(OUT + '/_settings.html', html);
console.log('LEN=' + html.length);
console.log(html.slice(0, 2500));
