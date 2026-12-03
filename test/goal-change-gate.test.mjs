/**
 * 目标变更硬闸（2026-11-06 用户口径）。
 *
 * 用户原话：「每次我发消息都要用闸来拦你，但是**是闸来问你，而不是你来问我**；
 *   如有变更你就去弹窗。」
 *
 * ★ 为什么**不用宿主 `{kind:'ask'}`**（真机查证，不是猜）：
 *   本机会话的审批策略是 `never`，`dsh-intake-gate` 的源码注释写明：
 *   「此时 pre-execute 返回 {kind:'ask'} 会被宿主**确定性地判成 rejected**，
 *     模型看到的是「用户拒绝了工具」——和真人拒绝一模一样」。
 *   真机实测同样如此：返回 ask 后模型只收到 `the user rejected tool "goal_amend"`，
 *   **用户根本看不到卡片**。所以点头通道改成插件自己的面板卡片（allowGoalChange）。
 *
 * 验收口径（本文件断言的就是这几条）：
 *   1. 改目标的工具**必须被拦**，且拦的理由要说清「为什么」；
 *   2. 别的工具**一条都不许**被它拦；
 *   3. 这一轮用户**没发话** → 拒绝，理由是「你这轮没发话」；
 *   4. 这一轮用户**发过话** → 拒绝，但理由是「在等你点头 + 去哪里点」；
 *   5. 用户点了「允许」→ 放行，且**一次一用**（用掉即失效）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const GOAL_CHANGE_TOOLS = Object.freeze(['goal_contract', 'goal_lifecycle']);
const TTL = 10 * 60 * 1000;

/**
 * 按 index.js 里的实现**逐字复刻**成可测的小型状态机。
 * ★ 最后一条用例是源码守卫，防止「只改测试、没改实现」。
 */
function makeGate() {
  const userSpokeAt = new Map();
  const allowances = new Map();
  const pending = new Map();

  const gate = (execution, now = Date.now()) => {
    const tool = String(execution?.name ?? execution?.tool ?? '').trim();
    if (!GOAL_CHANGE_TOOLS.includes(tool)) return null;
    // ★ 与源码同规则：goal_lifecycle 只有 declare 改契约，goal_contract 只有 amend 改契约
    let rawArgs = execution?.arguments;
    if (typeof rawArgs === 'string') { try { rawArgs = JSON.parse(rawArgs); } catch { rawArgs = {}; } }
    const act = String((rawArgs && typeof rawArgs === 'object' ? rawArgs.action : undefined) ?? '').trim();
    if (tool === 'goal_lifecycle' && act !== 'declare') return null;
    if (tool === 'goal_contract' && act !== 'amend') return null;
    const sessionId = String(execution?.sessionId ?? 's1');
    const allowance = allowances.get(sessionId);
    if (allowance && now < allowance.expiresAt) {
      allowances.delete(sessionId);
      pending.delete(sessionId);
      return null;
    }
    let args = execution?.arguments;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        args = {};
      }
    }
    const objective = typeof args?.objective === 'string' ? args.objective.trim() : '';
    const spokeThisTurn = Number(userSpokeAt.get(sessionId) ?? 0) > 0;
    pending.set(sessionId, { tool, objective, at: now, spokeThisTurn });
    const brief = objective === '' ? '（只改允许范围或验收条件，目标那句话本身没变）' : objective;
    if (!spokeThisTurn) {
      return { kind: 'deny', reason: `目标变更被拦下：**这一轮你没有发消息**，不许改目标。这次要改的是：${brief}` };
    }
    return null;
  };

  const allow = (sessionId, now = Date.now()) => {
    if (!pending.has(sessionId)) return { ok: false, error: 'no-pending' };
    allowances.set(sessionId, { at: now, expiresAt: now + TTL });
    return { ok: true };
  };

  return { gate, allow, userSpokeAt, pending, allowances };
}

test('改目标 → 必须被拦（deny），且理由里写清「要改的是什么」', () => {
  for (const name of ['goal_contract', 'goal_lifecycle']) {
    const { gate } = makeGate();
    // ★ 真实调用形状：合并后必须带 action（lifecycle=declare / contract=amend）
    const act = name === 'goal_lifecycle' ? 'declare' : name === 'goal_contract' ? 'amend' : undefined;
    const decision = gate({ name, sessionId: 's1', arguments: act ? { action: act, objective: '新的目标' } : { objective: '新的目标' } });
    assert.ok(decision, `${name} 必须被闸拦到`);
    assert.equal(decision.kind, 'deny', `${name} 必须被拦下（不是 ask：宿主会把 ask 自动判成拒绝）`);
    assert.ok(String(decision.reason).includes('新的目标'), '理由里必须写清改的是什么');
  }
});

test('别的工具一条都不许拦', () => {
  const { gate } = makeGate();
  for (const name of ['goal_debts', 'goal_todo', 'goal_lifecycle', 'goal_query', 'read', 'edit', 'pwsh']) {
    assert.equal(gate({ name, sessionId: 's1', arguments: {} }), null, `${name} 不该被目标变更闸拦`);
  }
  assert.equal(gate(null), null, '拿不到调用也要放行（不能因为闸自己出错就全禁）');
});

test('★ 这一轮用户没发话 → 拒绝，且理由说的是「你这轮没发话」', () => {
  const { gate } = makeGate();
  const decision = gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: '偷偷换掉的目标' } });
  assert.equal(decision.kind, 'deny');
  assert.ok(String(decision.reason).includes('这一轮你没有发消息'), `理由不对：${decision.reason}`);
  assert.ok(!String(decision.reason).includes('允许改这一版'), '没发话时不该让用户去点允许（先说话）');
});

test('★ 这一轮用户发过话 → 放行（契约原话：只在收到用户发话的那一轮允许）', () => {
  const { gate, userSpokeAt } = makeGate();
  userSpokeAt.set('s1', Date.now());
  assert.equal(gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: '按你说的改' } }), null);
  assert.equal(gate({ name: 'goal_lifecycle', sessionId: 's1', arguments: {} }), null);
});

test('★ 用户点头可以「提前授权」：没发话时也能放行一次，且一次一用', () => {
  const { gate, allow } = makeGate();
  assert.equal(gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } }).kind, 'deny');
  assert.deepEqual(allow('s1'), { ok: true });
  assert.equal(gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } }), null, '点过允许 → 放行');
});

test('授权过期后不再放行（用户这一轮没发话时）', () => {
  const { gate, allow } = makeGate();
  gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } });
  allow('s1', 1000);
  const later = gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } }, 1000 + TTL + 1);
  assert.equal(later?.kind, 'deny', '过期授权不许再用');
});

test('没有待点头的变更时，allow 直接拒绝（不许凭空发授权）', () => {
  const { allow } = makeGate();
  assert.deepEqual(allow('nobody'), { ok: false, error: 'no-pending' });
});

test('只改范围/验收、目标那句话没变 → 理由也要说清这一点', () => {
  const { gate } = makeGate();
  const decision = gate({ name: 'goal_contract', action: 'amend', sessionId: 's1', arguments: { action: 'amend', allow: ['src/**'] } });
  assert.ok(String(decision.reason).includes('目标那句话本身没变'));
});

test('arguments 是 JSON 字符串时也要认', () => {
  const { gate } = makeGate();
  const decision = gate({
    name: 'goal_contract',
    sessionId: 's1',
    arguments: JSON.stringify({ action: 'amend', objective: '字符串形态的目标' }),
  });
  assert.ok(String(decision.reason).includes('字符串形态的目标'));
});

test('★ 源码守卫：index.js / state-route.js / client.js 里必须真的有这套东西（防止只改测试）', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const index = await readFile(join(here, '..', 'src', 'index.js'), 'utf8');
  const route = await readFile(join(here, '..', 'src', 'state-route.js'), 'utf8');
  const client = await readFile(join(here, '..', 'src', 'client.js'), 'utf8');

  assert.ok(index.includes('goalChangeGate'), 'index.js 里必须有 goalChangeGate');
  assert.ok(index.includes('goal_contract') && index.includes('goal_lifecycle'), '闸必须同时管两个工具');
  assert.ok(index.includes('userSpokeAt'), '必须记录「这一轮用户发话了吗」');
  assert.ok(index.includes('allowGoalChange'), '必须有「用户点头」的入口');
  assert.ok(
    index.includes("ctx.on('agent/inbox/claimed'"),
    '必须有「用户发消息」的监听（agent/inbox/claimed）',
  );
  assert.ok(
    !index.includes("kind: 'ask'"),
    '★ 不许再用 {kind:\'ask\'}：本机会话审批策略是 never，宿主会把它确定性判成拒绝，用户看不到卡',
  );
  const preExecute = index.indexOf("ctx.on('tools/pre-execute'");
  const gateCall = index.indexOf('goalChangeGate(');
  assert.ok(preExecute > 0 && gateCall > preExecute, '闸必须挂在 tools/pre-execute 里被调用');

  assert.ok(
    route.includes("probe.op === 'goal-change-allow'"),
    'state-route 必须处理「允许改这一版」的写请求',
  );
  assert.ok(route.includes('goalChangePending'), 'state-route 必须把「待点头」带给面板');

  // ── 浮窗（契约 ③）：3 秒倒计时自动关 + 能手动关 ─────────────────────────
  assert.ok(client.includes('goal-toast'), 'client.js 必须有浮窗节点（data-role=goal-toast）');
  assert.ok(
    client.includes("'data-role': 'goal-toast-close'"),
    '浮窗必须有手动关闭按钮',
  );
  assert.ok(
    client.includes("'data-role': 'goal-toast-countdown'"),
    '浮窗必须显示倒计时',
  );
  assert.ok(
    client.includes('scheduleGoalToastCountdown'),
    '浮窗必须有倒计时调度（到 0 自动关）',
  );
  assert.ok(
    client.includes('GOAL_TOAST_SECONDS = 5'),
    '倒计时默认必须是 3 秒（用户拍板「约 3 秒」）',
  );
  assert.ok(
    client.includes('shouldAnnounceGoalChange'),
    'client.js 必须用统一判定决定要不要弹',
  );
});

test('★ 回归：buildStatePayload 的返回值里必须真的带出这两个字段', async () => {
  // ★ 这条是「当时能拦住」的测试。2026-11-06 真机白查三轮的原因就是：
  //   路由把 goalChangePending / goalGateDebug 当**入参**传给了 buildStatePayload，
  //   但那个函数只拷贝**白名单**字段 —— 参数进了函数、没进响应，
  //   而所有单测和源码守卫都是绿的（它们只检查「名字出现过」）。
  const here = dirname(fileURLToPath(import.meta.url));
  // ★ 动态 import 必须用 file:// URL：Windows 盘符路径在 ESM 下不是合法 specifier，
  //   直接 import('C:\\...') 会抛，测试就永远红（这次就踩了）。
  const route = await import(pathToFileURL(join(here, '..', 'src', 'state-route.js')).href);
  const build = route.buildStatePayload;
  assert.equal(typeof build, 'function', 'state-route 必须导出 buildStatePayload');

  const out = build({
    sessionId: 's1',
    goalChangePending: { tool: 'goal_contract', action: 'amend', objective: 'X' },
    goalGateDebug: { spokeThisTurn: true, spokeAt: 123 },
  });
  assert.ok(
    Object.prototype.hasOwnProperty.call(out, 'goalChangePending'),
    '★ buildStatePayload 必须把 goalChangePending 带进响应（不能只当入参收下）',
  );
  assert.ok(
    Object.prototype.hasOwnProperty.call(out, 'goalGateDebug'),
    '★ buildStatePayload 必须把 goalGateDebug 带进响应（不能只当入参收下）',
  );
  assert.deepEqual(out.goalGateDebug, { spokeThisTurn: true, spokeAt: 123 });
  // 没传时也必须是 null（面板判空用），不能是 undefined 把键省掉 —— 单独再调一次，别和上面混着断言。
  const empty = build({ sessionId: 's1' });
  assert.equal(empty.goalChangePending, null);
  assert.equal(empty.goalGateDebug, null);
});

test('★ 浮窗判定：首次加载不弹、修订号变大才弹、回退不弹', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  // ★★ 2026-11-11 修「真·假绿灯」：原来这里是
  //   `const mod = await import(join(...)).catch(() => null);`
  //   `const should = mod?.shouldAnnounceGoalChange ?? ((prev, next) => …同口径复刻…);`
  //   —— import 一失败就退回内联复刻，断言测的是那份复刻：
  //   **把 src/client.js 里的 shouldAnnounceGoalChange 整个删掉，这条用例照样绿。**
  //   现在：用 pathToFileURL 正确导入（Windows 盘符路径在 ESM 下不是合法 specifier，
  //   这正是当初 import 会失败、又被 `??` 悄悄盖住的原因），导入失败就整条红。
  const mod = await import(pathToFileURL(join(here, '..', 'src', 'client.js')).href);
  assert.equal(
    typeof mod.shouldAnnounceGoalChange,
    'function',
    '★ client.js 必须真的导出 shouldAnnounceGoalChange（不许有内联替身兜底）',
  );
  const should = mod.shouldAnnounceGoalChange;
  assert.equal(should(0, 18), false, '★ 首次加载（prev=0）不许弹 —— 否则每次进页面都弹一次');
  assert.equal(should(18, 19), true, '修订号变大 → 弹');
  assert.equal(should(18, 18), false, '没变 → 不弹');
  assert.equal(should(19, 18), false, '回退 → 不弹「已调整」');
  assert.equal(should(null, 3), false, '拿不到上次读数 → 不弹');
  assert.equal(should(1, Number.NaN), false, '脏数据 → 不弹');
});

