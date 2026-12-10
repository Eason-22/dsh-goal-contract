/**
 * T3：正式 `goal_ask` 工具（替换 `src/index.js` 里那段临时探路注册）的用例。
 *
 * 四条判据（每条一个用例）：
 *   ① 工具名在**对外可见名单**里 —— 不加进去，模型看不见这个工具（真机就永远拿不到）；
 *   ② `execute` **立即**返回 `{status:'pending', callId}`（不阻塞、不 await、不写账本、不发消息）；
 *   ③ 输入不合规返回 `{status:'rejected', error:'<中文原因>'}` —— **不抛**（抛出去整次调用就崩了）；
 *   ④ `output` 同时有 `schema` 与 `render` —— 缺一个，宿主注册时**静默不注册**（工具凭空消失）。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数
 *   也会被算成未授权的 fn_added）—— 一律用内联表达式与常量。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GOAL_TOOL_NAMES,
  GOAL_TOOL_NAMES_VISIBLE,
  buildGoalToolDefinitions,
} from '../src/tools.js';
import { createLedger, memoryLedgerPort } from '../src/ledger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX_JS = path.join(HERE, '..', 'src', 'index.js');

/** 一次工具调用所属的会话（goalId = 会话 id）+ 宿主给的调用 id。 */
const EXEC = { agent: { session: { id: 's1' } }, callId: 'call-001' };

test('T3-① goal_ask 在对外可见名单里（不加进去，模型看不见这个工具）', () => {
  assert.ok(GOAL_TOOL_NAMES_VISIBLE.includes('goal_ask'), '★ 对外可见名单里必须有 goal_ask');
  assert.ok(GOAL_TOOL_NAMES.includes('goal_ask'), '★ 定义名单里必须有 goal_ask');
  const definitions = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  });
  assert.ok(
    definitions.some((definition) => definition.name === 'goal_ask'),
    '★ 工具定义里必须有 goal_ask',
  );
  // ★ 红线：绝不注册 / 覆盖官方的 ask_user_question。
  assert.equal(
    definitions.some((definition) => definition.name === 'ask_user_question'),
    false,
    '★ 绝不许注册 ask_user_question',
  );
  assert.equal(
    GOAL_TOOL_NAMES_VISIBLE.includes('ask_user_question'),
    false,
    '★ 对外可见名单里绝不许出现 ask_user_question',
  );
});

test('T3-② execute 立刻给出 pending + callId（不阻塞、不 await 任何 I/O）', async () => {
  const ask = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  }).find((definition) => definition.name === 'goal_ask');
  // ★ v5（0.5.0）/ P3-1：ask 工具的 execute 是 async 包装（内部**不 await 任何 I/O**，
  //   同步算出 pending + callId 就交回）—— 这里 await 的是那个「立刻就绪」的 Promise。
  const result = await ask.execute(
    { action: 'ask', questions: [{ id: 'q1', question: '要按哪套方案继续？' }] },
    EXEC,
  );
  assert.equal(result.status, 'pending', '★ 合法输入必须返回 pending');
  assert.equal(result.callId, 'call-001', '★ pending 必须带上 callId（答案靠它对回这次调用）');
  assert.equal(result.error, undefined, '★ pending 这一路不许带 error');
});

test('T3-③ 输入不合规 → rejected + 中文原因（不抛）', async () => {
  const ask = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  }).find((definition) => definition.name === 'goal_ask');
  const hasChinese = (text) => /[\u4e00-\u9fff]/.test(String(text ?? ''));

  // ① 缺 questions
  const missing = await ask.execute({ action: 'ask' }, EXEC);
  assert.equal(missing.status, 'rejected', '★ 缺 questions 必须 rejected');
  assert.ok(hasChinese(missing.error), `★ error 必须是中文：${missing.error}`);

  // ② questions 是空数组
  const emptyList = await ask.execute({ action: 'ask', questions: [] }, EXEC);
  assert.equal(emptyList.status, 'rejected', '★ 空 questions 必须 rejected');
  assert.ok(hasChinese(emptyList.error), `★ error 必须是中文：${emptyList.error}`);

  // ③ id 重复
  const duplicated = await ask.execute({
    action: 'ask',
    questions: [
      { id: 'q1', question: '先做哪一件？' },
      { id: 'q1', question: '还是先做那件？' },
    ],
  }, EXEC);
  assert.equal(duplicated.status, 'rejected', '★ id 重复必须 rejected');
  assert.ok(hasChinese(duplicated.error), `★ error 必须是中文：${duplicated.error}`);
  assert.ok(duplicated.error.includes('q1'), '★ error 要点名是哪个 id 重复了');

  // ④ question 为空
  const blankQuestion = await ask.execute({ action: 'ask', questions: [{ id: 'q2', question: '   ' }] }, EXEC);
  assert.equal(blankQuestion.status, 'rejected', '★ question 为空必须 rejected');
  assert.ok(hasChinese(blankQuestion.error), `★ error 必须是中文：${blankQuestion.error}`);

  // ⑤ 缺 id
  const missingId = await ask.execute({ action: 'ask', questions: [{ question: '没有 id 的问题' }] }, EXEC);
  assert.equal(missingId.status, 'rejected', '★ 缺 id 必须 rejected');
  assert.ok(hasChinese(missingId.error), `★ error 必须是中文：${missingId.error}`);
});

test('T3-④ output 同时有 schema 与 render（缺一个宿主会静默不注册）', () => {
  const ask = buildGoalToolDefinitions({
    downgradeApproved: async () => true,
    ledger: createLedger(memoryLedgerPort()),
  }).find((definition) => definition.name === 'goal_ask');
  assert.ok(ask.output && typeof ask.output === 'object', '★ 缺 output');
  assert.ok(ask.output.schema, '★ 缺 output.schema');
  assert.equal(typeof ask.output.render, 'function', '★ 缺 output.render');
  assert.equal(ask.output.schema.type, 'object', '★ output.schema.type 必须是 object');
  // ★ 产出侧的键都必须在 schema 里声明过（宿主严格模式会判 invalid output → 整只工具报废）。
  for (const key of ['status', 'callId', 'error']) {
    assert.ok(key in ask.output.schema.properties, `★ output.schema.properties 里必须声明 ${key}`);
  }
  // ★ render 的签名是 (args, value)，返回值必须是**内容数组**。
  const rendered = ask.output.render({}, { status: 'pending', callId: 'call-001' });
  assert.ok(Array.isArray(rendered), '★ render 必须返回内容数组');
  assert.equal(rendered[0].type, 'text', '★ render 的内容项必须是 text');
  assert.ok(String(rendered[0].text).includes('call-001'), '★ render 要把 callId 念出来');
});

test('T3-⑤ src/index.js 里那段临时探路注册已经删干净了', () => {
  const source = fs.readFileSync(INDEX_JS, 'utf8');
  assert.equal(
    source.includes("name: 'goal_ask'"),
    false,
    '★ index.js 里不许再有 goal_ask 的临时注册（正式工具在 tools.js）',
  );
  assert.equal(
    source.includes('/* probe:start */'),
    false,
    '★ index.js 里不许再有 probe:start 探路段',
  );
});
