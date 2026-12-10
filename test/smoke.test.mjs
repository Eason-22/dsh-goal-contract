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
import os from 'node:os';
import path from 'node:path';
// ★★ t79：判定记录改成**异步**写（唯一写入口 appendBoundedLine）⇒
//   「写完马上读同一个文件」必须先 await flushBoundedAppends()，否则读到 0 行。
import { flushBoundedAppends } from '../src/state-route.js';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as plugin from '../src/index.js';
import { apply, name, PLUGIN_VERSION, SERVICE_NAME, createGoalContractService } from '../src/index.js';
// ★ 工具清单从常量派生：手写数字会在加工具时漂（2026-11-06 加 goal_accept 就漂了一次）。
// ★★★ task-A-1：真机只注册**对外可见**的那一份（`goal_claim` 合并了 goal_ack + goal_contract_claim）。
import { GOAL_TOOL_NAMES, GOAL_TOOL_NAMES_VISIBLE } from '../src/tools.js';
// ★★★ t67：复用既有导出（不是新造）—— 模拟「用户本人这一轮发过话」，
//   降级闸（t65 起唯一出口就是用户本人发话）才会放行。
import { USER_SPOKE_AT } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

// ★★ S2b（重要）：**不给 stateDir** 时状态目录会落到 DSH home —— 真机账本就在那儿
//   （~/.dsh/storages/dsh-goal-contract/ledger.json），退化端口建起来时会做一次性迁移
//   （整本 ledger.json → ledger/ 分片）。本文件里有用例**故意不传 stateDir**，
//   其中「真实 Cordis 里能挂载本插件」更是让 Cordis 自己调 apply(ctx)，根本没有机会传 stateDir。
//   所以重定向必须放在**模块顶层**、覆盖整个文件：测试绝不许碰真机账本。
const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-home-'));
process.env.DSH_HOME = TEST_HOME;
process.on('exit', () => {
  try { fs.rmSync(TEST_HOME, { recursive: true, force: true }); } catch { /* 清理失败不影响退出码 */ }
});

// ── 1. 插件导出契约 ────────────────────────────────────────────────────────

test('插件导出符合 Cordis 插件契约', () => {
  assert.equal(name, 'dsh-goal-contract');
  assert.equal(typeof apply, 'function');
  // apply 至少吃 ctx 一个参数（Cordis 会传 (ctx, config)）
  assert.ok(apply.length >= 1, 'apply 必须接受宿主上下文');
  // 骨架阶段没有依赖注入（inject），也就没有「等一个永远不会来的服务」的挂起
  assert.equal(plugin.inject, undefined);
});

test('apply 在最小上下文下不抛错，注册服务并返回它', async () => {
  // ★★ S2b：DSH_HOME 已在**模块顶层**指向临时目录（见文件上方），
  //   这里不传 stateDir 也不会落到真机账本。
  const provided = [];
  const logs = [];
  const ctx = {
    logger: { info: (...a) => logs.push(['info', ...a]), warn: (...a) => logs.push(['warn', ...a]) },
    provide: (key, value) => { provided.push([key, value]); },
  };

  // apply 现在返回 Promise（启动预热是异步的）→ 调用方要 await 才拿到 service。
  const service = await apply(ctx, { someOption: true });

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

test('apply 在没有 provide / 没有 logger 的上下文下也不抛错', async () => {
  // ★★ S2b：同上 —— DSH_HOME 在模块顶层已指向临时目录，不传 stateDir 也碰不到真机账本。
  await assert.doesNotReject(async () => {
    await apply({}, {});
    await apply(undefined, undefined);
  });
});

test('createGoalContractService 是纯函数，不共享可变状态', () => {
  const a = createGoalContractService({ x: 1 });
  const b = createGoalContractService({ x: 2 });
  a.implemented.push('tampered');
  assert.deepEqual(b.implemented, ['contract-ledger', 'goal-tools', 'drift-rules', 'goal-tab', 'llm-critic', 'debt-ledger'], '两次调用不应共享同一个数组');
  assert.deepEqual(a.config, { x: 1 });
});

// ── 2. 包元数据 / 组合层 / 文档 ────────────────────────────────────────────

test('package.json 元数据正确', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.name, 'dsh-goal-contract');
  // ★ 2026-11-25：版本号不再写死成某一个具体数字——每次发版都要回来改测试是坏味道，
  //   而且写死之后测试只会告诉你「版本号变了」，说不出「版本号对不对」。
  //   真正要防的漂移是「package.json 与 src/index.js 的 PLUGIN_VERSION 不一致」，
  //   那条断言在下面（一直都有）。这里只校验形状。
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'version 必须是 x.y.z 形式的 semver');
  assert.equal(pkg.type, 'module');
  // ★ 2026-11-25：这一行原来断言 `private: true`（本地开发期防误发的保护）。
  //   0.1.1 是要正式发布的版本，那个开关必须去掉——npm 见到 private 会直接拒发。
  //   所以改成断言「可发布元数据在位」，防的是另一种误发：缺 description / 缺仓库地址 /
  //   CHANGELOG 没进包（后者会让 npm 页面的更新说明是空的）。
  assert.equal(pkg.private, undefined, '要发布的版本不能是 private（npm 会拒发）');
  assert.ok(pkg.description && pkg.description.length > 0, 'description 不能为空');
  assert.equal(pkg.repository?.url, 'git+https://github.com/Eason-22/dsh-goal-contract.git');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('CHANGELOG.md'), 'files 白名单必须包含 CHANGELOG.md');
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
  assert.match(yml, /id:\s*dsh-goal-contract/, '必须给这一行一个 id（与插件 id 一致，官方模板的形状）');
  assert.match(yml, /name:\s*dsh-goal-contract/, 'name 是 Node 解析键（profile 的 node_modules 软链已改名为 dsh-goal-contract：写旧名 dsh-goal-contract 会解析失败、整行加载不到）');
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

