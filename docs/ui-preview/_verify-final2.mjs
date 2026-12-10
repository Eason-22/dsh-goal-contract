const task = await taskSpace('preview-final');
const page = task.page('p1');
await page.goto('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/v5-preview.html');
await page.waitForTimeout(700);
const info = await page.evaluate(() => {
  const panel = document.querySelector('#panelHost');
  const q = (r) => panel.querySelector('[data-role="' + r + '"]');
  const rect = (el) => el ? { x: Math.round(el.getBoundingClientRect().x), y: Math.round(el.getBoundingClientRect().y), w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null;
  const recent = q('panel-col-recent');
  const filters = recent ? recent.querySelector('[data-role="ledger-filter-chips"]') : null;
  const scroll = recent ? recent.querySelector('[data-role="panel-recent-scroll"]') : null;
  return {
    topButtons: [...panel.querySelectorAll('[data-role="panel-dashboard-bar"] button')].map((b) => b.textContent.trim()),
    oldChangeBtn: !!q('panel-changelog-btn'),
    planBtn: !!q('panel-plan-btn'),
    planCard: !!q('panel-col-plan'),
    recentTitle: q('panel-col-recent-title')?.textContent?.trim() || '',
    recentContentHidden: !!filters && filters.style.display === 'none' && !!scroll && scroll.style.display === 'none',
    changesLink: !!panel.querySelector('[data-title-link="改动记录"]'),
    recallLink: !!panel.querySelector('[data-title-link="召回记录"]'),
    planModalHidden: document.getElementById('planModal')?.hidden === true,
    planCardRects: { next: rect(q('panel-col-next')), debts: rect(q('panel-col-debts')), recent: rect(recent) },
  };
});
console.log(JSON.stringify(info, null, 2));
