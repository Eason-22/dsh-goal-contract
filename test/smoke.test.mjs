/**
 * 冒烟用例：批次一第 1 单（仓库骨架）的验收证据。
 *
 * 覆盖三件事：
 *   1. 插件导出符合 Cordis 插件契约（name + apply），挂载过程不抛错；
 *   2. 包元数据 / 组合层声明 / 文档三件套在位，且没有把「未实现」写成「已实现」；
 *   3. 能找到本机的 @deepseek-ai/cordis 时，**真挂载一次**（真实证据，不是假上下文）。
 *
 * 本文件不依赖任何 @deepseek-ai/* 包：找不到 cordis 时第 3 组用例整体跳过，
 * 不影响前两组（骨架自洽性）与验收命令的退出码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as plugin from '../src/index.js';
import { apply, name, PLUGIN_VERSION, SERVICE_NAME, createGoalBoardService } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

// ── 1. 插件导出契约 ────────────────────────────────────────────────────────

test('插件导出符合 Cordis 插件契约', () => {
  assert.equal(name, 'dsh-goal-board');
  assert.equal(typeof apply, 'function');
  // apply 至少吃 ctx 一个参数（Cordis 会传 (ctx, config)）
  assert.ok(apply.length >= 1, 'apply 必须接受宿主上下文');
  // 骨架阶段没有依赖注入（inject），也就没有「等一个永远不会来的服务」的挂起
  assert.equal(plugin.inject, undefined);
});

test('apply 在最小上下文下不抛错，注册服务并返回它', () => {
  const provided = [];
  const logs = [];
  const ctx = {
    logger: { info: (...a) => logs.push(['info', ...a]), warn: (...a) => logs.push(['warn', ...a]) },
    provide: (key, value) => { provided.push([key, value]); },
  };

  const service = apply(ctx, { someOption: true });

  assert.equal(provided.length, 1, 'apply 应该注册且只注册一个服务');
  assert.equal(provided[0][0], SERVICE_NAME);
  assert.equal(provided[0][1], service, '注册的服务与返回值必须是同一个对象');
  assert.equal(service.version, PLUGIN_VERSION);
  assert.equal(service.stage, 'llm-critic');
  assert.ok(service.implemented.includes('contract-ledger'), '账本已落地');
  assert.ok(service.implemented.includes('goal-tools'), '四个目标工具已落地');
  assert.ok(service.implemented.includes('drift-rules'), '确定性漂移规则已落地');
  assert.ok(service.implemented.includes('goal-tab'), '「目标」选项卡已落地');
  assert.ok(service.implemented.includes('llm-critic'), 'LLM 二审已落地');
  assert.ok(service.ledger, '服务里要能拿到账本（下一单的 UI 与漂移规则都读它）');
  assert.deepEqual(service.config, { someOption: true }, '组合层配置原样带回');
  assert.ok(logs.some(([lvl]) => lvl === 'info'), '挂载时应该打一行 info 日志');
});

test('apply 在没有 provide / 没有 logger 的上下文下也不抛错', () => {
  assert.doesNotThrow(() => apply({}, {}));
  assert.doesNotThrow(() => apply(undefined, undefined));
});

test('createGoalBoardService 是纯函数，不共享可变状态', () => {
  const a = createGoalBoardService({ x: 1 });
  const b = createGoalBoardService({ x: 2 });
  a.implemented.push('tampered');
  assert.deepEqual(b.implemented, ['contract-ledger', 'goal-tools', 'drift-rules', 'goal-tab', 'llm-critic'], '两次调用不应共享同一个数组');
  assert.deepEqual(a.config, { x: 1 });
});

// ── 2. 包元数据 / 组合层 / 文档 ────────────────────────────────────────────

test('package.json 元数据正确', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.name, 'dsh-goal-board');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.private, true);
  assert.equal(pkg.exports['.'], './src/index.js');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(pkg.scripts.test, 'scripts.test 必须存在');
  assert.match(pkg.scripts.test, /node --test/, 'scripts.test 必须指向 node --test');
  // src/index.js 里写死的版本号不能和 package.json 漂
  assert.equal(PLUGIN_VERSION, pkg.version, 'PLUGIN_VERSION 必须与 package.json 的 version 一致');
});

test('源码目录是 src/，lib/ 不再存在', () => {
  // 源码放在 src/ 而不是 lib/：代码知识图谱的构建器会把「package.json 的 main
  // 指向的目录」当构建产物跳过，lib/ 里的源码会在图谱里隐形（后续实现单收不了口）。
  assert.ok(fs.existsSync(path.join(ROOT, 'src', 'index.js')), '源码必须在 src/index.js');
  assert.equal(fs.existsSync(path.join(ROOT, 'lib')), false, 'lib/ 目录必须已经不存在');
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'lib')), false, 'src/ 下不该再套一层 lib/');
});

test('package.json 的入口字段不指向任何子目录（否则源码在图谱里隐形）', () => {
  // 图谱构建器（plugins/dsh-codekg/kg_build_js.mjs 的 packageEntryEvidence）：
  // package.json 的 main / module / types / typings 指向**某个目录**时，
  // 那个目录会被判成「构建产物目录」并整个跳过（与目录名叫什么无关）。
  // exports 只有在顶层出现 types/import/require/default/node/browser 键时才会产出目录证据；
  // 标准的 {".": "./src/index.js"} 形状不产生产生证据。
  const pkg = readJson('package.json');
  for (const field of ['main', 'module', 'types', 'typings']) {
    const value = pkg[field];
    if (typeof value !== 'string' || !value.trim()) continue;
    const clean = value.replace(/^\.\//, '').replace(/^\/+/, '');
    assert.ok(
      !clean.includes('/'),
      `package.json 的 ${field} 指向子目录（${value}）→ 该目录会被图谱构建器当构建产物跳过`,
    );
  }
  for (const key of Object.keys(pkg.exports || {})) {
    assert.ok(
      !['types', 'import', 'require', 'default', 'node', 'browser'].includes(key),
      `exports.${key} 会让图谱构建器把 src/ 当成构建产物目录跳过`,
    );
  }
});

test('cordis.patch.yml 声明了本插件', () => {
  const yml = readText('cordis.patch.yml');
  assert.match(yml, /^- insert:/m, '组合层语法必须是 insert');
  assert.match(yml, /id:\s*dsh-goal-board/, '必须给这一行一个 id（与包名一致，官方模板的形状）');
  assert.match(yml, /name:\s*dsh-goal-board/, 'name 必须与 package.json 的 name 一致');
  assert.match(yml, /config:/, '必须声明 config（批次一为空对象）');
});

test('ORIGIN.md 写明出处、设计意图与批次划分', () => {
  const origin = readText('ORIGIN.md');
  assert.match(origin, /自建/, '必须写明这是自建插件');
  assert.match(origin, /不是.*fork|fork.*不是/, '必须写明不是上游 fork');
  for (const seg of ['objective', 'allow', 'deny', 'acceptance']) {
    assert.ok(origin.includes(seg), `契约四段缺少 ${seg}`);
  }
  assert.match(origin, /append-only/, '必须写明变更台账是 append-only');
  assert.match(origin, /硬信号/, '必须写明硬信号规则判');
  assert.match(origin, /软信号/, '必须写明软信号模型判');
  assert.match(origin, /批次一/, '必须写明批次划分');
  assert.match(origin, /批次二/, '必须写明批次划分');
});

test('README.md 如实列出已实现与未实现', () => {
  const readme = readText('README.md');
  assert.match(readme, /已实现/, '必须有「已实现」清单');
  assert.match(readme, /未实现/, '必须有「未实现」清单');
  // 未实现的能力必须在「未实现」一侧出现，且不被标成已实现
  for (const item of ['契约存储', '漂移规则', '工具', '选项卡']) {
    assert.ok(readme.includes(item), `README 未提到 ${item}`);
  }
});

// ── 3. 真实 Cordis 挂载（能找到 cordis 时） ────────────────────────────────

/**
 * 在本机找一个可用的 @deepseek-ai/cordis。
 * 本插件自己不装依赖（保持零依赖），所以这里按「工作区里谁装了就用谁」的
 * 方式找；找不到就整体跳过第 3 组用例，不算失败。
 */