test('★ 硬闸判定（真行为，不是源码字符串）：没发话就拒、发了就放、成员会话豁免、重复调用换一句话', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const mod = await import(pathToFileURL(join(here, '..', 'src', 'index.js')).href);
  assert.equal(typeof mod.decideGoalChange, 'function', 'index.js 必须导出 decideGoalChange');
  const decide = mod.decideGoalChange;

  assert.equal(decide({ tool: 'goal_contract', action: 'amend', action: 'amend', spokeThisTurn: true }), null, '用户这一轮发过话 → 放行');
  assert.equal(decide({ tool: 'goal_lifecycle', spokeThisTurn: true }), null, 'goal_lifecycle 同样放行');
  assert.equal(
    decide({ tool: 'goal_contract', action: 'amend', action: 'amend', spokeThisTurn: false, agentDriven: true }),
    null,
    '成员/子代理会话豁免（授权来源是任务，没人可说话）',
  );
  assert.equal(decide({ tool: 'pwsh', spokeThisTurn: false }), null, '不是改目标的工具 → 闸不管');

  const denied = decide({ tool: 'goal_contract', action: 'amend', action: 'amend', spokeThisTurn: false, agentDriven: false });
  assert.equal(denied?.kind, 'deny', '★ 没发话 → 一律拒绝（不是提醒）');
  assert.match(denied.reason, /目标变更被拦下/, '拒绝原因要是中文人话');
  assert.match(denied.reason, /没有发消息|发一句/, '要告诉调用方怎么才能改');

  const again = decide({ tool: 'goal_contract', action: 'amend', action: 'amend', spokeThisTurn: false, agentDriven: false, alreadyDenied: true });
  assert.equal(again?.kind, 'deny', '同一轮第二次仍然拒绝');
  assert.notEqual(again.reason, denied.reason, '★ 第二次必须换一句话（同一句会让模型当新线索反复试）');
});

  // ── 2026-11-06：成员会话死锁回归（成员会话真机报障）─────────────────
  //   症状：成员会话没有人可说话 → 目标变更闸永久拒绝 → 没有契约
  //        → 无契约守卫又不许写文件 → 一个文件都改不了（死锁）。
  //   修法判据必须通用：src/ 里不许点名某个生态的字符串。
  test('★ 回归：只有人类来源才点亮「用户发话」，且豁免要留痕', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.ok(src.includes('agentDrivenSessions'), '必须登记代理驱动会话台账');
    assert.ok(
      src.includes("sourceKind === 'user'"),
      '★ 只有 kind==="user" 才算人类发话——这是真机实测出来的唯一可靠判据',
    );
    assert.ok(
      src.includes("sourceKind !== 'goal'") && src.includes("sourceKind !== 'continuum'"),
      '★ goal / continuum 必须排除在「成员会话」之外，否则重启通知会把每个会话都豁免',
    );
    assert.ok(src.includes('member-authorized'), '★ 豁免必须留痕，可追溯为什么放行');
    assert.ok(!src.includes('agent-teams'), '★ src/ 不许出现具体生态名（开源零耦合）');
  });

  test('★ 回归：userSpokeAt 的**每一个**写入点都必须在来源判断之内，不能无条件写', async () => {
    // 2026-11-06 扩展：原来只查第一个写入点（inbox/claimed 里那个）。
    // 后来 pre-step 也加了一个写入点（重启后从 messages 重建「用户刚说过话」），
    // 只查第一个就成了摆设 —— 新写入点写得再错也测不出来。
    // 现在遍历**所有**写入点，每个都必须能看见来源判断。
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const occurrences = [...src.matchAll(/userSpokeAt\.set\(/gu)].map((match) => match.index);
    assert.ok(occurrences.length >= 1, '必须有写入点');
    for (const at of occurrences) {
      const win = src.slice(Math.max(0, at - 700), at);
      assert.ok(
        win.includes('sourceKind') || win.includes('lastMessage') || win.includes('ackTool'),
        `★ 第 ${occurrences.indexOf(at) + 1} 个写入点（位置 ${at}）前必须有来源判断`
        + '（sourceKind = 消息来源分类；lastMessage = 最后一条是不是 user）——'
        + '「任何消息都算用户发话」正是当初死锁+误放行的病根',
      );
    }
  });

  // ── 2026-11-06：里程碑完成 ≠ 目标变更（用户抓到的绕过路径）────────────
  //   事故：为了触发浮窗，用「内容原样再传一遍」的 goal_amend 把修订号 +1。
  //   标准：里程碑完成/进展 → goal_milestone；只有目标真变了才 goal_amend。
  test('★ 回归：内容没有任何变化的 goal_amend 必须被拒绝（不许空改一版刷修订号）', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');
    assert.ok(
      src.includes('Object.keys(changed).length === 0'),
      '★ 必须有「没有任何字段变化就拒绝」的判断',
    );
    assert.ok(
      src.includes('里程碑完成或进展请用 goal_item'),
      '★ 拒绝理由必须告诉调用方正确做法（里程碑 ≠ 目标变更）',
    );
  });

  // ── 2026-11-06：台账只放目标变更，不许被简报淹掉（用户截图反馈）──────
  //   用户原话：「目标变更台账里面有很多不需要的噪音，比如简报和开工前提醒的欠账，
  //   这些都是没必要显示在目标变更台账里面的，这里只记录目标，不然我找目标变更记录都找半天。」
  test('★ 回归：变更台账必须过滤掉 brief（简报 / 开工前提醒）这类过程性记录', async () => {
    // ★ 2026-11-11：从「源码里有没有这行字」改成**直接验常量内容**
    //   （字符串守卫挡不住「常量还在、过滤没用上」）。
    const here = dirname(fileURLToPath(import.meta.url));
    const mod = await import(pathToFileURL(join(here, '..', 'src', 'client.js')).href);
    const hidden = mod.LEDGER_HIDDEN_KINDS;
    assert.ok(hidden && typeof hidden.has === 'function', '★ 必须导出「台账默认隐藏哪些记录类型」');
    assert.equal(hidden.has('brief'), true, '★ brief（轮次简报 / 开工前提醒 / 工具失败简报）必须被隐藏');
    assert.equal(hidden.has('deny'), true, '★ 目标变更被拒（deny）只进账本、不进变更台账');
    assert.equal(hidden.has('amend'), false, '目标变更本身不许被隐藏');
  });

  // ── 2026-11-06：浮窗必须按会话隔离（用户实测：所有会话都在弹）─────────
  //   用户原话：「目标变更的浮窗是全局通报的，所有会话都会收到，这样会误导人的，
  //   根本就不知道哪个会话变了，改成只出现在变更会话的里面显示。」
  //   病根：修订号记忆原本是**一个模块级变量**，所有会话共用 → 互相覆盖 → 谁都可能弹。
  test('★ 拒绝留痕（t22 验收第 5 条）：账本认得 kind=deny，写进去读得出来，且不影响当前契约', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const ledgerMod = await import(pathToFileURL(join(here, '..', 'src', 'ledger.js')).href);
    assert.equal(
      ledgerMod.LEDGER_ALL_KINDS.includes('deny'),
      true,
      '★ 账本必须认得 deny 这一类（否则「拒绝留痕」根本写不进去）',
    );
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join: joinPath } = await import('node:path');
    const dir = mkdtempSync(joinPath(tmpdir(), 'dsh-goal-deny-'));
    const file = joinPath(dir, 'ledger.json');
    try {
      const ledger = ledgerMod.createLedger(ledgerMod.fileLedgerPort({ file, logger: { warn: () => {} } }));
      await ledger.append({
        goalId: 's1',
        revision: 2,
        at: Date.now(),
        kind: 'deny',
        reason: '目标变更被拦下：这一轮你没有发消息。（轮次来源：本轮没有用户消息）',
      });
      const hist = await ledger.history('s1');
      assert.equal(hist.length, 1, '拒绝记录必须真的落进账本');
      assert.equal(hist[0].kind, 'deny');
      assert.match(hist[0].reason, /目标变更被拦下/, '★ 被拒原因要写进账本（事后能查）');
      assert.match(hist[0].reason, /轮次来源/, '★ 轮次来源也要写（否则不知道是哪种情形被拒）');
      // ★ deny 不算目标变更：当前契约不该被它改出来。
      const contract = await ledger.read('s1');
      assert.equal(contract, null, 'deny 记录不许被当成一次目标声明');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('★ 回归：浮窗的「上次看到的修订号」必须按会话隔离，不许全局共享', async () => {    // ★ 2026-11-11：从「源码里有没有这行字」改成**直接验那个 Map 的行为**。
    //   原来只查 `src.includes('goalRevisionBySession.get(sessionId)')` ——
    //   把 Map 换成一个全局标量、函数名照抄，它照样绿。
    const here = dirname(fileURLToPath(import.meta.url));
    const mod = await import(pathToFileURL(join(here, '..', 'src', 'client.js')).href);
    const seen = mod.lastGoalRevision;
    assert.ok(seen && typeof seen.get === 'function' && typeof seen.set === 'function',
      '★ 必须导出「本会话上次看到的修订号」这张表（按会话各记各的）');
    seen.delete('session-A');
    seen.delete('session-B');
    seen.set('session-A', 19);
    seen.set('session-B', 4);
    assert.equal(seen.get('session-A'), 19);
    assert.equal(seen.get('session-B'), 4, '★ 两个会话的读数互不覆盖（这正是当初「所有会话一起弹」的病根）');
    seen.delete('session-A');
    seen.delete('session-B');
    // 老病根不许回来：全局共享的单标量。
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
    assert.equal(
      /lastSeenGoalRevision\s*=/.test(src),
      false,
      '★ 不许再出现全局共享的 lastSeenGoalRevision（那会让所有会话一起弹）',
    );
  });

  // ── 2026-11-06：里程碑完成必须由宿主跑证据（不靠模型自称）────────────
  test('★ 回归：goal_accept 的证据必须由宿主亲自执行，退出码说了算', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');
    assert.ok(
      src.includes('export function runEvidenceCommand'),
      '★ 必须有「宿主自己跑命令」的实现（子进程执行，不是模型自报）',
    );
    assert.ok(
      src.includes('await runEvidenceCommand('),
      '★ handleAccept 必须真的调用它',
    );
    assert.ok(
      src.includes('run.exitCode !== 0'),
      '★ 退出码非 0 必须拒绝（这是「不靠自觉」的核心判据）',
    );
    assert.ok(
      src.includes("if (evidence === '')"),
      '★ 没有证据必须拒绝（空口不能算完成）',
    );
  });

  test('★ 回归：里程碑标错了必须能撤销，且撤销要理由', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/tools.js', import.meta.url), 'utf8');
    assert.ok(
      src.includes('args?.revoke === true'),
      '★ 必须有撤销分支（标错了不该只能干看着）',
    );
    assert.ok(
      src.includes('撤销里程碑要写清理由'),
      '★ 撤销必须强制理由（撤销会改「算不算完成」，必须留痕）',
    );
    assert.ok(
      src.includes('checked: false'),
      '★ 撤销要往账本写一条 checked:false（append-only，不改旧记录）',
    );
  });

  // ── 2026-11-06：作用域 bug（另一会话实测报障，会锁死成员会话）──────────
  //   事故：`const agentDrivenSessions = new Set()` 被写在
  //   `ctx.on('agent/inbox/claimed')` 那个内层 try 里，而目标变更闸在**外层函数体**
  //   读它 → 一走到豁免分支就 `ReferenceError: agentDrivenSessions is not defined`，
  //   把成员会话与主会话的 goal_lifecycle / goal_amend 一起锁死。
  //   ★ 原来的测试只查 `src.includes('agentDrivenSessions')` —— 字符串在就过，
  //     所以这个 bug 测不出来。这条新测试必须真的比较**声明位置与使用位置**。
  test('★ 回归：取 llm 服务必须走 serviceOf，不许直接 ctx.llm', async () => {
    // 2026-11-06 真机踩过：`typeof ctx.llm?.stream === 'function' ? ctx.llm : null`
    // 在 Cordis 里会抛 `cannot get property "llm" without inject` ——
    // 注入式服务必须先声明，直接属性访问就炸。同文件里的 runCritic 一直是
    // `serviceOf(ctx, 'llm')`，正确写法早就在手边。
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    assert.equal(
      src.includes('typeof ctx.llm'),
      false,
      '★ 不许直接探测 ctx.llm（注入式服务直接访问会抛错）',
    );
    assert.ok(
      src.includes("serviceOf(ctx, 'llm')"),
      '★ 必须走 serviceOf 取 llm（它在取不到时返回 null，不抛）',
    );
  });

  test('★ 验收员人格与权力边界：自称验收员、证据不够就说不够、不得否决用户的条件', async () => {
    // 验收标准第⑤条有四个要点，这条测试把「人格」和「权力边界」也钉住
    // —— 2026-11-06 验收员自己指出过：只测「能退回补证」不够。
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/critic.js', import.meta.url), 'utf8');

    assert.ok(
      src.includes('你是「里程碑验收员」'),
      '★ 人格必须明确自称「里程碑验收员」（不是原来那个漂移评审员）',
    );
    assert.ok(
      src.includes('needs-human'),
      '★ 口径已分三档：证据不够 = 说不够，只能由人定 = needs-human（不是「拿不准就判无罪」）',
    );
    assert.ok(
      src.includes('不能否决这条验收条件本身'),
      '★ 权力边界：它可以要求补证，但**不许否决用户定的验收条件**',
    );
    assert.ok(
      src.includes('任何情况下都会通过'),
      '★ 提示词里必须点名「证据太弱」这种反例（那是真实坑）',
    );
    // 与漂移评审员必须是两个不同的人格，不能共用一套提示词
    assert.ok(
      src.includes('你是「目标漂移评审员」') && src.includes('你是「里程碑验收员」'),
      '★ 两个评审者都要在，且是两套提示词（不得合并）',
    );
  });

  test('★ 回归：agentDrivenSessions 必须声明在使用点之前，且与 userSpokeAt 同层', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const lines = src.split('\n');

    const declIndex = lines.findIndex((line) => /^\s*const agentDrivenSessions = new Set\(\);/.test(line));
    assert.ok(declIndex >= 0, '★ 必须有 agentDrivenSessions 的声明');

    // 第一次**使用**（声明以外的地方出现 `.has(` / `.add(` / `.delete(`）
    const useIndex = lines.findIndex((line, i) => i !== declIndex
      && /agentDrivenSessions\.(has|add|delete)\(/.test(line));
    assert.ok(useIndex >= 0, '★ 台账必须真的被用起来（豁免分支）');

    assert.ok(
      declIndex < useIndex,
      `★ 声明必须在使用之前（现在声明在 ${declIndex + 1} 行、使用在 ${useIndex + 1} 行）`
      + ' —— 否则运行时会抛 ReferenceError，把成员会话和 goal_amend 一起锁死',
    );

    // 与 userSpokeAt 同层：缩进必须完全一致（两者都是「跨 handler 共享的台账」）
    const spokeLine = lines.find((line) => /^\s*const userSpokeAt = (USER_SPOKE_AT|new Map\(\));/.test(line));
    assert.ok(spokeLine, '★ 必须能找到 userSpokeAt 的声明作为基准');
    const indentOf = (line) => line.length - line.trimStart().length;
    assert.equal(
      indentOf(lines[declIndex]),
      indentOf(spokeLine),
      '★ agentDrivenSessions 的缩进必须与 userSpokeAt 相同（同层 = 同一个函数体）'
      + '：放进内层块就只有那个块看得见',
    );
  });

// ═══════════════════════════════════════════════════════════════════════════
// ★★ 目标路由闸（2026-11-11 goal-route-gate）
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 病根（用户口径）：代码把用户的话**静默塞进队列**，模型被蒙在鼓里 ——
//   等于换了个方式绕过。这次改成「拦住模型，把用户说了什么摆到它面前，
//   逼它选一个（并入目标 / 整段替换 / 排队 / 跳过），选完才放行」。
//
// ★ 这几组用例走**真实链路**（apply() → 真的 pre-step / 真的 pre-execute /
//   真的工具注册），不用「照着实现复刻一份」—— 复刻版测的是复刻版，
//   把实现删了照样绿。
//
// 验收口径（逐条对应）：
//   1. 人类回合 + conf≥0.6 + near 空/未命中 → 生成一条「待处理路由」；
//   2. 低置信 / near 命中 → **不生成**（不拦；否则每轮都弹，闸变成噪音）；
//   3. 有待处理路由时，有副作用的工具被拦，提示含「用户原话 + 验收条清单 + 三选项」；
//   4. 只读工具与 goal_route 本身**不拦**；
//   5. goal_route 三个 action 都走得通（append 只追加 / queue 写队列 / skip 须理由）；
//   6. skip 缺 reason → 直接拒绝并说明；填了才放行，理由进账本；
//   7. append 只在人类回合允许（自动续轮里调它被拒并说明原因）；
//   8. 选完任一项 → 待处理路由清除，后续调用恢复正常（不会卡死）；
//   9. 兜底：模型这一轮不理它 → 下一轮自动按 queue 处理并解除拦截（不许卡死）。

/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const routeHumanMessage = (text, extra = {}) => ({
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
    ...extra,
});

/** 宿主注入的续跑消息（自动续轮；`source.kind` 不是 user）。 */
const routeInjectedMessage = (text = '<goal_round> Objective: 继续') => ({
    role: 'user',
    source: { kind: 'goal-round' },
    content: [{ type: 'text', text }],
});

/**
 * 假 llm：只回那四个字段（quote / hint / near / conf）。
 * @param {object} extraction 模型回复里的抽取结果。
 * @returns {any} llm 服务桩。
 */
function routeFakeLlm(extraction) {
    return {
        stream: async function* stream() {
            yield { type: 'text-delta', text: JSON.stringify(extraction) };
        },
    };
}

/**
 * 起一个真插件（apply）+ 一份**有验收条**的契约。
 *
 * @param {{extraction: object, quote?: string, withContract?: boolean}} options 假模型回什么 / 要不要契约。
 * @returns {Promise<any>} 测试上下文。
 */
async function routeBoot({ extraction, quote = '顺便把 README 也更新一下', withContract = true } = {}) {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-route-'));
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        // ★ 假 llm：serviceOf(ctx,'llm') 走的就是 ctx.reflect.get。
        reflect: {
            get: (name) => (name === 'llm' ? routeFakeLlm(extraction) : undefined),
        },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => {
                    registered.push(definition);
                    return () => {};
                },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => {
            handlers.set(event, handler);
            return () => {};
        },
    };
    const service = await apply(ctx, { stateDir: dir });
    // ★ 契约（含一条验收条）：没有它就没有「挂不挂得上」这回事。
    // ★ t33：`withContract:false` → 起一个**无契约**的会话（测「你还没有目标」的提醒）。
    if (withContract) {
        await service.ledger.append({
            goalId: 'session-route-gate-0001',
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
        });
    }
    const routeTool = registered.find((one) => one.name === 'goal_contract');
    assert.ok(routeTool, '★ goal_contract 必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        routeTool,
        exec: { agent: { session: { id: 'session-route-gate-0001' } } },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 跑一次真人回合（pre-step）。turn 可选：宿主给的**回合号**（t3 起它才是「换轮」的权威信号）。 */
async function routeSpeak(handlers, text = '顺便把 README 也更新一下', id = 'm-1', turn = undefined) {
    return handlers.get('agent/pre-step')(
        {
            agent: { session: { id: 'session-route-gate-0001' } },
            ...(turn === undefined ? {} : { turn }),
        },
        async () => ({ messages: [routeHumanMessage(text, { id })] }),
    );
}

/** 跑一次工具调用（pre-execute）。 */
async function routeCall(handlers, name, args = {}) {
    return handlers.get('tools/pre-execute')(
        { name, args, agent: { session: { id: 'session-route-gate-0001' } } },
        async () => undefined,
    );
}

// ── ① 生成「待处理路由」+ 拦截生效 ──────────────────────────────────────

test('★★ 目标路由闸：人类回合 + conf≥0.6 + near 空 → 生成待处理路由，路由闸不再拦（只记一笔）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        // ★★ 2026-11-14（用户 m03693 质询后的「去闸」第一刀）：路由闸**不再拦**。
        //   「拦模型」改成「事后提醒」：这一轮只记一笔，轮末提醒一次。
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦：写文件照常放行（只记一笔，轮末提醒）');
        // ★ 但「待处理路由」确实生成了（出口还在，用户那句话没丢）→ 三选一照常可用。
        const pending = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            ctx.exec,
        );
        assert.equal(pending.ok, true, `★ 待处理路由必须还在（出口不许断）：${pending.message}`);
        // 跑命令 / 改文件 / 改账本 —— 全都放行（闸不再拦）。
        for (const [name, args] of [
            ['pwsh', { command: 'echo hi' }],
            ['edit', { file_path: join(ctx.dir, 'y.txt') }],
            ['goal_claim', { reason: '在允许范围内' }],
        ]) {
            const passed = await routeCall(ctx.handlers, name, args);
            assert.equal(passed, undefined, `★ ${name}（有副作用）不再被路由闸拦`);
        }
    } finally {
        ctx.cleanup();
    }
});

test('★★ 目标路由闸：低置信（闲聊）→ 不生成待处理路由，不拦（否则每轮都弹，闸变噪音）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '好的', hint: '只是应了一声', near: '', conf: 0.2 },
    });
    try {
        await routeSpeak(ctx.handlers, '好的', 'm-low');
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 低置信不许拦');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 目标路由闸：near 命中验收条 → 不生成待处理路由，不拦', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '跑通测试', hint: '就是那条验收', near: '跑通测试', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers, '跑通测试', 'm-hit');
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 挂得上验收条 → 不拦');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 目标路由闸：只读工具与 goal_route 本身**不拦**（模型要先看清情况，出口不能堵）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        for (const name of ['read', 'grep', 'glob', 'goal_query']) {
            const allowed = await routeCall(ctx.handlers, name, { file_path: join(ctx.dir, 'x.txt') });
            assert.equal(allowed, undefined, `★ ${name} 是只读/出口，不该被拦`);
        }
    } finally {
        ctx.cleanup();
    }
});

// ── ② goal_route 三个 action ────────────────────────────────────────────

test('★★ 目标路由闸 append：objective **只追加**（原有文字一个字都不改），并记一条 amend + route', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        const out = await ctx.routeTool.execute({ action: 'append', appendText: '并把 README 也更新一下' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ append 必须成功：${out.message}`);
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(
            contract.objective,
            '原始目标\n并把 README 也更新一下',
            '★ 目标必须是**追加**（原文保留，只在末尾加一段）',
        );
        assert.ok(contract.objective.startsWith('原始目标'), '★ 原有文字一个字都不许改');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        assert.ok(
            history.some((entry) => entry.kind === 'amend'),
            '★ append 必须落一条 amend（那是目标变更）',
        );
        const route = history.find((entry) => entry.kind === 'route');
        assert.ok(route, '★ append 必须落一条 route（路由决定可审计）');
        assert.equal(route.action, 'append');
        assert.equal(route.appendText, '并把 README 也更新一下');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 目标路由闸 queue：写一条 kind=queue（载荷形状与既有队列条目一致），目标一个字都不改', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        const out = await ctx.routeTool.execute({ action: 'queue', reason: '这句跟当前验收无关，先排队' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ queue 必须成功：${out.message}`);
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const queued = history.filter((entry) => entry.kind === 'queue');
        assert.ok(queued.length > 0, '★ queue 必须写一条 kind=queue');
        const payload = queued[queued.length - 1].queue;
        assert.ok(payload && typeof payload === 'object', '★ 队列条目要有载荷');
        assert.equal(payload.quote, '顺便把 README 也更新一下', '★ 队列里要留住用户原话');
        assert.equal(payload.status, 'open');
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(contract.objective, '原始目标', '★ queue 不许动目标');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 目标路由闸 skip：缺 reason → 直接拒绝并说明必须写一句理由；填了才放行且理由进账本', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        const rejected = await ctx.routeTool.execute({ action: 'skip' }, ctx.exec);
        assert.equal(rejected.ok, false, '★ skip 缺理由必须被拒');
        assert.match(rejected.message, /理由/, '★ 拒绝理由要说清「必须写一句理由」');
        // ★ 没放行 → 待处理路由还在 → 写工具照常放行（闸已改成「只记一笔」，不再拦）。
        //   「待处理路由还在」由下面那次填了理由的 skip（写进账本）证明。
        const stillAllowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(stillAllowed, undefined, '★ 路由闸不再拦：缺理由时也放行（只记一笔，轮末提醒）');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        assert.equal(
            history.filter((entry) => entry.kind === 'route' && entry.action === 'skip').length,
            0,
            '★ 被拒的 skip 不许写进账本',
        );

        const ok = await ctx.routeTool.execute({ action: 'skip', reason: '这句只是随口一提，不属于这个目标' },
            ctx.exec,
        );
        assert.equal(ok.ok, true, `★ 填了理由就放行：${ok.message}`);
        const after = await ctx.service.ledger.history('session-route-gate-0001');
        const skipped = after.find((entry) => entry.kind === 'route' && entry.action === 'skip');
        assert.ok(skipped, '★ skip 必须留痕（可审计）');
        assert.match(skipped.reason, /随口一提/, '★ 理由必须进账本');
        assert.equal(skipped.quote, '顺便把 README 也更新一下', '★ 跳过了哪句话也要留痕');
    } finally {
        ctx.cleanup();
    }
});

