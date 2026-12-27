/**
 * A5：证据命令的 cwd 必须优先取**会话工作区**（2026-11-09 真机缺陷，三轮修复）。
 *
 * 病根（三段）：
 *   ①`goal_accept` 用 `workspaceRootOf(exec).root || process.cwd()`，真机上拿到的是
 *     `.dsh/profiles/desktop`（宿主进程目录）→ 示范的相对路径必然 MODULE_NOT_FOUND；
 *   ②`resolveEvidenceCwd` 的「注入解析器优先」写好了，但 `registerGoalTools` **没人给它传**
 *     → 只修了一半（t6 补上）；
 *   ③注入解析器自己也只能靠 `actionFromExecution` + `sessionRoots` 台账 —— 真机上还是拿不到根
 *     → 本文件从这一轮起钉住**Host 官方接口**：`ctx.get('workingDirectory').get(session)`
 *     （cordis_inspect_query platform=host provider=Service service=workingDirectory 核过签名：
 *      `get(session: Session): string`、`ensure(agent)`、`set(agent, path)`、`defaultDirectory`）
 *     与 `Session.header.cwd`（SessionHeader 公开字段）。
 *
 * 不变的口径：cwd **不是**工具参数（模型一个字都改不了，没有逃逸口）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildGoalToolDefinitions,
  resolveEvidenceCwd,
  runEvidenceCommand,
} from '../src/tools.js';
// ★★ v5（0.5.0）/ P8：check 的判定内核（expect.contains / expect.absent / cwd）。
import { runContractCheck } from '../src/critic.js';
// ★★ F6：写侧的 path 校验（与 cwd 同一口径）。
import { normalizeContractCheck } from '../src/rules.js';
import { sessionWorkspaceOf } from '../src/index.js';
import { actionFromExecution } from '../src/rules.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/accept-evidence-cwd.test.mjs' });

const EXEC = { agent: { session: { id: 's1' } } };

/** 造一个临时目录（当作「会话工作区」）。 */
const tempDir = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `dsh-goal-contract-${label}-`));

/** 读一份源文件（接线断言用）。 */
const sourceOf = (name) =>
  fs.readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

// ── ① 纯函数：取值顺序 ─────────────────────────────────────────────────────

test('★ resolveEvidenceCwd：exec.cwd 是可用目录 → 直接用它（不再回退到进程目录）', () => {
  const dir = tempDir('cwd-direct');
  assert.equal(resolveEvidenceCwd({ cwd: dir }, process.cwd()), dir);
});

test('★ resolveEvidenceCwd：会话信息里的工作区（exec.agent.session.cwd）也认', () => {
  const dir = tempDir('cwd-agent-session');
  assert.equal(
    resolveEvidenceCwd({ agent: { session: { id: 's1', cwd: dir } } }, process.cwd()),
    dir,
  );
});

test('★ resolveEvidenceCwd：官方 Session.header.cwd 在候选里（服务没注册时的兜底来源）', () => {
  const dir = tempDir('cwd-header');
  assert.equal(resolveEvidenceCwd({ session: { header: { cwd: dir } } }, process.cwd()), dir);
  assert.equal(
    resolveEvidenceCwd({ agent: { session: { header: { cwd: dir } } } }, process.cwd()),
    dir,
  );
});

test('★★ resolveEvidenceCwd：注入 A / exec 给 B / fallback 给 C → **必须返回 A**', () => {
  const a = tempDir('cwd-A');
  const b = tempDir('cwd-B');
  const c = tempDir('cwd-C');
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, () => a), a, '★ 注入的解析器优先于 exec 与 fallback');
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, () => ({ root: a, trusted: true })), a);
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, () => ({ cwd: a, rootTrusted: true })), a);
});

test('★★ resolveEvidenceCwd：注入解析器抛错 / 返回空 / 返回垃圾 → 依次回退到 exec 再回退 fallback', () => {
  const b = tempDir('cwd-B2');
  const c = tempDir('cwd-C2');
  const boom = () => { throw new Error('boom'); };
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, boom), b, '★ 解析器崩了 → 用 exec 的根');
  assert.equal(resolveEvidenceCwd({}, c, boom), c, '★ 解析器崩了且 exec 没根 → fallback');
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, () => ''), b, '★ 解析器给空串 → exec 的根');
  assert.equal(resolveEvidenceCwd({}, c, () => null), c, '★ 解析器给 null → fallback');
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, () => 'not/absolute/path'), b, '★ 相对路径一律不采信');
  assert.equal(resolveEvidenceCwd({}, c, () => '/definitely/not/exist'), c, '★ 不存在的目录一律不采信');
});

