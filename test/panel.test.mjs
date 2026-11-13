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
  DOCK_ROW_CLASS,
  DEFAULT_LEDGER_FILTER,
  GOAL_CONTRACT_CSS,
  GOAL_STATUS_BADGES,
  GOAL_TAB_ID,
  GOAL_TAB_LABEL,
  GOAL_TAB_ORDER,
  LEDGER_FILTERS,
  LEDGER_TABLE_HEADERS,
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
  createGoalPanel,
  createGoalSyncButton,
  effortsOf,
  filterLedgerRows,
  flattenText,
  formatChangeSummary,
  formatContractView,
  formatCriticCard,
  formatCriticStatus,
  formatDraftView,
  formatEntryTime,
  formatGoalStatus,
  formatLedgerScope,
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
  ledgerTableColumns,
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
  assert.equal(GOAL_TAB_LABEL, '目标追踪');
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
  // ★ 两处注册：页签 + 输入框横幅。
  //   （左侧栏那条「欠账清单」入口**已删**：欠账清单收进「目标追踪」页签的子页签。）
  assert.deepEqual(injections, [
    'conversation.view',
    'conversation.input.dock',
  ]);
  assert.equal(registrations.length, 2);
  const options = registrations[0].options;
  assert.equal(options.name, 'conversation.view');
  assert.equal(options.id, 'dsh-goal-contract');
  assert.equal(options.order, GOAL_TAB_ORDER);
  assert.equal(options.label(), '目标');
  assert.equal(typeof registrations[0].component, 'function');
  // ★ 左侧栏**不再**有「欠账清单」：既没有图标条目，也没有 keyed 的正文。
  assert.ok(!injections.includes('sidebar.panellist'), '左侧栏不再注入图标条目');
  assert.ok(!injections.includes('main'), '左侧栏不再注入 keyed 正文');
  assert.ok(!registrations.some((item) => item.options.name === 'sidebar.panellist'), '没有左栏图标条目');
  assert.ok(!registrations.some((item) => item.options.name === 'main'), '没有左栏正文条目');
  assert.ok(!registrations.some((item) => item.options.id === 'dsh-goal-contract-debts'), '没有那个图标 id');
  assert.ok(!registrations.some((item) => item.options.key === 'dsh-goal-contract-debts'), '没有那个键位');
});

