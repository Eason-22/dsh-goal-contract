/**
 * 失败计数器**接线**的行为用例 —— ★★★ t32：不再用源码文本匹配当接线证据。
 *
 * 做法：起一个**真的插件**（apply，假宿主 ctx 只提供 tools.guard / 事件表），
 *   真把失败结果喂给 `tools/result` 钩子，再真调捕获到的 `ctx.tools.guard` 回调，
 *   用**行为读数**证明：
 *     - 接线通了：经真实入口喂 6 次失败 → guard 返回拦截文案（点名工具、真实次数 6、三条出路）；
 *     - 成功一次就清零：失败 5 + 成功 1 + 失败 1 → guard 放行；
 *     - 只读工具：失败 10 次 → guard 永不拦（白名单生效）；
 *     - 按会话隔离（t32）：A/B 各失败 3 次互不影响（都不拦）；A 再失败 3 次（自己到 6）→ 只拦 A，B 仍放行。
 * ★ 阈值 FAIL_INTERRUPT_THRESHOLD=6 与只读白名单 READONLY_TOOL_NAMES 均未动。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FAIL_INTERRUPT_THRESHOLD,
  READONLY_TOOL_NAMES,
  apply,
  formatFailInterruptDenial,
} from '../src/index.js';

/** 起一个真插件（假宿主只给最小面：tools.register/guard、webServer.register、ctx.on 事件表）。 */
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fail-wire-'));
  const handlers = new Map();
  let guardFn = null;
  const registered = [];
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    provide: () => {},
    reflect: { get: () => undefined },
    inject: (_deps, cb) => cb({
      tools: {
        register: (definition) => { registered.push(definition); return () => {}; },
        guard: (fn) => { guardFn = fn; return () => {}; },
      },
      webServer: { register: () => () => {} },
      effect: () => {},
    }),
    on: (event, handler) => { handlers.set(event, handler); return () => {}; },
  };
  const service = await apply(ctx, { stateDir: dir });
  assert.equal(typeof guardFn, 'function', '★ guard 必须真的挂上（真机的硬边界在这里）');
  const onResult = handlers.get('tools/result');
  assert.equal(typeof onResult, 'function', '★ tools/result 钩子必须真的挂上（计数从这里喂）');
  return {
    service,
    registered,
    guard: (execution) => guardFn(execution),
    feed: (execution, result) => onResult(execution, result),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** 一次工具执行的形状（会话 id 走 agent.session.id）。 */
const execOf = (sessionId, tool) => ({ name: tool, args: {}, agent: { session: { id: sessionId } } });
/** 一次失败结果。 */
const FAIL = Object.freeze({ isError: true, content: 'exit code 1: boom' });
/** 一次成功结果。 */
const OK = Object.freeze({ isError: false, content: 'ok' });

/** 真喂 n 次失败。 */
function feedFailures(app, execution, n) {
  for (let i = 0; i < n; i += 1) app.feed(execution, FAIL);
}

test('① 真喂 6 次失败（tools/result）→ 真调 guard ⇒ 被拦截文案拒绝；被拒后计数清零、下一次放行', async () => {
  assert.equal(FAIL_INTERRUPT_THRESHOLD, 6, '阈值仍是 6');
  const app = await boot();
  try {
    const execution = execOf('wire-s1', 'ops_bash');
    // 前 5 次：真走 tools/result 喂进去，guard 每次都应放行（undefined）。
    for (let i = 1; i <= 5; i += 1) {
      app.feed(execution, FAIL);
      assert.equal(app.guard(execution), undefined, `第 ${i} 次失败还没到阈值，guard 应放行`);
    }
    // 第 6 次失败 → guard 必须返回拒绝串（不是 undefined）。
    app.feed(execution, FAIL);
    const denial = app.guard(execution);
    assert.equal(typeof denial, 'string', '★ 第 6 次失败后 guard 必须拒绝（接线真的通了）');
    assert.ok(denial.includes('ops_bash'), '拒绝文案要点名是哪个工具');
    assert.ok(denial.includes('6'), '拒绝文案要带真实次数 6');
    assert.ok(denial.includes('连续失败'), '拒绝文案要是连续失败拦截那条');
    assert.ok(denial.includes('怎么解开'), '拒绝文案要有三条出路');
    assert.ok(denial.includes('换参数') || denial.includes('换工具'), '出路①');
    assert.ok(denial.includes('确实用不了'), '出路②');
    assert.ok(/交给人|人决定/.test(denial), '出路③');
    // 与纯格式化函数同一份文案（不是另一句拼凑的）。
    assert.equal(denial, formatFailInterruptDenial('ops_bash', 6), '拒绝文案就是 formatFailInterruptDenial 那一份');
    // 被拒后清零：下一次同会话同工具 guard 放行（不会永久死锁）。
    assert.equal(app.guard(execution), undefined, '被拒后重置计数，下一次放行');
  } finally {
    app.cleanup();
  }
});

test('② 失败 5 次 + 成功 1 次 + 失败 1 次（全走真实入口）→ 不拦；再攒够 6 次仍会拦', async () => {
  const app = await boot();
  try {
    const execution = execOf('wire-s2', 'write');
    feedFailures(app, execution, 5);
    assert.equal(app.guard(execution), undefined, '5 次失败还没到阈值');

    app.feed(execution, OK); // 成功一次 ⇒ tools/result 的 reset 接线
    app.feed(execution, FAIL); // 再失败一次
    assert.equal(app.guard(execution), undefined, '★ 5 失败 + 1 成功 + 1 失败 ⇒ 不拦（成功一次就清零）');

    feedFailures(app, execution, 5); // 1 + 5 = 6
    const denial = app.guard(execution);
    assert.equal(typeof denial, 'string', '清零后再攒到 6 次仍要拦（闸没被废掉）');
    assert.ok(denial.includes('write'), '点名工具 write');
  } finally {
    app.cleanup();
  }
});

test('③ 只读工具失败 10 次（走真实入口）→ guard 永不拦', async () => {
  assert.ok(READONLY_TOOL_NAMES.includes('read'), 'read 在只读白名单里');
  const app = await boot();
  try {
    const readExec = execOf('wire-s3', 'read');
    feedFailures(app, readExec, 10);
    assert.equal(app.guard(readExec), undefined, '★ 只读工具 read 失败 10 次也不拦（白名单生效）');
    // 对照：非只读工具同样 10 次失败会被拦（证明拦截确实在工作，不是 guard 恒放行）。
    const bashExec = execOf('wire-s3', 'ops_bash');
    feedFailures(app, bashExec, 10);
    const denial = app.guard(bashExec);
    assert.equal(typeof denial, 'string', '同一会话的写工具失败到阈值要拦（对照组）');
    assert.ok(denial.includes('ops_bash'), '对照组点名 ops_bash');
  } finally {
    app.cleanup();
  }
});

test('④ t32 回归（行为）：A/B 两个会话各失败 3 次（真实入口）⇒ 都不拦；A 再失败 3 次 ⇒ 只拦 A，B 不拦', async () => {
  const app = await boot();
  try {
    const a = execOf('wire-sess-A', 'pwsh');
    const b = execOf('wire-sess-B', 'pwsh');
    feedFailures(app, a, 3);
    feedFailures(app, b, 3);
    assert.equal(app.guard(a), undefined, '★ A 会话自己只失败 3 次 ⇒ 不拦（合计 6 不算它的连续 6 次）');
    assert.equal(app.guard(b), undefined, '★ B 会话自己只失败 3 次 ⇒ 不拦（t25 跨会话误拦修复）');

    // 再给 A 喂 3 次（A 自己到 6 次）⇒ 只拦 A；B 仍是 3 次 ⇒ 放行。
    feedFailures(app, a, 3);
    const denialA = app.guard(a);
    assert.equal(typeof denialA, 'string', 'A 会话自己连续 6 次 ⇒ 必须拦');
    assert.ok(denialA.includes('pwsh') && denialA.includes('6'), '点名 pwsh 与 6 次');
    assert.equal(app.guard(b), undefined, 'B 会话不受 A 影响 ⇒ 仍放行（会话隔离）');
  } finally {
    app.cleanup();
  }
});