test('★★ resolveEvidenceCwd：注入方明确说「不可信」（trusted:false）→ 不采信，继续回退', () => {
  const a = tempDir('cwd-untrusted-A');
  const b = tempDir('cwd-untrusted-B');
  const c = tempDir('cwd-untrusted-C');
  assert.equal(
    resolveEvidenceCwd({ cwd: b }, c, () => ({ root: a, trusted: false })),
    b,
    '★ 退化根不许因为「注入优先」就被当真（那正是 A5 的根因）',
  );
  assert.equal(resolveEvidenceCwd({ cwd: b }, c, () => ({ cwd: a, rootTrusted: false })), b);
});

test('★★ resolveEvidenceCwd：拿不到会话根 → 退回 fallback（不会静默返回别的目录）', () => {
  const fallback = tempDir('cwd-fallback');
  assert.equal(resolveEvidenceCwd({}, fallback), fallback, '★ 空 exec → fallback');
  assert.equal(
    resolveEvidenceCwd({ cwd: path.join(fallback, 'does-not-exist') }, fallback),
    fallback,
    '★ 不存在的目录不算会话根',
  );
});

test('★★ resolveEvidenceCwd：退化根（DSH profile 目录）不算会话工作区', () => {
  const home = String(process.env.DSH_HOME ?? '').trim() || path.join(os.homedir(), '.dsh');
  const degraded = path.join(home, 'profiles', 'desktop');
  const fallback = tempDir('cwd-degraded');
  let exists = false;
  try {
    exists = fs.statSync(degraded).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) {
    assert.equal(resolveEvidenceCwd({ cwd: degraded }, fallback), fallback);
    return;
  }
  assert.notEqual(
    resolveEvidenceCwd({ cwd: degraded }, fallback),
    degraded,
    `★ 退化根 ${degraded} 绝不能被当成会话工作区（真机 bug 的根因）`,
  );
  assert.equal(resolveEvidenceCwd({ cwd: degraded }, fallback), fallback);
});

// ── ② sessionWorkspaceOf：①官方 workingDirectory → ②SessionHeader.cwd → ③闸判定 → ④台账 ──

test('★★ sessionWorkspaceOf：① Host 官方 workingDirectory.get(session) 赢过其它一切', () => {
  const hosted = tempDir('ws-hosted');
  const header = tempDir('ws-header');
  const gate = tempDir('ws-gate');
  const ledged = tempDir('ws-ledger');
  const got = sessionWorkspaceOf({}, {
    hostDirectoryOf: () => hosted,
    headerCwdOf: () => header,
    actionOf: () => ({ cwd: gate, rootTrusted: true }),
    rememberedOf: () => ledged,
  });
  assert.equal(got, hosted, '★★ 官方服务的 get(session) 是最高优先来源');
});

test('★★ sessionWorkspaceOf：服务缺失（返回空）→ 回退 ② SessionHeader.cwd', () => {
  const header = tempDir('ws-header2');
  const gate = tempDir('ws-gate2');
  assert.equal(
    sessionWorkspaceOf({}, {
      hostDirectoryOf: () => '',
      headerCwdOf: () => header,
      actionOf: () => ({ cwd: gate, rootTrusted: true }),
    }),
    header,
    '★ 服务没注册时，会话本体上的 header.cwd 是官方兜底',
  );
});

test('★★ sessionWorkspaceOf：服务抛错 → 回退（不许让证据跑不了）', () => {
  const header = tempDir('ws-header3');
  assert.equal(
    sessionWorkspaceOf({}, {
      hostDirectoryOf: () => { throw new Error('service disposed'); },
      headerCwdOf: () => header,
    }),
    header,
  );
  assert.equal(
    sessionWorkspaceOf({}, {
      hostDirectoryOf: () => { throw new Error('service disposed'); },
      headerCwdOf: () => '',
      actionOf: () => ({ cwd: '', rootTrusted: false }),
      rememberedOf: () => '',
    }),
    '',
    '★ 全都拿不到 → 空串（交给 resolveEvidenceCwd 兜底到 process.cwd()）',
  );
});

test('★★ sessionWorkspaceOf：服务返回值不是绝对目录 / 不存在 → 视为无效继续回退', () => {
  const header = tempDir('ws-header4');
  const junk = ['relative/dir', '/definitely/not/exist', '   '];
  for (const value of junk) {
    assert.equal(
      sessionWorkspaceOf({}, { hostDirectoryOf: () => value, headerCwdOf: () => header }),
      header,
      `★ 「${value}」这种返回值必须被当成无效（否则会把证据送进不存在的目录）`,
    );
  }
});