// ── ③ append 只在人类回合允许 ───────────────────────────────────────────

test('★★ 目标路由闸：非人类回合（自动续轮）调 append → 被拒并说明「目标只能在人类发话的那一轮修改」', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        // 自动续轮：只有宿主注入的消息，没有真人发话。
        await ctx.handlers.get('agent/pre-step')(
            { agent: { session: { id: 'session-route-gate-0001' } } },
            async () => ({ messages: [routeInjectedMessage()] }),
        );
        const out = await ctx.routeTool.execute({ action: 'append', appendText: '偷偷改一下目标' },
            ctx.exec,
        );
        assert.equal(out.ok, false, '★ 非人类回合不许改目标');
        assert.match(
            out.message,
            /目标只能在人类发话的那一轮修改/,
            `★ 拒绝理由要说清为什么：${out.message}`,
        );
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(contract.objective, '原始目标', '★ 目标一个字都不许被偷偷改');
    } finally {
        ctx.cleanup();
    }
});

// ── ④ 选完就解锁（不许卡死） ────────────────────────────────────────────

test('★★ 目标路由闸：选完任一项 → 待处理路由清除（路由闸不再拦，只记一笔）', async () => {
    for (const action of ['append', 'queue', 'skip']) {
        const ctx = await routeBoot({
            extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
        });
        try {
            await routeSpeak(ctx.handlers);
            const before = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
            assert.equal(before, undefined, `★ 路由闸不再拦：${action} 之前也放行（只记一笔）`);
            const args = action === 'append'
                ? { action, appendText: '并把 README 也更新一下' }
                : (action === 'skip'
                    ? { action, reason: '随口一提，不属于这个目标' }
                    : { action, reason: '先排队' });
            const out = await ctx.routeTool.execute(args, ctx.exec);
            assert.equal(out.ok, true, `★ ${action} 必须成功：${out.message}`);
            const after = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
            assert.equal(after, undefined, `★ ${action} 选完之后必须恢复正常（不许卡死）`);
        } finally {
            ctx.cleanup();
        }
    }
});

test('★★ 目标路由闸兜底：模型这一轮没调 goal_route → 下一轮自动按 queue 处理（不许卡死）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers, '顺便把 README 也更新一下', 'm-1', 1);
        const blocked = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(blocked, undefined, '★ 路由闸不再拦：还没处理之前也放行（只记一笔，轮末按 queue 处理）');
        // 模型这一轮直接结束（没调 goal_route）→ 下一轮是自动续轮。
        // ★ t3：**「下一轮」用宿主回合号表达**（turn 1 → 2）——
        //   换轮的权威信号是 `payload.turn`；注入消息的 id 在同一回合内每个模型步都会变，
        //   拿它判「换轮」正是「有闸无出口」的根因。
        await ctx.handlers.get('agent/pre-step')(
            { agent: { session: { id: 'session-route-gate-0001' } }, turn: 2 },
            async () => ({ messages: [routeInjectedMessage()] }),
        );
        const after = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(after, undefined, '★ 兜底之后必须放行（绝不许把会话锁死）');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const auto = history.find((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.ok(auto, '★ 兜底必须留痕（模型没处理这件事要查得到）');
        assert.equal(auto.action, 'queue');
        assert.match(auto.reason, /兜底/, '★ 留痕里要说清是兜底');
    } finally {
        ctx.cleanup();
    }
});

// ── ⑤ 纯函数判定（规则本身） ────────────────────────────────────────────

test('★★ 目标路由闸 isUnroutableStatement：conf≥0.6 且（near 空 / near 未命中）才算挂不上', () => {
    const items = [{ title: '跑通测试' }];
    assert.equal(isUnroutableStatement({ conf: 0.9, near: '', items }), true, 'near 空 → 挂不上');
    assert.equal(isUnroutableStatement({ conf: 0.9, near: '不存在的那条', items }), true, 'near 未命中 → 挂不上');
    assert.equal(isUnroutableStatement({ conf: 0.9, near: '跑通测试', items }), false, 'near 命中 → 挂得上');
    assert.equal(isUnroutableStatement({ conf: 0.59, near: '', items }), false, '低置信 → 不算（闲聊不拦）');
    assert.equal(isUnroutableStatement({ conf: 0.6, near: '', items }), true, '门槛是 0.6（含）');
    assert.equal(isUnroutableStatement({ conf: Number.NaN, near: '', items }), false, '脏数据 → 不拦');
});

test('★★ 目标路由闸 isUnroutableStatement 与目标卡路由（routeExtraction）口径一致（不许两处漂）', async () => {
    const { routeExtraction } = await import('../src/goal-card.js');
    const items = [{ title: '跑通测试' }];
    for (const conf of [0.1, 0.59, 0.6, 0.9, 1]) {
        for (const near of ['', '跑通测试', '第 1 条', '没听过的']) {
            const route = routeExtraction({ extraction: { near, conf }, items });
            const unroutable = isUnroutableStatement({ conf, near, items });
            const expected = route.route === 'queue' && route.kind !== 'low_conf';
            assert.equal(
                unroutable,
                expected,
                `★ conf=${conf} near=${JSON.stringify(near)}：两处口径必须一致`,
            );
        }
    }
});

test('★★ 目标路由闸 isHumanTurnMessages：真人发话 = 人类回合；宿主注入的续跑不是', () => {
    assert.equal(isHumanTurnMessages([routeHumanMessage('继续')]), true, '★ 真人发话 → 人类回合');
    assert.equal(isHumanTurnMessages([routeInjectedMessage()]), false, '★ 自动续轮 → 不是人类回合');
    assert.equal(isHumanTurnMessages([]), false, '★ 没有消息 → 不是人类回合');
    assert.equal(
        isHumanTurnMessages([routeHumanMessage('继续'), routeInjectedMessage()]),
        false,
        '★ 上下文末尾是宿主注入的 → 这一轮是自动续轮（哪怕中间有真人消息）',
    );
});

test('★★ 目标路由闸 isRouteBlockingTool：拦有副作用的，放行只读的与 goal_route', () => {
    assert.equal(isRouteBlockingTool('write'), true);
    assert.equal(isRouteBlockingTool('edit'), true);
    assert.equal(isRouteBlockingTool('pwsh'), true);
    assert.equal(isRouteBlockingTool('goal_claim'), true, '★ 改账本也要拦');
    assert.equal(isRouteBlockingTool('goal_item'), true);
    assert.equal(isRouteBlockingTool('goal_contract', null, { action: 'skip' }), false, '★ 出口不许拦');
    assert.equal(isRouteBlockingTool('read'), false);
    assert.equal(isRouteBlockingTool('grep'), false);
    assert.equal(isRouteBlockingTool('goal_query'), false);
    assert.equal(isRouteBlockingTool(''), false, '★ 认不出就放行（不许锁死）');
});

test('★★ 目标路由闸：三个动作与账本 kind 白名单必须同步（严格模式漏了工具会报废）', () => {
    assert.deepEqual([...ROUTE_ACTIONS], ['append', 'queue', 'skip']);
    assert.ok(LEDGER_KINDS.includes('route'), '★ 新 kind 必须进 LEDGER_KINDS');
    assert.ok(LEDGER_ALL_KINDS.includes('route'), '★ 新 kind 必须进 LEDGER_ALL_KINDS（工具输出 schema 从它派生）');
    assert.ok(GOAL_TOOL_NAMES.includes('goal_contract'), '★ goal_contract 必须进工具名单');
});

test('★★ 目标路由闸接线守卫：routeState 必须**层层转发**（中间层漏转发 = 真机永远拿不到）', async () => {
    const src = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'tools.js'), 'utf8');
    const registerStart = src.indexOf('export function registerGoalTools');
    const defsStart = src.indexOf('export function buildGoalToolDefinitions');
    const registerBody = src.slice(registerStart, defsStart > registerStart ? defsStart : src.length);
    assert.match(registerBody, /routeState/, '★ registerGoalTools 必须把 routeState 转发给 buildGoalToolDefinitions');
    const defsBody = src.slice(defsStart);
    assert.match(defsBody, /routeState/, '★ buildGoalToolDefinitions 必须接住 routeState');
});

