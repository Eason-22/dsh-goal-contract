/**
 * 「目标追踪」页签里的两个子页签 + 欠账子页的交互（t14）。
 *
 * ★ 这里钉住三件真机踩过的事：
 *   ① 顶层只有**一个**页签，欠账清单是它里面的**子页签**（不是左侧栏条目）；
 *   ② 「不追究了」写回**本会话** —— 载荷里那一列 `sessionId` 是空串时也要写对地方
 *      （真机现象：点了没反应、账本里没有记录、界面毫无提示）；
 *   ③ 写回失败**必须在行内显示中文原因**（不许静默无反应）。
 *
 * ⚠ 本文件**不写命名辅助函数**：一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GOAL_SUB_TABS,
  createDebtCardSection,
  createGoalTabs,
  postDebtWrite,
  registerGoalContract,
} from '../src/client.js';

// ── 假 React（状态能改：setState 之后重新渲染，模拟真实交互） ────────────────
const makeReact = () => {
  const states = [];
  let cursor = 0;
  return {
    states,
    reset: () => { cursor = 0; },
    React: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: (initial) => {
        const i = cursor++;
        if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
        const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
        return [states[i], set];
      },
      useEffect: (fn) => { fn(); },
    },
  };
};

// ── 在假树上按 data-role 找东西（两种：第一个 / 全部） ────────────────────────
const findAll = (tree, role, out = []) => {
  if (Array.isArray(tree)) { for (const item of tree) findAll(item, role, out); return out; }
  if (!tree || typeof tree !== 'object') return out;
  if (tree.props && tree.props['data-role'] === role) out.push(tree);
  for (const child of tree.children ?? []) findAll(child, role, out);
  return out;
};
const findOne = (tree, role) => findAll(tree, role)[0] ?? null;

test('★ 页签里有三个子页签：「目标契约」/「本会话未完结事项」/「设置」，默认契约、点一下能切过去', () => {
  // ★ 用户拍板改名：「欠账清单」容易跟 API 账单混 → 「本会话未完结事项」。
  // ★ 2026-11-07 加第三个「设置」：用户原话「10的配置页没有做好啊…要不你把二审模型
  //   和这个轮次的配置也放到同一个页面吧，就跟目标契约平级」。
  assert.deepEqual(
    GOAL_SUB_TABS.map((tab) => tab.label),
    ['目标契约', '本会话未完结事项', '设置'],
  );
  const { React, reset } = makeReact();
  const Tabs = createGoalTabs(React);
  const contractPage = { type: 'div', props: { 'data-role': 'contract-page' }, children: [] };
  const debtsPage = { type: 'div', props: { 'data-role': 'debts-page' }, children: [] };
  const settingsPage = { type: 'div', props: { 'data-role': 'settings-page' }, children: [] };
  const render = () => { reset(); return Tabs({ children: [contractPage, debtsPage, settingsPage] }); };

  const tree = render();
  const tabs = findAll(tree, 'goal-tab');
  assert.equal(tabs.length, 3, '三个子页签');
  assert.deepEqual(tabs.map((tab) => tab.props['data-tab']), ['contract', 'debts', 'settings']);
  assert.equal(tabs[0].props['aria-selected'], 'true', '默认选中「目标契约」');
  assert.equal(tabs[1].props['aria-selected'], 'false');
  // ★ 默认显示的是契约那一页（欠账那一页还没切过去）。
  assert.equal(findOne(tree, 'goal-tabpage').props['data-tab'], 'contract');
  assert.ok(findOne(tree, 'contract-page'), '契约页在');
  assert.equal(findOne(tree, 'debts-page'), null, '欠账页此刻不显示');

  // ★ 点「本会话未完结事项」→ 切过去（换的是真按钮，不是假数据）。
  const debtsTab = findAll(render(), 'goal-tab')[1];
  assert.equal(debtsTab.type, 'button', '是**真按钮**（键盘可达）');
  debtsTab.props.onClick();
  const after = render();
  assert.equal(findOne(after, 'goal-tabpage').props['data-tab'], 'debts', '切到未完结事项');
  assert.ok(findOne(after, 'debts-page'), '未完结事项页在');
  assert.equal(findOne(after, 'contract-page'), null, '契约页此刻不显示');
  // ★ 子页签要**一眼能看到**（用户原话：太小、太淡）：字号 14px + 选中态主色下划线。
  assert.equal(tabs[0].props.style.fontSize, '14px', '子页签字号加大到 14px');
  assert.match(String(tabs[0].props.style.borderBottom), /business-primary/, '选中态有主色下划线');
  assert.notEqual(String(tabs[1].props.style.borderBottom), String(tabs[0].props.style.borderBottom), '未选中态没有那条下划线（但字仍然可读）');
  assert.equal(tabs[1].props.style.color, 'var(--dsw-alias-label-secondary)', '未选中态保持可读对比度');
});

test('★ 顶层只有一个页签、左侧栏没有欠账入口（欠账清单进子页签了）', () => {
  const injections = [];
  const registrations = [];
  const ctx = {
    get: () => undefined,
    slots: {
      inject: (slot, callback) => { injections.push(slot); callback(); },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
  };
  assert.equal(registerGoalContract(ctx, { createElement: () => null }), true);
  assert.ok(injections.includes('conversation.view'), '页签照旧注册');
  assert.ok(injections.includes('conversation.input.dock'), '同步按钮照旧注册');
  assert.ok(!injections.includes('sidebar.panellist'), '左侧栏不再有图标条目');
  assert.ok(!injections.includes('main'), '左侧栏不再有 keyed 正文');
  assert.ok(!registrations.some((item) => item.options.id === 'dsh-goal-contract-debts'), '没有那个图标 id');
  assert.ok(!registrations.some((item) => item.options.key === 'dsh-goal-contract-debts'), '没有那个键位');
});

test('★ 欠账子页：载荷里没有 sessionId 时，「不追究了」照样写回**本会话**（真机「点了没反应」的根因）', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    // ★ 这一行**故意不带 sessionId**（服务端以前那一列是空的）。
    const props = {
      sessionId: 's1',
      onChanged: () => {},
      debts: [{ id: 'd1', type: 'promise', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
      waived: [],
    };
    const render = () => { reset(); return Card(props); };
    const tree = render();
    const button = findOne(tree, 'debt-waive');
    assert.ok(button, '每行有「不追究」按钮');
    // ★ 用户拍板：表格里没有内联理由框 → 点「不追究」**弹小窗**写理由 → 确认才写回。
    button.props.onClick();
    assert.ok(findOne(render(), 'debt-waive-dialog'), '点了「不追究」弹出小窗');
    findOne(render(), 'debt-waive-confirm').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const writes = calls.filter((call) => call.body.op === 'settle');
    assert.equal(writes.length, 1, '确认「不追究」要发一次写回（不许一个请求都不发）');
    assert.equal(writes[0].body.sessionId, 's1', '写回**本会话**（载荷那列空着也要写对地方）');
    assert.equal(writes[0].body.how, 'waive');
    assert.equal(writes[0].body.id, 'd1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 欠账子页：「不追究了」失败要在行内显示**中文原因**（不许静默无反应）', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({ ok: false, error: 'session-not-current' }),
  });
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = {
      sessionId: 's1',
      onChanged: () => {},
      debts: [{ id: 'd1', type: 'promise', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
      waived: [],
    };
    const render = () => { reset(); return Card(props); };
    // ★ 新流程：点「不追究」→ 弹小窗 → 确认 → 才写回（失败要在行内显示中文原因）。
    findOne(render(), 'debt-waive').props.onClick();
    findOne(render(), 'debt-waive-confirm').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const after = render();
    const error = findOne(after, 'debt-row-error');
    assert.ok(error, '失败要在那一行显示原因');
    assert.match(String(error.children?.[0] ?? ''), /宿主不认识这个会话/, '给的是中文，不是英文码');
    assert.ok(!/session-not-current/.test(String(error.children?.[0] ?? '')), '英文码不许直接甩给用户');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 欠账子页：新增一条写回本会话（内容 + 证据 → 请求带上会话 id）', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = { sessionId: 's1', onChanged: () => {}, debts: [], waived: [] };
    const render = () => { reset(); return Card(props); };
    // ① 证据没填 → 不许发请求。
    findOne(render(), 'debt-add-content').props.onChange({ target: { value: '欠一条' } });
    findOne(render(), 'debt-add-submit').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    assert.equal(calls.filter((call) => call.body.op === 'add').length, 0, '证据没填 → 不许发出去');

    // ② 内容 + 证据都有 → 写回本会话。
    findOne(render(), 'debt-add-content').props.onChange({ target: { value: '欠一条' } });
    findOne(render(), 'debt-add-evidence').props.onChange({ target: { value: 'docs/x.md' } });
    findOne(render(), 'debt-add-submit').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const adds = calls.filter((call) => call.body.op === 'add');
    assert.equal(adds.length, 1, '有证据 → 写回一次');
    assert.equal(adds[0].body.sessionId, 's1');
    assert.equal(adds[0].body.content, '欠一条');
    assert.equal(adds[0].body.evidence, 'docs/x.md');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 欠账子页：勾掉一条 → 写回本会话（how=done）', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = {
      sessionId: 's1',
      onChanged: () => {},
      debts: [{ id: 'd1', type: 'promise', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
      waived: [],
    };
    const render = () => { reset(); return Card(props); };
    const checkbox = findOne(render(), 'debt-settle');
    assert.ok(checkbox, '每行有勾选框');
    assert.equal(checkbox.props.checked, false, '勾选框是受控的');
    checkbox.props.onChange();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const writes = calls.filter((call) => call.body.op === 'settle');
    assert.equal(writes.length, 1, '勾一格要发一次写回');
    assert.equal(writes[0].body.how, 'done');
    assert.equal(writes[0].body.sessionId, 's1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 欠账子页：别的会话的欠账**默认折叠**，展开看得到（全局视野还在）', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = String(init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          debts: [{ id: 'x1', sessionId: 'other-session', type: 'owed', content: '别的会话欠的', evidence: 'docs/y.md', status: 'open', at: Date.now(), source: 'model' }],
          waived: [],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = { sessionId: 's1', onChanged: () => {}, debts: [], waived: [] };
    const render = () => { reset(); return Card(props); };
    render();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const after = render();
    const toggle = findOne(after, 'debt-other-toggle');
    assert.ok(toggle, '底部有「其他会话的未完结事项」的折叠开关');
    assert.equal(toggle.props['aria-expanded'], 'false', '默认折叠');
    assert.match(JSON.stringify(after), /其他会话的未完结事项（1）/);
    assert.equal(findOne(after, 'debt-other-list'), null, '折叠时不列别的会话的欠账');

    toggle.props.onClick();
    const expanded = render();
    assert.equal(findOne(expanded, 'debt-other-toggle').props['aria-expanded'], 'true', '展开后');
    assert.ok(findOne(expanded, 'debt-other-list'), '展开后列出别的会话的欠账');
    assert.match(JSON.stringify(expanded), /别的会话欠的/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 共享件：写回失败一定要带一句中文原因（没有会话 id 时也不发请求）', async () => {
  const originalFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called += 1; return { ok: true, json: async () => ({ ok: true }) }; };
  try {
    const noSession = await postDebtWrite('', { op: 'add', type: 'promise', content: 'x', evidence: 'y' });
    assert.equal(noSession.ok, false);
    assert.match(noSession.reason, /会话/, '要说清为什么写不了');
    assert.equal(called, 0, '没有会话 id → 一个请求都不许发');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