test('★★ sessionWorkspaceOf：①②都没有 → ③ 允许范围闸判「可信」时用它', () => {
  const dir = tempDir('ws-trusted');
  assert.equal(
    sessionWorkspaceOf({}, {
      hostDirectoryOf: () => '',
      headerCwdOf: () => '',
      actionOf: () => ({ cwd: dir, rootTrusted: true }),
    }),
    dir,
  );
});

test('★★ sessionWorkspaceOf：判定说「不可信 / 退化根」→ 不返回它（继续看 ④ 台账）', () => {
  const a = tempDir('ws-untrusted');
  const b = tempDir('ws-remembered');
  const base = { hostDirectoryOf: () => '', headerCwdOf: () => '' };
  assert.equal(
    sessionWorkspaceOf({}, { ...base, actionOf: () => ({ cwd: a, rootTrusted: false }), rememberedOf: () => b }),
    b,
    '★ 不可信的根绝不能当工作目录；台账里有可信根就用它',
  );
  assert.equal(
    sessionWorkspaceOf({}, { ...base, actionOf: () => ({ cwd: a, rootTrusted: false }) }),
    '',
    '★ 台账也没有 → 空串，绝不返回那个不可信根',
  );
});

test('★ sessionWorkspaceOf：判定抛错 → 当作没拿到（不许把证据搞挂）', () => {
  const b = tempDir('ws-throw');
  const base = { hostDirectoryOf: () => '', headerCwdOf: () => '' };
  assert.equal(
    sessionWorkspaceOf({}, {
      ...base,
      actionOf: () => { throw new Error('boom'); },
      rememberedOf: () => b,
    }),
    b,
  );
  assert.equal(
    sessionWorkspaceOf({}, {
      ...base,
      actionOf: () => { throw new Error('boom'); },
      rememberedOf: () => { throw new Error('x'); },
    }),
    '',
  );
});

test('★ sessionWorkspaceOf：默认依赖与「允许范围闸」同源（不另猜一套字段顺序，也不抛）', () => {
  const got = sessionWorkspaceOf();
  assert.equal(typeof got, 'string');
  assert.equal(sessionWorkspaceOf(null, {}), got, '★ 空 exec 与 null 行为一致（不抛）');
  const action = actionFromExecution({});
  const expected = action.rootTrusted === true ? String(action.cwd).trim() : '';
  assert.equal(got, expected, '★ 默认依赖必须复用 actionFromExecution 的结论');
});

// ── ③ 真跑：相对路径证据在「会话工作区」里能跑通 ───────────────────────────

test('★★ 相对路径证据：cwd 指向临时目录时 `node check.mjs` 跑得通（这正是真机缺的那一环）', async () => {
  const dir = tempDir('evidence-relative');
  fs.writeFileSync(
    path.join(dir, 'check.mjs'),
    "process.stdout.write('EVIDENCE_OK');\n",
    'utf8',
  );
  const ok = await runEvidenceCommand('node check.mjs', dir);
  assert.equal(ok.exitCode, 0, `★ 在会话工作区里相对路径必须能跑通（输出：${ok.output}）`);
  assert.ok(ok.output.includes('EVIDENCE_OK'), `★ 要拿到真实输出（实际：${ok.output}）`);
  const elsewhere = tempDir('evidence-elsewhere');
  const bad = await runEvidenceCommand('node check.mjs', elsewhere);
  assert.notEqual(bad.exitCode, 0, '★ 换一个目录同一条相对命令就该失败 —— 证明 cwd 生效了');
});

// ── ④ 接线：handleAccept 真的用了 resolveEvidenceCwd（含注入解析器）──────────

test('★★ handleAccept：证据命令的执行目录 = 会话工作区（不是宿主进程目录）', async () => {
  const dir = tempDir('accept-cwd');
  const ledger = createLedger(memoryLedgerPort());
  const declare = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger })
    .find((def) => def.name === 'goal_lifecycle');
  await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试套件'] }, EXEC);

  const seen = [];
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async (command, cwd) => {
      seen.push({ command, cwd });
      return {
        exitCode: 0,
        output: 'ok',
        failureKind: 'ok',
        envFailed: false,
        timedOut: false,
        errorCode: '',
      };
    },
  });
  const accept = defs.find((def) => def.name === 'goal_milestone');
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node check.mjs' },
    { agent: { session: { id: 's1', cwd: dir } } },
  );
  assert.equal(result.ok, true, `标完成必须成功（实际：${result.message}）`);
  assert.equal(seen.length, 1, '★ 证据只跑一次');
  assert.equal(seen[0].cwd, dir, '★★ 执行目录必须是会话工作区');
  assert.equal(result.cwd, dir, '★ 返回值里继续如实回显这个 cwd');
});

