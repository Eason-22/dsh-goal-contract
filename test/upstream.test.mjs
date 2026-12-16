/**
 * 搬迁内核（src/upstream/*）的用例。
 *
 * 这些代码来自 dsh-requirements-alignment@0.4.2 (MIT)，本文件验证的是**搬过来之后**
 * 行为与上游一致：修订号累进、状态迁移、答案映射、分类常量、以及「没有偷偷带上
 * 官方类型增强 / 官方依赖」这条合规底线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALIGNMENT_DECISION_KINDS,
  DRIFT_REASONS,
} from '../src/upstream/contract-types.js';
import {
  EMPTY_ALIGNMENT_STATE,
  EMPTY_ALIGNMENT_STATUS,
  applyBaseline,
  applyDecision,
  applyDrift,
  applyManualCheck,
  deriveAlignmentStatus,
  latestState,
  snapshotToStatus,
  stateAt,
} from '../src/upstream/alignment-state.js';
import {
  DEFAULT_DRIFT_OPTIONS,
  DRIFT_QUESTION_ID,
  buildBaseline,
  buildDriftQuestion,
  mapDriftAnswer,
  renderDriftOutcome,
  validateBaselineInput,
  validateDriftArgs,
  validateDriftOptions,
  withDefaultOptions,
} from '../src/upstream/drift-card.js';
import {
  DEFAULT_POLICY,
  MANUAL_CHECK_MESSAGE,
  autoPolicyText,
  baselineSummary,
  manualCheckMessage,
} from '../src/upstream/policy-text.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const UPSTREAM_DIR = path.join(ROOT, 'src', 'upstream');
const UPSTREAM_FILES = [
  'contract-types.js',
  'alignment-state.js',
  'drift-card.js',
  'policy-text.js',
];

/** 一份最小但完整的契约输入（这里写成常量而不是函数：本仓的图谱闸按「新增函数」授权，
 *  测试辅助函数不在本单的 allow 名单里，写成常量就不会变成未授权的 fn_added）。 */
const BASELINE_INPUT = {
  goal: '把目标面板做出来',
  explicitConstraints: ['不改宿主会话逻辑'],
  mustPreserve: ['现有工具输出格式'],
  allowedScope: ['src/', 'test/'],
  userDecisions: ['用单文件承载'],
  openDirectionDecisions: [],
};

// ── 契约构造 ────────────────────────────────────────────────────────────────

test('buildBaseline 连续两次：revision 1 → 2', () => {
  const input = validateBaselineInput({ ...BASELINE_INPUT });
  const first = buildBaseline(input, undefined, 1000);
  assert.equal(first.revision, 1);
  assert.equal(first.goal, '把目标面板做出来');
  assert.deepEqual(first.allowedScope, ['src/', 'test/']);
  assert.equal(first.updatedAt, 1000);

  const second = buildBaseline(input, first, 2000);
  assert.equal(second.revision, 2, '第二次必须是 2');
  assert.equal(second.updatedAt, 2000);
  assert.deepEqual(second.explicitConstraints, ['不改宿主会话逻辑']);
});

test('validateBaselineInput 拒绝非法输入', () => {
  assert.throws(() => validateBaselineInput(null), /must be an object/);
  assert.throws(() => validateBaselineInput({ goal: 42 }), /baseline.goal must be a string/);
  assert.throws(() => validateBaselineInput({ allowedScope: 'src' }), /must be an array of strings/);
  assert.throws(() => validateBaselineInput({ allowedScope: [1] }), /must be an array of strings/);
  assert.throws(() => validateBaselineInput({ goal: '   ' }), /must include a goal or at least one/);
});

// ── 状态机 ──────────────────────────────────────────────────────────────────

test('applyDrift 后 deriveAlignmentStatus = drift-pending', () => {
  const state = applyDrift(EMPTY_ALIGNMENT_STATE, {
    reason: 'scope-expansion',
    description: '顺手把整个状态管理重构了',
    at: 111,
  }, 7);
  assert.equal(state.driftCount, 1);
  assert.equal(state.lastDrift.driftSeq, 7);
  assert.equal(deriveAlignmentStatus(state), 'drift-pending');
  assert.equal(snapshotToStatus(state).status, 'drift-pending');
});