test('诚实边界：README 写清「做不到什么」，实现清单在 docs', () => {
  // 2026-11-28 口径调整：README 改成**对外说明书**，不再罗列「已实现 / 未实现」清单
  // （那份清单是开发备忘，已搬到 docs/implementation-notes.md）。
  // 但「诚实」这条守卫不能放松——反而更强了：两处都必须有对应内容。
  const readme = readText('README.md');
  const notes = readText('docs/implementation-notes.md');

  // ① README 必须明确写出「它做不到什么」——用户看到的能力边界
  assert.match(readme, /它做不到什么|已知局限/, 'README 必须有一节写清能力边界');
  assert.match(readme, /不是安全边界/, 'README 必须声明它不是安全边界');
  // 边界必须具体，不能只有一句空话
  for (const limit of ['绕得过', '绝不替你删']) {
    assert.ok(readme.includes(limit), `README 的能力边界里必须提到「${limit}」`);
  }

  // ② 实现清单（哪些做了、哪些没做）必须在 docs 里，不能整份消失
  assert.match(notes, /已实现/, 'docs 必须有「已实现」清单');
  assert.match(notes, /未实现/, 'docs 必须有「未实现」清单');
  // 那些能力本体必须仍被记录（不是「搬走」变成「删掉」）
  for (const item of ['契约存储', '漂移规则', '选项卡']) {
    assert.ok(notes.includes(item), `docs 未提到 ${item}`);
  }
  // 工具清单可以留在 README（用户要看），用起止两个名字作锚点。
  // 2026-12-02：15 个工具合并成 6 个，锚点跟着换成首尾两个新入口。
  // ★★ v5（0.5.0）/ t17：工具面收成 4 个（goal / milestone / note / ask）——
  //   老锚点 goal_todo 已下线，换成新面的首尾两个；断言强度不变
  //   （仍要求两个名字同时出现，才能证明工具表还在）。
  assert.ok(
    readme.includes('goal_lifecycle') && readme.includes('goal_ask'),
    'README 必须列出模型可用的工具',
  );
});

// ── 3. 启动预热（重启后首个写操作不再被 no-contract 误拦） ──────────────────
//
// 这组用例模拟「宿主重启」：账本文件里已经有契约（上个会话声明的），
// 内存快照是空的。挂载时的**启动预热**必须先把它们灌进 service.contracts，
// 否则守卫（同步的）看到的还是「没有契约」→ 第一个写操作先吃一次误拦。

/** 造一个能捕获守卫回调的假宿主上下文。 */
const makeFakeCtx = (extra = {}) => {
  const guards = [];
  const registered = [];
  const logs = [];
  const ctx = {
    logger: {
      info: (...a) => logs.push(['info', ...a]),
      warn: (...a) => logs.push(['warn', ...a]),
      debug: (...a) => logs.push(['debug', ...a]),
      error: (...a) => logs.push(['error', ...a]),
    },
    provide: () => {},
    inject: (_deps, cb) => {
      cb({
        tools: {
          register: (definition) => { registered.push(definition.name); return () => {}; },
          guard: (fn) => { guards.push(fn); return () => {}; },
        },
        effect: () => {},
      });
    },
    ...extra,
  };
  return { ctx, guards, registered, logs };
};

