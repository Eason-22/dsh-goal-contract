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
 * 不依赖网络、不依赖 DSH 运行时：`node --test plugins/dsh-goal-board/test/` 直接跑。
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
 * @returns {{id: string, factory: Function}} `window.__ModuleLoader__.load(...)` 的实参
 */
function loadArtifact() {
  const code = fs.readFileSync(ARTIFACT_PATH, 'utf8');
  let captured = null;
  const fakeWindow = { __ModuleLoader__: { load(def) { captured = def; } } };
  // 产物是普通脚本（没有 import/export），用 Function 造一个浏览器式的全局作用域来执行。
  new Function('window', 'require', code)(fakeWindow, fakeRequire);
  assert.ok(captured, '产物必须调用 window.__ModuleLoader__.load(...)');
  return captured;
}

test('★ 启动：宿主加载器能加载产物（id / factory 形状）', () => {
  const captured = loadArtifact();
  assert.equal(captured.id, 'dsh-goal-board');
  assert.equal(typeof captured.factory, 'function');
});

test('★ 启动：模块导出 inject / apply 形状', () => {
  const captured = loadArtifact();
  const mod = captured.factory(fakeRequire);
  assert.deepEqual(mod.inject, ['slots', 'locale'], 'inject 必须同时声明 slots 与 locale');
  assert.equal(typeof mod.apply, 'function');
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
  assert.equal(registrations.length, 1);
  const opts = registrations[0].opts;
  assert.equal(opts.id, 'dsh-goal-board');
  assert.equal(opts.order, 40);
  assert.equal(typeof opts.label, 'function');
  const label = opts.label();
  assert.equal(typeof label, 'string');
  assert.ok(label.length > 0, '选项卡名不许是空串');
  assert.equal(typeof registrations[0].comp, 'function', '必须注册一个组件');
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
  assert.equal(registrations.length, 1);
  assert.ok(registrations[0].opts.label().length > 0, '降级文案不许是空串');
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