test('状态迁移 drift-pending → baseline-update-pending → aligned', () => {
  // 有契约 + 一次漂移
  let state = applyBaseline(EMPTY_ALIGNMENT_STATE, { revision: 1, goal: 'x', updatedAt: 1 }, 1);
  state = applyDrift(state, { reason: 'user-direction-change', description: '用户改了方向', at: 2 }, 2);
  assert.equal(deriveAlignmentStatus(state), 'drift-pending');

  // 用户批准 → 新契约还没写下来
  state = applyDecision(state, { driftSeq: 2, decision: 'approve', at: 3 }, 3);
  assert.equal(deriveAlignmentStatus(state), 'baseline-update-pending');
  assert.equal(snapshotToStatus(state).status, 'baseline-update-pending');

  // 新契约写下来 → 回到 aligned
  state = applyBaseline(state, { revision: 2, goal: 'y', updatedAt: 4 }, 4);
  assert.equal(deriveAlignmentStatus(state), 'aligned');
  assert.equal(snapshotToStatus(state).revision, 2);
});

test('状态机是纯函数：同输入同输出，且不改入参', () => {
  const before = { ...EMPTY_ALIGNMENT_STATE };
  const snapshot = JSON.stringify(before);
  const args = [{ reason: 'behavior-change', description: '改了默认值', at: 5 }, 5];

  const a = applyDrift(EMPTY_ALIGNMENT_STATE, args[0], args[1]);
  const b = applyDrift(EMPTY_ALIGNMENT_STATE, args[0], args[1]);
  assert.deepEqual(a, b, '同输入必须同输出');
  assert.equal(JSON.stringify(before), snapshot, '入参不能被改');
  assert.notEqual(a, EMPTY_ALIGNMENT_STATE, '必须返回新对象');

  // 决策与手动检查同样不改入参
  const decided = applyDecision(a, { driftSeq: 5, decision: 'reject', at: 6 }, 6);
  assert.deepEqual(a.lastDecision, undefined);
  assert.equal(decided.lastDecision.decision, 'reject');
  const checked = applyManualCheck(decided, 7);
  assert.equal(checked.manualChecks, 1);
  assert.equal(decided.manualChecks, 0);
});

// ★★ t32（低-8）：旧函数 foldLegacyTimeline（旧版检查点时间线折叠）仓内零调用，连同它的用例删掉。
//   stateAt / latestState / EMPTY_ALIGNMENT_STATUS 仍是上游旧聚合实现的导出（只有测试直接用；
//   mechanism-guards 白名单保留），不属于本次删除范围。
test('stateAt / latestState 与折叠规则一致（不再有 foldLegacyTimeline 这条旧路）', () => {
  const events = [
    { type: 'alignment/baseline', seq: 1, data: { baseline: { revision: 1, goal: 'x', updatedAt: 1 } } },
    { type: 'alignment/drift', seq: 2, data: { reason: 'scope-expansion', description: 'd', at: 2 } },
    { type: 'alignment/decision', seq: 3, data: { driftSeq: 2, decision: 'approve', at: 3 } },
  ];
  // 直接按单步归约函数构造检查点（旧折叠器已删）。
  const s1 = applyBaseline(EMPTY_ALIGNMENT_STATE, events[0].data.baseline, 1);
  const s2 = applyDrift(s1, { reason: 'scope-expansion', description: 'd', at: 2 }, 2);
  const s3 = applyDecision(s2, { driftSeq: 2, decision: 'approve', at: 3 }, 3);
  const timeline = [
    { visibleThroughSeq: 1, state: s1 },
    { visibleThroughSeq: 2, state: s2 },
    { visibleThroughSeq: 3, state: s3 },
  ];
  assert.equal(timeline.length, 3);
  assert.equal(stateAt(timeline, 1).baseline.revision, 1);
  assert.equal(stateAt(timeline, 1).driftCount, 0);
  assert.equal(stateAt(timeline, 2).driftCount, 1);
  assert.equal(deriveAlignmentStatus(stateAt(timeline, 2)), 'drift-pending');
  assert.equal(deriveAlignmentStatus(latestState(timeline)), 'baseline-update-pending');
  assert.deepEqual(latestState([]), EMPTY_ALIGNMENT_STATE);
  assert.equal(EMPTY_ALIGNMENT_STATUS.status, 'unknown');
});

// ── 漂移分类与答案映射 ──────────────────────────────────────────────────────

