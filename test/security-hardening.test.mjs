/**
 * 安检两条命中的回归用例（2026-11-09）。
 *
 * ① `src/tools.js` `runEvidenceCommand` 的 `exec`（安检 high）：
 *    证据命令串来自模型，`exec` 会把它交给 shell 解释 —— 一个 `;`/`&&`
 *    就能再挂一条命令。这里钉住「元字符一律拒跑」。
 * ② `src/sessionlog.js:71` 的 `join`（安检 medium）：
 *    拼路径的两段都来自外部，不校验就能用 `..` 走出会话根。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  EVIDENCE_COMMAND_MAX_CHARS,
  checkEvidenceCommand,
  runEvidenceCommand,
} from '../src/tools.js';
import { findSessionLog, isSafePathSegment } from '../src/sessionlog.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/security-hardening.test.mjs' });

// ── ① 证据命令的静态检查（纯函数，不执行任何东西） ─────────────────────────────

test('★ 证据命令：shell 元字符一律拒跑，并说清是哪个符号', () => {
  // ★ 裸 `&` 必须在表里：cmd.exe 的命令分隔符就是单个 `&`，
  //   只写 `&&` 匹配不到它（verifier 复核判出的 high，2026-11-09）。
  const cases = [';', '&&', '&', '||', '|', '$(', '${', '`', '>', '<', '\n', '\r'];
  for (const token of cases) {
    const result = checkEvidenceCommand(`node a.mjs ${token} node b.mjs`);
    assert.equal(result.ok, false, `含「${JSON.stringify(token)}」必须拒跑`);
    assert.ok(
      result.reason.includes(token),
      `拒跑理由里要点名是哪个符号（实际：${result.reason}）`,
    );
    assert.ok(result.reason.includes('脚本文件'), '要告诉人怎么改写（写成脚本文件再由 node 跑）');
  }
});

test('★ 证据命令：**裸 `&`** 单独一条也要拒（cmd.exe 的分隔符就是它）', () => {
  // 这条单独拎出来，因为上一轮只测了 `&&` —— 绿了却证明不了单个 `&` 被挡住。
  const commands = [
    'node -e "1" & node -e "2"',
    'git status & del important.txt',
    'echo a&echo b',
  ];
  for (const command of commands) {
    const result = checkEvidenceCommand(command);
    assert.equal(result.ok, false, `含裸 & 必须拒跑：${command}`);
    assert.ok(
      result.reason.includes('&'),
      `要说清是 & 的问题（实际：${result.reason}）`,
    );
  }
});

test('★ 证据命令：引号里带 `&` 的网址也一并拒（这是 fail-closed 的已知代价，写成用例钉住）', () => {
  // 明知会误拒仍然这么选：引号感知要同时正确覆盖 cmd.exe(`^`/`%VAR%`) 与 sh(`\\`/`'`/`"`)，
  // 猜错一处就等于开一个绕过口 —— 绕过口比误拒危险。这里把它写成用例，是防止将来
  // 有人「顺手放宽」而没意识到自己动了安全边界。
  const result = checkEvidenceCommand('curl "https://example.com/x?a=1&b=2"');
  assert.equal(result.ok, false, '引号里的 & 也会被拒（fail-closed）');
  assert.ok(
    result.reason.includes('网址'),
    `拒绝文案要教人怎么处理网址（实际：${result.reason}）`,
  );
});

test('★ 证据命令：正常的一条命令要放行（含引号包住的带空格路径）', () => {
  for (const command of [
    'node --test plugins/dsh-goal-contract/test/',
    'node "C:\\Users\\Administrator\\a b\\security_scan.mjs" "C:\\path with space\\plugins"',
    'git status',
    'pnpm test',
  ]) {
    const result = checkEvidenceCommand(command);
    assert.equal(result.ok, true, `正常命令不该被拦：${command}（${result.reason}）`);
    assert.equal(result.reason, '');
  }
});

test('★ 证据命令：空的 / 非字符串 / 过长都拒跑', () => {
  assert.equal(checkEvidenceCommand('').ok, false);
  assert.equal(checkEvidenceCommand('   ').ok, false);
  assert.equal(checkEvidenceCommand(null).ok, false);
  assert.equal(checkEvidenceCommand(42).ok, false);
  const tooLong = `node ${'a'.repeat(EVIDENCE_COMMAND_MAX_CHARS)}`;
  const result = checkEvidenceCommand(tooLong);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('太长'), `要说明是长度问题（实际：${result.reason}）`);
});

test('★ 证据命令：真的跑一条安全命令，拿到真实退出码 0', async () => {
  const result = await runEvidenceCommand('node -e "process.stdout.write(String(7 * 6))"');
  assert.equal(result.exitCode, 0, `应该跑成功（输出：${result.output}）`);
  assert.ok(result.output.includes('42'), `要拿到真实输出（实际：${result.output}）`);
});

test('★ 证据命令：带元字符的命令**真的一次也不执行**', async () => {
  const marker = path.join(os.tmpdir(), `dsh-goal-contract-evidence-${process.pid}-${Date.now()}.txt`);
  try {
    const result = await runEvidenceCommand(`node -e "1" ; node -e "require('fs').writeFileSync('${marker.replace(/\\/g, '\\\\')}','x')"`);
    assert.equal(result.exitCode, 1, '拒跑要按失败算');
    assert.ok(result.output.includes('拒绝执行'), `要说清是被拒了（实际：${result.output}）`);
    assert.equal(fs.existsSync(marker), false, '★ 后半段命令一个字都不许被执行');
  } finally {
    fs.rmSync(marker, { force: true });
  }
});

test('★ 证据命令：**裸 `&`** 拼接时，第二条命令一个字都不许被执行（cmd.exe 真分隔符）', async () => {
  // 这是 verifier 判出的 high 的端到端回归：`&&` 能挡、单个 `&` 挡不住时，
  // 在 cmd.exe 上 `a & b` 会依次执行两条 —— 光断言「返回了错误」证明不了没执行，
  // 所以这里用标记文件断言文件系统事实。
  const marker = path.join(os.tmpdir(), `dsh-goal-contract-amp-${process.pid}-${Date.now()}.txt`);
  const escaped = marker.replace(/\\/g, '\\\\');
  try {
    const commands = [
      `node -e "1" & node -e "require('fs').writeFileSync('${escaped}','x')"`,
      `node -e "1"&node -e "require('fs').writeFileSync('${escaped}','x')"`,
    ];
    for (const command of commands) {
      const result = await runEvidenceCommand(command);
      assert.equal(result.exitCode, 1, `裸 & 拼接必须拒跑：${command}`);
      assert.ok(result.output.includes('拒绝执行'), `要说清是被拒了（实际：${result.output}）`);
      assert.equal(
        fs.existsSync(marker),
        false,
        '★ 后半段命令（写文件那条）一个字都不许被执行',
      );
    }
  } finally {
    fs.rmSync(marker, { force: true });
  }
});

// ── ② 会话日志路径的段校验（medium） ─────────────────────────────────────────

test('★ 路径段：只放行单级的正常名字', () => {
  assert.equal(isSafePathSegment('session-c47f8aa0-c67b'), true);
  assert.equal(isSafePathSegment('default-workspace'), true);
  assert.equal(isSafePathSegment('session.v4.jsonl.zstd'), true);
});

test('★ 路径段：.. / . / 分隔符 / 空 / 非字符串一律拒', () => {
  for (const bad of ['..', '.', '', 'a/b', 'a\\b', '../../etc', 'x\u0000y', 'x\ny', null, 42, undefined]) {
    assert.equal(isSafePathSegment(bad), false, `${JSON.stringify(bad)} 必须判不安全`);
  }
});

test('★ findSessionLog：带 .. 的 sessionId 不许走出会话根', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sesslog-'));
  try {
    // 在根**外面**放一个"真文件"，如果路径能串出去就会被读到。
    const outsideDir = path.join(root, '..', `outside-${process.pid}-${Date.now()}`);
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideFile = path.join(outsideDir, 'session.v4.jsonl.zstd');
    fs.writeFileSync(outsideFile, 'x', 'utf8');
    try {
      // root 下造一个 workspace 目录，让 readdir 有东西可遍历。
      fs.mkdirSync(path.join(root, 'ws1'), { recursive: true });
      const traversals = [
        `../${path.basename(outsideDir)}`,
        '..',
        '../../etc',
        `..\\${path.basename(outsideDir)}`,
      ];
      for (const sessionId of traversals) {
        const found = await findSessionLog(sessionId, root);
        assert.equal(found, null, `sessionId=${JSON.stringify(sessionId)} 必须返回 null`);
      }
      // 正常 id 也不该在这个造出来的空目录里被"找到"
      const normal = await findSessionLog('session-abc', root);
      assert.equal(normal, null, '没有真实日志文件时应返回 null');
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
