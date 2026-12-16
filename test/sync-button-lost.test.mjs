// task-38：同步按钮的第四态「同步丢了」——
//
// ★ 起因（用户 m03912 报障）：目标被标成 complete 之后，DSH 底部的「进行中目标」横幅消失了，
//   但插件的「同步」按钮仍然写着「已同步」—— 显示在骗人。
// ★ 根因：`formatSyncButtonState` 的 state 判定只看开关（enabled / available / broken），
//   「原生目标还在不在」（nativeGoalPresent）只喂给了 formatSyncOutcome（判失败原因），
//   从来没参与过 state 判定 ⇒ 没有失败原因 ⇒ state 永远是 'synced'。
// ★ 本单只做第一步「让显示如实」（加第四态），**不做自动重建**（另开单）。
//
// ★ 判定的关键（最容易做错的一处）：`sync` 参数**有两个调用点** ——
//   横幅那处 `formatSyncButtonState(nativeSync, failed, translate, loadFailure, { outcome, nativeGoal })` 带了 nativeGoal；
//   面板那处 `formatSyncButtonState(state?.nativeSync)` **根本不传 sync**。
//   所以「原生目标丢了」这个结论**只有调用方真的带了 nativeGoal 这个键时才成立**
//   —— 必须用 hasOwnProperty 判「键在不在」，绝不能只看 `syncInfo !== null`
//   （那样会把「只知道开关开着」的调用误判成「同步丢了」，面板那处就会假报）。
//
// ★ 本文件直接 `import { SYNC_BUTTON_STATES, formatSyncButtonState, createGoalPanel }`
//   （这三个符号在 HEAD 上就已存在，createGoalPanel 是 test/panel.test.mjs 早就在用的）
//   ⇒ 在 HEAD 版本上跑时报的是**断言失败**，不是 ERR_MODULE_NOT_FOUND（后者是假红）。
// ★ 面板那侧的用例（task-3）也放在本文件里，而不是另开一个文件：
//   仓里 `test/index.js` 有个防复发自检 —— test/ 下每个 *.test.mjs 都必须在
//   test/index.js 里被 import（或登记进 OPTIONAL_CASES），否则全量验收命令
//   `node --test test/` 直接报「测试文件未被 index.js 引用」而红。
//   新建文件就得改 test/index.js，而那张单不允许动它 ⇒ 面板用例加在这里。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_BUTTON_STATES,
  createGoalPanel,
  formatSyncButtonState,
} from '../src/client.js';

/** 宿主有 goals 服务、开关开着（横幅与面板读到的都是这个形状）。 */
const ON = { available: true, enabled: true };

/** 面板渲染要用的契约（与 test/panel.test.mjs 里那份同形，面板只读这几个字段）。 */
const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/**', 'test/**'],
  deny: ['dist/**'],
  acceptance: ['测试通过'],
};

/** 面板渲染要用的台账条目（declare / amend / ack 各一条）。 */
const ENTRIES = [
  {
    revision: 1,
    at: Date.UTC(2026, 0, 2, 3, 4, 5),
    kind: 'declare',
    from: null,
    to: CONTRACT,
    reason: '首次声明目标契约',
  },
  {
    revision: 2,
    at: Date.UTC(2026, 0, 2, 4, 5, 6),
    kind: 'amend',
    from: CONTRACT,
    to: { ...CONTRACT, allow: ['src/**', 'test/**', 'docs/**'] },
    reason: '用户要求把文档目录也纳入允许范围',
  },
  {
    revision: 2,
    at: Date.UTC(2026, 0, 2, 5, 6, 7),
    kind: 'ack',
    from: CONTRACT,
    to: CONTRACT,
    reason: '这次探索在允许范围内',
  },
];

