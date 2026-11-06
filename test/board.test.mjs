/**
 * 左侧栏「欠账清单」那页的用例：**新增一条** + **不追究了** + **已豁免**分区。
 *
 * ★ 为什么单独一个文件：这一页以前只能看和勾掉（2026-11-05 真机发现的漂移），
 *   能力与页签那版**共用同一份实现**（共享件）—— 这一份文件锁住「共享件的行为」。
 *
 * ⚠ 本文件**不写命名辅助函数**：一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDebtAddForm,
  createDebtBoardPanel,
  createDebtWaiveControls,
  createDebtWaivedList,
  formatWaivedDebtRows,
  postDebtWrite,
} from '../src/client.js';

// 左侧栏那页的**钩子顺序**（改钩子顺序 → 这里的状态顺序要跟着改）：
// rows / waivedRows / notice / tick / settlingKey / rowErrors / waiveReasons / draft / targetSession
const ROWS = [
  {
    id: 'd1',
    type: 'promise',
    typeLabel: '承诺',
    content: '把报告发给松哥',
    evidence: 'docs/report.md',
    dueHint: '周三前',
    sessionId: 'sess-A',
    status: 'open',
    age: 3600_000,
    ageText: '1 小时',
    severity: 'normal',
    timeText: '19:00',
    source: 'model',
    check: '',
    sourceLabel: '模型记的',
  },
];

const WAIVED = [
  {
    id: 'd0',
    sessionId: 'sess-A',
    typeLabel: '尾巴',
    content: '删掉临时文件',
    evidence: 'tmp/x.log',
    waivedBy: 'user',
    waivePending: false,
    waivedAtText: '2 小时',
    waiveReason: '这次不算',
  },
];

test('★ 左侧栏那页：有「新增一条」的四栏 + 每行「不追究了」+「已豁免」分区', () => {
  const states = [ROWS, WAIVED, '', 0, '', {}, { 'sess-A|d1': '这次不算' }, { type: 'promise', content: '', evidence: '', dueHint: '' }, ''];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
  };
  const tree = createDebtBoardPanel(React)({ sessionId: 'sess-current' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  // ① 「新增一条」表单：四栏（类型 / 内容 / 证据 / 可延期）+ 提交按钮。
  assert.equal(collect(tree, 'debt-add').length, 1, '有「新增一条」表单');
  assert.equal(collect(tree, 'debt-add-type').length, 1, '有类型栏');
  assert.equal(collect(tree, 'debt-add-content').length, 1, '有内容栏');
  assert.equal(collect(tree, 'debt-add-evidence').length, 1, '有证据栏');
  assert.equal(collect(tree, 'debt-add-due').length, 1, '有可延期栏');
  assert.equal(collect(tree, 'debt-add-submit').length, 1, '有「新增」按钮');
  // ★ 这一页是跨会话的 → 新增时必须能选「挂到哪场会话」。
  assert.equal(collect(tree, 'debt-add-session').length, 1, '有「挂到哪场会话」的选择框');
  // ② 每行「不追究了」（理由框 + 按钮）。
  assert.equal(collect(tree, 'debt-waive-reason').length, 1, '每行有「不追究的理由」输入框');
  const waiveButton = collect(tree, 'debt-waive')[0];
  assert.ok(waiveButton, '每行有「不追究了」按钮');
  assert.equal(waiveButton.type, 'button', '是**真按钮**（键盘可达）');
  // ③ 「已豁免」分区（谁豁免的 / 为什么 / 能不能撤销）。
  assert.equal(collect(tree, 'debt-waived').length, 1, '有「已豁免」分区');
  assert.equal(collect(tree, 'debt-waived-row').length, 1, '已豁免的那一条单独列出来');
  assert.equal(collect(tree, 'debt-reopen').length, 1, '已豁免的能撤销');
});

test('★ 左侧栏那页：「不追究了」按**那一行自己的会话**写回（不猜是哪场会话）', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  try {
    const states = [ROWS, WAIVED, '', 0, '', {}, { 'sess-A|d1': '这次不算' }, { type: 'promise', content: '', evidence: '', dueHint: '' }, ''];
    let index = 0;
    const React = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: () => [states[index++], () => {}],
      useEffect: () => {},
    };
    const tree = createDebtBoardPanel(React)({ sessionId: 'sess-current' });
    const collect = (node, role, out = []) => {
      if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
      if (!node || typeof node !== 'object') return out;
      if (node.props?.['data-role'] === role) out.push(node);
      for (const child of node.children ?? []) collect(child, role, out);
      return out;
    };
    collect(tree, 'debt-waive')[0].props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.length, 1, '点了「不追究了」要发一次写回');
    assert.equal(calls[0].body.op, 'settle');
    assert.equal(calls[0].body.how, 'waive');
    assert.equal(calls[0].body.id, 'd1');
    assert.equal(calls[0].body.why, '这次不算', '理由用用户自己写的那句');
    assert.equal(calls[0].body.sessionId, 'sess-A', '写回发给**那一行自己的**会话（不是当前会话）');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 左侧栏那页：「新增一条」证据必填（没证据不发请求），有证据才写回', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  try {
    // 草稿里**没有证据** → 不许发出去。
    const states = [ROWS, WAIVED, '', 0, '', {}, {}, { type: 'promise', content: '欠一条', evidence: '', dueHint: '' }, ''];
    let index = 0;
    const React = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: () => [states[index++], () => {}],
      useEffect: () => {},
    };
    const tree = createDebtBoardPanel(React)({ sessionId: 'sess-current' });
    const collect = (node, role, out = []) => {
      if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
      if (!node || typeof node !== 'object') return out;
      if (node.props?.['data-role'] === role) out.push(node);
      for (const child of node.children ?? []) collect(child, role, out);
      return out;
    };
    collect(tree, 'debt-add-submit')[0].props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.length, 0, '证据没填 → **不许**发出去');

    // 草稿里有证据 → 才写回（挂到当前会话）。
    const states2 = [ROWS, WAIVED, '', 0, '', {}, {}, { type: 'owed', content: '欠一条', evidence: 'docs/x.md', dueHint: '明天' }, ''];
    let index2 = 0;
    const React2 = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: () => [states2[index2++], () => {}],
      useEffect: () => {},
    };
    const tree2 = createDebtBoardPanel(React2)({ sessionId: 'sess-current' });
    const collect2 = (node, role, out = []) => {
      if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
      if (!node || typeof node !== 'object') return out;
      if (node.props?.['data-role'] === role) out.push(node);
      for (const child of node.children ?? []) collect(child, role, out);
      return out;
    };
    collect2(tree2, 'debt-add-submit')[0].props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.length, 1, '证据填了 → 写回一次');
    assert.equal(calls[0].body.op, 'add');
    assert.equal(calls[0].body.type, 'owed');
    assert.equal(calls[0].body.content, '欠一条');
    assert.equal(calls[0].body.evidence, 'docs/x.md');
    assert.equal(calls[0].body.dueHint, '明天');
    assert.equal(calls[0].body.sessionId, 'sess-current', '挂到当前会话');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 共享件：写回失败时把服务端的人话原因带回来（不咽回去）', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    json: async () => ({ error: '这条欠账的临时文件还在：tmp/x.log' }),
  });
  try {
    const result = await postDebtWrite('sess-A', { op: 'settle', id: 'd1', how: 'done' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, '这条欠账的临时文件还在：tmp/x.log', '服务端给的原因原样带回来');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 共享件：没有会话 id 就不发（写不了）', async () => {
  const originalFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called += 1; return { ok: true, json: async () => ({ ok: true }) }; };
  try {
    const result = await postDebtWrite('', { op: 'add', type: 'promise', content: 'x', evidence: 'y' });
    assert.equal(result.ok, false);
    assert.equal(called, 0, '没有会话 id → 一个请求都不许发');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 共享件：已豁免那一列的形状（两侧同一份）', () => {
  const rows = formatWaivedDebtRows([
    { id: 'd1', sessionId: 'sess-A', type: 'promise', content: '欠一条', evidence: 'docs/x.md', waivedBy: 'user', waivedAtText: '1 小时', waiveReason: '这次不算' },
    { id: '', type: 'promise', content: '没 id 的那条' },
    '不是对象',
  ]);
  assert.equal(rows.length, 1, '没 id 的 / 不是对象的直接跳过');
  assert.equal(rows[0].id, 'd1');
  assert.equal(rows[0].sessionId, 'sess-A', '要带会话 id（左侧栏版撤销豁免时靠它写回）');
  assert.equal(rows[0].typeLabel, '承诺');
  assert.equal(rows[0].waiveReason, '这次不算');
});

test('★ 共享件：新增表单与不追究控件两处用的是同一份实现', () => {
  const React = { createElement: (type, props, ...children) => ({ type, props, children }) };
  const form = createDebtAddForm(React, {
    draft: { type: 'promise', content: '', evidence: '', dueHint: '' },
    onDraftChange: () => {},
    onSubmit: () => {},
  });
  assert.equal(form.props['data-role'], 'debt-add');
  const controls = createDebtWaiveControls(React, { reason: '', onReasonChange: () => {}, onWaive: () => {} });
  assert.equal(controls.length, 2, '不追究控件 = 理由框 + 按钮');
  assert.equal(controls[0].props['data-role'], 'debt-waive-reason');
  assert.equal(controls[1].props['data-role'], 'debt-waive');
  assert.equal(createDebtWaivedList(React, { items: [] }), null, '没有已豁免的 → 不渲染分区');
  const list = createDebtWaivedList(React, { items: WAIVED, onReopen: () => {} });
  assert.equal(list.props['data-role'], 'debt-waived');
});