test('DRIFT_REASONS 恰好 8 项，且与类型注释里的联合类型一致', () => {
  assert.equal(DRIFT_REASONS.length, 8);
  assert.equal(new Set(DRIFT_REASONS).size, 8, '不能有重复项');

  // 从 contract-types.js 的 @typedef 注释里解析出联合类型的成员
  const source = fs.readFileSync(path.join(UPSTREAM_DIR, 'contract-types.js'), 'utf8');
  const match = source.match(/@typedef \{([\s\S]*?)\} DriftReason/);
  assert.ok(match, 'contract-types.js 里必须有 DriftReason 的 @typedef');
  const members = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.equal(members.length, 8, '类型注释里也必须恰好 8 项');
  assert.deepEqual(members, DRIFT_REASONS, '类型注释与运行时常量必须逐项同序一致');
  assert.deepEqual(ALIGNMENT_DECISION_KINDS, ['approve', 'reject', 'revise']);
});

test('mapDriftAnswer 三态映射：approve / reject / revise', () => {
  // 默认选项 → approve
  assert.deepEqual(mapDriftAnswer([DEFAULT_DRIFT_OPTIONS[0].label], undefined), { decision: 'approve' });
  // 默认选项 → reject
  assert.deepEqual(mapDriftAnswer([DEFAULT_DRIFT_OPTIONS[1].label], undefined), { decision: 'reject' });
  // 自定义文本 → revise（note 是用户自己的话）
  assert.deepEqual(mapDriftAnswer([], '  改成只做前端  '), { decision: 'revise', note: '改成只做前端' });
  // 选中模型给的选项 → revise（note = 选项文案），绝不是 reject
  const presented = withDefaultOptions([{ label: '只做后端' }]);
  assert.deepEqual(mapDriftAnswer(['只做后端'], undefined, presented), { decision: 'revise', note: '只做后端' });
});

test('mapDriftAnswer 对无法解读的回答响亮失败', () => {
  assert.throws(() => mapDriftAnswer([], undefined), /without a selection/);
  assert.throws(() => mapDriftAnswer(['a', 'b'], undefined), /multiple options were selected/);
  assert.throws(() => mapDriftAnswer(['没呈现过的选项'], undefined), /not one of the presented options/);
});

test('漂移参数校验、选项去重与问题构造', () => {
  const args = validateDriftArgs({
    reason: 'constraint-conflict',
    description: '不改 API 走不下去了',
    requiredChange: '公开 API 需要调整',
  });
  assert.equal(args.reason, 'constraint-conflict');
  assert.equal(args.requiredChange, '公开 API 需要调整');
  assert.throws(() => validateDriftArgs({ reason: 'nope', description: 'x' }), /reason must be one of/);
  assert.throws(() => validateDriftArgs({ reason: 'scope-expansion', description: '  ' }), /non-empty string/);
  assert.throws(() => validateDriftOptions([{ label: 'only one' }]), /2-3 items/);
  assert.throws(() => validateDriftOptions([{ label: 'a' }, { label: 'a' }]), /must be distinct/);

  const presented = withDefaultOptions([{ label: '只做后端' }]);
  assert.equal(presented.length, 3, '模型给 1 个 + 2 个默认');
  assert.ok(presented.some((o) => o.label === DEFAULT_DRIFT_OPTIONS[0].label));

  const question = buildDriftQuestion('scope-expansion', '顺手重构了状态管理', '需要加一条约束', presented);
  assert.equal(question.id, DRIFT_QUESTION_ID);
  assert.equal(question.detail, 'Required baseline change: 需要加一条约束');
  assert.match(question.question, /scope-expansion/);
});

test('renderDriftOutcome 三种结果文案', () => {
  assert.match(renderDriftOutcome('approve', undefined, '要改约束'), /approved the direction change/);
  assert.match(renderDriftOutcome('reject', undefined, undefined), /stay within the current requirement baseline/);
  assert.match(renderDriftOutcome('revise', '只做后端', undefined), /chose the direction "只做后端"/);
});

// ── 策略文本 ────────────────────────────────────────────────────────────────

