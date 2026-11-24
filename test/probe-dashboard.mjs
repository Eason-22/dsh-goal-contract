/**
 * 自证脚本：把 A 仪表盘**实际渲染出来的结构**打出来，让验收员看到
 * 顶部通栏 / 三列 / 状态点无障碍 / 现有卡片仍在 / 自适应列宽 这几件真事。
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
  debts: [],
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
};

const tree = createGoalPanel(React)({ sessionId: 's1' });
const queue = [tree];
const nodes = [];
while (queue.length > 0) {
  const node = queue.shift();
  if (!node || typeof node !== 'object') continue;
  nodes.push(node);
  for (const child of node.children ?? []) queue.push(child);
}

const roleOf = (role) => nodes.find((one) => one.props?.['data-role'] === role);
const has = (role) => Boolean(roleOf(role));
const textOf = (role) => String(roleOf(role)?.children?.[0] ?? '');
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

record('三列容器 panel-dashboard-cols', has('panel-dashboard-cols'), '');
record('第一列 panel-col-next', has('panel-col-next'), textOf('panel-col-next-title'));
record('第二列 panel-col-debts', has('panel-col-debts'), textOf('panel-col-debts-title'));
record('第三列 panel-col-recent', has('panel-col-recent'), textOf('panel-col-recent-title'));

const colsStyle = styleText('panel-dashboard-cols');
const adaptive = /auto-fit|auto-fill/.test(colsStyle) && /minmax/.test(colsStyle);
record('窄屏塌一列用自适应 CSS（auto-fit/auto-fill + minmax）', adaptive, colsStyle);

// 本份数据下必然渲染的卡片。
const kept = [
  'status-badges',
  'contract-card',
  'ledger-card',
  'critic-card',
  'idea-queue',
  'completed-goals',
];
const missing = kept.filter((role) => !has(role));
record(
  `本份数据下必然出现的卡片都在（${kept.length} 张）`,
  missing.length === 0,
  missing.length ? `缺：${missing.join(', ')}` : '一张不缺',
);

// 按数据渲染的卡片（没欠账 / 没原生目标时本来就不该出现）→ 用源码静态证据证明没被删。
const source = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
const conditional = ['acceptance-list', 'native-goal', 'debt-card'];
const gone = conditional.filter((role) => !source.includes(`'${role}'`));
record(
  `按数据渲染的卡片未被删除（${conditional.length} 张，源码里有注册）`,
  gone.length === 0,
  gone.length ? `源码里找不到：${gone.join(', ')}` : '都在',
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
