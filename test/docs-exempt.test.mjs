/**
 * t28 / M13（P2-10）：**纯文档路径默认放行**（源码 / 配置 / 脚本不许误放）。
 *
 * 三条必须同时成立：
 *  ① 契约 allow 没列 `docs/` 时，写 `docs/**`、`README*.md`、`*.txt`、`*.rst` 仍然放行；
 *  ② 反证：`.js` / `.mjs` / `.json` / `.yml` 等一律**不放行**，仍受 allow 约束；
 *  ③ 判定只看**路径与扩展名**，不看文件名里有没有 `docs` 字样（`src/docs.js` 不许被放行）。
 * 附加：与 temp-doc 闸不冲突 —— `docs/handoff-x.md` 放行，但仍然记临时文档欠账。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DOC_EXEMPT_EXTENSIONS,
  MATCH_MODE_DOC_EXEMPT,
  allowMatchMode,
  evaluateAction,
  isDocExemptPath,
} from '../src/rules.js';
import { isTempDocPath } from '../src/debts.js';
import { reviewContractPaths } from '../src/tools.js';

// 契约：allow 里**故意不写 docs/**，只有 src/**
const CONTRACT = {
  revision: 1,
  objective: '把目标面板修好',
  allow: ['src/**'],
  deny: [],
  acceptance: ['测试通过'],
};
const writeAction = (path) => ({ kind: 'write', path, tool: 'write_file' });

// ── ① 纯函数：文档路径放行，源码 / 配置 / 脚本一律不放 ────────────────────
test('★★ isDocExemptPath：docs/**、README*.md、*.txt、*.rst 放行', () => {
  assert.deepEqual([...DOC_EXEMPT_EXTENSIONS], ['.md', '.markdown', '.txt', '.rst']);
  for (const path of [
    'docs/a.md',
    'docs/deep/nested/x.rst',
    'docs/sub/y.txt',
    'README.md',
    'readme.MD',
    'README.zh.md',
    'notes.txt',
    'design.rst',
    'C:\\ws\\docs\\guide.md',
    'docs/a.markdown',
  ]) {
    assert.equal(isDocExemptPath(path), true, `应该放行：${path}`);
  }
});

test('★★ 反证：源码 / 配置 / 脚本一律**不**被默认放行', () => {
  for (const path of [
    'src/docs.js',        // ★ 名字里带 docs，其实是源码
    'docs/example.js',    // ★ 目录对、扩展名不对
    'docs/build.mjs',
    'docs/config.json',
    'docs/ci.yml',
    'docs/setup.sh',
    'docs/run.ps1',
    'package.json',
    'src/a.mjs',
    'tsconfig.json',
    'cordis.patch.yml',
    'src/index.ts',
    '../docs/escape.md',  // ★ 带 .. 的路径不许当文档
  ]) {
    assert.equal(isDocExemptPath(path), false, `绝不该放行：${path}`);
  }
  assert.equal(isDocExemptPath(''), false);
  assert.equal(isDocExemptPath(null), false);
});

// ── ② 规则层：allowMatchMode / evaluateAction 真的放行 ────────────────────
test('★★ allowMatchMode：文档路径在 allow 之外被放行，且留痕 mode=doc-exempt', () => {
  const docMatch = allowMatchMode({ contract: CONTRACT, action: writeAction('docs/guide.md') });
  assert.equal(docMatch.matched, true, '★ 文档路径必须放行');
  assert.equal(docMatch.mode, MATCH_MODE_DOC_EXEMPT, '★ 要能说清「是因为文档而放行」');
  assert.equal(MATCH_MODE_DOC_EXEMPT, 'doc-exempt');

  // 源码路径不受影响：still 走 allow 条目（src/** 命中）或直接不命中。
  assert.equal(allowMatchMode({ contract: CONTRACT, action: writeAction('src/a.js') }).mode, 'expanded');
  assert.equal(
    allowMatchMode({ contract: CONTRACT, action: writeAction('scripts/build.js') }).matched,
    false,
    '★★ 源码路径没有豁免，必须老实受 allow 约束',
  );
});

test('★★ evaluateAction：docs 放行、源码照旧 hard 拦下', () => {
  const doc = evaluateAction({ contract: CONTRACT, action: writeAction('docs/guide.md') });
  assert.equal(doc.verdict, 'ok', `文档路径必须放行（实际：${doc.verdict}/${doc.rule}）`);

  for (const path of ['docs/example.js', 'package.json', 'scripts/docs.js']) {
    const blocked = evaluateAction({ contract: CONTRACT, action: writeAction(path) });
    assert.equal(blocked.verdict, 'hard', `★★ 源码 / 配置必须被拦：${path}`);
    assert.equal(blocked.rule, 'path-not-allowed');
  }
});

test('★★ deny 仍然优先：文档路径命中禁止边界照样拦（豁免越不过禁区）', () => {
  const contract = { ...CONTRACT, deny: ['docs/secret/**'] };
  const verdict = evaluateAction({ contract, action: writeAction('docs/secret/a.md') });
  assert.equal(verdict.verdict, 'hard', '★★ deny 比 allow 先判，文档豁免不许越过它');
  assert.equal(verdict.rule, 'path-denied');
});

// ── ③ 与 temp-doc 闸不冲突：放行 ≠ 不记账 ────────────────────────────────
test('★★ 放行不等于不记账：docs/handoff-*.md 仍算临时文档（temp-doc 闸不受影响）', () => {
  const path = 'docs/handoff-2026.md';
  assert.equal(isDocExemptPath(path), true, '★ 文档路径放行');
  assert.equal(isTempDocPath(path), true, '★★ 但它仍然是「临时文档」，要记欠账（M15 能力没被削弱）');
  // 正式文档不记账（老口径不变）。
  assert.equal(isTempDocPath('docs/plugin-market-listing.md'), false);
});

// ── ④ 声明/修订时的审查：说明文档默认放行，但不放宽源码 ───────────────────
test('★ reviewContractPaths：allow 里没有文档路径时给一句说明（不是拦）', () => {
  const review = reviewContractPaths({ allow: ['src/**'], deny: [], workspaceRoot: '', rootTrusted: false });
  const note = review.warnings.find((item) => item.code === 'docs-exempt-note');
  assert.ok(note, `应当给出 docs-exempt-note 说明（实际：${review.warnings.map((w) => w.code).join(',')}）`);
  assert.match(note.hint, /默认放行/u);
  assert.match(note.hint, /源码/u, '★ 说明里要写清源码仍然必须写进 allow');

  // allow 里已经有文档路径时不必再提示。
  const withDoc = reviewContractPaths({ allow: ['src/**', 'docs/**'], deny: [], workspaceRoot: '', rootTrusted: false });
  assert.equal(withDoc.warnings.some((item) => item.code === 'docs-exempt-note'), false);
});
