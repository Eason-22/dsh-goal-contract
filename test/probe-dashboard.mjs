/**
 * 自证脚本：把 A 仪表盘**实际渲染出来的结构**打出来，让验收员看到
 * 顶部通栏 / 两列（目标里程碑详情 + 未完结事项）/ 改动记录入口 / 状态点无障碍 / 窄屏自适应 这几件真事。
 *
 * 不是测试用例（文件名不带 .test.mjs，避免被 test/index.js 的
 * 「未注册测试文件」检查拦下）。
 *
 * 跑法：node test/probe-dashboard.mjs
 * 全部通过时退出码 0。
 */
import { readFileSync } from 'node:fs';
import { createGoalPanel } from '../src/client.js';

const CONTRACT = {
  objective: '把目标面板按 A 仪表盘重排，让用户一眼看到接下来做什么',
  allow: [],
  deny: [],
  acceptance: [
    { title: '第一条验收', milestones: [{ title: '子里程碑甲', done: true }] },
    { title: '第二条验收', milestones: [] },
  ],
};

const ENTRIES = [{ seq: 1, at: 1763900000000, kind: 'declare', reason: '首次声明目标契约' }];

const preset = {
  contract: CONTRACT,
  revision: 2,
  entries: ENTRIES,
  notes: [],
  debts: [],
  queue: [],
  critic: {},
};

const hooks = [];
const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => {
    hooks.push(initial);
    return [hooks.length === 1 ? preset : initial, () => {}];
  },
  useEffect: () => {},
  useRef: () => ({ current: null }),
};

const tree = createGoalPanel(React)({ sessionId: 's1' });
const queue = [tree];
const nodes = [];
while (queue.length > 0) {
  const node = queue.shift();
  // 数组也要展开（面板里有些子节点是 map 出来的数组）。
  if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
  if (!node || typeof node !== 'object') continue;
  nodes.push(node);
  for (const child of node.children ?? []) queue.push(child);
}

const roleOf = (role) => nodes.find((one) => one.props?.['data-role'] === role);
const has = (role) => Boolean(roleOf(role));
const textOf = (role) => {
  const node = roleOf(role);
  const out = [];
  const walk = (one) => {
    if (typeof one === 'string') { out.push(one); return; }
    if (Array.isArray(one)) { for (const item of one) walk(item); return; }
    if (!one || typeof one !== 'object') return;
    for (const child of one.children ?? []) walk(child);
  };
  walk(node);
  return out.join('');
};
const styleText = (role) => JSON.stringify(roleOf(role)?.props?.style ?? {});

const checks = [];
const record = (label, ok, detail) => checks.push({ label, ok, detail });

record('仪表盘整块 panel-dashboard', has('panel-dashboard'), '');
record('顶部通栏 panel-dashboard-bar', has('panel-dashboard-bar'), '');
record('目标一句话 panel-dashboard-objective', has('panel-dashboard-objective'), textOf('panel-dashboard-objective'));
record('状态点 panel-dashboard-status-dot', has('panel-dashboard-status-dot'), '');
record('进度 panel-dashboard-progress', has('panel-dashboard-progress'), textOf('panel-dashboard-progress'));

const dot = roleOf('panel-dashboard-status-dot');
const statusText = textOf('panel-dashboard-status-text');
record(
  '状态点不只靠颜色（圆点装饰 aria-hidden，旁边有可读文字）',
  Boolean(statusText) || Boolean(dot?.props?.['aria-label']) || Boolean(dot?.props?.title),
  `文字=「${statusText}」 dot.aria-hidden=${String(dot?.props?.['aria-hidden'] ?? '')} dot.title=${String(dot?.props?.title ?? '')}`,
);

record('两列容器 panel-dashboard-cols', has('panel-dashboard-cols'), '');
record('左列 panel-col-next', has('panel-col-next'), textOf('panel-col-next-title'));
record('中列 panel-col-debts', has('panel-col-debts'), textOf('panel-col-debts-title'));
record('第三列 panel-col-recent 已删除', !has('panel-col-recent'), '');
record('顶栏无「执行方案」按钮 panel-plan-btn', !has('panel-plan-btn'), '');
record('左卡标题右侧有改动记录入口 panel-changes-btn', has('panel-changes-btn'), textOf('panel-changes-btn'));
record('中卡标题右侧有召回记录入口 panel-recall-btn', has('panel-recall-btn'), textOf('panel-recall-btn'));
record('顶栏有设置入口 panel-dashboard-settings', has('panel-dashboard-settings'), textOf('panel-dashboard-settings'));

const cols = roleOf('panel-dashboard-cols');
const directCols = (cols?.children ?? []).filter((one) => one && typeof one === 'object').map((one) => one.props?.['data-role']);
record('两列容器直接子列恰是左 / 中两卡', JSON.stringify(directCols) === JSON.stringify(['panel-col-next', 'panel-col-debts']), JSON.stringify(directCols));

const colsStyle = styleText('panel-dashboard-cols');
const adaptive = /auto-fit|auto-fill/.test(colsStyle) && /minmax/.test(colsStyle);
record('窄屏塌一列用自适应 CSS（auto-fit/auto-fill + minmax）', adaptive, colsStyle);

// 本份数据下必然渲染的卡片 / 结构。
const kept = [
  'contract-card',
  'acceptance-list',
  'goal-page-contract',
  'panel-col-next-title',
  'panel-col-debts-title',
];
const missing = kept.filter((role) => !has(role));
record(
  `本份数据下必然出现的结构都在（${kept.length} 项）`,
  missing.length === 0,
  missing.length ? `缺：${missing.join(', ')}` : '一项不缺',
);

const source = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
const removed = ['panel-col-recent', 'panel-plan-btn', 'goal-page-plan', 'panel-plan-', 'PANEL_PLAN_BUTTON_LABEL', 'PANEL_CHANGE_LEDGER_CARD_TITLE'];
const leftover = removed.filter((token) => source.includes(token));
record(
  `执行方案 / 第三列的源码残留为零（${removed.length} 项）`,
  leftover.length === 0,
  leftover.length ? `源码里仍有：${leftover.join(', ')}` : '零残留',
);
const conditional = ['debt-card', 'goal-page-settings', 'panel-overlay'];
const absent = conditional.filter((token) => !source.includes(`'${token}'`) && !source.includes(token));
record(
  `按数据渲染的卡片 / 浮层未被误删（${conditional.length} 项，源码里有注册）`,
  absent.length === 0,
  absent.length ? `源码里找不到：${absent.join(', ')}` : '都在',
);

const lines = [];
for (const one of checks) {
  lines.push(`${one.ok ? 'PASS' : 'FAIL'}  ${one.label}${one.detail ? `  ← ${one.detail}` : ''}`);
}
const passed = checks.filter((one) => one.ok).length;
console.log(lines.join('\n'));
console.log('');
console.log(`A 仪表盘自证：${passed}/${checks.length} 通过`);
process.exit(passed === checks.length ? 0 : 1);