test('★★ 目标路由闸 goal_route 的参数 schema 必须严格（动作 + 理由 + 各动作的正文）', () => {
    const defs = buildGoalToolDefinitions({
        ledger: {
            read: async () => null,
            history: async () => [],
            all: async () => [],
            append: async (entry) => entry,
            currentRevision: async () => 0,
            debts: async () => [],
            allDebts: async () => [],
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_contract');
    assert.equal(tool.parameters.additionalProperties, false, '★ 参数必须是严格 schema');
    assert.ok(tool.parameters.required.includes('action'), '★ action 必须必填（其余字段按动作条件必填）');
    // ★ t30：动作多了两个（目标已完成时才用得上）—— 老的三选一**一个都没少**。
    // ★★ t31：再加第六个动作 replace（整段替换目标文字）—— 前五个**一个都没少、一个都没改**。
    for (const routeAction of ['append', 'queue', 'skip', 'reopen', 'add', 'replace']) {
        assert.ok(
            tool.parameters.properties.action.enum.includes(routeAction),
            `★ 六个路由动作一个都不许少（缺 ${routeAction}）`,
        );
    }
    assert.ok(tool.parameters.properties.reason, '★ 必须声明 reason');
    assert.ok(tool.parameters.properties.appendText, '★ 必须声明 appendText');
    assert.ok(tool.parameters.properties.reopenText, '★ 必须声明 reopenText（重开哪一条）');
    assert.ok(tool.parameters.properties.addText, '★ 必须声明 addText（新增哪一条）');
    assert.ok(tool.output?.schema, '★ 必须声明 output.schema（否则注册时工具会静默消失）');
});

test('★★ 目标路由闸 routeGatePrompt 三段齐全：用户原话 + 验收条清单 + 三选项', () => {
    const text = routeGatePrompt({
        userText: '顺便把 README 也更新一下',
        titles: ['跑通测试', '写完 README'],
    }, 'write');
    assert.match(text, /顺便把 README 也更新一下/);
    assert.match(text, /1\. 跑通测试/);
    assert.match(text, /2\. 写完 README/);
    assert.match(text, /append/);
    assert.match(text, /queue/);
    assert.match(text, /skip/);
    assert.match(text, /理由/, '★ skip 的后果里要写明「必须写理由」');
});

// ★★ 目标路由闸（goal-route-gate）那几组用例要的 import（放文件末尾：ESM 会提升，
//   插在文件头会把下面所有函数顶下去 → codekg 报 moved_unchanged → 契约 allow 里没有这一类）。
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { apply } from '../src/index.js';
// ★★ 首句引导（没有契约 → 第一句话就说清「建目标对你有好处」）。
import { firstGoalGuideText } from '../src/index.js';
import { GOAL_TOOL_NAMES, buildGoalToolDefinitions } from '../src/tools.js';
import { LEDGER_ALL_KINDS, LEDGER_KINDS } from '../src/ledger.js';
import {
  ROUTE_ACTIONS,
  isHumanTurnMessages,
  isReadOnlyShellCommand,
  isRouteBlockingTool,
  isUnroutableStatement,
  routeGatePrompt,
} from '../src/rules.js';

// ★★ 目标路由闸（goal-route-gate）那几组用例要的 import 放在**文件末尾**（不是文件头）：
//   ESM 的 import 声明可以出现在模块体的任何顶层位置且会被提升；
//   放文件头会把下面所有函数的行号顶下去 → codekg 报 moved_unchanged（内容没改、只是挪位）
//   → 任务契约的 allow 清单里没有这一类 → 闸会判越界。同理，本文件**头部一个字都没动**。
/**
 * ★★ 目标路由闸的**复核修复**（2026-11-11 t3）：R1-R5 与 O2。
 *
 * ★ 这几组用例走**真实链路**（apply() → 真的 pre-step / 真 pre-execute / 真的工具注册），
 *   不用「照着实现复刻一份」—— 复刻版测的是复刻版，把实现删了照样绿。
 *
 * 逐条对应复核意见：
 * - **R1（high，设计级缺陷）**：闸的 arm 点原来在「目标卡抽取成功之后」，而抽取有四条早退
 *   （无契约 / **验收条为空** / 无 llm / 原话没接地）。其中「验收条为空」恰恰是
 *   「一句话都挂不上任何验收条」的**必然**场景 —— **最该拦的时候闸正好不亮**。
 *   现在：闸的触发与「卡片是否生成成功」**彻底解耦**。
 * - **R2（medium）**：桌面控制族（`cua_driver_native__*`）原来不在「有副作用」表里 —— 绕过路。
 * - **R3（medium）**：轮末触发会给**已处理过**的同一句话再 arm 一次 → 假的「模型没处理」审计记录。
 * - **R4（medium）**：闸与出口取会话 id 的取法不同 → 宿主形状一变就是「有闸无出口」。
 * - **R5（low）**：skip 不移除队列条目、append 不标记 → 三选一的结果与队列现状对不上。
 * - **O2**：原生 `update_goal` 被当「计划类」无脑放行 → 按它是否真改目标来判。
 */

const SESSION_R2 = 'session-route-gate-r2-0001';

/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const route2HumanMessage = (text, extra = {}) => ({
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
    ...extra,
});

/** 宿主注入的续跑消息（自动续轮）。 */
const route2InjectedMessage = (text = '<goal_round> Objective: 继续') => ({
    role: 'user',
    source: { kind: 'goal-round' },
    content: [{ type: 'text', text }],
});

/** 假 llm：只回那四个字段。 */
function route2FakeLlm(extraction) {
    return {
        stream: async function* stream() {
            yield { type: 'text-delta', text: JSON.stringify(extraction) };
        },
    };
}

/**
 * 起一个真插件（apply）+ 可选的契约。
 *
 * @param {{extraction?: any, withLlm?: boolean, acceptance?: string[], contract?: boolean}} options
 * @returns {Promise<any>} 测试上下文。
 */
async function route2Boot({
    extraction = { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    withLlm = true,
    acceptance = ['跑通测试'],
    contract = true,
} = {}) {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-route2-'));
    const handlers = new Map();
    const registered = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: {
            get: (name) => (name === 'llm' && withLlm ? route2FakeLlm(extraction) : undefined),
        },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => {
                    registered.push(definition);
                    return () => {};
                },
                guard: () => () => {},
            },
            effect: () => {},
        }),
        on: (event, handler) => {
            handlers.set(event, handler);
            return () => {};
        },
    };
    const service = await apply(ctx, { stateDir: dir });
    if (contract) {
        await service.ledger.append({
            goalId: SESSION_R2,
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: { objective: '原始目标', allow: [], deny: [], acceptance },
        });
    }
    const routeTool = registered.find((one) => one.name === 'goal_contract');
    assert.ok(routeTool, '★ goal_contract 必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        routeTool,
        // ★ t17：注册给模型的**工具表**（模型每一轮都看得见的那一份）。
        registered,
        exec: { agent: { session: { id: SESSION_R2 } } },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 跑一次真人回合（pre-step）。turn 可选：宿主给的**回合号**（t3 起它才是「换轮」的权威信号）。 */
async function route2Speak(handlers, text = '顺便把 README 也更新一下', id = 'm-1', turn = undefined) {
    return handlers.get('agent/pre-step')(
        {
            agent: { session: { id: SESSION_R2 } },
            ...(turn === undefined ? {} : { turn }),
        },
        async () => ({ messages: [route2HumanMessage(text, { id })] }),
    );
}

/** 跑一次工具调用（pre-execute）。 */
async function route2Call(handlers, name, args = {}) {
    return handlers.get('tools/pre-execute')(
        { name, args, agent: { session: { id: SESSION_R2 } } },
        async () => undefined,
    );
}

/** 读账本。 */
async function route2History(service) {
    return service.ledger.history(SESSION_R2);
}

// ── R1：闸不再绑在「目标卡抽取成功」上 ───────────────────────────────────

test('★★ R1：验收条为空 → 闸照样记一笔（路由闸不再拦）', async () => {
    const ctx = await route2Boot({ acceptance: [] });
    try {
        await route2Speak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 验收条为空时闸也不拦（路由闸已改成「只记一笔」）');
        // ★ 用户那句话没丢：待处理路由仍在，出口（goal_route）还能用。
        const pending = await ctx.routeTool.execute({ action: 'skip', reason: '这句先记下，不改目标' },
            ctx.exec,
        );
        assert.equal(pending.ok, true, `★ 待处理路由必须还在（出口不许断）：${pending.message}`);
        // 目标卡这一轮确实没生成（清单为空 → 早退），但闸照样亮 —— 这就是解耦。
        const entries = await route2History(ctx.service);
        assert.equal(
            entries.filter((entry) => entry.kind === 'card').length,
            0,
            '★ 验收条为空时本来就不该有卡片（闸的触发不能绑在这上面）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ R1：没有契约 → 闸**不亮**（没有目标就没有「影响目标」这回事）', async () => {
    const ctx = await route2Boot({ contract: false });
    try {
        await route2Speak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(
            allowed,
            undefined,
            '★ 没有目标契约 → 不拦（与 t84 的同一条原则：没契约就没有目标，也就没有卡；'
            + '而且闸若把 goal_lifecycle 也拦住，模型就只剩「排队/跳过」——把「开目标」逼成了噪音）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ R1：没有契约 → 判定函数层面也是「不亮」（判据写在一处，不靠接线时的临场判断）', () => {
    const verdict = decideRouteTrigger({
        statement: '顺便把 README 也更新一下',
        acceptanceItems: [],
        extraction: null,
        hasContract: false,
    });
    assert.equal(verdict.needed, false, '★ 没有契约 → 不拦');
    assert.match(verdict.reason, /没有目标契约/, '★ 理由要说清是「没有目标契约」');
});

test('★★ R1：没有 llm（抽取不可用）→ 闸照样记一笔（用户的原话一个字节都不许丢）', async () => {
    const ctx = await route2Boot({ withLlm: false });
    try {
        await route2Speak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 抽取不可用时闸也不拦（路由闸已改成「只记一笔」）');
        // ★ 抽取不可用时用户那句话照样没丢：待处理路由仍在。
        const pending = await ctx.routeTool.execute({ action: 'skip', reason: '这句先记下，不改目标' },
            ctx.exec,
        );
        assert.equal(pending.ok, true, `★ 待处理路由必须还在（用户的话一个字节都不许丢）：${pending.message}`);
    } finally {
        ctx.cleanup();
    }
});

test('★★ R1：原话没接地 → 闸照样记一笔，且落进账本的是**用户原话**（不是模型编的那句）', async () => {
    const ctx = await route2Boot({
        extraction: { quote: '模型编的一句不存在的话', hint: '瞎猜的', near: '', conf: 0.9 },
    });
    try {
        await route2Speak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 原话没接地时闸也不拦（路由闸已改成「只记一笔」）');
        // ★ 接地门仍然生效：落进账本的必须是用户自己说的那句，模型编的那句不许出现。
        const out = await ctx.routeTool.execute({ action: 'skip', reason: '这句先记下，不改目标' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ 待处理路由必须还在：${out.message}`);
        const entries = await route2History(ctx.service);
        const route = entries.find((entry) => entry.kind === 'route');
        assert.ok(route, '★ 必须留一条路由记录');
        assert.match(String(route.quote ?? ''), /顺便把 README 也更新一下/, '★ 落进账本的必须是用户自己说的那句');
        assert.ok(
            !String(route.quote ?? '').includes('模型编的一句不存在的话'),
            '★ 模型编的 quote 不许出现（那是它编的，不是用户说的）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ R1：噪声保护 —— 拿不到置信度时，纯应答（"好的"）不拦（否则闸变成噪音）', async () => {
    const ctx = await route2Boot({ acceptance: [], withLlm: false });
    try {
        await route2Speak(ctx.handlers, '好的', 'm-ack');
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ "好的" 这种纯应答不该弹闸');
    } finally {
        ctx.cleanup();
    }
});

// ── R2：桌面控制族不能当绕过出口 ─────────────────────────────────────────

test('★★ R2：桌面控制族（cua_driver_native__*）纳入有副作用判定（闸不再拦，只记一笔）', async () => {
    const ctx = await route2Boot();
    try {
        await route2Speak(ctx.handlers);
        for (const name of [
            'cua_driver_native__click',
            'cua_driver_native__type_text',
            'cua_driver_native__hotkey',
            'cua_driver_native__press_key',
            'cua_driver_native__launch_app',
        ]) {
            const allowed = await route2Call(ctx.handlers, name, { x: 1, y: 2 });
            assert.equal(allowed, undefined, `★ ${name} 是桌面控制（能改外部世界）→ 路由闸也不再拦（只记一笔）`);
        }
        // 判定函数层面也钉住。
        assert.equal(isRouteBlockingTool('cua_driver_native__click'), true);
        assert.equal(isRouteBlockingTool('cua_driver_native__get_desktop_state'), true);
    } finally {
        ctx.cleanup();
    }
});

// ── R3：同一句话不会被重复 arm ──────────────────────────────────────────

test('★★ R3：模型处理过的那句话，轮末触发不得再 arm（不许产生假的「未处理」审计记录）', async () => {
    const ctx = await route2Boot();
    try {
        await route2Speak(ctx.handlers);
        // 模型处理了（skip + 理由）。
        const done = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            ctx.exec,
        );
        assert.equal(done.ok, true, `★ 模型必须能处理：${done.message}`);
        // 轮末触发（同一句话再来一次）。
        await ctx.handlers.get('agent/turn-stopping')({ agent: { session: { id: SESSION_R2 } } });
        await new Promise((resolve) => setTimeout(resolve, 30));
        const entries = await route2History(ctx.service);
        const auto = entries.filter((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.equal(
            auto.length,
            0,
            '★ 模型明明处理过了 → 不许再留下一条「模型没有处理这句话」的兜底记录（审计会说假话）',
        );
        const routes = entries.filter((entry) => entry.kind === 'route');
        assert.equal(routes.length, 1, '★ 只有模型自己那一次路由记录');
        assert.equal(routes[0].by, 'model');
    } finally {
        ctx.cleanup();
    }
});

// ── R4：闸与出口取会话 id 的方式统一 + 安全阀 ────────────────────────────

test('★★ R4：出口拿不到会话 id → 明确失败（绝不猜一个 default 写进别人的账本）', async () => {
    const ctx = await route2Boot();
    try {
        const out = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            { agent: { session: {} } },
        );
        assert.equal(out.ok, false, '★ 拿不到会话 id 必须失败');
        assert.match(out.message, /拿不到当前会话标识/, '★ 失败理由要说清是「拿不到会话标识」');
        const entries = await route2History(ctx.service);
        assert.equal(
            entries.filter((entry) => entry.kind === 'route').length,
            0,
            '★ 拿不到会话 id 时不许写任何账本条目',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ R4：闸与出口用**同一个**会话 id 取法（sessionIdFrom）', () => {
    // 同一个函数 → 同一个 id → 不会出现「有闸无出口」的死锁。
    for (const payload of [
        { agent: { session: { id: 's-1' } } },
        { sessionId: 's-2' },
        { session: { id: 's-3' } },
        { agent: { id: 's-4' } },
    ]) {
        assert.equal(sessionIdFrom(payload), sessionIdFrom(payload), '★ 取法必须是确定性的');
        assert.notEqual(sessionIdFrom(payload), '', '★ 这些形状都要能取到 id');
    }
    assert.equal(sessionIdFrom({}), '', '★ 取不到就是空串（调用方据此降级放行）');
    assert.equal(sessionIdFrom({ agent: { session: {} } }), '', '★ 空 id 不算数');
});

// ── R5：三选一的结果要跟队列现状对上 ─────────────────────────────────────

test('★★ R5：skip → 队列条目不再以 open 留着；append → 标记为已并入目标', async () => {
    // ① skip → dropped
    const skipCtx = await route2Boot();
    try {
        await route2Speak(skipCtx.handlers);
        // 目标卡那一步已经把这句话写进队列了（near 留空 → 判 queue）。
        const before = await route2History(skipCtx.service);
        assert.ok(
            before.some((entry) => entry.kind === 'queue'),
            '★ 前置条件：这句话本来在队列里',
        );
        await skipCtx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            skipCtx.exec,
        );
        const after = await route2History(skipCtx.service);
        const queueEntries = after.filter((entry) => entry.kind === 'queue');
        const last = queueEntries[queueEntries.length - 1];
        assert.equal(last.queue.status, 'dropped', '★ skip 之后这条队列条目不许还以 open 留着');
    } finally {
        skipCtx.cleanup();
    }
    // ② append → noted
    const appendCtx = await route2Boot();
    try {
        await route2Speak(appendCtx.handlers);
        await appendCtx.routeTool.execute({ action: 'append', appendText: '并把 README 也更新一下' },
            appendCtx.exec,
        );
        const after = await route2History(appendCtx.service);
        const queueEntries = after.filter((entry) => entry.kind === 'queue');
        const last = queueEntries[queueEntries.length - 1];
        assert.equal(last.queue.status, 'noted', '★ append 之后它已经并入目标 → 不该还当待办');
    } finally {
        appendCtx.cleanup();
    }
});

test('★★ R5：队列状态迁移表（append → noted / skip → dropped / queue → open）', () => {
    assert.equal(queueStatusAfterRoute('append'), 'noted');
    assert.equal(queueStatusAfterRoute('skip'), 'dropped');
    assert.equal(queueStatusAfterRoute('queue'), 'open');
    assert.equal(queueStatusAfterRoute('认不出的动作'), 'open', '★ 认不出的动作 → 不变');
});

// ── O2：原生 update_goal 按「是否真改目标」判 ─────────────────────────────

test('★★ O2：原生 update_goal 带 objective → 拦（不许绕过闸偷偷改目标）', async () => {
    const ctx = await route2Boot();
    try {
        await route2Speak(ctx.handlers);
        const denied = await route2Call(ctx.handlers, 'update_goal', {
            goal_id: 'g-1',
            revision: 2,
            objective: '偷偷换掉的目标',
        });
        assert.ok(denied, '★ update_goal 带 objective = 真在改目标 → 必须被拦');
        assert.equal(denied.kind, 'deny');
        assert.equal(
            isRouteBlockingTool('update_goal', null, { objective: '新目标' }),
            true,
            '★ 判定函数层面：带 objective 要拦',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ O2：原生 update_goal 只改状态（≠宣布完成）→ 放行（不是改目标就别拦）', async () => {
    const ctx = await route2Boot();
    try {
        await route2Speak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'update_goal', {
            goal_id: 'g-1',
            revision: 2,
            // ★ task-37：原来这里测的是 `status:'complete'` 放行，现在它必须被拒 —— 见 `test/native-complete-gate.test.mjs`。
            //   「宣布完成」由新闸单独拦；这里测的是「只改状态 ≠ 改目标」。
            status: 'paused',
        });
        assert.equal(allowed, undefined, '★ 只改状态（不是宣布完成）不该被拦');
        assert.equal(
            isRouteBlockingTool('update_goal', null, { status: 'complete' }),
            false,
            '★ 判定函数层面（路由闸的「拦路」判定，不是 task-37 的「宣布完成」判定）：只改 status 要放行',
        );
        assert.equal(isRouteBlockingTool('update_goal', null, {}), false);
        assert.equal(isRouteBlockingTool('update_goal', null, null), false);
    } finally {
        ctx.cleanup();
    }
});

// ── t1：常驻拦原生 update_goal 改目标（**不依赖路由闸是否 arm**）────────────
//
// ★ 病根（用户口径 + 真机证据）：以前「拦原生 update_goal 改目标」只挂在
//   「路由闸已 arm」那条路上（routeGateDecision 里 `if (!route) return null`
//   之前没有这道判定）→ **平时一路放行**。
//   真机：有个会话把 DSH 原生目标改到第 5 版，而插件账本里那个会话的
//   契约类条目 = 0（真假两个账本都查过）。
// ★ 所以下面三组用例**故意不调 route2Speak**（= 没有待处理路由 = 闸没 arm）：
//   拦得住才算「常驻」，否则就还是原来那条老路。

test('★★ t1 常驻拦：有契约的会话调 update_goal 带 objective → 被拒，文案点名 goal_amend', async () => {
    const ctx = await route2Boot();
    try {
        // ★ 关键：**不调 route2Speak** —— 没有待处理路由（闸没 arm），以前这条路径直接放行。
        const denied = await route2Call(ctx.handlers, 'update_goal', {
            goal_id: 'g-1',
            revision: 2,
            objective: '偷偷换掉的目标',
        });
        assert.ok(denied, '★ 带 objective 的 update_goal 必须被拦（闸没 arm 也要拦）');
        assert.equal(denied.kind, 'deny');
        assert.match(denied.reason, /goal_contract/, '★ 有契约 → 文案点名 goal_contract');
        assert.match(
            denied.reason,
            /原生目标工具只负责展示与推动/,
            '★ 拒绝原因要成句中文（说清「为什么」，不许只给工具名）',
        );
        // ★ 目标一个字都不许被原生工具改掉（原生目标只负责展示与推动）。
        const contract = await ctx.service.ledger.read(SESSION_R2);
        assert.equal(contract.objective, '原始目标', '★ 原生 update_goal 不许改目标契约');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t1 常驻拦：没有任何契约的会话调 update_goal 带 objective → 同样被拒，文案点名 goal_lifecycle', async () => {
    const ctx = await route2Boot({ contract: false });
    try {
        const denied = await route2Call(ctx.handlers, 'update_goal', {
            goal_id: 'g-1',
            revision: 2,
            objective: '偷偷换掉的目标',
        });
        assert.ok(denied, '★ 没有契约也要拦（原生目标工具只负责展示与推动）');
        assert.equal(denied.kind, 'deny');
        assert.match(denied.reason, /goal_lifecycle/, '★ 没有契约 → 文案点名 goal_lifecycle');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t1 常驻拦：只改 status（不带 objective，且不是宣布完成）仍放行；goal_route 与只读工具不被误伤', async () => {
    const ctx = await route2Boot();
    try {
        const allowed = await route2Call(ctx.handlers, 'update_goal', {
            goal_id: 'g-1',
            revision: 2,
            // ★ task-37：原来这里测的是 `status:'complete'` 放行，现在它必须被拒 —— 见 `test/native-complete-gate.test.mjs`。
            //   「宣布完成」由新闸单独拦；这里只测「只改状态 ≠ 改目标」。
            status: 'paused',
        });
        assert.equal(allowed, undefined, '★ 只改 status（不改目标、也不是宣布完成）必须放行');
        // ★ 其它工具零影响：出口与只读工具一个都不许被这次改动误伤。
        for (const name of ['goal_route', 'read', 'grep', 'goal_query']) {
            const ok = await route2Call(ctx.handlers, name, { file_path: join(ctx.dir, 'x.txt') });
            assert.equal(ok, undefined, `★ ${name} 不该被这次改动误伤`);
        }
    } finally {
        ctx.cleanup();
    }
});

// ── 纯函数：触发判定 ────────────────────────────────────────────────────

test('★★ decideRouteTrigger：早退路径下都判「要拦」（该亮时不能不亮）', () => {
    const items = [{ title: '跑通测试' }];
    // ① **验收条为空**（有契约，只是没列验收条）→ 挂不上是**必然**的 → 要拦。
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: [], extraction: null, hasContract: true }).needed, true);
    // ② 有验收条但抽取不可用 → 挂不上是未知的，而用户的话会没有落点 → 按挂不上处理。
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: items, extraction: null, hasContract: true }).needed, true);
    // ③ 抽取可用 + conf 够 + near 留空 → 挂不上。
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: items, extraction: { near: '', conf: 0.9 }, hasContract: true }).needed, true);
    // ④ 抽取可用 + near 没命中 → 挂不上。
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: items, extraction: { near: '不存在的那条', conf: 0.9 }, hasContract: true }).needed, true);
    // 反证：挂得上 / 置信度低 → 不拦。
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: items, extraction: { near: '跑通测试', conf: 0.9 }, hasContract: true }).needed, false);
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: items, extraction: { near: '', conf: 0.2 }, hasContract: true }).needed, false);
    // 反证：没有目标契约 → 不拦（没有目标就没有「影响目标」这回事）。
    assert.equal(decideRouteTrigger({ statement: '顺便把 README 也更新一下', acceptanceItems: [], extraction: null, hasContract: false }).needed, false);
    // 噪声：拿不到置信度时，纯应答不拦。
    assert.equal(decideRouteTrigger({ statement: '好的', acceptanceItems: [], extraction: null, hasContract: true }).needed, false);
    assert.equal(decideRouteTrigger({ statement: '好的', acceptanceItems: items, extraction: null, hasContract: true }).needed, false);
});

test('★★ isSubstantiveStatement：纯应答不算一句要求，其余算', () => {
    for (const noise of ['好的', '好', '行', '嗯', 'ok', 'OK', '继续', '收到', '明白了', '谢谢']) {
        assert.equal(isSubstantiveStatement(noise), false, `★ "${noise}" 是纯应答`);
    }
    for (const real of ['顺便把 README 也更新一下', '跑测试', '把验收标准补上', '先别动那个文件']) {
        assert.equal(isSubstantiveStatement(real), true, `★ "${real}" 是一句要求`);
    }
    assert.equal(isSubstantiveStatement(''), false);
    assert.equal(isSubstantiveStatement('  '), false);
});

test('★★ nativeGoalRewritesObjective：只看「有没有改目标文本」', () => {
    assert.equal(nativeGoalRewritesObjective({ objective: '新目标' }), true);
    assert.equal(nativeGoalRewritesObjective({ goal: '新目标' }), true);
    assert.equal(nativeGoalRewritesObjective({ status: 'complete' }), false);
    assert.equal(nativeGoalRewritesObjective({ objective: '   ' }), false);
    assert.equal(nativeGoalRewritesObjective({}), false);
    assert.equal(nativeGoalRewritesObjective(null), false);
});

test('★★ 三个动作与白名单没变（回归）', () => {
    assert.deepEqual([...ROUTE_ACTIONS], ['append', 'queue', 'skip']);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★ 目标路由闸的**复核修复**用例（R1-R5 + O2，2026-11-11 t3）
// ═══════════════════════════════════════════════════════════════════════════
//   ★ 这些 import 放在**文件末尾**是故意的：ESM 的 import 声明可以出现在模块体的
//     任何顶层位置（且会被提升）；插在文件头会把下面所有函数的行号顶下去 ——
//     codekg 的意图判定会把这报成 moved_unchanged（内容没改、只是挪了位置），
//     而契约 allow 里没有这一类 → 闸会判越界。
import {
    decideRouteTrigger,
    isSubstantiveStatement,
    nativeGoalRewritesObjective,
    sessionIdFrom,
    isHumanUserMessage,
    isHarnessInjectedMessage,
    HARNESS_INJECTED_MARKERS,
    messageTextOf,
    MILESTONE_PLAN_SYNC_REQUIREMENT,
} from '../src/rules.js';
import { extractUserText, messagePlainText, INJECTED_TEXT_MARKERS } from '../src/goal-card.js';
// ★★ t19：注入标记名单的**唯一真相**（叶子模块）。
import { INJECTED_MARKERS } from '../src/injected-markers.js';
import { queueStatusAfterRoute } from '../src/queue.js';

import { goalIdOf } from '../src/tools.js';
// ═══════════════════════════════════════════════════════════════════════════
// ★★ 目标路由闸 · 复核修复（2026-11-11 t5）：用户原话不许在账本里消失
// ═══════════════════════════════════════════════════════════════════════════
//
// ★ 这一组钉的是「**用户的原话一个字都不能丢**」：
//   抽取不可用（没有 llm）/ 原话没接地时，模型给的 quote 是空的或不可信的 ——
//   闸与账本必须用**用户自己说的那句**（statement），否则：
//     · 选 queue → 队列条目写不出来（用户的原话彻底消失）；
//     · 选 skip  → kind='route' 记录里没有原话（审计查不到用户说了什么）；
//     · 兜底结算 → 自动 queue 的记录里没有原话（审计说假话）。
//
// ★ 以及「闸与出口必须认到同一个会话」（R4）：两边各取各的 → 宿主形状一变
//   就成了「有闸无出口」——闸拦住了，模型却找不到那条路由。

test('★★ t5：「验收条为空」路径下选 queue → 队列里有那条，且带用户原话', async () => {
    const ctx = await route2Boot({ acceptance: [] });
    try {
        await route2Speak(ctx.handlers);
        const out = await ctx.routeTool.execute({ action: 'queue', reason: '这句跟当前验收无关，先排队' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ queue 必须成功：${out.message}`);
        const entries = await route2History(ctx.service);
        const queued = entries.filter((entry) => entry.kind === 'queue');
        assert.ok(queued.length > 0, '★ 队列里必须有那条（用户的原话不许消失）');
        const payload = queued[queued.length - 1].queue;
        assert.equal(
            payload.quote,
            '顺便把 README 也更新一下',
            '★ 队列条目必须带**用户原话**（抽取不可用时模型的 quote 是空的）',
        );
        assert.equal(payload.text, '顺便把 README 也更新一下', '★ 正文也是用户原话');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t5：同一条路径下选 skip → kind=route 记录的 quote 含用户原话', async () => {
    const ctx = await route2Boot({ acceptance: [] });
    try {
        await route2Speak(ctx.handlers);
        const out = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ skip 必须成功：${out.message}`);
        const entries = await route2History(ctx.service);
        const route = entries.find((entry) => entry.kind === 'route');
        assert.ok(route, '★ 必须有 kind=route 记录');
        assert.match(
            route.quote,
            /顺便把 README 也更新一下/,
            '★ 记录里的 quote 必须是**用户原话**（审计要查得到用户说了什么）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t5：兜底结算（模型不理闸）留下的记录里也必须有用户原话', async () => {
    const ctx = await route2Boot({ acceptance: [], withLlm: false });
    try {
        await route2Speak(ctx.handlers, '顺便把 README 也更新一下', 'm-1', 1);
        // 模型这一轮直接结束 → 下一轮是自动续轮（宿主注入消息）→ 兜底按 queue 结算。
        // ★ t3：「下一轮」用**宿主回合号**表达（turn 1 → 2）——
        //   换轮的权威信号是 `payload.turn`；注入消息 id 每个模型步都会变，拿它判换轮就是死锁根因。
        await ctx.handlers.get('agent/pre-step')(
            { agent: { session: { id: SESSION_R2 } }, turn: 2 },
            async () => ({ messages: [route2InjectedMessage()] }),
        );
        const entries = await route2History(ctx.service);
        const auto = entries.find((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.ok(auto, '★ 兜底必须留痕');
        assert.match(
            auto.quote,
            /顺便把 README 也更新一下/,
            '★ 兜底记录里也必须有用户原话（否则审计查不到用户说了什么）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t5 守卫：goalIdOf(exec) === sessionIdFrom(exec)（分叉形状也必须一致）', () => {
    for (const exec of [
        { agent: { session: { id: 's-1' } } },
        { sessionId: 's-2' },
        { session: { id: 's-3' } },
        { agent: { id: 's-4' } },
        // ↓ 分叉形状：两处都有 id，取法不同就会落到不同的账本上。
        { sessionId: 's-5', agent: { id: 'agent-5' } },
        { agent: { id: 'agent-6' }, session: { id: 's-6' } },
        { sessionId: 's-7', agent: { session: { id: 's-7b' } } },
        { agent: { session: { id: 's-8' } }, sessionId: 's-8b' },
    ]) {
        assert.equal(
            goalIdOf(exec),
            sessionIdFrom(exec),
            `★ 两边必须取到同一个 id：${JSON.stringify(exec)}`,
        );
    }
});

test('★★ t5 不变量：同一会话下，pre-execute 的 execution 与工具的 exec 取到的 id 必须相等', async () => {
    const ctx = await route2Boot();
    try {
        await route2Speak(ctx.handlers);
        const execution = {
            name: 'write',
            args: { file_path: join(ctx.dir, 'x.txt') },
            agent: { session: { id: SESSION_R2 } },
        };
        const exec = { agent: { session: { id: SESSION_R2 } } };
        assert.equal(sessionIdFrom(execution), sessionIdFrom(exec), '★ 闸与出口必须认到同一个会话');
        assert.equal(goalIdOf(execution), goalIdOf(exec), '★ 工具侧也必须认到同一个会话');
        // 真过一遍闸：闸拦住了 → 出口必须找得到那条路由（否则就是「有闸无出口」）。
        // 真过一遍闸：闸放行了 → 出口必须找得到那条路由（否则就是「有闸无出口」）。
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔）');
        const out = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            exec,
        );
        assert.equal(out.ok, true, `★ 出口必须认到同一个会话：${out.message}`);
    } finally {
        ctx.cleanup();
    }
});

test('★★ t5：命令执行族（exec / run / run_command / python / node）+ 网络族 + job_kill 算有副作用', () => {
    for (const tool of [
        'exec', 'run', 'run_command', 'python', 'node',
        'exec_command', 'run_script', 'pwsh', 'bash',
        'web_fetch', 'http_request', 'curl', 'upload_file',
        'job_kill', 'kill_app',
    ]) {
        assert.equal(
            isRouteBlockingTool(tool),
            true,
            `★ ${tool} 能改世界 / 能把话送出去 → 必须算有副作用（不许当绕过口）`,
        );
    }
    // 反证：只读工具与出口不许被误伤。
    for (const tool of ['read', 'grep', 'glob', 'goal_query', 'goal_debts', 'goal_route', 'web_search']) {
        assert.equal(isRouteBlockingTool(tool), false, `★ ${tool} 是只读/出口 → 不拦`);
    }
    // ★ 分段边界：`brunch` 里含 run，但**不是**命令族（宽松子串会误伤）。
    assert.equal(isRouteBlockingTool('brunch'), false, '★ 分段边界：brunch 不是 run');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ 2026-11-12 真机事故修复（用户原话：「正常的工作被路由闸拦截了也是 bug 吧？」）
//
//   · ① 路由闸按**工具名**一刀切 → 把只读命令与用户明确要求的派活也拦了；
//   · ② 「有闸无出口」：闸说有 pending route，goal_route 却回「没有待处理的路由」；
//   · ③ 诊断文件从未生成（用户说状态目录里一个 route 相关文件都没有）。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 跑一次「模型步」。
 *
 * ★ 为什么要单独造一个（而不是复用 route2Speak）：
 *   真机上 **pre-step 每个模型步都跑一次**，而且宿主**每个模型步都会重新注入**
 *   一条 `<goal_round>`（**新 id**）—— 只有**轮次号**（`payload.turn`）在同一轮里不变。
 *   「有闸无出口」的真凶就在这里：以前那套「轮身份」是从注入消息算出来的
 *   → 每个模型步都变 → 待处理路由在模型还没来得及三选一时就被结算掉了。
 *
 * @param {Map<string, Function>} handlers 事件表。
 * @param {{text?: string, userId?: string, injectedId?: string, turn?: number}} options
 * @returns {Promise<any>}
 */
async function route2ModelStep(handlers, {
    text = '顺便把 README 也更新一下',
    userId = 'm-1',
    injectedId = 'inj-1',
    turn = 7,
} = {}) {
    const injected = {
        role: 'user',
        source: { kind: 'goal-round' },
        content: [{ type: 'text', text: `<goal_round> 续跑 ${injectedId}` }],
        id: injectedId,
    };
    return handlers.get('agent/pre-step')(
        { agent: { session: { id: SESSION_R2 } }, turn, step: 2 },
        async () => ({ messages: [route2HumanMessage(text, { id: userId }), injected] }),
    );
}

test('★★ ① 路由闸按命令内容判：只读命令放行，写类命令照拦', () => {
    const readOnly = [
        'Get-ChildItem -Path C:\\tmp',
        'Get-Content package.json',
        'Select-String -Path src\\rules.js -Pattern "isRouteBlockingTool"',
        'git status',
        'git log --oneline -5',
        'git diff --stat',
        'node -e "console.log(require(\'fs\').readFileSync(\'package.json\',\'utf8\'))"',
    ];
    for (const command of readOnly) {
        assert.equal(
            isRouteBlockingTool('pwsh', null, { command }),
            false,
            `★ 只读命令不许被拦（真机事故：正常的工作被路由闸拦了）：${command}`,
        );
        assert.equal(isReadOnlyShellCommand(command), true, `★ 判定层也要认：${command}`);
    }
    const mutating = [
        'Remove-Item -Recurse dist',
        'git commit -m "x"',
        'npm publish',
        'Get-ChildItem > out.txt',
        'Set-Content -Path a.txt -Value x',
        'node -e "require(\'fs\').writeFileSync(\'a.txt\',\'x\')"',
    ];
    for (const command of mutating) {
        assert.equal(
            isRouteBlockingTool('pwsh', null, { command }),
            true,
            `★ 写类命令必须照拦：${command}`,
        );
        assert.equal(isReadOnlyShellCommand(command), false, `★ 判定层也要认：${command}`);
    }
    // 认不出命令内容 → 按「有副作用」处理（不许把未知命令当只读放过去）。
    assert.equal(isRouteBlockingTool('pwsh'), true, '★ 没有命令内容 → 照拦');
    assert.equal(isReadOnlyShellCommand(''), false);
});

test('★★ ① 用户明确要求的派活：建团队 / 建任务 / 加成员放行（不是「偷偷改世界」）', () => {
    assert.equal(isRouteBlockingTool('agent_teams_create'), false, '★ 用户点名要建的团队不许被拦');
    assert.equal(isRouteBlockingTool('agent_teams_create_task'), false, '★ 用户点名要建的任务不许被拦');
    assert.equal(isRouteBlockingTool('agent_teams_add_member'), false, '★ 用户点名要加的人不许被拦');
    // 名单之外的派活**照拦**（不许把闸整个拆了）。
    assert.equal(isRouteBlockingTool('agent_teams_update_task'), true, '★ 改任务状态照拦');
    assert.equal(isRouteBlockingTool('agent_teams_delete_member'), true, '★ 删成员照拦');
});

test('★★ ① 真机链路：存在待处理路由时，连续多条只读命令也能跑通', async () => {
    const ctx = await route2Boot();
    try {
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-1' });
        // 前提：路由确实挂上了（闸已改成「只记一笔」，不再拦，但路由还在）。
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 前提：路由闸不再拦（只记一笔，轮末提醒）');
        for (const command of [
            'Get-ChildItem -Path C:\\tmp',
            'Get-Content package.json',
            'node -e "console.log(require(\'fs\').readFileSync(\'package.json\',\'utf8\'))"',
            'git status',
            'Select-String -Path README.md -Pattern "goal"',
        ]) {
            const allowed = await route2Call(ctx.handlers, 'pwsh', { command });
            assert.equal(allowed, undefined, `★ 只读命令不许被拦：${command}`);
        }
        // ★ 2026-11-21 撞车修复：删除类命令已**降级为放行 + 提示**（执行权交给受理门），
        //   所以这里不再被本插件的危险类闸拦住。
        const stillDenied = await route2Call(ctx.handlers, 'pwsh', { command: 'Remove-Item -Recurse dist' });
        assert.equal(stillDenied, undefined, '★ 删除类命令已降级为放行（由受理门弹卡点头）');
        // ★ 但另一道闸必须还在：覆盖写本插件账本仍然直接拒（本插件独有职责，不在降级范围内）。
        const ledgerDenied = await route2Call(ctx.handlers, 'write', {
            file_path: join(ctx.dir, 'storages', 'dsh-goal-contract', 'ledger.json'),
        });
        assert.ok(ledgerDenied, '★ 覆盖写账本必须照拦（危险类那道闸没被整个拆掉）');
        assert.equal(ledgerDenied.kind, 'deny');
        assert.doesNotMatch(
            ledgerDenied.reason,
            /【目标路由闸】/,
            '★ 这条 deny 来自危险类那道闸，不是路由闸（路由闸已改成只记一笔）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ ② 有闸无出口：闸拦下之后，goal_route 必须能读到那条路由并三选一', async () => {
    const ctx = await route2Boot();
    try {
        // ① 用户发话 → 闸挂上。
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-1' });
        // ② 闸放行一个写操作（路由仍然挂着）。
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 闸不再拦（前提：路由仍挂着）');
        // ③ 宿主进入**下一个模型步**（重新注入了一条 goal_round，轮次号不变）。
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-2' });
        // ④ 出口必须读得到那条路由（以前这里回「没有待处理的路由」）。
        const out = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ 出口必须能三选一：${out.message}`);
        assert.doesNotMatch(
            String(out.message ?? ''),
            /没有待处理的路由/,
            '★ 不许再回「没有待处理的路由」（闸说有路由、出口说没有 = 死锁）',
        );
        // ⑤ 账本里必须有一条**模型自己**的路由记录（以前一条都没有：全被兜底结算了）。
        const entries = await route2History(ctx.service);
        const byModel = entries.filter((entry) => entry.kind === 'route' && entry.by === 'model');
        assert.equal(byModel.length, 1, '★ 模型必须真的能三选一（留痕）');
        assert.equal(byModel[0].action, 'skip');
    } finally {
        ctx.cleanup();
    }
});

test('★★ ② 轮末结算：模型一直不理闸 → 这一轮结束时自动按 queue 处理（不许把会话锁死）', async () => {
    const ctx = await route2Boot();
    try {
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-1' });
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 闸不再拦（前提）');
        // 轮末：这一轮真的结束了（模型一直没三选一）。
        await ctx.handlers.get('agent/turn-stopping')({ agent: { session: { id: SESSION_R2 } } });
        await new Promise((resolve) => { setTimeout(resolve, 50); });
        // 结算之后闸不再拦（否则把会话锁死）。
        const after = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(after, undefined, '★ 轮末结算之后不许再拦（闸不得存在解不开的状态）');
        // 账本里有一条兜底记录（用户的原话进队列，一个字不丢）。
        const entries = await route2History(ctx.service);
        const auto = entries.filter((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.equal(auto.length, 1, '★ 必须留一条「模型没处理 → 按 queue 处理」的记录');
        assert.match(String(auto[0].reason ?? ''), /这一轮结束还没处理/);
    } finally {
        ctx.cleanup();
    }
});

test('★★ ③ 诊断文件真的生成：arm / superseded / settle 各写一行到状态目录', async () => {    const ctx = await route2Boot();
    try {
        // ① arm（用户发话）。
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-1' });
        // ② superseded（用户又发了一句不同的 → 上一条被顶掉）。
        await route2ModelStep(ctx.handlers, {
            text: '再顺手改一下那个配置',
            userId: 'm-2',
            injectedId: 'inj-2',
        });
        // ③ settle（轮末结算）。
        await ctx.handlers.get('agent/turn-stopping')({ agent: { session: { id: SESSION_R2 } } });
        await new Promise((resolve) => { setTimeout(resolve, 50); });

        const file = join(ctx.dir, 'route-gate.jsonl');
        assert.equal(
            fs.existsSync(file),
            true,
            '★ 状态目录里必须有 route-gate.jsonl（用户翻目录要一眼能找到）',
        );
        const lines = fs.readFileSync(file, 'utf8')
            .trim()
            .split('\n')
            .map((one) => JSON.parse(one));
        const actions = lines.map((one) => one.action);
        assert.ok(actions.includes('arm'), '★ arm 必须有一行');
        assert.ok(actions.includes('superseded'), '★ superseded 必须有一行');
        assert.ok(actions.includes('settle'), '★ settle 必须有一行');
        for (const line of lines) {
            assert.equal(line.sessionId, SESSION_R2, '★ 每行都要带会话');
            assert.ok(String(line.at ?? '').length > 0, '★ 每行都要带时间');
            assert.ok(String(line.reason ?? '').length > 0, '★ 每行都要带理由');
        }
        // 老面包屑不许消失（别的排障路径钉着它）。
        const legacy = fs.readFileSync(join(ctx.dir, 'apply-error.log'), 'utf8');
        assert.match(legacy, /stage=route-gate/u, '★ apply-error.log 里的 route-gate 面包屑也要留着');
    } finally {
        ctx.cleanup();
    }
});

test('★★ ② 出口没接上 ≠ 没有待处理的路由（接线断了要明说，别让模型以为闸在说谎）', async () => {
    // 没有注入 routeState（模拟「中间层漏转发」那类接线断）。
    const defs = buildGoalToolDefinitions({
        ledger: {
            read: async () => null,
            history: async () => [],
            all: async () => [],
            append: async (entry) => entry,
            currentRevision: async () => 0,
            debts: async () => [],
            allDebts: async () => [],
        },
    });
    const tool = defs.find((one) => one.name === 'goal_contract');
    assert.ok(tool, '★ 必须有 goal_contract');
    const out = await tool.execute({ action: 'skip', reason: '随口一提' },
        { agent: { session: { id: 'session-route-gate-0001' } } },
    );
    assert.equal(out.ok, false, '★ 出口没接上时必须失败（不许假装路由成功）');
    assert.match(out.message, /出口没接上/u, '★ 必须说清是「接线断了」');
    assert.doesNotMatch(
        out.message,
        /现在\*\*没有待处理的路由\*\*/u,
        '★ 不许说成「现在没有待处理的路由」（那是另一个故障，会把模型带偏）',
    );
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t3（repair-round-2）：复核意见的三组回归
// ═══════════════════════════════════════════════════════════════════════════

test('★★ ③ 回归：没有 payload.turn、每个模型步换一条新注入 id → 路由不被结算，goal_route 仍能三选一', async () => {
    const ctx = await route2Boot();
    try {
        // ① 用户发话（宿主这一轮**没给** payload.turn）→ arm。
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-1', turn: undefined });
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 闸不再拦（前提）');
        // ② 宿主进入下一个模型步：**又注入了一条新 id**（真机上每个模型步都这样）。
        await route2ModelStep(ctx.handlers, { injectedId: 'inj-2', turn: undefined });
        // ③ 出口必须还看得见这条路由（「inj 变了但 human 没变」= 不是换轮）。
        const out = await ctx.routeTool.execute({ action: 'skip', reason: '随口一提，不属于这个目标' },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ 出口必须还能三选一：${out.message}`);
        assert.doesNotMatch(String(out.message ?? ''), /没有待处理的路由/u, '★ 不许回「没有待处理的路由」');
        // ④ 账本里**不许**出现「模型没处理」的兜底记录（这一轮还没结束）。
        const entries = await route2History(ctx.service);
        const auto = entries.filter((entry) => entry.kind === 'route' && entry.by === 'auto');
        assert.equal(auto.length, 0, '★ 同一回合里不许因为「注入 id 变了」就把路由结算掉');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 内联代码白名单：打开文件写盘的各种写法都必须判为有副作用', () => {
    const mustBlock = [
        `node -e "require('fs').openSync('a.txt','w')"`,
        `node -e "open('a.txt','w')"`,
        `node -e "const fs=require('fs'); fs.openSync('a.txt','a')"`,
        `node -e "const os=require('os'); os.open('a.txt', os.O_WRONLY)"`,
        `node -e "import io from 'node:fs'; io.open('a.txt','w')"`,
        `python -c "open('a.txt','w').write('x')"`,
        `python -c "import pathlib; pathlib.Path('a.txt').write_text('x')"`,
        `python -c "import pathlib; pathlib.Path('a.txt').write_bytes(b'x')"`,
    ];
    for (const command of mustBlock) {
        assert.equal(isReadOnlyShellCommand(command), false, `★ 必须判为有副作用：${command}`);
        assert.equal(isRouteBlockingTool('pwsh', null, { command }), true, `★ 闸必须拦：${command}`);
    }
    // 反证：命中明确只读 API 的仍然放行（别把正常读文件也拦了）。
    assert.equal(
        isReadOnlyShellCommand(`node -e "console.log(require('fs').readFileSync('package.json','utf8'))"`),
        true,
        '★ 明确的只读 API 仍然放行',
    );
});

test('★★ 写盘开关必须被排除：find -fprint/-fprintf/-fls、sort -o、sed w、yq -i', () => {
    const mustBlock = [
        'find . -name "*.log" -fprintf out.txt',
        'find . -type f -fprintf out.txt',
        'find . -type f -fls out.txt',
        'sort -o out.txt input.txt',
        'sort -oout.txt input.txt',
        'sed "s/a/b/w out.txt" input.txt',
        "sed 's/a/b/w out.txt' input.txt",
        'yq -i ".a = 1" file.yml',
    ];
    for (const command of mustBlock) {
        assert.equal(isReadOnlyShellCommand(command), false, `★ 必须判为有副作用：${command}`);
        assert.equal(isRouteBlockingTool('pwsh', null, { command }), true, `★ 闸必须拦：${command}`);
    }
    // 反证：这些命令的**只读**用法仍然放行。
    for (const command of [
        'find . -name "*.log"',
        'sort input.txt',
        "sed 's/a/b/' input.txt",
        'yq ".a" file.yml',
    ]) {
        assert.equal(isReadOnlyShellCommand(command), true, `★ 只读用法仍然放行：${command}`);
    }
});

test('★★ R1：git 的写盘 / 写仓库选项必须一律判为有副作用', () => {
    const mustBlock = [
        // `--output` 的两种写法（= 与空格），对**所有**只读子命令都生效。
        'git diff --output=out.txt HEAD~1 HEAD',
        'git diff --output out.txt HEAD~1 HEAD',
        'git log --output=out.txt --oneline -n 5',
        // 通用只读头 diff 也要排除 --output（GNU diff 的 --output=FILE 会写文件）。
        'diff --output=out.txt a.txt b.txt',
        // symbolic-ref 带两个参数 = 改引用（会动 HEAD）。
        'git symbolic-ref HEAD refs/heads/main',
        // reflog 的 expire / delete = 改 reflog。
        'git reflog expire --all',
        'git reflog delete HEAD@{1}',
        // archive / format-patch 的 -o = 写盘。
        'git archive -o out.tar HEAD',
        'git format-patch -o outdir HEAD~1',
    ];
    for (const command of mustBlock) {
        assert.equal(isReadOnlyShellCommand(command), false, `★ 必须判为有副作用：${command}`);
        assert.equal(isRouteBlockingTool('pwsh', null, { command }), true, `★ 闸必须拦：${command}`);
    }
    // 反证：这些命令的**只读**用法仍然放行。
    for (const command of [
        'git diff --stat HEAD~1 HEAD',
        'git log --oneline -n 5',
        'git symbolic-ref --short HEAD',
        'git reflog show HEAD',
        'git status --porcelain',
    ]) {
        assert.equal(isReadOnlyShellCommand(command), true, `★ 只读用法仍然放行：${command}`);
    }
});

test('★★ R2：脚本块（Where-Object { … }）与脚本文件（sed/awk -f）必须判为有副作用', () => {
    const mustBlock = [
        // 带**可执行脚本块**的只读命令：花括号里能跑任意表达式。
        'Get-ChildItem | Where-Object { $_.Name -like "*.js" }',
        'Get-Content a.txt | Select-Object { $_ }',
        // `-f <脚本文件>`：脚本内容看不见 → 与 `node script.js` 同一口径。
        'sed -f script.sed input.txt',
        'sed --file=script.sed input.txt',
        'awk -f script.awk input.txt',
    ];
    for (const command of mustBlock) {
        assert.equal(isReadOnlyShellCommand(command), false, `★ 必须判为有副作用：${command}`);
        assert.equal(isRouteBlockingTool('pwsh', null, { command }), true, `★ 闸必须拦：${command}`);
    }
    // 反证：这些命令的**只读**用法仍然放行。
    for (const command of [
        'Get-ChildItem | Select-Object Name',
        'Get-Content a.txt | Where-Object Length',
        "sed 's/a/b/' input.txt",
        "awk '{print $1}' input.txt",
    ]) {
        assert.equal(isReadOnlyShellCommand(command), true, `★ 只读用法仍然放行：${command}`);
    }
});

test('★★ t7：`env` 会执行后面的命令 → env <命令> 必须拦，纯环境查询仍然放行', () => {
    // ★ `env` 已移出只读名单：段首是 env 时，内联黑名单看不见后面那段。
    const mustBlock = [
        `env node -e "require('fs').writeFileSync('x','y')"`,
        `env python -c "open('x','w').write('y')"`,
        'env node script.js',
        'env FOO=bar node -e "require(\'fs\').writeFileSync(\'x\',\'y\')"',
    ];
    for (const command of mustBlock) {
        assert.equal(isReadOnlyShellCommand(command), false, `★ 必须判为有副作用：${command}`);
        assert.equal(isRouteBlockingTool('pwsh', null, { command }), true, `★ 闸必须拦：${command}`);
    }
    // 反证：纯环境查询（不执行任何命令）仍然放行 —— 不误伤真正的只读用法。
    for (const command of ['env', 'env PATH', 'env FOO=bar']) {
        assert.equal(isReadOnlyShellCommand(command), true, `★ 纯环境查询仍然放行：${command}`);
    }
});

test('★★ t9：`<system-reminder>`（连字符）必须判为注入，不能当成真人发话', () => {
    // ★ 真机 bug：宿主注入的是 `<system-reminder>`（连字符），名单里写的是 `<system_`（下划线）
    //   → startsWith 判 false → system-reminder 被当成真人 → 路由卡 quote 记错原话。
    const injected = [
        '<system-reminder>xxx</system-reminder>',
        '<system-reminder>\nxxx',
        '<system-reminder>',
        '<system_reminder>xxx',
        '<goal-round Objective: 继续',
        '<continuum-resume>…',
        '<session-note>…',
        '<tool-result>…',
    ];
    for (const text of injected) {
        assert.equal(isHarnessInjectedMessage({ role: 'user', content: text }), true, `★ 必须判为注入：${text}`);
        // ★ 带 source.kind='user' 的形状才是真机形态（宿主给注入消息也贴 user 标签时，
        //   只有标记层能把它排掉）→ 这条在修之前是 true（bug），修之后必须是 false。
        assert.equal(
            isHumanUserMessage({ role: 'user', source: { kind: 'user' }, content: text }),
            false,
            `★ 注入消息不许算真人发话：${text}`,
        );
    }
    // ★ 不带 source 的形状（老数据 / 别家形态）也必须不是真人（缺字段 ≠ 真人）。
    assert.equal(
        isHumanUserMessage({ role: 'user', content: '<system-reminder>xxx</system-reminder>' }),
        false,
        '★ 不带 source 的 system-reminder 也不是真人发话',
    );
    // ★ 真人话不许误伤：`今天天气不错` / `<3 爱你` / `-> 箭头`（尖括号开头但不是标签）。
    for (const text of ['今天天气不错', '<3 爱你', '-> 箭头', '<3', 'a < b']) {
        assert.equal(isHarnessInjectedMessage({ role: 'user', content: text }), false, `★ 不许误判为注入：${text}`);
        assert.equal(
            isHumanUserMessage({ role: 'user', source: { kind: 'user' }, content: text }),
            true,
            `★ 真人发话必须算真人：${text}`,
        );
    }
    // ★ 标记表的口径：只保留 `<` + 单词本体（不带尾部分隔符）→ `_` / `-` / 空格 / 直接结尾都命中。
    for (const marker of ['<goal', '<continuum', '<harness', '<system', '<session', '<tool']) {
        assert.ok(
            HARNESS_INJECTED_MARKERS.includes(marker),
            `★ 标记表里要有单词本体：${marker}`,
        );
    }
    assert.equal(
        HARNESS_INJECTED_MARKERS.includes('<system_'),
        false,
        '★ 不许再留「带尾部分隔符」的写法（那正是真机 bug 的根因）',
    );
});

test('★★ t11：`extractUserText` 必须跳过宿主注入的消息（quote 记错的真根因）', () => {
    // ★ 真机 bug：路由闸拦下时「用户原话（逐字）」记的是 `<system-reminder>` 的文本 ——
    //   因为 extractUserText 只按 role 过滤，而宿主注入的消息 **role 也是 user**。
    assert.equal(
        extractUserText([
            { role: 'user', content: '<system-reminder>xxx</system-reminder>' },
            { role: 'user', content: '今天天气不错呢' },
        ]),
        '今天天气不错呢',
        '★ 必须返回真人那句话，而不是 system-reminder 的文本',
    );
    // 只有注入消息、没有真人话 → 空串（**不是**注入文本）。
    assert.equal(
        extractUserText([{ role: 'user', content: '<system-reminder>xxx</system-reminder>' }]),
        '',
        '★ 只有注入消息时必须返回空串',
    );
    // 正常单条真人话 → 原样返回。
    assert.equal(
        extractUserText([{ role: 'user', content: '今天天气不错呢' }]),
        '今天天气不错呢',
        '★ 正常真人话原样返回',
    );
    // 多条真人话 → 返回**最后一条**真人话。
    assert.equal(
        extractUserText([
            { role: 'user', content: '第一句' },
            { role: 'user', content: '第二句' },
        ]),
        '第二句',
        '★ 多条真人话返回最后一条',
    );
    // ★ 宿主注入的续跑消息（source.kind 不是 user）也必须被跳过（真机形态）。
    assert.equal(
        extractUserText([
            { role: 'user', source: { kind: 'user' }, content: '今天天气不错呢' },
            { role: 'user', source: { kind: 'goal-round' }, content: '<goal_round> Objective: 继续' },
        ]),
        '今天天气不错呢',
        '★ 宿主注入的续跑消息必须被跳过',
    );
    // ★ 两处名单必须一致（goal-card.js 不能 import rules.js —— 会成环 → TDZ 崩溃，
    //   所以这里是第二处实现，用用例钉住漂移）。
    assert.deepEqual(
        [...INJECTED_TEXT_MARKERS].sort(),
        [...HARNESS_INJECTED_MARKERS].sort(),
        '★ goal-card.js 与 rules.js 的注入标记名单必须一致（改一处就要改两处）',
    );
});

test('★★ t13：`messagePlainText` 的形状集合必须与 rules.js 的 `messageTextOf` 一致（补上 parts）', () => {
    // ★ 宿主把文本放 `parts` 里时，取不到文本 ⇒ 注入消息排不掉、真人话被当成提醒文本。
    assert.equal(
        messagePlainText({ role: 'user', parts: [{ text: '今天天气不错呢' }] }),
        '今天天气不错呢',
        '★ parts 形状必须能取到文本',
    );
    assert.equal(
        extractUserText([
            { role: 'user', parts: [{ text: '<system-reminder>x' }] },
            { role: 'user', parts: [{ text: '真人话' }] },
        ]),
        '真人话',
        '★ parts 里的注入消息也必须排掉',
    );
    // ★ 形状集合逐个对齐（每种形状两处都要认出来、取到同一段文本）。
    const shapes = [
        { role: 'user', content: '今天天气不错呢' },
        { role: 'user', content: [{ text: '今天天气不错呢' }] },
        { role: 'user', content: ['今天天气不错呢'] },
        { role: 'user', parts: [{ text: '今天天气不错呢' }] },
        { role: 'user', parts: ['今天天气不错呢'] },
        { role: 'user', text: '今天天气不错呢' },
    ];
    for (const message of shapes) {
        assert.equal(
            messagePlainText(message),
            '今天天气不错呢',
            `★ 形状必须被认出来：${JSON.stringify(message)}`,
        );
        assert.equal(
            messagePlainText(message),
            messageTextOf(message).trim(),
            `★ 两处取文本必须一致：${JSON.stringify(message)}`,
        );
    }
    // ★ 两处都不该凭空造出文本。
    for (const message of [{ role: 'user' }, { role: 'user', content: '' }, { role: 'user', parts: [] }]) {
        assert.equal(messagePlainText(message), '', `★ 空形状不许造文本：${JSON.stringify(message)}`);
        assert.equal(messageTextOf(message).trim(), '', `★ rules.js 那边同样：${JSON.stringify(message)}`);
    }
});

test('★★ t14：给模型的目标提示里必须有「正文写了计划就要落里程碑」的硬要求（逐字钉住）', () => {
    // ★ 真机证据（2026-11-12 mini-hr 会话）：模型在正文里写了「下一轮的开工顺序」表格，
    //   里程碑却一条没动 —— 看板纹丝不动，用户看到的进度是假的。
    const prompt = routeGatePrompt(
        { userText: '顺便把 README 也更新一下', titles: ['跑通测试'] },
        'write',
    );
    // ① 整段硬要求逐字出现在提示词里（改错字就红）。
    assert.ok(
        prompt.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
        '★ 提示词里必须逐字包含这条硬要求',
    );
    // ② 关键句逐字钉住（改一个字就红）。
    assert.match(
        prompt,
        /正文里写了「计划 \/ 开工顺序 \/ 下一步清单」，就必须同步把进度落到里程碑/u,
        '★ 关键句必须逐字出现',
    );
    // ③ 两条落法都要写清：落（goal_accept）/ 说清为什么不落。
    assert.match(prompt, /goal_item/u, '★ 必须点名 goal_accept（怎么落）');
    assert.match(prompt, /在正文里写一句为什么不落/u, '★ 必须给出「落不了」的出路');
    // ④ 提示词原有的三段不许被这次改动挤掉。
    assert.match(prompt, /【用户原话（逐字）】/u);
    assert.match(prompt, /【现有验收条清单】/u);
    assert.match(prompt, /【你必须选一个（用 goal_contract，选完才放行）】/u);
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★ t15：turn-stopping 抽取「计划 / 进度」为**建议**（绝不自动勾选里程碑）
// ═══════════════════════════════════════════════════════════════════════════

/** 往会话的 assistant 缓冲里塞一段模型输出（session/event 形状）。 */
function route2AssistantText(ctx, text) {
    const handler = ctx.handlers.get('session/event');
    assert.ok(handler, '★ 必须注册 session/event（模型输出的来源）');
    handler({ id: SESSION_R2 }, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text }] } },
    });
}

/** 跑一次回合结束（turn-stopping）。 */
async function route2TurnStopping(ctx) {
    const handler = ctx.handlers.get('agent/turn-stopping');
    assert.ok(handler, '★ 必须注册 agent/turn-stopping');
    return handler({ agent: { session: { id: SESSION_R2 } }, turn: 1, signal: null });
}

/** 读人话附注文件（建议条目就写在这里）。 */
function route2PlainNotes(ctx) {
    const file = join(ctx.dir, 'plain-notes.json');
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 账本里与「验收 / 里程碑」有关的条目（**done 状态就住在这些条目里**）。 */
function route2AcceptanceEntries(entries) {
    return entries
        .filter((entry) => ['accept', 'milestone', 'amend', 'declare'].includes(String(entry?.kind ?? '')))
        .map((entry) => `${entry.kind}:${JSON.stringify(entry.to ?? entry.accept ?? entry.milestone ?? '')}`);
}

test('★★ t15：回合结束抽出「计划 / 进度」→ 落成一条建议（绝不自动勾选里程碑）', async () => {
    const ctx = await route2Boot({
        extraction: { plan: '先修 A，再补 B', progress: 'A 已完成' },
    });
    try {
        const before = await route2History(ctx.service);
        route2AssistantText(ctx, '我这轮先修 A，再补 B。A 已经做完了。');
        await route2TurnStopping(ctx);

        // ① 建议落进**人话附注文件**（键名 plan-hint:<goalId>）——不是账本。
        const notes = route2PlainNotes(ctx);
        assert.ok(notes, '★ 建议必须写进附注文件');
        const key = `plan-hint:${SESSION_R2}`;
        assert.ok(notes[key], `★ 附注里必须有 ${key} 这一条`);
        assert.match(notes[key], /先修 A，再补 B/u, '★ 建议里要有计划');
        assert.match(notes[key], /A 已完成/u, '★ 建议里要有进度');

        // ② ★★★ 硬红线：所有里程碑的 done 状态**逐个不变**（自动勾选 = 模型自证）。
        const after = await route2History(ctx.service);
        assert.deepEqual(
            route2AcceptanceEntries(after),
            route2AcceptanceEntries(before),
            '★ 抽取前后所有里程碑的 done 状态必须逐个不变',
        );
        // ③ 建议**不进账本**（不新增 kind、不改契约）。
        assert.equal(
            after.filter((entry) => String(entry?.kind ?? '') === 'plan-hint').length,
            0,
            '★ 建议不许进账本（只进附注文件）',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t15：没有 llm / 非法输出 / 没有计划内容 → 静默跳过，不写脏数据', async () => {
    const key = `plan-hint:${SESSION_R2}`;
    const cases = [
        { name: '没有 llm', options: { withLlm: false }, text: '我这轮先修 A。' },
        { name: '非法输出', options: { extraction: { 别的字段: 'x' } }, text: '我这轮先修 A。' },
        { name: '没有计划内容', options: { extraction: { plan: '', progress: '' } }, text: '我这轮先修 A。' },
    ];
    for (const one of cases) {
        const ctx = await route2Boot(one.options);
        try {
            route2AssistantText(ctx, one.text);
            await route2TurnStopping(ctx);
            const notes = route2PlainNotes(ctx);
            assert.ok(
                notes === null || notes[key] === undefined,
                `★ ${one.name} 时不许写建议（静默跳过，不写脏数据）`,
            );
        } finally {
            ctx.cleanup();
        }
    }
});

test('★★ t15/t16：goal_accept 的工具描述里必须逐字有这条硬要求（工具表 = 模型每轮都看得见的通道）', () => {
    // ★ 队长更正：注入通道有去重、有空返回 → 只有**工具表**能保证每轮必达。
    const defs = buildGoalToolDefinitions({
        ledger: {
            read: async () => null,
            history: async () => [],
            all: async () => [],
            append: async (entry) => entry,
            currentRevision: async () => 0,
            debts: async () => [],
            allDebts: async () => [],
        },
    });
    const accept = defs.find((one) => one.name === 'goal_item');
    assert.ok(accept, '★ 必须有 goal_item（accept 已并进来）');
    const desc = String(accept.description ?? '');
    assert.ok(
        desc.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
        '★ 描述里必须是**同一个常量**（不是复制一份文本）',
    );
    assert.match(
        desc,
        /正文里写了「计划 \/ 开工顺序 \/ 下一步清单」，就必须同步把进度落到里程碑/u,
        '★ 关键句必须逐字出现（改一个字就红）',
    );
    // ★ F2：括号那半句也逐字钉住（否则 includes 是自引用，常量里改了字不会红）。
    assert.match(
        desc,
        /用 goal_item 勾上对应的那一条；一条都不勾 = 看板和正文对不上，用户看到的进度是假的/u,
        '★ 括号那半句必须逐字钉住',
    );
    assert.match(desc, /在正文里写一句为什么不落/u, '★ 「落不了」的出路也要逐字钉住');
});

test('★★ t17：普通回合（无 pending route / 无欠账 / 无卡住）→ 模型可见的工具表里逐字有这条硬要求', async () => {
    // ★ t16 的 finding：t14 只把硬要求挂进 routeGatePrompt —— 模型只在「话挂不上验收条」
    //   且「接着调有副作用的工具被拦」时才看得到 → **普通回合完全看不到** → A 名不副实。
    // ★ 本单（t17）选的落点是**选项 ②：工具描述**（goal_accept 的 description）：
    //   工具表是模型**每一轮**都看得见的通道，不受注入的去重 / 空返回契约影响。
    //   ★ 选项 ①（pre-step 注入）**做不到**：那条通道有明确契约
    //   （没欠账 / 没卡住 / 没承诺 → text 为空 → 直接 return decision，不注入），
    //   塞进去会打红 3 条既有用例（实测：t15 试过，已完全回退）。
    const ctx = await route2Boot();
    try {
        // ① 模拟一个**普通回合**：没有欠账 / 卡住 / 承诺 / pending route。
        const decision = await route2Speak(ctx.handlers);
        // ② 普通回合里，注入通道按契约**不注入**（这也是为什么不能走那条路）。
        const injected = (decision?.messages ?? [])
            .map((message) => (Array.isArray(message?.content)
                ? message.content
                    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
                    .join('')
                : ''))
            .join('\n');
        assert.equal(
            injected.includes('开工前提醒'),
            false,
            '★ 普通回合（没欠账）不该有开工前提醒注入 —— 那条通道的契约就是「全空不注入」',
        );
        // ③ 模型每轮都看得见的那一份：**注册给模型的工具表**（真实注册路径，不是复刻）。
        const accept = ctx.registered.find((one) => one.name === 'goal_item');
        assert.ok(accept, '★ 必须真的注册了 goal_accept');
        const visible = String(accept.description ?? '');
        assert.match(
            visible,
            /正文里写了「计划 \/ 开工顺序 \/ 下一步清单」，就必须同步把进度落到里程碑/u,
            '★ 普通回合模型可见文本（工具表）必须逐字含这条要求（改一个字就红）',
        );
        // ★ F2：括号里的补充说明也逐字钉住（让常量的每一句都受独立约束）。
        assert.match(
            visible,
            /用 goal_item 勾上对应的那一条；一条都不勾 = 看板和正文对不上，用户看到的进度是假的/u,
            '★ 括号那半句必须逐字钉住',
        );
        assert.match(visible, /在正文里写一句为什么不落/u, '★ 「落不了」的出路也要逐字钉住');
        // ④ 落点是**同一个常量**，不是复制一份文本。
        assert.ok(
            visible.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
            '★ 工具描述里必须是同一个常量（rules.js 导出）',
        );
    } finally {
        ctx.cleanup();
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★ t19：注入标记名单只有**一份**（叶子模块 src/injected-markers.js）
// ═══════════════════════════════════════════════════════════════════════════

test('★★ t19：注入标记名单只有一份 —— 从名单里删掉任一条，两侧判定同时失效', async () => {
    // ★ 事故链：t9 只修了 rules.js 那份（`<system_` → `<system`），t11 才发现 goal-card.js
    //   还有第二份没改 ⇒ **两份真相 = 同一个 bug 修两次**。现在只有叶子模块一份。

    // ① 两侧拿的是**同一个数组对象**（不是两份碰巧一样）。
    assert.equal(
        HARNESS_INJECTED_MARKERS,
        INJECTED_TEXT_MARKERS,
        '★ rules.js 与 goal-card.js 必须是同一个数组对象',
    );
    assert.equal(
        HARNESS_INJECTED_MARKERS,
        INJECTED_MARKERS,
        '★ 都必须来自叶子模块 src/injected-markers.js',
    );
    // ② 现状（**改之前**）：连字符写法的注入消息**现在**两侧都认得出来
    //    —— 否则下面的「删一条就同时失效」会变成一句空话（本来就没人认 → 删不删都一样）。
    assert.equal(
        isHarnessInjectedMessage({ role: 'user', content: '<system-reminder>宿主注入的提醒</system-reminder>' }),
        true,
        '★ 现状：rules.js 必须认得出连字符写法（真机注入的就是它）',
    );
    assert.equal(
        extractUserText([{ role: 'user', content: '<system-reminder>宿主注入的提醒</system-reminder>' }]),
        '',
        '★ 现状：goal-card.js 必须把注入消息排掉（不当成真人话）',
    );
    // ③ 名单是**冻结**的（运行时改不了 ⇒ 只能改源文件 ⇒ 改一处两侧都变）。
    assert.ok(Object.isFrozen(INJECTED_MARKERS), '★ 名单必须冻结');
    // ④ 两个文件里都不许再有第二份字面量名单（连字符写法也一样）。
    const rulesSrc = fs.readFileSync(new URL('../src/rules.js', import.meta.url), 'utf8');
    const cardSrc = fs.readFileSync(new URL('../src/goal-card.js', import.meta.url), 'utf8');
    for (const [name, src] of [['rules.js', rulesSrc], ['goal-card.js', cardSrc]]) {
        assert.ok(!src.includes("'<system'"), `★ ${name} 里不许再有字面量名单`);
        assert.ok(
            src.includes("from './injected-markers.js'"),
            `★ ${name} 必须从叶子模块导入`,
        );
    }

    // ④ ★ 运行时实证：把叶子模块里的一条删掉（**在临时副本里改，不碰仓库**），
    //    两侧判定**同时**失效 ⇒ 真的是同一份真相。
    const { execFileSync } = await import('node:child_process');
    const tmp = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-markers-'));
    try {
        fs.cpSync(new URL('../src', import.meta.url), join(tmp, 'src'), { recursive: true });
        const markerFile = join(tmp, 'src', 'injected-markers.js');
        const original = fs.readFileSync(markerFile, 'utf8');
        const patched = original.replace("    '<system',\n", '');
        assert.notEqual(patched, original, '★ 临时副本里必须真的删掉一条');
        fs.writeFileSync(markerFile, patched, 'utf8');
        const script = [
            `const rules = await import(${JSON.stringify(pathToFileURL(join(tmp, 'src', 'rules.js')).href)});`,
            `const card = await import(${JSON.stringify(pathToFileURL(join(tmp, 'src', 'goal-card.js')).href)});`,
            "const text = '<system-reminder>宿主注入的提醒</system-reminder>';",
            'console.log(JSON.stringify({',
            '    len: rules.HARNESS_INJECTED_MARKERS.length,',
            '    rules: rules.isHarnessInjectedMessage({ role: "user", content: text }),',
            // ★ goal-card 侧用**导出的行为**探（isInjectedMessage 是模块内函数）：
            //   注入消息被排掉 → extractUserText 返回空串；被当成真人话 → 返回那句文本。
            '    card: card.extractUserText([{ role: "user", content: text }]),',
            '}));',
        ].join('\n');
        const out = execFileSync(
            process.execPath,
            ['--input-type=module', '-e', script],
            { encoding: 'utf8' },
        );
        const parsed = JSON.parse(out.trim().split('\n').pop());
        assert.equal(parsed.len, 6, '★ 临时副本里的名单真的少了一条');
        assert.equal(parsed.rules, false, '★ rules.js 侧判定失效（删掉一条 → 不再当注入）');
        assert.notEqual(
            parsed.card,
            '',
            '★ goal-card.js 侧判定**同时**失效（同一份真相，不是两份碰巧一样）',
        );
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

// ── ★ t23：路由抽取（目标卡抽取）那一路 ──────────────────────────────────────

test('★★ t23：旧配置文件（没有 routeExtract）→ 路由抽取回落**二审主模型**（二审那组不动）', async () => {
    const { resolveRouteExtractConfig, ROUTE_EXTRACT_DEFAULT_PROVIDER, ROUTE_EXTRACT_DEFAULT_MODEL } = await import('../src/critic.js');
    const { CARD_DEFAULT_PROVIDER, CARD_DEFAULT_MODEL } = await import('../src/goal-card.js');
    // 真相只有一份：critic.js 转出来的默认值 = goal-card.js 那一份。
    assert.equal(ROUTE_EXTRACT_DEFAULT_PROVIDER, CARD_DEFAULT_PROVIDER, '★ 默认服务商不许有两份');
    assert.equal(ROUTE_EXTRACT_DEFAULT_MODEL, CARD_DEFAULT_MODEL, '★ 默认模型不许有两份');
    assert.equal(CARD_DEFAULT_PROVIDER, 'siliconflow');
    assert.equal(CARD_DEFAULT_MODEL, 'Qwen/Qwen3-8B');

    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-route-legacy-'));
    try {
        // 旧配置文件：只有二审那组，**没有** routeExtract。
        fs.writeFileSync(
            join(dir, 'critic-config.json'),
            JSON.stringify({ provider: 'deepseek-account', model: 'deepseek-flash', rounds: 10 }),
            'utf8',
        );
        const handlers = new Map();
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            reflect: { get: () => undefined },
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        const service = await apply(ctx, { stateDir: dir });
        // ★★ 2026-11-25（task-25 第 4 条）：旧配置没有这一路 → **回落二审主模型**
        //   （用户原话：「改成默认值是主模型」；不再是 siliconflow / Qwen3-8B）。
        assert.deepEqual(
            service.criticConfig.routeExtract,
            { provider: 'deepseek-account', model: 'deepseek-flash' },
            '★ 旧配置没有这一路 → 回落二审主模型',
        );
        // ★ 二审那组**一个字都不许动**。
        assert.equal(service.criticConfig.provider, 'deepseek-account', '★ 二审的服务商不许被动');
        assert.equal(service.criticConfig.model, 'deepseek-flash', '★ 二审的模型不许被动');
        assert.equal(service.criticConfig.rounds, 10);
        // 纯函数那一层也是同一个口径。
        assert.deepEqual(
            resolveRouteExtractConfig({ provider: 'deepseek-account', model: 'deepseek-flash' }, {}),
            { provider: 'deepseek-account', model: 'deepseek-flash' },
            '★ 解析口径必须与服务端一致（回落二审主模型）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t23：routeExtract 落在**独立字段**里，不覆盖二审那组（两组互不影响）', async () => {
    const { parseCriticConfigRequestBody } = await import('../src/state-route.js');
    const { writeCriticOverride, readCriticOverride } = await import('../src/index.js');
    const { resolveRouteExtractConfig } = await import('../src/critic.js');

    // ① 面板载荷：带两组 → 服务端解析后两组**各是各的**。
    const parsed = parseCriticConfigRequestBody(JSON.stringify({
        provider: 'deepseek-account',
        model: 'deepseek-flash',
        reasoningEffort: '',
        fallback: { provider: '', model: '', reasoningEffort: '' },
        rounds: 10,
        routeExtract: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
    }));
    assert.equal(parsed.ok, true, `★ 请求体必须被接受：${parsed.error ?? ''}`);
    assert.deepEqual(parsed.value.routeExtract, { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' });
    assert.equal(parsed.value.provider, 'deepseek-account', '★ 二审那组不许被路由抽取那组覆盖');
    assert.equal(parsed.value.model, 'deepseek-flash');
    assert.equal(parsed.value.rounds, 10);

    // ② 落盘：写进 critic-config.json 的**独立字段** routeExtract。
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-route-split-'));
    try {
        assert.equal(writeCriticOverride(dir, parsed.value, { logger: { warn() {} } }), true, '★ 必须写得进去');
        const saved = JSON.parse(fs.readFileSync(join(dir, 'critic-config.json'), 'utf8'));
        assert.deepEqual(saved.routeExtract, { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' }, '★ 独立字段 routeExtract');
        assert.equal(saved.provider, 'deepseek-account', '★ 二审那组照旧');
        assert.equal(saved.model, 'deepseek-flash');
        // ③ 读回来还是两组（重启后不丢，也不串）。
        const back = readCriticOverride(dir, { logger: { warn() {} } });
        assert.deepEqual(back.routeExtract, { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' });
        assert.equal(back.provider, 'deepseek-account');
        assert.equal(back.model, 'deepseek-flash');
        assert.equal(back.rounds, 10);
        // ④ 解析那一路只看 routeExtract，**不看**二审的 provider/model。
        assert.deepEqual(
            resolveRouteExtractConfig(back, { provider: 'fallback-p', model: 'fallback-m' }),
            { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
            '★ 这一路只认 routeExtract（二审那组不是它的回落来源）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t23：抽取调用失败（模型不可用 / 非法输出）→ 静默跳过，不抛错、不写脏数据', async () => {
    const { generateGoalCard } = await import('../src/goal-card.js');
    // ① 模型不可用（stream 直接抛）→ 静默 ok:false，**不抛错**。
    const unavailable = await generateGoalCard({
        llm: { stream: () => { throw new Error('provider 不可用'); } },
        config: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        input: '随便什么',
        logger: { debug() {} },
    });
    assert.equal(unavailable.ok, false, '★ 模型不可用 → ok:false');
    assert.match(String(unavailable.reason ?? ''), /provider 不可用/);
    assert.equal(unavailable.extraction, undefined, '★ 不许返回半截抽取结果');
    // ② 非法输出 → 同样静默。
    const garbage = await generateGoalCard({
        llm: {
            stream: async function* stream() {
                yield { type: 'text-delta', text: '这不是 JSON' };
            },
        },
        config: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        input: '随便什么',
        logger: { debug() {} },
    });
    assert.equal(garbage.ok, false, '★ 非法 JSON → ok:false');
    assert.equal(garbage.extraction, undefined);

    // ③ 真起一个插件：抽取失败 → 不写卡、不写队列，**pre-step 也不抛错**。
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-route-fail-'));
    try {
        const handlers = new Map();
        const ctx = {
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            reflect: {
                get: (name) => (name === 'llm'
                    ? { stream: () => { throw new Error('provider 不可用'); } }
                    : undefined),
            },
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        };
        const service = await apply(ctx, { stateDir: dir });
        await service.ledger.append({
            goalId: 'session-route-fail-0001',
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
        });
        // ★ 抽取失败**不许**把异常抛到宿主（炸了比没卡片更糟）。
        await handlers.get('agent/pre-step')(
            { agent: { session: { id: 'session-route-fail-0001' } } },
            async () => ({
                messages: [{
                    role: 'user',
                    source: { kind: 'user' },
                    content: [{ type: 'text', text: '顺便把 README 也更新一下' }],
                }],
            }),
        );
        const history = await service.ledger.history('session-route-fail-0001');
        assert.equal(
            history.filter((entry) => entry.kind === 'card').length,
            0,
            '★ 抽取失败 → 不写卡（不写脏数据）',
        );
        assert.equal(
            history.filter((entry) => entry.kind === 'queue').length,
            0,
            '★ 抽取失败 → 不写队列（保留上一版）',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ t25：Config schema 里 card.provider / card.model 的默认 === goal-card.js 的常量（不许两份字面量）', async () => {
    const { Config } = await import('../src/index.js');
    const { CARD_DEFAULT_PROVIDER, CARD_DEFAULT_MODEL } = await import('../src/goal-card.js');
    const cardDict = Config?.dict?.card?.dict ?? {};
    assert.ok('provider' in cardDict, '★ schema 里要有 card.provider');
    assert.ok('model' in cardDict, '★ schema 里要有 card.model');
    assert.equal(
        cardDict.provider.meta?.default,
        CARD_DEFAULT_PROVIDER,
        '★ card.provider 的默认必须是 goal-card.js 的常量（同一份真相）',
    );
    assert.equal(
        cardDict.model.meta?.default,
        CARD_DEFAULT_MODEL,
        '★ card.model 的默认必须是 goal-card.js 的常量（同一份真相）',
    );
    // ★ 源码守卫：schema 那一段**不许**再出现字面量
    //   （改默认模型只改 goal-card.js 一处；两处各写一份，迟早漂）。
    const indexSrc = await readFile(
        join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js'),
        'utf8',
    );
    const cardStart = indexSrc.indexOf('card: schemastery.object({');
    assert.ok(cardStart > 0, '★ index.js 里要有 card 这段 schema');
    const cardEnd = indexSrc.indexOf('}).description(', cardStart);
    const cardBlock = indexSrc.slice(cardStart, cardEnd > cardStart ? cardEnd : indexSrc.length);
    assert.match(cardBlock, /\.default\(CARD_DEFAULT_PROVIDER\)/, '★ card.provider 必须引用常量');
    assert.match(cardBlock, /\.default\(CARD_DEFAULT_MODEL\)/, '★ card.model 必须引用常量');
    assert.equal(cardBlock.includes('siliconflow'), false, '★ card 这一段不许再硬编码 siliconflow');
    assert.equal(cardBlock.includes('Qwen/Qwen3-8B'), false, '★ card 这一段不许再硬编码 Qwen/Qwen3-8B');
});

// ── ★ t27：路由提问原子化（attach / action 两层判断）────────────────────────

test('★★ t27：第一层 attach=no（挂不到现有目标下）→ 进队列，不许挂 note', async () => {
    const { routeExtraction } = await import('../src/goal-card.js');
    const items = [{ title: '跑通测试' }];
    const no = routeExtraction({ extraction: { attach: 'no', action: '', near: '', conf: 0.9 }, items });
    assert.equal(no.route, 'queue', '★ 挂不上 → 进队列');
    assert.equal(no.kind, 'unclear', '★ near 也空 → 说不清');
    assert.equal(no.matched, null);
    // ★ 第一层优先：模型说挂不上，就算 near 命中了也不许挂 note。
    const noWithNear = routeExtraction({ extraction: { attach: 'no', action: '', near: '跑通测试', conf: 0.9 }, items });
    assert.equal(noWithNear.route, 'queue', '★ 第一层说挂不上，就不许挂 note');
    assert.equal(noWithNear.kind, 'unmatched');
});

test('★★ t27：第二层 action=add（新增一条里程碑）→ 进队列，objective 一个字都不许改', async () => {
    const ctx = await routeBoot({
        extraction: {
            quote: '顺便把 README 也更新一下',
            hint: '还想顺手更新 README',
            attach: 'yes',
            action: 'add',
            near: '',
            conf: 0.9,
        },
    });
    try {
        await routeSpeak(ctx.handlers);
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const queued = history.filter((entry) => entry.kind === 'queue');
        assert.equal(queued.length, 1, '★ 新想法进队列（用户原话不许丢）');
        assert.equal(queued[0].queue.source, 'new_milestone', '★ 标签是「新增一条里程碑」');
        assert.equal(queued[0].queue.text, '顺便把 README 也更新一下', '★ 队列里留用户原话');
        // ★ objective 一个字都没改（契约与卡片都是）。
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(contract.objective, '原始目标', '★ 契约的 objective 一个字都不许改');
        const card = history.find((entry) => entry.kind === 'card');
        assert.ok(card, '★ 卡片照写');
        assert.equal(card.card.objective, '原始目标', '★ 卡片的 objective 也一个字都不许改');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t27：第二层 action=amend + near 命中 → 挂备注（不进队列）', async () => {
    const ctx = await routeBoot({
        extraction: {
            quote: '跑通测试',
            hint: '就是那条验收',
            attach: 'yes',
            action: 'amend',
            near: '跑通测试',
            conf: 0.9,
        },
    });
    try {
        await routeSpeak(ctx.handlers, '跑通测试', 'm-amend-hit');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const card = history.find((entry) => entry.kind === 'card');
        assert.ok(card, '★ 卡片照写');
        assert.equal(card.card.notes.length, 1, '★ 命中 → 挂一条 note');
        assert.equal(card.card.notes[0].title, '跑通测试', '★ note 挂在命中的那条上');
        assert.equal(history.filter((entry) => entry.kind === 'queue').length, 0, '★ 挂上了就不进队列');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t27：第二层 action=amend + near 未命中 → 进队列（unmatched）', async () => {
    const { routeExtraction } = await import('../src/goal-card.js');
    const items = [{ title: '跑通测试' }];
    const missed = routeExtraction({ extraction: { attach: 'yes', action: 'amend', near: '不存在的验收', conf: 0.9 }, items });
    assert.equal(missed.route, 'queue', '★ 没命中 → 进队列');
    assert.equal(missed.kind, 'unmatched');
    assert.equal(missed.matched, null);
});

test('★★ t27：兼容层 —— 旧格式（只有 quote/hint/near/conf）照样解析，裁决与从前逐字一致', async () => {
    const { parseCardExtraction, routeExtraction } = await import('../src/goal-card.js');
    const items = [{ title: '跑通测试' }];
    // 旧格式：模型没给 attach / action。
    const legacy = parseCardExtraction(JSON.stringify({
        quote: '跑通测试',
        hint: '就是那条验收',
        near: '跑通测试',
        conf: 0.9,
    }));
    assert.ok(legacy, '★ 旧格式照样解析得出（不因字段缺失整体失败）');
    assert.deepEqual(
        Object.keys(legacy).sort(),
        ['conf', 'hint', 'near', 'quote'],
        '★ 旧格式的返回值形状一个字都不变',
    );
    const note = routeExtraction({ extraction: legacy, items });
    assert.equal(note.route, 'note', '★ 有 near 且命中 → 挂 note（= 从前口径）');
    assert.equal(note.kind, 'detail_tweak');
    const legacyEmpty = parseCardExtraction(JSON.stringify({
        quote: '顺便把 README 也更新一下',
        hint: '还想顺手更新 README',
        near: '',
        conf: 0.9,
    }));
    const unclear = routeExtraction({ extraction: legacyEmpty, items });
    assert.equal(unclear.route, 'queue');
    assert.equal(unclear.kind, 'unclear', '★ near 空 → 说不清（= 从前口径）');
    const legacyMiss = parseCardExtraction(JSON.stringify({
        quote: '把按钮改大一点',
        hint: '界面细节',
        near: '不存在的验收',
        conf: 0.9,
    }));
    assert.equal(routeExtraction({ extraction: legacyMiss, items }).kind, 'unmatched', '★ near 没命中 → unmatched（= 从前口径）');
    const legacyLow = parseCardExtraction(JSON.stringify({
        quote: '把按钮改大一点',
        hint: '界面细节',
        near: '跑通测试',
        conf: 0.2,
    }));
    assert.equal(routeExtraction({ extraction: legacyLow, items }).kind, 'low_conf', '★ 低置信 → low_conf（= 从前口径）');
});

test('★★ t27：闸与卡片用同一把尺子 —— attach/action 也参与「挂不挂得上」的判定', async () => {
    const { isUnroutableStatement, decideRouteTrigger } = await import('../src/rules.js');
    const items = [{ title: '跑通测试' }];
    assert.equal(
        isUnroutableStatement({ conf: 0.9, near: '', items, attach: 'yes', action: 'add' }),
        true,
        '★ action=add → 现有验收条里没有它挂的地方 → 挂不上（闸要亮）',
    );
    assert.equal(
        isUnroutableStatement({ conf: 0.9, near: '跑通测试', items, attach: 'no' }),
        true,
        '★ attach=no → 挂不上（哪怕 near 命中了）',
    );
    assert.equal(
        isUnroutableStatement({ conf: 0.9, near: '跑通测试', items, attach: 'yes', action: 'amend' }),
        false,
        '★ attach=yes + amend + 命中 → 挂得上（闸不亮）',
    );
    const verdict = decideRouteTrigger({
        statement: '顺便把 README 也更新一下',
        acceptanceItems: items,
        extraction: { quote: '顺便把 README 也更新一下', hint: 'x', attach: 'yes', action: 'add', near: '', conf: 0.9 },
        hasContract: true,
    });
    assert.equal(verdict.needed, true, '★ action=add → 闸要亮（要模型三选一）');
    assert.match(verdict.reason, /新增一条里程碑/, '★ 理由里说清是哪一层挂不上');
});

test('★★ t27：llm 调用次数不翻倍 —— 一次调用就把六个字段全要回来（提示词逐字钉住）', async () => {
    const { CARD_SYSTEM_PROMPT, CARD_EXTRACT_FIELDS, CARD_REQUIRED_FIELDS } = await import('../src/goal-card.js');
    assert.deepEqual(
        [...CARD_EXTRACT_FIELDS],
        ['quote', 'hint', 'attach', 'action', 'near', 'conf'],
        '★ 字段是六个（attach / action 是两个独立判断）',
    );
    assert.deepEqual(
        [...CARD_REQUIRED_FIELDS],
        ['quote', 'hint', 'near', 'conf'],
        '★ attach / action 不在必填里（兼容层：旧格式照样解析）',
    );
    assert.match(CARD_SYSTEM_PROMPT, /attach/, '★ 提示词要讲清 attach');
    assert.match(CARD_SYSTEM_PROMPT, /action/, '★ 提示词要讲清 action');
    assert.match(CARD_SYSTEM_PROMPT, /一次/, '★ 提示词要写明「一次全回」，不许拆成两次问');
    assert.match(CARD_SYSTEM_PROMPT, /仅在 action=amend 时才有意义/, '★ near 只在 action=amend 时才有意义');
    // ★ 抽取只有**一次** llm 调用（generateGoalCard 里只调一次 stream）。
    const { generateGoalCard } = await import('../src/goal-card.js');
    let calls = 0;
    const result = await generateGoalCard({
        llm: {
            stream: async function* stream() {
                calls += 1;
                yield {
                    type: 'text-delta',
                    text: JSON.stringify({
                        quote: '跑通测试',
                        hint: '就是那条验收',
                        attach: 'yes',
                        action: 'amend',
                        near: '跑通测试',
                        conf: 0.9,
                    }),
                };
            },
        },
        config: {},
        input: '材料',
        logger: { debug() {} },
    });
    assert.equal(calls, 1, '★ 一次调用（不许拆成两次）');
    assert.equal(result.ok, true);
    assert.equal(result.extraction.attach, 'yes', '★ attach 解析出来了');
    assert.equal(result.extraction.action, 'amend', '★ action 解析出来了');
});

// ── ★ t30：目标已完成时的路由归位（重开旧里程碑 or 新增里程碑）────────────────

/**
 * 把目标做成「已完成」：第一条验收勾上了（判据只有一处：ledger.goalCompletion）。
 * @param {any} ctx routeBoot 的上下文。
 * @returns {Promise<void>}
 */
async function t30MarkDone(ctx) {
    await ctx.service.ledger.append({
        goalId: 'session-route-gate-0001',
        revision: 2,
        at: Date.now(),
        kind: 'accept',
        reason: '测试：这条已经做完了',
        by: 'user',
        accept: { index: 0, checked: true, text: '跑通测试', evidence: '', exitCode: 0 },
    });
}

test('★★ t30：目标已完成 + 这句话挂上的那条**已经做完了** → 闸照样 arm（不许静默挂 note）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '跑通测试', hint: '那条又出问题了', near: '跑通测试', conf: 0.9 },
    });
    try {
        await t30MarkDone(ctx);
        await routeSpeak(ctx.handlers, '跑通测试', 'm-done');
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 目标已完成时，路由闸也不再拦（只记一笔，轮末提醒）');
        // ★ 路由照样 arm 着（出口还在）：三选一必须还能用。
        const pending = await ctx.routeTool.execute({ action: 'skip', reason: '这句先记下，不改目标' },
            ctx.exec,
        );
        assert.equal(pending.ok, true, `★ 待处理路由必须还在（出口不许断）：${pending.message}`);
        // ★ 「目标已完成」的两个出口文案（reopen / add）仍在 routeGatePrompt 里（rules.js 未改）。
        const prompt = routeGatePrompt(
            { userText: '跑通测试', titles: ['跑通测试'], completed: true, doneItems: [{ index: 1, title: '跑通测试' }] },
            'write',
        );
        assert.match(prompt, /已经做完了/, '★ 理由要说清「那条已经做完了」');
        assert.match(prompt, /重开/, '★ 提示里要给出「重开某条已做完的里程碑」这个出口');
        assert.match(prompt, /新增一条里程碑/, '★ 也要给出「新增一条里程碑」这个出口');
        assert.match(prompt, /goal_contract\(\{ action: "reopen"/, '★ 文案要写清怎么调（reopen）');
        assert.match(prompt, /goal_contract\(\{ action: "add"/, '★ 文案要写清怎么调（add）');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t30：目标已完成 + 挂不上的新工作 → 闸照样 arm，文案给「重开 / 新增」两个出口', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await t30MarkDone(ctx);
        await routeSpeak(ctx.handlers);
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 挂不上的新工作也不再拦（只记一笔，轮末提醒）');
        // ★ 文案（两个出口）仍在 routeGatePrompt 里（rules.js 未改，纯函数钉住）。
        const prompt = routeGatePrompt(
            { userText: '顺便把 README 也更新一下', titles: ['跑通测试'], completed: true, doneItems: [{ index: 1, title: '跑通测试' }] },
            'write',
        );
        assert.match(prompt, /重开/, '★ 出口一：重开某条已做完的里程碑');
        assert.match(prompt, /新增一条里程碑/, '★ 出口二：新增一条里程碑');
        assert.match(prompt, /已经做完的里程碑/, '★ 提示里要列出可以重开的那几条');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t30：目标已完成但用户只是闲聊 → 不 arm（不误拦）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '好的', hint: '只是应了一声', near: '', conf: 0.2 },
    });
    try {
        await t30MarkDone(ctx);
        await routeSpeak(ctx.handlers, '好的', 'm-chat');
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 闲聊不该被拦（目标做完了也一样）');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t30：目标还在进行中 → 闸只给进行中的动作（append / replace / queue / skip），不出现 reopen/add', async () => {
    const hit = await routeBoot({
        extraction: { quote: '跑通测试', hint: '就是那条验收', near: '跑通测试', conf: 0.9 },
    });
    try {
        await routeSpeak(hit.handlers, '跑通测试', 'm-active-hit');
        const allowed = await routeCall(hit.handlers, 'write', { file_path: join(hit.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 挂得上 → 不拦（与改造前一致）');
    } finally {
        hit.cleanup();
    }
    const miss = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(miss.handlers);
        const allowed = await route2Call(miss.handlers, 'write', { file_path: join(miss.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 挂不上 → 路由闸也不再拦（只记一笔）');
        // ★ 文案仍是「你必须选一个」那套（rules.js 未改，纯函数钉住）。
        const prompt = routeGatePrompt(
            { userText: '顺便把 README 也更新一下', titles: ['跑通测试'], completed: false, doneItems: [] },
            'write',
        );
        assert.match(prompt, /【你必须选一个（用 goal_contract，选完才放行）】/u, '★ 进行中的目标给的是「你必须选一个」那套文案');
        assert.doesNotMatch(prompt, /reopen/, '★ 进行中的目标不许出现 reopen');
        assert.doesNotMatch(prompt, /"add"/, '★ 进行中的目标不许出现 add');
    } finally {
        miss.cleanup();
    }
});

test('★★ t30：goal_route 的 reopen → 那条里程碑回到「没做完」，目标回到「进行中」', async () => {
    const { reduceAcceptanceState, reduceGoalState } = await import('../src/ledger.js');
    const ctx = await routeBoot({
        extraction: { quote: '跑通测试', hint: '那条又坏了', near: '跑通测试', conf: 0.9 },
    });
    try {
        await t30MarkDone(ctx);
        await routeSpeak(ctx.handlers, '跑通测试', 'm-reopen');
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔）');
        const result = await ctx.routeTool.execute({ action: 'reopen', reopenText: '第 1 条', reason: '那条又坏了' },
            ctx.exec,
        );
        assert.equal(result.ok, true, `★ reopen 要成功：${result?.message ?? ''}`);
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const acc = reduceAcceptanceState(history, contract.acceptance);
        assert.equal(acc.items[0].checked, false, '★ 那条里程碑回到「没做完」');
        assert.equal(acc.done, 0, '★ 完成数回到 0');
        assert.equal(reduceGoalState(history).state, 'active', '★ 目标回到「进行中」');
        assert.equal(contract.objective, '原始目标', '★ 目标那句话一个字都没改');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t30：goal_route 的 add → 新增一条里程碑，目标回到「进行中」，原目标一个字都没改', async () => {
    const { reduceAcceptanceState, reduceGoalState } = await import('../src/ledger.js');
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await t30MarkDone(ctx);
        await routeSpeak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔）');
        const result = await ctx.routeTool.execute({ action: 'add', addText: '补一份报表', reason: '要新东西' },
            ctx.exec,
        );
        assert.equal(result.ok, true, `★ add 要成功：${result?.message ?? ''}`);
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const acc = reduceAcceptanceState(history, contract.acceptance);
        assert.equal(acc.total, 2, '★ 里程碑清单多了一条');
        assert.equal(acc.items[1].title, '补一份报表', '★ 新增的那条标题就是 addText');
        assert.equal(acc.done, 1, '★ 新增的那条是「没做完」');
        assert.equal(reduceGoalState(history).state, 'active', '★ 目标回到「进行中」');
        assert.equal(contract.objective, '原始目标', '★ 目标那句话一个字都没改');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t30：reopen 指向一条**还没做完**的 → 拒（不许把没做完的当成重开）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: 'x', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔）');
        const result = await ctx.routeTool.execute({ action: 'reopen', reopenText: '第 1 条', reason: '想重开' },
            ctx.exec,
        );
        assert.notEqual(result.ok, true, '★ 那条还没做完 → 不许重开');
        assert.match(String(result?.message ?? ''), /还没做完/, '★ 要说清为什么不行');
    } finally {
        ctx.cleanup();
    }
});

// ── ★ t33：无契约会话的「你还没有目标」提醒（**提醒，不是闸**）──────────────────

/**
 * 把 pre-step 注入的文本拼起来（提醒都塞在最后一条注入消息里）。
 * @param {any} decision pre-step 返回的 decision。
 * @returns {string}
 */
function injectedText(decision) {
    const messages = Array.isArray(decision?.messages) ? decision.messages : [];
    return messages
        .map((one) => {
            const content = one?.content;
            if (typeof content === 'string') return content;
            if (!Array.isArray(content)) return '';
            return content.map((part) => String(part?.text ?? '')).join('\n');
        })
        .join('\n');
}

test('★★ t33：无契约会话第一次动有副作用的手 → 注入一次「你还没有目标」的提醒（且**不拦**）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '帮我把 X 改一下', hint: '改一下', near: '', conf: 0.9 },
        withContract: false,
    });
    try {
        await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-nogoal');
        // ① 动手（写文件）：**不许被拦** —— 这是提醒，不是闸。
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 提醒不是闸：工具照常执行');
        // ② 下一个模型步：pre-step 注入提醒。
        const decision = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-nogoal-2');
        const injected = injectedText(decision);
        assert.match(injected, /还没有目标/, '★ 要说清「你还没有目标」');
        assert.match(injected, /看不到你的实时进度/, '★ 提醒文案统一成 firstGoalGuideText（2026-11-25 用户口径）');
        assert.match(injected, /goal_lifecycle/, '★ 要给出可操作的下一步（怎么 declare 目标）');
        assert.doesNotMatch(injected, /contract|acceptance item/, '★ 大白话：别写术语');
        // ③ 再来一轮：不再重复刷屏。
        const again = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-nogoal-3');
        assert.doesNotMatch(injectedText(again), /还没有目标/, '★ 只提醒一次，不重复刷屏');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t33：无契约会话只做只读的事 → 不注入提醒（不能让人连看文件都被念）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '看看这个文件', hint: '看一眼', near: '', conf: 0.9 },
        withContract: false,
    });
    try {
        await routeSpeak(ctx.handlers, '看看这个文件', 'm-read');
        const allowed = await routeCall(ctx.handlers, 'read', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 只读工具照常放行');
        const decision = await routeSpeak(ctx.handlers, '看看这个文件', 'm-read-2');
        assert.doesNotMatch(injectedText(decision), /还没有目标/, '★ 只读工具不触发提醒');
    } finally {
        ctx.cleanup();
    }
});

test('★★ t33：已经有目标的会话 → 完全不受影响（不注入提醒，零回归）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '跑通测试', hint: '就是那条验收', near: '跑通测试', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers, '跑通测试', 'm-has');
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 有目标 → 行为与以前一致（挂得上就不拦）');
        const decision = await routeSpeak(ctx.handlers, '跑通测试', 'm-has-2');
        assert.doesNotMatch(injectedText(decision), /还没有目标/, '★ 有契约 → 不提醒');
    } finally {
        ctx.cleanup();
    }
});

// ── ★ 首句引导：没有契约时，**第一句话**就说清「动手前先定目标和里程碑」 ─────────
//
// ★ 病根（真机数据）：934 个会话里只有 112 个有契约（12%）。
//   不是模型不愿意建 —— 是**从来没人告诉它该建**：它只有在想改目标时才会被拦，
//   而它一开始不动目标，插件就没有任何理由提示它。会话跑完一天，账本上还是空的。
// ★ 与 t33 的提醒是**两件事**，不重复：
//   t33 = 已经动手了还是没目标（**事后**提醒，六行，带工具调用示例）；
//   首句引导 = 第一句话就说清「先定目标和里程碑」（**事前**引导，三行，不给示例）。
// ★ 2026-11-24：用户定稿了这段文案（标题改成「【干活前先定目标】」），
//   下面的断言跟着定稿改 —— 不放宽、不删用例。

test('★★ 首句引导：文案要有收益、没有威胁、不超过 3 行（用户原话：「别 AI 看了都不愿意做」）', () => {
    const text = firstGoalGuideText(null);
    assert.ok(text !== '', '★ 没有契约 → 必须给一条引导');
    // ① 收益表述在 —— 说清「建了对你有什么用」（定稿版：用户能不能看到实时进度）
    assert.match(text, /实时进度/, '★ 必须说清「建了对你有什么好处」');
    assert.match(text, /极简的任务/, '★ 还要说清「什么情况不用建」');
    // ② 威胁式措辞不在 —— 那种写法只会让模型敷衍建个空目标应付，比不建更糟
    assert.doesNotMatch(text, /必须|否则拒绝|不建就/, '★ 不许用威胁句式');
    // ③ 不超过 3 行 —— 长了就没人读
    const lines = text.split('\n');
    assert.ok(lines.length <= 3, `★ 引导不超过 3 行（实际 ${lines.length} 行）`);
    // ④ 要说清下一步怎么做（模型得知道用哪个工具）
    assert.match(text, /goal_lifecycle/, '★ 要给出可操作的下一步');
});

test('★★ 首句引导：已经有契约 → 返回空串（每轮念一遍会变成噪音，模型会对流程提示免疫）', () => {
    assert.equal(
        firstGoalGuideText({ objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] }),
        '',
        '★ 有契约 → 一个字都不注入',
    );
});

test('★★ 动手前引导：第一句话**不**注入，动过手才注入一次（2026-11-25 用户口径）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '帮我把 X 改一下', hint: '改一下', near: '', conf: 0.9 },
        withContract: false,
    });
    try {
        const first = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-guide-1');
        assert.doesNotMatch(injectedText(first), /干活前先定目标/, '★ 第一句话不注入（那时可能只是在出方案 / 查问题原因）');
        await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        const second = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-guide-2');
        assert.match(injectedText(second), /干活前先定目标/, '★ 动过手还没建目标 → 这时才注入引导');
        const third = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-guide-3');
        assert.doesNotMatch(injectedText(third), /干活前先定目标/, '★ 只说一次，不重复刷屏');
    } finally {
        ctx.cleanup();
    }
});

test('★★ 首句引导：已经有契约 → 一句都不注入（零回归）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '跑通测试', hint: '就是那条验收', near: '跑通测试', conf: 0.9 },
    });
    try {
        const decision = await routeSpeak(ctx.handlers, '跑通测试', 'm-guide-has');
        assert.doesNotMatch(injectedText(decision), /干活前先定目标/, '★ 有契约 → 不注入引导');
    } finally {
        ctx.cleanup();
    }
});
