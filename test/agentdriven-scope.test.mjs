/**
 * t32 / C2 专用回归守卫：**agentDrivenSessions 的作用域不变式**。
 *
 * 当年的事故：台账被写在内层块里（`if` 里面），而别的 handler 也在用它 ——
 * 真机抛 `ReferenceError: agentDrivenSessions is not defined`，
 * 把**成员会话与 goal_amend 一起锁死**（修好了，但没留下专门的守卫）。
 *
 * ★ 本文件与 `goal-change-gate.test.mjs` 里那条同类断言**并存**：
 *   那条守的是「闸的整体形状」，这条只守这一个作用域不变式，
 *   两边都不许删（删一条 = 少一层网）。
 *
 * ★ 断言方式的关键：判定函数 `checkScopeInvariant(source)` 是**纯函数** ——
 *   既能喂真实源码，也能喂**故意改坏的假源码**。第四组用例证明它真的会红，
 *   而不是永远返回 true 的摆设。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_PATH = path.join(ROOT, 'src', 'index.js');

/** 台账声明（唯一允许出现一次）。 */
const DECL_RE = /^\s*const agentDrivenSessions = new Set\(\);/u;
/** 台账被**用**的地方（声明行自己不算使用点）。 */
const USE_RE = /agentDrivenSessions\.(has|add|delete)\(/u;
/** 基准声明：它与台账是「同一层」的伙伴（都是跨 handler 共享的台账）。 */
const BASELINE_RE = /^\s*const userSpokeAt = (USER_SPOKE_AT|new Map\(\));/u;

const indentOf = (line) => line.length - line.trimStart().length;

/**
 * 判定「台账的作用域不变式」是否成立（**纯函数**，不读文件、不碰 globals）。
 *
 * 四条一起看：
 *  ① 声明**存在**且只声明一次；
 *  ② 声明行号 **小于每一个** 使用点行号（否则运行时会 ReferenceError）；
 *  ③ 声明缩进与 `userSpokeAt` 声明**相同**（同层 = 同一个函数体）；
 *  ④ 至少有一个使用点（否则这条守卫就没有对象，等于空转）。
 *
 * @param {string} source 源码文本（CRLF / LF 都行）。
 * @returns {{ok: boolean, reason: string, declIndex: number, declCount: number,
 *   useIndexes: number[], firstUse: number, orderOk: boolean,
 *   indentDecl: number, indentBaseline: number, layerOk: boolean}}
 */
export function checkScopeInvariant(source) {
  const lines = String(source ?? '').split(/\r?\n/u);
  const declIndexes = [];
  const useIndexes = [];
  lines.forEach((line, index) => {
    if (DECL_RE.test(line)) {
      declIndexes.push(index);
      return;
    }
    if (USE_RE.test(line)) useIndexes.push(index);
  });

  const declIndex = declIndexes.length > 0 ? declIndexes[0] : -1;
  const declCount = declIndexes.length;
  const firstUse = useIndexes.length > 0 ? useIndexes[0] : -1;
  const baselineIndex = lines.findIndex((line) => BASELINE_RE.test(line));
  const indentDecl = declIndex >= 0 ? indentOf(lines[declIndex]) : -1;
  const indentBaseline = baselineIndex >= 0 ? indentOf(lines[baselineIndex]) : -1;

  const orderOk = declIndex >= 0 && useIndexes.length > 0 && useIndexes.every((i) => declIndex < i);
  const layerOk = declIndex >= 0 && baselineIndex >= 0 && indentDecl === indentBaseline;

  let reason = '';
  if (declCount === 0) reason = 'missing-decl';
  else if (declCount > 1) reason = 'duplicate-decl';
  else if (useIndexes.length === 0) reason = 'no-use';
  else if (!orderOk) reason = 'use-before-decl';
  else if (baselineIndex < 0) reason = 'missing-baseline';
  else if (!layerOk) reason = 'wrong-layer';

  return {
    ok: reason === '',
    reason,
    declIndex,
    declCount,
    useIndexes,
    firstUse,
    orderOk,
    indentDecl,
    indentBaseline,
    layerOk,
  };
}

const realSource = fs.readFileSync(SOURCE_PATH, 'utf8');

// ── ① 声明存在（且只有一处）────────────────────────────────────────────────
test('★★ C2：agentDrivenSessions 必须声明，且只声明一次', () => {
  const result = checkScopeInvariant(realSource);
  assert.equal(result.declCount, 1,
    `★★ 声明必须唯一（实际 ${result.declCount} 处，第 ${result.declIndex + 1} 行起）`);
  assert.notEqual(result.declIndex, -1, '★★ 必须有 const agentDrivenSessions = new Set(); 声明');
});

// ── ② 声明在**所有**使用点之前 ─────────────────────────────────────────────
test('★★ C2：声明必须在**每一个** agentDrivenSessions.has/add 之前（含 delete）', () => {
  const result = checkScopeInvariant(realSource);
  assert.ok(result.useIndexes.length > 0, '★ 台账必须真的被用起来（否则这条守卫是空转）');
  for (const useIndex of result.useIndexes) {
    assert.ok(result.declIndex < useIndex,
      `★★ 声明在第 ${result.declIndex + 1} 行，却在第 ${useIndex + 1} 行之后才被用 ——`
      + '运行时会抛 ReferenceError: agentDrivenSessions is not defined，'
      + '把成员会话和 goal_amend 一起锁死');
  }
  assert.equal(result.orderOk, true, `★★ 行序不变式不成立（reason=${result.reason}）`);
  // 使用点不止一处：只在声明附近「看起来对」是不够的
  assert.ok(result.useIndexes.length >= 2,
    `★ 台账的使用点应当有若干处（实际 ${result.useIndexes.length} 处），单点看不出作用域问题`);
});

// ── ③ 与 userSpokeAt 同层 ──────────────────────────────────────────────────
test('★★ C2：声明缩进必须与 userSpokeAt 相同（同层 = 同一个函数体）', () => {
  const result = checkScopeInvariant(realSource);
  assert.notEqual(result.indentBaseline, -1, '★ 必须能找到 userSpokeAt 的声明作为基准');
  assert.equal(result.indentDecl, result.indentBaseline,
    `★★ 缩进必须一致（台账 ${result.indentDecl} / 基准 ${result.indentBaseline}）——`
    + '放进内层块就只有那个块看得见，别的 handler 一用就 ReferenceError');
  assert.equal(result.layerOk, true, '★★ 同层不变式不成立');
  assert.ok(result.indentDecl > 0,
    '★ 必须是「函数体内的顶层声明」而不是模块顶层（模块顶层会跨会话串味）');
  assert.equal(result.ok, true, `★★ 真实源码应当满足不变式（reason=${result.reason}）`);
});

// ── ④ 反证：喂假源码，判定必须变红 ─────────────────────────────────────────
test('★★ 反证 A：把声明挪进内层块 → 判定必须 false（同层不变式真的会红）', () => {
  // 与真实源码同样的三段结构，只把台账声明缩进多两级（=挪进 if 块里）。
  const badSource = [
    'const apply = (ctx) => {',
    '    const userSpokeAt = new Map();',
    '    if (ctx) {',
    '            const agentDrivenSessions = new Set();',
    '    }',
    '    const flag = agentDrivenSessions.has(sessionId);',
    '};',
  ].join('\n');

  const result = checkScopeInvariant(badSource);
  assert.equal(result.layerOk, false, '★★ 缩进不同就必须判 false —— 否则这条断言是摆设');
  assert.equal(result.reason, 'wrong-layer');
  assert.equal(result.ok, false, '★★ 挪进内层块后整体判定必须为 false');
});

test('★★ 反证 B：声明被挪到使用点之后 → 判定必须 false（行序不变式真的会红）', () => {
  const badSource = [
    'const apply = (ctx) => {',
    '    const userSpokeAt = new Map();',
    '    const flag = agentDrivenSessions.has(sessionId);',
    '    const agentDrivenSessions = new Set();',
    '};',
  ].join('\n');

  const result = checkScopeInvariant(badSource);
  assert.equal(result.orderOk, false, '★★ 先用后声明必须判 false');
  assert.equal(result.reason, 'use-before-decl');
  assert.equal(result.ok, false);
});

test('★★ 反证 C：声明缺失 / 重复声明 / 完全没用到 → 判定各自点名（不是一律 true）', () => {
  const missing = ['const apply = () => {', '    const userSpokeAt = new Map();', '};'].join('\n');
  assert.equal(checkScopeInvariant(missing).reason, 'missing-decl');

  const duplicated = [
    'const apply = () => {',
    '    const userSpokeAt = new Map();',
    '    const agentDrivenSessions = new Set();',
    '    const agentDrivenSessions = new Set();',
    '    const flag = agentDrivenSessions.has(sessionId);',
    '};',
  ].join('\n');
  assert.equal(checkScopeInvariant(duplicated).reason, 'duplicate-decl');

  const unused = [
    'const apply = () => {',
    '    const userSpokeAt = new Map();',
    '    const agentDrivenSessions = new Set();',
    '};',
  ].join('\n');
  assert.equal(checkScopeInvariant(unused).reason, 'no-use');
});

test('★ 真实源码与假源码喂同一个判定函数：真源码 true、假源码 false（同尺子）', () => {
  const good = checkScopeInvariant(realSource);
  const bad = checkScopeInvariant([
    'const apply = (ctx) => {',
    '    const userSpokeAt = new Map();',
    '    if (ctx) {',
    '            const agentDrivenSessions = new Set();',
    '            const flag = agentDrivenSessions.has(sessionId);',
    '    }',
    '};',
  ].join('\n'));
  assert.equal(good.ok, true);
  assert.equal(bad.ok, false);
});