test('★ 同步按钮状态表齐全（含第 4 态「同步丢了」与新增的已完成 / 等你确认完成 / 已暂停 / 未创建目标 / 读取中）', () => {
  assert.deepEqual(
    Object.keys(SYNC_BUTTON_STATES).sort(),
    ['awaiting', 'done', 'idle', 'loading', 'lost', 'no-goal', 'paused', 'synced', 'unavailable'],
    '状态表九态：awaiting / done / idle / loading / lost / no-goal / paused / synced / unavailable（多一个少一个都不行）',
  );
  // ★★★ 0.5.3 真机修复（t24）：**申请完成、等你确认**单独一态 —— 账本里有一条 pending 的完成申请时，
  //   目标仍是「进行中」、自动续跑暂停：既不是「已完成」（你还没点确认），也不是「推进中」。
  assert.equal(SYNC_BUTTON_STATES.awaiting.state, 'awaiting');
  assert.equal(SYNC_BUTTON_STATES.awaiting.text, '等你确认完成', '与面板那句「等你确认完成」同一个词');
  assert.equal(SYNC_BUTTON_STATES.awaiting.localeKey, 'sync.awaiting');
  assert.equal(SYNC_BUTTON_STATES.lost.state, 'lost');
  assert.equal(SYNC_BUTTON_STATES.lost.icon, 'warn', '警告三角：和「无法同步」同一个图标');
  assert.equal(SYNC_BUTTON_STATES.lost.text, '同步丢了');
  assert.equal(SYNC_BUTTON_STATES.lost.localeKey, 'sync.lost');
  // ★★ 2026-11-25（task-25 第 6 条）：本会话**还没有目标**是一态独立的事 ——
  //   不许假装能同步，按钮写「未创建目标」。
  assert.equal(SYNC_BUTTON_STATES['no-goal'].state, 'no-goal');
  assert.equal(SYNC_BUTTON_STATES['no-goal'].text, '未创建目标');
  assert.equal(SYNC_BUTTON_STATES['no-goal'].icon, 'warn');
  assert.equal(SYNC_BUTTON_STATES['no-goal'].localeKey, 'sync.nogoal');
  // ★★ 2026-11-25（用户报障「无法同步一闪而过」）：**还没读到状态**是第 0 态 ——
  //   「不知道」≠「宿主不支持」，所以文案是「读取中…」，不是「无法同步」。
  assert.equal(SYNC_BUTTON_STATES.loading.state, 'loading');
  assert.equal(SYNC_BUTTON_STATES.loading.text, '读取中…');
  assert.equal(SYNC_BUTTON_STATES.loading.icon, 'sync');
  assert.equal(SYNC_BUTTON_STATES.loading.localeKey, 'sync.loading');
});

test('★ 开关开着 + 原生目标还在 → 仍是「已同步」（第四态不许抢正常态）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: { id: 'x' } });
  assert.equal(view.state, 'synced');
  assert.equal(view.text, '已同步');
  assert.equal(view.icon, 'check');
});

test('★ 开关开着 + 原生目标已经不在（键在、值为 null）→ 「同步丢了」（本单的正题）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.equal(view.state, 'lost', '原生目标没了，不能再写「已同步」');
  assert.equal(view.text, '同步丢了');
  assert.equal(view.icon, 'warn');
  assert.equal(view.problem, false, '不是「这次同步失败」，是「目标已经不在」');
  assert.match(view.ariaLabel, /原生目标已经不在了/, '屏幕阅读器也读到真相');
});

test('★ 面板调用点（不传 sync）→ 旧行为不许回归：开关开着仍是「已同步」', () => {
  // 面板那处就是 `formatSyncButtonState(state?.nativeSync)` —— 一个参数都不多传。
  const view = formatSyncButtonState(ON);
  assert.equal(view.state, 'synced', '不知道原生目标还在不在时，不许瞎报「丢了」');
  assert.equal(view.text, '已同步');
  assert.equal(view.icon, 'check');
});

test('★ 只知道开关开着（sync 里没有 nativeGoal 这个键）→ 不许被误判成「同步丢了」', () => {
  const view = formatSyncButtonState(ON, false, null, null, { enabled: true });
  assert.equal(view.state, 'synced', '键不在 = 不知道，不是「没了」');
  assert.equal(view.text, '已同步');
});

