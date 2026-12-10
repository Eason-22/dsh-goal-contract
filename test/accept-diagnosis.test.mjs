/**
 * ★★★ t29：**勾不上诊断**（施工总纲 §15.4 规格 C 接线）。
 *
 * 病根（真机读数：2488 次里程碑被拒）：
 *   模型只拿到一句「证据不够」或「退出码 1」，不知道是
 *   **活没干** / **环境坏了** / **证据写脆了** / **标准本身写错了** ——
 *   于是一遍遍换证据撞墙（补证 2 次后锁死）。
 *
 * 本文件钉住四件事：
 *   ① 每次被拒都带 `diagnosis`（category / why / ≥3 个 nextSteps，带工具与参数提示）；
 *   ② **真失败**不许给「可以勾」的建议（canMark=false、nextSteps 里一个「勾」字都没有）；
 *   ③ **环境类失败照旧不写 reject、不占补证次数**（既有口径一个字不改），
 *      但同样带诊断（类别 = env，且明确说这次不算补证失败）；
 *   ④ 新字段在 `output.schema` 里声明（宿主按严格 schema 校验返回值，漏声明 = 工具报废）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildGoalToolDefinitions } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';
import { ACCEPT_PRECHECK_CATEGORIES, ACCEPT_PRECHECK_ACTIONS, ACCEPT_PRECHECK_RETRY_POLICY } from '../src/accept-precheck.js';

const EXEC = { agent: { session: { id: 's1' } } };
const ACCEPTANCE = ['跑通测试套件'];

const toolOf = (defs, name) => defs.find((def) => def.name === name);

/** 造一个「已声明契约」的账本。 */
async function declaredLedger() {
  const ledger = createLedger(memoryLedgerPort());
  const declare = toolOf(buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger }), 'goal_lifecycle');
  const declared = await declare.execute({ action: 'declare', objective: '看板目标', acceptance: ACCEPTANCE }, EXEC);
  assert.equal(declared.ok, true, `声明契约必须成功（实际：${declared.message}）`);
  return ledger;
}

/** 一台可控的证据执行器：`state.run` 决定这次跑出什么读数。 */
function runOf(state) {
  return async () => state.run;
}

test('★ 真失败（退出码 1，无环境/引号信号）→ diagnosis.category=real-failure，且不给「可以勾」建议', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' },
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOf(state) });
  const accept = toolOf(defs, 'goal_milestone');
  const rejected = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/x.test.mjs' }, EXEC);

  assert.equal(rejected.ok, false, '真失败不许算完成');
  assert.ok(rejected.diagnosis, '★ 每次被拒都要带 diagnosis');
  assert.equal(rejected.diagnosis.category, 'real-failure', '★ 退出码非 0 且不是环境/引号问题 = 真失败');
  assert.equal(typeof rejected.diagnosis.why, 'string');
  assert.notEqual(rejected.diagnosis.why.trim(), '', '★ 要说清为什么判成这一类');
  assert.equal(rejected.diagnosis.canMark, false, '★ 真失败明确不许勾');
  assert.equal(rejected.diagnosis.countsAsRetryAttempt, true, '★ 真失败算一次补证失败（既有口径）');

  // ② ≥3 个下一步，带工具名与参数提示，而且**一个「勾」字都不许有**
  assert.ok(rejected.diagnosis.nextSteps.length >= 3, '★ 至少三个下一步');
  for (const step of rejected.diagnosis.nextSteps) {
    assert.ok(step.tool && step.tool.trim() !== '', '★ 每个下一步都要带工具名');
    assert.ok(step.params && step.params.trim() !== '', '★ 每个下一步都要带参数提示');
    assert.ok(ACCEPT_PRECHECK_ACTIONS.includes(step.action), `★ 动作取自白名单（实际：${step.action}）`);
    assert.equal(
      JSON.stringify(step).includes('勾'),
      false,
      `★ 真失败不许出现「勾」这类建议：${JSON.stringify(step)}`,
    );
  }
  // message 里也要有（模型只读得到 message 的那条路径同样要看见）
  assert.match(String(rejected.message), /为什么勾不上/u, '★ message 里要有诊断段');
  assert.match(String(rejected.message), /下一步 · 三条/u, '★ message 里要列三个下一步');
  // ★ 而**完整参数**（tool + params）在结构化字段里 —— message 刻意只放短名（有长度预算）。
  assert.ok(rejected.diagnosis.nextSteps.every((step) => step.tool && step.params));
});

