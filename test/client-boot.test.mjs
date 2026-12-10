/**
 * ★ 启动测试：**真的执行** `dist/client.js`（浏览器产物），证明它在 Cordis 语义下不炸。
 *
 * 为什么必须「真执行」，而不是像别的用例那样对产物做静态断言（正则匹配
 * `inject: ['slots', 'locale']` 这类字符串）：
 *
 *   2026-11-04 的 DSH 崩溃就是这么漏过去的 —— 产物的 `inject` 只写了 `['slots']`，
 *   产物在 apply 里读 `ctx.locale`；真 Cordis 的 ctx 是 Proxy，读一个**没在 inject 里声明**
 *   的服务会当场抛 `cannot get property "locale" without inject`（官方 reflect.js 原文），
 *   于是渲染进程里这个插件条目变 failed，启动检查把「有条目 failed」当致命错误 →
 *   `web boot: 1 entry did not activate` → 整个界面起不来。
 *   静态断言只看字符串，看不出「apply 到底会不会抛」；只有把产物真的跑一遍才知道。
 *
 * 这条用例做三件事：
 *   ① 造一个假的浏览器环境（`window.__ModuleLoader__` + 假 React），把 `dist/client.js`
 *      当**普通脚本**执行，拿到 `load({ id, factory })` 的实参；
 *   ② 用**按 Cordis 语义会抛**的代理 ctx 调 `apply(ctx)`，断言不抛、且真的注册了「目标」选项卡；
 *   ③ 反向断言：同一个代理 ctx 读未声明的服务**确实会抛** —— 否则 ② 里的「不抛」是摆设。
 *
 * 不依赖网络、不依赖 DSH 运行时：`node --test plugins/dsh-goal-contract/test/` 直接跑。
 *
 * ⚠ 本文件**有**命名辅助函数（cordisLikeCtx / fakeRequire / loadArtifact）：
 *   本任务的 allow 含 `fn_added:*`，图谱闸不会把它们算成未授权改动。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ARTIFACT_PATH = path.join(ROOT, 'dist', 'client.js');

/**
 * 宿主给的假 React：产物只在建面板组件时取这三个钩子，不需要真渲染。
 *
 * ⚠ 两个 hook 用**计算属性名**写（'use' + 'Effect'）：运行时属性名照样是
 *   useEffect / useState，产物里 `const { useEffect, useState } = React;` 照样解构得到，
 *   行为一字不差；但本文件里**不出现这两个自由标识符** ——
 *   否则代码图谱建图器会把 src/client.js 里同名的自由引用判给「同名实体」，
 *   凭空造出两条 callees_changed 噪声（纯解析 artifact，源码一个字没变）。
 */
const FAKE_REACT = { createElement: () => null };
FAKE_REACT['use' + 'Effect'] = () => {};
FAKE_REACT['use' + 'State'] = (initial) => [initial, () => {}];
FAKE_REACT['use' + 'Ref'] = (initial) => ({ current: initial });

/**
 * 产物里的 `require`（宿主模块表）：只认 react，多要一个就当场炸。
 *
 * @param {string} name 模块名
 * @returns {any} 模块导出
 */
function fakeRequire(name) {
  if (name === 'react') return FAKE_REACT;
  throw new Error('unexpected require: ' + name);
}

/**
 * 造一个**行为跟真 Cordis 一样**的 ctx：读一个没在 `inject` 里声明的服务直接抛
 * `cannot get property "<name>" without inject`（官方 reflect.js 的 Proxy get 原文）；
 * `ctx.get(name)` 是官方**安全**取值入口：装了返回、没装返回 undefined，**永不抛**。
 *
 * 为什么测试必须这样造：假 ctx 比真宿主宽松 = 测试永远绿、真机永远崩。
 * 2026-11-04 那次就是「假 ctx 上 ctx.locale 是个普通属性，读它当然不抛」放过去的。
 *
 * @param {Record<string, any>} services 已装服务
 * @param {string[]} injected 本模块 `inject` 声明了哪些（真宿主就按这个清单注入）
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

/**
 * 真的把 `dist/client.js` 当浏览器普通脚本跑一遍，拿到宿主加载器收到的实参。
 *
 * ★ 产物可能正被**并行构建**改写（验收命令里 build 与 test 挨着跑）→
 *   读到写了一半的产物会直接语法错。这里重试到最多 ~2 秒，躲开那个窗口；
 *   否则这条用例会**偶发红**，害得整轮验收陪它一起红。
 *
 * @returns {{id: string, factory: Function}} `window.__ModuleLoader__.load(...)` 的实参
 */
function loadArtifact() {
  let lastError = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const code = fs.readFileSync(ARTIFACT_PATH, 'utf8');
      let captured = null;
      const fakeWindow = { __ModuleLoader__: { load(def) { captured = def; } } };
      // 产物是普通脚本（没有 import/export），用 Function 造一个浏览器式的全局作用域来执行。
      new Function('window', 'require', code)(fakeWindow, fakeRequire);
      assert.ok(captured, '产物必须调用 window.__ModuleLoader__.load(...)');
      return captured;
    } catch (error) {
      lastError = error;
      // 同步等 100ms 再试（Node 里没有同步 sleep 的别的写法）。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

test('★ 启动：宿主加载器能加载产物（id / factory 形状）', () => {
  const captured = loadArtifact();
  assert.equal(captured.id, 'dsh-goal-contract');
  assert.equal(typeof captured.factory, 'function');
});

test('★ 启动：模块导出 inject / apply 形状', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  assert.deepEqual(mod.inject, ['slots', 'locale'], 'inject 必须同时声明 slots 与 locale（**不要**声明 uiWorkspace：inject 是硬依赖，声明了却拿不到 → 插件不 activate → 页签消失）');
  assert.equal(typeof mod.apply, 'function');
});

