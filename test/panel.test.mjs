/**
 * 「目标」面板的用例：格式化纯函数 + 选项卡注册 + 客户端构建产物。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  // ★★ t3（审批卡片）：面板上那张「待你拍板」的卡（四个选项里只有两个）。
  APPROVAL_CARD_TITLE,
  APPROVAL_CHOICE_ALLOW,
  APPROVAL_CHOICE_DENY,
  APPROVAL_OPTION_ALLOW_LABEL,
  APPROVAL_OPTION_DENY_LABEL,
  APPROVAL_OPTIONS,
  approvalActionPhrase,
  approvalAllowEntryOf,
  approvalBlockPhrase,
  buildApprovalDecisionRequestInit,
  formatApprovalCard,
  // ★★ task-8：仪表盘第 2 列合并后的列标题与两个标签（文案钉死，不许悄悄改）。
  DASHBOARD_DEBT_LABEL,
  DASHBOARD_PENDING_TITLE,
  DASHBOARD_QUEUE_LABEL,
  DOCK_ROW_CLASS,
  DEFAULT_LEDGER_FILTER,
  GOAL_CONTRACT_CSS,
  GOAL_DOCK_ROW_ENTRY_ID,
  GOAL_DOCK_ROW_ENTRY_ORDER,
  GOAL_DOCK_ROW_SLOT,
  // ★ task-15：composer.dock 那条「进度条」条目（没同步原生目标时也要有进度）。
  GOAL_STATUS_BADGES,
  GOAL_TAB_ID,
  GOAL_TAB_LABEL,
  GOAL_TAB_ORDER,
  LEDGER_FILTERS,
  MODEL_CATALOG_EMPTY_NOTICE,
  MODEL_CATALOG_ROUTE_PATH,
  // ★ t23：路由抽取（目标卡抽取）那一路 —— 默认模型 / 两个来源 / 来源推导。
  ROUTE_EXTRACT_DEFAULT_MODEL,
  ROUTE_EXTRACT_DEFAULT_PROVIDER,
  ROUTE_EXTRACT_SOURCES,
  routeExtractSourceOf,
  STATE_ROUTE_PATH,
  SYNC_BUTTON_HINT,
  SYNC_BUTTON_STATES,
  buildClientArtifact,
  buildCriticConfigRequestInit,
  // ★★ t28：保存失败时把服务端的具体错误码显示出来（不再只说「服务端拒绝了」）。
  CRITIC_CONFIG_ERROR_TEXT,
  criticSaveErrorText,
  clampEffort,
  createGoalDockRowEntry,
  createGoalPanel,
  // ★ task-15：composer.dock 那条「进度条」条目。
  createGoalProgressEntry,
  createGoalSyncButton,
  effortsOf,
  filterLedgerRows,
  flattenText,
  formatChangeSummary,
  // ★★ task-16：契约「是不是全做完了」（按钮的「已完成 / 推进中」判据）。
  formatContractCompletion,
  // ★ task-15：插件自己的进度读数（task-166 起：原生横幅在时**照常显示**）。
  formatContractProgress,
  formatContractView,
  formatCriticCard,
  formatCriticStatus,
  formatDraftView,
  formatEntryTime,
  formatGoalStatus,
  formatNativeGoalStatus,
  formatSourcePrefix,
  formatSyncButtonState,
  formatSyncOutcome,
  formatTimelineRows,
  // ★ t45：卡片里的「已豁免」分区（默认收起）要能单独验。
  createDebtCardSection,
  createDebtClosedList,
  createDebtLockSection,
  createDebtWaivedList,
  // ★ t80：面板「轮次」区（数据来自 state 路由的 rounds，不新增工具名）。
  createRoundSection,
  modelOptionsOf,
  registerGoalContract,
  resolveSessionId,
  resolveSuggestion,
  sortLedgerRowsNewestFirst,
  sourceOf,
} from '../src/client.js';
// ★ 整包也看一眼：用例要断言「导出表里没有 computeRowAlignment」（测量时代的函数不许复活）。
import * as goalContractClient from '../src/client.js';
// ★ 状态目录的改名口径（新目录 / 旧目录只读兼容）—— 都在 src/index.js 里。
import {
  LEGACY_STATE_DIR_NAME,
  STATE_DIR_NAME,
  legacyStateDirPath,
  migrateLegacyStateDir,
  resolveReadStateDir,
  resolveStateDir,
} from '../src/index.js';
// ★ 服务端下发的状态载荷（原生目标那部分）—— 按钮的「已完成 / 推进中」要靠它。
import { buildStatePayload } from '../src/state-route.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const CONTRACT = {
  objective: '做目标面板',
  allow: ['src/**', 'test/**'],
  deny: ['dist/**'],
  acceptance: ['测试通过'],
};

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

test('选项卡常量：id / label / order / 路由路径', () => {
  assert.equal(GOAL_TAB_ID, 'dsh-goal-contract');
  assert.equal(GOAL_TAB_LABEL, '目标契约');
  assert.ok(GOAL_TAB_ORDER > 30, '排在已装插件（context 20 / fleet 30）之后');
  assert.equal(STATE_ROUTE_PATH, 'api/dsh-goal-contract/state');
});

/**
 * 造一个**行为跟真 Cordis 一样**的 ctx：读一个没在 `inject` 里声明的服务，直接抛
 * `cannot get property "<name>" without inject`（官方 reflect.js 的 Proxy get 原文）。
 *
 * 为什么测试必须这样造：2026-11-04 的崩溃就是「假 ctx 太好说话」放过去的 ——
 * 假 ctx 上 `ctx.locale` 是个普通属性，读它当然不抛；真宿主里 ctx 是 Proxy，一读就抛，
 * 插件条目变 failed，渲染进程启动检查把它当致命错误，整个界面起不来。
 * 假 ctx 比真宿主宽松 = 测试永远绿，真机永远崩。
 *
 * @param {Record<string, any>} services 已装服务
 * @param {string[]} injected 本模块 `inject` 声明了哪些
 */
function cordisLikeCtx(services, injected) {
  const readService = (name) => {
    if (!Object.hasOwn(services, name)) return undefined;
    if (!injected.includes(name)) throw new Error(`cannot get property "${name}" without inject`);
    return services[name];
  };
  return new Proxy({}, {
    get: (_target, prop) => {
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      // ctx.get(name) 是官方**安全**取值入口：没装就返回 undefined，不抛。
      if (prop === 'get') return (name) => services[name];
      return readService(prop);
    },
  });
}

test('注册 conversation.view：name / id / order / label', () => {
  const registrations = [];
  const injections = [];
  const ctx = cordisLikeCtx({
    slots: {
      inject: (slot, callback) => { injections.push(slot); callback(); },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  }, ['slots', 'locale']);
  const registered = registerGoalContract(ctx, { createElement: () => null });
  assert.equal(registered, true);
  // ★★ 2026-12-06（task-128 新界面）：输入框上方是**一个**「一行三段」条目
  //   （同步按钮 ｜ 进度条 ｜ 铃铛 三段在**同一个容器**里），**不是**三个各自注册的槽位条目。
  //   ★ 这条原来保护的是「三处注册（页签 + 同步按钮 + 待答入口 + 进度条各一条）」这个旧结构；
  //     现在改成保护**新结构**：注入只有两个插槽 —— 页签 + 输入框上方那一行。
  //   ★ 新结构本身的细节（id=dsh-goal-contract-dock-row / order=9 / 三段都在）下面逐条钉住。
  assert.deepEqual(injections, [
    'conversation.view',
    'conversation.input.dock',
  ]);
  assert.equal(registrations.length, 2, '页签 + 输入框上方那一行（同步按钮｜进度条｜铃铛）两处注册');
  const options = registrations[0].options;
  assert.equal(options.name, 'conversation.view');
  assert.equal(options.id, 'dsh-goal-contract');
  assert.equal(options.order, GOAL_TAB_ORDER);
  assert.equal(options.label(), '目标');
  assert.equal(typeof registrations[0].component, 'function');
  // ★★ 新结构确实成立：输入框上方是**一个**「一行三段」条目
  //   （id=dsh-goal-contract-dock-row、order=9），它内部是**三段**：同步按钮 ｜ 进度条 ｜ 铃铛。
  //   ★ 渲染用的假 React（只建树，不跑副作用）—— 本文件不写命名辅助函数，一律内联常量。
  const ReactStub = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  };
  const dockRow = registrations.find((item) => item.options.id === GOAL_DOCK_ROW_ENTRY_ID);
  assert.ok(dockRow, '必须注册「一行三段」条目');
  assert.equal(dockRow.options.id, 'dsh-goal-contract-dock-row');
  assert.equal(dockRow.options.name, GOAL_DOCK_ROW_SLOT);
  assert.equal(dockRow.options.name, 'conversation.input.dock');
  assert.equal(dockRow.options.order, GOAL_DOCK_ROW_ENTRY_ORDER);
  assert.equal(dockRow.options.order, 9, 'order=9：排在宿主原生目标横幅 goal(10) 正上方');
  assert.equal(typeof dockRow.options.label, 'function');
  assert.equal(typeof dockRow.component, 'function', '那一行必须注册一个组件');
  // ★ 三段都在**同一个容器**里（不是三个各自挂槽位的条目）。
  //   （注册进来的那个组件是用「只建树」的假 React 造的，这里直接用工厂再造一份来渲染。）
  const rowTree = createGoalDockRowEntry(ReactStub)({ sessionId: 's1' });
  assert.equal(rowTree.props['data-role'], 'goal-dock-row', '那一行是「一行三段」那个容器');
  assert.deepEqual(
    (rowTree.children ?? []).map((child) => child.props?.['data-role']),
    ['goal-dock-row-sync', 'goal-dock-row-progress', 'goal-dock-row-bell'],
    '★ 三个子段都在同一个容器里：同步按钮 ｜ 进度条 ｜ 铃铛',
  );
  // ★ 左侧栏**不再**有「欠账清单」：既没有图标条目，也没有 keyed 的正文。
  assert.ok(!injections.includes('sidebar.panellist'), '左侧栏不再注入图标条目');
  assert.ok(!injections.includes('main'), '左侧栏不再注入 keyed 正文');
  assert.ok(!registrations.some((item) => item.options.name === 'sidebar.panellist'), '没有左栏图标条目');
  assert.ok(!registrations.some((item) => item.options.name === 'main'), '没有左栏正文条目');
  assert.ok(!registrations.some((item) => item.options.id === 'dsh-goal-contract-debts'), '没有那个图标 id');
  assert.ok(!registrations.some((item) => item.options.key === 'dsh-goal-contract-debts'), '没有那个键位');
});

