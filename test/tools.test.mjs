/**
 * 四个目标工具的用例：工具契约（output 必须是 {schema, render}）、
 * 修订必须给理由、declare 两次的 from/to、ack 不改修订号、history 正序。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）——一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { GOAL_TOOL_NAMES, buildGoalToolDefinitions, goalIdOf } from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

/** 一次工具调用所属的会话（goalId = 会话 id）。 */
const EXEC = { agent: { session: { id: 's1' } } };

test('四个工具都在，output 必须是 {schema, render}（裸 schema 会被宿主静默拒掉）', () => {
  const ledger = createLedger(memoryLedgerPort());
  const definitions = buildGoalToolDefinitions({ ledger });
  assert.deepEqual(
    definitions.map((definition) => definition.name).sort(),
    [...GOAL_TOOL_NAMES].sort(),
  );
  for (const definition of definitions) {
    assert.equal(typeof definition.description, 'string');
    assert.equal(definition.parameters.type, 'object');
    assert.equal(definition.parameters.additionalProperties, false);
    assert.equal(typeof definition.execute, 'function');
    assert.ok(definition.output && typeof definition.output === 'object');
    assert.ok(definition.output.schema, `${definition.name} 缺 output.schema`);
    assert.equal(typeof definition.output.render, 'function', `${definition.name} 缺 output.render`);
    assert.equal(definition.output.schema.type, 'object');
    assert.notEqual(definition.output.type, 'object', 'output 不能是裸 schema');
    // ★ 目标永远跟会话走（goalIdOf(exec)）：模型不能指定目标，
    //   所以任何契约（输入参数 / 输出 schema）里都不许再出现 goalId。
    assert.ok(
      !('goalId' in definition.parameters.properties),
      `${definition.name} 的输入参数里不许出现 goalId`,
    );
    assert.ok(
      !('goalId' in definition.output.schema.properties),
      `${definition.name} 的输出契约里不许出现 goalId`,
    );
  }
});

test('goal_declare 两次 → revision 2，账本记下 from/to 差异', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const [declareTool] = buildGoalToolDefinitions({ ledger });

  const first = await declareTool.execute({
    objective: '做目标面板',
    allow: ['src/'],
    deny: [],
    acceptance: ['测试通过'],
  }, EXEC);
  assert.equal(first.ok, true);
  assert.equal(first.status, 'ok');
  assert.equal(first.revision, 1);
  assert.equal(first.goalId, 's1');
  assert.match(first.message, /revision 1/);

  const second = await declareTool.execute({
    objective: '做目标面板',
    allow: ['src/', 'test/'],
    deny: [],
    acceptance: ['测试通过'],
  }, EXEC);
  assert.equal(second.revision, 2, '再次声明视为修订并递增修订号');

  const history = await ledger.history('s1');
  assert.equal(history.length, 2);
  assert.equal(history[0].kind, 'declare');
  assert.equal(history[0].from, null);
  assert.equal(history[1].kind, 'amend');
  assert.equal(history[1].from.objective, '做目标面板');
  assert.deepEqual(history[1].from.allow, ['src/']);
  assert.deepEqual(history[1].to.allow, ['src/', 'test/']);
  assert.equal(history[1].revision, 2);
});

test('goal_declare 契约全空 → 报错且不写账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const [declareTool] = buildGoalToolDefinitions({ ledger });
  const result = await declareTool.execute({ objective: '   ' }, EXEC);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'error');
  assert.match(result.message, /不能是空的/);
  assert.equal((await ledger.history('s1')).length, 0, '被拒的声明不能写账本');
});

test('goal_amend：理由缺失或不足 8 字 → 被拒且账本条数不变', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const [declareTool, amendTool] = buildGoalToolDefinitions({ ledger });
  await declareTool.execute({ objective: '做目标面板' }, EXEC);
  const before = (await ledger.history('s1')).length;

  const missing = await amendTool.execute({ objective: '换个目标' }, EXEC);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'error');
  assert.match(missing.message, /理由/);
  assert.equal((await ledger.history('s1')).length, before, '缺理由的修订不能写账本');

  const tooShort = await amendTool.execute({ reason: '七个字的理由', objective: '换个目标' }, EXEC);
  assert.equal(tooShort.ok, false);
  assert.match(tooShort.message, /至少 8 个字符/);
  assert.equal((await ledger.history('s1')).length, before, '理由过短的修订不能写账本');

  const good = await amendTool.execute({ reason: '用户明确要求缩小改动范围', objective: '换个目标' }, EXEC);
  assert.equal(good.ok, true);
  assert.equal(good.revision, 2);
  assert.equal((await ledger.history('s1')).length, before + 1);
  const last = (await ledger.history('s1')).at(-1);
  assert.equal(last.kind, 'amend');
  assert.equal(last.reason, '用户明确要求缩小改动范围');
  assert.equal(last.from.objective, '做目标面板');
  assert.equal(last.to.objective, '换个目标');
});

