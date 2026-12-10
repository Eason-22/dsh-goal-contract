import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const task = await taskSpace('ui-current-panel');
const page = task.page('p1');

const html = await page.evaluate(() => {
  const all = [...document.querySelectorAll('*')];
  const heading = all.find((el) => (el.textContent || '').trim() === '目标里程碑详情');
  let panel = heading;
  for (let i = 0; i < 10 && panel; i += 1) {
    const t = panel.textContent || '';
    if (t.includes('打开目标执行文档') && t.includes('未完结事项') && t.includes('目标和里程碑变更台账')) break;
    panel = panel.parentElement;
  }
  return panel ? panel.outerHTML : '';
});

fs.writeFileSync(OUT + '/_current-panel.html', html);
console.log('LEN=' + html.length);
console.log(html.slice(0, 3000));
