/**
 * 守卫（ctx.tools.guard）自己抛错时，必须**按放行处理** —— 不许让宿主中止调用。
 *
 * ★ 为什么这条必须有（2026-11-27 真机事故）：
 *   `ctx.tools.guard` 是**全局、同步**的，每一个工具调用都要先过它。守卫回调里
 *   任何一处抛异常（actionFromExecution / goalIdOf / recordQuestionCard /
 *   service.sessions.set …… 这些原本都没有包 try/catch）都会直接冒到宿主，
 *   宿主的表现是 **Error: tool call aborted before dispatch**，而且是**所有工具**
 *   一起中止 —— 用户看到的就是「整个会话动不了」。
 *
 *   更麻烦的是它**不留痕**：异常抛在写决策记录之前，所以
 *   `guard-decisions.jsonl` 里一条都没有、`apply-error.log` 里也没有，
 *   事后几乎无从追查（这次排查就是被这一点拖了很久）。
 *
 *   ★ 口径与 pre-execute 那边完全一致：「闸自己出错按放行 —— 闸不得存在解不开的状态，
 *     绝不锁死模型」。
 *
 * ★ 本文件是**源码守卫**，不是行为单测：要给守卫注入一个必然抛错的入参得先改造
 *   全仓共用的 harness（guard 被替换成空函数、回调根本不保存），代价大于收益；
 *   而这条纪律的本质就是「注册处必须包一层」，用源码断言最直接也最难绕过。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ★ 用 fileURLToPath，不要用 new URL(...).pathname：
//   pathname 在 Windows 上长成 `/C:/Users/...`，以前靠 replace(/^\//, '') 把开头斜杠削掉；
//   可同样的写法在 Linux 上会把 `/home/runner/...` 削成 `home/runner/...`——绝对路径变相对，
//   拼出来的 src/index.js 直接 ENOENT（CI 上就是从这里红的，本地 Windows 永远复现不出来）。
const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8');

test('★★★ 守卫抛错必须 fail-open：注册处包 try/catch 且 catch 里 return null', () => {
    const wrap = SRC.match(/unregister = tctx\.tools\.guard\(\(execution\) => \{[\s\S]{0,600}?\n            \}\);/);
    assert.ok(wrap, '必须能找到 ctx.tools.guard 的注册处（找不到 = 接线被动了）');

    const body = wrap[0];
    assert.match(body, /try\s*\{/, '注册处必须有 try —— 否则守卫抛错会直接中止所有工具调用');
    assert.match(body, /return guardImpl\(execution\)/, '必须调用真正的守卫本体');
    assert.match(body, /catch\s*\(error\)/, '注册处必须有 catch');
    assert.match(
        body,
        /return null;/,
        'catch 里必须 return null（放行）—— 返回 undefined 或抛出去都会让调用被中止',
    );
});

test('★★★ 守卫本体必须是 function 声明（会提升），否则注册时引用不到', () => {
    assert.match(
        SRC,
        /function guardImpl\(execution\) \{/,
        '守卫本体必须是 `function guardImpl(execution) {` —— 函数声明会提升，'
            + '注册语句才能放在它前面；换成 const 箭头函数会踩 TDZ',
    );
});