test('goal_amend 没有内容可改 → 报错且不写账本', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const [declareTool, amendTool] = buildGoalToolDefinitions({ ledger });
  await declareTool.execute({ objective: '做目标面板' }, EXEC);
  const before = (await ledger.history('s1')).length;
  const result = await amendTool.execute({ reason: '用户明确要求缩小改动范围' }, EXEC);
  assert.equal(result.ok, false);
  assert.match(result.message, /没有带上任何要改的内容/);
  assert.equal((await ledger.history('s1')).length, before);
});

test('goal_ack：记录理由但不改 revision', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const [declareTool, , ackTool] = buildGoalToolDefinitions({ ledger });
  await declareTool.execute({ objective: '做目标面板', allow: ['src/'] }, EXEC);

  const ack = await ackTool.execute({ reason: '在允许范围内试了一下新的写法' }, EXEC);
  assert.equal(ack.ok, true);
  assert.equal(ack.revision, 1, 'ack 不递增 revision');
  assert.equal(await ledger.currentRevision('s1'), 1);

  const history = await ledger.history('s1');
  assert.equal(history.length, 2);
  assert.equal(history[1].kind, 'ack');
  assert.equal(history[1].revision, 1);
  assert.equal(history[1].reason, '在允许范围内试了一下新的写法');
  assert.deepEqual(history[1].from, history[1].to, 'ack 不改契约');
});

test('goal_history：按时间正序返回完整条目，含 reason 与 from/to', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const [declareTool, amendTool, ackTool, historyTool] = buildGoalToolDefinitions({ ledger });
  await declareTool.execute({ objective: '做目标面板' }, EXEC);
  await amendTool.execute({ reason: '用户明确要求缩小改动范围', objective: '做目标面板（收窄）' }, EXEC);
  await ackTool.execute({ reason: '在允许范围内试了一下新的写法' }, EXEC);

  const result = await historyTool.execute({}, EXEC);
  assert.equal(result.ok, true);
  assert.equal(result.count, 3);
  assert.deepEqual(result.entries.map((entry) => entry.kind), ['declare', 'amend', 'ack']);
  // ack 不递增修订号：它记在**当时生效**的那个修订号上（这里是 2），不是自造一个新号
  assert.deepEqual(result.entries.map((entry) => entry.revision), [1, 2, 2]);
  assert.equal(await ledger.currentRevision('s1'), 2, 'ack 之后修订号仍然是 2');
  for (const entry of result.entries) {
    assert.equal(typeof entry.reason, 'string');
    assert.ok(entry.reason.length > 0, '每条都要有理由');
    assert.ok('from' in entry && 'to' in entry, '每条都要有 from/to');
  }
  assert.match(result.message, /按时间正序/);

  const limited = await historyTool.execute({ limit: 2 }, EXEC);
  assert.equal(limited.count, 2);
  assert.deepEqual(limited.entries.map((entry) => entry.kind), ['amend', 'ack']);
});

test('★ 回归：declare / amend 成功后**同步**通知快照（守卫下一眼就看得见契约）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const notices = [];
  const [declareTool, amendTool] = buildGoalToolDefinitions({
    ledger,
    onContractChanged: (goalId, contract) => notices.push({ goalId, contract }),
  });

  const declared = await declareTool.execute({ objective: '做目标面板', allow: ['src/'] }, EXEC);
  assert.equal(declared.ok, true);
  assert.equal(notices.length, 1, 'declare 成功后必须同步通知一次（不能等异步刷新）');
  // 通知用的 key 必须与工具返回值、账本 key 完全一致 —— 守卫查的就是它
  assert.equal(notices[0].goalId, declared.goalId);
  assert.equal(notices[0].goalId, goalIdOf(EXEC));
  assert.equal(notices[0].goalId, 's1');
  assert.equal(notices[0].contract.objective, '做目标面板');
  assert.equal((await ledger.read('s1')).objective, '做目标面板', '账本写入的 key 与通知的 key 必须相同');

  const amended = await amendTool.execute({ reason: '用户明确要求缩小改动范围', objective: '换个目标' }, EXEC);
  assert.equal(amended.ok, true);
  assert.equal(notices.length, 2, 'amend 成功后也要通知');
  assert.equal(notices[1].goalId, 's1');
  assert.equal(notices[1].contract.objective, '换个目标');
});

test('★ 回归：通知回调抛错不影响声明本身（账本照写、工具照返回成功、留一行 warn）', async () => {
  const ledger = createLedger(memoryLedgerPort());
  const warns = [];
  const [declareTool] = buildGoalToolDefinitions({
    ledger,
    logger: { warn: (message) => warns.push(String(message)) },
    onContractChanged: () => { throw new Error('boom'); },
  });
  const result = await declareTool.execute({ objective: '做目标面板' }, EXEC);
  assert.equal(result.ok, true, '快照更新失败不能把声明判成失败');
  assert.equal((await ledger.history('s1')).length, 1, '账本照写');
  assert.ok(warns.some((message) => message.includes('boom')), '要有一行 warn');
});