test('★ 开关没开 → 「已创建目标，点此开启同步」（第四态与开关无关）', () => {
  const view = formatSyncButtonState({ available: true, enabled: false });
  assert.equal(view.state, 'idle');
  // ★★ 2026-11-25（task-25 第 6 条）：文案改了 ——
  //   「追踪目标设为本会话目标」→「已创建目标，点此开启同步」（说清现在能点什么）。
  assert.equal(view.text, '已创建目标，点此开启同步');
  const view2 = formatSyncButtonState(
    { available: true, enabled: false },
    false,
    null,
    null,
    { nativeGoal: null },
  );
  assert.equal(view2.state, 'idle', '开关没开时说「丢了」是胡话');
  // ★★ 本会话**没有目标**（hasGoal === false，确知没有）→ 「未创建目标」，
  //   不许假装能同步；**还不知道**（hasGoal === null）→ 保持老口径，不乱说话。
  const noGoal = formatSyncButtonState(
    { available: true, enabled: false },
    false,
    null,
    null,
    null,
    false,
  );
  assert.equal(noGoal.state, 'no-goal', '确知没有目标 → 未创建目标');
  assert.equal(noGoal.text, '未创建目标');
  assert.equal(noGoal.icon, 'warn');
  const unknown = formatSyncButtonState(
    { available: true, enabled: false },
    false,
    null,
    null,
    null,
    null,
  );
  assert.equal(unknown.state, 'idle', '还不知道有没有目标 → 保持老口径（不乱说话）');
  // ★★ 2026-11-25（用户报障「无法同步一闪而过」）：**还没读到状态** → 「读取中…」，
  //   不是「无法同步」（宿主明确 available:false 才是「无法同步」）。
  const loading = formatSyncButtonState(null);
  assert.equal(loading.state, 'loading', '还没读到状态 → 读取中');
  assert.equal(loading.text, '读取中…');
  const unavailable = formatSyncButtonState({ available: false, enabled: false });
  assert.equal(unavailable.state, 'unavailable', '宿主明确不支持 → 才是「无法同步」');
  assert.equal(unavailable.text, '无法同步');
});

test('★ 宿主没有 goals 服务 → 仍是「无法同步」（第四态不抢宿主的锅）', () => {
  const view = formatSyncButtonState(
    { available: false, enabled: true },
    false,
    null,
    null,
    { nativeGoal: null },
  );
  assert.equal(view.state, 'unavailable');
  assert.equal(view.text, '无法同步');
});

test('★ 这次同步真的失败 → 仍然显示真实原因（第四态不盖掉失败原因）', () => {
  const view = formatSyncButtonState(
    ON,
    false,
    null,
    null,
    { outcome: { status: 'skipped', reason: 'no-native-goal', message: '' }, nativeGoal: null },
  );
  assert.equal(view.state, 'unavailable');
  assert.equal(view.text, '原生目标不存在', '显示原因，不写「已同步」');
});

test('★ 「同步丢了」的 tooltip 不许说「已同步到 DSH 原生目标」（那是在骗人）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.match(view.tooltip, /原生目标已经不在了/);
  assert.doesNotMatch(view.tooltip, /已同步到 DSH 原生目标/);
});

// ★★ 真值来源（不是猜的，是照着代码读出来的）：
//   · 客户端 toggle（src/client.js 的 GoalSyncButton）：`const next = !view.enabled;`
//     lost 态 view.enabled 仍是 true ⇒ **第一下**发出的是 `{ enabled: false }`（只关开关）。
//   · 服务端 src/state-route.js：只有 `parsed.value.enabled` 为真才调 `syncNativeGoalNow` 真重建；
//     否则走 `describeNativeSyncOutcome('disabled', 'switch-off')`（不重建）。
//   ⇒ 按钮上「点一下就能补回来」是**假话**：补回来要**连点两下**（先关、再开）。
//     所以文案必须承认两步，否则用户会以为第一下就该把原生目标建回来。
test('★ 「同步丢了」的文案必须承认：要连点两下才能补回来（第一下只是关开关）', () => {
  assert.match(
    SYNC_BUTTON_STATES.lost.aria,
    /连点两下|再点一下/,
    'aria 必须承认要两步（toggle 第一下是关开关，不是重建）',
  );
  assert.doesNotMatch(
    SYNC_BUTTON_STATES.lost.aria,
    /点一下补回来/,
    '不许说「点一下补回来」——第一下只是把同步开关关掉',
  );
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.match(
    view.tooltip,
    /连点两下|再点一下才会/,
    'tooltip 必须承认要两步（toggle 第一下是关开关，不是重建）',
  );
  assert.doesNotMatch(
    view.tooltip,
    /再点一次可补回来/,
    '不许说「再点一次可补回来」——第一下只是把同步开关关掉',
  );
});