test('★ 环境类失败：不写 reject、不占补证次数，但同样带诊断（category=env）', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 1, output: 'spawn EPERM: operation not permitted', failureKind: 'env', envFailed: true, timedOut: false, errorCode: 'EPERM' },
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOf(state) });
  const accept = toolOf(defs, 'goal_milestone');
  const result = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(result.ok, false);
  assert.equal(result.envFailed, true, '★ 既有结构化标记一个字不改');
  assert.ok(result.diagnosis, '★ 环境类也要给诊断（模型要看出「不是活没干」）');
  assert.equal(result.diagnosis.category, 'env');
  assert.equal(result.diagnosis.countsAsRetryAttempt, false, '★ 环境类不占补证次数（诊断里也要这么说）');
  assert.match(String(result.message), /不算补证失败/u, '★ 既有文案一个字不改');

  const history = await ledger.history('s1');
  assert.equal(history.filter((entry) => entry.kind === 'reject').length, 0, '★ 环境类一条 reject 都不许写');
  assert.equal(history.filter((entry) => entry.kind === 'accept').length, 0, '★ 也不许写 accept');
});

test('★ 证据写脆了（退出码 1 + 引号类报错）→ brittle-evidence，不是「活没干」', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 1, output: 'unexpected EOF while looking for matching `"\': 引号未闭合', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' },
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOf(state) });
  const accept = toolOf(defs, 'goal_milestone');
  const rejected = await accept.execute({ action: 'accept', index: 1, evidence: 'grep -n "TODO" src/a.js' }, EXEC);

  assert.equal(rejected.ok, false);
  assert.equal(rejected.diagnosis?.category, 'brittle-evidence', `★ 实际：${rejected.diagnosis?.category}`);
  assert.equal(JSON.stringify(rejected.diagnosis.nextSteps).includes('file'), true, '★ 建议里要给 file 证据这条路');
});

test('★ 跑通了但二审说不够（理由不可执行）→ evidence-mismatch，并补一句可执行的下一步', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 0, output: 'v22.11.0', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' },
  };
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: runOf(state),
    reviewEvidence: async () => ({ verdict: 'insufficient', reason: '证据不够', degraded: false }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  const rejected = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);

  assert.equal(rejected.ok, false, '二审说不够就不许算完成');
  assert.ok(rejected.diagnosis, '★ 二审拒绝同样要带诊断');
  assert.equal(rejected.diagnosis.category, 'evidence-mismatch', `★ 实际：${rejected.diagnosis.category}`);
  assert.ok(rejected.reviewNextStep && rejected.reviewNextStep.trim() !== '',
    '★ 二审理由不可执行时必须补一句「下一步怎么做」');
  assert.match(String(rejected.message), /node --test|file 证据/u, '★ 下一步要具体到能照做');
});

test('★ 二审理由已经可执行时，不再硬塞一句（原文照留）', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' },
  };
  const defs = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: runOf(state),
    reviewEvidence: async () => ({
      verdict: 'insufficient',
      reason: '缺「命令输出里有 pass 行」这条读数 —— 请跑 node --test test/x.test.mjs 并贴出 pass 行',
      degraded: false,
    }),
  });
  const accept = toolOf(defs, 'goal_milestone');
  const rejected = await accept.execute({ action: 'accept', index: 1, evidence: 'echo ok' }, EXEC);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reviewNextStep, '', '★ 可执行就不重复补话（避免把二审原文淹没）');
  assert.match(String(rejected.message), /缺「命令输出里有 pass 行」/u, '★ 原话照留');
});

