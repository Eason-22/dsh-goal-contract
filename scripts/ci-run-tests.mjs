#!/usr/bin/env node
/**
 * CI 里跑测试：把失败用例名打成 GitHub 注解。
 *
 * 为什么要有这个文件：`node --test` 失败时，GitHub 的 Annotations 只写
 * "Process completed with exit code 1"，看不到是哪条测试红的。想看具体是哪条，
 * 得登录网页翻日志；而 `npm test` 的原始输出在 CI 日志里又很长，人眼翻得累。
 *
 * 这个包装做三件事，全都只读、不改变测试语义：
 *   1. 原样转发测试的 stdout / stderr（日志照旧完整）；
 *   2. 退出码与 `node --test test/` 完全一致（CI 的通过 / 失败判定不变）；
 *   3. 失败时把 `✖ …` / `not ok …` 这些行打成 `::error::`，它们会直接出现在
 *      GitHub 的 Annotations 里，用 API 就能读到，不用令牌、不用翻网页。
 *
 * 平台无关：不依赖 bash 的 $? / PIPESTATUS（Windows runner 默认是 pwsh，
 * 那套语法在那儿不成立），只用 Node 自己的 child_process 和退出码。
 *
 * 用法：node scripts/ci-run-tests.mjs
 */
import { spawn } from 'node:child_process';

/** 最多报多少条失败用例（注解太多会刷屏，20 条足够定位）。 */
const MAX_REPORTED = 20;

/** 判失败的输出行：Node 的 test runner 用 ✖，TAP 风格用 "not ok"。 */
const FAILURE_LINE = /^\s*(?:✖|not ok)\s+\S/;

/**
 * 判「这段是失败原因」的行：断言消息 / 抛出的错误 / TAP 的 error 字段。
 * 只报测试名不够定位——同一个名字可能是十几种原因，所以把原因也一起打成注解。
 */
const REASON_LINE = /^\s*(?:AssertionError|Error:|TypeError|ReferenceError|RangeError|error:|actual:|expected:)/;

const child = spawn(process.execPath, ['--test', 'test/'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: process.env,
});

let captured = '';
const relay = (stream, sink) => {
  stream.on('data', (chunk) => {
    const text = chunk.toString();
    captured += text;
    sink.write(text);
  });
};
relay(child.stdout, process.stdout);
relay(child.stderr, process.stderr);

child.on('error', (err) => {
  console.error(`::error title=Runner error::无法启动测试进程：${err.message}`);
  process.exit(1);
});

child.on('close', (code) => {
  const exitCode = typeof code === 'number' ? code : 1;

  if (exitCode !== 0) {
    const lines = captured.split(/\r?\n/);
    const failures = [
      ...new Set(lines.filter((line) => FAILURE_LINE.test(line)).map((line) => line.trim())),
    ].slice(0, MAX_REPORTED);

    // 光有测试名不够：同一个名字可能是十几种原因。把断言/错误行也打出来。
    const reasons = [
      ...new Set(
        lines
          .filter((line) => REASON_LINE.test(line))
          .map((line) => line.trim().slice(0, 300)),
      ),
    ].slice(0, MAX_REPORTED);

    if (failures.length > 0) {
      console.log(`::group::失败的用例（${failures.length} 条，已打成注解）`);
      for (const line of failures) {
        console.log(`::error title=Failed test::${line}`);
      }
      console.log('::endgroup::');
    }
    if (reasons.length > 0) {
      console.log(`::group::失败原因（${reasons.length} 条，已打成注解）`);
      for (const line of reasons) {
        console.log(`::error title=Failure reason::${line}`);
      }
      console.log('::endgroup::');
    }
    if (failures.length === 0 && reasons.length === 0) {
      console.log(
        '::error title=Tests failed::测试失败，但输出里没有 ✖ / not ok 行 —— 可能是模块加载期就抛错，请直接看上方日志',
      );
    }
  }

  process.exit(exitCode);
});
