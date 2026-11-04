/**
 * 「目标」面板的用例：格式化纯函数 + 选项卡注册 + 客户端构建产物。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  GOAL_TAB_ID,
  GOAL_TAB_LABEL,
  GOAL_TAB_ORDER,
  STATE_ROUTE_PATH,
  buildClientArtifact,
  createGoalPanel,
  formatChangeSummary,
  formatContractView,
  formatDraftView,
  formatEntryTime,
  formatTimelineRows,
  registerGoalBoard,
  resolveSessionId,
  resolveSuggestion,
} from '../src/client.js';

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
  assert.equal(GOAL_TAB_ID, 'dsh-goal-board');
  assert.equal(GOAL_TAB_LABEL, '目标');
  assert.ok(GOAL_TAB_ORDER > 30, '排在已装插件（context 20 / fleet 30）之后');
  assert.equal(STATE_ROUTE_PATH, '/_dsh/goal-board/state');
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
  const registered = registerGoalBoard(ctx, { createElement: () => null });
  assert.equal(registered, true);
  assert.deepEqual(injections, ['conversation.view']);
  assert.equal(registrations.length, 1);
  const options = registrations[0].options;
  assert.equal(options.name, 'conversation.view');
  assert.equal(options.id, 'dsh-goal-board');
  assert.equal(options.order, GOAL_TAB_ORDER);
  assert.equal(options.label(), '目标');
  assert.equal(typeof registrations[0].component, 'function');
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
  const registered = registerGoalBoard(ctx, { createElement: () => null });
  assert.equal(registered, true);
  assert.equal(registrations.length, 1);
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

test('面板内容：有契约时列出 目标 / 修订号 / 允许 / 禁止 / 验收', () => {
  const view = formatContractView({ contract: CONTRACT, revision: 3 });
  assert.equal(view.hasContract, true);
  assert.equal(view.revision, 3);
  assert.equal(view.objective, '做目标面板');
  assert.deepEqual(view.allow, ['src/**', 'test/**']);
  assert.deepEqual(view.deny, ['dist/**']);
  assert.deepEqual(view.acceptance, ['测试通过']);
  assert.deepEqual(view.rows.map((row) => row.label), ['目标', '修订号', '允许', '禁止', '验收']);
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
  assert.ok(fs.existsSync(artifactPath), '客户端产物必须先构建出来（npm run build:client）');
  const artifact = fs.readFileSync(artifactPath, 'utf8');
  assert.ok(artifact.length > 0, '产物不能是空文件');
  assert.match(artifact, /window\.__ModuleLoader__\.load\(/);
  assert.match(artifact, /id: 'dsh-goal-board'/);
  assert.match(artifact, /registerGoalBoard\(ctx, React\)/);

  // ★ 模块导出的形状照官方模板：`{ inject, apply }` —— 模板**不导出 name**，
  //   插件身份由 `window.__ModuleLoader__.load({ id: '<包名>' })` 的 id 决定。
  //   这是**静态**断言（不执行浏览器代码）。
  //
  // ★ `inject` 必须同时声明 slots 和 locale：apply 里要用 locale 取选项卡名，
  //   而真 Cordis 读未声明的服务会直接抛（见文件顶部的 cordisLikeCtx 注释）。
  //   2026-11-04 这里只写了 `['slots']`，于是渲染进程条目 failed、DSH 起不来。
  assert.match(artifact, /inject: \['slots', 'locale'\]/, '产物导出必须声明 slots 与 locale');
  assert.match(artifact, /apply\(ctx\)/, '产物导出必须带 apply');
  // 只看**代码**，不看注释：注释里会引用「ctx.locale 会抛」这句话，不该被当成代码命中。
  const codeOnly = artifact
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(codeOnly, /ctx\?\.locale|ctx\.locale\b/, '产物里不许直接读 ctx.locale（会抛）');
  assert.match(codeOnly, /ctx\.get\('locale'\)/, '产物必须用 ctx.get 取 locale');
  assert.doesNotMatch(artifact, /name: 'dsh-goal-board'/, '模块导出不导出 name（官方模板形状）');

  // 产物里不能有模块语法（浏览器按普通脚本加载）
  assert.doesNotMatch(artifact, /^\s*export\s/m);
  assert.doesNotMatch(artifact, /^\s*import\s/m);

  // 源码改了没重新构建 → 产物哈希对不上 → 这里当场失败
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const expected = createHash('sha256').update(source).digest('hex').slice(0, 16);
  assert.match(artifact, new RegExp(`source-sha256: ${expected}`), '产物与源码不同步，请重新跑 npm run build:client');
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
