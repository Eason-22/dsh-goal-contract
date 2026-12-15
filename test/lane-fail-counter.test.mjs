/**
 * 失败计数器（纯内存零件）的用例 —— ★★★ t32：**按会话 + 工具名隔离**。
 *
 * 测这几件事：
 *   ① 阈值：同一会话同一工具连续失败 5 次不拦，第 6 次才拦（阈值常量 = 6）；
 *   ② reset：某会话某工具成功后归零（只清它自己）；
 *   ③ 同一会话里不同工具互不影响；
 *   ④ 只读工具连续失败 10 次 → shouldInterrupt 恒 false（白名单）；
 *   ⑤ countUp 返回值就是「该会话该工具」当前连续失败数（1, 2, 3…）；
 *   ⑥ ★ A/B 两个会话各失败 3 次互不影响（都不拦）—— t25 跨会话误拦回归；
 *   ⑦ ★ 同一会话连续失败 6 次必拦（且不影响另一个会话）；
 *   ⑧ ★ 失败 5 次 + 成功 1 次（reset）+ 失败 1 次 ⇒ 不拦；
 *   ⑨ ★ 取不到会话 id（''）落固定兜底桶，不污染正常会话（反之亦然）；
 *   ⑩ ★ 会话桶过期（TTL）⇒ 计数归零（等价清理，防 Map 无限涨）；clearSession 按会话清。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FAIL_COUNTER_FALLBACK_SESSION,
  FAIL_COUNTER_SESSION_TTL_MS,
  FAIL_INTERRUPT_THRESHOLD,
  READONLY_TOOL_NAMES,
  createFailCounter,
} from '../src/index.js';

test('① 阈值：同一会话同一工具连续失败 5 次不拦，第 6 次才拦（阈值常量 = 6）', () => {
  assert.equal(FAIL_INTERRUPT_THRESHOLD, 6, '阈值常量必须是 6，不许散落魔法数字');

  const counter = createFailCounter();

  // 前 5 次：还没到阈值，一次都不该拦。
  for (let i = 1; i <= 5; i += 1) {
    counter.countUp('s1', 'ops_bash');
    assert.equal(
      counter.shouldInterrupt('s1', 'ops_bash'),
      false,
      `第 ${i} 次失败还没到阈值，不该拦`,
    );
  }

  // 第 6 次：达到阈值 → 该拦了。
  counter.countUp('s1', 'ops_bash');
  assert.equal(counter.shouldInterrupt('s1', 'ops_bash'), true, '第 6 次失败必须达到阈值');
});

test('② reset：失败 5 次 → reset → 再失败 1 次 → 归零且不拦', () => {
  const counter = createFailCounter();

  for (let i = 0; i < 5; i += 1) counter.countUp('s1', 'write');
  assert.equal(counter.current('s1', 'write'), 5, 'reset 之前连续失败数应是 5');
  assert.equal(counter.shouldInterrupt('s1', 'write'), false, '5 次还没到阈值');

  counter.reset('s1', 'write');
  assert.equal(counter.current('s1', 'write'), 0, 'reset 之后连续失败数必须归零');

  counter.countUp('s1', 'write');
  assert.equal(counter.current('s1', 'write'), 1, 'reset 之后重新计数应从 1 开始');
  assert.equal(counter.shouldInterrupt('s1', 'write'), false, 'reset 之后再失败 1 次不该拦');
});

test('③ 同一会话里不同工具互不影响：A 失败不动 B 的计数', () => {
  const counter = createFailCounter();

  for (let i = 0; i < 5; i += 1) counter.countUp('s1', 'ops_bash');

  assert.equal(counter.current('s1', 'ops_bash'), 5, 'A 工具的连续失败数应是 5');
  assert.equal(counter.current('s1', 'edit'), 0, 'B 工具没失败过，计数必须是 0');
  assert.equal(counter.shouldInterrupt('s1', 'edit'), false, 'B 工具不该被 A 的失败带上');

  // B 自己失败一次，仍然只跟 B 有关。
  counter.countUp('s1', 'edit');
  assert.equal(counter.current('s1', 'edit'), 1, 'B 工具的计数只跟 B 有关');
  assert.equal(counter.current('s1', 'ops_bash'), 5, 'A 工具的计数不被 B 影响');

  // 只 reset B，A 保持不变。
  counter.reset('s1', 'edit');
  assert.equal(counter.current('s1', 'edit'), 0, 'B 被 reset 后归零');
  assert.equal(counter.current('s1', 'ops_bash'), 5, 'reset B 不能动 A 的计数');
});

test('④ 只读工具连续失败 10 次 → shouldInterrupt 恒 false（白名单）', () => {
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
  for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
    assert.equal(
      READONLY_TOOL_NAMES.includes(name),
      false,
      `★ ${name} 会写账本，不许进只读白名单（老 goal_query 是纯只读，已随老工具下线）`,
    );
  }

  const counter = createFailCounter();

  for (const name of READONLY_TOOL_NAMES) {
    for (let i = 1; i <= 10; i += 1) {
      counter.countUp('s1', name);
      assert.equal(
        counter.shouldInterrupt('s1', name),
        false,
        `只读工具 ${name} 第 ${i} 次失败不该拦（只读失败没有破坏性）`,
      );
    }
    // 计数照记（只是不据此拦截）——这样「失败多少次」仍然可查。
    assert.equal(counter.current('s1', name), 10, `只读工具 ${name} 的失败次数仍应被记录`);
  }
});

test('⑤ countUp 返回值就是该会话该工具当前连续失败数（1, 2, 3…）', () => {
  const counter = createFailCounter();

  assert.equal(counter.countUp('s1', 'ops_bash'), 1, '第 1 次失败应返回 1');
  assert.equal(counter.countUp('s1', 'ops_bash'), 2, '第 2 次失败应返回 2');
  assert.equal(counter.countUp('s1', 'ops_bash'), 3, '第 3 次失败应返回 3');
  assert.equal(counter.current('s1', 'ops_bash'), 3, 'current 应与最后一次 countUp 一致');
});

test('⑥ t32 回归：A/B 两个会话各失败 3 次互不影响 ⇒ 都不被拦（修 t25 跨会话误拦）', () => {
  const counter = createFailCounter();
  for (let i = 0; i < 3; i += 1) counter.countUp('sess-A', 'pwsh');
  for (let i = 0; i < 3; i += 1) counter.countUp('sess-B', 'pwsh');

  assert.equal(counter.current('sess-A', 'pwsh'), 3, 'A 会话自己的计数是 3');
  assert.equal(counter.current('sess-B', 'pwsh'), 3, 'B 会话自己的计数是 3');
  assert.equal(counter.shouldInterrupt('sess-A', 'pwsh'), false, 'A 会话只有 3 次失败 ⇒ 不拦');
  assert.equal(counter.shouldInterrupt('sess-B', 'pwsh'), false, 'B 会话只有 3 次失败 ⇒ 不拦（合计 6 不等于任何一方连续 6 次）');

  // 对照：再给 A 补 3 次（A 到自己 6 次）⇒ A 被拦，B 仍是 3 次不被拦。
  for (let i = 0; i < 3; i += 1) counter.countUp('sess-A', 'pwsh');
  assert.equal(counter.shouldInterrupt('sess-A', 'pwsh'), true, 'A 会话自己连续失败 6 次 ⇒ 必须拦');
  assert.equal(counter.current('sess-B', 'pwsh'), 3, 'B 的计数不被 A 影响');
  assert.equal(counter.shouldInterrupt('sess-B', 'pwsh'), false, 'B 会话仍不被拦');
});

test('⑦ t32：同一会话连续失败 6 次必拦；同会话 reset 不影响别的会话', () => {
  const counter = createFailCounter();
  for (let i = 0; i < 6; i += 1) counter.countUp('sess-A', 'write');
  for (let i = 0; i < 3; i += 1) counter.countUp('sess-B', 'write');
  assert.equal(counter.shouldInterrupt('sess-A', 'write'), true, 'A 会话连续 6 次 ⇒ 必拦');
  counter.reset('sess-A', 'write');
  assert.equal(counter.current('sess-A', 'write'), 0, 'A reset 后归零');
  assert.equal(counter.current('sess-B', 'write'), 3, 'reset A 不动 B 的计数');
  assert.equal(counter.shouldInterrupt('sess-B', 'write'), false, 'B 仍不被拦');
});

test('⑧ t32：失败 5 次 + 成功 1 次（reset）+ 失败 1 次 ⇒ 不被拦', () => {
  const counter = createFailCounter();
  for (let i = 0; i < 5; i += 1) counter.countUp('sess-A', 'write');
  counter.reset('sess-A', 'write'); // 成功一次
  counter.countUp('sess-A', 'write'); // 再失败一次
  assert.equal(counter.current('sess-A', 'write'), 1, '成功后重计从 1 起');
  assert.equal(counter.shouldInterrupt('sess-A', 'write'), false, '5 失败 + 1 成功 + 1 失败 ⇒ 不拦');
  // 再攒到 6 次仍然要拦 —— 清零不许把闸整个废掉
  for (let i = 0; i < 5; i += 1) counter.countUp('sess-A', 'write');
  assert.equal(counter.shouldInterrupt('sess-A', 'write'), true, '再攒够 6 次必须重新拦');
});

test('⑨ t32：取不到会话 id（空串）落固定兜底桶，与正常会话互不污染', () => {
  const counter = createFailCounter();
  for (let i = 0; i < 6; i += 1) counter.countUp('', 'pwsh');
  assert.equal(counter.shouldInterrupt('', 'pwsh'), true, '兜底桶自己到 6 次 ⇒ 拦（不是不拦，只是不牵连别人）');
  assert.equal(counter.current('sess-normal', 'pwsh'), 0, '兜底桶的失败次数不算到正常会话头上');
  assert.equal(counter.shouldInterrupt('sess-normal', 'pwsh'), false, '正常会话不被兜底桶污染');

  // 反向：正常会话失败 6 次，不动兜底桶。
  const counter2 = createFailCounter();
  for (let i = 0; i < 6; i += 1) counter2.countUp('sess-normal', 'pwsh');
  assert.equal(counter2.shouldInterrupt('sess-normal', 'pwsh'), true, '正常会话自己到 6 次 ⇒ 拦');
  assert.equal(counter2.current('', 'pwsh'), 0, '正常会话的失败次数不算到兜底桶头上');
  assert.equal(counter2.shouldInterrupt('', 'pwsh'), false, '兜底桶不被正常会话污染');
  assert.equal(typeof FAIL_COUNTER_FALLBACK_SESSION, 'string', '兜底桶常量存在（不是空串，也不会撞 session id）');
  assert.notEqual(FAIL_COUNTER_FALLBACK_SESSION, '');
});

test('⑩ t32：会话桶 TTL 过期 ⇒ 计数归零（等价清理，防 Map 无限涨）；clearSession 按会话清', () => {
  let clock = 1_000_000;
  const counter = createFailCounter({ now: () => clock });
  assert.equal(FAIL_COUNTER_SESSION_TTL_MS, 30 * 60 * 1000, 'TTL 默认 30 分钟');
  for (let i = 0; i < 5; i += 1) counter.countUp('sess-A', 'pwsh');
  for (let i = 0; i < 5; i += 1) counter.countUp('sess-B', 'pwsh');
  clock += 10 * 60 * 1000; // 10 分钟后 B 又失败一次 ⇒ B 的桶刷新，A 的桶还是旧时刻
  counter.countUp('sess-B', 'pwsh');
  clock += 25 * 60 * 1000; // 距 A 最后一次失败 35 分钟（> TTL）；距 B 最后一次 25 分钟（< TTL）
  assert.equal(counter.current('sess-A', 'pwsh'), 0, '超过 TTL 没再失败的会话桶 ⇒ 视为 0（已清理）');
  assert.equal(counter.shouldInterrupt('sess-A', 'pwsh'), false, '过期的计数不再触发拦截');
  assert.equal(counter.current('sess-B', 'pwsh'), 6, 'TTL 内仍有活动（最后一次失败 25 分钟前）的会话桶保留');
  assert.equal(counter.shouldInterrupt('sess-B', 'pwsh'), true, 'B 的 6 次失败仍有效');

  // clearSession：只清指定会话。
  counter.clearSession('sess-B');
  assert.equal(counter.current('sess-B', 'pwsh'), 0, 'clearSession 清掉该会话全部工具计数');
  // 再失败一次从 1 开始（不是从之前的 6 接着涨）
  assert.equal(counter.countUp('sess-B', 'pwsh'), 1, '清掉后重新从 1 计数');
});