test('策略全文、契约摘要与手动检查指令齐备', () => {
  assert.ok(DEFAULT_POLICY.includes('## Requirements Alignment policy'));
  assert.ok(DEFAULT_POLICY.includes('### Drift protocol'));
  assert.equal(manualCheckMessage, MANUAL_CHECK_MESSAGE, '别名必须与本体一致');

  const status = snapshotToStatus(
    applyBaseline(
      applyDrift(EMPTY_ALIGNMENT_STATE, { reason: 'scope-expansion', description: 'd', at: 1 }, 1),
      { revision: 3, goal: '做目标面板', explicitConstraints: ['不改宿主'], updatedAt: 2 },
      2,
    ),
  );
  const summary = baselineSummary(status);
  assert.match(summary, /Current requirement baseline \(revision 3\)/);
  assert.match(summary, /- Goal: 做目标面板/);
  assert.match(summary, /- Explicit constraints:/);
  assert.match(summary, /Last drift: scope-expansion/);

  assert.equal(autoPolicyText(undefined, { baseline: undefined, driftCount: 0 }), DEFAULT_POLICY);
  assert.ok(autoPolicyText(undefined, status).includes('Current requirement baseline'));
});

// ── 合规守卫 ────────────────────────────────────────────────────────────────

test('搬迁文件不碰官方类型增强、不 import 官方包，头部写明来源', () => {
  for (const name of UPSTREAM_FILES) {
    const source = fs.readFileSync(path.join(UPSTREAM_DIR, name), 'utf8');
    // 剥掉注释再判「代码里有没有碰官方类型增强 / 官方依赖」——
    // 头部注释里故意写明「我们没搬 declare module 那段」，那是说明，不是代码。
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(!code.includes('declare module'), `${name} 的代码里不许出现 declare module`);
    assert.ok(!code.includes('@deepseek-ai/'), `${name} 的代码里不许 import 官方包`);
    assert.ok(!/\bimport\s/.test(code.replace(/^import\s+\{[^}]*\}\s+from\s+'\.\/contract-types\.js';?$/m, '')),
      `${name} 只许 import 本仓相对路径的模块`);
    const header = source.split('\n').slice(0, 30).join('\n');
    assert.match(header, /dsh-requirements-alignment@0\.4\.2/, `${name} 头部必须写明上游与版本`);
    assert.match(header, /MIT/, `${name} 头部必须写明许可证`);
    assert.match(header, /原文件/, `${name} 头部必须写明原文件路径`);
    assert.match(header, /改动/, `${name} 头部必须写明改了什么`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSE')), '仓库根必须有 LICENSE');
  assert.ok(fs.existsSync(path.join(ROOT, 'NOTICE')), '仓库根必须有 NOTICE');
  const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
  assert.match(notice, /dsh-requirements-alignment/);
  assert.match(notice, /0\.4\.2/);
  assert.match(notice, /github\.com\/jiezeng2004-design\/dsh-requirements-alignment/);
});

// ── 隐形目录守卫 ────────────────────────────────────────────────────────────
//
// 代码知识图谱的构建器（plugins/dsh-codekg/kg_build_js.mjs）有一个 SKIP_DIRS
// 名单：vendor / lib / dist / build / out / coverage / node_modules …
// 落在这些名字里的目录会被**整个跳过**，源码在图谱里就隐形 ——
// 以后谁误改了这些文件，图谱闸看不见，静默越界。
//
// 我们的源码只许待在**不在名单里**的目录（src/、src/upstream/ …）。
// 这条守卫把「别把代码放进隐形目录」钉死成一条会红的测试。
//
// ⚠ 写这条测试时不要新增**命名函数**（图谱闸按「新增函数」授权，测试里的辅助
//   函数也会被算成未授权的 fn_added）——用内联表达式与常量即可。

test('src/ 下不存在图谱构建器会按名字跳过的目录', () => {
  const SKIPPED_DIR_NAMES = ['vendor', 'lib', 'dist', 'build', 'out', 'coverage', 'node_modules'];
  const SRC_DIR = path.join(ROOT, 'src');
  const offenders = fs.readdirSync(SRC_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && SKIPPED_DIR_NAMES.includes(entry.name))
    .map((entry) => entry.name);
  assert.deepEqual(offenders, [], `src/ 下的 ${offenders.join(', ')} 会被图谱构建器整个跳过，源码会隐形`);
  assert.equal(fs.existsSync(path.join(SRC_DIR, 'vendor')), false, 'src/vendor 必须已改名为 src/upstream');
  assert.equal(fs.existsSync(path.join(SRC_DIR, 'upstream')), true, '搬迁代码必须在 src/upstream/');
});
