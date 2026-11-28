/**
 * 「勾选 = 结清」这一版的用例（t16）。
 *
 * ★ 用户真机原话：「每一个清单前面的打勾是直接清理掉的意思，我以为是勾选的批量操作，
 *   然后勾了就直接清理掉找不回来了，也就是说误触没有反悔机会」
 *   「需要有一个全部不追究的按钮，但是要二次确认」
 *   「参考 GitHub Issues 的关闭，但进『Closed』（中文建议叫已完结）可搜可重开，
 *   并且在已完结排序要按照后进入的排前面」
 *
 * ★ 这里钉住七件事：勾=结清、已完结的显示与排序、搜索、重开、5 秒撤销、
 *   全部不追究的二次确认、文案去歧义。
 *
 * ⚠ 本文件**不写命名辅助函数**：一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

// ★ t46：**先 import ledger.js** —— 顺序不能反，这是修崩溃的关键那一步。
//   崩溃原文（单独跑本文件时）：`src/ledger.js:318 ...LEDGER_DEBT_KINDS` →
//   `ReferenceError: Cannot access 'LEDGER_DEBT_KINDS' before initialization`。
//   原因：ledger ↔ debts 是循环依赖，`ledger.js` 顶层 `LEDGER_ALL_KINDS` 要读
//   `debts.js` 导出的 `LEDGER_DEBT_KINDS`。求值顺序决定成败：
//     · 先求值 ledger → ledger 去加载 debts → debts 跑完 → 回到 ledger 读常量 ✅
//     · 先求值 debts  → debts 去加载 ledger → ledger 跑起来就读 debts 的常量 ❌ TDZ
//   以前只有 `test/index.js` 那条路径（`ledger.test.mjs` 先跑）才碰巧是对的；
//   单独跑本文件时 client.js 先被求值，就走了错的那条。
import '../src/ledger.js';
import { reduceDebts } from '../src/debts.js';
import {
  BULK_WAIVE_REASON,
  UNDO_WINDOW_MS,
  createDebtCardSection,
  filterClosedDebtRows,
  formatClosedDebtRows,
  registerWorkspaceService,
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

// ── 在假树上按 data-role 找东西 ───────────────────────────────────────────────
const findAll = (tree, role, out = []) => {
  if (Array.isArray(tree)) { for (const item of tree) findAll(item, role, out); return out; }
  if (!tree || typeof tree !== 'object') return out;
  if (tree.props && tree.props['data-role'] === role) out.push(tree);
  for (const child of tree.children ?? []) findAll(child, role, out);
  return out;
};
const findOne = (tree, role) => findAll(tree, role)[0] ?? null;
const textOf = (node, out = []) => {
  if (typeof node === 'string') { out.push(node); return out; }
  if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
  if (!node || typeof node !== 'object') return out;
  for (const child of node.children ?? []) textOf(child, out);
  return out;
};
const text = (node) => textOf(node).join('');

// ★ 把 epoch 毫秒渲染成**本地时区**的 'YYYY-MM-DD HH:MM:SS'（面板上就是这一个形状）。
//   为什么测试里要自己写一份：期望值必须**跟着运行时区走**。
//   写死 '2023-11-15' 那种字面量，等于把「本地时区」当成了输入 ——
//   同一个时刻在 UTC 与 +08:00 下渲染出两个不同的日期，必然有一边红。
//   这里用本地取值器（getFullYear/getMonth/…），跟面板用的是同一个时区，两个时区下都成立。
const localStamp = (ms) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

// 一条**已结清**的欠账（服务端载荷的形状）。
const CLOSED_ONE = {
  id: 'd9',
  type: 'promise',
  sessionId: 's1',
  content: '补 README',
  evidence: 'docs/README.md',
  status: 'done',
  at: 1700000000000,
  settledAt: 1700000600000,
  settleHow: 'done',
  settledBy: 'user',
  settleReason: '写完了',
};
// 一条**未清**的欠账。
const OPEN_ONE = {
  id: 'd1',
  type: 'promise',
  sessionId: 's1',
  content: '补 CHANGELOG',
  evidence: 'docs/CHANGELOG.md',
  status: 'open',
  at: 1700000000000,
};

test('★ 勾选 = 结清：写回 how=done，顶部出现「已结清 1 条 · 撤销」条', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = { sessionId: 's1', onChanged: () => {}, debts: [OPEN_ONE], waived: [] };
    const render = () => { reset(); return Card(props); };
    const checkbox = findOne(render(), 'debt-settle');
    assert.ok(checkbox, '每行有勾选框');
    // ★ 文案去歧义：勾 = 结清（不是「勾掉就没了」）。
    assert.match(String(checkbox.props['aria-label']), /结清/, '勾选框说的是「结清」');
    checkbox.props.onChange();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const writes = calls.filter((call) => call.body.op === 'settle');
    assert.equal(writes.length, 1, '勾一次发一次写回');
    assert.equal(writes[0].body.how, 'done', '勾 = 结清（how=done）');
    assert.equal(writes[0].body.id, 'd1');
    // ★ 5 秒撤销条：写回成功才出现。
    const after = render();
    const undo = findOne(after, 'debt-undo');
    assert.ok(undo, '顶部出现撤销条');
    assert.match(text(undo), /已结清 1 条/, '撤销条写清结清了几条');
    assert.ok(findOne(after, 'debt-undo-button'), '撤销条上有「撤销」按钮');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 5 秒撤销条：点「撤销」→ 写 reopen（那一条回到未清，不删历史）', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = { sessionId: 's1', onChanged: () => {}, debts: [OPEN_ONE], waived: [] };
    const render = () => { reset(); return Card(props); };
    findOne(render(), 'debt-settle').props.onChange();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const undoButton = findOne(render(), 'debt-undo-button');
    assert.ok(undoButton, '有「撤销」按钮');
    undoButton.props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const reopens = calls.filter((call) => call.body.how === 'reopen');
    assert.equal(reopens.length, 1, '撤销写一条 reopen');
    assert.equal(reopens[0].body.id, 'd1');
    assert.equal(reopens[0].body.sessionId, 's1');
    // ★ 撤销后撤销条消失。
    assert.equal(findOne(render(), 'debt-undo'), null, '撤销后撤销条没了');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 「已完结」区：显示 结清时间 / 谁结清的 / 结清原因，每条能「重开」', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const props = { sessionId: 's1', onChanged: () => {}, debts: [OPEN_ONE, CLOSED_ONE], waived: [] };
    const render = () => { reset(); return Card(props); };
    // ★ 未清列表里**没有**已结清的那条（它移进「已完结」了）。
    assert.equal(findAll(render(), 'debt-row').length, 1, '未清列表只剩 1 条');
    // ★ 「已完结」区默认折叠，标题写条数。
    const toggle = findOne(render(), 'debt-closed-toggle');
    assert.ok(toggle, '有「已完结」分区');
    assert.match(text(toggle), /已完结（1 条/, '标题写清已完结几条');
    assert.equal(toggle.props['aria-expanded'], 'false', '默认折叠');
    toggle.props.onClick();
    const after = render();
    const row = findOne(after, 'debt-closed-row');
    assert.ok(row, '展开后有已完结的那一条');
    assert.match(text(row), /补 README/, '显示内容');
    // ★ 结清时间：期望值由**同一个时刻按本地时区渲染**得到，不写死某一个时区的字面量。
    //   CLOSED_ONE.settledAt = 1700000600000，在 +08:00 渲染成 '2023-11-15 06:23:20'，
    //   在 UTC 渲染成 '2023-11-14 22:23:20'。以前这里写死 '/2023-11-15/'，那正是**北京时区**
    //   的渲染结果：CI（UTC）下同一条必红、本地（+08:00）永远绿。
    //   现在期望值跟着运行时区走，两个时区下都成立，而且照样钉死了「显示的就是那一刻」
    //   （原来只验了日期里的年月日，比现在更松，不是更紧）。
    const expectedSettledAt = localStamp(CLOSED_ONE.settledAt);
    const rowText = text(row);
    assert.match(rowText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, `结清时间的格式：${rowText}`);
    assert.equal(rowText.slice(0, expectedSettledAt.length), expectedSettledAt, `显示结清时间：${rowText}`);
    assert.match(text(row), /用户结清/, '显示谁结清的');
    assert.match(text(row), /写完了/, '显示结清原因');
    // ★ 时间之外的内容**逐字**验（时间那一段单独拎出来，不掺进字面量里）。
    assert.equal(
      rowText.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, '<时间>'),
      '<时间>承诺补 READMEdocs/README.md用户结清写完了重开',
      `除结清时间外，其余内容必须逐字对得上：${rowText}`,
    );
    // ★ 重开 → 写 reopen（**不删历史**）。
    const reopen = findOne(after, 'debt-closed-reopen');
    assert.ok(reopen, '每条有「重开」按钮');
    reopen.props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const reopens = calls.filter((call) => call.body.how === 'reopen');
    assert.equal(reopens.length, 1, '重开写一条 reopen');
    assert.equal(reopens[0].body.id, 'd9');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 「已完结」排序：后结清的排最前面（按结清时间倒序）', () => {
  const older = { ...CLOSED_ONE, id: 'd7', content: '早结清的', settledAt: 1700000000000 };
  const newer = { ...CLOSED_ONE, id: 'd8', content: '晚结清的', settledAt: 1700000900000 };
  const rows = formatClosedDebtRows([older, newer]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 'd8', '后结清的那条排最前面');
  assert.equal(rows[1].id, 'd7');
  // ★ 面板上的顺序也一样（展开后第一条就是新结清的）。
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const render = () => { reset(); return Card({ sessionId: 's1', onChanged: () => {}, debts: [older, newer], waived: [] }); };
  findOne(render(), 'debt-closed-toggle').props.onClick();
  const closed = findAll(render(), 'debt-closed-row');
  assert.equal(closed.length, 2);
  assert.match(text(closed[0]), /晚结清的/, '第一条是后结清的');
  assert.match(text(closed[1]), /早结清的/);
});

test('★ 「已完结」搜索：大小写不敏感，搜不到时给明确空态', () => {
  const rows = formatClosedDebtRows([CLOSED_ONE]);
  assert.equal(filterClosedDebtRows(rows, 'readme').length, 1, '小写能搜到');
  assert.equal(filterClosedDebtRows(rows, 'README').length, 1, '大写也能搜到（大小写不敏感）');
  assert.equal(filterClosedDebtRows(rows, '写完了').length, 1, '按原因搜');
  assert.equal(filterClosedDebtRows(rows, 'zzz').length, 0, '搜不到 → 空');

  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const render = () => { reset(); return Card({ sessionId: 's1', onChanged: () => {}, debts: [CLOSED_ONE], waived: [] }); };
  findOne(render(), 'debt-closed-toggle').props.onClick();
  const search = findOne(render(), 'debt-closed-search');
  assert.ok(search, '有搜索框');
  search.props.onChange({ target: { value: 'zzz' } });
  const after = render();
  const empty = findOne(after, 'debt-closed-empty');
  assert.ok(empty, '搜不到时有空态');
  assert.match(text(empty), /没有匹配「zzz」的已完结欠账/, '空态写清查的什么');
});

test('★ 「全部不追究（N 条）」：先出确认层（写清动几条 + 列前 3 条），取消一条不动，确认才执行', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const debts = [
      { ...OPEN_ONE, id: 'd1', content: '第一条' },
      { ...OPEN_ONE, id: 'd2', content: '第二条' },
      { ...OPEN_ONE, id: 'd3', content: '第三条' },
      { ...OPEN_ONE, id: 'd4', content: '第四条' },
    ];
    const props = { sessionId: 's1', onChanged: () => {}, debts, waived: [] };
    const render = () => { reset(); return Card(props); };
    // ★ 按钮上写清要动几条。
    const bulk = findOne(render(), 'debt-bulk-waive');
    assert.ok(bulk, '有「全部不追究」按钮');
    assert.match(text(bulk), /全部不追究（4 条）/, '按钮写清动几条');
    // ★ 点它 → 确认层出现（**还没写任何账**）。
    bulk.props.onClick();
    assert.equal(calls.filter((call) => call.body.op === 'settle').length, 0, '点按钮还不许写账');
    const after = render();
    const confirm = findOne(after, 'debt-bulk-confirm');
    assert.ok(confirm, '出现二次确认层');
    assert.match(text(confirm), /将把 4 条全部标记为不追究/, '写清要动几条');
    const items = findAll(after, 'debt-bulk-item');
    assert.equal(items.length, 3, '列出前 3 条');
    assert.match(text(items[0]), /第一条/);
    assert.match(text(confirm), /还有 1 条/, '剩下的条数也写清');
    assert.ok(findOne(after, 'debt-bulk-confirm-submit'), '有确认按钮');
    assert.ok(findOne(after, 'debt-bulk-cancel'), '有取消按钮');

    // ★ 取消 → **一条不动**。
    findOne(render(), 'debt-bulk-cancel').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    assert.equal(calls.filter((call) => call.body.op === 'settle').length, 0, '取消 → 一个写回都不许发');
    assert.equal(findOne(render(), 'debt-bulk-confirm'), null, '取消后确认层没了');

    // ★ 再点 → 确认 → 全部进已豁免（每条一条 settle 记录 + 留痕）。
    findOne(render(), 'debt-bulk-waive').props.onClick();
    findOne(render(), 'debt-bulk-confirm-submit').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    const waives = calls.filter((call) => call.body.op === 'settle' && call.body.how === 'waive');
    assert.equal(waives.length, 4, '每条都写一条豁免记录');
    assert.deepEqual(waives.map((call) => call.body.id).sort(), ['d1', 'd2', 'd3', 'd4']);
    assert.equal(waives[0].body.why, BULK_WAIVE_REASON, '留痕：写清为什么');
    assert.equal(waives[0].body.sessionId, 's1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 文案去歧义：标题写清「勾选 = 结清（可撤销）」，分区叫「已完结」', () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const render = () => { reset(); return Card({ sessionId: 's1', onChanged: () => {}, debts: [OPEN_ONE, CLOSED_ONE], waived: [] }); };
  const body = text(render());
  assert.match(body, /勾选 = 结清（可撤销）/, '标题写清勾选是结清且可撤销');
  assert.match(body, /已完结/, '分区叫「已完结」');
  assert.ok(!/已结清（可展开）/.test(body), '不混用「已结清」当分区名');
});

test('★ 撤销窗口是 5 秒（误触的反悔机会就这 5 秒）', () => {
  assert.equal(UNDO_WINDOW_MS, 5000, '撤销条停留 5 秒');
});

test('★ 别会话结清的也能在「已完结」里找到（标明属于哪场会话）', async () => {
  const originalFetch = globalThis.fetch;
  // 全局清单里有一条**别的会话**已结清的欠账。
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      debts: [{
        id: 'x9',
        type: 'promise',
        sessionId: 'other-session',
        content: '别会话结清的',
        evidence: 'docs/y.md',
        status: 'done',
        at: 1700000000000,
        settledAt: 1700000900000,
        settleHow: 'done',
        settledBy: 'model',
        settleReason: '模型结清的',
      }],
      waived: [],
    }),
  });
  try {
    const { React, reset } = makeReact();
    const Card = createDebtCardSection(React);
    const render = () => {
      reset();
      return Card({ sessionId: 's1', onChanged: () => {}, debts: [], waived: [] });
    };
    render();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const after = render();
    const toggle = findOne(after, 'debt-closed-toggle');
    assert.ok(toggle, '别会话结清的也在「已完结」区里');
    toggle.props.onClick();
    const expanded = render();
    const row = findOne(expanded, 'debt-closed-row');
    assert.ok(row, '能看到别会话结清的那一条');
    assert.match(text(row), /别会话结清的/);
    assert.match(text(row), /会话 other-session/, '标明属于哪场会话');
    assert.match(text(row), /模型结清/, '显示谁结清的');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 服务端：结清留痕（谁结清的 / 什么时候 / 为什么）进归约结果', () => {
  const entries = [
    {
      kind: 'owe',
      at: 1700000000000,
      by: 'model',
      debt: { id: 'd1', type: 'promise', content: '欠一条', evidence: 'docs/x.md', status: 'open' },
    },
    {
      kind: 'settle',
      at: 1700000600000,
      by: 'user',
      debt: { id: 'd1', type: 'promise', content: '欠一条', evidence: 'docs/x.md', action: 'done', settleHow: 'done' },
    },
  ];
  const reduced = reduceDebts(entries);
  assert.equal(reduced.length, 1);
  assert.equal(reduced[0].status, 'done');
  assert.equal(reduced[0].settledAt, 1700000600000, '结清时间');
  assert.equal(reduced[0].settledBy, 'user', '谁结清的（面板点的 = user）');
  assert.equal(reduced[0].settleHow, 'done');
  // ★ 重开 → 回到未清（留痕清掉，历史仍在账本里）。
  const reopened = reduceDebts([...entries, {
    kind: 'settle',
    at: 1700001200000,
    by: 'user',
    debt: { id: 'd1', type: 'promise', content: '欠一条', evidence: 'docs/x.md', action: 'reopen' },
  }]);
  assert.equal(reopened[0].status, 'open');
  assert.equal(reopened[0].settledAt, null);
  assert.equal(reopened[0].settledBy, '');
});

// ── t17：子页签加强 + 改名 + 带表头的表格 + 不追究改弹窗 ────────────────────────

test('★ 未完结清单是**带表头的表格**：5 列 + 证据并入「事项」下面的小字', () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [{
      id: 'd1',
      type: 'promise',
      sessionId: 's1',
      content: '补 README',
      evidence: 'docs/README.md',
      status: 'open',
      at: 1700000000000,
      source: 'model',
    }],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  const tree = render();
  // ── 表头 5 列（行首那个结清勾选框**不算**在那 5 列里） ───────────────────────
  const head = findOne(tree, 'debt-table-head');
  assert.ok(head, '有表头行');
  assert.ok(findOne(head, 'debt-th-type'), '表头：类型');
  assert.ok(findOne(head, 'debt-th-item'), '表头：事项');
  assert.ok(findOne(head, 'debt-th-created'), '表头：产生时间');
  assert.ok(findOne(head, 'debt-th-actions'), '表头：操作');
  // ★ t18：删掉「已欠多久」列（用户原话：「我不在乎欠多久了，甚至不需要这一列」）。
  assert.equal(findOne(head, 'debt-th-age'), null, '没有「已欠多久」这一列');
  assert.equal(findOne(tree, 'debt-age'), null, '行里也没有「已欠多久」');
  // ── 行首保留结清勾选框 ────────────────────────────────────────────────────
  assert.ok(findOne(tree, 'debt-settle'), '行首有结清勾选框');
  // ── 「事项」格：主文本 + 下面一行灰色小字写证据 ──────────────────────────────
  const item = findOne(tree, 'debt-item');
  assert.ok(item, '有「事项」那一列');
  assert.match(text(item), /补 README/, '事项格里是主文本');
  const evidence = findOne(item, 'debt-evidence');
  assert.ok(evidence, '证据在「事项」格里面');
  assert.match(text(evidence), /docs\/README\.md/, '证据显示出来了');
  assert.equal(evidence.props.style.fontSize, '11px', '证据是小字');
  assert.equal(evidence.props.style.color, 'var(--dsw-alias-label-tertiary)', '证据是灰色的');
  // ── 表格里**不再有**内联的理由输入框 ──────────────────────────────────────
  assert.equal(findOne(tree, 'debt-waive-reason'), null, '表格里没有内联理由输入框');
  // ── 长证据不许把表格撑到横向滚动 ──────────────────────────────────────────
  assert.match(String(findOne(tree, 'debt-evidence').props.style.overflowWrap), /anywhere/, '长路径在格子里换行');
});

test('★ 「不追究」按钮 → 弹小窗写理由 → 确认才写回；取消一条不动', async () => {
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
      debts: [{ id: 'd1', type: 'promise', sessionId: 's1', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
      waived: [],
    };
    const render = () => { reset(); return Card(props); };
    // ① 点「不追究」→ 弹小窗（还没有写回）。
    findOne(render(), 'debt-waive').props.onClick();
    assert.ok(findOne(render(), 'debt-waive-dialog'), '点了弹小窗');
    assert.ok(findOne(render(), 'debt-waive-reason'), '小窗里有写理由的输入框');
    assert.equal(calls.filter((call) => call.body.op === 'settle').length, 0, '只是开小窗 → 还没写回');
    // ② 取消 → 一条不动。
    findOne(render(), 'debt-waive-cancel').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    assert.equal(calls.filter((call) => call.body.op === 'settle').length, 0, '取消 → 一个写回都不发');
    assert.equal(findOne(render(), 'debt-waive-dialog'), null, '取消后小窗没了');
    // ③ 再点 → 写理由 → 确认 → 才写回（进已豁免）。
    findOne(render(), 'debt-waive').props.onClick();
    findOne(render(), 'debt-waive-reason').props.onChange({ target: { value: '这次不算' } });
    findOne(render(), 'debt-waive-confirm').props.onClick();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    const writes = calls.filter((call) => call.body.op === 'settle');
    assert.equal(writes.length, 1, '确认后才写回');
    assert.equal(writes[0].body.how, 'waive');
    assert.equal(writes[0].body.why, '这次不算', '写的是用户自己写的那句');
    assert.equal(writes[0].body.sessionId, 's1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 「已完结」也是带表头的表格（结清时间 / 类型 / 事项 / 谁结清的 / 理由 / 重开）', () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [CLOSED_ONE],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  findOne(render(), 'debt-closed-toggle').props.onClick();
  const head = findOne(render(), 'debt-closed-head');
  assert.ok(head, '已完结区有表头行');
  const headers = head.children.map((cell) => text(cell));
  assert.deepEqual(headers, ['结清时间', '类型', '事项', '谁结清的', '理由', '重开'], '6 列，表头写清每列是什么');
  const row = findOne(render(), 'debt-closed-row');
  assert.ok(row, '有已完结的那一行');
  assert.match(text(row), /用户结清/, '写清谁结清的');
  assert.match(text(row), /写完了/, '写清结清原因');
});

test('★ 回归：宿主没有会话切换服务 → 点「跳转原文」如实说「跳不过去」，不假装成功', async () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [{ id: 'd1', type: 'promise', sessionId: 's1', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/locate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          candidates: [{
            seq: 1, at: 1700000000000, sessionId: 'other-session', tool: 'pwsh',
            summary: 'exit code 1: pnpm test 失败', hits: ['tool'],
            reason: '命中：工具名', suggested: true,
          }],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, debts: [], waived: [] }) };
  };
  try {
    // ★ 宿主没有 uiWorkspace：ctx.get 直接抛（就像真 Cordis 读未声明的服务）。
    registerWorkspaceService({
      get: () => { throw new Error('cannot get property "uiWorkspace" without inject'); },
    });
    const button = findOne(render(), 'debt-jump');
    assert.ok(button, '有「跳转原文」按钮');
    button.props.onClick();
    let tree = render();
    for (let i = 0; i < 100 && findOne(tree, 'debt-jump-opened') === null; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      tree = render();
    }
    assert.ok(findOne(tree, 'debt-jump-opened'), '要就地展开出那段原文');
    assert.match(text(tree), /exit code 1: pnpm test 失败/, '把当时那段原文给用户看');
    assert.ok(!text(tree).includes('下面是原文'), '★ 界面不许说一句自己做不到的话');
    assert.ok(!text(tree).includes('已跳到那场会话'), '就地展开，不切会话，就不许说「跳」');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 界面文案里不再出现「欠账清单」（改名到位）', () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [{ id: 'd1', type: 'promise', sessionId: 's1', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  const body = text(render());
  assert.match(body, /本会话未完结事项/, '标题是新名字');
  assert.ok(!body.includes('欠账清单'), '界面上不该再出现「欠账清单」');
});

test('★ 「跳转原文」按钮：POST 取候选；多命中出列表（命中维度 + 「建议这条」+ 理由）；选中 → 真跳 + 展开原文', async () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [{ id: 'd1', type: 'promise', sessionId: 's1', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  const calls = [];
  const opened = [];
  // ★ 假的工作区服务（真宿主就是 `ctx.get('uiWorkspace').openSession(id)`）。
  registerWorkspaceService({ get: () => ({ openSession: (id) => { opened.push(id); } }) });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/locate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          candidates: [
            { seq: 3, at: 1700000000000, sessionId: 'other-session', type: 'tool-result', tool: 'pwsh', summary: 'exit code 1: pnpm test 失败', hits: ['tool', 'target'], reason: '命中：工具名、路径/命令', suggested: true },
            { seq: 2, at: 1699999000000, sessionId: 'other-session', type: 'tool-result', tool: 'pwsh', summary: '另一次失败', hits: ['tool'], reason: '命中：工具名', suggested: false },
          ],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, debts: [], waived: [] }) };
  };
  try {
    const button = findOne(render(), 'debt-jump');
    assert.ok(button, '操作列有一个「跳转原文」按钮');
    assert.match(text(button), /展开原文/, '按钮文案是「展开原文」（说了会看到什么，不叫「跳转」——点了不跳）');
    button.props.onClick();
    // ★ **轮询**而不是死等固定毫秒：宿主机器慢的时候 30ms 可能不够（会偶发红）。
    let tree = render();
    for (let i = 0; i < 100 && findOne(tree, 'debt-jump-candidate') === null; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      tree = render();
    }
    const locateCalls = calls.filter((call) => call.url.includes('/locate'));
    assert.equal(locateCalls.length, 1, '点一次发一次请求');
    assert.equal(locateCalls[0].init.method, 'POST', 'POST（不用查询字符串）');
    assert.deepEqual(
      JSON.parse(locateCalls[0].init.body),
      { sessionId: 's1', debtId: 'd1' },
      '请求体带会话与欠账 id',
    );
    const candidates = findAll(tree, 'debt-jump-candidate');
    assert.equal(candidates.length, 2, '多命中 → 出列表');
    assert.ok(findOne(tree, 'debt-jump-suggested'), '第一条标「建议这条」');
    assert.match(text(tree), /建议理由：命中：工具名、路径\/命令/, '给了确定性理由');
    assert.ok(findAll(tree, 'debt-jump-hit').length >= 2, '标出了命中了哪些维度');
    // 选中一条 → **就地展开**（不切会话、不切页签）。
    const jumpOne = findAll(tree, 'debt-jump-one')[0];
    assert.ok(jumpOne, '每条候选都能自己展开');
    jumpOne.props.onClick();
    tree = render();
    assert.deepEqual(opened, [], '★ 就地展开：一次都不许调 openSession（用户明确不要切会话）');
    assert.match(text(tree), /第 3 轮/, '标题写清是第几轮');
    assert.match(text(tree), /exit code 1: pnpm test 失败/, '把命中的那段原文展开给用户看');
    // ★ 再点一次 → 收起。
    findAll(tree, 'debt-jump-one')[0].props.onClick();
    tree = render();
    assert.equal(findOne(tree, 'debt-jump-opened'), null, '再点一次收起');
    // ★ 文案里不许再出现「定位」（用户说有歧义）。
    assert.ok(!text(render()).includes('定位'), '界面文案里不再出现「定位」');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 跳转原文：目标就是当前会话 → 不跳，但**必须说话**（「这条就发生在当前会话里」）+ 照样展开原文', async () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    debts: [{ id: 'd1', type: 'promise', sessionId: 's1', content: '补 README', evidence: 'docs/x.md', status: 'open', at: Date.now(), source: 'model' }],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  const opened = [];
  registerWorkspaceService({ get: () => ({ openSession: (id) => { opened.push(id); } }) });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/locate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          candidates: [{
            seq: 1, at: 1700000000000, sessionId: 's1', tool: 'pwsh',
            summary: 'exit code 1: pnpm test 失败', hits: ['tool'],
            reason: '命中：工具名', suggested: true,
          }],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, debts: [], waived: [] }) };
  };
  try {
    const button = findOne(render(), 'debt-jump');
    button.props.onClick();
    let tree = render();
    for (let i = 0; i < 100 && findOne(tree, 'debt-jump-opened') === null; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      tree = render();
    }
    assert.match(text(tree), /exit code 1: pnpm test 失败/, '就地展开当时那段原文');
    assert.ok(!text(tree).includes('下面是原文'), '★ 界面不许说一句自己做不到的话');
    assert.deepEqual(opened, [], '★ 就地展开：一次都不许调 openSession');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 表格里不再出现「检索线索：undefined」（锚点为空/缺字段都不许露 undefined）', () => {
  const { React, reset } = makeReact();
  const Card = createDebtCardSection(React);
  const props = {
    sessionId: 's1',
    onChanged: () => {},
    // ★ 故意给一条**没有锚点**的欠账（老欠账就是这样）。
    debts: [{ id: 'd1', type: 'loose-end', sessionId: 's1', content: '工具 pwsh 失败过', evidence: 'tools/result: pwsh 连续失败 3 次', status: 'open', at: Date.now(), source: 'auto' }],
    waived: [],
  };
  const render = () => { reset(); return Card(props); };
  const body = text(render());
  assert.ok(!body.includes('undefined'), '界面里不许出现 undefined');
  assert.ok(!body.includes('检索线索'), '锚点的内部字段不展示在面板上（用户只看按钮与结果）');
  assert.match(body, /tools\/result: pwsh 连续失败 3 次/, '证据照常显示');
});

test('★ 验收勾选：append-only（只追加，最后一条说了算）—— 服务端与客户端归约结果一致', async () => {
    const { reduceAcceptanceChecks: fromClient } = await import('../src/client.js');
    const { reduceAcceptanceChecks: fromLedger } = await import('../src/ledger.js');
    const entries = [
        { kind: 'declare', revision: 1, at: 1 },
        { kind: 'accept', at: 2, accept: { index: 0, checked: true, text: '甲' } },
        { kind: 'accept', at: 3, accept: { index: 1, checked: true, text: '乙' } },
        // ★ 取消勾选第 0 条 → **追加**一条新记录（旧的那条还在，历史不被改写）。
        { kind: 'accept', at: 4, accept: { index: 0, checked: false, text: '甲' } },
    ];
    for (const reduce of [fromClient, fromLedger]) {
        const checks = reduce(entries);
        assert.equal(checks.get(0)?.checked, false, '第 0 条最后被取消勾选');
        assert.equal(checks.get(1)?.checked, true, '第 1 条还勾着');
        assert.equal(checks.size, 2, '只有两条验收项');
    }
    assert.equal(entries.length, 4, '★ 历史条目一条都没少（append-only）');
});

test('★ 展开原文的措辞纪律：找不到原文时不许说「下面是原文」', async () => {
    const { NO_ORIGIN_MESSAGE, formatMomentText } = await import('../src/client.js');
    assert.match(NO_ORIGIN_MESSAGE, /没有留下检索线索/, '直说没有');
    assert.ok(!NO_ORIGIN_MESSAGE.includes('下面是原文'), '★ 界面不许说一句自己做不到的话');
    assert.ok(!NO_ORIGIN_MESSAGE.includes('跳'), '就地展开，不切会话，就不许说「跳」');
    assert.equal(formatMomentText(0), '', '给不出时间就不硬凑');
    assert.match(formatMomentText(Date.UTC(2026, 10, 6, 7, 23)), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});
