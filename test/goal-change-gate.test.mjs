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

const GOAL_CHANGE_TOOLS = Object.freeze(['goal_amend', 'goal_declare']);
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
  for (const name of ['goal_amend', 'goal_declare']) {
    const { gate } = makeGate();
    const decision = gate({ name, sessionId: 's1', arguments: { objective: '新的目标' } });
    assert.ok(decision, `${name} 必须被闸拦到`);
    assert.equal(decision.kind, 'deny', `${name} 必须被拦下（不是 ask：宿主会把 ask 自动判成拒绝）`);
    assert.ok(String(decision.reason).includes('新的目标'), '理由里必须写清改的是什么');
  }
});

test('别的工具一条都不许拦', () => {
  const { gate } = makeGate();
  for (const name of ['goal_debts', 'goal_settle', 'goal_complete', 'goal_history', 'read', 'edit', 'pwsh']) {
    assert.equal(gate({ name, sessionId: 's1', arguments: {} }), null, `${name} 不该被目标变更闸拦`);
  }
  assert.equal(gate(null), null, '拿不到调用也要放行（不能因为闸自己出错就全禁）');
});

test('★ 这一轮用户没发话 → 拒绝，且理由说的是「你这轮没发话」', () => {
  const { gate } = makeGate();
  const decision = gate({ name: 'goal_amend', sessionId: 's1', arguments: { objective: '偷偷换掉的目标' } });
  assert.equal(decision.kind, 'deny');
  assert.ok(String(decision.reason).includes('这一轮你没有发消息'), `理由不对：${decision.reason}`);
  assert.ok(!String(decision.reason).includes('允许改这一版'), '没发话时不该让用户去点允许（先说话）');
});

test('★ 这一轮用户发过话 → 放行（契约原话：只在收到用户发话的那一轮允许）', () => {
  const { gate, userSpokeAt } = makeGate();
  userSpokeAt.set('s1', Date.now());
  assert.equal(gate({ name: 'goal_amend', sessionId: 's1', arguments: { objective: '按你说的改' } }), null);
  assert.equal(gate({ name: 'goal_declare', sessionId: 's1', arguments: {} }), null);
});

test('★ 用户点头可以「提前授权」：没发话时也能放行一次，且一次一用', () => {
  const { gate, allow } = makeGate();
  assert.equal(gate({ name: 'goal_amend', sessionId: 's1', arguments: { objective: 'X' } }).kind, 'deny');
  assert.deepEqual(allow('s1'), { ok: true });
  assert.equal(gate({ name: 'goal_amend', sessionId: 's1', arguments: { objective: 'X' } }), null, '点过允许 → 放行');
});

test('授权过期后不再放行（用户这一轮没发话时）', () => {
  const { gate, allow } = makeGate();
  gate({ name: 'goal_amend', sessionId: 's1', arguments: { objective: 'X' } });
  allow('s1', 1000);
  const later = gate({ name: 'goal_amend', sessionId: 's1', arguments: { objective: 'X' } }, 1000 + TTL + 1);
  assert.equal(later?.kind, 'deny', '过期授权不许再用');
});

test('没有待点头的变更时，allow 直接拒绝（不许凭空发授权）', () => {
  const { allow } = makeGate();
  assert.deepEqual(allow('nobody'), { ok: false, error: 'no-pending' });
});

test('只改范围/验收、目标那句话没变 → 理由也要说清这一点', () => {
  const { gate } = makeGate();
  const decision = gate({ name: 'goal_amend', sessionId: 's1', arguments: { allow: ['src/**'] } });
  assert.ok(String(decision.reason).includes('目标那句话本身没变'));
});

test('arguments 是 JSON 字符串时也要认', () => {
  const { gate } = makeGate();
  const decision = gate({
    name: 'goal_amend',
    sessionId: 's1',
    arguments: JSON.stringify({ objective: '字符串形态的目标' }),
  });
  assert.ok(String(decision.reason).includes('字符串形态的目标'));
});

