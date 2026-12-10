const task = await taskSpace('preview-final');
const page = task.page('p1');
const info = await page.evaluate(() => ({
  ledger: !!document.querySelector('[data-role="panel-col-recent"]'),
  ledgerText: (document.querySelector('[data-role="panel-col-recent"]')?.textContent || '').slice(0, 80),
  tabs: (document.querySelector('[data-role="goal-tabs"]')?.textContent || '').slice(0, 80),
  ask: (document.querySelector('.ask-card')?.textContent || '').slice(0, 160),
  askResult: document.getElementById('askResult')?.textContent || '',
  settingsExtra: (document.querySelector('#settingsOverlay .settings-extra')?.textContent || '').slice(0, 300),
  settingsGroups: document.querySelectorAll('#settingsOverlay .settings-extra .settings-group').length,
  settingsSwitches: document.querySelectorAll('#settingsOverlay .settings-extra .switch').length,
  panelCards: document.querySelectorAll('#panelHost [data-role="panel-col-next"],#panelHost [data-role="panel-col-debts"],#panelHost [data-role="panel-col-recent"],#panelHost [data-role="panel-col-plan"]').length,
  error: document.body.textContent.includes('PREVIEW ERROR'),
}));
console.log(JSON.stringify(info, null, 2));