test('★ 回归：启动预热 —— 重启后第一个写操作不再被 no-contract 拦', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-warmup-'));
  try {
    fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify({
      'sess-warm': [{
        goalId: 'sess-warm',
        revision: 1,
        at: 1700000000000,
        kind: 'declare',
        from: null,
        to: {
          objective: '预热回归用的目标契约',
          allow: ['**'],
          deny: [],
          acceptance: ['测试通过'],
        },
        reason: '首次声明目标契约',
        by: 'model',
      }],
    }), 'utf8');

    const { ctx, guards } = makeFakeCtx();
    const service = await apply(ctx, { stateDir: dir });

    // ① 预热：账本里已有的契约已经在内存快照里。
    assert.equal(service.contracts.size, 1, '预热后快照里应该有 1 份契约');
    assert.equal(
      service.contracts.get('sess-warm').objective,
      '预热回归用的目标契约',
      '快照里的契约就是账本里那一条',
    );

    // ② 守卫已经挂上（预热在挂守卫之前完成）。
    assert.equal(guards.length, 1, '漂移守卫应该挂上了');

    // ③ 重启后的第一个写操作：**放行**，不是 no-contract 拒绝文本。
    const verdict = guards[0]({
      name: 'write',
      agent: { session: { id: 'sess-warm' } },
      args: { file_path: 'src/index.js', content: 'x' },
    });
    assert.equal(verdict, undefined, '守卫必须放行（返回 undefined），不能返回拒绝文本');
    assert.ok(
      !String(verdict ?? '').includes('no-contract'),
      '不能是 no-contract 的拒绝文案',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归：空契约不进预热快照（空契约等于「还没声明」）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-empty-'));
  try {
    fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify({
      'sess-empty': [{
        goalId: 'sess-empty',
        revision: 1,
        at: 1700000000000,
        kind: 'declare',
        from: null,
        to: { objective: '', allow: [], deny: [], acceptance: [] },
        reason: '空契约',
        by: 'model',
      }],
    }), 'utf8');

    const { ctx } = makeFakeCtx();
    const service = await apply(ctx, { stateDir: dir });

    assert.equal(service.contracts.has('sess-empty'), false, '空契约不该进快照');
    assert.equal(service.contracts.size, 0, '快照应该是空的');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 回归：预热失败只 warn —— 挂载继续，四个工具照常注册', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-warmfail-'));
  try {
    // 假域：global.get() 直接抛错（模拟端口读盘异常）。
    const { ctx, registered, logs } = makeFakeCtx({
      reflect: {
        get(name) {
          if (name !== 'storage') return undefined;
          return {
            domain: {
              get: () => ({
                global: {
                  get() { throw new Error('域读不出来（模拟端口读盘异常）'); },
                  set: async () => {},
                },
              }),
            },
          };
        },
      },
    });

    const service = await apply(ctx, { stateDir: dir });

    assert.ok(service, '预热失败也要返回 service（挂载不能被拖垮）');
    // ★ 断言从常量派生：手写数字会在加工具时漂（2026-11-06 加 goal_accept 就漂了一次）。
    assert.equal(registered.length, GOAL_TOOL_NAMES_VISIBLE.length, '只注册对外可见的那一批目标工具');
    assert.deepEqual(service.tools, [...GOAL_TOOL_NAMES_VISIBLE], '服务报出的工具名要与对外可见名单一致');
    assert.ok(
      logs.some(([lvl, msg]) => lvl === 'warn' && String(msg).includes('预热')),
      '预热失败要留一行 warn（说明是降级，不是静默吞掉）',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 问句卡 → 判定记录 + 目标修订带「经用户同意」（系统证据，只标记不拦）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-card-'));
  try {
    const definitions = [];
    let guard = null;
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
      inject: (_deps, cb) => cb({
        tools: {
          register: (definition) => { definitions.push(definition); return () => {}; },
          guard: (fn) => { guard = fn; return () => {}; },
        },
        effect: () => {},
      }),
    };
    const service = await apply(ctx, { stateDir: dir });
    assert.equal(typeof guard, 'function', '守卫要挂上');

    // ① 模型弹了问句卡 → 守卫记一条（卡弹过 + 问题原文 + 时刻），**不拦**。
    const denial = guard({
      name: 'ask_user_question',
      args: { questions: [{ question: '这次按哪个口径做？' }] },
      agent: { session: { id: 's1' } },
    });
    assert.equal(denial, undefined, '问句卡永远放行');

    // ★★ t79：判定记录改成**异步**写 ⇒ 读之前先 flush 一次（断言一条没松）。
    await flushBoundedAppends();
    const decisions = fs.readFileSync(path.join(dir, 'guard-decisions.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    const shown = decisions.find((row) => row.decision === 'question-card-shown');
    assert.ok(shown, '要落一条 question-card-shown 的判定记录');
    assert.equal(shown.goalId, 's1');
    assert.equal(shown.question, '这次按哪个口径做？');
    assert.equal(typeof shown.at, 'string', '记录要带时刻');
    assert.equal(service.questionCards.get('s1').length, 1, '会话内存表里也要有一张卡');

    // ② 目标改了 → 条目带 userApproved（系统证明「卡弹过 + 问题原文」）。
    const declareTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
    const amendTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's1' } } };
  USER_SPOKE_AT.set('s1', Date.now()); // ★ t67：模拟用户本人刚发过话
    await declareTool.execute({ action: 'declare', objective: '做目标面板' }, exec);
    // ★★ t5：改目标陈述 = **降级 / 缩减** → 需要人类许可（口径：用户在闸问过之后才说话）。
    //   所以这里走**真链路**：先让闸问一次（它建一张「待点头」的卡），用户再回一句，修订才放行。
    //   ★ 闸在 `tools/pre-execute` 里（index.js 的目标变更硬闸）—— 这里直接调那个 handler。
    await handlers.get('tools/pre-execute')(
      {
        name: 'goal_contract',
        args: { action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' },
        agent: { session: { id: 's1' } },
      },
      async () => undefined,
    );
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  USER_SPOKE_AT.set('s1', Date.now()); // ★ 用户在闸问过之后回了一句 → 许可成立
    const amended = await amendTool.execute({ action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' },
      exec,
    );
    assert.equal(amended.ok, true, '有问句卡也不该拦（只标记）');
    const entry = (await service.ledger.history('s1')).at(-1);
    assert.equal(entry.userApproved.question, '这次按哪个口径做？');
    assert.equal(entry.missingCard, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('★ 目标改了却没有问句卡 → 条目带 missingCard，并落一条判定记录（不拦）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-nocard-'));
  try {
    const definitions = [];
    let guard = null;
    const handlers = new Map();
    const ctx = {
      logger: { info() {}, warn() {}, debug() {}, error() {} },
      provide: () => {},
      on: (event, handler) => { handlers.set(event, handler); return () => {}; },
      inject: (_deps, cb) => cb({
        tools: {
          register: (definition) => { definitions.push(definition); return () => {}; },
          guard: (fn) => { guard = fn; return () => {}; },
        },
        effect: () => {},
      }),
    };
    const service = await apply(ctx, { stateDir: dir });
    const declareTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
    const amendTool = definitions.find((definition) => definition.name === 'goal_lifecycle');
    const exec = { agent: { session: { id: 's1' } } };
  USER_SPOKE_AT.set('s1', Date.now()); // ★ t67：模拟用户本人刚发过话
    await declareTool.execute({ action: 'declare', objective: '做目标面板' }, exec);
    // ★★ t5：改目标陈述 = 降级 → 要人类许可（口径：用户在闸问过之后才说话）。
    //   闸在 `tools/pre-execute` 里（index.js 的目标变更硬闸）→ 先让闸问一次
    //   （它建一张「待点头」的卡），用户再回一句，修订才放行。
    await handlers.get('tools/pre-execute')(
      {
        name: 'goal_contract',
        args: { action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' },
        agent: { session: { id: 's1' } },
      },
      async () => undefined,
    );
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  USER_SPOKE_AT.set('s1', Date.now()); // ★ 用户在闸问过之后回了一句 → 许可成立
    const amended = await amendTool.execute({ action: 'amend', reason: '用户明确要求换目标', objective: '做目标看板' },
      exec,
    );
    assert.equal(amended.ok, true, '没有问句卡也不拦（口头同意也合法）');
    const entry = (await service.ledger.history('s1')).at(-1);
    assert.equal(entry.missingCard, true);
    // ★★ t79：判定记录改成**异步**写 ⇒ 读之前先 flush 一次（断言一条没松）。
    await flushBoundedAppends();
    const decisions = fs.readFileSync(path.join(dir, 'guard-decisions.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    assert.ok(
      decisions.some((row) => row.decision === 'objective-amend-without-question-card'),
      '也要留一条判定记录（判定就该留痕）',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 4. 真实 Cordis 挂载（能找到 cordis 时） ────────────────────────────────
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
    assert.deepEqual(service.tools, [...GOAL_TOOL_NAMES_VISIBLE], '服务报出的工具名要与对外可见名单一致');
  } finally {
    await ctx.fiber.dispose();
  }
});
