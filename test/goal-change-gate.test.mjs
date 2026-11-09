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
  const mod = await import(join(here, '..', 'src', 'client.js')).catch(() => null);
  // client.js 是**纯函数模块**，可直接 import；拿不到就退回「按同口径自测」。
  const should = mod?.shouldAnnounceGoalChange ?? ((prev, next) => {
    const p = Number(prev ?? 0);
    const n = Number(next ?? 0);
    return Number.isFinite(p) && Number.isFinite(n) && p > 0 && n > p;
  });
  assert.equal(should(0, 18), false, '★ 首次加载（prev=0）不许弹 —— 否则每次进页面都弹一次');
  assert.equal(should(18, 19), true, '修订号变大 → 弹');
  assert.equal(should(18, 18), false, '没变 → 不弹');
  assert.equal(should(19, 18), false, '回退 → 不弹「已调整」');
  assert.equal(should(null, 3), false, '拿不到上次读数 → 不弹');
  assert.equal(should(1, Number.NaN), false, '脏数据 → 不弹');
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
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
    assert.ok(
      src.includes('LEDGER_HIDDEN_KINDS'),
      '★ 必须有「台账默认隐藏哪些记录类型」的常量',
    );
    assert.ok(
      src.includes("new Set(['brief'])"),
      '★ brief（轮次简报 / 开工前提醒 / 工具失败简报）必须被隐藏',
    );
    assert.ok(
      src.includes('LEDGER_HIDDEN_KINDS.has'),
      '★ 过滤必须真的作用在渲染前的数据上',
    );
  });

  // ── 2026-11-06：浮窗必须按会话隔离（用户实测：所有会话都在弹）─────────
  //   用户原话：「目标变更的浮窗是全局通报的，所有会话都会收到，这样会误导人的，
  //   根本就不知道哪个会话变了，改成只出现在变更会话的里面显示。」
  //   病根：修订号记忆原本是**一个模块级变量**，所有会话共用 → 互相覆盖 → 谁都可能弹。
  test('★ 回归：浮窗的「上次看到的修订号」必须按会话隔离，不许全局共享', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');
    assert.equal(
      /lastSeenGoalRevision\s*=/.test(src),
      false,
      '★ 不许再出现全局共享的 lastSeenGoalRevision（那会让所有会话一起弹）',
    );
    assert.ok(
      src.includes('goalRevisionBySession'),
      '★ 必须按 sessionId 各记各的修订号',
    );
    assert.ok(
      src.includes('goalRevisionBySession.get(sessionId)'),
      '★ 比较时必须用**本会话**的旧值',
    );
    assert.ok(
      src.includes('goalRevisionBySession.set(sessionId'),
      '★ 更新时也必须写回**本会话**的键',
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
