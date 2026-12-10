import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const task = await taskSpace('preview-final');
const page = task.page('p1');
await page.goto('file:///C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview/v5-preview.html');
await page.waitForTimeout(900);
let snap = await page.snapshot();
const has = (s) => snap.includes(s);
console.log('PANEL', JSON.stringify({
  plan: has('执行方案'), milestone: has('目标里程碑详情'), pending: has('未完结事项'),
  ledger: has('目标和里程碑变更台账'), recall: has('召回记录'), changes: has('改动记录'),
  ask: has('需要你确认'), tabs: has('目标契约选项卡'), error: has('PREVIEW ERROR'),
}));

await page.evaluate(() => document.querySelector('[aria-label="打开设置（二审与轮次控制）"]').click());
await page.waitForTimeout(500);
snap = await page.snapshot();
console.log('SETTINGS', JSON.stringify({
  critic: has('二审'), round: has('轮次控制'), switches: has('分类开关'),
  userOnly: has('只有你能关'), back: has('返回目标面板'), error: has('PREVIEW ERROR'),
}));
await page.screenshot({ path: OUT + '/_preview-settings-check.png' });

await page.evaluate(() => document.querySelector('[data-role="settings-back"]').click());
await page.waitForTimeout(200);
await page.evaluate(() => document.querySelector('[data-ask="yes"]').click());
await page.waitForTimeout(200);
snap = await page.snapshot();
console.log('ASK', JSON.stringify({ approved: has('已批准'), error: has('PREVIEW ERROR') }));

await page.evaluate(() => document.querySelector('[aria-label="打开目标执行文档"]').click());
await page.waitForTimeout(300);
snap = await page.snapshot();
console.log('DOC', JSON.stringify({ background: has('背景与目标'), unresolved: has('未完结事项（下一轮接着做）'), error: has('PREVIEW ERROR') }));
await page.screenshot({ path: OUT + '/_preview-doc-check.png' });
