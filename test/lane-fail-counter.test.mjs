/**
 * 失败计数器（纯内存零件）的用例。
 *
 * ★ 这一张单**只建零件、不接线**：这里测的四个能力（countUp / reset /
 *   current / shouldInterrupt）在本仓**没有任何调用点**，
 *   接线（把失败计数喂进拦截逻辑）是**下一张单**的事。
 *   所以这份用例只碰新建的纯函数，不启动任何东西、不碰任何真实会话。
 *
 * ★ 测的四件事（每条一个独立用例）：
 *   ① 阈值：连续失败 5 次不拦，第 6 次才拦（阈值常量 = 6）；
 *   ② reset：某工具成功后归零（只清它自己）；
 *   ③ 不同工具互不影响（A 失败不带动 B）；
 *   ④ 只读工具连续失败 10 次 → shouldInterrupt 恒 false（白名单）；
 *   ⑤ countUp 的返回值就是该工具当前连续失败数（1, 2, 3…）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FAIL_INTERRUPT_THRESHOLD,
  READONLY_TOOL_NAMES,
  createFailCounter,
} from '../src/index.js';

test('① 阈值：连续失败 5 次不拦，第 6 次才拦（阈值常量 = 6）', () => {
  assert.equal(FAIL_INTERRUPT_THRESHOLD, 6, '阈值常量必须是 6，不许散落魔法数字');

  const counter = createFailCounter();

  // 前 5 次：还没到阈值，一次都不该拦。
  for (let i = 1; i <= 5; i += 1) {
    counter.countUp('ops_bash');
    assert.equal(
      counter.shouldInterrupt('ops_bash'),
      false,
      `第 ${i} 次失败还没到阈值，不该拦`,
    );
  }

  // 第 6 次：达到阈值 → 该拦了。
  counter.countUp('ops_bash');
  assert.equal(counter.shouldInterrupt('ops_bash'), true, '第 6 次失败必须达到阈值');
});

test('② reset：失败 5 次 → reset → 再失败 1 次 → 归零且不拦', () => {
  const counter = createFailCounter();

  for (let i = 0; i < 5; i += 1) counter.countUp('write');
  assert.equal(counter.current('write'), 5, 'reset 之前连续失败数应是 5');
  assert.equal(counter.shouldInterrupt('write'), false, '5 次还没到阈值');

  counter.reset('write');
  assert.equal(counter.current('write'), 0, 'reset 之后连续失败数必须归零');

  counter.countUp('write');
  assert.equal(counter.current('write'), 1, 'reset 之后重新计数应从 1 开始');
  assert.equal(counter.shouldInterrupt('write'), false, 'reset 之后再失败 1 次不该拦');
});

test('③ 不同工具互不影响：A 失败不动 B 的计数', () => {
  const counter = createFailCounter();

  for (let i = 0; i < 5; i += 1) counter.countUp('ops_bash');

  assert.equal(counter.current('ops_bash'), 5, 'A 工具的连续失败数应是 5');
  assert.equal(counter.current('edit'), 0, 'B 工具没失败过，计数必须是 0');
  assert.equal(counter.shouldInterrupt('edit'), false, 'B 工具不该被 A 的失败带上');

  // B 自己失败一次，仍然只跟 B 有关。
  counter.countUp('edit');
  assert.equal(counter.current('edit'), 1, 'B 工具的计数只跟 B 有关');
  assert.equal(counter.current('ops_bash'), 5, 'A 工具的计数不被 B 影响');

  // 只 reset B，A 保持不变。
  counter.reset('edit');
  assert.equal(counter.current('edit'), 0, 'B 被 reset 后归零');
  assert.equal(counter.current('ops_bash'), 5, 'reset B 不能动 A 的计数');
});

test('④ 只读工具连续失败 10 次 → shouldInterrupt 恒 false（白名单）', () => {
  // 白名单必须包含任务要求的只读工具名（个数以 READONLY_TOOL_NAMES 为准，别在注释里写死）。
  const required = [
    'read',
    'grep',
    'glob',
    'ops_grep',
    'ops_inspect_local_file',
    'ops_glob',
    'list_agents',
    'list_windows',
    'list_apps',
  ];
  for (const name of required) {
    assert.ok(
      READONLY_TOOL_NAMES.includes(name),
      `只读工具白名单里必须有 ${name}`,
    );
  }
  // ★★★ v5（0.5.0）/ P3-1：4 个新工具**都不是纯只读**（goal 要 declare/complete、
  //   note 要 add/settle）⇒ 它们**故意不在**只读白名单里
  //   （查一眼状态算「写工具失败」的话，连续 6 次就打断用户会话）。
  for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
    assert.equal(
      READONLY_TOOL_NAMES.includes(name),
      false,
      `★ ${name} 会写账本，不许进只读白名单（老 goal_query 是纯只读，已随老工具下线）`,
    );
  }

  const counter = createFailCounter();

  // 白名单里的每一个工具：连着失败 10 次，一次都不该拦。
  for (const name of READONLY_TOOL_NAMES) {
    for (let i = 1; i <= 10; i += 1) {
      counter.countUp(name);
      assert.equal(
        counter.shouldInterrupt(name),
        false,
        `只读工具 ${name} 第 ${i} 次失败不该拦（只读失败没有破坏性）`,
      );
    }
    // 计数照记（只是不据此拦截）——这样「失败多少次」仍然可查。
    assert.equal(counter.current(name), 10, `只读工具 ${name} 的失败次数仍应被记录`);
  }
});

test('⑤ countUp 返回值就是该工具当前连续失败数（1, 2, 3…）', () => {
  const counter = createFailCounter();

  assert.equal(counter.countUp('ops_bash'), 1, '第 1 次失败应返回 1');
  assert.equal(counter.countUp('ops_bash'), 2, '第 2 次失败应返回 2');
  assert.equal(counter.countUp('ops_bash'), 3, '第 3 次失败应返回 3');
  assert.equal(counter.current('ops_bash'), 3, 'current 应与最后一次 countUp 一致');
});
