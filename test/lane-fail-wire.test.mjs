/**
 * 失败计数器**接线**的用例（纯函数级，不起服务、不碰真实会话）。
 *
 * ★ 上一张单（lane-fail-counter.test.mjs）只建零件：countUp / reset / current /
 *   shouldInterrupt 四个纯函数，一个调用点都没有。这一张单测的是「接上去以后对不对」，
 *   测四件事：
 *   ① 连续失败到阈值 → shouldInterrupt=true，且拒绝文案**教得会**（点名工具、给真实次数、给三条出路）；
 *   ② 成功一次就清零 → 失败 5 次 + 成功 1 次 + 失败 1 次 = 不拦（不许拦死正常干活）；
 *   ③ 只读工具失败 10 次 = 不拦（白名单不许被绕开）；
 *   ④ **对照组**：源码里现有的危险动作拦截**仍在**（守卫那次注册里的原有判断一个都不许少），
 *      而且新的失败拦截就落在**同一次注册**里、排在原有危险拦截**之后**。
 *
 * ★ 为什么 ④ 要读源码而不是跑行为：
 *   这一层是「接线对不对」，接线本身就是源码位置问题（同一段守卫回调里），
 *   行为级的用例要起宿主才能测 —— 那是真机那一档的活，这里只保证源码位置没被改坏。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FAIL_INTERRUPT_THRESHOLD,
  READONLY_TOOL_NAMES,
  createFailCounter,
  formatFailInterruptDenial,
} from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'src', 'index.js'), 'utf8');

test('① 失败 6 次 → shouldInterrupt=true；拒绝文案含工具名、真实次数、怎么解开', () => {
  const counter = createFailCounter();

  for (let i = 0; i < FAIL_INTERRUPT_THRESHOLD; i += 1) {
    counter.countUp('ops_bash');
    assert.equal(
      counter.shouldInterrupt('ops_bash'),
      i + 1 >= FAIL_INTERRUPT_THRESHOLD,
      `第 ${i + 1} 次失败时的 shouldInterrupt 判错了`,
    );
  }
  assert.equal(counter.shouldInterrupt('ops_bash'), true, '到阈值必须拦');

  const denial = formatFailInterruptDenial('ops_bash', counter.current('ops_bash'));
  assert.equal(counter.current('ops_bash'), 6, '失败次数必须是真实读数');

  // ① 哪个工具 + 连续失败几次
  assert.ok(denial.includes('ops_bash'), '拒绝文案必须点名是哪个工具');
  assert.ok(denial.includes('6'), '拒绝文案必须带上真实的连续失败次数');
  // ② 为什么拦
  assert.ok(/时间|预算|烧光/.test(denial), '拒绝文案必须说清为什么拦（避免重试把时间烧光）');
  // ③ 怎么解开（三条具体出路）
  assert.ok(denial.includes('怎么解开'), '拒绝文案必须有一节叫「怎么解开」');
  assert.ok(/换参数|换工具/.test(denial), '出路①：换参数 / 换工具再试一次');
  assert.ok(denial.includes('确实用不了'), '出路②：说明这个工具确实用不了');
  assert.ok(/交给人|人决定/.test(denial), '出路③：把卡点写清楚交给人决定');
});

test('② 失败 5 次 + 成功 1 次 + 失败 1 次 → 不拦（成功一次就清零）', () => {
  const counter = createFailCounter();

  for (let i = 0; i < 5; i += 1) counter.countUp('write');
  assert.equal(counter.shouldInterrupt('write'), false, '5 次还没到阈值');

  // 成功一次 = reset（守卫那边成功分支调的就是 counter.reset）
  counter.reset('write');
  assert.equal(counter.current('write'), 0, '成功之后必须归零');

  counter.countUp('write');
  assert.equal(counter.current('write'), 1, '重新计数必须从 1 开始');
  assert.equal(counter.shouldInterrupt('write'), false, '成功一次之后不该再拦');

  // 再攒到 6 次仍然要拦 —— 清零不许把闸整个废掉
  for (let i = 0; i < 5; i += 1) counter.countUp('write');
  assert.equal(counter.shouldInterrupt('write'), true, '清零之后再攒够 6 次必须重新拦');
});

test('③ 只读工具失败 10 次 → 不拦（白名单一个都不许被拦）', () => {
  const counter = createFailCounter();

  for (const name of READONLY_TOOL_NAMES) {
    for (let i = 1; i <= 10; i += 1) {
      counter.countUp(name);
      assert.equal(
        counter.shouldInterrupt(name),
        false,
        `只读工具 ${name} 第 ${i} 次失败不该拦（排查动作没有破坏性）`,
      );
    }
  }
  // 任务点名的那一个：read 失败 10 次也不拦
  const counter2 = createFailCounter();
  for (let i = 0; i < 10; i += 1) counter2.countUp('read');
  assert.equal(counter2.shouldInterrupt('read'), false, 'read 失败 10 次不许拦');
  // 计数照记（只是不据此拦截）—— 失败多少次仍然可查
  assert.equal(counter2.current('read'), 10, '只读工具的失败次数仍要记录');
});

test('④ 对照组：现有危险动作拦截仍在；新的失败拦截在同一次注册、排在危险拦截之后', () => {
  // 只许有一次 guard 注册（不许另起一个守卫 —— 那样两套拦截会互相盖掉）。
  const registrations = SRC.match(/tools\.guard\(\(/g) ?? [];
  assert.equal(registrations.length, 1, '整个插件只许有一次 ctx.tools.guard 注册');

  // 取出那一次注册的回调体。
  const start = SRC.indexOf('unregister = tctx.tools.guard((execution) => {');
  assert.ok(start > 0, '源码里必须还有 ctx.tools.guard 的注册');
  const end = SRC.indexOf('service.guardInstalled = true;', start);
  assert.ok(end > start, '守卫注册的结束位置找不到了');
  const guardSrc = SRC.slice(start, end);

  // 原有那几道危险拦截 —— 一个都不许少（这是对照组的核心）。
  for (const marker of [
    'const gateFn = goalChangeGateRef',        // 目标变更闸
    'evaluateNoContract({ action, canDeclare })', // 无契约硬闸
    'formatNoContractDenial(action)',          // 无契约硬闸的拒绝文案
    'evaluateAction({ contract, action })',    // 漂移规则（allow / deny）
    'formatDenial(verdict, action, contract)', // 漂移规则的拒绝文案
  ]) {
    assert.ok(
      guardSrc.includes(marker),
      `危险拦截的原有判断被删了：${marker}`,
    );
  }

  // 新的失败拦截就在这**同一次注册**里（不是另挂一个钩子）。
  assert.ok(
    guardSrc.includes('failCounter.shouldInterrupt'),
    '失败拦截必须挂在现有的 ctx.tools.guard 注册里',
  );

  // ★ 顺序铁律：每一处的失败拦截都必须排在那道危险拦截**之后** ——
  //   不许抢在前面把「更具体」的拒绝文案顶掉。
  const noContractDeny = guardSrc.indexOf('formatNoContractDenial(action)');
  const noContractFail = guardSrc.indexOf('if (failDenyNoContract) return failDenyNoContract;');
  assert.ok(noContractDeny >= 0 && noContractFail > noContractDeny,
    '无契约路径：失败拦截必须排在「无契约硬闸」的拒绝之后');

  const driftDeny = guardSrc.indexOf('formatDenial(verdict, action, contract)');
  const driftFail = guardSrc.indexOf('if (failDenyContract) return failDenyContract;');
  assert.ok(driftDeny >= 0 && driftFail > driftDeny,
    '有契约路径：失败拦截必须排在「漂移规则硬闸」的拒绝之后');
});