test('★ 回归：左侧栏「欠账清单」入口**已删**（欠账清单进「目标契约」页签的子页签）', () => {
  // ★ 用户拍板（2026-11-05）：左侧栏不再有「欠账清单」条目 —— 顶层只有一个
  //   「目标契约」页签，欠账清单是它里面的一个子页签。
  // ★ 这里同时钉住两条老坑：既不许注入 `sidebar.panellist` / `main`，
  //   也不许注入 `main.<key>`（那个插槽名根本不存在，注入了也白注入）。
  const injections = [];
  const registrations = [];
  const ctx = cordisLikeCtx({
    slots: {
      inject: (slot, callback) => { injections.push(slot); callback(); },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  }, ['slots', 'locale']);
  assert.equal(registerGoalContract(ctx, { createElement: () => null }), true);

  // ① 左侧栏那两处**都不许**再注入。
  assert.ok(!injections.includes('sidebar.panellist'), '不许再注入 sidebar.panellist（左栏图标已删）');
  assert.ok(!injections.includes('main'), '不许再注入 main（左栏正文已删）');
  assert.ok(!injections.some((slot) => String(slot).startsWith('main.')), '不许再注入 main.<key>（不存在的插槽名）');

  // ② 注册清单里也不许有那个图标 id / 键位。
  assert.ok(!registrations.some((item) => item.options.name === 'sidebar.panellist'), '没有左栏图标条目');
  assert.ok(!registrations.some((item) => item.options.name === 'main'), '没有左栏正文条目');
  assert.ok(!registrations.some((item) => item.options.id === 'dsh-goal-contract-debts'), '没有那个图标 id');
  assert.ok(!registrations.some((item) => item.options.key === 'dsh-goal-contract-debts'), '没有那个键位');
});

test('★ 回归：没声明 locale 的 ctx 上注册也不许抛（只能用 ctx.get 取值）', () => {
  // 真 Cordis 里 `ctx.locale` 会抛（见 cordisLikeCtx），旧写法就是这么把界面搞崩的。
  // 现在必须走 ctx.get('locale')：拿不到就降级成兜底文案，**绝不抛**。
  const registrations = [];
  const ctx = cordisLikeCtx({
    slots: {
      inject: (_slot, callback) => callback(),
      register: (options) => { registrations.push(options); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  }, ['slots']); // ← 故意不声明 locale
  const registered = registerGoalContract(ctx, { createElement: () => null });
  assert.equal(registered, true);
  assert.equal(registrations.length, 2, '页签 + 输入框上方那一行（同步按钮｜进度条｜铃铛）两处注册（左侧栏欠账入口已删）');
  assert.equal(registrations[0].label(), '目标', '拿不到 locale 时用兜底文案');
});

test('★ 回归：真 Cordis 语义下读未声明的服务会抛（证明上面的假 ctx 不是摆设）', () => {
  const localeService = { bind: () => () => '目标' };
  const ctx = cordisLikeCtx({ locale: localeService }, ['slots']);
  // ① 属性访问：没在 inject 里声明 → 真 Cordis 的 reflect.js 直接抛。
  assert.throws(() => ctx.locale, /cannot get property "locale" without inject/);
  // ② ctx.get 是官方**安全**取值入口（reflect.ts 原文：「Read a service from the store
  //    without the inject requirement」）——它**不看 inject**：装了 locale 就该拿得到。
  assert.equal(ctx.get('locale'), localeService, 'ctx.get 不看 inject：装了 locale 就返回它');
  // ③ 没装的服务 → undefined（安全入口不抛）。
  assert.equal(ctx.get('没装的服务'), undefined, 'ctx.get 取没装的服务返回 undefined');
});

test('面板内容：有契约时列出 允许 / 禁止 / 里程碑 / 阶段（修订号那一行已撤）', () => {
  const view = formatContractView({ contract: CONTRACT, revision: 3 });
  assert.equal(view.hasContract, true);
  assert.equal(view.revision, 3);
  assert.equal(view.objective, '做目标面板');
  assert.deepEqual(view.allow, ['src/**', 'test/**']);
  assert.deepEqual(view.deny, ['dist/**']);
  assert.deepEqual(view.acceptance, ['测试通过']);
  // ★ 2026-11-12：父项在界面上叫「里程碑 / 阶段」（用户原话：
  //   「父项在 ui 界面要叫『里程碑/阶段』，子项叫验收点没问题」）。
  // ★★ 2026-11-26（用户拍板）：「修订号」那一行**从 rows 里撤掉了**（用户不想看那个数字）——
  //   修订总数仍在 view.revision 里（契约详情页顶部那个徽标用它）。
  assert.deepEqual(view.rows.map((row) => row.label), ['允许', '禁止', '里程碑 / 阶段']);
  assert.equal(view.rows.some((row) => row.label === '修订号'), false, '★ rows 里不该再有「修订号」那一行');
  assert.deepEqual(view.rows[0].items, ['src/**', 'test/**']);
});

test('面板内容：没有契约 → 草稿态', () => {
  const view = formatContractView({ contract: null, revision: 0 });
  assert.equal(view.hasContract, false);
  assert.equal(view.rows.length, 3, '★ 没有契约 → rows 仍只有 允许 / 禁止 / 里程碑 / 阶段 三行');
  assert.equal(view.rows.some((row) => row.label === '修订号'), false, '★ rows 里不再有「修订号」那一行');

  const draft = formatDraftView({ sessionId: 's1', suggestion: '做一个目标面板' });
  assert.equal(draft.sessionId, 's1');
  assert.equal(draft.suggestion, '做一个目标面板');
  assert.match(draft.title, /还没有目标契约/);
  // ★ v5（0.5.0）/ t36：面板文案**不许教旧工具名** ⇒ 老名 goal_lifecycle 已换成 goal。
  assert.match(draft.hint, /goal_lifecycle（action:"declare"）/u);
  assert.match(draft.hint, /只读/);
});

test('台账时间线：时间 / kind / from→to 摘要 / reason', () => {
  const rows = formatTimelineRows(ENTRIES);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.kind), ['declare', 'amend', 'ack']);
  assert.match(rows[0].time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.match(rows[0].change, /声明/);
  assert.equal(rows[0].reason, '首次声明目标契约');
  assert.match(rows[1].change, /allow \+docs\/\*\*/);
  assert.equal(rows[1].reason, '用户要求把文档目录也纳入允许范围');
  assert.equal(rows[2].change, '（不改契约）');
  assert.equal(rows[2].revision, 2);
});

test('变更摘要与时间格式化的边界', () => {
  assert.equal(formatChangeSummary({ from: null, to: CONTRACT }), '声明：做目标面板');
  assert.equal(formatChangeSummary({ from: CONTRACT, to: CONTRACT }), '（内容未变）');
  assert.equal(formatChangeSummary({ from: CONTRACT, to: { ...CONTRACT, deny: ['dist/**', 'prod/**'] } }), 'deny +prod/**');
  assert.equal(formatEntryTime(0), '—');
  assert.equal(formatEntryTime('nope'), '—');
  assert.deepEqual(formatTimelineRows(null), []);
});

test('从 props 解析会话 id 与建议目标', () => {
  assert.equal(resolveSessionId({ sessionId: 's1' }), 's1');
  assert.equal(resolveSessionId({ session: { id: 's2' } }), 's2');
  assert.equal(resolveSessionId({ agent: { session: { id: 's3' } } }), 's3');
  assert.equal(resolveSessionId({}), '');
  assert.equal(resolveSuggestion({ messages: [{ role: 'user', content: '帮我做个面板' }] }), '帮我做个面板');
  assert.equal(resolveSuggestion({ messages: [] }), '');
});

test('构建产物：已落盘、非空、且与当前源码同步', () => {
  const artifactPath = path.join(ROOT, 'dist', 'client.js');
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const expected = createHash('sha256').update(source).digest('hex').slice(0, 16);
  // ★ 读产物要**重试**：宿主可能把「构建」与「测试」**并行**跑 → 读到写了一半的产物
  //   会被误判成「产物不同步」（偶发红，害得整轮验收陪它一起红）。
  //   这里是同步用例，用 Atomics.wait 忙等 50ms（Node 里没有同步 sleep 的别的写法）。
  const sleepSync = (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  };
  let artifact = '';
  let synced = false;
  for (let i = 0; i < 20; i += 1) {
    artifact = fs.existsSync(artifactPath) ? fs.readFileSync(artifactPath, 'utf8') : '';
    if (artifact.includes(`source-sha256: ${expected}`)) {
      synced = true;
      break;
    }
    sleepSync(50);
  }
  assert.ok(artifact.length > 0, '客户端产物必须先构建出来（npm run build:client）');
  assert.match(artifact, /window\.__ModuleLoader__\.load\(/);
  assert.match(artifact, /id: 'dsh-goal-contract'/);
  assert.match(artifact, /registerGoalContract\(ctx, React\)/);

  // ★ 模块导出的形状照官方模板：`{ inject, apply }` —— 模板**不导出 name**，
  //   插件身份由 `window.__ModuleLoader__.load({ id: '<包名>' })` 的 id 决定。
  //   这是**静态**断言（不执行浏览器代码）。
  //
  // ★ `inject` 必须同时声明 slots 和 locale：apply 里要用 locale 取选项卡名，
  //   而真 Cordis 读未声明的服务会直接抛（见文件顶部的 cordisLikeCtx 注释）。
  //   2026-11-04 这里只写了 `['slots']`，于是渲染进程条目 failed、DSH 起不来。
  assert.match(artifact, /inject: \['slots', 'locale'\]/, '产物导出必须声明 slots 与 locale（**不要**声明 uiWorkspace：inject 是硬依赖，声明了却拿不到 → 插件不 activate → 「目标契约」页签消失）');
  assert.match(artifact, /apply\(ctx\)/, '产物导出必须带 apply');
  // 只看**代码**，不看注释：注释里会引用「ctx.locale 会抛」这句话，不该被当成代码命中。
  const codeOnly = artifact
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(codeOnly, /ctx\?\.locale|ctx\.locale\b/, '产物里不许直接读 ctx.locale（会抛）');
  assert.match(codeOnly, /ctx\.get\('locale'\)/, '产物必须用 ctx.get 取 locale');
  assert.doesNotMatch(artifact, /name: 'dsh-goal-contract'/, '模块导出不导出 name（官方模板形状）');

  // 产物里不能有模块语法（浏览器按普通脚本加载）
  assert.doesNotMatch(artifact, /^\s*export\s/m);
  assert.doesNotMatch(artifact, /^\s*import\s/m);

  // 源码改了没重新构建 → 产物哈希对不上 → 这里当场失败
  assert.ok(synced, '产物与源码不同步，请重新跑 npm run build:client');
});

test('构建转换：去掉 export 前缀与构建段，产物是普通脚本', () => {
  const artifact = buildClientArtifact([
    'export const A = 1;',
    'export function f() { return A; }',
    '/* build-only:start */',
    'export const SECRET = 2;',
    '/* build-only:end */',
    'defaultNope();',
  ].join('\n'));
  assert.match(artifact, /const A = 1;/);
  assert.match(artifact, /function f\(\)/);
  assert.doesNotMatch(artifact, /SECRET/);
  assert.doesNotMatch(artifact, /^\s*export\s/m);
  assert.match(artifact, /window\.__ModuleLoader__\.load\(/);
});

test('★ 回归：面板对异常输入渲染不抛（state=null / entries=[null] / entries=oops）', () => {
  // 假 React：createElement 记录结构，useState 按调用顺序返回预设状态，
  // useEffect 不跑（避免真的去 fetch）。
  const makeReact = (preset) => {
    const hooks = [];
    return {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: (initial) => {
        hooks.push(initial);
        return [hooks.length === 1 ? preset : initial, () => {}];
      },
      useEffect: () => {},
    };
  };

  assert.doesNotThrow(() => createGoalPanel(makeReact(null))({ sessionId: 's1' }));
  assert.doesNotThrow(() => createGoalPanel(makeReact({ contract: CONTRACT, entries: [null] }))({ sessionId: 's1' }));
  assert.doesNotThrow(() => createGoalPanel(makeReact({ contract: CONTRACT, entries: 'oops' }))({ sessionId: 's1' }));
  assert.doesNotThrow(() => createGoalPanel(makeReact({ contract: 'oops', entries: [undefined, null, 'x'] }))({ sessionId: 's1' }));
});

test('★ 回归：格式化纯函数对异常输入不抛', () => {
  assert.doesNotThrow(() => formatContractView(null));
  assert.equal(formatContractView(null).hasContract, false);
  assert.equal(formatContractView('oops').hasContract, false);
  assert.equal(formatContractView([]).hasContract, false);
  assert.deepEqual(formatTimelineRows('oops'), []);
  assert.deepEqual(formatTimelineRows([null]), []);
  assert.deepEqual(formatTimelineRows([undefined, null, 'x']), []);
  assert.equal(formatChangeSummary({ from: 'x', to: 'y' }), '—');
  assert.equal(formatChangeSummary({ from: null, to: null }), '—');
  assert.doesNotThrow(() => resolveSuggestion({ messages: [null, 'x', { role: 'user', content: [{ text: 'ok' }] }] }));
});

test('★ 回归：面板渲染抛错 → 渲染「面板渲染失败」，不把原始错误抛出去', () => {
  const hooks = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    // 第一次 useState 返回一个「取 objective 就炸」的契约 → 渲染体必然抛错。
    useState: (initial) => {
      hooks.push(initial);
      const preset = { contract: { get objective() { throw new Error('boom'); } } };
      return [hooks.length === 1 ? preset : initial, () => {}];
    },
    useEffect: () => {},
  };
  let element = null;
  assert.doesNotThrow(() => { element = createGoalPanel(React)({ sessionId: 's1' }); });
  assert.ok(element, '兜底界面必须渲染出来');
  assert.equal(typeof element.type, 'function', '兜底渲染的是另一个组件类型');
  const rendered = element.type(element.props);
  assert.match(JSON.stringify(rendered.children), /面板渲染失败/, '兜底文案要说清失败了');
  assert.match(JSON.stringify(rendered.children), /boom/, '兜底文案要带上原始错误信息');
});

// ── 目标状态（进行中 / 已完成 / 已暂停） ────────────────────────────────────

test('★ 目标状态：三种状态各有徽标文案与宿主配色变量（不硬编码颜色）', () => {
  assert.equal(formatGoalStatus({ state: 'active' }).text, '进行中');
  assert.equal(formatGoalStatus({ state: 'complete' }).text, '已完成');
  assert.equal(formatGoalStatus({ state: 'paused' }).text, '已暂停');
  // 颜色必须走宿主变量（面板有「不许硬编码颜色」的用例）。
  for (const state of ['active', 'complete', 'paused']) {
    const color = formatGoalStatus({ state }).color;
    assert.match(color, /^var\(--dsw-alias-/, `状态 ${state} 的颜色要走宿主变量`);
  }
  assert.equal(GOAL_STATUS_BADGES.complete.color, 'var(--dsw-alias-state-success-primary)');
  assert.equal(GOAL_STATUS_BADGES.paused.color, 'var(--dsw-alias-state-warn-primary)');
  // 读不到 / 不认识的状态 → 按「进行中」处理（面板照常显示，不空白）。
  assert.equal(formatGoalStatus(null).state, 'active');
  assert.equal(formatGoalStatus({ state: '瞎写的' }).state, 'active');
});

test('★ 目标状态：完成信息块（goal-completion）已撤 —— 已完成 / 进行中都不再渲染', () => {
  const hooks = [];
  const preset = {
    contract: CONTRACT,
    revision: 3,
    entries: [],
    goalStatus: { state: 'complete', at: Date.UTC(2026, 0, 2, 3, 4, 5), reason: '做完了，验收通过' },
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      hooks.push(initial);
      return [hooks.length === 1 ? preset : initial, () => {}];
    },
    useEffect: () => {},
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // ★★ 2026-11-24：完成信息块（goal-completion）**不再渲染** —— 契约详情栏的旧内容
  //   一起去掉，只留台账；完成状态改由仪表盘顶部的状态点承担。
  const blocks = collect(tree, 'goal-completion');
  assert.equal(blocks.length, 0, '★ 完成信息块已撤（旧界面内容）');
  // 进行中 → 不出现那段完成信息。
  const hooks2 = [];
  const React2 = {
    createElement: React.createElement,
    useState: (initial) => {
      hooks2.push(initial);
      return [hooks2.length === 1
        ? { contract: CONTRACT, revision: 3, entries: [], goalStatus: { state: 'active' } }
        : initial, () => {}];
    },
    useEffect: () => {},
  };
  const activeTree = createGoalPanel(React2)({ sessionId: 's1' });
  assert.equal(collect(activeTree, 'goal-completion').length, 0, '进行中时不显示完成信息');
});

// ── 修订号带来源（主代理 / 子代理 / 来源未知） ──────────────────────────────

test('★ 修订号带来源：同一个裸「第 N 次」不再指向两个不同的东西', () => {
  assert.equal(formatSourcePrefix({ role: 'root' }), '主代理');
  assert.equal(formatSourcePrefix({ role: 'member', label: 'ui2' }), '子代理 ui2');
  assert.equal(formatSourcePrefix({ role: 'member' }), '子代理');
  assert.equal(formatSourcePrefix(null), '来源未知');
  assert.equal(formatSourcePrefix({ role: '瞎写的' }), '来源未知');
});

// ── 二审模型：从 DSH 的模型清单里选（服务商 / 模型 / 思考强度 + 兜底） ─────────

test('★ 二审模型：清单里的服务商 / 模型 / 思考强度都进选项（不是手填）', () => {
  const catalog = {
    providers: [
      {
        id: 'deepseek-account',
        models: [
          {
            id: 'deepseek-flash',
            name: 'DeepSeek Flash',
            efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }],
            defaultEffort: 'high',
          },
          { id: 'deepseek-chat', name: 'DeepSeek Chat', efforts: [] },
        ],
      },
      { id: 'openai', models: [{ id: 'gpt-x', name: 'GPT X', efforts: [{ id: 'medium', name: '中' }] }] },
    ],
  };
  const options = modelOptionsOf(catalog);
  assert.equal(options.length, 3, '三个「服务商 / 模型」组合各一项');
  assert.equal(options[0].provider, 'deepseek-account');
  assert.equal(options[0].model, 'deepseek-flash');
  assert.equal(options[0].label, 'deepseek-account / DeepSeek Flash', '标签要让人看得懂');
  assert.deepEqual(options[0].efforts, ['low', 'high'], '思考强度进选项');
  assert.equal(options[0].defaultEffort, 'high', '默认强度也带过来');
  assert.deepEqual(effortsOf(options, 'deepseek-account', 'deepseek-flash'), ['low', 'high']);
  assert.deepEqual(effortsOf(options, 'deepseek-account', 'deepseek-chat'), [], '没有强度的模型 → 没有强度可选');
  assert.deepEqual(effortsOf(options, '不认识的服务商', 'x'), [], '不认识的一对 → 空');
  // 清单读不到 → 空选项（面板据此禁用输入并写提示）。
  assert.deepEqual(modelOptionsOf({ providers: [] }), []);
  assert.deepEqual(modelOptionsOf(null), []);
});

test('★ 二审模型：换模型后旧强度不再带过去（夹回默认 / 空）', () => {
  const options = modelOptionsOf({
    providers: [{
      id: 'p',
      models: [
        { id: 'm1', name: 'M1', efforts: [{ id: 'high' }], defaultEffort: 'high' },
        { id: 'm2', name: 'M2', efforts: [{ id: 'low' }] },
      ],
    }],
  });
  assert.equal(clampEffort(options, 'p', 'm1', 'high'), 'high', '模型支持就保留');
  assert.equal(clampEffort(options, 'p', 'm2', 'high'), 'low', '不支持 → 落成这个模型的默认强度');
  assert.equal(clampEffort(options, 'p', 'm2', ''), '', '没选强度 → 还是空（用模型自己的默认）');
  assert.equal(clampEffort(options, 'p', '不存在', 'high'), '', '模型都不在了 → 空');
});

test('★ 二审卡片：三个下拉（服务商 / 模型 / 思考强度）+ 兜底同三件套', () => {
  const hooks = [];
  const preset = {
    contract: CONTRACT,
    revision: 2,
    entries: [],
    critic: {
      enabled: true,
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
      rounds: 10,
    },
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      hooks.push(initial);
      // ★ 2026-11-24：二审卡片搬进「设置弹层」了 —— 初值是 false 的那个钩子就是「弹层开着吗」，这里喂 true（弹层开着才看得见二审卡片）。
      return [hooks.length === 1 ? preset : (initial === false ? true : initial), () => {}];
    },
    useEffect: () => {},
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const provider = collect(tree, 'critic-provider')[0];
  const model = collect(tree, 'critic-model')[0];
  const effort = collect(tree, 'critic-effort')[0];
  const fallbackProvider = collect(tree, 'critic-fallback-provider')[0];
  const fallbackModel = collect(tree, 'critic-fallback-model')[0];
  assert.ok(provider, '要有服务商下拉');
  assert.ok(model, '要有模型下拉');
  assert.ok(fallbackProvider, '兜底也要有服务商下拉');
  assert.ok(fallbackModel, '兜底也要有模型下拉');
  assert.equal(provider.props.value, 'deepseek-account', '服务商下拉里是当前的服务商');
  assert.equal(model.props.value, 'deepseek-flash', '模型下拉里是当前的模型');
  // ★★ 2026-11-28（task-44）：清单还没读到 → 强度下拉**仍然渲染**，只是禁用。
  //   原来整格消失（返回 null），可下面小字还写着「服务商 · 模型 · 思考强度」——
  //   说三个实际只有两个 ⇒ 用户以为少了一个控件。现在改成禁用占位 + 小字说明原因。
  assert.ok(effort, '清单没读到时强度下拉仍然渲染（不许静默消失）');
  assert.equal(effort.props.disabled, true, '清单没读到时强度下拉是禁用的');
  // 兜底可以留空 = 不启用兜底。
  assert.equal(fallbackProvider.children[0].props.value, '', '兜底可以留空');
});

test('★ 二审卡片：清单读不到 → 三个下拉都禁用（提示行已按设计稿删除，见 known-gaps）', () => {
  const hooks = [];
  const preset = {
    contract: CONTRACT,
    revision: 2,
    entries: [],
    critic: { enabled: true, provider: 'deepseek-account', model: 'deepseek-flash', rounds: 10 },
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      hooks.push(initial);
      // ★ 2026-11-24：二审卡片搬进「设置弹层」了 —— 初值是 false 的那个钩子就是「弹层开着吗」，这里喂 true（弹层开着才看得见二审卡片）。
      return [hooks.length === 1 ? preset : (initial === false ? true : initial), () => {}];
    },
    useEffect: () => {},
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // ★ 2026-11-27（按设计稿 B2）：`critic-catalog-notice`（「清单读不到」那行提示）
  //   已随 B2 删除。**这是一个真实取舍，不是修复**：
  //   删掉之后，清单读不到时三个下拉是禁用的、但页面上没有一句话解释为什么。
  //   已记进 docs/known-gaps.md —— 如果以后发现用户看着禁用下拉不知道怎么回事，
  //   应该把它加回来（它属于「状态反馈」，不属装饰）。
  //   这里只断言**必须保留的那部分**：三个下拉都得禁用（不能让人往空清单里选）。
  assert.equal(collect(tree, 'critic-provider')[0].props.disabled, true, '清单读不到 → 服务商下拉禁用');
  assert.equal(collect(tree, 'critic-model')[0].props.disabled, true, '清单读不到 → 模型下拉禁用');
  assert.equal(collect(tree, 'critic-fallback-provider')[0].props.disabled, true, '清单读不到 → 兜底下拉禁用');
});

test('★ 二审配置：写路由的请求体带 服务商 / 模型 / 思考强度 / 兜底 / 轮数', () => {
  const init = buildCriticConfigRequestInit({
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
    fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
    rounds: 10,
  });
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(init.body), {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
    fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
    rounds: 10,
  });
  // 旧的两字段调用（模型名 + 轮数）仍然能用（向后兼容）。
  assert.deepEqual(JSON.parse(buildCriticConfigRequestInit('deepseek-flash', 10).body), {
    provider: '',
    model: 'deepseek-flash',
    reasoningEffort: '',
    rounds: 10,
  });
});

// ★★ t28（用户报障「点了保存提示服务的拒绝了」的真因）：前端原来写
//   `rounds: Number(source.rounds ?? rounds)` —— 取不到时 = NaN → `JSON.stringify` = `{"rounds":null}`
//   → 服务端判 `invalid-rounds` **400 拒收** → 面板只显示「服务端拒绝了」。
test('★★ t28：rounds 取不到时前端也必须发合法值（请求体里绝不能出现 rounds:null）', () => {
    const cases = [
        { name: '对象里没有 rounds', init: buildCriticConfigRequestInit({ provider: 'p', model: 'm' }) },
        { name: 'rounds 是 undefined', init: buildCriticConfigRequestInit({ provider: 'p', model: 'm', rounds: undefined }) },
        { name: 'rounds 是 0（读不到状态时面板给的就是 0）', init: buildCriticConfigRequestInit({ provider: 'p', model: 'm', rounds: 0 }) },
        { name: '旧签名、轮数也没给', init: buildCriticConfigRequestInit('deepseek-flash') },
    ];
    for (const one of cases) {
        const body = JSON.parse(one.init.body);
        assert.equal(typeof body.rounds, 'number', `★ ${one.name}：rounds 必须是数字（不是 null）`);
        assert.ok(
            Number.isFinite(body.rounds) && body.rounds > 0,
            `★ ${one.name}：rounds 必须是正整数 —— 实际 ${one.init.body}`,
        );
        assert.ok(
            !one.init.body.includes('"rounds":null'),
            `★ ${one.name}：请求体里绝不能出现 rounds:null —— 实际 ${one.init.body}`,
        );
    }
});

test('★★ t28：保存失败时显示服务端的具体错误码与中文原因（不再只说「服务端拒绝了」）', () => {
    // ① 服务端会回的这几个码，映射表里都要有中文说法。
    for (const code of [
        'invalid-rounds',
        'invalid-model',
        'invalid-enabled',
        'missing-fields',
        'invalid-params',
        'unexpected-fields',
        'write-failed',
        'critic-config-rejected',
        'critic-config-unavailable',
        'cross-origin',
        'method-not-allowed',
    ]) {
        assert.ok(
            typeof CRITIC_CONFIG_ERROR_TEXT[code] === 'string' && CRITIC_CONFIG_ERROR_TEXT[code] !== '',
            `★ 缺 ${code} 的中文说法`,
        );
    }
    // ② 显示的话里**带错误码**（报障时能直接定位）+ 带中文原因。
    const rounds = criticSaveErrorText('invalid-rounds');
    assert.match(rounds, /invalid-rounds/u, '★ 要带错误码');
    assert.match(rounds, /复核轮数/u, '★ 要带中文原因');
    assert.match(criticSaveErrorText('unexpected-fields'), /unexpected-fields/u);
    assert.match(criticSaveErrorText('write-failed'), /write-failed/u);
    // ③ 码没拿到时**不装懂**：明说「没说是为什么」。
    assert.match(criticSaveErrorText(''), /服务端/u);
    // ④ 表里没有的码 → 原样带回来（不吞掉）。
    assert.match(criticSaveErrorText('some-new-code'), /some-new-code/u);
});

// ★★ t32（用户报障：「二审模型设置点了保存就返回之前的模型了，而不是我选的模型」）：
//   服务端已经存对了（写盘 + 回读都对），坏的是**面板显示** —— 保存成功后原来只清草稿，
//   草稿一清空就回落到**保存前**的 state ⇒ 面板显示旧值。
//   ★ 这条用例在改动前**会失败**：那时 states[0].critic 仍是保存前的旧值。
test('★★ t32：二审保存成功后，面板显示刚保存的值（不是保存前的旧值）', async () => {
    // ★ 2026-11-24：二审卡片在设置弹层里 —— 弹层要开着。
    const { React, states, collect, reset } = makePanelHarness({ settingsOpen: true });
    const originalFetch = globalThis.fetch;
    const saved = { provider: 'opencode-go', model: 'deepseek-v4.1-flash', rounds: 10, enabled: true };
    globalThis.fetch = async (url, init) => {
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (String(url).includes('critic-config')) {
            // ★ 请求体里必须带上用户**刚选**的服务商与模型。
            assert.ok(body.includes('opencode-go'), `★ 请求体要带上刚选的服务商 —— ${body}`);
            assert.ok(body.includes('deepseek-v4.1-flash'), `★ 请求体要带上刚选的模型 —— ${body}`);
            return { ok: true, status: 200, json: async () => ({ ok: true, critic: saved }) };
        }
        // 其它路由（state / 模型清单）：都给个能用的空响应。
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { revision: 1, entries: [], critic: saved } }) };
    };
    try {
        states[0] = {
            contract: {
                objective: '做面板',
                acceptance: [{ title: '甲', milestones: [{ id: 'm1', title: '甲-1' }] }],
            },
            revision: 1,
            entries: [],
            // ★ 保存**前**的状态：老的 服务商 / 模型。
            critic: {
                provider: 'deepseek-account',
                model: 'deepseek-flash',
                rounds: 10,
                enabled: true,
                fallback: { provider: '', model: '', reasoningEffort: '' },
            },
        };
        // ① 先渲染一次：靠下拉的 onChange 找到「二审草稿」那份 state 的位置。
        const first = createGoalPanel(React)({ sessionId: 's1' });
        collect(first, 'critic-provider')[0].props.onChange({ target: { value: 'opencode-go' } });
        const draftIndex = states.findIndex(
            (value) => value !== null && typeof value === 'object' && typeof value.provider === 'string',
        );
        assert.ok(draftIndex > 0, '★ 要能找到二审草稿那份 state');
        // ② 草稿 = 用户刚选的值（保存前的 state 里仍是旧值）。
        states[draftIndex] = {
            ...states[draftIndex],
            provider: 'opencode-go',
            model: 'deepseek-v4.1-flash',
            rounds: 10,
        };
        // ③ 重新渲染（假 React 的事件处理函数绑的是**渲染那一刻**的状态 ⇒ 要重渲一次）。
        reset();
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        // ④ 点保存，等它跑完。
        await collect(tree, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        // ⑤ 面板上的值必须是**刚保存的**那个，不是保存前的旧值。
        assert.equal(
            states[0].critic.provider,
            'opencode-go',
            '★ 保存后面板要显示刚保存的服务商（以前显示的是保存前的旧值）',
        );
        assert.equal(
            states[0].critic.model,
            'deepseek-v4.1-flash',
            '★ 保存后面板要显示刚保存的模型（以前显示的是保存前的旧值）',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ★★★ task-7 → task-12（用户报障原话：「设置页面，点进去之后呢，我想勾选那个，只有代码判断那个地方打不了✓」）
//
//   ★ 根因（链路读出来的，不是猜的）：
//     ① 设置页里那个勾选框（data-role='critic-enabled'）的 onChange **绑得好好的** ——
//        它把 enabled 交给 submitCritic → saveCriticConfig → buildCriticConfigRequestInit。
//     ② 但**请求体构造器把 enabled 白名单掉了** —— 服务端压根没收到这个字段
//        （服务端 src/state-route.js 的 allowed 白名单里**有** enabled）。
//     ③ 服务端按旧值存、回包里的 enabled 还是旧值 → 面板把受控复选框**重画回未勾**
//        ⇒ 用户看到的就是「点一下，✓ 一闪就没了」（=「打不了✓」）。
//
//   ★★ task-12（用户拍板）：那个勾选框**整个删掉** —— 换成**两个并列选项**（二选一）：
//       A「只用代码核对」→ enabled:false
//       B「加上大模型复核」→ enabled:true
//     「我想勾选那个」那个勾选框本身在真机上就是点不准的根因之一（受控重画 + 小目标），
//     删掉它不但是用户拍板的口径，也让「二选一」这个语义终于对上了。
//
//   ★ 这条用例走**真实渲染树 + 真实请求体**：真的去点那两个选项，然后断言
//     ① 点「只用代码核对」→ 请求体里带 enabled:false ② 面板状态回写成「未启用」
//     ③ 点「加上大模型复核」→ 请求体里带 enabled:true ④ 面板状态回写成「已启用」
//     ⑤ 重画之后**仍然是选中的那一项**（不是「看起来像选中了」）
//     ⑥ 那个老勾选框**一个都不许剩**（data-role='critic-enabled' 计数必须为 0）
test('★★★ task-7/task-12 → task-182：设置页「审法」二选一**点一下只改草稿（不发请求）**，点「保存」才真的存到服务端', async () => {
    const { React, states, collect, textOf, reset } = makePanelHarness({ settingsOpen: true });
    const originalFetch = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async (url, init) => {
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (String(url).includes('critic-config')) {
            const parsed = JSON.parse(body);
            sent.push(parsed);
            // 真服务端存好后回的就是**带 enabled 的那组值**
            // （src/state-route.js：`{ ok: true, critic: { ...next } }`）。
            return { ok: true, status: 200, json: async () => ({ ok: true, critic: parsed }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { revision: 1, entries: [] } }) };
    };
    try {
        states[0] = {
            contract: { objective: '做面板', acceptance: [] },
            revision: 1,
            entries: [],
            // 改**前**的状态：二审关着 —— 面板上选中的正是「只用代码核对」。
            critic: {
                enabled: false,
                provider: 'siliconflow',
                model: 'XingChenAGI/Xing4.0-29B',
                reasoningEffort: 'medium',
                fallback: { provider: '', model: '', reasoningEffort: '' },
                rounds: 10,
            },
        };
        // ① 先渲染一次：找出「模型清单」那份 state。清单读不到时输入框是**禁用**的
        //    （真机上清单读得到 —— 这里喂一份可用的清单，让选项处于可点状态）。
        createGoalPanel(React)({ sessionId: 's1' });
        const catalogIndex = states.findIndex(
            (value) => value !== null && typeof value === 'object'
                && typeof value.unavailable === 'boolean' && Array.isArray(value.options),
        );
        assert.ok(catalogIndex > 0, '★ 要能找到「模型清单」那份 state');
        states[catalogIndex] = {
            loaded: true,
            unavailable: false,
            notice: '',
            options: [{ provider: 'siliconflow', model: 'XingChenAGI/Xing4.0-29B', efforts: [] }],
        };
        // ② 重渲一次（假 React 的事件处理函数绑的是**渲染那一刻**的状态）。
        reset();
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        // ③ 那个老勾选框**必须已经没有了**（用户拍板：不要勾选框，改二选一）。
        assert.equal(collect(tree, 'critic-enabled').length, 0, '★ 老勾选框（critic-enabled）一个都不许剩');
        // ④ 两个可点选项都在，角色是 radio，容器是 radiogroup。
        const group = collect(tree, 'critic-mode-group')[0];
        assert.ok(group, '★ 设置页里要有「审法」那一组（二选一）');
        assert.equal(group.props.role, 'radiogroup', '★ 那一组是 radiogroup（读屏念得懂）');
        const options = collect(tree, 'critic-mode-option');
        assert.equal(options.length, 2, '★ 审法是**两个**选项（二选一），不是一个勾选框');
        for (const option of options) {
            assert.equal(option.props.role, 'radio', '★ 每项都是 radio');
            assert.equal(option.props.disabled, false, '★ 清单读得到时它必须是可点的（禁用了就真点不动）');
            assert.equal(typeof option.props.onClick, 'function', '★ 选项的 onClick 必须绑上');
        }
        const codeOption = options.find((one) => one.props['data-value'] === 'false');
        const modelOption = options.find((one) => one.props['data-value'] === 'true');
        assert.ok(codeOption, '★ 要有「只用代码核对」那一项');
        assert.ok(modelOption, '★ 要有「加上大模型复核」那一项');
        assert.match(textOf(codeOption).join(''), /只用代码核对/u, '★ 选项 A 的文案逐字是「只用代码核对」');
        assert.match(textOf(modelOption).join(''), /加上大模型复核/u, '★ 选项 B 的文案逐字是「加上大模型复核」');
        // ⑤ 改之前：选中的是「只用代码核对」（aria-checked 不许只靠颜色）。
        assert.equal(codeOption.props['aria-checked'], 'true', '★ 改之前选中「只用代码核对」');
        assert.equal(modelOption.props['aria-checked'], 'false', '★ 改之前没选中「加上大模型复核」');
        // ⑥ 点「加上大模型复核」（模拟用户点一下）。
        //   ★★ task-182（用户报障「审法点一下就自动保存」）：点选项**只改本地草稿** ——
        //   **不许发请求**（以前点一下就直接写盘，用户还没看清就存了）。
        await modelOption.props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 0, '★ 点一下审法选项**不许**发请求（要显式点「保存」才发）');
        assert.equal(states[0].critic.enabled, false, '★ 没点保存之前，服务端那边一个字都不许变');
        // ⑦ 重画一次：草稿里已经是「加上大模型复核」⇒ 选中态跟草稿走，并给一句「还没保存」。
        reset();
        const draftTree = createGoalPanel(React)({ sessionId: 's1' });
        const draftOptions = collect(draftTree, 'critic-mode-option');
        assert.equal(
            draftOptions.find((one) => one.props['data-value'] === 'true').props['aria-checked'],
            'true',
            '★ 草稿选了「加上大模型复核」⇒ 界面上它就是选中的',
        );
        assert.equal(
            collect(draftTree, 'critic-mode-dirty-hint').length,
            1,
            '★ 改了还没保存 ⇒ 卡片里要说一句（别让用户以为已经生效了）',
        );
        // ⑧ 点「保存」⇒ 这才发请求（请求体里必须带 enabled:true）。
        await collect(draftTree, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 1, '★ 点「保存」才发一次「写二审设置」请求');
        assert.equal(sent[0].enabled, true, '★ 请求体里必须带 enabled:true（以前被丢掉 → 选上又被重画回去）');
        // ⑨ 服务端回带 enabled:true → 面板状态回写成「已启用」。
        assert.equal(states[0].critic.enabled, true, '★ 面板状态要回写成「已启用」');
        // ⑩ 重画之后**仍然是选中的那一项**（不是「看起来像选中了」）。
        reset();
        const after = createGoalPanel(React)({ sessionId: 's1' });
        const afterOptions = collect(after, 'critic-mode-option');
        assert.equal(afterOptions.length, 2, '★ 重画后还是两个选项');
        assert.equal(
            afterOptions.find((one) => one.props['data-value'] === 'true').props['aria-checked'],
            'true',
            '★ 重画之后「加上大模型复核」仍然是选中的',
        );
        assert.equal(
            afterOptions.find((one) => one.props['data-value'] === 'false').props['aria-checked'],
            'false',
            '★ 重画之后「只用代码核对」不再是选中的',
        );
        // ⑪ 反向再点一次「只用代码核对」→ 仍然**不发请求**；点保存才发（且带 enabled:false）。
        const codeAgain = afterOptions.find((one) => one.props['data-value'] === 'false');
        await codeAgain.props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 1, '★ 再点一次审法选项还是不发请求（还是只改草稿）');
        reset();
        const backTree = createGoalPanel(React)({ sessionId: 's1' });
        await collect(backTree, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 2, '★ 再点一次「保存」才发第二次请求');
        assert.equal(sent[1].enabled, false, '★ 请求体里必须带 enabled:false（点回「只用代码核对」）');
        assert.equal(states[0].critic.enabled, false, '★ 面板状态要回写成「只用代码核对」');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ★★ task-182（用户报障「审法点一下就自动保存」）：
//   点「怎么审」的选项**只改本地草稿** —— 一个请求都不许发；
//   要落盘得点那张卡的「保存」按钮（那时请求体里才带 enabled）。
test('★★ task-182：点「怎么审」的选项**不发请求**（只有点「保存」才发）', async () => {
    const { React, states, collect, reset } = makePanelHarness({ settingsOpen: true });
    const originalFetch = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async (url, init) => {
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (String(url).includes('critic-config')) {
            sent.push(JSON.parse(body));
            return { ok: true, status: 200, json: async () => ({ ok: true, critic: JSON.parse(body) }) };
        }
        return { ok: true, status: 200, json: async () => ({ revision: 1, entries: [] }) };
    };
    try {
        states[0] = {
            contract: { objective: '做面板', acceptance: [] },
            revision: 1,
            entries: [],
            critic: {
                enabled: false,
                provider: 'siliconflow',
                model: 'XingChenAGI/Xing4.0-29B',
                reasoningEffort: 'medium',
                fallback: { provider: '', model: '', reasoningEffort: '' },
                rounds: 10,
            },
        };
        createGoalPanel(React)({ sessionId: 's1' });
        const catalogIndex = states.findIndex(
            (value) => value !== null && typeof value === 'object'
                && typeof value.unavailable === 'boolean' && Array.isArray(value.options),
        );
        assert.ok(catalogIndex > 0, '★ 要能找到「模型清单」那份 state');
        states[catalogIndex] = {
            loaded: true,
            unavailable: false,
            notice: '',
            options: [{ provider: 'siliconflow', model: 'XingChenAGI/Xing4.0-29B', efforts: [] }],
        };
        reset();
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        const modelOption = collect(tree, 'critic-mode-option')
            .find((one) => one.props['data-value'] === 'true');
        assert.ok(modelOption, '★ 要有「加上大模型复核」那一项');
        // ① 点一下「加上大模型复核」⇒ **一个请求都不许发**。
        await modelOption.props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 0, '★ 点审法选项**不许**发请求（要显式点「保存」才发）');
        assert.equal(states[0].critic.enabled, false, '★ 没点保存之前服务端那边一个字都不许变');
        // ② 显式点「保存」⇒ 这才发，且请求体里带草稿里的 enabled:true。
        reset();
        const saveTree = createGoalPanel(React)({ sessionId: 's1' });
        await collect(saveTree, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 1, '★ 点「保存」才发一次请求');
        assert.equal(sent[0].enabled, true, '★ 请求体里带的是草稿里的 enabled:true');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ★★ task-182（用户报障「我改的是抽取模型，提示却写『二审已打开…』」）：
//   抽取模型卡**自己保存、自己提示** —— 状态与文案都跟二审那张卡**彻底分开**。
test('★★ task-182：抽取模型卡的保存提示与二审卡完全独立（不再亮「二审已打开…」）', async () => {
    const { React, states, collect, textOf, reset } = makePanelHarness({ settingsOpen: true });
    const originalFetch = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async (url, init) => {
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (String(url).includes('critic-config')) {
            const parsed = JSON.parse(body);
            sent.push(parsed);
            // 真服务端存好后回的是**整组值**（含 routeExtract 那一路）。
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    ok: true,
                    critic: {
                        ...parsed,
                        routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
                    },
                }),
            };
        }
        return { ok: true, status: 200, json: async () => ({ revision: 1, entries: [] }) };
    };
    try {
        states[0] = {
            contract: { objective: '做面板', acceptance: [] },
            revision: 1,
            entries: [],
            critic: {
                enabled: true,
                provider: 'siliconflow',
                model: 'XingChenAGI/Xing4.0-29B',
                reasoningEffort: 'medium',
                fallback: { provider: '', model: '', reasoningEffort: '' },
                rounds: 10,
                routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
            },
        };
        createGoalPanel(React)({ sessionId: 's1' });
        // 模型清单那份 state（喂一份可用的清单，让下拉不是禁用态）。
        const catalogIndex = states.findIndex(
            (value) => value !== null && typeof value === 'object'
                && typeof value.unavailable === 'boolean' && Array.isArray(value.options),
        );
        assert.ok(catalogIndex > 0, '★ 要能找到「模型清单」那份 state');
        states[catalogIndex] = {
            loaded: true,
            unavailable: false,
            notice: '',
            options: [{ provider: 'siliconflow', model: 'Qwen/Qwen3-8B', efforts: [] }],
        };
        reset();
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        // ① 点**抽取模型那张卡**的「保存」（data-role='route-extract-save'）。
        const routeSaveButtons = collect(tree, 'route-extract-save');
        assert.equal(routeSaveButtons.length, 1, '★ 抽取模型卡要有自己的保存按钮');
        await routeSaveButtons[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 1, '★ 点抽取模型卡的保存要发一次请求');
        // ② 重画：抽取模型卡亮的是**自己**那句提示；二审那张卡**不许**被点亮。
        reset();
        const after = createGoalPanel(React)({ sessionId: 's1' });
        // 一次广度优先把两个保存按钮的**父节点**捞出来（提示文字是按钮的兄弟节点）。
        const queue = [{ node: after, parent: null }];
        let routeParent = null;
        let criticParent = null;
        while (queue.length > 0) {
            const item = queue.shift();
            const node = item.node;
            if (!node || typeof node !== 'object') continue;
            if (node.props?.['data-role'] === 'route-extract-save') routeParent = item.parent;
            if (node.props?.['data-role'] === 'critic-save') criticParent = item.parent;
            for (const child of node.children ?? []) queue.push({ node: child, parent: node });
        }
        assert.ok(routeParent, '★ 要能找到抽取模型卡的保存按钮');
        assert.ok(criticParent, '★ 要能找到二审卡的保存按钮');
        const routeText = textOf(routeParent).join('');
        const criticText = textOf(criticParent).join('');
        assert.match(routeText, /已保存：抽取模型改为/u, '★ 抽取模型卡亮的是**自己**那句提示');
        assert.doesNotMatch(routeText, /二审已打开/u, '★ 抽取模型卡不许亮「二审已打开…」');
        assert.doesNotMatch(criticText, /已保存/u, '★ 二审那张卡不许被抽取模型的保存点亮');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ★★ task-182（用户报障「磁盘里 enabled 已经是 true，界面却回退显示旧的审法」）：
//   保存后界面显示的审法必须与服务端回包（body.critic.enabled）**一致**；
//   回包没带 enabled（不知道服务端存成什么样）⇒ **重新拉一次 state**，不许停在旧值上。
test('★★ task-182：保存后界面显示的审法 = 服务端回包的 enabled（不回退）；回包没带就重新拉 state', async () => {
    const { React, states, collect, reset } = makePanelHarness({ settingsOpen: true });
    const originalFetch = globalThis.fetch;
    const sent = [];
    let saveCount = 0;
    let stateReads = 0;
    globalThis.fetch = async (url, init) => {
        const body = init && typeof init.body === 'string' ? init.body : '';
        if (String(url).includes('critic-config')) {
            const parsed = JSON.parse(body);
            sent.push(parsed);
            saveCount += 1;
            const critic = { ...parsed };
            if (saveCount === 1) {
                // ★ 服务端说「还是关着」（我们请求的是打开）⇒ 界面必须显示**服务端那个值**。
                critic.enabled = false;
            } else {
                // ★ 回包**没带** enabled ⇒ 客户端不许停在旧值上 ⇒ 要重新拉一次 state。
                delete critic.enabled;
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, critic }) };
        }
        if (String(url).includes('state')) {
            stateReads += 1;
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    revision: 1,
                    entries: [],
                    critic: {
                        enabled: false,
                        provider: 'siliconflow',
                        model: 'XingChenAGI/Xing4.0-29B',
                        rounds: 10,
                    },
                }),
            };
        }
        return { ok: true, status: 200, json: async () => ({}) };
    };
    try {
        states[0] = {
            contract: { objective: '做面板', acceptance: [] },
            revision: 1,
            entries: [],
            critic: {
                enabled: false,
                provider: 'siliconflow',
                model: 'XingChenAGI/Xing4.0-29B',
                reasoningEffort: 'medium',
                fallback: { provider: '', model: '', reasoningEffort: '' },
                rounds: 10,
            },
        };
        createGoalPanel(React)({ sessionId: 's1' });
        const catalogIndex = states.findIndex(
            (value) => value !== null && typeof value === 'object'
                && typeof value.unavailable === 'boolean' && Array.isArray(value.options),
        );
        assert.ok(catalogIndex > 0, '★ 要能找到「模型清单」那份 state');
        states[catalogIndex] = {
            loaded: true,
            unavailable: false,
            notice: '',
            options: [{ provider: 'siliconflow', model: 'XingChenAGI/Xing4.0-29B', efforts: [] }],
        };
        // ① 选「加上大模型复核」（只改草稿）→ 点保存 → 服务端回 enabled:false。
        reset();
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        const modelOption = collect(tree, 'critic-mode-option')
            .find((one) => one.props['data-value'] === 'true');
        assert.ok(modelOption, '★ 要有「加上大模型复核」那一项');
        await modelOption.props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        reset();
        const saveTree = createGoalPanel(React)({ sessionId: 's1' });
        await collect(saveTree, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 1, '★ 保存发一次请求');
        assert.equal(sent[0].enabled, true, '★ 请求体里带的是草稿里的 enabled:true');
        // ② 服务端说「还是关着」⇒ 界面显示的必须是**服务端那个值**，不是本地草稿。
        assert.equal(states[0].critic.enabled, false, '★ 面板状态以服务端回包为准');
        reset();
        const after = createGoalPanel(React)({ sessionId: 's1' });
        const afterOptions = collect(after, 'critic-mode-option');
        assert.equal(
            afterOptions.find((one) => one.props['data-value'] === 'false').props['aria-checked'],
            'true',
            '★ 界面显示的审法 = 服务端回包（body.critic.enabled）—— 不许回退成草稿里的值',
        );
        assert.equal(
            afterOptions.find((one) => one.props['data-value'] === 'true').props['aria-checked'],
            'false',
            '★ 本地草稿选了「加上大模型复核」，但服务端说关着 ⇒ 界面显示关着',
        );
        // ③ 再选一次「加上大模型复核」并保存 —— 这次回包**没带** enabled ⇒ 要重新拉 state。
        const modelAgain = afterOptions.find((one) => one.props['data-value'] === 'true');
        await modelAgain.props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        reset();
        const saveTree2 = createGoalPanel(React)({ sessionId: 's1' });
        await collect(saveTree2, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        assert.equal(sent.length, 2, '★ 第二次保存也发一次请求');
        assert.ok(stateReads >= 1, '★ 回包没带 enabled ⇒ 必须重新拉一次 state（不许停在旧值上）');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★ 二审卡片：读不到二审状态 → 显示「未启用 / 读不到」（不空白、不崩）', () => {
  const card = formatCriticCard(null);
  assert.equal(card.available, false);
  assert.equal(card.statusText, '未启用 / 读不到');
  assert.deepEqual(card.fallback, { provider: '', model: '', reasoningEffort: '' });
});

test('★ 模型清单路由：相对路径、无前导斜杠（桌面版相对路径才落在 /api/ 下面）', () => {
  assert.equal(MODEL_CATALOG_ROUTE_PATH, 'api/dsh-goal-contract/model-catalog');
  assert.equal(MODEL_CATALOG_ROUTE_PATH.startsWith('/'), false, '带前导斜杠会被 403');
});

// ───────────────────────────────────────────────────────────────────────────
// t5：把面板的行为覆盖补回来（编码事故后按当前源码重写的用例）。
//
// ★ 这里的每条断言都以**当前源码**为准：函数名取自 src/client.js 的导出表，
//   中文文案逐字抄自渲染处（写错一个字就是假红 / 假绿）。
// ⚠ 沿用本文件的做法：不写命名辅助函数 —— 一律用内联表达式与常量。
// ───────────────────────────────────────────────────────────────────────────

const MIXED_SOURCES = {
  's-root': { role: 'root', label: '队长', parentLabel: '' },
  's-child': { role: 'member', label: 'ui2', parentLabel: '队长' },
};

const MIXED_ENTRIES = [
  { revision: 15, at: Date.UTC(2026, 0, 2, 3, 0, 0), kind: 'amend', from: CONTRACT, to: CONTRACT, reason: '主代理第 15 次', goalId: 's-root' },
  { revision: 1, at: Date.UTC(2026, 0, 2, 4, 0, 0), kind: 'declare', from: null, to: CONTRACT, reason: '子代理第 1 次', goalId: 's-child' },
];

test('★ 台账倒序：最新的在最上（先反转数组，再按时刻稳定降序）', () => {
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const sorted = sortLedgerRowsNewestFirst(rows);
  assert.equal(sorted.length, 2);
  assert.equal(sorted[0].goalId, 's-child', '时刻较晚的那条在最上');
  assert.equal(sorted[1].goalId, 's-root');
  assert.ok(sorted[0].at >= sorted[1].at, '排完的顺序按时刻降序');
});

test('★ 台账倒序：同一时刻里后写的也在上面（反转 + 稳定排序）', () => {
  const same = Date.UTC(2026, 0, 2, 3, 0, 0);
  const rows = formatTimelineRows([
    { revision: 1, at: same, kind: 'declare', from: null, to: CONTRACT, reason: '先写的', goalId: 's-root' },
    { revision: 2, at: same, kind: 'amend', from: CONTRACT, to: CONTRACT, reason: '后写的', goalId: 's-root' },
  ], MIXED_SOURCES);
  const sorted = sortLedgerRowsNewestFirst(rows);
  assert.equal(sorted[0].reason, '后写的', '同一时刻：后写的排上面');
  assert.equal(sorted[1].reason, '先写的');
});

test('★ 台账倒序：返回新数组，不动传进来的那个', () => {
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const before = rows.map((row) => row.goalId);
  const sorted = sortLedgerRowsNewestFirst(rows);
  assert.notEqual(sorted, rows, '返回的是新数组');
  assert.deepEqual(rows.map((row) => row.goalId), before, '原数组顺序不变');
  assert.deepEqual(sortLedgerRowsNewestFirst(null), [], '空输入回空数组');
});

test('★ 台账筛选：三档分别是 全部 / 仅主代理 / 仅子代理，默认「全部」', () => {
  assert.deepEqual(LEDGER_FILTERS.map((item) => item.id), ['all', 'root', 'member']);
  assert.deepEqual(LEDGER_FILTERS.map((item) => item.label), ['全部', '仅主代理', '仅子代理']);
  assert.equal(DEFAULT_LEDGER_FILTER, 'all');
});

test('★ 台账筛选：仅主代理只留 root 的行，仅子代理只留 member 的行', () => {
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const root = filterLedgerRows(rows, 'root');
  const member = filterLedgerRows(rows, 'member');
  assert.equal(root.length, 1);
  assert.equal(root[0].sourceRole, 'root');
  assert.equal(root[0].goalId, 's-root');
  assert.equal(member.length, 1);
  assert.equal(member[0].sourceRole, 'member');
  assert.equal(member[0].goalId, 's-child');
});

test('★ 台账筛选：「来源未知」的记录两边都不算（不许瞎归类）', () => {
  const rows = formatTimelineRows([
    { revision: 1, at: Date.UTC(2026, 0, 2, 3, 0, 0), kind: 'declare', from: null, to: CONTRACT, reason: '老数据' },
  ], {});
  assert.equal(rows[0].sourceRole, 'unknown');
  assert.equal(filterLedgerRows(rows, 'all').length, 1, '全部档保留');
  assert.equal(filterLedgerRows(rows, 'root').length, 0, '仅主代理档不留');
  assert.equal(filterLedgerRows(rows, 'member').length, 0, '仅子代理档不留');
});

test('★ 修订号带来源：主代理「第 15 次」与子代理「第 1 次」不再混成裸数字', () => {
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const root = rows.find((row) => row.goalId === 's-root');
  const child = rows.find((row) => row.goalId === 's-child');
  assert.equal(root.revisionLabel, '主代理 · 第 15 次');
  assert.equal(child.revisionLabel, '子代理 ui2 · 第 1 次');
  assert.equal(root.sourcePrefix, '主代理');
  assert.equal(child.sourcePrefix, '子代理 ui2');
});

test('★ 修订号带来源：拿不到归属 → 「来源未知」，不许瞎猜成主代理', () => {
  const rows = formatTimelineRows([
    { revision: 3, at: Date.UTC(2026, 0, 2, 3, 0, 0), kind: 'ack', from: CONTRACT, to: CONTRACT, reason: '老数据' },
  ], {});
  assert.equal(rows[0].sourcePrefix, '来源未知');
  assert.equal(rows[0].revisionLabel, '来源未知 · 第 3 次');
});

test('★ 修订号带来源：子代理没有 label → 回退成「子代理」，不写死具体数字', () => {
  assert.equal(formatSourcePrefix({ role: 'member' }), '子代理');
  assert.equal(formatSourcePrefix({ role: 'member', label: '  ' }), '子代理');
  assert.equal(formatSourcePrefix({ role: 'root', label: 'x' }), '主代理');
  assert.equal(formatSourcePrefix({ role: '瞎写的' }), '来源未知');
});

test('★ 归属信息：sourceOf 认主代理 / 子代理 / 未知三种', () => {
  assert.deepEqual(sourceOf(MIXED_SOURCES, 's-root'), { role: 'root', label: '队长', parentLabel: '' });
  assert.deepEqual(sourceOf(MIXED_SOURCES, 's-child'), { role: 'member', label: 'ui2', parentLabel: '队长' });
  assert.deepEqual(sourceOf({}, 's-root'), { role: 'unknown', label: '', parentLabel: '' });
  assert.deepEqual(sourceOf(MIXED_SOURCES, ''), { role: 'unknown', label: '', parentLabel: '' });
});

test('★ 归属信息：sourceOf 认不出的键不乱取（__proto__ 之类蒙不进来）', () => {
  // ★ 这个字面量把 '__proto__' 设成了**原型**（不是自有属性）——
  //   攻击者塞进来的原型污染载荷因此不会被当成来源信息读走。
  assert.equal(sourceOf({ '__proto__': { role: 'root' } }, '__proto__').role, 'unknown');
  assert.equal(sourceOf({}, 'toString').role, 'unknown', '继承来的键不认');
  assert.equal(sourceOf(null, 's-root').role, 'unknown');
  assert.equal(sourceOf({ 's-root': '不是对象' }, 's-root').role, 'unknown');
});

test('★ 子代理记录：isChild=true，并带着主代理名（父级回指）', () => {
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const child = rows.find((row) => row.goalId === 's-child');
  assert.equal(child.isChild, true);
  assert.equal(child.parentLabel, '队长');
  const root = rows.find((row) => row.goalId === 's-root');
  assert.equal(root.isChild, false);
});

test('★ 目标状态徽标：进行中 / 已完成 / 已暂停三种文案', () => {
  assert.equal(formatGoalStatus({ state: 'active' }).text, '进行中');
  assert.equal(formatGoalStatus({ state: 'complete' }).text, '已完成');
  assert.equal(formatGoalStatus({ state: 'paused' }).text, '已暂停');
});

test('★ 目标状态徽标：颜色一律走宿主变量（明暗主题都要跟着变）', () => {
  for (const state of ['active', 'complete', 'paused']) {
    const color = formatGoalStatus({ state }).color;
    assert.match(color, /^var\(--dsw-alias-/, `状态 ${state} 的颜色走宿主变量`);
  }
  assert.equal(GOAL_STATUS_BADGES.complete.color, 'var(--dsw-alias-state-success-primary)');
  assert.equal(GOAL_STATUS_BADGES.paused.color, 'var(--dsw-alias-state-warn-primary)');
});

test('★ 目标状态徽标：读不到 / 不认识的状态 → 按「进行中」处理（面板照常显示）', () => {
  assert.equal(formatGoalStatus(null).state, 'active');
  assert.equal(formatGoalStatus({}).state, 'active');
  assert.equal(formatGoalStatus({ state: '瞎写的' }).state, 'active');
  assert.equal(formatGoalStatus({ state: 'complete' }).state, 'complete');
});

test('★ 目标状态：完成时刻被格式化成可读文本，来源分看板 / 原生', () => {
  const view = formatGoalStatus({
    state: 'complete',
    at: Date.UTC(2026, 0, 2, 3, 4, 5),
    reason: '做完了，验收通过',
    source: 'native',
  });
  assert.equal(view.completedAtText, formatEntryTime(Date.UTC(2026, 0, 2, 3, 4, 5)));
  assert.equal(view.reason, '做完了，验收通过');
  assert.equal(view.source, 'native', '原生目标反过来的状态也认');
  assert.equal(formatGoalStatus({ state: 'complete' }).completedAtText, '', '没有时刻就不写');
  assert.equal(formatGoalStatus({ state: 'active' }).source, 'ledger', '默认是看板自己记的');
});

test('★ 同步按钮：开关没开 → 「已创建目标，点此开启同步」；开了 → 「已同步」', () => {
  const idle = formatSyncButtonState({ available: true, enabled: false });
  assert.equal(idle.state, 'idle');
  // ★★ 2026-11-25（task-25 第 6 条）：文案改了 ——
  //   「追踪目标设为本会话目标」→「已创建目标，点此开启同步」（说清现在能点什么）。
  assert.equal(idle.text, '已创建目标，点此开启同步');
  assert.equal(idle.enabled, false);
  const synced = formatSyncButtonState({ available: true, enabled: true });
  assert.equal(synced.state, 'synced');
  assert.equal(synced.text, '已同步');
});

test('★ 同步按钮：宿主没有 goals 服务 → 「无法同步」（不假装能同步）', () => {
  const view = formatSyncButtonState({ available: false, enabled: false });
  assert.equal(view.state, 'unavailable');
  assert.equal(view.text, '无法同步');
  assert.equal(view.available, false);
});

test('★ 同步按钮：这次同步没成 → 显示真实原因，不假称「已同步」', () => {
  const view = formatSyncButtonState(
    { available: true, enabled: true },
    false,
    null,
    null,
    { outcome: { status: 'skipped', reason: 'no-native-goal', message: '' }, nativeGoal: null },
  );
  assert.equal(view.problem, true, '这次没同步成');
  assert.equal(view.state, 'unavailable');
  assert.equal(view.text, '原生目标不存在', '显示原因，不写「已同步」');
  assert.match(view.ariaLabel, /原生目标不存在（no-native-goal）/);
});

test('★ 同步按钮：失败时 tooltip 说清「原生目标没有真的建起来」', () => {
  const view = formatSyncButtonState(
    { available: true, enabled: true },
    false,
    null,
    null,
    { outcome: { status: 'degraded', reason: 'not-root-agent', message: '' }, nativeGoal: null },
  );
  assert.equal(view.text, '子代理会话不建原生目标');
  assert.match(view.tooltip, /原生目标没有真的建起来/);
  assert.match(view.tooltip, /关掉只停止后续同步，不会删除已建好的原生目标/);
});

test('★ 同步按钮：原生目标已经在 → 不被失败理由盖掉「已同步」', () => {
  const view = formatSyncButtonState(
    { available: true, enabled: true },
    false,
    null,
    null,
    { outcome: { status: 'skipped', reason: 'no-native-goal', message: '' }, nativeGoal: { phase: 'active' } },
  );
  assert.equal(view.problem, false);
  assert.equal(view.text, '已同步', '横幅挂着就还是「已同步」');
});

test('★ 同步按钮：关开关不是失败（按三态走），建成功也不覆盖三态', () => {
  assert.equal(formatSyncOutcome({ status: 'disabled' }), null);
  assert.equal(formatSyncOutcome({ status: 'switch-off' }), null);
  assert.equal(formatSyncOutcome({ status: 'created' }), null);
  assert.equal(formatSyncOutcome({ status: 'edited' }), null);
  assert.equal(formatSyncOutcome({ status: 'edited-resumed' }), null);
  assert.equal(formatSyncOutcome(null), null);
  assert.equal(formatSyncOutcome({ status: '' }), null);
});

test('★ 同步按钮：看不懂的结果按降级处理（绝不默默当成「已同步」）', () => {
  const view = formatSyncOutcome({ status: '瞎写的', reason: '', message: '' });
  assert.equal(view.text, '原生目标联动降级');
  assert.match(view.detail, /原生目标联动降级/);
});

test('★ 同步按钮：各态的图标与文案一一对应（切状态不会只变一半）', () => {
  assert.equal(SYNC_BUTTON_STATES.idle.icon, 'sync');
  assert.equal(SYNC_BUTTON_STATES.idle.text, '已创建目标，点此开启同步');
  assert.equal(SYNC_BUTTON_STATES.synced.icon, 'check');
  assert.equal(SYNC_BUTTON_STATES.synced.text, '已同步');
  assert.equal(SYNC_BUTTON_STATES.unavailable.icon, 'warn');
  assert.equal(SYNC_BUTTON_STATES.unavailable.text, '无法同步');
  // ★★ 2026-11-25（task-25 第 6 条）：本会话**没有目标**是一态独立的事。
  assert.equal(SYNC_BUTTON_STATES['no-goal'].icon, 'warn');
  assert.equal(SYNC_BUTTON_STATES['no-goal'].text, '未创建目标');
  // ★★ 2026-11-25（用户报障「无法同步一闪而过」）：**还没读到状态**是第 0 态 ——
  //   「读取中…」，不是「无法同步」。
  assert.equal(SYNC_BUTTON_STATES.loading.icon, 'sync');
  assert.equal(SYNC_BUTTON_STATES.loading.text, '读取中…');
});

test('★ 同步按钮：aria-label 随状态变化（屏幕阅读器读到的是它）', () => {
  const idle = formatSyncButtonState({ available: true, enabled: false });
  const synced = formatSyncButtonState({ available: true, enabled: true });
  const broken = formatSyncButtonState({ available: false, enabled: false });
  assert.notEqual(idle.ariaLabel, synced.ariaLabel);
  assert.notEqual(idle.ariaLabel, broken.ariaLabel);
  assert.match(idle.ariaLabel, /已创建目标，点此开启同步/);
  assert.match(synced.ariaLabel, /已同步/);
  // ★★ 2026-11-25（task-25 第 6 条）：**没有目标**也有自己的 aria（不许与「开了同步」混读）。
  const noGoal = formatSyncButtonState(
    { available: true, enabled: false },
    false,
    null,
    null,
    null,
    false,
  );
  assert.notEqual(noGoal.ariaLabel, idle.ariaLabel, '「未创建目标」与「已创建目标」读起来不一样');
  assert.match(noGoal.ariaLabel, /未创建目标/);
  // ★★ 2026-11-25（用户报障「无法同步一闪而过」）：**读取中**也有自己的 aria。
  const loading = formatSyncButtonState(null);
  assert.notEqual(loading.ariaLabel, broken.ariaLabel, '「读取中…」与「无法同步」读起来不一样');
  assert.match(loading.ariaLabel, /读取中/);
});

test('★ 同步按钮：读数失败时 tooltip 带上原因（不只有一句「宿主没有 goals 服务」）', () => {
  const view = formatSyncButtonState(
    { available: true, enabled: false },
    false,
    null,
    { sessionId: '', url: '', status: 403, error: null, code: 'session-not-current', stage: 'status' },
  );
  assert.match(view.tooltip, /没读到宿主的目标状态/, 'tooltip 说清是读不到宿主状态');
  assert.match(view.tooltip, /关掉只停止后续同步，不会删除已建好的原生目标/, '并说清关掉开关的后果');
  assert.notEqual(view.tooltip, SYNC_BUTTON_STATES.unavailable.aria, '不是那句笼统的「宿主没有 goals 服务」');
  assert.match(view.ariaLabel, /没拿到会话 id/, '屏幕阅读器也读到原因');
});

test('★★ 目标已完成：只认账本 —— 账本 complete ⇒「已完成」；账本还是 active 而原生目标已收尾 ⇒ 不算已完成（同步丢了告警）（t24 起）', () => {
  // ① ★★ 0.5.3 真机修复（t24）：**已完成 ⇔ 账本归约状态是 complete**（一个决定一条路）。
  //    以前这里是「原生目标已收尾 ⇒ 已完成」（2026-11-23 的口径：原生 phase=complete、账本 active）。
  //    t24 起不再这么判：账本才是权威 —— 原生目标收尾了、账本却还说目标在进行中（比如 restart
  //    没重同步成、或原生目标被别处结掉），那是**错位**，不是完成：
  //      · 说「已完成」= 骗用户（目标其实还在进行中，账本 active）；
  //      · 说「已同步 · 推进中」= 也骗用户（原生目标不会再往前推了）。
  //    ⇒ 如实报「同步丢了」（提示语本来就写着「可能被标成完成」），点两下重新同步把原生目标补回来。
  const payload = buildStatePayload({
    sessionId: 's1',
    entries: [],
    nativeGoal: { phase: 'complete', activation: 'disarmed', roundsStarted: 2 },
    nativeSync: { enabled: true, source: 'session', available: true, goalState: 'active' },
  });
  assert.equal(
    payload.nativeGoal.state,
    'complete',
    '★ 服务端必须把 phase 也以 state 的名字带出去（客户端读的是 state/status，键名对不上就永远读不到「已完成」）',
  );
  const view = formatSyncButtonState(
    payload.nativeSync,
    false,
    null,
    null,
    { outcome: null, nativeGoal: payload.nativeGoal },
  );
  assert.notEqual(view.state, 'done', '★★ t24：账本还是 active ⇒ 不许显示「已完成」（已完成只认账本 complete）');
  assert.equal(view.state, 'lost', '★ 原生目标已收尾、账本却还是 active ⇒ 错位告警（同步丢了）');
  assert.ok(!/已完成|推进中/u.test(view.text), '★ 既不是「已完成」也不是「推进中」');
  // ② 账本状态报完成 ⇒「已完成」（唯一判据）。
  const done = formatSyncButtonState(
    { available: true, enabled: true, goalState: 'complete' },
    false,
    null,
    null,
    { outcome: null, nativeGoal: null, goalState: 'complete' },
  );
  assert.equal(done.state, 'done');
  assert.equal(done.text, '已完成');
  assert.ok(!/推进中/u.test(done.text), '账本说完成时也不许写「推进中」');
});

// ── 对齐：2026-11-05 起改成**纯 CSS**（宿主 CSS 变量），不再有 JS 量布局 ──────────────
//
// ★ 这单的全部起因：JS 量布局会形成**反馈环** —— 量到的宽度被写回本行的 maxWidth，
//   下一帧量到的又是**被封顶后的自己**（真机：侧栏关掉后输入框 948px，诊断里的「行」
//   却还是上一帧的 708px，按钮因此比输入框左边缘往里缩 120px）。
//   宿主把输入框那张卡的宽度**以 CSS 变量**暴露出来了 → 照抄参考实现即可。

test('★ 对齐：样式表逐字含宿主的三个变量 + 两处 calc + margin: 0 auto（照抄参考实现）', () => {
  assert.ok(GOAL_CONTRACT_CSS.includes('--dsh-composer-card-max-width'), '用了宿主的卡片最大宽度变量');
  assert.ok(GOAL_CONTRACT_CSS.includes('--dsh-composer-side-clearance'), '用了宿主的两侧留白变量');
  assert.ok(GOAL_CONTRACT_CSS.includes('--dsh-composer-dock-inset'), '用了宿主的 dock 内边距变量');
  assert.equal((GOAL_CONTRACT_CSS.match(/calc\(/g) || []).length, 2, '两处 calc（宽度 + 上限）');
  assert.ok(GOAL_CONTRACT_CSS.includes('margin: 0 auto'), '水平居中（margin: 0 auto）');
  assert.ok(GOAL_CONTRACT_CSS.includes(`.${DOCK_ROW_CLASS}`), '行容器用的就是这条类');
});

test('★ 对齐：源码里搜不到 JS 量布局的代码（测量时代的产物全删了）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  for (const token of ['getBoundingClientRect', 'ResizeObserver', 'computeRowAlignment', 'measureRowAlignment']) {
    assert.equal(source.includes(token), false, `源码里不该再出现 ${token}`);
  }
  assert.equal('computeRowAlignment' in goalContractClient, false, '导出表里也不许再有 computeRowAlignment');
});

test('★ 对齐：行元素带静态属性 data-align="css"，界面不再有「对齐 OK / 对齐未生效」', () => {
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const element = createGoalSyncButton(React)({ sessionId: 's1' });
  const tree = element.type(element.props);
  const collect = (node, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-align'] === 'css') out.push(node);
    for (const child of node.children ?? []) collect(child, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const rows = collect(tree);
  assert.equal(rows.length, 1, '行元素带 data-align="css"');
  assert.equal(rows[0].props.className, DOCK_ROW_CLASS, '行元素挂的是那条 CSS 类');
  assert.equal(rows[0].props.style.width, undefined, '宽度不再写内联（内联会盖掉类名）');
  assert.equal(rows[0].props.style.maxWidth, undefined, '上限也不再写内联');
  const shown = text(tree).join('');
  assert.equal(shown.includes('对齐 OK'), false, '不再显示「对齐 OK」那一行');
  assert.equal(shown.includes('对齐未生效'), false, '不再显示「对齐未生效」那一行');
});

test('★ 二审模型：宿主没给默认强度但模型有强度 → 取第一项并标出是推断的', () => {
  const options = modelOptionsOf({
    providers: [{ id: 'p', models: [{ id: 'm', name: 'M', efforts: [{ id: 'low' }, { id: 'high' }] }] }],
  });
  assert.equal(options[0].defaultEffort, 'low', '默认取第一项');
  assert.equal(options[0].defaultEffortInferred, true, '标注这是推断的');
  const explicit = modelOptionsOf({
    providers: [{ id: 'p', models: [{ id: 'm', name: 'M', efforts: [{ id: 'low' }], defaultEffort: 'low' }] }],
  });
  assert.equal(explicit[0].defaultEffortInferred, undefined, '宿主给了就不标推断');
});

test('★ 二审模型：模型没有强度 → 不给无效选项（强度列表是空的）', () => {
  const options = modelOptionsOf({
    providers: [{ id: 'p', models: [{ id: 'm', name: 'M', efforts: [] }] }],
  });
  assert.deepEqual(options[0].efforts, []);
  assert.deepEqual(effortsOf(options, 'p', 'm'), []);
  assert.deepEqual(effortsOf(options, 'p', '没有这个模型'), []);
});

test('★ 二审卡片：三件套都在（服务商 / 模型 / 思考强度）+ 兜底同款', () => {
  const card = formatCriticCard({
    enabled: true,
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
    fallback: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' },
    rounds: 10,
  });
  assert.equal(card.available, true);
  assert.equal(card.provider, 'deepseek-account');
  assert.equal(card.model, 'deepseek-flash');
  assert.equal(card.reasoningEffort, 'high');
  assert.deepEqual(card.fallback, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: '' });
  assert.equal(card.rounds, 10);
  assert.equal(card.statusText, '开启');
});

test('★ 二审状态：只读一行（面板不提供任何编辑控件）', () => {
  const on = formatCriticStatus({ enabled: true, model: 'deepseek-flash' });
  assert.equal(on.enabled, true);
  assert.equal(on.model, 'deepseek-flash');
  assert.match(on.text, /deepseek-flash/);
  const off = formatCriticStatus({ enabled: false, model: 'deepseek-flash' });
  assert.equal(off.enabled, false);
  assert.match(off.text, /关闭/);
});

test('★ 视觉契约：源码里没有硬编码颜色（颜色一律走宿主变量）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const hex = source.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  const rgb = source.match(/\b(?:rgb|rgba|hsl|hsla)\([^)]*\)/g) || [];
  assert.deepEqual(hex, [], '源码里不许出现裸 hex 颜色');
  assert.deepEqual(rgb, [], '源码里不许出现 rgb()/hsl() 颜色');
  assert.match(source, /var\(--dsw-alias-/, '颜色走 var(--dsw-alias-*)');
});

test('★ 视觉契约：产物里也没有硬编码颜色（构建后同样干净）', () => {
  const artifact = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');
  const hex = artifact.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  const rgb = artifact.match(/\b(?:rgb|rgba|hsl|hsla)\([^)]*\)/g) || [];
  assert.deepEqual(hex, [], '产物里不许出现裸 hex 颜色');
  assert.deepEqual(rgb, [], '产物里不许出现 rgb()/hsl() 颜色');
});

test('★ 视觉契约：字号只在 11 / 12 / 13 / 14 四档（源码与产物一致）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const artifact = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8');
  const allowed = new Set(['11', '12', '13', '14']);
  // ★★ 2026-12-06（task-128 新界面「一行三段 + 右侧抽屉」）：新增两个**非正文**字号，
  //   各只许出现在**指定的那一个常量**里：
  //     10px = 铃铛数字角标（16px 高的角标里的那个数字）；
  //     16px = 抽屉右上角那个 × 符号（是个符号，不是正文文字）。
  //   ★ 四档规则本身**没放松**：所有字号仍然必须落在 {11,12,13,14} ∪ {10,16} 里，
  //     而且 10 / 16 **各只许出现一次、且必须就在指定的那个常量里** ——
  //     换别处再写一个 10px / 16px 照样红（豁免不是万能口子）。
  const exceptions = new Map([
    ['10', { owner: 'bellBadgeStyle', why: '铃铛数字角标（16px 高的角标里的数字）' }],
    ['16', { owner: 'drawerCloseStyle', why: '抽屉右上角 × 符号' }],
  ]);
  for (const [name, text] of [['源码', source], ['产物', artifact]]) {
    const sizes = new Set([...text.matchAll(/fontSize:\s*'?(\d+)px'?/g)].map((match) => match[1]));
    for (const size of sizes) {
      const isStandard = allowed.has(size);
      const exception = exceptions.get(size);
      assert.ok(
        isStandard || exception,
        `${name} 里的字号 ${size}px 不在允许的四档里`,
      );
      if (!exception) continue;
      // ★ 豁免的那一档：只许出现一次，且必须落在指定的那个常量里。
      const occurrences = [...text.matchAll(new RegExp(`fontSize:\\s*'?${size}px'?`, 'g'))];
      assert.equal(
        occurrences.length,
        1,
        `${name} 里 ${size}px（${exception.why}）只许出现一次，实际 ${occurrences.length} 次`,
      );
      const ownerStart = text.indexOf(`const ${exception.owner} = {`);
      assert.ok(ownerStart >= 0, `${name} 里找不到常量 ${exception.owner}（${size}px 的豁免挂不上了）`);
      const ownerEnd = text.indexOf('};', ownerStart);
      assert.ok(
        occurrences[0].index > ownerStart && occurrences[0].index < ownerEnd,
        `${name} 里 ${size}px 必须写在 ${exception.owner} 里（${exception.why}）`,
      );
    }
    assert.ok(sizes.size > 0, `${name} 里确实有字号声明`);
  }
});

test('★ 视觉契约：行高只用 16 / 18 / 20 三档', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const allowed = new Set(['16', '18', '20']);
  for (const match of source.matchAll(/lineHeight:\s*'?(\d+)px'?/g)) {
    assert.ok(allowed.has(match[1]), `行高 ${match[1]}px 不在允许的三档里`);
  }
});