test('★★ handleAccept：注入的 sessionWorkspace 优先于 exec 里的根（A/B/C 端到端）', async () => {
  const a = tempDir('accept-injected-A');
  const b = tempDir('accept-exec-B');
  const ledger = createLedger(memoryLedgerPort());
  const declare = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger })
    .find((def) => def.name === 'goal_lifecycle');
  await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试套件'] }, EXEC);

  const seen = [];
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    sessionWorkspace: () => a,
    runEvidence: async (command, cwd) => {
      seen.push(cwd);
      return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    },
  });
  const accept = defs.find((def) => def.name === 'goal_milestone');
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node check.mjs' },
    { agent: { session: { id: 's1', cwd: b } } },
  );
  assert.equal(result.ok, true);
  assert.equal(seen[0], a, '★ 注入的解析器赢过 exec 里的根');
  assert.equal(result.cwd, a);
});

test('★ handleAccept：cwd 仍然**不是**工具参数（模型传了也不认）', async () => {
  const dir = tempDir('accept-cwd-param');
  const evil = tempDir('accept-cwd-evil');
  const ledger = createLedger(memoryLedgerPort());
  const declare = buildGoalToolDefinitions({
    downgradeApproved: async () => true, ledger })
    .find((def) => def.name === 'goal_lifecycle');
  await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ['跑通测试套件'] }, EXEC);
  const seen = [];
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async (command, cwd) => {
      seen.push(cwd);
      return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    },
  });
  const accept = defs.find((def) => def.name === 'goal_milestone');
  const exec = { agent: { session: { id: 's1', cwd: dir } } };
  // ★ 第十四组之后：合并入口对入参是严格模式，cwd 不在白名单里会被**直接拒收**——
  //   比原来的「传了也不认」更强，所以这里断言的就是这条新契约。
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node check.mjs', cwd: evil }, exec);
  assert.equal(result.ok, false, '★★ 带 cwd 的 accept 必须被拒（cwd 不是合法入参）');
  assert.match(result.message, /不接受这些字段：cwd/u, '★ 拒绝文案要点名是 cwd 这一项');
  assert.equal(seen.length, 0, '★ 入参被拒时根本不该去跑证据命令（更谈不上用谁的 cwd）');
  // 对照组：不带 cwd 时正常放行，且用的确实是会话工作区。
  const okRun = await accept.execute({ action: 'accept', index: 1, evidence: 'node check.mjs' }, exec);
  assert.equal(okRun.ok, true, '★ 对照组必须能过，否则上面的拒绝说明不了任何问题');
  assert.equal(seen[0], dir, '★★ 证据在会话工作区里跑（模型没法把 cwd 挪到别处）');
  assert.notEqual(seen[0], evil);
});

// ── ⑤ 接线钉死：index.js 用**官方接口**解析会话工作区，且真的传给了 tools ────
//
// ★ 为什么用源码断言：这个坑的形态是「实现有了但没接线 / 接线了但来源不对」——
//   行为测试在假服务下全绿、真机照样坏。所以这三条直接盯源码。