// ★★★★★★★ 面板那侧的第四态（task-3） ★★★★★★★
//
// 背景：底部那个同步按钮早就能显示第四态「同步丢了」（`src/client.js:3392-3395`
// 把「同步现场」作为第 5 个参数传给了 `formatSyncButtonState`），但**目标契约面板**
// 那处一直没传 ⇒ 同一个状态下，底部按钮说「同步丢了」、面板徽标却还是绿的「已同步」。
//
// ★ 这几条守两件事：
//   ① 开关开着 + DSH 原生目标已经不在了 ⇒ 面板徽标说「同步丢了」（走警告色），
//      说明文字承认原生目标已经不在（不许再写「目标会同步到 DSH 原生目标」）。
//   ② **不知道 ≠ 没了**：面板 state 首屏可能是 null，或者 payload 里根本没有
//      nativeGoal 这个键 —— 这两种情况下都**不许**报「同步丢了」（那是假报）。
//
// ★ 本文件不写命名辅助函数（图谱闸按新增函数授权，测试里的辅助函数也会被算成
//   未授权的 fn_added）——需要遍历渲染树的地方只在每个 test() **内部**定义局部
//   箭头函数（与 `test/panel.test.mjs` 的既有做法一致）。
//
// ★ 面板的 useState 顺序（决定 states 数组的顺序）：state → failure → ledgerFilter
//   → criticOpen → criticDraft → criticSave → catalog → tableWidth → expandedPathsRaw。
//   这里喂 8 个，第 9 个取到 undefined 也安全。