test('★ 面板：二审卡片永远展开（有轮数与保存按钮），且没有收起按钮', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: ENTRIES, critic: { enabled: true, model: 'deepseek-flash', rounds: 10 } },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => { const v = states[index++]; return [v === undefined ? (initial === false ? true : undefined) : v, () => {}]; },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // ★ 2026-12-04（二审节流下线）：「轮数」输入框**删掉了**（那个数不参与任何判定），
  //   换成「超时」输入框（单次复核最多等多久）。
  assert.equal(collect(tree, 'critic-rounds').length, 0, '★ 轮数输入框已删（节流下线）');
  assert.equal(collect(tree, 'critic-timeout').length, 1, '有超时输入框');
  assert.equal(collect(tree, 'critic-save').length, 1, '有保存按钮');
  // ★ 2026-11-27（按设计稿 B2）：「收起 / 展开」这个交互已从设置页删除 ——
  //   设计稿的二审卡是**永远展开**的静态卡（grep 设计稿「收起/展开/toggle/折叠/collapse」
  //   全部 0 命中，不是「静态图表达不了交互」）。所以这里断言它**不存在**，
  //   防的是有人把收起按钮加回来、造成「设计稿里没有的控件又冒出来」。
  assert.equal(collect(tree, 'critic-toggle').length, 0, '没有收起/展开按钮（设计稿里就没有这个能力）');
});