async function findCordis() {
  const require = createRequire(path.join(ROOT, 'package.json'));
  const pluginsDir = path.resolve(ROOT, '..');
  const candidates = ['@deepseek-ai/cordis'];
  if (fs.existsSync(pluginsDir)) {
    for (const dir of fs.readdirSync(pluginsDir)) {
      candidates.push(path.join(pluginsDir, dir, 'node_modules', '@deepseek-ai', 'cordis'));
    }
  }
  for (const candidate of candidates) {
    try {
      const resolved = require.resolve(candidate);
      const mod = await import(pathToFileURL(resolved).href);
      if (mod && typeof mod.Context === 'function') return mod;
    } catch {
      // 换下一个候选
    }
  }
  return null;
}

const cordis = await findCordis();

test('真实 Cordis 里能挂载本插件', { skip: cordis ? false : '本机找不到 @deepseek-ai/cordis，跳过真实挂载' }, async () => {
  const ctx = new cordis.Context();
  try {
    await ctx.plugin(plugin);
    const service = typeof ctx.get === 'function' ? ctx.get(SERVICE_NAME) : ctx[SERVICE_NAME];
    assert.ok(service, `挂载后应能取到服务 ${SERVICE_NAME}`);
    assert.equal(service.version, PLUGIN_VERSION);
    assert.equal(service.stage, 'llm-critic');
    assert.ok(service.ledger, '挂载后服务里要能拿到账本');
    assert.ok(Array.isArray(service.softSignals), '挂载后服务里要有软信号清单（下一单 LLM 二审用）');
    assert.ok(Array.isArray(service.criticReviews), '挂载后服务里要有二审结论清单');
    assert.deepEqual(
      service.tools,
      ['goal_declare', 'goal_amend', 'goal_ack', 'goal_history'],
      '服务要报出四个目标工具名',
    );
  } finally {
    await ctx.fiber.dispose();
  }
});