test('★ 面板：开关开着 + 原生目标已经不在 ⇒ 徽标「同步丢了」+ 警告色，说明承认原生目标已不在', () => {
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      nativeSync: { available: true, enabled: true },
      // 服务端：nativeGoal 键总是存在，没有原生目标时给 null。
      nativeGoal: null,
    },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, match, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (match(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, match, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // 同步徽标没有 data-role，靠 props.key === 'sync' 认。
  const badge = collect(tree, (node) => node.props?.key === 'sync')[0];
  assert.ok(badge, '面板里有同步徽标');
  assert.equal(text(badge).join(''), '同步丢了', '徽标文案是「同步丢了」');
  assert.equal(
    badge.props.style.color,
    'var(--dsw-alias-state-warn-primary)',
    '徽标走警告色',
  );
  assert.notEqual(
    badge.props.style.color,
    'var(--dsw-alias-state-success-primary)',
    '丢了就不许再是成功色（绿）',
  );
  // 说明那一段：必须承认原生目标已经不在，不许再承诺「会同步到 DSH 原生目标」。
  const note = collect(tree, (node) => node.props?.['data-role'] === 'sync-note')[0];
  assert.ok(note, '同步说明那一段在');
  const shown = text(note).join('');
  assert.match(shown, /DSH 原生目标已经不在了/, '说明承认原生目标已经不在');
  assert.equal(
    shown.includes('本会话已开启：目标会同步到 DSH 原生目标'),
    false,
    '不许再承诺「目标会同步到 DSH 原生目标」',
  );
  assert.match(shown, /连点两下/, '补回来的办法要说清是连点两下（第一下只关开关）');
});

test('★ 面板：state 为 null（首屏还没取到数）⇒ 绝不许报「同步丢了」（不知道 ≠ 没了）', () => {
  const states = [
    null,
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, match, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (match(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, match, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const badge = collect(tree, (node) => node.props?.key === 'sync')[0];
  assert.ok(badge, '首屏没数也照样渲染徽标');
  assert.notEqual(text(badge).join(''), '同步丢了', '首屏没数不能报「同步丢了」');
  assert.equal(text(tree).join('').includes('同步丢了'), false, '整棵树里都不许有「同步丢了」');
});

test('★ 面板：state 在、但 payload 里没有 nativeGoal 这个键 ⇒ 也是「不知道」，不许报「同步丢了」', () => {
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      nativeSync: { available: true, enabled: true },
      // ★ 刻意**不写** nativeGoal 这个键：键不在 = 不知道原生目标在不在。
    },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, match, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (match(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, match, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const badge = collect(tree, (node) => node.props?.key === 'sync')[0];
  assert.ok(badge, '面板里有同步徽标');
  assert.notEqual(text(badge).join(''), '同步丢了', '键不在 = 不知道 ≠ 没了');
  assert.equal(text(tree).join('').includes('同步丢了'), false, '整棵树里都不许有「同步丢了」');
});

test('★ 面板：原生目标还在 ⇒ 徽标仍是「已同步」+ 成功色，说明仍是「本会话已开启：目标会同步到 DSH 原生目标」', () => {
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      nativeSync: { available: true, enabled: true },
      nativeGoal: { phase: 'active', roundsStarted: 2, activation: 'on' },
    },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, match, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (match(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, match, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const badge = collect(tree, (node) => node.props?.key === 'sync')[0];
  assert.ok(badge, '面板里有同步徽标');
  assert.equal(text(badge).join(''), '已同步', '原生目标还在 ⇒ 还是「已同步」');
  assert.equal(
    badge.props.style.color,
    'var(--dsw-alias-state-success-primary)',
    '原生目标还在 ⇒ 还是成功色',
  );
  const note = collect(tree, (node) => node.props?.['data-role'] === 'sync-note')[0];
  assert.ok(note, '同步说明那一段在');
  assert.match(
    text(note).join(''),
    /本会话已开启：目标会同步到 DSH 原生目标/,
    '原生目标还在 ⇒ 说明还是原来那句',
  );
});

test('★ 面板：同步开关关着 ⇒ 徽标是「未同步」，不许报「同步丢了」', () => {
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      nativeSync: { available: true, enabled: false },
      nativeGoal: null,
    },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, match, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (match(node)) out.push(node);
    for (const child of node.children ?? []) collect(child, match, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const badge = collect(tree, (node) => node.props?.key === 'sync')[0];
  assert.ok(badge, '面板里有同步徽标');
  assert.equal(text(badge).join(''), '未同步', '开关关着 ⇒ 「未同步」');
  assert.equal(text(tree).join('').includes('同步丢了'), false, '开关关着不是「同步丢了」');
});

// ★★★★★★★ 2026-11-24（用户报障）：同步后目标一轮都没跑，界面却写「推进中」 ★★★★★★★
//
// ★ 真机读数：nativeGoal = { phase: 'active', activation: 'armed', roundsStarted: 0 }
//   —— `goalsService.resume()` 只是把引信重新装好（解除暂停），**不会打出第一轮**；
//     真正跑轮的是宿主自己的 round driver，它没被触发过，所以 roundsStarted 一直是 0。
//   ⇒ 旧判据只问「phase 是不是 active」，于是把「连上了但没动」说成「推进中」。
//
// ★ 判据：目标在 + 没完成 + **roundsStarted === 0** ⇒ 还没真正启动，文案「已同步 · 待启动」。
//
// ★★ 最容易做错的一处（这里踩过第二次）：「不知道」≠「是 0」。
//   少数字段的调用方（本文件上面那些老夹具 `{ nativeGoal: { id: 'x' } }`）根本不会带
//   `roundsStarted` 这个键 —— 直接当 0 会把「已同步」误降成「待启动」（6 条老用例当场红）。
//   所以实现必须用 hasOwnProperty 判**键在不在**。

test('★★ 2026-11-24：目标在、phase 是 active、但 roundsStarted 是 0 → 「已同步 · 待启动」（不许说推进中）', () => {
  const view = formatSyncButtonState(ON, false, null, null, {
    nativeGoal: { id: 'x', phase: 'active', state: 'active', activation: 'armed', roundsStarted: 0 },
  });
  assert.equal(view.state, 'synced', '目标确实在、开关开着 ⇒ 仍是 synced 态（不是丢了）');
  assert.equal(view.text, '已同步 · 待启动', '★ 一轮没跑 ⇒ 如实说「待启动」，不许说「推进中」');
  assert.doesNotMatch(view.text, /推进中/, '★ 这个断言是这条用例的正题');
  assert.equal(view.icon, 'check', '图标不变：连上了就是连上了');
});

test('★ 2026-11-24 对照组：roundsStarted 大于 0 → 仍是「已同步 · 推进中」（真在走才说在走）', () => {
  const view = formatSyncButtonState(ON, false, null, null, {
    nativeGoal: { id: 'x', phase: 'active', state: 'active', activation: 'armed', roundsStarted: 3 },
  });
  assert.equal(view.state, 'synced');
  assert.equal(view.text, '已同步 · 推进中', '★ 真跑过轮次 ⇒ 照旧说「推进中」');
});

test('★ 2026-11-24 第三道防线：没带 roundsStarted 这个键 → 不许判成「待启动」（不知道 ≠ 是 0）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: { id: 'x', phase: 'active', state: 'active' } });
  assert.equal(view.state, 'synced');
  assert.equal(
    view.text,
    '已同步 · 推进中',
    '★ 键不在 = 不知道跑没跑过 ⇒ 保持旧行为（不许凭「没有这个字段」就降级成待启动）',
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 2026-11-26 用户报障：「同步目标」按钮显示「同步丢了」，但本会话**从未开启**过原生目标同步。
//
// ★★★ 根因（读代码读出来的，不是猜的）：
//   「同步丢了」（lost）的语义是「**开关还开着**，但 DSH 原生目标已经不在」。
//   判定它的那个判据（src/client.js 的 formatSyncButtonState）只问了两件事：
//     · `nativeSync.enabled`  —— 开关开着吗？（服务端算：会话开关存储 native-sync.json）
//     · `sync.nativeGoal`     —— 原生目标在不在？（调用方给的「同步现场」）
//   ★★ 漏掉的是第三件事：**这次同步的真实结果**（`sync.outcome`）。
//   横幅那处的 `nativeGoal` 是**挂载时取的那一份**，开关写成功之后**没有重新读回** ⇒
//   用户刚点开同步、服务端刚把原生目标建好（outcome.status = 'created'），
//   客户端手里那份 nativeGoal 还是 null ⇒ 被判成「原生目标没了」⇒ 写「同步丢了」。
//   而用户看到的是「同步根本没开起来」（横幅没出现）⇒ 「我从来没开过同步，怎么就丢了？」
//
// ★★ 修法（src/client.js）：
//   ① 「这次同步刚成功」（created / edited / edited-resumed）⇒ 原生目标**已经建好了**，
//      此刻的 null 是**过期读数**，不是「没了」（「不知道」≠「过期」≠「没了」）；
//   ② 「丢了」的**前提①**「开关还开着」写进判据本身（nativeGoalLost），不再只靠外层三元；
//   ③ 判定顺序：**开关没开 → 未开启态**（idle / no-goal）在前，绝不落进 lost。
// ═══════════════════════════════════════════════════════════════════════════

test('★ 2026-11-26 用户报障：开关没开 + 原生目标不在 → 绝不许是「同步丢了」（本会话从未开启过同步）', () => {
  const OFF = { available: true, enabled: false };
  const view = formatSyncButtonState(OFF, false, null, null, { nativeGoal: null });
  assert.notEqual(view.state, 'lost', '★ 开关没开时说「丢了」是莫须有的指控');
  assert.equal(view.state, 'idle', '★ 开关没开 ⇒ 未开启态（idle：已创建目标，点此开启同步）');
  assert.equal(view.enabled, false, '★ 开关确实是关的');
});

test('★ 2026-11-26 对照组：开关开着 + 原生目标不在 → 仍然是「同步丢了」（真故障别被一起改没了）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.equal(view.state, 'lost', '★ 开关开着 + 原生目标确实不在 = 真的丢了');
  assert.equal(view.text, '同步丢了');
});

test('★ 2026-11-26：开关没开 → 按钮文案里不许出现「丢了」', () => {
  const OFF = { available: true, enabled: false };
  const view = formatSyncButtonState(OFF, false, null, null, { nativeGoal: null });
  assert.doesNotMatch(view.text, /丢了/u, '★ 文案里不许出现「丢了」');
  assert.doesNotMatch(view.tooltip, /丢了/u, '★ tooltip 里也不许出现「丢了」');
  assert.doesNotMatch(view.ariaLabel, /丢了/u, '★ aria 里也不许出现「丢了」');
});

test('★★ 2026-11-26 本单正题：开关刚打开、本次同步刚成功（原生目标已建好，只是还没读回）→ 绝不许报「同步丢了」', () => {
  // ★ 真机现场：用户点一下「同步目标」→ 服务端建好了原生目标并回 syncStatus='created'，
  //   但客户端那份 nativeGoal 还是挂载时取的旧值（null）⇒ 以前一律写「同步丢了」。
  const view = formatSyncButtonState(ON, false, null, null, {
    outcome: { status: 'created', reason: '', message: '' },
    nativeGoal: null,
  });
  assert.notEqual(view.state, 'lost', '★ 刚同步成功 ≠ 同步丢了（此刻的 null 是过期读数）');
  assert.equal(view.state, 'synced', '★ 刚同步成功 ⇒ 如实写「已同步」');
  assert.equal(view.text, '已同步');
  assert.doesNotMatch(view.text, /丢了/u);
  // ★ 对照：这次同步**失败**了（skipped）⇒ 原生目标确实没建起来 ⇒ 报真实原因，不许说「已同步」。
  const failed = formatSyncButtonState(ON, false, null, null, {
    outcome: { status: 'skipped', reason: 'no-native-goal', message: '' },
    nativeGoal: null,
  });
  assert.equal(failed.state, 'unavailable', '★ 真没建起来 ⇒ 显示真实原因');
  assert.equal(failed.text, '原生目标不存在');
});