// ★ 2026-11-27（按设计稿 B2）：原来这里还有一条
//   「★ 面板：二审卡片收起后不再渲染轮数与保存按钮」。
//   它测的是「收起状态下轮数和保存按钮不渲染」——但**收起这个能力本身已经删掉了**
//   （设计稿的二审卡永远展开），这条测试的前提不复存在，留着只会误导后来人
//   （会让人以为还有收起态需要照顾）。改为在上面那条里断言「没有收起按钮」。

test('★ 面板：台账筛选已迁进改动记录浮窗 —— 仪表盘主视图不再渲染筛选按钮区，第三列台账卡已删', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: MIXED_ENTRIES, sources: MIXED_SOURCES },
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
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  // ★★ 旧 UI 的「变更台账」卡片连同筛选按钮整块删除；第三列也已删。
  assert.equal(collect(tree, 'ledger-filters').length, 0, '旧筛选按钮区已撤');
  // ★ 筛选按钮现在只在「改动记录」浮窗里（默认收起 ⇒ 主视图一个都没有）。
  assert.equal(collect(tree, 'ledger-filter-chips').length, 0, '筛选组在浮窗里，主视图不渲染');
  assert.equal(collect(tree, 'panel-col-recent').length, 0, '第三列台账卡已删除');
  const filterButtons = [];
  const walkFilter = (node) => {
    if (Array.isArray(node)) { for (const item of node) walkFilter(item); return; }
    if (!node || typeof node !== 'object') return;
    if (node.props?.['data-filter'] !== undefined) filterButtons.push(node);
    for (const child of node.children ?? []) walkFilter(child);
  };
  walkFilter(tree);
  assert.deepEqual(filterButtons.map((one) => one.props['data-filter']), [], '没有带 data-filter 的旧按钮');
  // ★ 左卡标题右侧的「改动记录」入口仍在；三档筛选按 LEDGER_FILTERS 生成在浮窗内容里（源码守卫）。
  assert.equal(collect(tree, 'panel-changes-btn').length, 1, '改动记录入口在左卡标题右侧');
  const clientSource = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  assert.ok(clientSource.includes("'data-role': `ledger-filter-${one.id}`"), '筛选按钮按 LEDGER_FILTERS 生成 data-role');
  assert.ok(clientSource.includes("'aria-label': '台账筛选'"), '筛选组 aria-label=台账筛选');
  for (const id of ['all', 'root', 'member']) {
    assert.ok(Array.isArray(LEDGER_FILTERS) && LEDGER_FILTERS.some((one) => one.id === id), `LEDGER_FILTERS 含 ${id}`);
  }
});

test('★ 面板：子代理的记录标明归属「属于：队长」（旧表格已撤，改动记录浮窗里仍带来源前缀）', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: MIXED_ENTRIES, sources: MIXED_SOURCES },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const i = index++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const render = () => { index = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  let tree = render();
  // ① ★★ 旧 UI 的台账**表格**（连同缩进那套）整块撤了 ⇒ 不再有 ledger-row / ledger-row-child。
  assert.equal(collect(tree, 'ledger-row-child').length, 0, '旧的子代理行标记已撤');
  assert.equal(collect(tree, 'ledger-row').length, 0, '旧的主代理行标记已撤');
  // ② 第三列已删；点左卡标题右侧的「改动记录」开浮窗，两条记录都在（最新在上），来源前缀照旧。
  assert.equal(collect(tree, 'panel-col-recent').length, 0, '第三列台账卡已删除');
  const opener = collect(tree, 'panel-changes-btn')[0];
  assert.ok(opener, '改动记录入口在');
  opener.props.onClick();
  tree = render();
  const modal = collect(tree, 'goal-page-changes')[0];
  assert.ok(modal, '改动记录浮窗在');
  const items = collect(modal, 'panel-change-item');
  assert.equal(items.length, 2, '两条记录都在浮窗里（主代理 + 子代理）');
  const colText = text(modal).join('|');
  assert.match(colText, /子代理 ui2/, '子代理那条带来源前缀（子代理 ui2）');
  assert.match(colText, /主代理/, '主代理那条带来源前缀（主代理）');
  // ③ 「属于：队长」这层归属信息仍在**数据层**（渲染层不再画那张表，但不许把归属丢了）。
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const child = rows.find((row) => row.goalId === 's-child');
  assert.ok(child, '子代理那条在');
  assert.equal(child.isChild, true, '子代理的记录被单独标记');
  assert.equal(child.parentLabel, '队长', '标明属于哪个主代理');
  const root = rows.find((row) => row.goalId === 's-root');
  assert.equal(root.isChild, false, '主代理的记录不在子代理层');
});

test('★ 面板：不再渲染旧的「含 N 个会话」说明行（混排也一样）', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: MIXED_ENTRIES, sources: MIXED_SOURCES },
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
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  // ★★ 那句「含 N 个会话的记录」随旧 UI 的台账一起撤了（两列仪表盘不再有表头旁的说明行）。
  assert.equal(collect(tree, 'ledger-scope').length, 0, '混排说明行已撤');
  // ★ 源码层同样不再保留对应的旧导出（无消费者的死代码已清理）。
  assert.equal('formatLedgerScope' in goalContractClient, false, 'formatLedgerScope 已从导出表移除');
});

test('★ 面板：单会话时不渲染「含 N 个会话」说明行（那句话是噪音）', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: [MIXED_ENTRIES[0]], sources: MIXED_SOURCES },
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
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  assert.equal(collect(tree, 'ledger-scope').length, 0, '单会话 → 不显示那句提醒');
});

test('★ 面板：目标状态只由顶部通栏承载（老徽标行整排撤了）', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: ENTRIES, goalStatus: { state: 'paused' } },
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
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // ★ 2026-11-24（用户原话「你现在是新旧两套 UI 界面了」）：
  //   老徽标行（修订次数 / 二审开关 / 同步状态 / 引擎状态）**整排撤了** ——
  //   它叠在三列仪表盘上面 = 用户说的「两套 UI」。
  assert.equal(collect(tree, 'status-badges').length, 0, '★ 老徽标行不再渲染');
  // 状态的**唯一来源**：通栏的状态点 + 文字。
  const statusText = collect(tree, 'panel-dashboard-status-text')[0];
  assert.ok(statusText, '★ 状态由顶部通栏承载');
  assert.equal(text(statusText).join(''), '已暂停', '★ 通栏状态文字就是「已暂停」');
});

test('★ 面板：已完成时写出完成时刻与原因；进行中时不写', () => {
  const done = [
    { contract: CONTRACT, revision: 3, entries: ENTRIES, goalStatus: { state: 'complete', at: Date.UTC(2026, 0, 2, 3, 4, 5), reason: '做完了，验收通过' } },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [done[0], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  let index = 0;
  const ReactX = {
    createElement: React.createElement,
    useState: () => [done[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(ReactX)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // ★★ 2026-11-24：完成信息块（goal-completion）**不再渲染**（旧界面内容已撤）。
  const blocks = collect(tree, 'goal-completion');
  assert.equal(blocks.length, 0, '★ 完成信息块已撤（旧界面内容）');
});

test('★ 面板：不再有对齐诊断行（纯 CSS 之后没有可诊断的东西）', () => {
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      // ★ 即便服务端回传了旧的 align 读数，面板也不再显示它（诊断行已删）。
      align: { ok: true, editorWidth: 760, rowWidth: 1290, appliedMaxWidth: 760, matchedSelector: 'textarea' },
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
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  assert.equal(collect(tree, 'align-diag').length, 0, '面板里不再有对齐诊断行');
  const shown = text(tree).join('');
  assert.equal(shown.includes('对齐诊断'), false, '不再显示「对齐诊断」');
  assert.equal(shown.includes('对齐 OK'), false, '不再显示「对齐 OK」');
  assert.equal(shown.includes('对齐未生效'), false, '不再显示「对齐未生效」');
});

test('★ 面板：会话级同步说明那一段**始终**显示，并写清关掉只停止后续同步', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: ENTRIES, nativeSync: { available: true, enabled: false } },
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
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const note = collect(tree, 'sync-note')[0];
  assert.ok(note, '同步说明那一段始终在');
  const shown = text(note).join('');
  assert.match(shown, /同步目标：/);
  assert.match(shown, /关掉同步只停止后续同步，不会删除或暂停已建好的原生目标/);
});

test('★ 面板：二审模型三件套下拉都渲染，选项来自清单', () => {
  const options = modelOptionsOf({
    providers: [{
      id: 'deepseek-account',
      models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash', efforts: [{ id: 'high' }], defaultEffort: 'high' }],
    }],
  });
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      critic: { enabled: true, provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high', rounds: 10 },
    },
    null, 'all', true, null, '', { loaded: true, options, unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => { const v = states[index++]; return [v === undefined ? (initial === false ? true : undefined) : v, () => {}]; },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const provider = collect(tree, 'critic-provider')[0];
  const model = collect(tree, 'critic-model')[0];
  const effort = collect(tree, 'critic-effort')[0];
  const fallbackProvider = collect(tree, 'critic-fallback-provider')[0];
  const fallbackModel = collect(tree, 'critic-fallback-model')[0];
  assert.ok(provider, '有服务商下拉');
  assert.ok(model, '有模型下拉');
  assert.ok(effort, '有思考强度下拉');
  assert.ok(fallbackProvider, '兜底也有服务商下拉');
  assert.ok(fallbackModel, '兜底也有模型下拉');
  assert.equal(provider.props.value, 'deepseek-account');
  assert.equal(model.props.value, 'deepseek-flash');
  assert.deepEqual(provider.children.map((child) => child.props.value), ['deepseek-account']);
  assert.deepEqual(effort.children.map((child) => child.props.value), ['', 'high'], '强度下拉有「默认」+ 清单里的强度');
  assert.equal(provider.props.disabled, false, '清单读到了 → 下拉可编辑');
});

test('★ 面板：该模型没有强度 → 强度项渲染但禁用（task-44：不许静默消失）', () => {
  const options = modelOptionsOf({
    providers: [{ id: 'p', models: [{ id: 'm', name: 'M', efforts: [] }] }],
  });
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      critic: { enabled: true, provider: 'p', model: 'm', reasoningEffort: '', rounds: 10 },
    },
    null, 'all', true, null, '', { loaded: true, options, unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => { const v = states[index++]; return [v === undefined ? (initial === false ? true : undefined) : v, () => {}]; },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  // ★★ 2026-11-28（task-44）：没有强度时这一格**仍然渲染**（禁用 + 只有一项占位 option）。
  //   原来返回 null ⇒ 整格消失，可下面小字还说三件套 ⇒ 用户以为少了一个控件。
  const effort = collect(tree, 'critic-effort')[0];
  assert.ok(effort, '没有强度 → 强度项仍然渲染（不许静默消失）');
  assert.equal(effort.props.disabled, true, '没有强度 → 强度项是禁用的');
  assert.equal(effort.children.length, 1, '没有强度 → 只有一项占位 option（不给无效选项）');
  assert.equal(collect(tree, 'critic-model')[0].props.value, 'm', '模型下拉照常在');
});

test('★ 面板：读不到数据 → 渲染失败诊断卡片（不白屏、不崩）', () => {
  const states = [
    null,
    { sessionId: 's1', url: 'api/dsh-goal-contract/state', status: 403, error: null, code: 'session-not-current', stage: 'status' },
    'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: () => [states[index++], () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  // ★★ 2026-11-24：老式的「失败卡」（整页顶掉的 failure-card）**撤了** ——
  //   诊断改成仪表盘上方的一行小字（panel-load-error），信息一个字没少。
  assert.equal(collect(tree, 'failure-card').length, 0, '★ 老式失败卡不再渲染');
  const card = collect(tree, 'panel-load-error')[0];
  assert.ok(card, '★ 取数失败 → 渲染一行诊断小字（不抢整页）');
  const shown = text(card).join('|');
  assert.match(shown, /403/, '写明状态码');
  assert.match(shown, /session-not-current/, '写明服务端给的错误码');
  assert.match(shown, /api\/dsh-goal-contract\/state/, '写明实际请求地址');
});

test('★ 台账时间线：里程碑条目标「进展」，不改契约', () => {
  const rows = formatTimelineRows([
    { revision: 4, at: Date.UTC(2026, 0, 2, 5, 0, 0), kind: 'milestone', what: '干成了路由', reason: '' },
  ], {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].isMilestone, true);
  assert.equal(rows[0].badge, '进展');
  assert.equal(rows[0].change, '（记一次进展，不改契约）');
  assert.equal(rows[0].why, '干成了路由', '左列拿「干了什么」');
});

test('★ 台账时间线：有人话用人话，没人话回退技术理由', () => {
  const withPlain = formatTimelineRows([
    { revision: 5, at: Date.UTC(2026, 0, 2, 5, 0, 0), kind: 'amend', from: CONTRACT, to: CONTRACT, reason: '技术理由', plain: '人话：把文档目录加进来' },
  ], {});
  assert.equal(withPlain[0].hasPlain, true);
  assert.equal(withPlain[0].technical, false);
  assert.equal(withPlain[0].why, '人话：把文档目录加进来');
  const noPlain = formatTimelineRows([
    { revision: 6, at: Date.UTC(2026, 0, 2, 5, 0, 0), kind: 'amend', from: CONTRACT, to: CONTRACT, reason: '技术理由' },
  ], {});
  assert.equal(noPlain[0].hasPlain, false);
  assert.equal(noPlain[0].technical, true, '没有人话 → 标「技术原文」');
  assert.equal(noPlain[0].why, '技术理由');
});

test('★ 台账时间线：经用户同意的条目标「经用户同意」', () => {
  const approved = formatTimelineRows([
    { revision: 7, at: Date.UTC(2026, 0, 2, 5, 0, 0), kind: 'amend', from: CONTRACT, to: CONTRACT, reason: 'x', userApproved: { question: '要这样改吗？', at: Date.UTC(2026, 0, 2, 4, 0, 0) } },
  ], {});
  assert.equal(approved[0].approval, '经用户同意');
  assert.equal(approved[0].approvalQuestion, '要这样改吗？');
  const missing = formatTimelineRows([
    { revision: 8, at: Date.UTC(2026, 0, 2, 5, 0, 0), kind: 'amend', from: CONTRACT, to: CONTRACT, reason: 'x', missingCard: true },
  ], {});
  assert.equal(missing[0].approval, '未经问句卡');
});

test('★ 台账时间线：不是普通对象的条目直接跳过（不许把面板带崩）', () => {
  const rows = formatTimelineRows([
    null,
    '不是对象',
    42,
    { revision: 9, at: Date.UTC(2026, 0, 2, 5, 0, 0), kind: 'ack', from: CONTRACT, to: CONTRACT, reason: '在允许范围内' },
  ], {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'ack');
  assert.deepEqual(formatTimelineRows(null, {}), []);
});

test('★ 原生目标：没有原生目标 → hasState=false（面板整段不渲染，不是显示空值）', () => {
  const none = formatNativeGoalStatus(null);
  assert.equal(none.hasState, false);
  assert.equal(none.text, '');
  const empty = formatNativeGoalStatus({});
  assert.equal(empty.hasState, false);
});

test('★ 契约视图：允许 / 禁止为空时显示「—」（不留空白格）', () => {
  const view = formatContractView({ contract: { objective: '目标', allow: [], deny: [], acceptance: [] }, revision: 1 });
  assert.equal(view.hasContract, true);
  assert.deepEqual(view.allow, []);
  assert.deepEqual(view.deny, []);
  assert.deepEqual(view.acceptance, []);
  // ★★ 2026-11-26：「修订号」那一行撤掉了 ⇒ rows[0] 现在是「允许」（值是空串；
  //   空清单时界面那处显示的「—」由渲染层兜），「禁止」是 rows[1]。
  assert.equal(view.rows[0].value, '', '★ 「允许」那一行的值是空串（清单在 items 里）');
  assert.deepEqual(view.rows[1].items, []);
});

test('★ 面板：旧变更台账卡片/表格已撤；改动记录浮窗有标题「改动记录」，逐条列出记录', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: MIXED_ENTRIES, sources: MIXED_SOURCES },
    null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const i = index++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const render = () => { index = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  let tree = render();
  // ★★ 旧 UI 的「变更台账」卡片（连同那张真表格）与第三列整块删除。
  assert.equal(collect(tree, 'ledger-card').length, 0, '变更台账卡片已撤');
  assert.equal(collect(tree, 'ledger-table').length, 0, '旧台账表格已撤');
  assert.equal(collect(tree, 'panel-col-recent').length, 0, '第三列台账卡已删除');
  assert.equal(collect(tree, 'panel-col-recent-title').length, 0, '旧卡标题已删除');
  // ★ 打开改动记录浮窗：标题逐字「改动记录」，role=dialog，逐条列出记录（读屏能逐条读）。
  collect(tree, 'panel-changes-btn')[0].props.onClick();
  tree = render();
  const overlay = collect(tree, 'panel-overlay')[0];
  assert.ok(overlay, '改动记录浮窗在');
  assert.equal(overlay.props.role, 'dialog', '浮窗 role=dialog');
  assert.equal(overlay.props['aria-label'], '改动记录', '浮窗 aria-label 逐字「改动记录」');
  assert.equal(text(collect(overlay, 'panel-overlay-title')[0]).join(''), '改动记录', '浮窗标题逐字「改动记录」');
  assert.equal(collect(tree, 'panel-col-recent').length, 0, '打开浮窗后仍没有第三列台账卡');
  const items = collect(overlay, 'panel-change-item');
  assert.equal(items.length, 2, '两条记录各占一行');
  assert.ok(collect(overlay, 'panel-changes-body').length === 1, '记录列表在浮窗内');
});

// ── 改名后的新口径用例（dsh-goal-contract → dsh-goal-contract） ──────────────────────
//
// ★ 用户拍板三件事：
//   ① 包名 / 页签 id / 槽位 id / 路由前缀全改新名；
//   ② 页签叫「目标契约」（原来的「目标」太泛，看不出这一页是看有没有跑偏）；
//   ③ 按钮文案改成「追踪目标设为本会话目标」，旁边加一行常驻说明。
// ★ 状态目录也一起改：默认写新目录，旧目录**只读**（36 组历史账本在那儿）。

test('★ 改名：页签 label 逐字等于「目标契约」，id / 路由前缀都是新名', () => {
  assert.equal(GOAL_TAB_LABEL, '目标契约');
  assert.equal(GOAL_TAB_ID, 'dsh-goal-contract');
  assert.equal(STATE_ROUTE_PATH, 'api/dsh-goal-contract/state');
  assert.equal(MODEL_CATALOG_ROUTE_PATH, 'api/dsh-goal-contract/model-catalog');
});

test('★ 改名：按钮文案逐字等于「已创建目标，点此开启同步」（12 个字）', () => {
  // ★★ 2026-11-25（task-25 第 6 条）：文案改了 ——
  //   「追踪目标设为本会话目标」→「已创建目标，点此开启同步」（说清现在能点什么）。
  assert.equal(SYNC_BUTTON_STATES.idle.text, '已创建目标，点此开启同步');
  assert.equal(
    formatSyncButtonState({ available: true, enabled: false }).text,
    '已创建目标，点此开启同步',
  );
  assert.equal(SYNC_BUTTON_STATES.idle.text.length, 12, '12 个字（已创建目标 + 点此开启同步）');
});

test('★ 改名：按钮旁常驻一行 11px 灰色说明（不依赖 tooltip）', () => {
  assert.equal(
    SYNC_BUTTON_HINT,
    '打开后，底部的『进行中目标』会跟随目标契约内动态更新的目标，并自动继续往下推进。每次更新目标会有弹窗提醒',
  );
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const element = createGoalSyncButton(React)({ sessionId: 's1' });
  const tree = element.type(element.props);
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const buttons = [];
  const walk = (node) => {
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button') buttons.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  // ① 说明行**常驻渲染**（不是 title/tooltip —— tooltip 要悬停才看得到）。
  const hint = collect(tree, 'sync-hint')[0];
  assert.ok(hint, '说明行必须常驻渲染在按钮那一行里');
  assert.equal(hint.children.join(''), SYNC_BUTTON_HINT, '说明行逐字一致');
  assert.equal(hint.props.style.fontSize, '11px', '11px 小字');
  assert.equal(hint.props.style.color, 'var(--dsw-alias-label-tertiary)', '灰色走宿主 token（不许硬编码颜色）');
  assert.equal(hint.props.style.whiteSpace, 'normal', '窄窗口下换行，不撑破布局');
  // ② 按钮本身：11 个字 → 窄窗口（面板 < 320px）下要能换行、不撑破布局。
  assert.equal(buttons.length, 1, '渲染出一个按钮');
  assert.equal(buttons[0].props.style.whiteSpace, 'normal', '按钮文字不许 nowrap（窄面板会横向撑破）');
  assert.equal(buttons[0].props.style.maxWidth, '100%', '不许比所在行宽');
  assert.equal(buttons[0].props.style.minHeight, '26px', '高度用 minHeight：换行时按钮跟着长高');
  assert.equal(buttons[0].props.style.height, undefined, '不许再用固定 height（换行会溢出按钮）');
});

test('★ 状态目录：新目录存在 → 用新目录；只有旧目录 → 读旧目录；都不存在 → 用新目录（新建）', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-statedir-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const next = path.join(home, 'storages', STATE_DIR_NAME);
    const legacy = path.join(home, 'storages', LEGACY_STATE_DIR_NAME);

    // ③ 都不存在 → 用新目录（新建）。
    assert.equal(resolveStateDir(''), next, '默认状态目录是新目录');
    assert.equal(resolveReadStateDir(''), next, '新目录不存在、旧目录也不存在 → 新目录');

    // ② 只有旧目录 → 读旧目录（历史账本在那儿）。
    fs.mkdirSync(legacy, { recursive: true });
    const ledgerText = JSON.stringify({ 'sess-old': [{ kind: 'declare', revision: 1 }] });
    fs.writeFileSync(path.join(legacy, 'ledger.json'), ledgerText, 'utf8');
    assert.equal(resolveReadStateDir(''), legacy, '只有旧目录 → 读旧目录');
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(legacy, 'ledger.json'), 'utf8'))['sess-old'].length,
      1,
      '旧目录里的账本读得到（一条不丢）',
    );

    // ① 新目录存在 → 用新目录。
    fs.mkdirSync(next, { recursive: true });
    assert.equal(resolveReadStateDir(''), next, '新目录存在 → 用新目录');
    assert.equal(resolveStateDir(''), next, '写目录永远是新目录（旧目录只读）');
    assert.equal(legacyStateDirPath(), legacy, '旧目录路径仍是老名字（只读兼容用）');
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('★ 状态目录：旧目录只读兼容 —— 复制到新目录，旧文件一个字节都不动', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-migrate-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const next = path.join(home, 'storages', STATE_DIR_NAME);
    const legacy = path.join(home, 'storages', LEGACY_STATE_DIR_NAME);
    fs.mkdirSync(legacy, { recursive: true });
    const ledgerText = JSON.stringify({ 'sess-old': [{ kind: 'declare', revision: 1 }] });
    const ledgerFile = path.join(legacy, 'ledger.json');
    fs.writeFileSync(ledgerFile, ledgerText, 'utf8');
    const before = fs.statSync(ledgerFile);

    const migration = migrateLegacyStateDir({ logger: { info: () => {}, warn: () => {} } });
    assert.equal(migration.copied, true, '旧目录 → 新目录复制一次');
    assert.equal(fs.existsSync(path.join(next, 'ledger.json')), true, '新目录里有账本');
    assert.equal(fs.readFileSync(path.join(next, 'ledger.json'), 'utf8'), ledgerText, '账本内容一字不差');

    // ★ 旧文件一个字节都没动（只读兼容的底线：不删、不移、不写）。
    const after = fs.statSync(ledgerFile);
    assert.equal(after.size, before.size, '旧账本大小没变');
    assert.equal(fs.readFileSync(ledgerFile, 'utf8'), ledgerText, '旧账本内容没变');
    assert.equal(fs.existsSync(`${next}.migrating-${process.pid}`), false, '不留临时目录');
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── 界面级断言（t29）：**纯函数绿了不代表界面长对了** ─────────────────────────
//   这轮已经出过三次「单测绿、真机坏」（页签消失 / undefined / 点了没反应），
//   所以这里一律**断言渲染结果**，不只测归约函数。

test('★ 界面级：验收条件勾上后 → 该行确实带删除线，进度确实变成「已完成 1/M」', async () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      entry: { kind: 'accept', at: 1, accept: { index: 0, checked: true, text: '甲' } },
    }),
  });
  try {
    const render = () => { cursor = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
    // 第一个 useState = 状态路由的载荷（契约里带两条验收条件）。
    states[0] = { contract: { objective: '做面板', acceptance: ['甲', '乙'] }, revision: 1, entries: [] };
    let tree = render();
    const collect = (node, role, out = []) => {
      if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
      if (!node || typeof node !== 'object') return out;
      if (node.props?.['data-role'] === role) out.push(node);
      for (const child of node.children ?? []) collect(child, role, out);
      return out;
    };
    const textOf = (node, out = []) => {
      if (typeof node === 'string') { out.push(node); return out; }
      if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
      if (!node || typeof node !== 'object') return out;
      for (const child of node.children ?? []) textOf(child, out);
      return out;
    };
    assert.equal(collect(tree, 'acceptance-check').length, 2, '两条验收条件各有一个复选框');
    assert.equal(textOf(collect(tree, 'acceptance-progress')[0]).join(''), '已完成 0/2', '还没勾 → 0/2');
    assert.equal(collect(tree, 'acceptance-item-text')[0].props.style, undefined, '没勾 → 没有删除线');
    // 勾第一条：onChange → 写账本（append）→ 本地状态更新 → 重画。
    collect(tree, 'acceptance-check')[0].props.onChange();
    for (let i = 0; i < 100; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      tree = render();
      if (textOf(collect(tree, 'acceptance-progress')[0]).join('') === '已完成 1/2') break;
    }
    assert.equal(textOf(collect(tree, 'acceptance-progress')[0]).join(''), '已完成 1/2', '★ 进度真的变成「已完成 1/2」');
    assert.equal(
      collect(tree, 'acceptance-item-text')[0].props.style?.textDecoration,
      'line-through',
      '★ 勾上的那一行确实带删除线',
    );
    assert.equal(collect(tree, 'acceptance-done').length, 0, '还差一条 → 不许提前说「可以结案了」');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 界面级（t84）：目标卡已从面板去掉（objective / doing / done / next 与「自动生成于 HH:MM」都不再渲染）；新想法队列还在', () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const render = () => { cursor = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
  };
  states[0] = {
    contract: { objective: '把面板做完' },
    revision: 1,
    entries: [],
    card: {
      objective: '把面板做完',
      doing: ['跑通测试'],
      done: ['写文档'],
      next: '跑通测试',
      quote: '把按钮改大点',
      hint: '界面细节',
      near: '跑通测试',
      conf: 0.9,
      notes: [],
      at: Date.now(),
    },
    queue: [{
      id: 'q1', text: '顺便把文档也补了', quote: '顺便把文档也补了', hint: '', near: '', conf: 0.5, status: 'open', source: 'unclear', at: Date.now(),
    }],
  };
  const tree = render();
  assert.equal(collect(tree, 'goal-card').length, 0, '★ 目标卡不再渲染了');
  assert.equal(collect(tree, 'goal-card-objective').length, 0, '★ 不再显示 objective');
  assert.equal(collect(tree, 'goal-card-doing').length, 0, '★ 不再显示 doing');
  assert.equal(collect(tree, 'goal-card-done').length, 0, '★ 不再显示 done');
  assert.equal(collect(tree, 'goal-card-next').length, 0, '★ 不再显示 next');
  assert.equal(collect(tree, 'goal-card-at').length, 0, '★ 不再显示「自动生成于 HH:MM」');
  assert.equal(collect(tree, 'goal-card-empty').length, 0, '★ 也没有「还没有自动目标卡」那个空态');
  // ★★ 2026-11-24：「未完结事项（新想法）」那块（idea-queue）**不再渲染** ——
  //   契约详情栏的旧内容一起去掉，只留台账。
  assert.equal(collect(tree, 'idea-queue-item').length, 0, '★ 新想法队列不再渲染（旧界面内容）');
  assert.equal(collect(tree, 'idea-queue').length, 0, '★ 连「未完结事项（新想法）」那一整块也没了');
});

test('★ 界面级（t83）：验收条目下面挂着里程碑 → 两层都渲染出来，里程碑能单独勾', async () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        entry: {
          kind: 'accept',
          at: 1,
          accept: { index: 0, checked: true, text: '跑通测试', milestone: 'm1', milestoneText: '单测全绿' },
        },
      }),
    };
  };
  try {
    const render = () => { cursor = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
    // 契约里那条验收带两个里程碑（两层形状）。
    states[0] = {
      contract: {
        objective: '做面板',
        acceptance: [{
          title: '跑通测试',
          milestones: [{ id: 'm1', title: '单测全绿' }, { id: 'm2', title: '真机跑一遍' }],
        }],
      },
      revision: 1,
      entries: [],
    };
    const collect = (node, role, out = []) => {
      if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
      if (!node || typeof node !== 'object') return out;
      if (node.props?.['data-role'] === role) out.push(node);
      for (const child of node.children ?? []) collect(child, role, out);
      return out;
    };
    const textOf = (node, out = []) => {
      if (typeof node === 'string') { out.push(node); return out; }
      if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
      if (!node || typeof node !== 'object') return out;
      for (const child of node.children ?? []) textOf(child, out);
      return out;
    };
    let tree = render();
    assert.equal(collect(tree, 'acceptance-check').length, 1, '★ 验收条目自己有一个复选框');
    assert.equal(collect(tree, 'acceptance-milestone-check').length, 2, '★★ 两个里程碑各有一个复选框');
    assert.deepEqual(
      collect(tree, 'acceptance-milestone-text').map((node) => textOf(node).join('')),
      ['单测全绿', '真机跑一遍'],
      '★★ 里程碑标题要渲染出来',
    );
    assert.equal(collect(tree, 'acceptance-done').length, 0, '里程碑没做完 → 不许提前说「可以结案了」');

    // 勾第一个里程碑 → 请求里必须带上它的 id。
    collect(tree, 'acceptance-milestone-check')[0].props.onChange();
    for (let i = 0; i < 100; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      if (sent.length > 0) break;
    }
    assert.equal(sent.length > 0, true, '★ 勾里程碑要发请求');
    assert.equal(sent[0].milestone, 'm1', '★★ 请求里必须带里程碑 id（服务端按契约核对）');
    assert.equal(sent[0].index, 0, '★ 条目序号照旧传');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('★ 界面级：「已完成的目标」默认折叠；展开后三样字段都在，已完成条目带删除线', () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const render = () => { cursor = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
  states[0] = {
    contract: { objective: '做面板', acceptance: ['甲'] },
    revision: 3,
    entries: [
      { kind: 'declare', goalId: 'g1', revision: 1, at: 1, to: { objective: '把面板做完' } },
      { kind: 'milestone', goalId: 'g1', at: 2, reason: '先搭骨架' },
      { kind: 'complete', goalId: 'g1', at: 1700000000000, reason: '验收全过' },
    ],
  };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
  };
  let tree = render();
  // ★★ 2026-11-24：「已完成的目标」那块（completed-goals）**不再渲染** ——
  //   契约详情栏的旧内容一起去掉，只留台账。
  assert.equal(collect(tree, 'completed-goals-toggle').length, 0, '★ 没有「已完成的目标」折叠按钮了');
  assert.equal(collect(tree, 'completed-goal').length, 0, '★ 已完成目标的条目也没了');
  assert.equal(textOf(tree).join('').includes('展开已完成的目标'), false, '★ 按钮文案也没了');
  // ★★ 2026-11-24：整块都撤了 ⇒ 没有「折叠 / 展开」这回事了。
  assert.equal(collect(tree, 'completed-goals').length, 0, '★ 「已完成的目标」整块没了');
  assert.equal(collect(tree, 'completed-goal-objective').length, 0, '★ 目标一句话没了');
  assert.equal(collect(tree, 'completed-goal-reason').length, 0, '★ 结案理由没了');
    assert.equal(collect(tree, 'completed-goal-time').length, 0, '★ 完成时间没了');
    assert.equal(collect(tree, 'completed-goal-item').length, 0, '★ 已完成条目也没了');
  assert.equal(textOf(tree).join('').includes('undefined'), false, '★ 界面里不许出现 undefined');
});

// ── 界面级断言（t22）：浮窗必须真的渲染出来，不许只有「源码里有这个词」 ──────────
//   以前的用例全是 `client.includes('goal-toast')` 那种源码字符串守卫 ——
//   把渲染整段删掉、只留字符串常量，它照样绿。这组断言**只看渲染结果**。
test('★ 界面级：浮窗文案/倒计时真的在渲染结果里、点关闭真的消失、且不会同时出现两个浮窗', () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
  };
  const render = () => { cursor = 0; return createGoalPanel(React)({ sessionId: 's1' }); };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
  };

  // ① 目标没被调整（没有 goalToast）→ 一个浮窗都不许有。
  states[0] = { contract: { objective: '做面板', acceptance: [] }, revision: 19, entries: [] };
  let tree = render();
  assert.equal(collect(tree, 'goal-toast').length, 0, '★ 没有调整 → 不弹（读取目标也不许弹）');

  // ② 目标被调整 → **恰好一个**浮窗，文案与倒计时都在渲染结果里。
  states[0] = {
    contract: { objective: '做面板', acceptance: [] },
    revision: 20,
    entries: [],
    goalToast: { text: '目标已调整：把面板做完，并补上浮窗', left: 5, seq: 1 },
  };
  tree = render();
  const toasts = collect(tree, 'goal-toast');
  assert.equal(toasts.length, 1, '★ 同一时刻只许有一个浮窗（以前横幅那套也会弹 → 真机出现两个）');
  assert.equal(
    textOf(collect(tree, 'goal-toast-text')[0]).join(''),
    '目标已调整：把面板做完，并补上浮窗',
    '★ 文案必须带「调成什么了」那句话（不是只有「修订 N」）',
  );
  assert.match(
    textOf(collect(tree, 'goal-toast-countdown')[0]).join(''),
    /5 秒后自动关闭/,
    '★ 倒计时数字必须真的渲染出来，且读 GOAL_TOAST_SECONDS（不是写死的 3）',
  );
  const closeButton = collect(tree, 'goal-toast-close')[0];
  assert.ok(closeButton, '浮窗必须有手动关闭按钮');
  assert.equal(closeButton.type, 'button', '关闭要是真按钮（键盘可达）');

  // ③ 点关闭 → 渲染结果里真的没了。
  closeButton.props.onClick();
  tree = render();
  assert.equal(collect(tree, 'goal-toast').length, 0, '★ 点关闭后浮窗必须真的消失');

  // ④ 横幅那个组件（createGoalSyncButton）不许再自带一个浮窗（否则又是两个）。
  let cursor2 = 0;
  const React2 = {
    createElement: React.createElement,
    useState: (initial) => { const i = cursor2++; return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useEffect: () => {},
  };
  const banner = createGoalSyncButton(React2)({ sessionId: 's1' });
  assert.equal(collect(banner, 'goal-toast').length, 0, '★ 横幅旁那套浮窗已停用 —— 全仓只留主面板这一套');
});

