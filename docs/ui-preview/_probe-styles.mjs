import fs from 'node:fs';

const OUT = 'C:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-goal-contract/.agents/worktrees/dsh-080c1904-94df/docs/ui-preview';
const task = await taskSpace('ui-current-panel');
const page = task.page('p1');

const info = await page.evaluate(() => {
  const all = [...document.querySelectorAll('*')];
  const heading = all.find((el) => (el.textContent || '').trim() === '目标里程碑详情');
  let panel = heading;
  for (let i = 0; i < 10 && panel; i += 1) {
    const t = panel.textContent || '';
    if (t.includes('打开目标执行文档') && t.includes('未完结事项') && t.includes('目标和里程碑变更台账')) break;
    panel = panel.parentElement;
  }
  const styleOf = (el) => {
    if (!el) return null;
    const c = getComputedStyle(el);
    return {
      bg: c.backgroundColor, color: c.color, font: c.fontFamily + ' / ' + c.fontSize + ' / ' + c.fontWeight,
      border: c.border, borderTop: c.borderTop, padding: c.padding, radius: c.borderRadius,
      display: c.display, gap: c.gap, grid: c.gridTemplateColumns, width: c.width, height: c.height,
    };
  };
  const root = getComputedStyle(document.documentElement);
  const vars = {};
  const text = panel ? panel.outerHTML : '';
  for (const m of text.matchAll(/var\((--[a-zA-Z0-9-_]+)/g)) {
    const name = m[1];
    if (!(name in vars)) vars[name] = root.getPropertyValue(name).trim();
  }
  const top = panel && panel.querySelector('button[aria-label="打开目标执行文档"]') ? panel.querySelector('button[aria-label="打开目标执行文档"]').parentElement : null;
  const colTitles = ['目标里程碑详情', '未完结事项', '目标和里程碑变更台账'];
  const cols = all.filter((el) => colTitles.includes((el.textContent || '').trim()) && el.children.length === 0);
  return {
    panel: panel ? {
      tag: panel.tagName,
      rect: panel.getBoundingClientRect().toJSON(),
      style: styleOf(panel),
      textLen: (panel.textContent || '').length,
    } : null,
    top: styleOf(top),
    cols: cols.map((el) => ({ text: (el.textContent || '').trim(), style: styleOf(el) })),
    vars,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    bodyColor: getComputedStyle(document.body).color,
    font: getComputedStyle(document.body).fontFamily,
  };
});

fs.writeFileSync(OUT + '/_current-panel-style.json', JSON.stringify(info, null, 2));
console.log(JSON.stringify(info, null, 2).slice(0, 12000));
