import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const task = await taskSpace('ui-current-panel');
const page = task.page('p1');

const info = await page.evaluate(() => {
  const bar = document.querySelector('[data-role="settings-bar"]');
  const parent = bar ? bar.parentElement : null;
  return {
    parentTag: parent ? parent.tagName : '',
    parentRole: parent ? (parent.getAttribute('data-role') || '') : '',
    parentText: parent ? (parent.textContent || '').slice(0, 200) : '',
    html: parent ? parent.outerHTML : '',
  };
});
fs.writeFileSync(OUT + '/_settings-parent.html', info.html);
console.log('LEN=' + info.html.length + ' role=' + info.parentRole + ' tag=' + info.parentTag);
console.log(info.parentText);
console.log(info.html.slice(0, 2000));