test('★★ 接线：index.js 的 registerGoalTools 调用传了 sessionWorkspace 解析器', () => {
  const source = sourceOf('index.js');
  assert.ok(source.includes('export function sessionWorkspaceOf('), '★ sessionWorkspaceOf 必须存在并导出');
  assert.ok(
    /sessionWorkspace:\s*\(exec\)\s*=>\s*sessionWorkspaceOf\(exec,\s*\{/.test(source),
    '★★ registerGoalTools 的调用处必须真的把 sessionWorkspace 传进去',
  );
  assert.ok(
    source.includes("String(sessionRoots.get(sessionId) ?? '')"),
    '★ 台账只复用 sessionRoots（可信根），不许拿 sessionWrites 的子目录当根',
  );
});

test('★★ 接线：解析器优先用官方 workingDirectory 服务，且**每次现取不缓存**', () => {
  const source = sourceOf('index.js');
  assert.ok(
    source.includes("ctx.get('workingDirectory')"),
    '★★ 必须走官方可选访问 ctx.get(\'workingDirectory\')（官方声明 requiresUndefinedCheck）',
  );
  assert.ok(
    /hostDirectoryOf:/.test(source),
    '★ 解析器必须把官方服务接成 ① 号来源',
  );
  assert.ok(
    /service\.get\(session\)/.test(source),
    '★ 取值必须是官方签名 get(session: Session): string',
  );
  // 「每次现取、不缓存」的判据：服务引用是在解析器**内部**通过 ctx.get 取的（不在 apply 里提前存一份）。
  const applyBody = source.slice(source.indexOf('registerGoalTools(ctx, {'));
  assert.ok(
    applyBody.indexOf("ctx.get('workingDirectory')") < applyBody.indexOf('headerCwdOf:'),
    '★ 服务必须在解析器内部现取（服务可能晚于本插件就绪；提前缓存会导致重启后永远查不到）',
  );
  assert.ok(source.includes('headerCwdOf:'), '★ ② SessionHeader.cwd 兜底必须在');
});

// ── ⑥ A5-F1：把**中间层**（registerGoalTools）的转手也钉住 ─────────────────
//
// ★ 复核实测过的缺口：只断言 `src/index.js` 的调用行时，把 `src/tools.js` 里
//   `...(typeof sessionWorkspace === 'function' ? { sessionWorkspace } : {})` 删掉，
//   673 条仍然全绿 —— 因为测试都直接调 `buildGoalToolDefinitions`。
//   这正是本仓 tools.js 注释里记过的「中间层不转手，单测全绿、真机永远拿不到」类回归。
//   所以这里补两条：①**走真注册路径**（照 tools.test.mjs 的写法，失败才最有说服力）；
//   ②源码级断言，把那一行和 handleAccept 的调用参数都钉住。

test('★★ A5-F1：走**真注册路径**（registerGoalTools）时，sessionWorkspace 必须被转手下去', async () => {
  const { registerGoalTools } = await import('../src/tools.js');
  const dir = tempDir('f1-real-register');
  const execB = tempDir('f1-exec-B');
  const ledger = createLedger(memoryLedgerPort());
  const registered = new Map();
  const ctx = {
    inject: (_deps, fn) => fn({
      tools: {
        register: (definition) => {
          registered.set(definition.name, definition);
          return () => {};
        },
      },
    }),
    on: () => {},
  };

  const seen = [];
  registerGoalTools(ctx, {
    ledger,
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    // ★ 注入解析器给 A，exec 给 B → 真注册路径下必须用 A（说明中间层真的转手了）
    sessionWorkspace: () => dir,
    runEvidence: async (command, cwd) => {
      seen.push(cwd);
      return { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' };
    },
  });

  const accept = registered.get('goal_milestone');
  assert.ok(accept, '★ goal_item 要被真注册出来');
  await registered.get('goal_lifecycle').execute({ action: 'declare',  objective: '看板目标', acceptance: ['跑通测试套件'] },
    { agent: { session: { id: 's1', cwd: execB } } },
  );
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node check.mjs' },
    { agent: { session: { id: 's1', cwd: execB } } },
  );

  assert.equal(result.ok, true, `标完成必须成功（实际：${result.message}）`);
  assert.equal(seen.length, 1);
  assert.equal(
    seen[0],
    dir,
    '★★ 真注册路径下注入解析器必须生效 —— 这一条就是「中间层没转手」的探针（删掉那行会变红）',
  );
  assert.equal(result.cwd, dir);
});

test('★★ A5-F1：源码级断言 —— tools.js 的中间层转手 + handleAccept 的调用参数都钉住', () => {
  const source = sourceOf('tools.js');
  assert.ok(
    /\.\.\.\(typeof sessionWorkspace === 'function' \? \{ sessionWorkspace \} : \{\}\),/.test(source),
    '★★ registerGoalTools → buildGoalToolDefinitions 必须真的转手 sessionWorkspace（删掉这行会让 A5 静默退化成 process.cwd()）',
  );
  assert.ok(
    /^\s*sessionWorkspace = null,$/m.test(source),
    '★ registerGoalTools 的 opts 解构里必须有 sessionWorkspace（不然上面那行永远拿到 null）',
  );
  assert.ok(
    /const evidenceCwd = resolveEvidenceCwd\(execCtx, process\.cwd\(\), sessionWorkspace\);/.test(source),
    '★ handleAccept 的 resolveEvidenceCwd 调用必须显式传 sessionWorkspace（第三个参数）',
  );
  assert.ok(
    /function registerGoalTools\(/.test(source),
    '★ 断言对象是 registerGoalTools（真机注册路径），不是只给测试用的 builder',
  );
});

// ── ⑦ A5-F2：两边口径统一（agent.session.cwd 不得被 env.PWD 压过）──────────
//
// ★ 复核点出的不一致：`sessionWorkspaceOf` 以前只走 `detectWorkspaceRoot`（不看 `exec.agent.session.cwd`），
//   而 `resolveEvidenceCwd` 的候选列表恰好认它；更糟的是 `detectWorkspaceRoot` 会把
//   `env.PWD` / `DSH_WORKSPACE` 当可信根 → 环境变量能**压过**会话自己记录的目录。
//   现在两边都是：官方服务 → agent.session.cwd → header.cwd → 闸判定（含 env.PWD）→ 台账 → fallback。

test('★★ A5-F2：sessionWorkspaceOf 认 exec.agent.session.cwd（服务没注册时也不许漏）', () => {
  const dir = tempDir('f2-session-cwd');
  assert.equal(
    sessionWorkspaceOf(
      { agent: { session: { id: 's1', cwd: dir } } },
      { hostDirectoryOf: () => '', headerCwdOf: () => '' },
    ),
    dir,
    '★ 注入方必须和 resolveEvidenceCwd 认同一批字段（agent.session.cwd）',
  );
  assert.equal(
    sessionWorkspaceOf({ session: { cwd: dir } }, { hostDirectoryOf: () => '', headerCwdOf: () => '' }),
    dir,
    '★ exec.session.cwd 同样认',
  );
});

test('★★ A5-F2 反证：env.PWD 指向一个存在且非退化的目录时，**不许压过** agent.session.cwd', () => {
  const pwdDir = tempDir('f2-env-pwd');
  const sessionDir = tempDir('f2-session-wins');
  const saved = process.env.PWD;
  process.env.PWD = pwdDir; // 真实存在、非退化根 → detectWorkspaceRoot 会把它当 trusted
  try {
    // ① 注入方（sessionWorkspaceOf）：默认依赖会走 actionFromExecution（读 env.PWD），
    //    但 agent.session.cwd 必须排在它**前面**。
    assert.equal(
      sessionWorkspaceOf({ agent: { session: { id: 's1', cwd: sessionDir } } }, {}),
      sessionDir,
      '★★ 会话自己记录的目录 > 进程环境里的 PWD（反证：这里若返回 PWD 就说明口径没统一）',
    );
    // ② 候选列表（resolveEvidenceCwd）在同一种 exec 形状下给出**同一个**结论 —— 两边同源。
    assert.equal(
      resolveEvidenceCwd({ agent: { session: { id: 's1', cwd: sessionDir } } }, pwdDir),
      sessionDir,
      '★ 两边口径必须一致：候选列表也认 agent.session.cwd',
    );
    // ③ 没有 agent.session.cwd 时，注入方才会落到 env.PWD（说明 PWD 只是**兜底**，不是优先项）。
    //    ★ 比较前统一分隔符：`detectWorkspaceRoot` 会把路径归一化成 `/`（rules.js 的 normalizePath）。
    const fromPwd = sessionWorkspaceOf({}, { hostDirectoryOf: () => '', headerCwdOf: () => '' });
    assert.equal(
      fromPwd.replace(/\\/g, '/'),
      pwdDir.replace(/\\/g, '/'),
      '★ PWD 仍然可用 —— 但它只能排在 session.cwd 之后',
    );
  } finally {
    if (saved === undefined) delete process.env.PWD;
    else process.env.PWD = saved;
  }
});

// ═══════════════ v5（0.5.0）/ P3 / P8：判据冻结后的执行口径 ═══════════════

/** 造一份「已声明契约」的账本 + 工具集（会话工作区 = dir）。 */
async function workspaceTools(dir, extra = {}) {
  const ledger = createLedger(memoryLedgerPort());
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    sessionWorkspace: () => dir,
    ...extra,
  });
  const declare = defs.find((def) => def.name === 'goal_lifecycle');
  const accept = defs.find((def) => def.name === 'goal_milestone');
  return { ledger, defs, declare, accept };
}

test('★★ P3：同一条命令在**相关文件变了**之后允许重跑（只拦「命令同且文件未变」）', async () => {
  const dir = tempDir('p3-fingerprint');
  const script = path.join(dir, 'proof.mjs');
  fs.writeFileSync(script, 'process.stdout.write("PROOF V1");\n');
  const { ledger, declare, accept } = await workspaceTools(dir, {
    runEvidence: async () => ({ exitCode: 1, output: 'FAILED', failureKind: 'failed' }),
  });
  await declare.execute({ action: 'declare', objective: 'P3 目标', acceptance: ['跑通测试套件'] }, EXEC);

  const evidence = 'node proof.mjs';
  const first = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(first.ok, false, '★ 第一次没通过（退出码非 0）');
  assert.notEqual(first.repeatEvidence, true, '★ 第一次不是「原样重复」');

  // ★★ P3 的正题：**相关文件的内容变了** ⇒ 指纹变了 ⇒ 允许再跑一次。
  fs.writeFileSync(script, 'process.stdout.write("PROOF V2");\n');
  const second = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(second.ok, false, '★ 还是没过（命令本身失败）');
  assert.notEqual(
    second.repeatEvidence,
    true,
    '★★ 文件变了就不许按「原样重复」退回 —— 文件变了就该重新跑（P3）',
  );

  // ★ 反过来：文件**没变** ⇒ 指纹一样 ⇒ 仍然按「原样重复」挡下（不跑命令）。
  const third = await accept.execute({ action: 'accept', index: 1, evidence }, EXEC);
  assert.equal(third.repeatEvidence, true, '★★ 命令同且文件未变 ⇒ 才按原样重交挡下');
  const history = await ledger.history('s1');
  assert.equal(
    history.filter((one) => one.kind === 'reject').length,
    2,
    '★ 被挡下的那次不许再写一条 reject（不占补证次数）',
  );
});

test('★★ P8：check 的 cwd 越出会话工作区 ⇒ 直接拒绝（命令一个字都不许执行）', async () => {
  const dir = tempDir('p8-cwd');
  let ran = 0;
  const { ledger, accept } = await workspaceTools(dir, {
    runEvidence: async () => {
      ran += 1;
      return { exitCode: 0, output: 'ok', failureKind: 'ok' };
    },
  });
  // ★ 直接把契约写进账本（**绕过写侧校验**）—— 写侧本来就会拒掉越界的 cwd，
  //   这里要测的是**运行期**那道闸（老契约 / 手改过的账本也得挡住）。
  await ledger.append({
    goalId: 's1',
    revision: 0,
    at: Date.now(),
    kind: 'declare',
    from: null,
    to: {
      objective: 'P8 目标',
      allow: [],
      deny: [],
      milestones: [{
        id: 'm1',
        title: '跑通测试',
        acceptance: [{
          id: 'a1',
          claim: '单测全绿',
          judge: 'machine',
          rubric: [],
          checks: [{
            id: 'c1',
            kind: 'command',
            command: 'node --version',
            // ★ 越界：`..` 逃出工作区。
            cwd: '../outside-the-workspace',
          }],
        }],
      }],
    },
    reason: '测试用契约',
    by: 'model',
  });

  const result = await accept.execute({ action: 'accept', index: 1, milestone: 'a1' }, EXEC);
  assert.equal(result.ok, false, '★ 越界的 cwd 不许判通过');
  assert.ok(
    result.message.includes('cwd'),
    `★ 要说清是 cwd 的问题（实际：${result.message}）`,
  );
  assert.ok(
    result.message.includes('工作区'),
    `★ 要说清「cwd 只能在工作区内」（实际：${result.message}）`,
  );
  assert.equal(ran, 0, '★★ 越界的 cwd 一个命令都不许执行');
});

test('★★ P8 / F3：脚本类证据 —— 脚本内部随便写；**命令行参数里有元字符就拒跑**（不静默丢弃）', async () => {
  const dir = tempDir('p8-script');
  fs.writeFileSync(
    path.join(dir, 'proof.mjs'),
    [
      "import { execSync } from 'node:child_process';",
      // ★ 脚本内部可以有多条命令 / shell 元字符（这里是 `&&`）——
      //   ★ 只用 shell 内建命令（echo）：不依赖任何外部可执行文件（否则换个环境就飘）。
      "const out = execSync('echo one && echo two').toString().trim().split(/\\s+/u).join('-');",
      "process.stdout.write('PROOF ' + out);",
    ].join('\n'),
  );

  // ① 直接命令带元字符 ⇒ 仍然拒跑（黑名单只管**直接命令**）。
  const direct = await runEvidenceCommand('node -e "1" | more', dir);
  assert.equal(direct.exitCode, 1, '★ 直接命令带元字符必须拒跑');
  assert.ok(direct.output.includes('拒绝执行'), `要说清是被拒了（实际：${direct.output}）`);

  // ② 脚本类证据（命令行**不带**元字符）⇒ 照跑，脚本内部的管道/多条命令由脚本自己负责。
  const scripted = await runEvidenceCommand('node proof.mjs', dir);
  assert.equal(scripted.exitCode, 0, `★★ 脚本类证据必须能跑（实际：${scripted.output}）`);
  assert.ok(scripted.output.includes('PROOF one-two'), `要拿到脚本的真实输出（实际：${scripted.output}）`);

  // ③ ★★ F3：脚本调用的**参数**里有 shell 元字符 ⇒ 拒跑 + 中文原因（不许静默当普通参数）。
  for (const command of ['node proof.mjs && node other.mjs', 'node proof.mjs | more', 'node proof.mjs ; node other.mjs']) {
    const refused = await runEvidenceCommand(command, dir);
    assert.equal(refused.exitCode, 1, `★ 带元字符的脚本调用必须拒跑：${command}`);
    assert.ok(
      refused.output.includes('拒绝执行'),
      `★ 要说清是被拒了（实际：${refused.output}）`,
    );
    assert.ok(
      refused.output.includes('写进脚本文件'),
      `★ 要告诉模型怎么办：把管道/多条命令写进脚本文件（实际：${refused.output}）`,
    );
  }
});

test('★★ P8：expect.absent —— 证明「某句**不存在**」也是通过的判据（以前一律算失败）', async () => {
  const passed = await runContractCheck(
    { id: 'c1', kind: 'command', command: 'echo hi', expect: { absent: ['ERROR'] } },
    { runCommand: async () => ({ exitCode: 0, output: 'hi' }) },
  );
  assert.equal(passed.passed, true, '★ 输出里没有那一段 ⇒ 通过');

  const hit = await runContractCheck(
    { id: 'c1', kind: 'command', command: 'echo hi', expect: { absent: ['hi'] } },
    { runCommand: async () => ({ exitCode: 0, output: 'hi' }) },
  );
  assert.equal(hit.passed, false, '★ 输出里有那一段 ⇒ 不过');
  assert.ok(hit.reason.includes('hi'), `要说清是哪一段（实际：${hit.reason}）`);

  // ★ expect.contains 仍然照旧（老口径一个字没变）。
  const contains = await runContractCheck(
    { id: 'c1', kind: 'command', command: 'echo hi', expect: { contains: ['hi'] } },
    { runCommand: async () => ({ exitCode: 0, output: 'hi' }) },
  );
  assert.equal(contains.passed, true);
  const missing = await runContractCheck(
    { id: 'c1', kind: 'command', command: 'echo hi', expect: { contains: ['bye'] } },
    { runCommand: async () => ({ exitCode: 0, output: 'hi' }) },
  );
  assert.equal(missing.passed, false);
});

test('★★ F6：file 类 check 的 path 与 cwd **同一口径**限界（绝对路径 / .. 逃逸一律拒，中文原因）', async () => {
  const dir = tempDir('f6-file-path');

  // ① 读侧：绝对路径 ⇒ 拒。
  const absolute = await runContractCheck(
    { id: 'c1', kind: 'file', path: path.join(dir, 'x.txt') },
    { workspaceRoot: dir },
  );
  assert.equal(absolute.passed, false, '★ 绝对路径必须拒（不然就是一条任意读盘的口子）');
  assert.ok(absolute.reason.includes('相对路径'), `★ 要说清（实际：${absolute.reason}）`);

  // ② 读侧：`..` 逃逸 ⇒ 拒。
  const escape = await runContractCheck(
    { id: 'c1', kind: 'file', path: '../outside/x.txt' },
    { workspaceRoot: dir },
  );
  assert.equal(escape.passed, false, '★ .. 逃逸必须拒');
  assert.ok(escape.reason.includes('工作区'), `★ 要说清（实际：${escape.reason}）`);

  // ③ 读侧：工作区内的相对路径 ⇒ 照常判。
  fs.writeFileSync(path.join(dir, 'ok.txt'), 'PROOF');
  const inside = await runContractCheck(
    { id: 'c1', kind: 'file', path: 'ok.txt', expect: { contains: ['PROOF'] } },
    { workspaceRoot: dir },
  );
  assert.equal(inside.passed, true, `★ 工作区内的相对路径必须能判（实际：${inside.reason}）`);

  // ④ 写侧：同一口径（绝对路径 / `..` 一律拒，中文原因）。
  assert.throws(
    () => normalizeContractCheck({ kind: 'file', path: path.join(dir, 'x.txt') }),
    /相对路径/u,
    '★ 写侧也要拒绝对路径',
  );
  assert.throws(
    () => normalizeContractCheck({ kind: 'file', path: '../x.txt' }),
    /\.\./u,
    '★ 写侧也要拒 .. 逃逸',
  );
});

test('★★ F7③：file 类 check 支持「文件**不存在**」的语义（expect.exists:false）', async () => {
  const dir = tempDir('f7-exists');

  // ① 文件确实不在 ⇒ 这条判据成立。
  const gone = await runContractCheck(
    { id: 'c1', kind: 'file', path: 'gone.txt', expect: { exists: false } },
    { workspaceRoot: dir },
  );
  assert.equal(gone.passed, true, '★ 文件不在 ⇒ 「已经删干净了」成立');

  // ② 文件还在 ⇒ 判不过，并说清为什么。
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'still here');
  const still = await runContractCheck(
    { id: 'c1', kind: 'file', path: 'gone.txt', expect: { exists: false } },
    { workspaceRoot: dir },
  );
  assert.equal(still.passed, false, '★ 文件还在 ⇒ 判不过');
  assert.ok(still.reason.includes('还在'), `★ 要说清（实际：${still.reason}）`);

  // ③ 不给 exists 时：文件必须存在（老口径）。
  const missing = await runContractCheck(
    { id: 'c1', kind: 'file', path: 'never-existed.txt' },
    { workspaceRoot: dir },
  );
  assert.equal(missing.passed, false, '★ 默认必须存在');
  assert.ok(missing.reason.includes('读不到'), `★ 要说清（实际：${missing.reason}）`);
});