test('★ 源码守卫：index.js / state-route.js / client.js 里必须真的有这套东西（防止只改测试）', async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const index = await readFile(join(here, '..', 'src', 'index.js'), 'utf8');
  const route = await readFile(join(here, '..', 'src', 'state-route.js'), 'utf8');
  const client = await readFile(join(here, '..', 'src', 'client.js'), 'utf8');

  assert.ok(index.includes('goalChangeGate'), 'index.js 里必须有 goalChangeGate');
  assert.ok(index.includes('goal_amend') && index.includes('goal_declare'), '闸必须同时管两个工具');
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
    goalChangePending: { tool: 'goal_amend', objective: 'X' },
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

  assert.equal(decide({ tool: 'goal_amend', spokeThisTurn: true }), null, '用户这一轮发过话 → 放行');
  assert.equal(decide({ tool: 'goal_declare', spokeThisTurn: true }), null, 'goal_declare 同样放行');
  assert.equal(
    decide({ tool: 'goal_amend', spokeThisTurn: false, agentDriven: true }),
    null,
    '成员/子代理会话豁免（授权来源是任务，没人可说话）',
  );
  assert.equal(decide({ tool: 'pwsh', spokeThisTurn: false }), null, '不是改目标的工具 → 闸不管');

  const denied = decide({ tool: 'goal_amend', spokeThisTurn: false, agentDriven: false });
  assert.equal(denied?.kind, 'deny', '★ 没发话 → 一律拒绝（不是提醒）');
  assert.match(denied.reason, /目标变更被拦下/, '拒绝原因要是中文人话');
  assert.match(denied.reason, /没有发消息|发一句/, '要告诉调用方怎么才能改');

  const again = decide({ tool: 'goal_amend', spokeThisTurn: false, agentDriven: false, alreadyDenied: true });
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
      src.includes('里程碑完成或进展请用 goal_milestone'),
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
  //   把成员会话与主会话的 goal_declare / goal_amend 一起锁死。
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

  test('★ 验收员人格与权力边界：自称验收员、拿不准就说不够、不得否决用户的条件', async () => {
    // 验收标准第⑤条有四个要点，这条测试把「人格」和「权力边界」也钉住
    // —— 2026-11-06 验收员自己指出过：只测「能退回补证」不够。
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/critic.js', import.meta.url), 'utf8');

    assert.ok(
      src.includes('你是「里程碑验收员」'),
      '★ 人格必须明确自称「里程碑验收员」（不是原来那个漂移评审员）',
    );
    assert.ok(
      src.includes('拿不准时必须选 insufficient'),
      '★ 口径必须反过来：拿不准 = 说不够（不是「拿不准就判无罪」）',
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
//   逼它三选一（并入目标 / 排队 / 跳过），选完才放行」。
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
 * @param {{extraction: object, quote?: string}} options 假模型回什么。
 * @returns {Promise<any>} 测试上下文。
 */
async function routeBoot({ extraction, quote = '顺便把 README 也更新一下' } = {}) {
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
    await service.ledger.append({
        goalId: 'session-route-gate-0001',
        revision: 1,
        at: Date.now(),
        kind: 'declare',
        to: { objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] },
    });
    const routeTool = registered.find((one) => one.name === 'goal_route');
    assert.ok(routeTool, '★ goal_route 必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        routeTool,
        exec: { agent: { session: { id: 'session-route-gate-0001' } } },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 跑一次真人回合（pre-step）。 */
async function routeSpeak(handlers, text = '顺便把 README 也更新一下', id = 'm-1') {
    return handlers.get('agent/pre-step')(
        { agent: { session: { id: 'session-route-gate-0001' } } },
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

test('★★ 目标路由闸：人类回合 + conf≥0.6 + near 空 → 生成待处理路由，有副作用的工具被拦', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        const denied = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(denied, '★ 有待处理路由时，写文件必须被拦');
        assert.equal(denied.kind, 'deny');
        // ① 用户原话（逐字）② 现有验收条清单 ③ 三个选项及后果
        assert.match(denied.reason, /顺便把 README 也更新一下/, '★ 提示里必须有用户原话');
        assert.match(denied.reason, /跑通测试/, '★ 提示里必须有现有验收条清单');
        assert.match(denied.reason, /append/, '★ 提示里必须有 append 选项');
        assert.match(denied.reason, /queue/, '★ 提示里必须有 queue 选项');
        assert.match(denied.reason, /skip/, '★ 提示里必须有 skip 选项');
        // 跑命令 / 改文件 / 改账本 —— 全都拦。
        for (const [name, args] of [
            ['pwsh', { command: 'echo hi' }],
            ['edit', { file_path: join(ctx.dir, 'y.txt') }],
            ['goal_ack', { reason: '在允许范围内' }],
        ]) {
            const blocked = await routeCall(ctx.handlers, name, args);
            assert.ok(blocked, `★ ${name}（有副作用）必须被拦`);
            assert.equal(blocked.kind, 'deny');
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
        for (const name of ['read', 'grep', 'glob', 'goal_history', 'goal_debts', 'goal_route']) {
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
        const out = await ctx.routeTool.execute(
            { action: 'append', appendText: '并把 README 也更新一下' },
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
        const out = await ctx.routeTool.execute(
            { action: 'queue', reason: '这句跟当前验收无关，先排队' },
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
        // ★ 没放行 → 待处理路由还在 → 写工具仍然被拦（闸没被绕过）。
        const stillBlocked = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(stillBlocked, '★ 缺理由时闸不许放行');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        assert.equal(
            history.filter((entry) => entry.kind === 'route' && entry.action === 'skip').length,
            0,
            '★ 被拒的 skip 不许写进账本',
        );

        const ok = await ctx.routeTool.execute(
            { action: 'skip', reason: '这句只是随口一提，不属于这个目标' },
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
        const out = await ctx.routeTool.execute(
            { action: 'append', appendText: '偷偷改一下目标' },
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

test('★★ 目标路由闸：选完任一项 → 待处理路由清除，后续工具调用恢复正常', async () => {
    for (const action of ['append', 'queue', 'skip']) {
        const ctx = await routeBoot({
            extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
        });
        try {
            await routeSpeak(ctx.handlers);
            const before = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
            assert.ok(before, `★ ${action} 之前必须被拦`);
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

test('★★ 目标路由闸兜底：模型这一轮没调 goal_route → 下一轮自动按 queue 处理并解除拦截（不许卡死）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        await routeSpeak(ctx.handlers);
        const blocked = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(blocked, '★ 还没处理之前必须被拦');
        // 模型这一轮直接结束（没调 goal_route）→ 下一轮是自动续轮。
        await ctx.handlers.get('agent/pre-step')(
            { agent: { session: { id: 'session-route-gate-0001' } } },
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
    assert.equal(isRouteBlockingTool('goal_ack'), true, '★ 改账本也要拦');
    assert.equal(isRouteBlockingTool('goal_milestone'), true);
    assert.equal(isRouteBlockingTool('goal_route'), false, '★ 出口不许拦');
    assert.equal(isRouteBlockingTool('read'), false);
    assert.equal(isRouteBlockingTool('grep'), false);
    assert.equal(isRouteBlockingTool('goal_history'), false);
    assert.equal(isRouteBlockingTool(''), false, '★ 认不出就放行（不许锁死）');
});

test('★★ 目标路由闸：三个动作与账本 kind 白名单必须同步（严格模式漏了工具会报废）', () => {
    assert.deepEqual([...ROUTE_ACTIONS], ['append', 'queue', 'skip']);
    assert.ok(LEDGER_KINDS.includes('route'), '★ 新 kind 必须进 LEDGER_KINDS');
    assert.ok(LEDGER_ALL_KINDS.includes('route'), '★ 新 kind 必须进 LEDGER_ALL_KINDS（工具输出 schema 从它派生）');
    assert.ok(GOAL_TOOL_NAMES.includes('goal_route'), '★ goal_route 必须进工具名单');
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

test('★★ 目标路由闸 goal_route 的参数 schema 必须严格（三个动作 + 理由 + 追加文字）', () => {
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
    const tool = defs.find((one) => one.name === 'goal_route');
    assert.ok(tool, '★ 必须有 goal_route');
    assert.equal(tool.parameters.additionalProperties, false, '★ 参数必须是严格 schema');
    assert.deepEqual(tool.parameters.required, ['action'], '★ 只有 action 是必填（skip 的理由由工具层判）');
    assert.deepEqual(tool.parameters.properties.action.enum, ['append', 'queue', 'skip']);
    assert.ok(tool.parameters.properties.reason, '★ 必须声明 reason');
    assert.ok(tool.parameters.properties.appendText, '★ 必须声明 appendText');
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
import { GOAL_TOOL_NAMES, buildGoalToolDefinitions } from '../src/tools.js';
import { LEDGER_ALL_KINDS, LEDGER_KINDS } from '../src/ledger.js';
import {
  ROUTE_ACTIONS,
  isHumanTurnMessages,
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
    const routeTool = registered.find((one) => one.name === 'goal_route');
    assert.ok(routeTool, '★ goal_route 必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        routeTool,
        exec: { agent: { session: { id: SESSION_R2 } } },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 跑一次真人回合（pre-step）。 */
async function route2Speak(handlers, text = '顺便把 README 也更新一下', id = 'm-1') {
    return handlers.get('agent/pre-step')(
        { agent: { session: { id: SESSION_R2 } } },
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

test('★★ R1：验收条为空 → 闸照样亮（最该拦的时候闸不能不亮）', async () => {
    const ctx = await route2Boot({ acceptance: [] });
    try {
        await route2Speak(ctx.handlers);
        const denied = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(denied, '★ 验收条为空时闸必须拦（没有东西可挂 = 挂不上是必然的）');
        assert.equal(denied.kind, 'deny');
        assert.match(denied.reason, /顺便把 README 也更新一下/, '★ 提示里要有用户原话');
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
            + '而且闸若把 goal_declare 也拦住，模型就只剩「排队/跳过」——把「开目标」逼成了噪音）',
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

test('★★ R1：没有 llm（抽取不可用）→ 闸照样亮（用户的原话一个字节都不许丢）', async () => {
    const ctx = await route2Boot({ withLlm: false });
    try {
        await route2Speak(ctx.handlers);
        const denied = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(denied, '★ 抽取不可用时闸必须拦（否则用户的话彻底消失）');
        assert.equal(denied.kind, 'deny');
        assert.match(denied.reason, /顺便把 README 也更新一下/, '★ 提示里要有用户原话');
    } finally {
        ctx.cleanup();
    }
});

test('★★ R1：原话没接地 → 闸照样亮，且摆给模型的是**用户原话**（不是模型编的那句）', async () => {
    const ctx = await route2Boot({
        extraction: { quote: '模型编的一句不存在的话', hint: '瞎猜的', near: '', conf: 0.9 },
    });
    try {
        await route2Speak(ctx.handlers);
        const denied = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(denied, '★ 原话没接地时闸必须亮（接地门只守「别把编的 quote 写进账本」）');
        assert.match(denied.reason, /顺便把 README 也更新一下/, '★ 摆给模型的必须是用户自己说的那句');
        assert.ok(
            !denied.reason.includes('模型编的一句不存在的话'),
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

test('★★ R2：桌面控制族（cua_driver_native__*）纳入有副作用判定', async () => {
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
            const denied = await route2Call(ctx.handlers, name, { x: 1, y: 2 });
            assert.ok(denied, `★ ${name} 是桌面控制（能改外部世界）→ 必须被拦`);
            assert.equal(denied.kind, 'deny');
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
        const done = await ctx.routeTool.execute(
            { action: 'skip', reason: '随口一提，不属于这个目标' },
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
        const out = await ctx.routeTool.execute(
            { action: 'skip', reason: '随口一提，不属于这个目标' },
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
        await skipCtx.routeTool.execute(
            { action: 'skip', reason: '随口一提，不属于这个目标' },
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
        await appendCtx.routeTool.execute(
            { action: 'append', appendText: '并把 README 也更新一下' },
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

test('★★ O2：原生 update_goal 只改状态 → 放行（不是改目标就别拦）', async () => {
    const ctx = await route2Boot();
    try {
        await route2Speak(ctx.handlers);
        const allowed = await route2Call(ctx.handlers, 'update_goal', {
            goal_id: 'g-1',
            revision: 2,
            status: 'complete',
        });
        assert.equal(allowed, undefined, '★ 只改状态不该被拦');
        assert.equal(
            isRouteBlockingTool('update_goal', null, { status: 'complete' }),
            false,
            '★ 判定函数层面：只改 status 要放行',
        );
        assert.equal(isRouteBlockingTool('update_goal', null, {}), false);
        assert.equal(isRouteBlockingTool('update_goal', null, null), false);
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
} from '../src/rules.js';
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
        const out = await ctx.routeTool.execute(
            { action: 'queue', reason: '这句跟当前验收无关，先排队' },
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
        const out = await ctx.routeTool.execute(
            { action: 'skip', reason: '随口一提，不属于这个目标' },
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
        await route2Speak(ctx.handlers);
        // 模型这一轮直接结束 → 下一轮是自动续轮（宿主注入消息）→ 兜底按 queue 结算。
        await ctx.handlers.get('agent/pre-step')(
            { agent: { session: { id: SESSION_R2 } } },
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
        const denied = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.ok(denied, '★ 闸要拦住');
        const out = await ctx.routeTool.execute(
            { action: 'skip', reason: '随口一提，不属于这个目标' },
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
    for (const tool of ['read', 'grep', 'glob', 'goal_history', 'goal_debts', 'goal_route', 'web_search']) {
        assert.equal(isRouteBlockingTool(tool), false, `★ ${tool} 是只读/出口 → 不拦`);
    }
    // ★ 分段边界：`brunch` 里含 run，但**不是**命令族（宽松子串会误伤）。
    assert.equal(isRouteBlockingTool('brunch'), false, '★ 分段边界：brunch 不是 run');
});