test('★ 输出 schema：diagnosis / needsHuman / reviewerAbstained / reviewNextStep 都要声明', () => {
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger: createLedger(memoryLedgerPort()) });
  const accept = toolOf(defs, 'goal_milestone');
  const properties = accept?.output?.schema?.properties;
  assert.ok(properties, '★ goal_item 必须有 output.schema');
  assert.equal(properties.diagnosis?.type, 'object', '★ 必须声明 diagnosis');
  assert.equal(properties.needsHuman?.type, 'boolean', '★ 必须声明 needsHuman');
  assert.equal(properties.reviewerAbstained?.type, 'boolean', '★ 必须声明 reviewerAbstained');
  assert.equal(properties.reviewNextStep?.type, 'string', '★ 必须声明 reviewNextStep');
});

// ─────────────────────────────────────────────────────────────────────────────
// t70（修 t55 审查的 O2）：这批新字段「**声明在、产出侧也在**」——
// 只声明不产出、或只产出不声明，宿主与真机都会说不到同一件事。
//
// ★ 为什么这条守卫不可省：这五个字段住在**宽松**的顶层节点里（additionalProperties: true），
//   宿主不会因为「漏声明」判 invalid output ⇒ 光靠 schema-guard 只会记成「观察」，不会变红。
//   ⇒ 这里把它钉成**硬断言**：删掉声明、或产出侧不再给这个字段，本用例立刻变红。
// ─────────────────────────────────────────────────────────────────────────────
test('★★ 这批新字段「声明在、产出侧也在」（删掉声明必须变红）', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 1, output: 'assertion failed: 3 !== 4', failureKind: 'failed', envFailed: false, timedOut: false, errorCode: '' },
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOf(state) });
  const accept = toolOf(defs, 'goal_milestone');
  const lifecycle = toolOf(defs, 'goal_lifecycle');

  // ── 声明侧：五个字段都必须在 schema 里声明。
  const props = accept?.output?.schema?.properties;
  assert.ok(props, '★ goal_item 必须有 output.schema');
  assert.equal(props.diagnosis?.type, 'object', '★ 必须声明 diagnosis');
  assert.equal(props.needsHuman?.type, 'boolean', '★ 必须声明 needsHuman');
  assert.equal(props.reviewerAbstained?.type, 'boolean', '★ 必须声明 reviewerAbstained');
  assert.equal(props.reviewNextStep?.type, 'string', '★ 必须声明 reviewNextStep');
  assert.equal(
    lifecycle?.output?.schema?.properties?.acceptancePreflight?.type,
    'object',
    '★ goal_lifecycle 必须声明 acceptancePreflight',
  );
  assert.equal(
    toolOf(defs, 'goal_lifecycle')?.output?.schema?.properties?.acceptancePreflight?.type,
    'object',
    '★ goal_contract 也必须声明 acceptancePreflight',
  );

  // ── 产出侧①：诊断真的产出了（不是只声明）。
  const rejected = await accept.execute({ action: 'accept', index: 1, evidence: 'node --test test/x.test.mjs' }, EXEC);
  assert.ok(rejected.diagnosis && typeof rejected.diagnosis === 'object', '★ 产出侧必须真有 diagnosis');
  assert.ok(Object.keys(rejected.diagnosis).length > 0, '★ diagnosis 不许是空壳');

  // ── 产出侧②：二审弃权交人 → needsHuman / reviewerAbstained / reviewNextStep 都产出。
  const defs2 = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger,
    runEvidence: async () => ({ exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' }),
    reviewEvidence: async () => ({ verdict: 'needs-human', reason: '这条只能由人定：读不出真伪' }),
  });
  const accept2 = toolOf(defs2, 'goal_milestone');
  const abstained = await accept2.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(abstained.ok, false, '★ 二审弃权交人 → 这条不算完成');
  assert.equal(abstained.needsHuman, true, '★ 产出侧必须真有 needsHuman');
  assert.equal(abstained.reviewerAbstained, true, '★ 产出侧必须真有 reviewerAbstained（弃权交人）');
  assert.ok(
    typeof abstained.reviewNextStep === 'string' && abstained.reviewNextStep.trim() !== '',
    '★ 产出侧必须真有 reviewNextStep（弃权后该做什么）',
  );

  // ── 产出侧③：声明期预检真的产出了。
  const declared = await lifecycle.execute({
    action: 'declare',
    objective: '做 A',
    acceptance: ['装插件能成功并且会提示生效范围'],
  }, EXEC);
  assert.ok(declared.acceptancePreflight && typeof declared.acceptancePreflight === 'object', '★ 产出侧必须真有 acceptancePreflight');
  assert.equal(declared.acceptancePreflight.blocking, false, '★ 预检恒不拦');
});