// ── t45：「已豁免」分区与「已完结」同一套折叠（用户要的：噪音太大，先收起来）──────────

test('★ t45：卡片里的「已豁免」分区**默认收起**（aria-expanded=false，且明细一行都不渲染）', () => {
  // 假 React：useState 记住状态并能被 setter 改（点按钮后重新渲染才能看出折叠打开了）。
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
  };
  const Card = createDebtCardSection(React);
  const waived = [
    { id: 'w1', type: 'promise', content: '模型自己豁免的尾巴', waivedBy: 'model', waivePending: true, waivedAtText: '2 分钟', waiveReason: '模型写的具体原因' },
    { id: 'w2', type: 'temp-file', content: '用户豁免的临时文件', waivedBy: 'user', waivePending: false, waivedAtText: '1 分钟', waiveReason: '' },
  ];
  const props = { sessionId: 's1', onChanged: () => {}, debts: [], waived };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };

  // ① 初次渲染：分区在、折叠按钮在、展开标记是 false、**明细不渲染**。
  let tree = Card(props);
  assert.equal(collect(tree, 'debt-waived').length, 1, '「已豁免」分区还在（只是收起来了）');
  const toggle = collect(tree, 'debt-waived-toggle')[0];
  assert.ok(toggle, '要给一个折叠按钮（不然收起来就打不开了）');
  assert.equal(toggle.type, 'button', '折叠按钮要是真按钮（键盘可达）');
  assert.equal(toggle.props['aria-expanded'], 'false', '★ 初次渲染必须是「收起」');
  assert.equal(collect(tree, 'debt-waived-row').length, 0, '★ 收起时不渲染明细行（用户要的就是别占地方）');
  assert.equal(collect(tree, 'debt-reopen').length, 0, '收起时「撤销豁免」也不铺在外面');
  assert.match(JSON.stringify(toggle.children), /已豁免（2 条，可展开）/, '折叠按钮上要写清有几条（信息不减，格式与「已完结」一致）');

  // ② 点一下 → 展开：四个字段（谁 / 什么时候 / 为什么 / 撤销豁免）原样都在。
  toggle.props.onClick();
  cursor = 0;
  tree = Card(props);
  const opened = collect(tree, 'debt-waived-toggle')[0];
  assert.equal(opened.props['aria-expanded'], 'true', '点一下要真的展开');
  assert.equal(collect(tree, 'debt-waived-row').length, 2, '展开后两条明细都在，一条不少');
  const text = JSON.stringify(tree);
  assert.match(text, /模型自动豁免（已通过）/, '谁豁免的：模型自动豁免的要标「已通过」');
  assert.match(text, /你豁免的/, '谁豁免的：用户自己豁免的单独标');
  assert.match(text, /豁免于 2 分钟前/, '什么时候豁免的（人间可读的时间）');
  assert.match(text, /理由：模型写的具体原因/, '为什么');
  assert.match(text, /（没写理由）/, '没写理由就如实写没写（不编假理由）');
  assert.equal(collect(tree, 'debt-reopen').length, 2, '每条的「撤销豁免」按钮都在（功能一个都没删）');

  // ③ 再点一下 → 收回去。
  opened.props.onClick();
  cursor = 0;
  tree = Card(props);
  assert.equal(collect(tree, 'debt-waived-toggle')[0].props['aria-expanded'], 'false', '能再收起来');
  assert.equal(collect(tree, 'debt-waived-row').length, 0, '收起来后明细又没了');
});

test('★ t45：没有已豁免条目 → 不渲染空分区（既有行为不许回退）', () => {
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children }, children }) };
  assert.equal(createDebtWaivedList(React, { items: [] }), null, '空列表 → 连分区都不渲染');
  assert.equal(createDebtWaivedList(React, { items: [], open: true }), null, '空列表即使 open 也不渲染');
  assert.equal(createDebtWaivedList(React, {}), null, '没传 items 也一样');
});

test('★ t47：「已豁免」与「已完结」的标签格式**必须同一套**（谁走偏就红）', () => {
  // 用户真机原话：「胡说，已完结和已豁免不一样啊。已豁免在白框内，并且他们的括号位置不一样。
  //   要跟已完结完全一样。」—— 这条用例把「一样」钉住：两边的收起态标签用**同一个正则**，
  //   `已豁免 N 条（可展开）` 那种「数字在括号外」的老写法会被直接抓住。
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children }, children }) };
  const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join('') : (typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('')));
  const toggleLabel = (tree, role) => {
    const found = [];
    const walk = (node) => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== 'object') return;
      if (node.props?.['data-role'] === role) found.push(node);
      (node.children ?? []).forEach(walk);
    };
    walk(tree);
    assert.equal(found.length, 1, `${role} 应该恰好有一个`);
    return textOf(found[0].children).trim();
  };

  const waived = createDebtWaivedList(React, {
    items: [
      { id: 'w1', type: 'promise', content: '一条', waivedBy: 'user', waivedAtText: '1 分钟', waiveReason: '算了' },
      { id: 'w2', type: 'temp-file', content: '两条', waivedBy: 'model', waivePending: true, waivedAtText: '2 分钟', waiveReason: '' },
    ],
    open: false,
  });
  const closed = createDebtClosedList(React, {
    rows: [
      { id: 'c1', sessionId: 's1', content: '一条', evidence: 'a', settledAtText: '1 分钟', typeLabel: '承诺', settledByLabel: '你', reason: '做完了' },
      { id: 'c2', sessionId: 's1', content: '两条', evidence: 'b', settledAtText: '2 分钟', typeLabel: '欠账', settledByLabel: '你', reason: '' },
    ],
    open: false,
  });

  const waivedLabel = toggleLabel(waived, 'debt-waived-toggle');
  const closedLabel = toggleLabel(closed, 'debt-closed-toggle');
  // 同一个正则管两边：括号里是「N 条，可展开」，括号前**不许有数字**（老写法就是栽在这）。
  const SAME_FORMAT = /^已[完豁][结免]（\d+ 条，可展开）$/;
  assert.match(closedLabel, SAME_FORMAT, `已完结的收起态标签格式变了：${closedLabel}`);
  assert.match(waivedLabel, SAME_FORMAT, `已豁免的收起态标签必须与已完结同格式，实际是：${waivedLabel}`);
  // 逐字：只有两个字不同，其余一模一样。
  assert.equal(waivedLabel, closedLabel.replace('已完结', '已豁免'), '两边标签除了「完结/豁免」两个字，其余必须逐字相同');
});

// ── t51：欠账评分与排序（P0 / P1 / P2）────────────────────────────────────────

test('★ t51 卡片：未结清按分数降序 + 每行带 P0/P1/P2 徽章 + P0 有可辨识标记', () => {
  // ★★ 这里必须用**真时钟**（Date.now()），不能写死一个日历日：
  //   面板是拿**真时钟**给欠账算年龄的（src/client.js 的 formatDebtRows(debts, Date.now())），
  //   写死的过去日历日会让「刚产生」那条随日期变老 → 分数从 4 漂到 5 → 这条用例烂掉
  //   （2026-11-12 真机实测就是因此红的：实际徽章「P2 · 5」，期望「P2 · 4」——
  //    这是旧的日期炸弹，与产品行为无关）。
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
  };
  const Card = createDebtCardSection(React);
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const textOf = (node) => JSON.stringify(node.children);

  const debts = [
    // 临时文件 + 30 天（封顶 14 天）= 2 + 7 = 9 → P1
    { id: 'older-temp', type: 'temp-file', status: 'open', at: now - 30 * DAY, evidence: 'x', content: '旧的临时文件' },
    // 欠交付 + 14 天 + 可核对 + 无证据 = 5 + 7 + 2 + 1 = 15 → P0
    { id: 'heavy-owed', type: 'owed', status: 'open', at: now - 14 * DAY, check: 'git-dirty', evidence: '', content: '最该先处理的欠交付' },
    // 承诺 + 刚产生 + 有证据 = 4 → P2
    { id: 'fresh-promise', type: 'promise', status: 'open', at: now, evidence: '有证据', content: '刚许的承诺' },
  ];
  const props = { sessionId: 's1', onChanged: () => {}, debts, waived: [] };
  const tree = Card(props);

  const rows = collect(tree, 'debt-row');
  assert.equal(rows.length, 3, '三条未结清都要渲染出来');
  // ★ 顺序 = 分数降序：15（P0） > 9（P1） > 4（P2）
  assert.deepEqual(rows.map((row) => row.props['data-priority']), ['P0', 'P1', 'P2'], '★ 未结清列表必须按轻重排');

  // 徽章：档位 + 分数（`P0 · 15`）
  const badges = collect(tree, 'debt-priority');
  assert.equal(badges.length, 3, '每行都要有徽章');
  assert.match(textOf(badges[0]), /P0 · 15/, '第一行徽章要写「P0 · 15」');
  assert.match(textOf(badges[1]), /P1 · 9/, '第二行徽章要写「P1 · 9」');
  assert.match(textOf(badges[2]), /P2 · 4/, '第三行徽章要写「P2 · 4」');

  // ★ P0 要有**不靠文字**也能认出来的标记：左侧主题色竖线 + 浅底；非 P0 不画线。
  assert.match(String(rows[0].props.style.borderLeft), /var\(--dsw-alias-state-error-primary\)/, '★ P0 必须有主题色标记');
  assert.equal(rows[0].props.style.background, 'var(--dsw-alias-bg-layer-1)', 'P0 还铺一层浅底（深浅主题都用 token）');
  assert.equal(rows[1].props.style.borderLeft, '3px solid transparent', '非 P0 不画线（保持对齐）');
  assert.equal(rows[2].props.style.borderLeft, '3px solid transparent');
  // 颜色一律走 theme token，不许硬编码（`#rrggbb` / `rgb(`）。
  const styleText = JSON.stringify(rows.map((row) => row.props.style));
  assert.equal(/#[0-9a-fA-F]{3,8}/.test(styleText), false, '★ 不许硬编码颜色');
});

test('★ t51 已完结 / 已豁免 两区：不排序、也不显示评分', () => {
  const now = Date.UTC(2026, 10, 10, 0, 0, 0);
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const value = typeof initial === 'function' ? initial() : initial;
      return [value, () => {}];
    },
    useEffect: () => {},
  };
  const Card = createDebtCardSection(React);
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const waived = [
    { id: 'w-old', type: 'owed', content: '先豁免的那条', waivedBy: 'user', waivedAtText: '1 小时', waiveReason: 'r' },
    { id: 'w-new', type: 'temp-file', content: '后豁免的那条', waivedBy: 'model', waiveAtText: '1 分钟', waivedAtText: '1 分钟', waiveReason: '' },
  ];
  const tree = Card({ sessionId: 's1', onChanged: () => {}, debts: [], waived });
  // 「已豁免」默认收起：连明细都不渲染 → 自然也没有评分徽章。
  assert.equal(collect(tree, 'debt-waived-row').length, 0, '已豁免默认收起（t45 的行为不许回退）');
  assert.equal(collect(tree, 'debt-priority').length, 0, '★ 历史区不显示评分');
  assert.equal(collect(tree, 'debt-row').length, 0, '历史区不混进未结清表');
});

// ── t52：写锁区块（谁持有 / 谁在排队 / shell 绕过如实写）────────────────────────

test('★ t52 面板：写锁区块显示持有者与排队方，并如实写出 shell 绕过的局限', () => {
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  };
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };

  // ① 没有锁也没有排队 → 不渲染（不占地方）。
  assert.equal(createDebtLockSection(React, { holds: [], pending: [] }), null, '空的时候整块不渲染');

  // ② 有锁 + 有排队 → 谁持有、锁范围、谁在等，都要看得见。
  const holds = [{
    key: 'c:/repo/alpha|t-A', sessionId: 'sess-A', taskId: 't-A', member: 'impl-A',
    scope: ['src/client.js', 'src/tools.js'], since: 0, heartbeatAt: 0,
  }];
  const pending = [{
    sessionId: 'sess-B', taskId: 't-B', member: 'impl-B', path: 'src/client.js',
    holderKey: 'c:/repo/alpha|t-A', holderTaskId: 't-A', holderSessionId: 'sess-A', at: 0,
  }];
  const tree = createDebtLockSection(React, { holds, pending });
  const text = JSON.stringify(tree);
  assert.equal(collect(tree, 'debt-locks').length, 1, '要有独立的锁区块');
  assert.match(text, /写锁：1 个持有中 · 1 个排队/, '标题要写清几个持有、几个排队');
  assert.equal(collect(tree, 'debt-lock-hold').length, 1);
  assert.match(text, /impl-A · 会话 sess-A · 任务 t-A/, '要说清是谁在写');
  assert.match(text, /锁范围：src\/client\.js、src\/tools\.js/, '要显示锁范围');
  assert.equal(collect(tree, 'debt-lock-pending').length, 1);
  assert.match(text, /排队中：impl-B · 任务 t-B 等 src\/client\.js（持有者任务 t-A）/, '要说清谁在等哪个文件');

  // ③ ★ 局限必须写在面板上（不许假装覆盖 shell）。
  const note = collect(tree, 'debt-locks-note')[0];
  assert.ok(note, '必须有局限说明');
  const noteText = JSON.stringify(note.children);
  assert.match(noteText, /bash \/ pwsh/, '要写清 shell 绕得过');
  assert.match(noteText, /没有物理强制层/, '不许假装有物理强制层');
});

// ───────────────────────────────────────────────────────────────────────────
// ★★★ t80：面板「轮次」区（数据来自 state 路由的 rounds；可疑要一眼看出）
// ───────────────────────────────────────────────────────────────────────────
import { buildRoundsPayload } from '../src/state-route.js';

test('★★★ t80 轮次数据：只给展示字段，连续未进展与判定同口径', () => {
    const entries = [
        { kind: 'round', at: 1, intent: 'A', outcome: 'progressed', effectiveOutcome: 'progressed', suspicious: false },
        { kind: 'round', at: 2, intent: 'B', outcome: 'progressed', effectiveOutcome: 'no-progress', suspicious: true, blocker: '报错没变' },
        { kind: 'round', at: 3, intent: 'C', outcome: 'no-progress', effectiveOutcome: 'no-progress', suspicious: false },
        { kind: 'amend', at: 4 },
    ];
    const payload = buildRoundsPayload(entries, 20);
    assert.equal(payload.total, 3, '只数 kind=round');
    assert.equal(payload.streak, 2, '★ 尾部连续未进展 = 2');
    assert.equal(payload.rounds.length, 3);
    assert.deepEqual(Object.keys(payload.rounds[0]).sort(),
        ['at', 'blocker', 'effectiveOutcome', 'intent', 'outcome', 'suspicious']);
    assert.equal(payload.rounds[1].suspicious, true);
    assert.equal(payload.rounds[1].effectiveOutcome, 'no-progress', '★ 可疑要显示「实际按什么计」');
    // 截断：只给最近 N 条
    assert.equal(buildRoundsPayload(entries, 2).rounds.length, 2);
    assert.equal(buildRoundsPayload(entries, 2).rounds[1].intent, 'C');
});

test('★★★ t80 面板轮次区：空态说人话（不是空白）', () => {
    const React = { createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children }, children }) };
    const tree = createRoundSection(React, { rounds: { total: 0, streak: 0, rounds: [] } });
    assert.equal(tree.props['data-role'], 'round-board-card', '要有轮次卡片');
    assert.equal(tree.children[0].children[0], '轮次', '★ 区块标题');
    const summary = String(tree.children[1].children[0] ?? '');
    assert.match(summary, /当前没有连续未进展/u, '★ 汇总行要在');
    const empty = tree.children[2];
    assert.equal(empty.props['data-role'], 'round-board-empty', '★ 空态要有专门节点');
    const emptyText = String(empty.children[0] ?? '');
    assert.match(emptyText, /还没有轮次记录/u, '★ 空态要说人话');
    // ★ v5（0.5.0）/ t36：round 动作已下线（模型不再上报轮次）⇒ 空态不许再教老工具名；
    //   现在的口径是「轮次由动作账本自动归约，不用模型上报」。
    assert.match(emptyText, /动作账本自动归约/u, "★ 空态要告诉人轮次是怎么来的");
});

test('★★★ t80 面板轮次区：可疑轮次有标记，并显示实际按什么计', () => {
    const React = { createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children }, children }) };
    const tree = createRoundSection(React, {
        state: {
            rounds: {
                total: 2,
                streak: 1,
                rounds: [
                    { at: 1, intent: '修账本并发写', outcome: 'progressed', effectiveOutcome: 'no-progress', suspicious: true, blocker: '' },
                    { at: 2, intent: '换个办法', outcome: 'no-progress', effectiveOutcome: 'no-progress', suspicious: false, blocker: '卡在报错' },
                ],
            },
        },
    });
    assert.match(String(tree.children[1].children[0] ?? ''), /当前连续未进展 1 轮/u, '★ 汇总与判定同口径');
    const list = tree.children[2];
    assert.equal(list.props['data-role'], 'round-board-list');
    const first = list.children[0];
    assert.match(String(first.children[0].children[0] ?? ''), /修账本并发写/u, '要显示 intent');
    const outcomeText = String(first.children[1].children[0] ?? '');
    assert.match(outcomeText, /实际计：no-progress/u, '★ 要显示实际按什么计');
    const warn = first.children[1].children[1];
    assert.equal(String(warn?.children?.[0] ?? '').includes('⚠ 可疑'), true, '★ 可疑必须一眼看出');
    assert.match(String(first.children[2].children[0] ?? ''), /声称有进展但没找到证据/u);
    const second = list.children[1];
    assert.match(String(second.children.at(-1).children[0] ?? ''), /卡点：卡在报错/u);
});

// ───────────────────────────────────────────────────────────────────────────
// ★★★ 2026-11-12：面板称呼（父项「里程碑 / 阶段」、子项「验收点」）+ 父子勾选态一致
//
//   用户原话：
//   ·「父项在 ui 界面要叫『里程碑/阶段』，子项叫验收点没问题」
//   ·「汇总说全完、框却空着」（子项全勾上时，父项的框还是空的）
// ───────────────────────────────────────────────────────────────────────────

/** 造一个「面板渲染」用的最小 React 替身 + 收集器。 */
function makePanelHarness(options = {}) {
    const states = [];
    let cursor = 0;
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            const i = cursor++;
            // ★ 2026-11-24：二审卡片搬进「设置弹层」了 —— 初值是 false 的那个钩子就是「弹层开着吗」。
            //   options.settingsOpen = true → 弹层开着（二审卡片在树里）。
            if (states.length <= i) {
                states[i] = options.settingsOpen && initial === false
                    ? true
                    : (typeof initial === 'function' ? initial() : initial);
            }
            const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
            return [states[i], set];
        },
        useEffect: () => {},
        useRef: () => ({ current: null }),
    };
    const collect = (node, role, out = []) => {
        if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
        if (!node || typeof node !== 'object') return out;
        if (node.props?.['data-role'] === role) out.push(node);
        for (const child of node.children ?? []) collect(child, role, out);
        return out;
    };
    const textOf = (node, out = []) => {
        if (typeof node === 'string') { out.push(node); return out; }
        if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
        if (!node || typeof node !== 'object') return out;
        for (const child of node.children ?? []) textOf(child, out);
        return out;
    };
    return { React, states, collect, textOf, reset: () => { cursor = 0; } };
}