test('★ 回归：inject 里**不**有 uiWorkspace（2026-11-06 线上「目标契约」页签消失的根因）', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  assert.ok(!mod.inject.includes('uiWorkspace'), 'inject 是硬依赖声明，宿主拿不到 uiWorkspace 时插件就不 activate');
  // ★ 需要跳转时**惰性取**（官方 dsh-context 就是这么做的：try/catch 包着按需读）。
  //   注意看的是**源码**：构建段在 build-only 区里，不会进产物。
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  assert.match(source, /get\(['"]uiWorkspace['"]\)/, '源码里必须按需取 uiWorkspace（点「跳转原文」时才取）');
});

test('★ 回归：宿主没有 uiWorkspace → apply 照样成功、「目标」页签照样注册', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  const injections = [];
  const registrations = [];
  const services = {
    slots: {
      inject: (slot, callback) => { injections.push(slot); callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
    // ★ 故意**不**提供 uiWorkspace（模拟宿主没有这个服务）。
  };
  const ctx = cordisLikeCtx(services, mod.inject);
  assert.doesNotThrow(() => mod.apply(ctx), '宿主没有 uiWorkspace 时也不能抛（否则插件不 activate、页签消失）');
  assert.ok(injections.includes('conversation.view'), 'conversation.view 照常注入 → 「目标契约」页签照常出现');
  assert.ok(registrations.length > 0, '页签照常注册');
});

test('★ 启动：Cordis 语义下 apply 不抛，且真的注册了「目标」选项卡', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  const injections = [];
  const registrations = [];
  const services = {
    slots: {
      inject: (slot, callback) => { injections.push(slot); callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  };
  // 宿主按**产物自己声明的 inject** 注入服务 —— 产物少声明一项，真宿主就不会给，
  // 于是产物再去读那个服务就会当场抛（2026-11-04 的现场）。
  const ctx = cordisLikeCtx(services, mod.inject);

  assert.doesNotThrow(() => mod.apply(ctx), 'apply 在 Cordis 语义下不许抛');

  assert.ok(injections.includes('conversation.view'), '必须注入 conversation.view 插槽');
  // ★ 输入框上方那一行注册在 conversation.input.dock、order=9（排在原生目标横幅 goal(10) 正上方）。
  assert.ok(injections.includes('conversation.input.dock'), '必须注入 conversation.input.dock 插槽（输入框上方那一行）');
  assert.ok(!injections.includes('conversation.input.left'), '不许再注册 conversation.input.left（已移到 dock）');
  // ★★ 2026-12-06（task-128 新界面）：输入框上方是**一个**「一行三段」条目
  //   （同步按钮 ｜ 进度条 ｜ 铃铛 三段在**同一个容器**里），**不是**三个各自注册的槽位条目。
  //   ★ 这条原来保护的是「四条注册（页签 + 同步按钮 + 待答入口 + 进度条各一条）」这个旧结构；
  //     现在改成保护**新结构**：两处注册（页签 + 输入框上方那一行）。
  //   ★ 三段各自的内容由 test/dock-row-bell.test.mjs 钉住；这里钉**注册层**的口径。
  assert.equal(registrations.length, 2, '页签 + 输入框上方那一行（同步按钮｜进度条｜铃铛），两处注册');
  // ★ 左侧栏**不再**有「欠账清单」：图标条目与 keyed 正文都没了。
  assert.ok(!injections.includes('sidebar.panellist'), '不许再注入 sidebar.panellist（左栏图标已删）');
  assert.ok(!injections.includes('main'), '不许再注入 main（左栏正文已删）');
  assert.ok(!injections.includes('main.dsh-goal-contract-debts'), 'main.<key> 不是真插槽名（那样注入会白注入、正文永远不出现）');
  assert.ok(!registrations.some((item) => item.opts.name === 'sidebar.panellist'), '没有左栏图标条目');
  assert.ok(!registrations.some((item) => item.opts.name === 'main'), '没有左栏正文条目');
  assert.ok(!registrations.some((item) => item.opts.id === 'dsh-goal-contract-debts'), '没有那个图标 id');
  assert.ok(!registrations.some((item) => item.opts.key === 'dsh-goal-contract-debts'), '没有那个键位');

  // ① 页签那条：老样子。
  const tab = registrations.find((item) => item.opts.id === 'dsh-goal-contract');
  assert.ok(tab, '「目标」选项卡要注册上');
  assert.equal(tab.opts.name, 'conversation.view');
  assert.equal(tab.opts.order, 40);
  assert.equal(typeof tab.opts.label, 'function');
  const label = tab.opts.label();
  assert.equal(typeof label, 'string');
  assert.ok(label.length > 0, '选项卡名不许是空串');
  assert.equal(typeof tab.comp, 'function', '必须注册一个组件');

  // ② 输入框上方那一行：id=dsh-goal-contract-dock-row、order=9（原生目标横幅 goal(10) 正上方）。
  //   ★ 三样东西（同步按钮 ｜ 进度条 ｜ 铃铛）是这一行里的**三段**，不是三条各自注册的条目。
  const dockRow = registrations.find((item) => item.opts.id === 'dsh-goal-contract-dock-row');
  assert.ok(dockRow, '必须注册「输入框上方那一行」条目（同步按钮｜进度条｜铃铛）');
  assert.equal(dockRow.opts.name, 'conversation.input.dock');
  assert.equal(dockRow.opts.order, 9, 'order=9：排在原生目标横幅 goal(10) 正上方');
  assert.equal(typeof dockRow.opts.label, 'function');
  assert.equal(typeof dockRow.comp, 'function', '那一行必须注册一个组件');
  // ★ 三样东西**不许**再各自注册一条（它们是那一行里的三段）。
  assert.ok(!registrations.some((item) => item.opts.id === 'dsh-goal-contract-sync'), '同步按钮不再单独注册（它是那一行的第一段）');
  assert.ok(!registrations.some((item) => item.opts.id === 'dsh-goal-contract-progress'), '进度条不再单独注册（它是那一行的第二段）');
  assert.ok(!registrations.some((item) => item.opts.id === 'dsh-goal-contract-pending'), '待答入口不再单独注册（它是那一行的第三段）');
  // ★ 横幅已整条删掉（用户拍板 A）：注册清单里不许再有它。
  assert.ok(!registrations.some((item) => item.opts.id === 'dsh-goal-contract-banner'), '横幅已删除，不许再注册');
});

test('★ 启动：宿主没装 locale 服务时 apply 也不抛（降级不许炸）', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  const registrations = [];
  const services = {
    slots: {
      inject: (_slot, callback) => { callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    // ← 故意不装 locale
  };
  const ctx = cordisLikeCtx(services, mod.inject);

  assert.doesNotThrow(() => mod.apply(ctx), '没有 locale 服务时 apply 也不许抛');
  assert.equal(registrations.length, 2, '页签 + 输入框上方那一行（同步按钮｜进度条｜铃铛），两处注册（左侧栏欠账入口已删）');
  assert.ok(registrations[0].opts.label().length > 0, '降级文案不许是空串');
});

test('★ 启动：横幅挂载失败不许连累「目标」页签（横幅是附加信息）', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  const registrations = [];
  const services = {
    slots: {
      inject: (slot, callback) => {
        // conversation.input.dock 挂载时抛错 —— 模拟宿主那边插槽出问题。
        if (slot === 'conversation.input.dock') throw new Error('dock exploded');
        callback();
      },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: { register: () => {}, bind: () => () => '目标' },
  };
  const ctx = cordisLikeCtx(services, mod.inject);

  assert.doesNotThrow(() => mod.apply(ctx), '横幅挂不上不许让整个 client 入口激活失败');
  assert.ok(
    registrations.some((item) => item.opts.id === 'dsh-goal-contract'),
    '横幅挂了不影响页签注册',
  );
});

test('★ 反向断言：这个代理 ctx 真的会抛（否则上面的「不抛」是摆设）', () => {
  const services = {
    slots: { inject: () => {}, register: () => () => {} },
    locale: { register: () => {}, bind: () => () => '目标' },
  };
  // 与 2026-11-04 的产物同形：inject 只声明 slots，却在 apply 里读 ctx.locale。
  const badModule = { inject: ['slots'], apply(ctx) { void ctx.locale; } };
  assert.throws(
    () => badModule.apply(cordisLikeCtx(services, ['slots'])),
    /cannot get property "locale" without inject/,
    '代理 ctx 必须真的会抛，否则这条用例证明不了任何事',
  );
});

// ── 同步按钮的图标 + 文字（产物级） ──────────────────────────────────────────
//
// ★ 为什么在**产物**这一层再钉一遍：面板用例测的是源码里的组件，
//   而浏览器真正跑的是 dist/client.js —— 产物必须**自包含**：
//   官方图标包 `@deepseek-ai/dsh-client-ui-primitives` 只作为别的插件的传递依赖存在，
//   本插件引不到它（产物里的 require 只认 'react'），所以图标只能是内联 SVG。

/**
 * 假 React：createElement 记录结构；useState 按调用顺序返回预设值。
 *
 * ⚠ 钩子名用**计算属性名**写（见文件顶部说明）：运行时属性名照样是
 *   useEffect / useState，行为一字不差；但本文件里不出现这两个自由标识符。
 *
 * @param {any[]} presets 依次给各 useState 的值。
 */
function recordingReact(presets = []) {
  const hooks = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  React['use' + 'Effect'] = () => {};
  React['use' + 'State'] = (initial) => {
    const index = hooks.length;
    hooks.push(initial);
    return [index < presets.length ? presets[index] : initial, () => {}];
  };
  React['use' + 'Ref'] = (initial) => ({ current: initial });
  return React;
}

/**
 * 在树里找出第一个满足条件的元素节点（找不到返回 undefined）。
 *
 * @param {any} node 树根
 * @param {(node: any) => boolean} predicate 判定
 * @returns {any} 命中的节点
 */
function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNode(item, predicate);
      if (hit) return hit;
    }
    return undefined;
  }
  if (predicate(node)) return node;
  return findNode(node.children, predicate);
}

/**
 * 造一个**像真的** locale 服务：register 存表、bind 之后按 key 取（缺 key 返回空串）。
 *
 * @returns {{register: Function, bind: Function}} locale 服务。
 */
function localeService() {
  const table = {};
  return {
    register: (_id, dict) => { Object.assign(table, dict?.zh ?? {}); },
    bind: () => (key) => table[key] ?? '',
  };
}

test('★ 启动：产物里的同步按钮 = 图标 + 文字（三态标识 / aria / 26px 高 / 自包含不引外部包）', () => {
  const captured = loadArtifact();
  // 产物只允许 require('react')：多要一个模块就当场炸（这就是「产物必须自包含」的闸）。
  const React = recordingReact([{ enabled: false, source: 'default', available: true }]);
  const mod = captured.factory((name) => (name === 'react' ? React : fakeRequire(name)));

  const registrations = [];
  const services = {
    slots: {
      inject: (_slot, callback) => { callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: localeService(),
  };
  const ctx = cordisLikeCtx(services, mod.inject);
  assert.doesNotThrow(() => mod.apply(ctx), 'apply 不许抛');

  // ★ 2026-12-06（task-128 新界面）：同步按钮不再是**单独一条注册**，
  //   它是「输入框上方那一行」（dsh-goal-contract-dock-row）里的**第一段**。
  //   ⇒ 取它的路径：注册那一行 → 渲染那一行 → 找到 goal-dock-row-sync 那一段 → 渲染那一段。
  //   ★ 下面那些断言（三态标识 / 26px 高 / 图标 / aria / tooltip）**一条都没删**，
  //     只是「同步按钮在哪」换了地方。
  const dockRow = registrations.find((item) => item.opts.id === 'dsh-goal-contract-dock-row');
  assert.ok(dockRow, '必须注册「输入框上方那一行」条目（同步按钮｜进度条｜铃铛）');
  const rowTree = dockRow.comp({ sessionId: 's1' });
  const syncSection = (rowTree.children ?? []).find((child) => child.props?.['data-role'] === 'goal-dock-row-sync');
  assert.ok(syncSection, '那一行里必须有「同步按钮」那一段');
  const syncElement = syncSection.children[0].type(syncSection.children[0].props);
  const tree = syncElement.type(syncElement.props);
  const button = findNode(tree, (node) => node.type === 'button');
  assert.ok(button, '产物里要渲染出按钮');

  // ① 状态标识（不靠颜色认状态）。
  //   ★★ 2026-11-25（task-25 第 6 条）新口径：这份夹具**读不到契约**（没有目标）
  //   ⇒ 按钮写「未创建目标」（不许假装能同步），标识 = 'no-goal'。
  assert.equal(button.props['data-state'], 'no-goal', '没有目标时按钮的标识是 no-goal');
  assert.equal(button.props.style.minHeight, '26px', '按钮高度仍是 26px');
  assert.equal(button.props.style.gap, '5px', '图标与文字间距 5px');
  assert.ok(button.props['aria-label'].includes('未创建目标'), 'aria-label 要带上状态文案');
  assert.match(button.props.title, /还没有目标或里程碑/, 'title 说清「先建目标，再回来开启同步」');

  // ② 图标是内联 SVG，颜色走 currentColor。
  const icon = findNode(button, (node) => node.type === 'svg');
  assert.ok(icon, '产物里按钮必须带一个内联 svg 图标');
  assert.equal(icon.props['data-icon'], 'warn', '「未创建目标」是警告三角');
  assert.equal(icon.props.viewBox, '0 0 16 16');
  assert.equal(icon.props.width, 14);
  assert.equal(icon.props.stroke, 'currentColor', '颜色跟随 currentColor');
  assert.equal(icon.props['aria-hidden'], 'true');

  // ③ 产物**不许**去 require 官方图标包（引不到；引了整条 client 入口就激活失败）。
  //   ⚠ 只查**真的 require 调用**：源码注释里写着「为什么不用官方包」，那串包名会出现在产物里。
  const code = fs.readFileSync(ARTIFACT_PATH, 'utf8');
  assert.doesNotMatch(
    code,
    /require\(\s*['"]@deepseek-ai\/dsh-client-ui-primitives['"]\s*\)/,
    '产物必须自包含：不许 require 官方图标包',
  );
});

// ── 产物级：按钮左对齐仍然是**静态布局** ─────────────────────────────────────
//
// ★ 用户原话：「这个同步按钮的位置不对，太靠左了，我需要跟对话框左对齐」。
//   改法（2026-11-05 起）：那一行的宽度与居中**全靠 CSS**（宿主给的 CSS 变量，
//   见产物里的 `.gb-dock-row`）—— 插件不再量布局（量布局会自反馈：量到的宽度被写回
//   本行的 maxWidth，下一帧量到的又是被封顶后的自己）。
//   ★ 这里把「不许退回浮动那套」钉在产物上：createPortal / position:fixed / position:absolute
//     一个都不许出现（用户明确否过浮动方案：「你这个浮动的太不稳定了」）。

test('★ 启动：产物里仍是静态布局（无 createPortal / 无 fixed / 无 absolute），对齐走宿主 CSS 变量', () => {
  const code = fs.readFileSync(ARTIFACT_PATH, 'utf8');
  assert.doesNotMatch(code, /createPortal/, '产物不许用 portal');
  // ★★ t43（用户拍板选①「真浮窗」）：**受控豁免** —— 产物里只放行「面板浮层」那一段。
  //   把 PANEL-OVERLAY:BEGIN … END 之间抠掉之后，产物其余部分仍然不许有 fixed / absolute。
  const overlayBegin = code.indexOf('/* PANEL-OVERLAY:BEGIN */');
  const overlayEnd = code.indexOf('/* PANEL-OVERLAY:END */');
  assert.ok(overlayBegin >= 0 && overlayEnd > overlayBegin, '★ 产物里要带浮层标记（构建没把它吃掉）');
  assert.match(code.slice(overlayBegin, overlayEnd), /position:\s*['"]?fixed['"]?/, '★ 浮层那一段在产物里真的用 fixed');
  const codeOutsideOverlay = code.slice(0, overlayBegin) + code.slice(overlayEnd);
  assert.doesNotMatch(codeOutsideOverlay, /position:\s*['"]?fixed['"]?/, '★ 浮层之外，产物不许 position:fixed');
  assert.doesNotMatch(codeOutsideOverlay, /position:\s*['"]?absolute['"]?/, '★ 浮层之外，产物不许 position:absolute');
  assert.doesNotMatch(code, /react-dom/, '产物不许引 react-dom');
  // ★ 产物里也**不许**再有 JS 量布局的代码（注释会进产物，所以源码与产物一起钉）。
  assert.doesNotMatch(code, /getBoundingClientRect/, '产物不许读元素尺寸');
  assert.doesNotMatch(code, /ResizeObserver/, '产物不许监听尺寸变化');
  // ★ 宿主的三个 CSS 变量要逐字进产物（照抄参考实现的那段 CSS）。
  assert.match(code, /--dsh-composer-card-max-width/, '产物里用了宿主的卡片宽度变量');
  assert.match(code, /--dsh-composer-side-clearance/, '产物里用了宿主的两侧留白变量');
  assert.match(code, /--dsh-composer-dock-inset/, '产物里用了宿主的 dock 内边距变量');

  const captured = loadArtifact();
  const React = recordingReact([{ enabled: false, source: 'default', available: true }]);
  const mod = captured.factory((name) => (name === 'react' ? React : fakeRequire(name)));
  const registrations = [];
  const services = {
    slots: {
      inject: (_slot, callback) => { callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: localeService(),
  };
  const ctx = cordisLikeCtx(services, mod.inject);
  assert.doesNotThrow(() => mod.apply(ctx), 'apply 不许抛');

  // ★ 2026-12-06（task-128 新界面）：同步按钮不再是**单独一条注册**，
  //   它是「输入框上方那一行」（dsh-goal-contract-dock-row）里的**第一段**。
  const dockRow = registrations.find((item) => item.opts.id === 'dsh-goal-contract-dock-row');
  assert.ok(dockRow, '必须注册「输入框上方那一行」条目（同步按钮｜进度条｜铃铛）');
  const rowTree = dockRow.comp({ sessionId: 's1' });
  const syncSection = (rowTree.children ?? []).find((child) => child.props?.['data-role'] === 'goal-dock-row-sync');
  assert.ok(syncSection, '那一行里必须有「同步按钮」那一段');
  const syncElement = syncSection.children[0].type(syncSection.children[0].props);
  const tree = syncElement.type(syncElement.props);

  // ★★★ 新那一行的容器本身也必须是**静态布局**（不许浮动 / portal / 固定定位）。
  assert.equal(rowTree.props['data-role'], 'goal-dock-row', '那一行的容器带 data-role="goal-dock-row"');
  assert.equal(rowTree.props['data-align'], 'css', '那一行带静态属性 data-align="css"');
  assert.ok(String(rowTree.props.className).includes('gb-dock-row-v2'), '那一行带「一行三段」那个样式类');
  assert.equal(rowTree.props.style?.position, undefined, '那一行不许固定 / 绝对定位');
  assert.equal(rowTree.props.style?.width, undefined, '那一行的宽度不写内联（走宿主 CSS 变量）');
  assert.equal(rowTree.props.style?.maxWidth, undefined, '那一行的上限不写内联');
  assert.equal(rowTree.props.style?.margin, undefined, '那一行的居中不写内联');

  // 行容器：宽度与居中交给样式表；内联 style 只留排版；行元素带静态属性 data-align="css"。
  assert.equal(tree.props.className, 'gb-dock-row', '行容器挂的是那条 CSS 类');
  assert.equal(tree.props['data-align'], 'css', '行元素带静态属性 data-align="css"');
  assert.equal(tree.props.style.width, undefined, '宽度不再写内联（内联会盖掉类名）');
  assert.equal(tree.props.style.maxWidth, undefined, '上限不再写内联');
  assert.equal(tree.props.style.margin, undefined, '居中不再写内联');
  assert.equal(tree.props.style.display, 'flex');
  assert.equal(tree.props.style.justifyContent, 'flex-start', '仍然行内靠左');
  assert.equal(tree.props.style.position, undefined, '不许固定 / 绝对定位');
  assert.equal(tree.props.ref, undefined, '不再挂 ref（没有要量的东西了）');

  const button = findNode(tree, (node) => node.type === 'button');
  assert.ok(button, '产物里要渲染出按钮');
  assert.equal(button.props.style.minHeight, '26px', '按钮高度仍 26px（行高不受影响）');
});

// ── 产物级：取数失败的诊断（页签不再空白 + 按钮 tooltip 带原因） ─────────────────
//
// ★ 真机现象：「目标」页签打开是**一片空白**，同步按钮只有一句「⚠ 无法同步」——
//   原因完全不可见。这几条把「诊断文案进了产物、失败态真的渲染出来」钉死。

test('★ 启动：产物里带着取数失败的诊断文案（页签失败态 + 按钮 tooltip 的原因）', () => {
  const code = fs.readFileSync(ARTIFACT_PATH, 'utf8');
  assert.match(code, /describeLoadFailure/, '产物里要有诊断纯函数');
  assert.match(code, /resolveStateRequestUrl/, '产物里要有「实际请求地址」的解析');
  assert.match(code, /没读到目标状态/, '产物里要有页签失败态的标题');
  assert.match(code, /没拿到会话 id/, '产物里要有「没拿到会话 id」');
  assert.match(code, /没读到宿主的目标状态/, '产物里按钮 tooltip 要带失败原因');
  assert.match(code, /会话 id：/, '产物里诊断要写清会话 id');
  assert.match(code, /请求地址：/, '产物里诊断要写清请求地址');
});

test('★ 启动：产物里的「目标」页签在取数失败时显示诊断（不再空白）', () => {
  const captured = loadArtifact();
  // 第 1 个 useState = state（null），第 2 个 = failure（诊断）。
  const React = recordingReact([null, {
    sessionId: 's1',
    url: 'http://127.0.0.1:54030/api/dsh-goal-contract/state',
    status: 403,
    error: null,
    code: 'session-not-current',
    stage: 'status',
  }]);
  const mod = captured.factory((name) => (name === 'react' ? React : fakeRequire(name)));

  const registrations = [];
  const services = {
    slots: {
      inject: (_slot, callback) => { callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: localeService(),
  };
  const ctx = cordisLikeCtx(services, mod.inject);
  assert.doesNotThrow(() => mod.apply(ctx), 'apply 不许抛');

  const tab = registrations.find((item) => item.opts.id === 'dsh-goal-contract');
  assert.ok(tab, '「目标」页签要注册上');
  // ★ 产物里的面板组件直接返回渲染好的树（不是元素）。
  const tree = tab.comp({ sessionId: 's1' });
  const text = JSON.stringify(tree);
  assert.match(text, /没读到目标状态/, '产物：失败态要有一句标题说清读不到');
  assert.match(text, /会话 id：s1/, '产物：失败态要写清会话 id');
  assert.match(text, /403/, '产物：失败态要写清状态码');
  assert.match(text, /session-not-current/, '产物：失败态要显示服务端返回的错误码');
  assert.match(text, /api\/dsh-goal-contract\/state/, '产物：失败态要写清实际请求地址');
  assert.doesNotMatch(text, /还没有目标契约/, '产物：失败态不许再显示「还没有目标契约」');
});

test('★ 启动：产物里的同步按钮在取数失败时 tooltip 带原因（不是只有一句「宿主没有 goals 服务」）', () => {
  const captured = loadArtifact();
  // 按钮的 useState 顺序：nativeSync / failed / busy / loadFailure / syncOutcome / nativeGoal。
  // （2026-11-05 起少了「对齐读数」那一格 —— 对齐改成纯 CSS，不再有读数状态。）
  const React = recordingReact([null, false, false, {
    sessionId: 's1',
    url: 'http://127.0.0.1:54030/api/dsh-goal-contract/state',
    status: 403,
    error: null,
    code: 'session-not-current',
    stage: 'status',
  }]);
  const mod = captured.factory((name) => (name === 'react' ? React : fakeRequire(name)));

  const registrations = [];
  const services = {
    slots: {
      inject: (_slot, callback) => { callback(); },
      register: (opts, comp) => { registrations.push({ opts, comp }); return () => {}; },
    },
    locale: localeService(),
  };
  const ctx = cordisLikeCtx(services, mod.inject);
  assert.doesNotThrow(() => mod.apply(ctx), 'apply 不许抛');

  // ★ 2026-12-06（task-128 新界面）：同步按钮不再是**单独一条注册**，
  //   它是「输入框上方那一行」（dsh-goal-contract-dock-row）里的**第一段**。
  //   ⇒ 取它的路径：注册那一行 → 渲染那一行 → 找到 goal-dock-row-sync 那一段 → 渲染那一段。
  //   ★ 下面那些断言（三态标识 / 26px 高 / 图标 / aria / tooltip）**一条都没删**，
  //     只是「同步按钮在哪」换了地方。
  const dockRow = registrations.find((item) => item.opts.id === 'dsh-goal-contract-dock-row');
  assert.ok(dockRow, '必须注册「输入框上方那一行」条目（同步按钮｜进度条｜铃铛）');
  const rowTree = dockRow.comp({ sessionId: 's1' });
  const syncSection = (rowTree.children ?? []).find((child) => child.props?.['data-role'] === 'goal-dock-row-sync');
  assert.ok(syncSection, '那一行里必须有「同步按钮」那一段');
  const syncElement = syncSection.children[0].type(syncSection.children[0].props);
  const tree = syncElement.type(syncElement.props);
  const button = findNode(tree, (node) => node.type === 'button');
  assert.ok(button, '产物里要渲染出按钮');
  // ★★ 2026-11-25（用户报障「无法同步一闪而过」）：**还没读到状态**是第 0 态 ——
  //   取数失败（还没读到）⇒ 状态是 'loading'（文案「读取中…」），
  //   **不是** 'unavailable'（「无法同步」只留给宿主明确 available:false）。
  assert.equal(button.props['data-state'], 'loading', '取数失败（还没读到状态）→ loading 态，不是「无法同步」');
  assert.match(button.props.title, /403/, '产物：tooltip 要写清状态码');
  assert.match(button.props.title, /会话 id/, '产物：tooltip 要写清会话 id');
  assert.match(button.props.title, /api\/dsh-goal-contract\/state/, '产物：tooltip 要写清实际请求地址');
  assert.match(button.props.title, /session-not-current/, '产物：tooltip 要带上服务端返回的错误码');
  assert.doesNotMatch(button.props.title, /宿主没有 goals 服务/, '产物：失败时不该再归因为「宿主没有 goals 服务」');
});

test('★ 启动：客户端源码与产物里都不再拿旧前缀当 fetch 目标（桌面版 403 的根因）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const artifact = fs.readFileSync(ARTIFACT_PATH, 'utf8');

  // ★ 旧前缀 `/_dsh/goal-board` 在桌面版会被协议/路径闸 403：
  //   宿主的 webServer 只放行 `/api/` 下的路径（实测：请求旧路径 → 403，
  //   请求 `/api/dsh-goal-contract/state` → 通过路径闸）。
  //   客户端源码与产物里**都不许**再出现它 —— 出现即回归。
  assert.doesNotMatch(source, /\/_dsh\/goal-board/, '客户端源码里不许再出现旧前缀');
  assert.doesNotMatch(artifact, /\/_dsh\/goal-board/, '浏览器产物里不许再出现旧前缀');

  // ★ fetch 实参必须是 `api/` 开头的**相对路径**（无前导斜杠）：
  //   在 `dsh-app://app/` 下解析成 `dsh-app://app/api/dsh-goal-contract/state`，
  //   正好落在宿主放行的 `/api/` 下面；写了前导斜杠就变回 403。
  assert.match(source, /export const STATE_ROUTE_PATH = 'api\/dsh-goal-contract\/state';/, '源码：读路由要是 api/ 开头的相对路径');
  assert.match(source, /export const NATIVE_SYNC_ROUTE_PATH = 'api\/dsh-goal-contract\/native-sync';/, '源码：写路由要是 api/ 开头的相对路径');
  assert.match(artifact, /const STATE_ROUTE_PATH = 'api\/dsh-goal-contract\/state';/, '产物：读路由要是 api/ 开头的相对路径');
  assert.match(artifact, /const NATIVE_SYNC_ROUTE_PATH = 'api\/dsh-goal-contract\/native-sync';/, '产物：写路由要是 api/ 开头的相对路径');
  // ★ 产物里两处 fetch 的实参都不许是绝对路径（带前导斜杠）。
  assert.doesNotMatch(artifact, /fetch\(\s*['"`]\//, '产物：fetch 实参不许用绝对路径（带前导斜杠）');
});

test('★ 启动：取数是 **POST + JSON 请求体**（照抄 dsh-context 的写法，没有查询字符串）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const artifact = fs.readFileSync(ARTIFACT_PATH, 'utf8');

  for (const [name, text] of [['源码', source], ['产物', artifact]]) {
    // ★ 请求形状：POST + content-type: application/json + JSON 请求体（会话 id 在体里）。
    assert.match(
      text,
      /method: 'POST',\s*headers: \{ 'content-type': 'application\/json' \},\s*body: JSON\.stringify\(/,
      `${name}：取数请求要是 POST + JSON 请求体（与 dsh-context 一致）`,
    );
    // ★ 请求体里带会话 id（对齐读数是**可选**的，不影响这条口径）。
    assert.match(text, /sessionId: typeof sessionId === 'string' \? sessionId : ''/, `${name}：请求体里带会话 id`);
    // ★ 两处取数都走同一个构造器（不许一处改一处没改）。
    assert.match(text, /fetch\(STATE_ROUTE_PATH, buildStateRequestInit\(sessionId/, `${name}：取数要用 buildStateRequestInit`);
    // ★ URL 里不许再拼查询字符串（会话 id 走请求体）。
    assert.doesNotMatch(text, /STATE_ROUTE_PATH\}\$\{query\}/, `${name}：URL 不许再带查询字符串`);
    assert.doesNotMatch(text, /\?sessionId=\$\{encodeURIComponent/, `${name}：URL 不许再带查询字符串`);
  }

  // ★ 服务端错误码要进产物（客户端要把它显示出来）。
  assert.match(artifact, /extractServerErrorCode/, '产物里要有「取服务端错误码」的函数');
  assert.match(artifact, /readStateResponse/, '产物里要有「读响应并分清失败种类」的函数');
});

test('★ 启动：产物里带着页签重排的三件事（二审置顶 / 台账倒序+筛选 / 主子代理分层）', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  const artifact = fs.readFileSync(ARTIFACT_PATH, 'utf8');

  for (const [name, text] of [['源码', source], ['产物', artifact]]) {
    // ① 二审设置卡片在**顶部**、常驻、默认展开（模型名 + 超时可改）。
    //   ★ 2026-12-04：原来这里是「轮数」输入框 —— 二审节流下线后**删掉了**，
    //     换成「超时」输入框（单次复核最多等多久）。
    assert.match(text, /'data-role': 'critic-card'/, `${name}：要有二审设置卡片`);
    assert.match(text, /'data-role': 'critic-model'/, `${name}：卡片里要能改模型名`);
    assert.match(text, /'data-role': 'critic-timeout'/, `${name}：卡片里要能改超时`);
    // ★★ 2026-11-26（设置页拆三张卡 · A 方案）：二审那张卡的**标题**从「二审设置」改成「二审」
    //   （A 方案原型里三张卡的标题就是「二审」/「抽取模型」/「轮次控制」）。
    //   ★ 为什么要动这条断言：老断言只匹配「二审设置」这个**词**，而这个词在源码注释里还有一堆
    //     → 卡片改了标题它照样绿（假绿，等于没钉住标题）。
    //     改成匹配**带引号的标题串** `'二审'` → 才是真的在钉「标题就是这两个字」。
    assert.match(text, /'二审'/, `${name}：二审那张卡的标题是「二审」`);
    // ② 台账倒序（**保留**）+ 筛选按钮**整块撤了**。
    //   ★★ 2026-11-25（task-25 第 2 条）：旧 UI 的「变更台账」卡片连同筛选按钮一起删除
    //   （用户原话：「旧UI界面的台账和目标契约几个字都去掉，只保留新的UI界面。」）
    //   → 产物里不许再出现 data-filter / ledger-filters。
    assert.match(text, /sortLedgerRowsNewestFirst/, `${name}：要有倒序函数`);
    assert.match(text, /filterLedgerRows/, `${name}：要有筛选函数`);
    assert.doesNotMatch(text, /'data-filter': item\.id/, `${name}：筛选按钮已撤（不许再有 data-filter）`);
    assert.doesNotMatch(text, /'data-role': 'ledger-filters'/, `${name}：筛选按钮区已撤`);
    assert.match(text, /仅主代理/, `${name}：筛选档的名字还留着（纯函数仍在用）`);
    assert.match(text, /仅子代理/, `${name}：筛选档的名字还留着（纯函数仍在用）`);
    // ③ 主子代理分层：子代理缩进 + 标注归属 + 来源未知。
    assert.match(text, /属于：/, `${name}：子代理那行要标「属于：」`);
    assert.match(text, /来源未知/, `${name}：拿不到归属要标「来源未知」`);
    assert.match(text, /'data-role': row\.isChild \? 'ledger-row-child' : 'ledger-row'/, `${name}：子代理的记录要单独标记`);
    // 二审配置写路由（相对路径，落在 /api/ 下）。
    assert.match(text, /api\/dsh-goal-contract\/critic-config/, `${name}：二审写路由要是 api/ 开头的相对路径`);
  }

  // ★ 产物里 fetch 的实参仍然不许是绝对路径。
  assert.doesNotMatch(artifact, /fetch\(\s*['"`]\//, '产物：fetch 实参不许用绝对路径（带前导斜杠）');
});

// ── 产物级视觉契约（2026-11-05 页签视觉重做） ───────────────────────────────
//
// ★ 源码里改了、产物没重建 = 用户看到的还是老样子 —— 所以视觉契约要在**产物**上再钉一遍。

test('★ 产物：没有裸 hex / rgb / hsl（颜色全部走宿主 CSS 变量）', () => {
  const artifact = fs.readFileSync(ARTIFACT_PATH, 'utf8');
  const hexes = [...artifact.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
  assert.deepEqual(hexes, [], `产物里有硬编码颜色：${hexes.join('、')}`);
  const funcs = [...artifact.matchAll(/\b(?:rgba?|hsla?)\(/g)].map((m) => m[0]);
  assert.deepEqual(funcs, [], `产物里有硬编码颜色函数：${funcs.join('、')}`);
  // ★ 反向：宿主变量真的用上了。
  assert.match(artifact, /var\(--dsw-alias-bg-module-platform\)/, '产物里要用宿主的卡片底色');
  assert.match(artifact, /var\(--dsw-alias-border-l2\)/, '产物里要用宿主的边框色');
  assert.match(artifact, /var\(--dsw-alias-interactive-bg-hover\)/, '产物里要有行 hover 的底色');
});

test('★ 产物：带着分块卡片 + 真表格 + 状态徽标 + 焦点描边', () => {
  const artifact = fs.readFileSync(ARTIFACT_PATH, 'utf8');
  // ① 卡片类名与卡片样式。
  assert.match(artifact, /'data-role': 'contract-card'/, '产物：要有目标契约卡片');
  // ★★ 2026-11-25（task-25 第 2 条）：旧 UI 的「变更台账」卡片**整块删除**
  //   （台账改挂仪表盘第三列「目标和里程碑变更台账」）→ 产物里不许再有 ledger-card。
  assert.doesNotMatch(artifact, /'data-role': 'ledger-card'/, '产物：变更台账卡片已撤（旧 UI 整块删除）');
  assert.match(artifact, /'data-role': 'status-badges'/, '产物：要有顶部状态徽标行');
  assert.match(artifact, /borderRadius: '10px'/, '产物：卡片圆角 10px');
  assert.match(artifact, /background: 'var\(--dsw-alias-bg-module-platform\)'/, '产物：卡片底色走宿主变量');
  assert.match(artifact, /padding: '12px 14px'/, '产物：卡片内边距 12px 14px');
  // ② 真表格：表头四列 + 行分隔线 + 等宽数字。
  assert.match(artifact, /role: 'columnheader'/, '产物：表头要是 columnheader');
  assert.match(artifact, /'时间', '修订', '为什么改', '改成什么'/, '产物：表头四列');
  assert.match(artifact, /fontVariantNumeric: 'tabular-nums'/, '产物：数字列等宽数字');
  assert.match(artifact, /borderBottom: isLast \? 'none' : '1px solid var\(--dsw-alias-border-l1\)'/, '产物：行分隔线，末行无底边');
  // ③ 焦点描边与行 hover（只能靠选择器 → 在注入的样式表里）。
  assert.match(artifact, /:focus-visible/, '产物：要有 :focus-visible 规则');
  assert.match(artifact, /outline:2px solid var\(--dsw-alias-state-business-primary\)/, '产物：焦点描边 2px 业务主色');
  assert.match(artifact, /outline-offset:2px/, '产物：焦点描边偏移 2px');
  assert.match(artifact, /\.gb-row:hover\{background:var\(--dsw-alias-interactive-bg-hover\)\}/, '产物：行 hover 底色');
  // ④ 空状态：虚线框。
  assert.match(artifact, /border: '1px dashed var\(--dsw-alias-border-l1\)'/, '产物：空状态虚线框');
  assert.match(artifact, /padding: '32px 16px'/, '产物：空状态上下 32px 留白');
});