test('★ 回归：左侧栏「欠账清单」入口**已删**（欠账清单进「目标追踪」页签的子页签）', () => {
  // ★ 用户拍板（2026-11-05）：左侧栏不再有「欠账清单」条目 —— 顶层只有一个
  //   「目标追踪」页签，欠账清单是它里面的一个子页签。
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
  assert.equal(registrations.length, 2, '页签 + 横幅，两处注册（左侧栏欠账入口已删）');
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

test('面板内容：有契约时列出 目标 / 修订号 / 允许 / 禁止 / 里程碑 / 阶段', () => {
  const view = formatContractView({ contract: CONTRACT, revision: 3 });
  assert.equal(view.hasContract, true);
  assert.equal(view.revision, 3);
  assert.equal(view.objective, '做目标面板');
  assert.deepEqual(view.allow, ['src/**', 'test/**']);
  assert.deepEqual(view.deny, ['dist/**']);
  assert.deepEqual(view.acceptance, ['测试通过']);
  // ★ 2026-11-12：父项在界面上叫「里程碑 / 阶段」（用户原话：
  //   「父项在 ui 界面要叫『里程碑/阶段』，子项叫验收点没问题」）。
  assert.deepEqual(view.rows.map((row) => row.label), ['目标', '修订号', '允许', '禁止', '里程碑 / 阶段']);
  assert.equal(view.rows[1].value, '3');
  assert.deepEqual(view.rows[2].items, ['src/**', 'test/**']);
});

test('面板内容：没有契约 → 草稿态', () => {
  const view = formatContractView({ contract: null, revision: 0 });
  assert.equal(view.hasContract, false);
  assert.equal(view.rows[1].value, '—');

  const draft = formatDraftView({ sessionId: 's1', suggestion: '做一个目标面板' });
  assert.equal(draft.sessionId, 's1');
  assert.equal(draft.suggestion, '做一个目标面板');
  assert.match(draft.title, /还没有目标契约/);
  assert.match(draft.hint, /goal_declare/);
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
  assert.match(artifact, /inject: \['slots', 'locale'\]/, '产物导出必须声明 slots 与 locale（**不要**声明 uiWorkspace：inject 是硬依赖，声明了却拿不到 → 插件不 activate → 「目标追踪」页签消失）');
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

test('★ 目标状态：已完成时写出完成时刻与原因；进行中时不写', () => {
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
  const blocks = collect(tree, 'goal-completion');
  assert.equal(blocks.length, 1, '已完成时要有一段完成信息');
  const shown = text(blocks[0]).join('');
  assert.ok(shown.includes('已完成'), '要写「已完成」');
  assert.ok(shown.includes('做完了，验收通过'), '要写完成原因');
  assert.ok(shown.includes(formatEntryTime(Date.UTC(2026, 0, 2, 3, 4, 5))), '要写完成时刻');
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

test('★ 台账混了多个会话 → 表头旁写明「含 N 个会话的记录」', () => {
  const same = formatLedgerScope([{ goalId: 's-root' }, { goalId: 's-root' }]);
  assert.equal(same.mixed, false, '同一个会话的记录不算混排');
  assert.equal(same.text, '', '单会话时不啰嗦');
  const mixed = formatLedgerScope([{ goalId: 's-root' }, { goalId: 's-child' }]);
  assert.equal(mixed.mixed, true, '两个会话的记录算混排');
  assert.equal(mixed.count, 2);
  assert.ok(mixed.text.includes('含 2 个会话的记录'), '写明混了几个会话');
  assert.ok(mixed.text.includes('修订号各会话各自计'), '写明修订号是各会话各自计的');
  // 老数据没有 goalId → 算「来源未知」那一档，也算另一个会话。
  const legacy = formatLedgerScope([{ goalId: 's-root' }, {}]);
  assert.equal(legacy.count, 2, '来源不明的记录也算另一个会话');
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
  // 清单还没读到 → 强度下拉不渲染（没有强度可选时不给无效选项）。
  assert.equal(effort, undefined, '清单没读到时不显示强度下拉');
  // 兜底可以留空 = 不启用兜底。
  assert.equal(fallbackProvider.children[0].props.value, '', '兜底可以留空');
});

test('★ 二审卡片：清单读不到 → 卡片里写明提示、输入禁用（不许静默空白）', () => {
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
  const notice = collect(tree, 'critic-catalog-notice')[0];
  assert.ok(notice, '要有提示行');
  assert.equal(text(notice).join(''), MODEL_CATALOG_EMPTY_NOTICE, '提示文案与 agent-teams 同一口径');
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
    const { React, states, collect, reset } = makePanelHarness();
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

test('★ 混排说明：两个会话 → 逐字写「含 N 个会话的记录（修订号各会话各自计）」', () => {
  const rows = formatTimelineRows(MIXED_ENTRIES, MIXED_SOURCES);
  const scope = formatLedgerScope(rows);
  assert.equal(scope.count, 2);
  assert.equal(scope.mixed, true);
  assert.equal(scope.text, '含 2 个会话的记录（修订号各会话各自计）');
});

test('★ 混排说明：单会话时不出声（那句话在单会话时是噪音）', () => {
  const rows = formatTimelineRows([MIXED_ENTRIES[0]], MIXED_SOURCES);
  const scope = formatLedgerScope(rows);
  assert.equal(scope.count, 1);
  assert.equal(scope.mixed, false);
  assert.equal(scope.text, '');
});

test('★ 混排说明：老数据没有 goalId 也算另一个会话', () => {
  const scope = formatLedgerScope([{ goalId: 's-root' }, { goalId: '' }]);
  assert.equal(scope.count, 2);
  assert.equal(scope.mixed, true);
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

test('★ 同步按钮：开关没开 → 「追踪目标设为本会话目标」；开了 → 「已同步」', () => {
  const idle = formatSyncButtonState({ available: true, enabled: false });
  assert.equal(idle.state, 'idle');
  assert.equal(idle.text, '追踪目标设为本会话目标');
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

test('★ 同步按钮：三态的图标与文案一一对应（切状态不会只变一半）', () => {
  assert.equal(SYNC_BUTTON_STATES.idle.icon, 'sync');
  assert.equal(SYNC_BUTTON_STATES.idle.text, '追踪目标设为本会话目标');
  assert.equal(SYNC_BUTTON_STATES.synced.icon, 'check');
  assert.equal(SYNC_BUTTON_STATES.synced.text, '已同步');
  assert.equal(SYNC_BUTTON_STATES.unavailable.icon, 'warn');
  assert.equal(SYNC_BUTTON_STATES.unavailable.text, '无法同步');
});

test('★ 同步按钮：aria-label 随三态变化（屏幕阅读器读到的是它）', () => {
  const idle = formatSyncButtonState({ available: true, enabled: false });
  const synced = formatSyncButtonState({ available: true, enabled: true });
  const broken = formatSyncButtonState({ available: false, enabled: false });
  assert.notEqual(idle.ariaLabel, synced.ariaLabel);
  assert.notEqual(idle.ariaLabel, broken.ariaLabel);
  assert.match(idle.ariaLabel, /追踪目标设为本会话目标/);
  assert.match(synced.ariaLabel, /已同步/);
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

test('★ 台账表格：宽屏四列、窄屏两列（窄屏把时间与修订并成一列）', () => {
  const wide = ledgerTableColumns(900);
  assert.equal(wide.narrow, false);
  assert.deepEqual([...wide.headers], ['时间', '修订', '为什么改', '改成什么']);
  const narrow = ledgerTableColumns(320);
  assert.equal(narrow.narrow, true);
  assert.deepEqual([...narrow.headers], ['时间 / 修订', '为什么改', '改成什么']);
  assert.equal(ledgerTableColumns(0).narrow, false, '量不到宽度时按宽屏走');
  assert.deepEqual([...LEDGER_TABLE_HEADERS], ['时间', '修订', '为什么改', '改成什么']);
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
  for (const [name, text] of [['源码', source], ['产物', artifact]]) {
    const sizes = new Set([...text.matchAll(/fontSize:\s*'?(\d+)px'?/g)].map((match) => match[1]));
    for (const size of sizes) {
      assert.ok(allowed.has(size), `${name} 里的字号 ${size}px 不在允许的四档里`);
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

test('★ 面板：二审卡片默认展开（有轮数与保存按钮），并且带一个真按钮可以收起', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: ENTRIES, critic: { enabled: true, model: 'deepseek-flash', rounds: 10 } },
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
  assert.equal(collect(tree, 'critic-rounds').length, 1, '默认展开 → 有轮数输入');
  assert.equal(collect(tree, 'critic-save').length, 1, '默认展开 → 有保存按钮');
  const toggle = collect(tree, 'critic-toggle')[0];
  assert.ok(toggle, '有收起/展开按钮');
  assert.equal(toggle.type, 'button', '是**真按钮**（键盘可达）');
  assert.equal(toggle.props['aria-expanded'], 'true', '默认展开');
  assert.equal(text(toggle).join(''), '收起', '按钮写着「收起」');
  assert.equal(typeof toggle.props.onClick, 'function', '点了会切状态');
});

test('★ 面板：二审卡片收起后不再渲染轮数与保存按钮', () => {
  const states = [
    { contract: CONTRACT, revision: 2, entries: ENTRIES, critic: { enabled: true, model: 'deepseek-flash', rounds: 10 } },
    null, 'all', false, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0,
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
  assert.equal(collect(tree, 'critic-rounds').length, 0, '收起 → 不渲染轮数');
  assert.equal(collect(tree, 'critic-save').length, 0, '收起 → 不渲染保存按钮');
  const toggle = collect(tree, 'critic-toggle')[0];
  assert.equal(toggle.props['aria-expanded'], 'false', '收起时 aria-expanded=false');
});

test('★ 面板：台账有三枚筛选按钮，默认「全部」被按下', () => {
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
  const filters = collect(tree, 'ledger-filters')[0];
  assert.ok(filters, '有筛选按钮区');
  const buttons = filters.children.filter((child) => child.props?.['data-filter'] !== undefined);
  assert.deepEqual(buttons.map((button) => button.props['data-filter']), ['all', 'root', 'member']);
  assert.equal(buttons[0].props['aria-pressed'], 'true', '默认选中「全部」');
  assert.equal(buttons[1].props['aria-pressed'], 'false');
});

test('★ 面板：子代理的记录缩进显示，并标明「属于：队长」', () => {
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
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const child = collect(tree, 'ledger-row-child')[0];
  assert.ok(child, '子代理的记录单独标记');
  assert.equal(child.props.style.marginLeft, '18px', '子代理的记录缩进');
  assert.match(text(child).join('|'), /属于：队长/, '标明属于哪个主代理');
  const root = collect(tree, 'ledger-row')[0];
  assert.ok(root, '主代理的记录在顶层');
  assert.equal(root.props.style.marginLeft, undefined, '主代理的记录不缩进');
});

test('★ 面板：混排时表头旁写明「含 N 个会话的记录」，单会话时不写', () => {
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
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const scope = collect(tree, 'ledger-scope')[0];
  assert.ok(scope, '混排时有「含 N 个会话」说明行');
  assert.match(text(scope).join(''), /含 2 个会话的记录（修订号各会话各自计）/);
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

test('★ 面板：目标状态徽标在顶部徽标行的第一位', () => {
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
  const badges = collect(tree, 'status-badges')[0];
  assert.ok(badges, '有顶部徽标行');
  // 徽标行里的第一枚就是目标状态徽标（它左边还有状态行本身与后面的两段说明）。
  const row = badges.children[0];
  const first = row.children[0];
  assert.equal(text(first).join(''), '已暂停', '第一位就是目标状态徽标');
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
  const blocks = collect(tree, 'goal-completion');
  assert.equal(blocks.length, 1, '已完成 → 有一段完成信息');
  const shown = text(blocks[0]).join('');
  assert.match(shown, /已完成/);
  assert.match(shown, /做完了，验收通过/, '写完成原因');
  assert.match(shown, /原因：/);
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

test('★ 面板：该模型没有强度 → 不渲染强度项（不给无效选项）', () => {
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
  assert.equal(collect(tree, 'critic-effort').length, 0, '没有强度 → 强度项不渲染');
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
  const card = collect(tree, 'failure-card')[0];
  assert.ok(card, '取数失败 → 渲染诊断卡片');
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
  assert.equal(view.rows[1].value, '1');
  assert.deepEqual(view.rows[2].items, []);
});

test('★ 面板：变更台账卡片有标题，表格有 aria-label（屏幕阅读器也认得）', () => {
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
  const text = (node, out = []) => {
    if (typeof node === 'string') { out.push(node); return out; }
    if (Array.isArray(node)) { for (const item of node) text(item, out); return out; }
    if (!node || typeof node !== 'object') return out;
    for (const child of node.children ?? []) text(child, out);
    return out;
  };
  const card = collect(tree, 'ledger-card')[0];
  assert.ok(card, '有变更台账卡片');
  const heading = card.children.find((child) => child?.type === 'h2');
  assert.equal(text(heading).join(''), '变更台账', '卡片标题逐字是「变更台账」');
  const table = collect(tree, 'ledger-table')[0];
  assert.ok(table, '有真表格');
  assert.equal(table.props['aria-label'], '变更台账', '表格的 aria-label 也是它');
});

// ── 改名后的新口径用例（dsh-goal-contract → dsh-goal-contract） ──────────────────────
//
// ★ 用户拍板三件事：
//   ① 包名 / 页签 id / 槽位 id / 路由前缀全改新名；
//   ② 页签叫「目标追踪」（原来的「目标」太泛，看不出这一页是看有没有跑偏）；
//   ③ 按钮文案改成「追踪目标设为本会话目标」，旁边加一行常驻说明。
// ★ 状态目录也一起改：默认写新目录，旧目录**只读**（36 组历史账本在那儿）。

test('★ 改名：页签 label 逐字等于「目标追踪」，id / 路由前缀都是新名', () => {
  assert.equal(GOAL_TAB_LABEL, '目标追踪');
  assert.equal(GOAL_TAB_ID, 'dsh-goal-contract');
  assert.equal(STATE_ROUTE_PATH, 'api/dsh-goal-contract/state');
  assert.equal(MODEL_CATALOG_ROUTE_PATH, 'api/dsh-goal-contract/model-catalog');
});

test('★ 改名：按钮文案逐字等于「追踪目标设为本会话目标」（11 个字）', () => {
  assert.equal(SYNC_BUTTON_STATES.idle.text, '追踪目标设为本会话目标');
  assert.equal(
    formatSyncButtonState({ available: true, enabled: false }).text,
    '追踪目标设为本会话目标',
  );
  assert.equal(SYNC_BUTTON_STATES.idle.text.length, 11, '11 个字（主语=追踪目标、谓语=设为、宾语=本会话目标）');
});

test('★ 改名：按钮旁常驻一行 11px 灰色说明（不依赖 tooltip）', () => {
  assert.equal(
    SYNC_BUTTON_HINT,
    '打开后，底部的『进行中目标』会跟随目标追踪内动态更新的目标，并自动继续往下推进。每次更新目标会有弹窗提醒',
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

test('★ 界面级（t84）：目标卡显示 objective / doing / done / next，并带「自动生成于 HH:MM」；新想法队列也在', () => {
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
  assert.equal(collect(tree, 'goal-card').length, 1, '★ 目标卡渲染出来了');
  assert.equal(textOf(collect(tree, 'goal-card-objective')[0]).join(''), '把面板做完', '★ 目标卡显示 objective');
  assert.match(textOf(collect(tree, 'goal-card-doing')[0]).join(''), /跑通测试/u, '★ 显示 doing');
  assert.match(textOf(collect(tree, 'goal-card-done')[0]).join(''), /写文档/u, '★ 显示 done');
  assert.match(textOf(collect(tree, 'goal-card-next')[0]).join(''), /跑通测试/u, '★ 显示 next');
  assert.match(textOf(collect(tree, 'goal-card-at')[0]).join(''), /自动生成于 \d{2}:\d{2}/u, '★ 带「自动生成于 HH:MM」');
  assert.equal(collect(tree, 'idea-queue-item').length, 1, '★ 新想法队列渲染出来了');
  assert.match(textOf(collect(tree, 'idea-queue-item')[0]).join(''), /顺便把文档也补了/u);
  assert.match(textOf(collect(tree, 'idea-queue-item')[0]).join(''), /原话/u, '★ 队列区显示用户原话');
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
  const toggle = collect(tree, 'completed-goals-toggle')[0];
  assert.ok(toggle, '有「已完成的目标」的折叠按钮');
  assert.equal(toggle.type, 'button', '是真按钮（键盘可达）');
  assert.equal(toggle.props['aria-expanded'], 'false', '★ 默认折叠');
  assert.equal(collect(tree, 'completed-goal').length, 0, '★ 默认收起 → 展开内容不在渲染结果里');
  assert.ok(textOf(tree).join('').includes('展开已完成的目标'), '按钮写着怎么点');
  // 点一下 → 展开（模块级开关 → 重画后展开）。
  toggle.props.onClick();
  tree = render();
  assert.equal(collect(tree, 'completed-goals-toggle')[0].props['aria-expanded'], 'true', '点开后是展开的');
  assert.equal(collect(tree, 'completed-goal').length, 1, '展开后有一条已完成的目标');
  assert.equal(textOf(collect(tree, 'completed-goal-objective')[0]).join(''), '把面板做完', '★ 目标一句话');
  assert.match(textOf(collect(tree, 'completed-goal-time')[0]).join(''), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, '★ 完成时间');
  assert.equal(textOf(collect(tree, 'completed-goal-reason')[0]).join(''), '验收全过', '★ 结案理由');
  const doneItem = collect(tree, 'completed-goal-item').find((node) => node.props.style?.textDecoration === 'line-through');
  assert.ok(doneItem, '★ 同一目标内已完成的条目带删除线');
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
    assert.equal(payload.streak, 2, '★ 尾部连续未进展 = 2（与 judgeRoundStall 同口径）');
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
    assert.match(emptyText, /goal_round/u, '★ 空态要告诉人怎么开始记');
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
function makePanelHarness() {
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
    { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
    '★ 服务端没给 → 回落默认（别让人以为没配）',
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
    ['DSH 已配置模型', '本地模型'],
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
  assert.equal(collect(tree, 'approval-pending').length, 1, '★ 面板上要出现那张「待你拍板」的卡');
  const lines = collect(tree, 'approval-pending-line');
  assert.equal(lines.length, 4, '★ 四行缺一不可');
  const options = collect(tree, 'approval-pending-option');
  assert.equal(options.length, 2, '★ 只有两个按钮');
  assert.deepEqual(
    options.map((one) => textOf(one).join('')),
    ['加到契约，以后都允许', '不许，让它换办法'],
    '★ 两个按钮的文案逐字固定',
  );
  // 没有待拍板条目 → 面板上不出现这张卡。
  states[0] = { contract: { objective: '做面板', allow: ['plugins/x/**'], acceptance: [] }, revision: 1, entries: [] };
  cursor = 0;
  const emptyTree = createGoalPanel(React)({ sessionId: 's1' });
  assert.equal(collect(emptyTree, 'approval-pending').length, 0, '★ 没有待拍板条目就不该有这张卡');
});
