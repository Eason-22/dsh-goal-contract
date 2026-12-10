const task = await taskSpace('preview-final');
const page = task.page('p1');
await page.goto('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/v5-preview.html');
await page.waitForTimeout(700);
await page.evaluate(() => document.querySelector('[aria-label="打开设置（二审与轮次控制）"]').click());
await page.waitForTimeout(500);
const info = await page.evaluate(() => {
  const host = document.getElementById('settingsOverlay');
  const text = host ? host.textContent : '';
  return {
    event: text.includes('插话开关（事件类）'),
    safety: text.includes('安全拦截（安全类）'),
    oldClassGone: !text.includes('分类开关'),
    detectorNote: text.includes('只有你能关'),
    save: (text.match(/保存/g) || []).length,
    hasCritic: text.includes('二审'),
    hasBreak: text.includes('强制打断'),
    hasDetector: text.includes('检测器'),
  };
});
await page.screenshot({ path: 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/_preview-settings-final.png' });
console.log(JSON.stringify(info, null, 2));
