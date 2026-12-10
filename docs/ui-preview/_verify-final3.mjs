const task = await taskSpace('preview-final');
const page = task.page('p1');
await page.goto('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/v5-preview.html');
await page.waitForTimeout(800);
const main = await page.evaluate(() => {
  const panel = document.querySelector('#panelHost');
  const q = (r) => panel.querySelector('[data-role="' + r + '"]');
  const recent = q('panel-col-recent');
  return {
    topButtons: [...panel.querySelectorAll('[data-role="panel-dashboard-bar"] button')].map((b) => b.textContent.trim()),
    docButtonGone: !q('panel-execdoc-btn'),
    planButton: q('panel-plan-btn')?.textContent?.trim() || '',
    changesLink: !!panel.querySelector('[data-title-link="改动记录"]'),
    recallLink: !!panel.querySelector('[data-title-link="召回记录"]'),
    recentContentVisible: !!recent && [...recent.querySelectorAll('[data-role="ledger-filter-chips"],[data-role="panel-recent-scroll"]')].every((p) => p.style.display !== 'none'),
    changesModalHidden: document.getElementById('changesModal')?.hidden === true,
    recallModalHidden: document.getElementById('recallModal')?.hidden === true,
    planModalHidden: document.getElementById('planModal')?.hidden === true,
  };
});
await page.screenshot({ path: 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/v5-preview.png' });
await page.evaluate(() => document.querySelector('[aria-label="打开设置（二审与轮次控制）"]').click());
await page.waitForTimeout(500);
const settings = await page.evaluate(() => {
  const host = document.getElementById('settingsOverlay');
  const text = host ? host.textContent : '';
  const cards = [...(host ? host.querySelectorAll('.gb-card') : [])];
  return {
    titles: cards.map((c) => (c.querySelector('h2, .settings-title')?.textContent || '').trim()).filter(Boolean),
    eventCard: text.includes('插话开关（事件类）'),
    safetyCard: text.includes('安全拦截（安全类）'),
    oldClassCardGone: !text.includes('分类开关'),
    detectorNote: text.includes('只有你能关'),
    saveButtons: [...(host ? host.querySelectorAll('.settings-save') : [])].length,
    widths: cards.map((c) => Math.round(c.getBoundingClientRect().width)),
  };
});
await page.screenshot({ path: 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/_preview-settings-final.png' });
console.log(JSON.stringify({ main, settings }, null, 2));
