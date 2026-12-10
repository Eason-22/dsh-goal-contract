const task = await taskSpace('preview-final');
const page = task.page('p1');
await page.goto('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/v5-preview.html');
await page.waitForTimeout(700);
const info = await page.evaluate(() => {
  const q = (r) => document.querySelector('#panelHost [data-role="' + r + '"]');
  const rect = (el) => el ? { x: Math.round(el.getBoundingClientRect().x), y: Math.round(el.getBoundingClientRect().y), w: Math.round(el.getBoundingClientRect().width) } : null;
  const grid = document.querySelector('#panelHost [data-role="panel-dashboard-cols"]');
  return {
    viewport: innerWidth,
    gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns : '',
    plan: rect(q('panel-col-plan')),
    next: rect(q('panel-col-next')),
    debts: rect(q('panel-col-debts')),
    recent: rect(q('panel-col-recent')),
    ask: rect(document.querySelector('.ask-card')),
    error: document.body.textContent.includes('PREVIEW ERROR'),
  };
});
console.log(JSON.stringify(info, null, 2));