test('★ t93（F3）：「不占补证次数」的那几个类别 = 计数里真不占的那些（口径必须对齐）', () => {
  // ★ 为什么钉这一条：诊断里写着「★ 这次不算补证失败（不占补证次数）」，
  //   补证计数就必须**真的**不涨它 —— t89 真机实测：连续两次环境类失败，
  //   第二次仍然显示「第 2 次被拒」（文案说不占、行为却照涨，自相矛盾）。
  //   ⇒ 计数过滤与诊断口径必须来自**同一个标志**（countsAsRetryAttempt），
  //     不许接线层另写一份类别清单（那才会两边漂）。
  for (const one of ['env', 'reviewer-down', 'acceptance-replaced', 'unknown']) {
    assert.equal(
      ACCEPT_PRECHECK_RETRY_POLICY[one],
      false,
      `★ ${one} 不占补证次数（诊断里就是这么写的）`,
    );
  }
  for (const one of ['real-failure', 'brittle-evidence', 'evidence-mismatch', 'compound', 'implementation-detail', 'unprovable']) {
    assert.notEqual(
      ACCEPT_PRECHECK_RETRY_POLICY[one],
      false,
      `★ ${one} 要占补证次数（这些是模型自己的失败）`,
    );
  }
});

test('★ 诊断的类别与动作都取自内核的白名单（不许接线层另造一套字面量）', () => {
  // 内核是唯一真相：这里直接拿常量断言，避免「两处各写一份」慢慢漂。
  assert.ok(ACCEPT_PRECHECK_CATEGORIES.includes('real-failure'));
  assert.ok(ACCEPT_PRECHECK_CATEGORIES.includes('env'));
  for (const one of ['env', 'brittle-evidence', 'evidence-mismatch', 'unprovable']) {
    assert.ok(ACCEPT_PRECHECK_CATEGORIES.includes(one), `★ 四类主分类之一 ${one} 必须在内核的类别全集里`);
  }
  assert.equal(
    ACCEPT_PRECHECK_CATEGORIES.includes('real-failure')
      && ['env', 'brittle-evidence', 'evidence-mismatch', 'unprovable'].includes('real-failure'),
    false,
    '★ 真失败**不在**四类主分类里（两者严格区分）',
  );
  for (const one of ['补证', '改措辞', '弃', '偏差流程']) {
    assert.ok(ACCEPT_PRECHECK_ACTIONS.includes(one), `★ 四种动作之一 ${one} 必须在内核的白名单里`);
  }
});

test('★ legacy 行为不变：通过的那条路不多带 diagnosis，老字段一个不少', async () => {
  const ledger = await declaredLedger();
  const state = {
    run: { exitCode: 0, output: 'ok', failureKind: 'ok', envFailed: false, timedOut: false, errorCode: '' },
  };
  const defs = buildGoalToolDefinitions({ downgradeApproved: async () => true, ledger, runEvidence: runOf(state) });
  const accept = toolOf(defs, 'goal_milestone');
  const done = await accept.execute({ action: 'accept', index: 1, evidence: 'node --version' }, EXEC);
  assert.equal(done.ok, true);
  assert.equal(done.diagnosis, undefined, '★ 成功那条路不带诊断（不传就没有，老客户端照旧）');
  assert.equal(done.milestone, 1);
  assert.equal(done.exitCode, 0);
  assert.equal(typeof done.message, 'string');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(done)), '★ 返回值必须可 JSON 化');
});