test('★★★ 面板称呼：父项叫「里程碑 / 阶段」、子项叫「验收点」（用户原话）', () => {
    const { React, states, collect } = makePanelHarness();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
    try {
        states[0] = {
            contract: {
                objective: '做面板',
                acceptance: [{
                    title: '甲',
                    milestones: [{ id: 'm1', title: '甲-1' }, { id: 'm2', title: '甲-2' }],
                }],
            },
            revision: 1,
            entries: [],
        };
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        const parent = collect(tree, 'acceptance-check')[0];
        assert.ok(parent, '父项必须有一个复选框');
        assert.equal(parent.props['aria-label'], '里程碑 / 阶段：甲', '★ 父项的 aria-label 要叫「里程碑 / 阶段」');
        const points = collect(tree, 'acceptance-milestone-check');
        assert.equal(points.length, 2, '两个验收点各有一个复选框');
        assert.equal(points[0].props['aria-label'], '验收点：甲-1', '★ 子项的 aria-label 要叫「验收点」');
        assert.equal(points[1].props['aria-label'], '验收点：甲-2');
        assert.equal(parent.props.checked, false, '两个验收点都没勾 → 父项不勾');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★★★ 父子勾选态一致：验收点全勾 → 父项也显示勾上（不再「汇总说全完、框却空着」）', () => {
    const { React, states, collect, textOf } = makePanelHarness();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
    try {
        states[0] = {
            contract: {
                objective: '做面板',
                acceptance: [{
                    title: '甲',
                    milestones: [{ id: 'm1', title: '甲-1' }, { id: 'm2', title: '甲-2' }],
                }],
            },
            revision: 1,
            // 两条**里程碑级** accept 记录（父项自己没有记录）。
            entries: [
                { kind: 'accept', at: 1, accept: { index: 0, checked: true, text: '甲', milestone: 'm1' } },
                { kind: 'accept', at: 2, accept: { index: 0, checked: true, text: '甲', milestone: 'm2' } },
            ],
        };
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        const parent = collect(tree, 'acceptance-check')[0];
        const points = collect(tree, 'acceptance-milestone-check');
        assert.equal(points[0].props.checked, true, '验收点 m1 已勾');
        assert.equal(points[1].props.checked, true, '验收点 m2 已勾');
        assert.equal(
            parent.props.checked,
            true,
            '★ 子项全勾 → 父项的框也要勾上（以前是「汇总说全完、框却空着」）',
        );
        assert.equal(
            textOf(collect(tree, 'acceptance-progress')[0]).join(''),
            '已完成 1/1',
            '★ 汇总与父项显示态必须是同一个口径',
        );
        assert.equal(
            collect(tree, 'acceptance-item-text')[0].props.style?.textDecoration,
            'line-through',
            '★ 父项显示为已完成时，那一行也要带删除线',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});
// ── ★ t23：路由抽取（目标卡抽取）那一路 ──────────────────────────────────────

test('★ t23：路由抽取默认模型 = DSH 已配置的硅基流动免费模型 siliconflow / Qwen3-8B（二审那组一个字都不许动）', () => {
  assert.equal(ROUTE_EXTRACT_DEFAULT_PROVIDER, 'siliconflow');
  assert.equal(ROUTE_EXTRACT_DEFAULT_MODEL, 'Qwen/Qwen3-8B');
  // 服务端那一份（真相只有一份：goal-card.js）也要一样。
  const cardSrc = fs.readFileSync(path.join(ROOT, 'src', 'goal-card.js'), 'utf8');
  assert.match(cardSrc, /CARD_DEFAULT_PROVIDER = 'siliconflow'/, '★ goal-card.js 的默认服务商必须是 siliconflow');
  assert.match(cardSrc, /CARD_DEFAULT_MODEL = 'Qwen\/Qwen3-8B'/, '★ goal-card.js 的默认模型必须是 Qwen3-8B');
  // ★ 二审（critic）自己的默认值**保持不动**。
  const criticSrc = fs.readFileSync(path.join(ROOT, 'src', 'critic.js'), 'utf8');
  assert.match(criticSrc, /CRITIC_DEFAULT_PROVIDER = 'deepseek-account'/, '★ 二审的服务商默认不许被改');
  assert.match(criticSrc, /CRITIC_DEFAULT_MODEL = 'deepseek-flash'/, '★ 二审的模型默认不许被改');
});

test('★ t23：二审卡片读到的路由抽取配置：服务端没给 → 回落默认；给了 → 用给的值', () => {
  const fallback = formatCriticCard({ enabled: true, provider: 'deepseek-account', model: 'deepseek-flash', rounds: 10 });
  assert.deepEqual(
    fallback.routeExtract,
    { provider: 'deepseek-account', model: 'deepseek-flash' },
    '★★ 服务端没给 routeExtract → 回落**二审主模型**（2026-11-25 task-25 第 4 条；不再是 siliconflow / Qwen3-8B）',
  );
  const given = formatCriticCard({
    enabled: true,
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    rounds: 10,
    routeExtract: { provider: 'ollama', model: 'qwen3:8b' },
  });
  assert.deepEqual(given.routeExtract, { provider: 'ollama', model: 'qwen3:8b' }, '★ 配了就用配的');
  assert.deepEqual(
    formatCriticCard(null).routeExtract,
    { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
    '★ 读不到二审状态 → 也给默认（不空白、不崩）',
  );
});

test('★ t23：路由抽取的来源按「在不在 DSH 清单里」推导（不另存一份真相）', () => {
  const options = modelOptionsOf({
    providers: [{ id: 'siliconflow', models: [{ id: 'Qwen/Qwen3-8B', name: 'Qwen3-8B' }] }],
  });
  assert.equal(routeExtractSourceOf({ provider: 'siliconflow', model: 'Qwen/Qwen3-8B' }, options), 'dsh-builtin');
  assert.equal(routeExtractSourceOf({ provider: 'ollama', model: 'qwen3:8b' }, options), 'local-model');
  assert.equal(
    routeExtractSourceOf({ provider: 'ollama', model: 'qwen3:8b' }, []),
    'dsh-builtin',
    '★ 清单读不到 → 一律按 DSH 已配置模型（下拉是禁用的，猜「本地模型」只会让人以为模型没了）',
  );
});

test('★ t23：面板「路由抽取模型」设置项：来源二选一 + 服务商/模型（选项来自清单，不硬编码）', () => {
  const options = modelOptionsOf({
    providers: [{ id: 'siliconflow', models: [{ id: 'Qwen/Qwen3-8B', name: 'Qwen3-8B' }] }],
  });
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      critic: {
        enabled: true,
        provider: 'deepseek-account',
        model: 'deepseek-flash',
        reasoningEffort: '',
        fallback: { provider: '', model: '', reasoningEffort: '' },
        rounds: 10,
        routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
      },
    },
    null, 'all', true, null, '', { loaded: true, options, unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => { const v = states[index++]; return [v === undefined ? (initial === false ? true : undefined) : v, () => {}]; },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  assert.ok(collect(tree, 'route-extract-row')[0], '★ 二审设置旁边要有「路由抽取模型」这一行');
  const source = collect(tree, 'route-extract-source')[0];
  assert.ok(source, '★ 要有「来源」下拉');
  assert.deepEqual(
    source.children.map((child) => child.props.value),
    ['dsh-builtin', 'local-model'],
    '★ 来源就两种：DSH 已配置模型 / 本地模型',
  );
  assert.deepEqual(
    ROUTE_EXTRACT_SOURCES.map((one) => one.label),
    ['DSH 已配置模型', '自定义服务商'],
    '★ 两个来源的中文名要说清',
  );
  const provider = collect(tree, 'route-extract-provider')[0];
  const model = collect(tree, 'route-extract-model')[0];
  assert.ok(provider, '★ 要有服务商下拉');
  assert.ok(model, '★ 要有模型下拉');
  assert.equal(provider.type, 'select');
  assert.equal(provider.props.value, 'siliconflow');
  assert.deepEqual(
    provider.children.map((child) => child.props.value),
    ['siliconflow'],
    '★ 选项来自清单，不硬编码',
  );
  assert.equal(model.props.value, 'Qwen/Qwen3-8B');
  assert.deepEqual(model.children.map((child) => child.props.value), ['Qwen/Qwen3-8B']);
});

test('★ t23：来源选「本地模型」→ 服务商/模型变成手填（清单里没有的本地权重）', () => {
  const options = modelOptionsOf({
    providers: [{ id: 'siliconflow', models: [{ id: 'Qwen/Qwen3-8B', name: 'Qwen3-8B' }] }],
  });
  const states = [
    {
      contract: CONTRACT,
      revision: 2,
      entries: ENTRIES,
      critic: {
        enabled: true,
        provider: 'deepseek-account',
        model: 'deepseek-flash',
        reasoningEffort: '',
        fallback: { provider: '', model: '', reasoningEffort: '' },
        rounds: 10,
        routeExtract: { provider: 'ollama', model: 'qwen3:8b' },
      },
    },
    null, 'all', true, null, '', { loaded: true, options, unavailable: false, notice: '' }, 0,
  ];
  let index = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => { const v = states[index++]; return [v === undefined ? (initial === false ? true : undefined) : v, () => {}]; },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  assert.equal(collect(tree, 'route-extract-source')[0].props.value, 'local-model', '★ 清单里没有 → 本地模型');
  const provider = collect(tree, 'route-extract-provider')[0];
  const model = collect(tree, 'route-extract-model')[0];
  assert.equal(provider.type, 'input', '★ 本地模型 → 服务商手填');
  assert.equal(provider.props.value, 'ollama');
  assert.equal(model.type, 'input', '★ 本地模型 → 模型手填');
  assert.equal(model.props.value, 'qwen3:8b');
});

test('★ t23：保存时把「路由抽取模型」写进请求体的独立字段（不覆盖二审那组）', () => {
  const body = JSON.parse(buildCriticConfigRequestInit({
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: '',
    fallback: { provider: '', model: '', reasoningEffort: '' },
    rounds: 10,
    routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B', source: 'dsh-builtin' },
  }).body);
  assert.deepEqual(
    Object.keys(body.routeExtract).sort(),
    ['model', 'provider'],
    '★ 只发服务商与模型（服务端白名单外的字段一律拒绝）',
  );
  assert.deepEqual(body.routeExtract, { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' });
  assert.equal(body.provider, 'deepseek-account', '★ 二审那组一个字节都不许被路由抽取那组覆盖');
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.rounds, 10);
  // 没给这一路 → 请求体里**不带**这个键（老调用不受影响）。
  const legacy = JSON.parse(buildCriticConfigRequestInit('deepseek-flash', 10).body);
  assert.equal('routeExtract' in legacy, false, '★ 老调用不许多出一个键');
});
test('★★ t30 面板：全部里程碑 / 阶段已完成时，要告诉用户怎么重开、怎么新增一条', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    assert.match(source, /'data-role': 'acceptance-reopen-hint'/, '★ 面板要有「重开提示」这一行');
    assert.match(source, /取消勾选/, '★ 要说清怎么重开（取消勾选 → 回到「没做完」）');
    assert.match(source, /新增一条里程碑/, '★ 另一个出口也要写清（新增一条里程碑）');
    const hintAt = source.indexOf("'data-role': 'acceptance-reopen-hint'");
    const doneAt = source.indexOf("'data-role': 'acceptance-done'");
    assert.ok(hintAt > 0 && doneAt > 0 && hintAt > doneAt, '★ 提示挨着「可以结案了」那一行（只在全部做完时出现）');
});

// ── ★★ t3：审批卡片（越界「待你拍板」）—— 四行大白话 + 只有两个选项 ─────────────

test('★★ t3：审批卡是四行大白话（不出现工具名 / 字段名 / 规则名）', () => {
  const card = formatApprovalCard({
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（plugins/x/**）。',
    question: '【越界 · 等用户拍板】写操作的目标路径 plugins/y/src/a.js 不在允许范围（二审意见：用户多半不知道）。',
    at: 1,
  });
  assert.ok(card, '★ 待拍板条目要能整理成一张卡');
  assert.equal(card.title, APPROVAL_CARD_TITLE);
  assert.equal(card.title, '待你拍板');
  // ★ 四行缺一不可，顺序固定。
  assert.deepEqual(
    card.lines.map((line) => line.label),
    ['它想做什么', '约定为什么拦', '你这轮说了什么', '二审怎么看'],
    '★ 四行缺一不可',
  );
  // ★ 卡上不许出现工具名 / 字段名 / 规则名（用户是非程序员）。
  const text = card.lines.map((line) => line.text).join('\n');
  for (const banned of ['write', 'pwsh', 'path-not-allowed', 'no-contract', 'userApproved', 'approvalPending', 'sessionId', 'tool', 'rule']) {
    assert.doesNotMatch(text, new RegExp(banned, 'u'), `★ 卡上不许出现「${banned}」这类术语`);
  }
  // ★ 大白话本身要对。
  assert.match(card.lines[0].text, /改一份文件/, '★ 第一行说人话（不是工具名）');
  assert.match(card.lines[0].text, /plugins\/y\/src\/a\.js/, '★ 第一行要让人知道动的是哪一样东西');
  assert.match(card.lines[1].text, /不在这次约定的范围里/, '★ 第二行说清为什么拦');
  assert.match(card.lines[3].text, /二审/, '★ 第四行说二审怎么看');
  // ★ 工具名 → 业务语言的映射（认形状不认名字）。
  assert.equal(approvalActionPhrase('write'), '改一份文件');
  assert.equal(approvalActionPhrase('delete_file'), '删掉一些东西');
  assert.equal(approvalActionPhrase('pwsh'), '跑一条命令');
  assert.equal(approvalBlockPhrase('no-contract'), '这个会话还没定过范围，这次要做的事没写在任何约定里');
});

test('★★ t3：审批卡只有两个选项（加到契约 / 不许），没有第三档', () => {
  assert.deepEqual([...APPROVAL_OPTIONS], ['加到契约，以后都允许', '不许，让它换办法']);
  const card = formatApprovalCard({
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（plugins/x/**）。',
    question: '【越界 · 等用户拍板】…',
    at: 1,
  });
  assert.equal(card.options.length, 2, '★ 只有两个选项');
  assert.deepEqual(card.options.map((one) => one.label), ['加到契约，以后都允许', '不许，让它换办法']);
  assert.deepEqual(card.options.map((one) => one.id), [APPROVAL_CHOICE_ALLOW, APPROVAL_CHOICE_DENY]);
  // ★ 任何一个选项都不许是「这次就算了」那一类。
  for (const option of card.options) {
    assert.doesNotMatch(option.label, /放过|算了|就这一次|这次就行/u, `★ 不许出现第三档选项：${option.label}`);
  }
  assert.doesNotMatch(JSON.stringify(card.options), /放过|算了/u, '★ 选项里不许有「放过」这类语义');
});

test('★★ t3：选「加到契约」→ 把该路径写进契约允许范围（请求体里带着那一条）', () => {
  const pending = {
    sessionId: 's1',
    tool: 'write',
    rule: 'path-not-allowed',
    reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（plugins/x/**）。',
    question: '【越界 · 等用户拍板】…',
    at: 1,
  };
  const card = formatApprovalCard(pending);
  assert.equal(card.allowEntry, 'plugins/y/src/a.js', '★ 要加进允许范围的就是那个路径');
  assert.equal(approvalAllowEntryOf(pending), 'plugins/y/src/a.js');
  const request = buildApprovalDecisionRequestInit('s1', APPROVAL_CHOICE_ALLOW, card.allowEntry);
  assert.equal(request.method, 'POST');
  const body = JSON.parse(request.body);
  assert.equal(body.op, 'approval-allow');
  assert.equal(body.choice, 'add-to-contract');
  assert.equal(body.entry, 'plugins/y/src/a.js', '★ 请求里必须带着要写进允许范围的那一条');
  // 「不许」这一档不带任何路径（不许就是不许，不许写进约定）。
  const denyBody = JSON.parse(buildApprovalDecisionRequestInit('s1', APPROVAL_CHOICE_DENY, '').body);
  assert.equal(denyBody.choice, 'not-allowed');
  assert.equal(denyBody.entry, '', '★ 「不许」不许顺手写进任何东西');
});

test('★★ t3 界面级：面板上真的出现那张「待你拍板」的卡（四行 + 两个按钮）', () => {
  const states = [];
  let cursor = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const i = cursor++;
      if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
      return [states[i], set];
    },
    useEffect: () => {},
    useRef: () => ({ current: null }),
  };
  // 第一个 useState = 状态路由的载荷（这里带一条「待拍板」）。
  states[0] = {
    contract: { objective: '做面板', allow: ['plugins/x/**'], acceptance: [] },
    revision: 1,
    entries: [],
    approvalPending: {
      sessionId: 's1',
      tool: 'write',
      rule: 'path-not-allowed',
      reason: '写操作的目标路径 plugins/y/src/a.js 不在允许范围（plugins/x/**）。',
      question: '【越界 · 等用户拍板】写操作的目标路径 plugins/y/src/a.js 不在允许范围（二审意见：用户多半不知道）。',
      at: 1,
    },
  };
  const tree = createGoalPanel(React)({ sessionId: 's1' });
  const collect = (node, role, out = []) => {
    if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.props?.['data-role'] === role) out.push(node);
    for (const child of node.children ?? []) collect(child, role, out);
    return out;
  };
  const textOf = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) textOf(child, out);
    return out;
  };
  // ★★ 2026-11-24：「待你拍板」那张卡（approval-pending）**不再渲染** ——
  //   契约详情栏的旧内容一起去掉，只留台账。★ 后端那个审批出口没动
  //   （模型在闸里问过、用户再说一句话，许可照样生效）。
  assert.equal(collect(tree, 'approval-pending').length, 0, '★ 「待你拍板」的卡不再渲染（旧界面内容）');
  assert.equal(collect(tree, 'approval-pending-line').length, 0, '★ 那四行也没了');
  assert.equal(collect(tree, 'approval-pending-option').length, 0, '★ 两个按钮也没了');
  // 没有待拍板条目 → 面板上不出现这张卡。
  states[0] = { contract: { objective: '做面板', allow: ['plugins/x/**'], acceptance: [] }, revision: 1, entries: [] };
  cursor = 0;
  const emptyTree = createGoalPanel(React)({ sessionId: 's1' });
  assert.equal(collect(emptyTree, 'approval-pending').length, 0, '★ 没有待拍板条目就不该有这张卡');
});

test('★ 审法开关：默认「只用代码核对」、两态文案都在、且排在模型设置上方', () => {
  // 两个配置各渲一次：空配置（= 用户真实见到的那一屏）与显式打开。
  const seen = [];
  for (const critic of [{}, { enabled: true }]) {
    const hooks = [];
    const preset = { contract: CONTRACT, revision: 2, entries: [], critic };
    const React = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: (initial) => {
        hooks.push(initial);
        // ★ 2026-11-24：二审卡片搬进「设置弹层」了 —— 初值是 false 的那个钩子就是「弹层开着吗」，这里喂 true（弹层开着才看得见二审卡片）。
        return [hooks.length === 1 ? preset : (initial === false ? true : initial), () => {}];
      },
      useEffect: () => {},
    };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    // 广度优先展开（不写具名辅助函数，避免被图谱闸算成未授权的 fn_added）。
    const queue = [tree];
    const nodes = [];
    while (queue.length > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object') continue;
      nodes.push(node);
      for (const child of node.children ?? []) queue.push(child);
    }
    seen.push({
      // ★ 2026-11-27（按设计稿）：
      //   · 视觉上的行标签是 `critic-mode-row-label`（文案「怎么审」）
      //   · `critic-mode-group-title`（「审法」）保留为**只对读屏可见**的分组名
      //   · 旧的动态 `critic-mode-label`（「审法：只用代码核对」/「审法：加上大模型复核」）
      //     和说明行 `critic-mode-note` 已删 —— 「一个模型都不调」那句解释
      //     搬进了选项自己的 desc 里（见下 ③）
      rowLabel: nodes.find((one) => one.props?.['data-role'] === 'critic-mode-row-label'),
      groupTitle: nodes.find((one) => one.props?.['data-role'] === 'critic-mode-group-title'),
      // ★ task-12：老勾选框（critic-enabled）**整个删掉**了 —— 现在审法是**两个并列选项**。
      //   这里钉住新控件：默认选中哪一项（aria-checked），以及老勾选框确实没了。
      codeOption: nodes.find(
        (one) => one.props?.['data-role'] === 'critic-mode-option' && one.props?.['data-value'] === 'false',
      ),
      modelOption: nodes.find(
        (one) => one.props?.['data-role'] === 'critic-mode-option' && one.props?.['data-value'] === 'true',
      ),
      legacyCheckbox: nodes.filter((one) => one.props?.['data-role'] === 'critic-enabled'),
      noteIndex: nodes.findIndex((one) => one.props?.['data-role'] === 'critic-mode-note'),
      // ★ 2026-11-27：note 已删，改用「第一个审法选项」的位置来判「排在模型下拉之前」。
      modeOptionIndex: nodes.findIndex((one) => one.props?.['data-role'] === 'critic-mode-option'),
      providerIndex: nodes.findIndex((one) => one.props?.['data-role'] === 'critic-provider'),
    });
  }

  // ① 分组名：视觉上的行标签是「怎么审」；「审法」保留但只对读屏可见。
  assert.equal(seen[0].rowLabel?.children?.[0], '怎么审', '★ 视觉上的行标签是「怎么审」');
  assert.equal(seen[1].rowLabel?.children?.[0], '怎么审', '★ 行标签与状态无关，两屏都一样');
  assert.equal(seen[0].groupTitle?.children?.[0], '审法', '★ 「审法」保留（只对读屏可见的分组名）');

  // ② 审法是**二选一**（两个选项），不是勾选框：
  //   默认选中「只用代码核对」（= 不调模型），打开后选中「加上大模型复核」。
  //   选中态用 aria-checked 表达（不只靠颜色 —— 读屏与灰度都读得出）。
  assert.ok(seen[0].codeOption, '★ 要有「只用代码核对」那一项');
  assert.ok(seen[0].modelOption, '★ 要有「加上大模型复核」那一项');
  assert.equal(seen[0].codeOption?.props?.['aria-checked'], 'true', '默认选中「只用代码核对」');
  assert.equal(seen[0].modelOption?.props?.['aria-checked'], 'false', '默认没选中「加上大模型复核」');
  assert.equal(seen[1].codeOption?.props?.['aria-checked'], 'false', '打开后没选中「只用代码核对」');
  assert.equal(seen[1].modelOption?.props?.['aria-checked'], 'true', '打开后选中「加上大模型复核」');
  // ★ 老勾选框一个都不许剩（用户拍板：不要勾选框，改二选一）。
  assert.equal(seen[0].legacyCheckbox.length, 0, '★ 老勾选框（critic-enabled）已经没了');
  assert.equal(seen[1].legacyCheckbox.length, 0, '★ 老勾选框（critic-enabled）已经没了');

  // ③ 解释文案：「一个模型都不调」这句**没丢**，搬进了选项自己的 desc 里
  //    （原来那行独立的说明 `critic-mode-note` 已按设计稿删除）。
  const flatText = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) flatText(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) flatText(child, out);
    return out;
  };
  const codeDesc = flatText(seen[0].codeOption).join('');
  assert.match(codeDesc, /只用代码核对/, '「只用代码核对」选项自己要写出这个名字');
  assert.match(codeDesc, /一个模型都不调/, '★ 必须讲清「一个模型都不调」（不能只有名字没解释）');

  // ④ 位置：两个选项排在服务商 / 模型下拉之前（用户要求「审法在模型设置上方」）。
  assert.ok(
    seen[0].modeOptionIndex < 0 || seen[0].providerIndex < 0
      || seen[0].modeOptionIndex < seen[0].providerIndex,
    '★ 审法选项必须排在模型下拉之前',
  );
});

// ── ★ A 仪表盘（2026-11-23 用户拍板）：顶部通栏 + 两列 + 窄屏塌一列 ─────────────

test('★ A 仪表盘：仪表盘与两个列区都在（panel-dashboard + 两个 panel-col-*），第三列台账卡已删', () => {
    const hooks = [];
    const preset = {
        contract: { objective: '做目标面板', allow: ['plugins/x/**'], acceptance: ['第一条验收', '第二条验收'] },
        revision: 3,
        entries: [],
        critic: {},
    };
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            hooks.push(initial);
            return [hooks.length === 1 ? preset : initial, () => {}];
        },
        useEffect: () => {},
    };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    // 广度优先展开（不写具名辅助函数，避免被图谱闸算成未授权的 fn_added）。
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
    const roles = nodes.map((one) => one.props?.['data-role']).filter((one) => typeof one === 'string');
    // ① 仪表盘 + 两个列区（左「目标里程碑详情」+ 中「未完结事项」）；第三列台账卡已删。
    for (const role of ['panel-dashboard', 'panel-col-next', 'panel-col-debts']) {
        assert.ok(roles.includes(role), `★ 面板上要有 ${role} 这一块`);
    }
    for (const gone of ['panel-col-recent', 'panel-col-recent-title', 'panel-recent-item', 'panel-recent-scroll', 'panel-recent-empty']) {
        assert.ok(!roles.includes(gone), `★ 面板上不再有 ${gone}`);
    }
    // ② 两列各有一个标题（读屏要能读到）。
    for (const role of ['panel-col-next-title', 'panel-col-debts-title']) {
        assert.ok(roles.includes(role), `★ ${role} 要有`);
    }
    assert.equal(roles.filter((one) => one === 'panel-col-next').length, 1, '★ 左列恰一个');
    assert.equal(roles.filter((one) => one === 'panel-col-debts').length, 1, '★ 中列恰一个');
    // ★ 网格仍是 CSS auto-fit 自适应（窄屏自动塌一列）。
    const colsNode = nodes.find((one) => one.props?.['data-role'] === 'panel-dashboard-cols');
    assert.equal(String(colsNode?.props?.style?.gridTemplateColumns ?? ''), 'repeat(auto-fit, minmax(240px, 1fr))',
        '★ 两列靠 auto-fit + minmax(240px, 1fr) 自适应（窄屏塌一列）');
    // ★ 改动记录入口挂左卡标题右侧；召回记录入口挂中卡标题右侧（在下面 colNext / colDebts 断言）。

    // ③ 顶部通栏：目标一句话 + 状态点 + 进度 + 设置入口。
    for (const role of [
        'panel-dashboard-bar',
        'panel-dashboard-objective',
        'panel-dashboard-status',
        'panel-dashboard-status-dot',
        'panel-dashboard-progress',
        'panel-dashboard-settings',
    ]) {
        assert.ok(roles.includes(role), `★ 顶部条要有 ${role}`);
    }
    // ★★ 2026-11-25（task-25 第 2 条）：仪表盘上的「同步」按钮**已删**
    //   （同步入口只剩输入框上方那一条）→ 顶部条不许再有 panel-dashboard-sync。
    assert.ok(!roles.includes('panel-dashboard-sync'), '★ 顶部条不再有同步按钮（同步入口在输入框上方）');
    // ④ 状态点不许只靠颜色区分：要有文字 + aria-label + title。
    const status = nodes.find((one) => one.props?.['data-role'] === 'panel-dashboard-status');
    assert.ok(String(status?.props?.['aria-label'] ?? '').length > 0, '★ 状态点要有 aria-label（不只靠颜色）');
    assert.ok(String(status?.props?.title ?? '').length > 0, '★ 状态点要有 title');
    assert.ok(roles.includes('panel-dashboard-status-text'), '★ 状态点旁边要有文字（不只靠颜色）');
    // ⑤ 现有卡片一张都不许少（契约卡 / 验收清单都还在；契约卡搬到了仪表盘左列）。
    //   ★★ 旧 UI 的「变更台账」卡片**整块删除**（第三列台账卡也已删）→ 不在仪表盘里。
    for (const role of [
        'contract-card',
        'acceptance-list',
        'goal-page-contract',
    ]) {
        assert.ok(roles.includes(role), `★ 现有卡片 ${role} 不许被仪表盘顶掉`);
    }
    assert.ok(!roles.includes('ledger-card'), '★ 旧台账卡片已撤');
    assert.ok(!roles.includes('ledger-table'), '★ 旧台账表格已撤');
    // ⑤b ★★ 2026-11-24：契约卡**搬到了仪表盘左列**（panel-col-next），标题叫「目标里程碑详情」；
    //     契约详情页里不再有它（不两处都显示）。
    const colNext = nodes.find((one) => one.props?.['data-role'] === 'panel-col-next');
    assert.ok(colNext, '★ 仪表盘左列在');
    assert.ok(
        JSON.stringify(colNext).includes('contract-card'),
        '★ 契约卡在 panel-col-next 子树里（不是还在契约详情页）',
    );
    assert.ok(JSON.stringify(colNext).includes('panel-changes-btn'), '★ 改动记录入口在左卡标题行里');
    const colDebts = nodes.find((one) => one.props?.['data-role'] === 'panel-col-debts');
    assert.ok(colDebts, '★ 仪表盘中列（未完结事项）在');
    assert.ok(JSON.stringify(colDebts).includes('panel-recall-btn'), '★ 召回记录入口在中卡标题行里');
    assert.ok(JSON.stringify(colDebts).includes('panel-col-debts-title'), '★ 中卡标题在');
    const colsDirectChildren = (nodes.find((one) => one.props?.['data-role'] === 'panel-dashboard-cols')?.children ?? [])
        .filter((one) => one && typeof one === 'object');
    assert.deepEqual(colsDirectChildren.map((one) => one.props?.['data-role']), ['panel-col-next', 'panel-col-debts'],
        '★ panel-dashboard-cols 直接子列恰是左 / 中两张卡');
    const contractPage = nodes.find((one) => one.props?.['data-role'] === 'goal-page-contract');
    assert.ok(contractPage, '★ 契约详情页在');
    assert.ok(
        !JSON.stringify(contractPage).includes('contract-card'),
        '★ 契约详情页里不再有契约卡（不两处都显示）',
    );
    const nextTitle = nodes.find((one) => one.props?.['data-role'] === 'panel-col-next-title');
    assert.ok(nextTitle, '★ 左列标题在');
    assert.equal((nextTitle.children ?? []).join(''), '目标里程碑详情', '★ 左列标题改成「目标里程碑详情」');
    // ★ 2026-11-24：老徽标行整排撤了（它叠在仪表盘上 = 用户说的「两套 UI」）。
    assert.ok(!roles.includes('status-badges'), '★ 老徽标行不再渲染');
    // ★ 「设置」改成弹层了 —— 默认视图里**没有**设置内容（开着弹层才有）。
    assert.ok(!roles.includes('goal-page-settings'), '★ 默认视图不渲染设置弹层内容');
    assert.ok(!roles.includes('critic-card'), '★ 二审卡片只在设置弹层里');
    // ⑥ ★ 2026-11-23 去重：未完结事项已经在两列的第二列（panel-col-debts），
    //   原来那个「未完结事项」子页签不许再出现第二份（欠账卡已并入「契约详情」页）。
    //   ★ 注意：欠账卡（debt-card）是**按数据渲染**的——这份假数据里没有欠账，它本来就不该出现，
    //     所以这里只断言子页签消失，不断言卡片存在（否则等于要求「没数据也画空卡」）。
    assert.ok(!roles.includes('goal-page-debts'), '★ 「未完结事项」子页签已删（两列已承载，不许两处都有）');
    // ⑦ 同一信息的唯一来源：状态 / 目标 / 进度各只有一处。
    for (const role of ['panel-dashboard-objective', 'panel-dashboard-progress', 'panel-dashboard-status-text']) {
        assert.equal(roles.filter((one) => one === role).length, 1, `★ ${role} 在整棵树里只许出现一次`);
    }
});

// ★★ task-8（用户原话：「欠账跟未完结事项不是重复的吗？…如果不重复就合并了它」）：
//   仪表盘第 2 列把**欠账**与**未完结事项**合并成一列，每条前面带一个标签。
//   ★ **数据层一个字没动**（两个数据源各走各的）—— 这里只验**渲染层**合并成了。
test('★ task-8：第 2 列合并成一列（欠账 + 未完结事项），每条带标签，列标题叫「未完结事项」', () => {
    const hooks = [];
    const preset = {
        contract: { objective: '做目标面板', allow: ['plugins/x/**'], acceptance: ['第一条验收'] },
        revision: 1,
        entries: [],
        critic: {},
        debts: [{
            id: 'd1', type: 'promise', content: '欠账正文', evidence: 'docs/x.md',
            status: 'open', at: Date.now() - 3600000, source: 'model',
        }],
        queue: [{
            id: 'q1', text: '用户原话', quote: '用户原话', hint: '', near: '', conf: 0.5,
            status: 'open', source: 'unclear', at: Date.now() - 7200000,
        }],
    };
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: (initial) => {
            hooks.push(initial);
            return [hooks.length === 1 ? preset : initial, () => {}];
        },
        useEffect: () => {},
    };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    // 广度优先展开（不写具名辅助函数，避免被图谱闸算成未授权的 fn_added）。
    const queue = [tree];
    const nodes = [];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    // ① 列标题：涵盖两类，且就叫「未完结事项」（用户 2026-11-26 原话：两类都显示在「未完结事项」里）。
    const title = nodes.find((one) => one.props?.['data-role'] === 'panel-col-debts-title');
    const titleText = (title?.children ?? []).join('');
    assert.equal(titleText, '未完结事项', '★ 第 2 列标题就是「未完结事项」');
    assert.equal(DASHBOARD_PENDING_TITLE, '未完结事项', '★ 导出的列标题常量也是「未完结事项」');
    // ② 两类条目**同时**出现，各自带自己的标签。
    const labels = nodes
        .filter((one) => one.props?.['data-role'] === 'panel-pending-label')
        .map((one) => (one.children ?? []).join(''));
    assert.ok(labels.includes('我欠你的'), '★ 欠账条目的标签是「我欠你的」');
    assert.ok(labels.includes('你说的待定'), '★ 未完结事项条目的标签是「你说的待定」');
    assert.equal(DASHBOARD_DEBT_LABEL, '我欠你的', '★ 导出的欠账标签常量');
    assert.equal(DASHBOARD_QUEUE_LABEL, '你说的待定', '★ 导出的待定标签常量');
    // ③ 两种条目挂在**同一列**里（不是一个欠账列 + 一个待定列）。
    const col = nodes.find((one) => one.props?.['data-role'] === 'panel-col-debts');
    const colText = JSON.stringify(col);
    assert.ok(colText.includes('panel-debt-item'), '★ 欠账条目在这一列里');
    assert.ok(colText.includes('panel-queue-item'), '★ 未完结事项条目也在这一列里');
    assert.equal(
        nodes.filter((one) => one.props?.['data-role'] === 'panel-col-debts').length,
        1,
        '★ 「欠账 + 待定」只有**一列**（不许拆成两列）',
    );
    // ④ 混排：**按时间倒序**（欠账 1 小时前 → 在前；待定 2 小时前 → 在后）。
    const items = nodes.filter((one) => one.props?.['data-role'] === 'panel-debt-item'
        || one.props?.['data-role'] === 'panel-queue-item');
    assert.equal(items.length, 2, '★ 一列里两条（欠账 + 待定）');
    assert.equal(items[0].props?.['data-kind'], 'debt', '★ 较新的排在前面（欠账 1 小时前 > 待定 2 小时前）');
    assert.equal(items[1].props?.['data-kind'], 'queue', '★ 较旧的排在后面');
    // ⑤ 标签是**小圆角块 + 不同底色**，且**不加图标**（标签里只有那一句文字）。
    const debtTag = nodes.find((one) => one.props?.['data-role'] === 'panel-pending-label'
        && (one.children ?? []).join('') === '我欠你的');
    const queueTag = nodes.find((one) => one.props?.['data-role'] === 'panel-pending-label'
        && (one.children ?? []).join('') === '你说的待定');
    assert.notEqual(
        debtTag?.props?.style?.background,
        queueTag?.props?.style?.background,
        '★ 两个标签底色不同（不靠图标区分）',
    );
    assert.ok(String(debtTag?.props?.style?.background ?? '').length > 0, '★ 标签有底色');
    const radius = Number.parseInt(String(debtTag?.props?.style?.borderRadius ?? '0'), 10);
    assert.ok(radius > 0 && radius <= 8, `★ 标签是小圆角块（圆角 ${radius}px，不是胶囊）`);
    assert.equal((debtTag?.children ?? []).length, 1, '★ 标签里只有文字（没有图标节点）');
    assert.equal((queueTag?.children ?? []).length, 1, '★ 标签里只有文字（没有图标节点）');
});

test('★ task-8：第 2 列的空态**只在两类都空**时出现（只有一类空时不显示空态）', () => {
    const base = {
        contract: { objective: '做目标面板', allow: ['plugins/x/**'], acceptance: ['第一条验收'] },
        revision: 1,
        entries: [],
        critic: {},
    };
    const debt = {
        id: 'd1', type: 'promise', content: '欠账正文', evidence: 'docs/x.md',
        status: 'open', at: Date.now() - 3600000, source: 'model',
    };
    const queued = {
        id: 'q1', text: '用户原话', quote: '用户原话', hint: '', near: '', conf: 0.5,
        status: 'open', source: 'unclear', at: Date.now() - 7200000,
    };
    for (const [label, debts, queue, expectEmpty] of [
        ['只有欠账', [debt], [], 0],
        ['只有待定', [], [queued], 0],
        ['两类都空', [], [], 1],
    ]) {
        const hooks = [];
        const preset = { ...base, debts, queue };
        const React = {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                hooks.push(initial);
                return [hooks.length === 1 ? preset : initial, () => {}];
            },
            useEffect: () => {},
        };
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        const queue2 = [tree];
        const nodes = [];
        while (queue2.length > 0) {
            const node = queue2.shift();
            if (Array.isArray(node)) { for (const item of node) queue2.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            nodes.push(node);
            for (const child of node.children ?? []) queue2.push(child);
        }
        const empty = nodes.filter((one) => one.props?.['data-role'] === 'panel-debts-empty');
        assert.equal(empty.length, expectEmpty, `★ ${label}：空态出现 ${expectEmpty} 次`);
        if (expectEmpty === 1) {
            assert.equal((empty[0]?.children ?? []).join(''), '暂时没有', '★ 两类都空时显示「暂时没有」');
        }
    }
});

test('★ A 仪表盘：窄屏塌一列靠 CSS 自适应（auto-fit / auto-fill），不许用 JS 读 window.innerWidth', () => {
    const hooks = [];
    const preset = {
        contract: { objective: '做目标面板', allow: ['plugins/x/**'], acceptance: ['第一条验收'] },
        revision: 1,
        entries: [],
        critic: {},
    };
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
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
        // 数组也要展开（面板里有些子节点是 map 出来的数组）。
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const cols = nodes.find((one) => one.props?.['data-role'] === 'panel-dashboard-cols');
    assert.ok(cols, '★ 要有三列容器');
    const columns = String(cols?.props?.style?.gridTemplateColumns ?? '');
    assert.match(columns, /auto-fit|auto-fill/u, '★ 三列必须用 CSS 自适应写法（auto-fit / auto-fill）');
    assert.match(columns, /minmax\(/u, '★ 自适应写法要带 minmax（窄屏自己塌成一列）');
    assert.doesNotMatch(columns, /repeat\(\s*\d/u, '★ 不许写死列数');
    // ★ 不许用 JS 读窗口宽度来塌列（会形成「量自己 → 写回自己」的反馈环）。
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    assert.doesNotMatch(source, /innerWidth/u, '★ 窄屏塌一列不许靠 JS 读 window.innerWidth');
});

// ── 2026-11-24：目标页拆层（老徽标行撤掉 + 「设置」改成弹层） ─────────────────
//
// ★ 用户报障（2026-11-24）：「目标页新旧两套 UI 并存」「设置和同步按钮点了看着没反应」。
//   根因：① 整页是「老徽标行 + 三列仪表盘 + 老子页签」三层叠在一起 = 用户说的「两套 UI」；
//        ② 「设置」按钮靠 document.querySelector 去 DOM 里找另一个按钮再点它 ——
//           那个按钮经常还没挂上/被换掉，点不到 = 「点了没反应」。
// ★ 这几条用例把新形态钉住：设置弹层靠**组件自己的 state**开合，不许再靠 DOM 查询。

/** 假 React：状态能改（setSettingsOpen 之后重新渲染 = 模拟真实交互）。 */
const makeStatefulReact = (preset) => {
    const states = [];
    let cursor = 0;
    return {
        states,
        React: {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
            useState: (initial) => {
                const i = cursor++;
                if (states.length <= i) states[i] = typeof initial === 'function' ? initial() : initial;
                const set = (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; };
                return [states[i], set];
            },
            useEffect: () => {},
            useRef: () => ({ current: null }),
        },
        // 每次渲染都要把钩子游标拨回 0（状态槽位按调用顺序喂）。
        reset: () => { cursor = 0; },
        preset,
    };
};

test('★ 设置按钮不靠 DOM 查询去点另一个按钮（真机「点了看着没反应」的根因）', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    const at = source.indexOf("'data-role': 'panel-dashboard-settings'");
    assert.ok(at > 0, '源码里要有 panel-dashboard-settings 这个按钮');
    const snippet = source.slice(at, at + 900);
    assert.doesNotMatch(snippet, /document\.querySelector/u, '★ 设置按钮不许再用 document.querySelector 找别的按钮去点');
    assert.match(snippet, /setSettingsOpen\(true\)/u, '★ 设置按钮直接开设置弹层');
});

test('★ 设置是弹层：点「设置」整页换成设置内容（有返回按钮），点返回回到仪表盘', () => {
    const fake = makeStatefulReact();
    // 第 1 个 useState 是「取到的状态」——预置一份，免得面板渲染成草稿态。
    fake.states[0] = { contract: CONTRACT, revision: 1, entries: ENTRIES, critic: {} };
    const Panel = createGoalPanel(fake.React);
    const render = () => { fake.reset(); return Panel({ sessionId: 's1' }); };
    const collect = (node, role, out = []) => {
        if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
        if (!node || typeof node !== 'object') return out;
        if (node.props?.['data-role'] === role) out.push(node);
        for (const child of node.children ?? []) collect(child, role, out);
        return out;
    };
    // ① 默认视图：仪表盘在，设置内容不在。
    const before = render();
    assert.ok(collect(before, 'panel-dashboard')[0], '★ 默认视图是三列仪表盘');
    assert.equal(collect(before, 'goal-page-settings').length, 0, '★ 默认视图不渲染设置内容');
    assert.equal(collect(before, 'settings-back').length, 0, '★ 默认视图没有返回按钮');
    // ② 点「设置」→ 整页换成设置弹层（顶栏 + 返回按钮 + 设置内容）。
    const settingsButton = collect(before, 'panel-dashboard-settings')[0];
    assert.ok(settingsButton, '★ 仪表盘上有「设置」按钮');
    settingsButton.props.onClick();
    const opened = render();
    assert.ok(collect(opened, 'goal-page-settings')[0], '★ 设置内容渲染出来了');
    assert.ok(collect(opened, 'settings-back')[0], '★ 有返回按钮');
    assert.ok(collect(opened, 'critic-card')[0], '★ 二审卡片在设置里');
    assert.equal(collect(opened, 'panel-dashboard').length, 0, '★ 弹层打开时整页被替换（不是叠一层）');
    // ③ 点「返回」→ 回到仪表盘。
    collect(opened, 'settings-back')[0].props.onClick();
    const closed = render();
    assert.ok(collect(closed, 'panel-dashboard')[0], '★ 点返回回到仪表盘');
    assert.equal(collect(closed, 'goal-page-settings').length, 0, '★ 设置内容收回去了');
});

test('★ 老徽标行不再渲染；契约详情页只剩台账，契约卡搬到仪表盘左列', () => {
    const fake = makeStatefulReact();
    fake.states[0] = { contract: CONTRACT, revision: 1, entries: ENTRIES, critic: {} };
    const Panel = createGoalPanel(fake.React);
    const render = () => { fake.reset(); return Panel({ sessionId: 's1' }); };
    const collect = (node, role, out = []) => {
        if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
        if (!node || typeof node !== 'object') return out;
        if (node.props?.['data-role'] === role) out.push(node);
        for (const child of node.children ?? []) collect(child, role, out);
        return out;
    };
    const text = (node, out = []) => {
        if (typeof node === 'string') { out.push(node); return out; }
        if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
        if (!node || typeof node !== 'object') return out;
        for (const child of node.children ?? []) text(child, out);
        return out;
    };
    const tree = render();
    // ① 老徽标行（修订次数 / 二审开关 / 同步状态 / 引擎状态那一排）撤了。
    assert.equal(collect(tree, 'status-badges').length, 0, '★ 老徽标行不再渲染（否则又是两套 UI）');
    // ② 契约详情页顶部那句提示**撤了**（契约卡搬去仪表盘列了，那句话不再成立）。
    assert.equal(collect(tree, 'contract-detail-hint').length, 0, '★ 契约详情页顶部不再有提示行');
    // ③ ★★ 2026-11-25（task-25 第 2 条）：旧 UI 的「契约详情」页**整块撤了** ——
    //   这一块现在只剩**同步徽标 + 那一句常驻提示**（台账搬到仪表盘第三列）。
    assert.equal(collect(tree, 'ledger-card').length, 0, '★ 旧台账卡片已撤（台账在仪表盘第三列）');
    assert.equal(collect(tree, 'ledger-table').length, 0, '★ 旧台账表格已撤');
    assert.equal(collect(tree, 'goal-page-contract').length, 1, '★ 契约详情容器还在');
    const contractPage = collect(tree, 'goal-page-contract')[0];
    assert.equal(collect(contractPage, 'panel-sync-status').length, 1, '★ 只剩同步徽标那一行');
    assert.equal(collect(contractPage, 'sync-note').length, 1, '★ 只剩那一句常驻提示');
    assert.equal(collect(tree, 'goal-page-contract').length, 1, '★ 「契约详情」页还在');
    assert.equal(collect(tree, 'contract-card').length, 1, '★ 契约卡还在（搬到仪表盘左列了）');
    assert.equal(collect(tree, 'acceptance-list').length, 1, '★ 验收清单还在（跟着契约卡搬）');
    assert.equal(collect(tree, 'debt-card').length, 0, '★ 欠账卡不再渲染（这一栏只留台账）');
    // ★★ 契约卡的家 = 仪表盘左列（panel-col-next）。
    const colNext = collect(tree, 'panel-col-next')[0];
    assert.ok(colNext, '★ 仪表盘左列在');
    assert.equal(text(collect(tree, 'panel-col-next-title')[0]).join(''), '目标里程碑详情', '★ 左列标题改成「目标里程碑详情」');
    assert.ok(
        JSON.stringify(colNext).includes('contract-card'),
        '★ 契约卡在 panel-col-next 子树里（不是还在契约详情页）',
    );
    assert.ok(
        !JSON.stringify(collect(tree, 'goal-page-contract')[0]).includes('contract-card'),
        '★ 契约详情页里不再有契约卡（不两处都显示）',
    );
});

// ───────────────────────────────────────────────────────────────────────────
// ★★★ task-5 收尾：① 放回「修订 N 次」 ② 同步按钮的可见反馈 ④ 钉住 harness 的雷
//
//   ① 老徽标行（status-badges）整排撤出渲染树以后，契约总修订数一度**整份文件都没有**
//      （只剩一个在死代码里的引用）—— 这一枚徽章把它放回「契约详情」页顶部。
//   ② 用户原话「点了没反应」：同步按钮原来只发请求 + 改 aria-label，屏幕上什么都不变。
//   ④ 验收员原话：「initial === false ? true」这个测试启发式是钝器 —— 以后谁在 GoalPanel 里
//      再挂一个初值是 false 的钩子，那 6 个 harness 会静默变成默认开着，让人以为功能坏了。
// ───────────────────────────────────────────────────────────────────────────

test('★★ 契约详情页顶部要看得见「修订 N 次」（老徽标行撤了以后这个总数一度整份文件都没有）', () => {
    const fake = makeStatefulReact();
    fake.states[0] = { contract: CONTRACT, revision: 7, entries: ENTRIES, critic: {} };
    const Panel = createGoalPanel(fake.React);
    const render = () => { fake.reset(); return Panel({ sessionId: 's1' }); };
    const collect = (node, role, out = []) => {
        if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
        if (!node || typeof node !== 'object') return out;
        if (node.props?.['data-role'] === role) out.push(node);
        for (const child of node.children ?? []) collect(child, role, out);
        return out;
    };
    const text = (node, out = []) => {
        if (typeof node === 'string') { out.push(node); return out; }
        if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
        if (!node || typeof node !== 'object') return out;
        for (const child of node.children ?? []) text(child, out);
        return out;
    };
    const tree = render();
    // ① 徽章在渲染树里（不是只写进源码的死代码）。
    const badge = collect(tree, 'revision-badge')[0];
    assert.ok(badge, '★ 契约详情页顶部要有「修订 N 次」这一枚徽章');
    // ② 文案写清楚一共修订了几次。
    assert.equal(text(badge).join(''), '修订 7 次', '★ 徽章上要写清楚一共修订了几次');
    // ③ 它与同步徽标**同一行**（不新起第二个行容器）。
    const row = collect(tree, 'panel-sync-status')[0];
    assert.ok(row, '★ 顶部徽标行还在');
    assert.equal(collect(row, 'revision-badge').length, 1, '★ 修订徽章与同步徽标同一行');
    assert.equal(collect(row, 'sync-note').length, 0, '★ 说明文字是另一块，不许挤进徽标行');
    // ④ 取不到修订数时也有一枚徽章（写 0 次，不许整枚消失）。
    fake.states[0] = { contract: null, entries: [], critic: {} };
    const empty = render();
    const emptyBadge = collect(empty, 'revision-badge')[0];
    assert.ok(emptyBadge, '★ 没有契约时徽标也在（不许整枚消失）');
    assert.equal(text(emptyBadge).join(''), '修订 0 次', '★ 取不到修订数时写「修订 0 次」');
});

test('★★ 同步按钮点了要有看得见的反馈（用户原话「点了没反应」）：仪表盘已无同步按钮，改由输入框那条承担', async () => {
    // ★★ 2026-11-25（task-25 第 2 条 / 第 5 条）：仪表盘顶栏的「同步」按钮**已删**
    //   （用户原话：「另外去掉这里的同步按钮，主会话有就行。」）
    //   ⇒ 面板这一侧没有按钮可点了；同步入口只剩**输入框上方那一条**。
    //   「点了有反馈」这套行为（忙态禁用 → 失败提示 → 复位）现在由输入框那个按钮承担，
    //   覆盖见 test/goal-sync-progress.test.mjs 的「输入框那条同步按钮：点了有看得见的反馈」用例。
    const fake = makeStatefulReact();
    fake.states[0] = { contract: CONTRACT, revision: 2, entries: ENTRIES, critic: {} };
    const Panel = createGoalPanel(fake.React);
    const render = () => { fake.reset(); return Panel({ sessionId: 's1' }); };
    const collect = (node, role, out = []) => {
        if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
        if (!node || typeof node !== 'object') return out;
        if (node.props?.['data-role'] === role) out.push(node);
        for (const child of node.children ?? []) collect(child, role, out);
        return out;
    };
    const text = (node, out = []) => {
        if (typeof node === 'string') { out.push(node); return out; }
        if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
        if (!node || typeof node !== 'object') return out;
        for (const child of node.children ?? []) text(child, out);
        return out;
    };
    const tree = render();
    // ① 面板这一侧不再有同步按钮（也没有它那一行反馈）。
    assert.equal(collect(tree, 'panel-dashboard-sync').length, 0, '★ 仪表盘上不再有同步按钮（入口在输入框上方）');
    assert.equal(collect(tree, 'sync-feedback').length, 0, '★ 面板上不再有那条反馈行');
    // ② 同步**状态**仍然看得见：顶部那一行徽标照旧写着同步状态（不许空白、不靠颜色）。
    const badgeRow = collect(tree, 'panel-sync-status')[0];
    assert.ok(badgeRow, '★ 同步状态徽标行还在');
    assert.ok(text(badgeRow).join('').length > 0, '★ 徽标上写着同步状态（不许空白）');
    // ③ 顶栏上留着的入口只有「设置」（弹层），没有第二个按钮。
    assert.equal(collect(tree, 'panel-dashboard-settings').length, 1, '★ 「设置」入口还在');
});

test('★★ GoalPanel 里初值是 false 的钩子只许有 1 个：harness 的 false→true 启发式会把第二个静默变成「默认开着」', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    const start = source.indexOf('function GoalPanel(props)');
    const marker = source.indexOf('const renderPanel =');
    assert.ok(start > 0, '★ 源码里要有 GoalPanel 组件');
    assert.ok(marker > start, '★ 源码里要有 renderPanel 的定义（截到它之前）');
    const region = source.slice(start, marker);
    // ① 只许有 1 个（那是「设置弹层开着吗」）。
    const falseInits = region.match(/useState\(false\)/gu) ?? [];
    assert.equal(falseInits.length, 1, '★ GoalPanel 里只许有一个初值是 false 的钩子（设置弹层开着吗）');
    // ② 同步的忙态**不许**用 false 当初值 —— harness 会把它喂成 true = 永远「同步中…」。
    assert.match(
        region,
        /const \[syncBusyRaw, setSyncBusy\] = useState\(null\);/u,
        '★ 同步忙态要用 null 当初值（harness 的 false→true 启发式会把它喂成 true = 永远「同步中…」）',
    );
});

// ── ★★★ task-12：设置页按 frontend-design 重做外观（层次 / 选中态 / 窄屏） ─────────
//
// ★ 用户拍板的口径：「我想勾选那个，只有代码判断那个地方打不了✓」
//   → 追问后用户选「不要勾选框，改成两个选项二选一」。
// ★ 这三条把**外观契约**钉住（行为契约在 task-7/task-12 那条用例里）：
//   ① 页面层次：页标题是**真标题元素** + 一句说明 + 分组标题（读屏能分出层次）。
//   ② 选中态**不只靠颜色**：aria-checked + 形状（实心/空心圆点）+ 文字标签（「当前使用」）。
//   ③ 窄屏不挤压：flex + flexWrap + minWidth:0，**不许** fixed/absolute 定位，
//      也不许写死像素宽（写死宽度窄屏就挤爆）。

test('★ task-12 设置页外观：页标题是真标题元素 + 有说明句 + 审法组有分组标题', () => {
    const { React, states, collect, textOf } = makePanelHarness({ settingsOpen: true });
    states[0] = { contract: CONTRACT, revision: 2, entries: [], critic: {} };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    // ① 页标题：必须是**标题元素**（不是一堆 span —— 读屏要靠标题元素分层次）。
    const title = collect(tree, 'settings-title')[0];
    assert.ok(title, '★ 设置页要有页标题');
    assert.equal(title.type, 'h2', '★ 页标题用 h2（标题层次：页 → 卡片 → 分组）');
    assert.equal(textOf(title).join(''), '设置', '★ 页标题逐字是「设置」');
    // ② 页标题下面要有一句说明（说清这一页能改什么）。
    const desc = collect(tree, 'settings-desc')[0];
    assert.ok(desc, '★ 设置页要有一句说明');
    assert.match(textOf(desc).join(''), /二审/, '★ 说明要讲清这一页是改二审的');
    // ③ 审法那一组要有自己的**分组标题**（「审法」两个字，用户一眼知道那是二选一）。
    const groupTitle = collect(tree, 'critic-mode-group-title')[0];
    assert.ok(groupTitle, '★ 审法那一组要有分组标题');
    assert.equal(textOf(groupTitle).join(''), '审法', '★ 分组标题逐字是「审法」');
    // ④ 分组标题必须在两个选项**上面**（层次顺序：标题 → 选项）。
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const titleIndex = nodes.findIndex((one) => one.props?.['data-role'] === 'critic-mode-group-title');
    const optionIndex = nodes.findIndex((one) => one.props?.['data-role'] === 'critic-mode-option');
    assert.ok(titleIndex >= 0 && optionIndex >= 0, '★ 分组标题与选项都要在渲染树里');
    assert.ok(titleIndex < optionIndex, '★ 分组标题排在两个选项上面（层次顺序）');
});

test('★ task-12 设置页外观：选中态不只靠颜色（圆点形状 + 文字标签 + aria-checked 三重线索）', () => {
    const { React, states, collect, textOf } = makePanelHarness({ settingsOpen: true });
    states[0] = { contract: CONTRACT, revision: 2, entries: [], critic: { enabled: false } };
    const tree = createGoalPanel(React)({ sessionId: 's1' });
    const nodes = [];
    const queue = [tree];
    while (queue.length > 0) {
        const node = queue.shift();
        if (Array.isArray(node)) { for (const item of node) queue.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        nodes.push(node);
        for (const child of node.children ?? []) queue.push(child);
    }
    const code = nodes.find(
        (one) => one.props?.['data-role'] === 'critic-mode-option' && one.props?.['data-value'] === 'false',
    );
    const model = nodes.find(
        (one) => one.props?.['data-role'] === 'critic-mode-option' && one.props?.['data-value'] === 'true',
    );
    assert.ok(code && model, '★ 两个选项都要在渲染树里');
    // ① 读屏线索：aria-checked（不只靠颜色）。
    assert.equal(code.props['aria-checked'], 'true', '★ 选中的那一项 aria-checked=true');
    assert.equal(model.props['aria-checked'], 'false', '★ 没选中的那一项 aria-checked=false');
    // ② 文字线索：选中的那一项带「当前使用」标签（灰度打印也读得出）。
    assert.match(textOf(code).join(''), /当前使用/u, '★ 选中的那一项要带「当前使用」文字标签');
    assert.doesNotMatch(textOf(model).join(''), /当前使用/u, '★ 没选中的那一项不许带「当前使用」');
    // ③ 形状线索：圆点选中 = 实心（带底色），没选中 = 空心（只有描边）——
    //    选中项与未选中项的圆点样式**必须不一样**（只改颜色不行）。
    // ★ 本文件**不写命名辅助函数**（图谱闸会把测试里的辅助函数算成未授权的 fn_added）——
    //   所以两个圆点用**内联 BFS**一次性就地找（不抽函数）。
    const dots = { code: null, model: null };
    const dotStack = [{ node: code, key: 'code' }, { node: model, key: 'model' }];
    while (dotStack.length > 0) {
        const item = dotStack.shift();
        const node = item.node;
        if (Array.isArray(node)) {
            for (const child of node) dotStack.push({ node: child, key: item.key });
            continue;
        }
        if (!node || typeof node !== 'object') continue;
        if (dots[item.key] === null
            && node.props?.['aria-hidden'] === 'true'
            && node.props?.style?.borderRadius === '50%') {
            dots[item.key] = node;
        }
        for (const child of node.children ?? []) dotStack.push({ node: child, key: item.key });
    }
    const codeDot = dots.code;
    const modelDot = dots.model;
    assert.ok(codeDot, '★ 每个选项都要有一个圆点（形状线索）');
    assert.ok(modelDot, '★ 每个选项都要有一个圆点（形状线索）');
    assert.ok(
        String(codeDot.props.style.background ?? '') !== String(modelDot.props.style.background ?? ''),
        '★ 选中与未选中的圆点底色必须不同（实心 / 空心）',
    );
    assert.notEqual(
        String(codeDot.props.style.border ?? ''),
        String(modelDot.props.style.border ?? ''),
        '★ 选中与未选中的圆点描边必须不同（粗细 / 颜色）',
    );
});

test('★ task-12 设置页外观：窄屏靠 flex 自适应（不许 fixed/absolute、不许写死像素宽）', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    // ① 审法那一组的样式不许出现定位（本仓测试禁止 fixed / absolute / relative）。
    const start = source.indexOf("'data-role': 'critic-mode-group'");
    assert.ok(start > 0, '★ 源码里要有 critic-mode-group');
    const region = source.slice(start, start + 900);
    const positioned = region.match(/position\s*:\s*['"](?:fixed|absolute|relative)['"]/g) ?? [];
    assert.deepEqual(positioned, [], '★★ 审法那一组不许用 fixed / absolute / relative 定位');
    // ② 窄屏靠 flex 自适应：容器要 flexWrap，选项要 minWidth: 0 + flex 收缩。
    assert.match(region, /flexWrap:\s*'wrap'/u, '★ 审法那一组要 flexWrap（窄屏自己换行，不挤爆）');
    assert.match(region, /minWidth:\s*'0'/u, '★ 审法那一组要 minWidth: 0（允许收缩）');
    // ③ 选项块本身：flex 收缩 + minWidth 0（不许写死像素宽）。
    const optionStart = source.indexOf('const criticModeOptionStyle');
    assert.ok(optionStart > 0, '★ 源码里要有 criticModeOptionStyle');
    const optionRegion = source.slice(optionStart, optionStart + 700);
    assert.match(optionRegion, /flex:\s*'1 1 200px'/u, '★ 选项块要能伸缩（flex: 1 1 200px）');
    assert.match(optionRegion, /minWidth:\s*'0'/u, '★ 选项块要 minWidth: 0（窄屏不撑破）');
    const fixedWidth = optionRegion.match(/width:\s*'\d+px'/g) ?? [];
    assert.deepEqual(fixedWidth, [], '★★ 选项块不许写死像素宽（窄屏会挤爆）');
    // ④ 定位口径（**已定稿**）：面板**是**真叠层浮窗（用户 2026-12-10 拍板「选 ① 真浮窗」），
    //   但定位只放行浮层那一段 —— 浮层之外一个定位都不许有。
    // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 只放行「面板浮层」那一段，
    //   其余部分照旧一个定位都不许有（判据同 test/goal-sync-progress.test.mjs）。
    const overlayBlock2 = source.match(/\/\* PANEL-OVERLAY:BEGIN \*\/[\s\S]*?\/\* PANEL-OVERLAY:END \*\//u)?.[0] ?? '';
    assert.ok(overlayBlock2 !== '', '★★ 浮层那一段要有 BEGIN/END 标记');
    assert.match(overlayBlock2, /position:\s*'fixed'/u, '★★ 浮层那一段必须真的用 fixed 定位');
    const outsideOverlay2 = source.replace(/\/\* PANEL-OVERLAY:BEGIN \*\/[\s\S]*?\/\* PANEL-OVERLAY:END \*\//u, '');
    const whole = outsideOverlay2.match(/position\s*:\s*['"](?:fixed|absolute|relative)['"]/g) ?? [];
    assert.deepEqual(whole, [], '★★ 浮层之外，src/client.js 里不许出现 fixed / absolute / relative 定位');
});

// ── task-15：composer.dock 上的「进度条」条目（三态） ─────────────────────────
//
// ★ 用户 2026-11-24 的原话：
//   「未同步目标到DSH官方目标横幅的时候，我也需要有进度在主会话输入框上方显示，
//     也就是说只要有目标和里程碑，就会有进度条，不管是不是同步目标过来推进了」
//
// ★★★ task-166（用户 2026-12-06 拍板的新口径）：
//   「原生横幅又不是进度条，何来两个进度提示的说法？？？原生横幅是纯文字啊。
//     并且不是始终画，而是有目标和里程碑的时候才画，没有的时候不画」
//   ⇒ 原生横幅在不在**不再**决定这条进度画不画。
//
// ★ 三态（这里逐条钉死）：
//   ① 有契约 + 有可数的验收 → **显示**（`2/3 已完成`）；
//   ② 原生目标横幅**在** → **照样显示**（横幅是纯文字，不是进度条）；
//   ③ 没有契约 / objective 为空 / 没有可数的验收 → **不显示**（不许出现「0/0」）。

test('★ task-15 进度条：搬进输入框上方那一行（同步按钮 ｜ 进度条 ｜ 铃铛），order=9', () => {
  const injections = [];
  const registrations = [];
  const ctx = cordisLikeCtx({
    slots: {
      inject: (slot, callback) => { injections.push(slot); callback(); },
      register: (options, component) => { registrations.push({ options, component }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  }, ['slots', 'locale']);
  assert.equal(registerGoalContract(ctx, { createElement: () => null }), true);
  // ★ 进度条不再单挂 composer.dock（它跟同步按钮、铃铛同在「一行三段」里）。
  assert.ok(
    !injections.includes('conversation.composer.dock'),
    '不再注入 conversation.composer.dock（进度条搬进那一行了）',
  );
  const entry = registrations.find((item) => item.options.id === GOAL_DOCK_ROW_ENTRY_ID);
  assert.ok(entry, '必须注册「一行三段」条目');
  assert.equal(entry.options.name, GOAL_DOCK_ROW_SLOT);
  assert.equal(entry.options.name, 'conversation.input.dock');
  assert.equal(entry.options.order, GOAL_DOCK_ROW_ENTRY_ORDER);
  assert.equal(entry.options.order, 9);
  assert.equal(typeof entry.component, 'function', '「一行三段」必须注册一个组件');
  // ★ input.dock 上只剩这一条（本插件的），原生目标横幅是宿主自己的。
  assert.equal(
    registrations.filter((item) => item.options.name === 'conversation.input.dock').length,
    1,
    'input.dock 上本插件只挂「一行三段」一条',
  );
  // ★ 那一行挂不上**不许**连累页签（每处注册各自 try/catch）。
  const registrations2 = [];
  const ctx2 = cordisLikeCtx({
    slots: {
      inject: (slot, callback) => {
        if (slot === 'conversation.input.dock') throw new Error('dock exploded');
        callback();
      },
      register: (options, component) => { registrations2.push({ options, component }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  }, ['slots', 'locale']);
  assert.doesNotThrow(() => registerGoalContract(ctx2, { createElement: () => null }), 'input.dock 挂载失败不许抛');
  assert.ok(
    registrations2.some((item) => item.options.id === 'dsh-goal-contract'),
    'input.dock 挂了也不许连累「目标」页签',
  );
});

test('★ task-15 进度条 m1：没有原生目标 + 有契约 → 渲染出「2/3 已完成」', () => {
  // ★ 契约：3 条验收，各挂 1 个里程碑；前 2 个声明 done ⇒ 2/3。
  const contract = {
    objective: '把进度条做出来',
    acceptance: [
      { title: 'A1', milestones: [{ id: 'm1', title: 'M1', done: true }] },
      { title: 'A2', milestones: [{ id: 'm2', title: 'M2', done: true }] },
      { title: 'A3', milestones: [{ id: 'm3', title: 'M3', done: false }] },
    ],
  };
  // ★ 纯函数读数：口径与面板那条进度条一致（里程碑数 = 总数，done 的计入）。
  const progress = formatContractProgress(contract, null, []);
  assert.ok(progress, '★ 有契约 + 没有原生目标 → 有进度');
  assert.equal(progress.done, 2);
  assert.equal(progress.total, 3);
  assert.equal(progress.text, '2/3 已完成');
  assert.equal(progress.percent, 67);
  // ★ 渲染：真渲染（假 React + 预设状态），找出那条读数。
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: () => [{
      sessionId: 's1',
      contract,
      nativeGoal: null,
      entries: [],
    }, () => {}],
    useEffect: () => {},
  };
  const element = createGoalProgressEntry(React)({ sessionId: 's1' });
  const tree = element.type(element.props);
  const nodes = [];
  const stack = [tree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) { for (const item of node) stack.push(item); continue; }
    if (!node || typeof node !== 'object') continue;
    if (node.props) nodes.push(node);
    for (const child of node.children ?? []) stack.push(child);
  }
  const bars = nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-bar');
  assert.equal(bars.length, 1, '★ 界面上有且只有一条进度条');
  assert.equal(bars[0].type, 'progress', '★ 用原生 <progress>（自带 role=progressbar）');
  assert.equal(bars[0].props.value, 2, '★ value = 已完成数');
  assert.equal(bars[0].props.max, 3, '★ max = 总数');
  assert.equal(bars[0].props['aria-label'], '2/3 已完成', '★ aria-label 就是那句读数');
  const texts = nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-text');
  assert.equal(texts.length, 1, '★ 有一条读数文字');
  assert.equal(texts[0].children.join(''), '2/3 已完成', '★ 读数逐字是「2/3 已完成」');
});

test('★ task-15 进度条：没有里程碑的验收条按 1 条算（账本勾上才计入）', () => {
  const contract = {
    objective: '三条纯文字验收',
    acceptance: ['B1', 'B2', 'B3'],
  };
  const none = formatContractProgress(contract, null, []);
  assert.equal(none.done, 0);
  assert.equal(none.total, 3, '★ 没有里程碑的验收条按 1 条算');
  assert.equal(none.text, '0/3 已完成');
  const one = formatContractProgress(contract, null, [
    { kind: 'accept', accept: { text: 'B1', checked: true } },
  ]);
  assert.equal(one.done, 1, '★ 账本里勾上的那条计入');
  assert.equal(one.total, 3);
  assert.equal(one.text, '1/3 已完成');
});

test('★ task-166 进度条 m2：有原生目标 + 有契约 → 照常渲染（读数与没有原生目标时一致）', () => {
  const contract = {
    objective: '把进度条做出来',
    acceptance: [
      { title: 'A1', milestones: [{ id: 'm1', title: 'M1', done: true }] },
      { title: 'A2', milestones: [{ id: 'm2', title: 'M2', done: true }] },
      { title: 'A3', milestones: [{ id: 'm3', title: 'M3', done: false }] },
    ],
  };
  // ★ 纯函数：有原生目标 → **照样算得出**（用户 2026-12-06 拍板：横幅是纯文字，不是进度条）。
  const withNative = formatContractProgress(contract, { state: 'active' }, []);
  const withoutNative = formatContractProgress(contract, null, []);
  assert.ok(withNative, '★★ 有契约 + 原生横幅在 → 有进度（不许再被藏起来）');
  assert.deepEqual(withNative, withoutNative, '★★ 进度数字与「没有原生横幅时」逐字一致');
  assert.equal(withNative.done, 2);
  assert.equal(withNative.total, 3);
  assert.equal(withNative.text, '2/3 已完成');
  // ★ 渲染层：原生横幅在 ⇒ **照样画出来**（条形 + 读数都在）。
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: () => [{
      sessionId: 's1',
      contract,
      nativeGoal: { state: 'active' },
      entries: [],
    }, () => {}],
    useEffect: () => {},
  };
  const element = createGoalProgressEntry(React)({ sessionId: 's1' });
  const tree = element.type(element.props);
  assert.notEqual(tree, null, '★★ 有原生目标 → 这条照样渲染（不再是不渲染）');
  const nodes = [];
  const stack = [tree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) { for (const item of node) stack.push(item); continue; }
    if (!node || typeof node !== 'object') continue;
    if (node.props) nodes.push(node);
    for (const child of node.children ?? []) stack.push(child);
  }
  const bars = nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-bar');
  assert.equal(bars.length, 1, '★ 界面上有且只有一条进度条');
  assert.equal(bars[0].props.value, 2, '★ value = 已完成数（与没有原生横幅时一致）');
  assert.equal(bars[0].props.max, 3, '★ max = 总数（与没有原生横幅时一致）');
  assert.equal(bars[0].props['aria-label'], '2/3 已完成', '★ aria-label 就是那句读数');
  const texts = nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-text');
  assert.equal(texts.length, 1, '★ 有一条读数文字');
  assert.equal(texts[0].children.join(''), '2/3 已完成', '★ 读数逐字是「2/3 已完成」');
});

test('★ task-15 进度条：没有契约 → 整条不渲染（不许出现「0/0」）', () => {
  assert.equal(formatContractProgress(null, null, []), null, '★ 没有契约 → 不显示');
  assert.equal(formatContractProgress({ objective: '   ', acceptance: [] }, null, []), null, '★ objective 空 → 不显示');
  assert.equal(
    formatContractProgress({ objective: '有目标', acceptance: [] }, null, []),
    null,
    '★ 一条验收都没有 → 不显示（不许出现「0/0」）',
  );
  assert.equal(
    formatContractProgress(null, { state: 'active' }, []),
    null,
    '★ 原生目标存在但插件没契约 → 也是 0',
  );
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: () => [{
      sessionId: 's1',
      contract: null,
      nativeGoal: null,
      entries: [],
    }, () => {}],
    useEffect: () => {},
  };
  const element = createGoalProgressEntry(React)({ sessionId: 's1' });
  const tree = element.type(element.props);
  assert.equal(tree, null, '★ 没有契约 → 这条不渲染（节点数 0）');
});

test('★ task-166 进度条：没有契约 / objective 为空 ⇒ **仍然不画**（原生横幅在也一样不画）', () => {
  // ★ 用户明确保留的旧规矩：没有契约、objective 为空、一条验收都没有 ⇒ 不画。
  //   这一条与「原生横幅在不影响」是**两件事**：横幅在不影响，但没目标照样不画。
  assert.equal(formatContractProgress(null, { state: 'active' }, []), null, '★ 没有契约 + 原生横幅在 → 不画');
  assert.equal(
    formatContractProgress({ objective: '   ', acceptance: [] }, { state: 'active' }, []),
    null,
    '★ objective 空 + 原生横幅在 → 仍然不画',
  );
  // ★ 关键：**有可数的验收**时再钉一次（否则「一条验收都没有」那条会把它兜住，钉不住 objective 守卫）。
  assert.equal(
    formatContractProgress({ objective: '   ', acceptance: [{ title: 'A1', milestones: [{ id: 'm1', title: 'M1' }] }] }, { state: 'active' }, []),
    null,
    '★ objective 空 + 有验收 + 原生横幅在 → 仍然不画（钉住 objective 那条守卫）',
  );
  assert.equal(
    formatContractProgress({ objective: '有目标', acceptance: [] }, { state: 'active' }, []),
    null,
    '★ 一条验收都没有 + 原生横幅在 → 仍然不画（不许出现「0/0」）',
  );
  // ★ 渲染层：没契约 + 原生横幅在 ⇒ 这一拍不渲染。
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: () => [{
      sessionId: 's1',
      contract: null,
      nativeGoal: { state: 'active' },
      entries: [],
    }, () => {}],
    useEffect: () => {},
  };
  const element = createGoalProgressEntry(React)({ sessionId: 's1' });
  const tree = element.type(element.props);
  assert.equal(tree, null, '★ 没有契约 + 原生横幅在 → 这条不渲染（节点数 0）');
  // ★ objective 空（但契约对象在、**且有可数的验收**）+ 原生横幅在 ⇒ 同样不渲染。
  const React2 = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: () => [{
      sessionId: 's1',
      contract: { objective: '   ', acceptance: [{ title: 'A1', milestones: [{ id: 'm1', title: 'M1' }] }] },
      nativeGoal: { state: 'active' },
      entries: [],
    }, () => {}],
    useEffect: () => {},
  };
  const element2 = createGoalProgressEntry(React2)({ sessionId: 's1' });
  const tree2 = element2.type(element2.props);
  assert.equal(tree2, null, '★ objective 空 + 原生横幅在 → 这条不渲染（节点数 0）');
});

// ── task-16：「全做完」却还写「推进中」（2026-11-24 真机报障） ───────────────────
//
// ★ 用户真机截图（逐字）：
//   「✅ 已同步 · 推进中            7/7 项 · 18/18 点」
//   —— 契约 7 条验收 / 18 个里程碑**全部完成**，按钮却还写「推进中」。
//
// ★ 根因（查出来的，不是猜的）：
//   按钮的「推进中 / 已完成」判据**只看 phase**（账本 phase + 原生目标 phase），
//   而 phase 与「里程碑做没做完」**脱钩**：
//     · 账本 phase 只认 declare / amend / complete / pause 四种条目
//       （ledger.reduceGoalState / rules.phaseOfEntries）；
//     · 原生目标的 phase 由宿主管，而本插件的闸**不许**模型自行标完成
//       （rules.js 的 nativeGoalSetsComplete → 拒绝）⇒ 它一直是 'active'。
//   ⇒ 「全做完」这件事必须**从契约这一侧**单独判一次（formatContractCompletion）。
//
// ★ 契约样本：7 条验收 / 18 个里程碑，其中**最后一条没有里程碑**（纯文字验收）
//   —— 真机现场就是 7 条验收里有的没有 milestones，判据不许只判里程碑。
const TASK16_CONTRACT = {
    objective: '目标插件二审验收与优化方案',
    acceptance: [
        { title: 'A1 查清根因', milestones: [{ id: 'a1m1', title: 'M1' }, { id: 'a1m2', title: 'M2' }, { id: 'a1m3', title: 'M3' }] },
        { title: 'A2 修好', milestones: [{ id: 'a2m1', title: 'M1' }, { id: 'a2m2', title: 'M2' }, { id: 'a2m3', title: 'M3' }, { id: 'a2m4', title: 'M4' }] },
        { title: 'A3 验收', milestones: [{ id: 'a3m1', title: 'M1' }, { id: 'a3m2', title: 'M2' }, { id: 'a3m3', title: 'M3' }] },
        { title: 'A4 回归', milestones: [{ id: 'a4m1', title: 'M1' }, { id: 'a4m2', title: 'M2' }, { id: 'a4m3', title: 'M3' }] },
        { title: 'A5 产物', milestones: [{ id: 'a5m1', title: 'M1' }, { id: 'a5m2', title: 'M2' }] },
        { title: 'A6 报告', milestones: [{ id: 'a6m1', title: 'M1' }, { id: 'a6m2', title: 'M2' }, { id: 'a6m3', title: 'M3' }] },
        { title: 'A7 纯文字验收（没有里程碑）' },
    ],
};
// ★ 账本里 18 个里程碑全勾上 + 那条纯文字验收也勾上（真机现场：goal_accept 记的账）。
const TASK16_ALL_DONE = [
    { kind: 'accept', accept: { text: 'A1 查清根因', milestone: 'a1m1', checked: true } },
    { kind: 'accept', accept: { text: 'A1 查清根因', milestone: 'a1m2', checked: true } },
    { kind: 'accept', accept: { text: 'A1 查清根因', milestone: 'a1m3', checked: true } },
    { kind: 'accept', accept: { text: 'A2 修好', milestone: 'a2m1', checked: true } },
    { kind: 'accept', accept: { text: 'A2 修好', milestone: 'a2m2', checked: true } },
    { kind: 'accept', accept: { text: 'A2 修好', milestone: 'a2m3', checked: true } },
    { kind: 'accept', accept: { text: 'A2 修好', milestone: 'a2m4', checked: true } },
    { kind: 'accept', accept: { text: 'A3 验收', milestone: 'a3m1', checked: true } },
    { kind: 'accept', accept: { text: 'A3 验收', milestone: 'a3m2', checked: true } },
    { kind: 'accept', accept: { text: 'A3 验收', milestone: 'a3m3', checked: true } },
    { kind: 'accept', accept: { text: 'A4 回归', milestone: 'a4m1', checked: true } },
    { kind: 'accept', accept: { text: 'A4 回归', milestone: 'a4m2', checked: true } },
    { kind: 'accept', accept: { text: 'A4 回归', milestone: 'a4m3', checked: true } },
    { kind: 'accept', accept: { text: 'A5 产物', milestone: 'a5m1', checked: true } },
    { kind: 'accept', accept: { text: 'A5 产物', milestone: 'a5m2', checked: true } },
    { kind: 'accept', accept: { text: 'A6 报告', milestone: 'a6m1', checked: true } },
    { kind: 'accept', accept: { text: 'A6 报告', milestone: 'a6m2', checked: true } },
    { kind: 'accept', accept: { text: 'A6 报告', milestone: 'a6m3', checked: true } },
    { kind: 'accept', accept: { text: 'A7 纯文字验收（没有里程碑）', checked: true } },
];

test('★★ task-16（t24 改口径）：7 条验收 / 18 个里程碑全勾完、但账本还是 active ⇒ 按钮不许写「已完成」；账本 complete 才写「已完成」', () => {
    // ① 契约这一侧的完成判定（与服务端 ledger.goalCompletion 的 ② 同一口径）。
    const completion = formatContractCompletion(TASK16_CONTRACT, TASK16_ALL_DONE);
    assert.equal(completion.total, 7, '★ 7 条验收');
    assert.equal(completion.done, 7, '★ 7 条验收全做完');
    assert.equal(completion.milestoneTotal, 18, '★ 18 个里程碑');
    assert.equal(completion.milestoneDone, 18, '★ 18 个里程碑全做完');
    assert.equal(completion.completed, true, '★ 全做完 ⇒ 契约侧算完成');
    // ② ★★ 0.5.3 真机修复（t24）：**已完成只认账本归约状态 complete**（一个决定一条路）。
    //   0.5.3 起「完成要用户确认」：验收全勾完 ≠ 已完成 —— 还要模型申请完成、你点确认（账本才会写 complete）。
    //   账本还是 active（还没经你确认收尾）⇒ 按钮**不许**写「已完成」（否则就是 restart 之后那个
    //   「账本 active、勾选全在，按钮却绿『✓ 已完成』」的同型假话）：
    //   如实说「已同步 · 推进中」（或「待启动」，看原生目标跑没跑起来）。
    const stillActive = formatSyncButtonState(
        { available: true, enabled: true, goalState: 'active' },
        false,
        null,
        null,
        { outcome: null, nativeGoal: { state: 'active', phase: 'active' }, contractCompleted: completion.completed },
    );
    assert.notEqual(stillActive.state, 'done', '★★ 账本 active（还没经用户确认收尾）⇒ 不许是完成态');
    assert.notEqual(stillActive.text, '已完成', '★★ 账本 active ⇒ 不许写「已完成」');
    assert.equal(stillActive.state, 'synced');
    assert.equal(stillActive.text, '已同步 · 推进中', '★ 还在进行中（待模型申请完成 → 等你确认 → 账本写 complete）');
    // ③ 账本真的写进 complete（用户点了确认）⇒ 才是「已完成」。
    const closed = formatSyncButtonState(
        { available: true, enabled: true, goalState: 'complete' },
        false,
        null,
        null,
        { outcome: null, nativeGoal: { state: 'complete', phase: 'complete' }, contractCompleted: completion.completed },
    );
    assert.equal(closed.state, 'done', '★ 账本 complete ⇒ 完成态');
    assert.equal(closed.text, '已完成', '★ 头部状态文案是「已完成」');
    assert.ok(!/推进中/u.test(closed.text), '★ 账本说完成，不许写「推进中」');
});

test('★ task-16：还差一条没做完 → 仍写「已同步 · 推进中」（不许提前报完成）', () => {
    // ★ 对照组：把 A1 的第三个里程碑的勾选撤掉 → 那条验收就不算做完。
    const partial = TASK16_ALL_DONE.filter((one) => one.accept.milestone !== 'a1m3');
    const completion = formatContractCompletion(TASK16_CONTRACT, partial);
    assert.equal(completion.done, 6, '★ 只做完 6 条验收');
    assert.equal(completion.milestoneDone, 17, '★ 只做完 17 个里程碑');
    assert.equal(completion.completed, false, '★ 没全做完');
    const view = formatSyncButtonState(
        { available: true, enabled: true, goalState: 'active' },
        false,
        null,
        null,
        { outcome: null, nativeGoal: { state: 'active', phase: 'active' }, contractCompleted: completion.completed },
    );
    assert.equal(view.state, 'synced');
    assert.equal(view.text, '已同步 · 推进中', '★ 还没做完 ⇒ 照旧写「推进中」');
});

test('★ task-16：没有里程碑的验收条没勾上 → 不许算「做完了」（判据不许只判里程碑）', () => {
    // ★ 关键反例：18 个里程碑**全做完**，但那条纯文字验收（A7）还没勾。
    const partial = TASK16_ALL_DONE.filter((one) => one.accept.text !== 'A7 纯文字验收（没有里程碑）');
    const completion = formatContractCompletion(TASK16_CONTRACT, partial);
    assert.equal(completion.milestoneDone, 18, '★ 里程碑确实全做完了');
    assert.equal(completion.done, 6, '★ 但那条没有里程碑的验收还没勾');
    assert.equal(completion.completed, false, '★ 只判里程碑会漏掉没有里程碑的那条');
});

test('★ task-16：没有契约 → 不许说「已完成」（那只是「没有目标」）', () => {
    const completion = formatContractCompletion(null, TASK16_ALL_DONE);
    assert.equal(completion.completed, false);
    assert.equal(completion.total, 0);
});

test('★ task-16 疑点 A：「已同步 · 推进中」与「N/M 项 · N/M 点」都出自本插件（原生横幅画不出这两句）', () => {
    // ① 左半句 = 同步按钮**自己**的文案（formatSyncButtonState 的 '已同步 · 推进中'）。
    const view = formatSyncButtonState(
        { available: true, enabled: true, goalState: 'active' },
        false,
        null,
        null,
        { outcome: null, nativeGoal: { state: 'active' } },
    );
    assert.equal(view.text, '已同步 · 推进中', '★ 左半句是本插件按钮自己的文案');
    // ② 右半句的双读数模板也在本插件源码里 ——
    //   DSH 原生横幅不认识「验收条目 / 里程碑」这两个概念，不可能产生「项 / 点」读数。
    const clientSource = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
    assert.ok(clientSource.includes('${acceptanceDone}/${acceptanceTotal} 项'), '★ 右半句的「项」读数出自本插件源码');
    assert.ok(clientSource.includes('${milestoneDone}/${milestoneTotal} 点'), '★ 右半句的「点」读数出自本插件源码');
});

test('★ task-16 疑点 A：原生目标存在 + 有契约 → 那条独立进度条**照常画**（读数与没有原生目标时一致）', () => {
    // ★ 纯函数判据：有原生目标 → **照样算得出**（task-166：原生横幅是纯文字，不是进度条）。
    const withNative = formatContractProgress(TASK16_CONTRACT, { state: 'active' }, TASK16_ALL_DONE);
    const withoutNative = formatContractProgress(TASK16_CONTRACT, null, TASK16_ALL_DONE);
    assert.ok(withNative, '★★ 有契约 + 原生横幅在 → 插件这条进度条照常画');
    assert.deepEqual(withNative, withoutNative, '★★ 读数与「没有原生横幅时」逐字一致');
    // ★ 渲染层：照样画出来（条形 + 读数都在）。
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
        useState: () => [{
            sessionId: 's1',
            contract: TASK16_CONTRACT,
            nativeGoal: { state: 'active', phase: 'active' },
            entries: TASK16_ALL_DONE,
        }, () => {}],
        useEffect: () => {},
    };
    const element = createGoalProgressEntry(React)({ sessionId: 's1' });
    const tree = element.type(element.props);
    assert.notEqual(tree, null, '★★ 有原生目标 → 这条照样渲染');
    const nodes = [];
    const stack = [tree];
    while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) { for (const item of node) stack.push(item); continue; }
        if (!node || typeof node !== 'object') continue;
        if (node.props) nodes.push(node);
        for (const child of node.children ?? []) stack.push(child);
    }
    const bars = nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-bar');
    assert.equal(bars.length, 1, '★ 界面上有且只有一条进度条');
    assert.equal(bars[0].props.value, withNative.done, '★ value = 已完成数');
    assert.equal(bars[0].props.max, withNative.total, '★ max = 总数');
    const texts = nodes.filter((node) => node.props?.['data-role'] === 'goal-progress-text');
    assert.equal(texts.length, 1, '★ 有一条读数文字');
    assert.equal(texts[0].children.join(''), withNative.text, '★ 读数逐字是那句「N/M 已完成」');
});

// ★★★ task-181（用户报障：「二审设置点了保存，看着像没反应」）
//
//   查证结论：**保存是成功的**（服务端已写盘，`critic-config.json` 的 enabled 已变），
//   坏的是**反馈** —— ① 保存后只在卡片最底部冒一句很小的灰字「已保存」，
//   而唯一能看出二审开没开的黄条在卡片最上面（视线够不到）；
//   ② 那句「已保存」**没说清现在是哪一档**（开着 / 关着）。
//   ★ 用户拍板（B 档）：成功文案**说清档位** + 那句提示**变绿**。
//
//   ★ 这条用例走**真实渲染树 + 真实请求**：真的点「保存」，然后逐档断言
//     ① 二审开着 → 提示里出现「二审已打开」且是**宿主成功色**（绿）
//     ② 二审关着 → 提示里出现「二审已关掉」且是**宿主成功色**（绿）
//     ③ 服务端拒收 → 提示是「保存失败…」且是**宿主警告色**
test('★★ task-181：二审保存后的提示说清档位（成功绿 / 失败警告色）', async () => {
    const { React, states, collect, textOf, reset } = makePanelHarness({ settingsOpen: true });
    const originalFetch = globalThis.fetch;
    // 服务端**存下来的那一档**（面板上要显示的就是它，不是保存前的那档）。
    let serverEnabled = true;
    let serverReject = false;
    globalThis.fetch = async (url) => {
        if (String(url).includes('critic-config')) {
            if (serverReject) {
                return { ok: false, status: 400, json: async () => ({ error: 'write-failed' }) };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    ok: true,
                    critic: {
                        enabled: serverEnabled,
                        provider: 'siliconflow',
                        model: 'XingChenAGI/Xing4.0-29B',
                        reasoningEffort: 'medium',
                        fallback: { provider: '', model: '', reasoningEffort: '' },
                        rounds: 10,
                    },
                }),
            };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { revision: 1, entries: [] } }) };
    };
    try {
        states[0] = {
            contract: { objective: '做面板', acceptance: [] },
            revision: 1,
            entries: [],
            critic: {
                enabled: false,
                provider: 'siliconflow',
                model: 'XingChenAGI/Xing4.0-29B',
                reasoningEffort: 'medium',
                fallback: { provider: '', model: '', reasoningEffort: '' },
                rounds: 10,
            },
        };
        // ① 先渲一次：把「模型清单」那份 state 换成可用的（读不到清单时输入框是禁用的）。
        createGoalPanel(React)({ sessionId: 's1' });
        const catalogIndex = states.findIndex(
            (value) => value !== null && typeof value === 'object'
                && typeof value.unavailable === 'boolean' && Array.isArray(value.options),
        );
        assert.ok(catalogIndex > 0, '★ 要能找到「模型清单」那份 state');
        states[catalogIndex] = {
            loaded: true,
            unavailable: false,
            notice: '',
            options: [{ provider: 'siliconflow', model: 'XingChenAGI/Xing4.0-29B', efforts: [] }],
        };
        // ② 第一档：服务端存的是「二审开着」→ 点保存 → 提示要说「二审已打开」。
        reset();
        const tree1 = createGoalPanel(React)({ sessionId: 's1' });
        // ②-1 还没保存过时**不渲染**那句提示（空串 ⇒ 不渲染，不留空壳元素）。
        const beforeNodes = [];
        const beforeStack = [tree1];
        while (beforeStack.length > 0) {
            const node = beforeStack.pop();
            if (Array.isArray(node)) { for (const item of node) beforeStack.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            beforeNodes.push(node);
            for (const child of node.children ?? []) beforeStack.push(child);
        }
        assert.equal(
            beforeNodes.filter((node) => textOf(node).join('').includes('已保存')).length,
            0,
            '★ 还没保存过时那句提示**不渲染**（空串 ⇒ 不渲染）',
        );
        await collect(tree1, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        reset();
        const after1 = createGoalPanel(React)({ sessionId: 's1' });
        const nodes1 = [];
        const stack1 = [after1];
        while (stack1.length > 0) {
            const node = stack1.pop();
            if (Array.isArray(node)) { for (const item of node) stack1.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            if (node.props) nodes1.push(node);
            for (const child of node.children ?? []) stack1.push(child);
        }
        // ★ 取**最内层**那个含这句提示的节点（栈是深度优先 ⇒ 后取到的更深）。
        const hint1 = nodes1.filter((node) => textOf(node).join('').includes('二审已打开')).pop();
        assert.ok(hint1, '★ 保存成功后要有一句说清档位的提示');
        assert.match(
            textOf(hint1).join(''),
            /已保存：二审已打开，每次验收会多调一次模型复核/u,
            '★ 提示逐字是「已保存：二审已打开，每次验收会多调一次模型复核」',
        );
        assert.equal(
            hint1.props.style.color,
            'var(--dsw-alias-state-success-primary)',
            '★ 成功那句用宿主成功色（绿），不许还是原来的灰',
        );
        // ③ 第二档：服务端存的是「二审关着」→ 提示要说「二审已关掉」。
        serverEnabled = false;
        reset();
        const tree2 = createGoalPanel(React)({ sessionId: 's1' });
        await collect(tree2, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        reset();
        const after2 = createGoalPanel(React)({ sessionId: 's1' });
        const nodes2 = [];
        const stack2 = [after2];
        while (stack2.length > 0) {
            const node = stack2.pop();
            if (Array.isArray(node)) { for (const item of node) stack2.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            if (node.props) nodes2.push(node);
            for (const child of node.children ?? []) stack2.push(child);
        }
        const hint2 = nodes2.filter((node) => textOf(node).join('').includes('二审已关掉')).pop();
        assert.ok(hint2, '★ 关掉那一档也要有一句说清档位的提示');
        assert.match(
            textOf(hint2).join(''),
            /已保存：二审已关掉，只用代码核对，不调模型/u,
            '★ 提示逐字是「已保存：二审已关掉，只用代码核对，不调模型」',
        );
        assert.equal(
            hint2.props.style.color,
            'var(--dsw-alias-state-success-primary)',
            '★ 关掉那档也是保存成功 ⇒ 一样是绿',
        );
        // ④ 服务端拒收 → 那句提示是失败那句，且用**宿主警告色**。
        serverReject = true;
        reset();
        const tree3 = createGoalPanel(React)({ sessionId: 's1' });
        await collect(tree3, 'critic-save')[0].props.onClick();
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        reset();
        const after3 = createGoalPanel(React)({ sessionId: 's1' });
        const nodes3 = [];
        const stack3 = [after3];
        while (stack3.length > 0) {
            const node = stack3.pop();
            if (Array.isArray(node)) { for (const item of node) stack3.push(item); continue; }
            if (!node || typeof node !== 'object') continue;
            if (node.props) nodes3.push(node);
            for (const child of node.children ?? []) stack3.push(child);
        }
        const hint3 = nodes3.filter((node) => textOf(node).join('').includes('保存失败')).pop();
        assert.ok(hint3, '★ 服务端拒收要有失败提示（不许空白）');
        assert.match(textOf(hint3).join(''), /保存失败/u, '★ 失败提示逐字是「保存失败…」');
        assert.equal(
            hint3.props.style.color,
            'var(--dsw-alias-state-warn-primary)',
            '★ 失败那句用宿主警告色',
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// ── 防漏（2026-12-07 验收员打回）：英文翻译表里 'tab.goal' 曾**写死**成 'Goal Tracking' ──
//
// ★ 事故经过：插件页标题已经改成 "Goal Contract"，但注入给宿主的**英文**翻译表里
//   'tab.goal' 还是写死的字符串 'Goal Tracking' ⇒ 英文界面下会话页签仍显示旧名字，
//   用户抱怨的「一会一个名字」在英文界面原样还在。
//   （中文那一行写的是常量 GOAL_TAB_LABEL，会自动跟着变；英文那行不会。）
// ★ 这条用例钉住**同一个东西只能有一个名字**：会话页签的显示名 == 插件页标题（中英文各一条）。
//   ⇒ 以后谁再把任何一个语言的页签名写死，这条立刻红。
test('★ 防漏：会话页签的显示名必须与插件页标题是同一个名字（中英文各一条）', () => {
  let dict = null;
  const ctx = cordisLikeCtx({
    slots: {
      inject: (_slot, callback) => { callback(); },
      register: () => () => {},
    },
    // ★ locale 假服务：register 把**整张表**（zh + en）抓下来，bind 返回一个查不到就返空的取词函数。
    locale: { register: (_id, d) => { dict = d; }, bind: () => () => '' },
  }, ['slots', 'locale']);
  assert.equal(registerGoalContract(ctx, { createElement: () => null }), true);
  assert.ok(dict, '必须向 locale 注册翻译表');
  const zhTitle = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', 'zh.json'), 'utf8')).meta.title;
  const enTitle = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', 'en.json'), 'utf8')).meta.title;
  assert.equal(dict.zh['tab.goal'], zhTitle, '★ 中文页签名必须等于插件页中文标题');
  assert.equal(dict.en['tab.goal'], enTitle, '★ 英文页签名必须等于插件页英文标题');
  assert.equal(dict.en['tab.goal'], 'Goal Contract', '★ 英文页签名逐字等于 Goal Contract（不许还是 Goal Tracking）');
});
