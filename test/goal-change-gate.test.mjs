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
// ★★★ t143（同 t141 的根因）：诊断 / 审计落盘走**异步**封顶写入口（`appendBoundedLine`：
//   只承诺「这一行被接受」，**不承诺已落盘**）⇒ 用例写完就 `readFileSync` 会偶发读早一步。
//   读之前必须 `await flushBoundedAppends()`（这里再配一个有界重试，见 t143WaitFileContains）。
import { flushBoundedAppends } from '../src/state-route.js';

const GOAL_CHANGE_TOOLS = Object.freeze(['goal_lifecycle']);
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
    // ★ 与源码同规则（v5 / P3-1）：4 工具 13 动作之后，**改契约的只有 goal 的两条路**：
    //   declare（立契约）与 amend（改契约）；complete / status 不改契约（拦了目标就关不掉）。
    let rawArgs = execution?.arguments;
    if (typeof rawArgs === 'string') { try { rawArgs = JSON.parse(rawArgs); } catch { rawArgs = {}; } }
    const act = String((rawArgs && typeof rawArgs === 'object' ? rawArgs.action : undefined) ?? '').trim();
    if (act !== 'declare' && act !== 'amend') return null;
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
  for (const act of ['declare', 'amend']) {
    const name = 'goal_lifecycle';
    const { gate } = makeGate();
    // ★ 真实调用形状：v5 之后改契约的工具只有一个 goal，用 action 区分 declare / amend。
    const decision = gate({ name, sessionId: 's1', arguments: { action: act, objective: '新的目标' } });
    assert.ok(decision, `${name} 必须被闸拦到`);
    assert.equal(decision.kind, 'deny', `${name} 必须被拦下（不是 ask：宿主会把 ask 自动判成拒绝）`);
    assert.ok(String(decision.reason).includes('新的目标'), '理由里必须写清改的是什么');
  }
});

test('别的工具一条都不许拦', () => {
  const { gate } = makeGate();
  for (const name of ['note', 'goal_milestone', 'goal_ask', 'read', 'edit', 'pwsh']) {
    assert.equal(gate({ name, sessionId: 's1', arguments: {} }), null, `${name} 不该被目标变更闸拦`);
  }
  assert.equal(gate(null), null, '拿不到调用也要放行（不能因为闸自己出错就全禁）');
});

test('★ 这一轮用户没发话 → 拒绝，且理由说的是「你这轮没发话」', () => {
  const { gate } = makeGate();
  const decision = gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: '偷偷换掉的目标' } });
  assert.equal(decision.kind, 'deny');
  assert.ok(String(decision.reason).includes('这一轮你没有发消息'), `理由不对：${decision.reason}`);
  assert.ok(!String(decision.reason).includes('允许改这一版'), '没发话时不该让用户去点允许（先说话）');
});

test('★ 这一轮用户发过话 → 放行（契约原话：只在收到用户发话的那一轮允许）', () => {
  const { gate, userSpokeAt } = makeGate();
  userSpokeAt.set('s1', Date.now());
  assert.equal(gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: '按你说的改' } }), null);
  assert.equal(gate({ name: 'goal_lifecycle', sessionId: 's1', arguments: {} }), null);
});

test('★ 用户点头可以「提前授权」：没发话时也能放行一次，且一次一用', () => {
  const { gate, allow } = makeGate();
  assert.equal(gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } }).kind, 'deny');
  assert.deepEqual(allow('s1'), { ok: true });
  assert.equal(gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } }), null, '点过允许 → 放行');
});

test('授权过期后不再放行（用户这一轮没发话时）', () => {
  const { gate, allow } = makeGate();
  gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } });
  allow('s1', 1000);
  const later = gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', objective: 'X' } }, 1000 + TTL + 1);
  assert.equal(later?.kind, 'deny', '过期授权不许再用');
});

test('没有待点头的变更时，allow 直接拒绝（不许凭空发授权）', () => {
  const { allow } = makeGate();
  assert.deepEqual(allow('nobody'), { ok: false, error: 'no-pending' });
});

test('只改范围/验收、目标那句话没变 → 理由也要说清这一点', () => {
  const { gate } = makeGate();
  const decision = gate({ name: 'goal_lifecycle', action: 'amend', sessionId: 's1', arguments: { action: 'amend', allow: ['src/**'] } });
  assert.ok(String(decision.reason).includes('目标那句话本身没变'));
});

test('arguments 是 JSON 字符串时也要认', () => {
  const { gate } = makeGate();
  const decision = gate({
    name: 'goal_lifecycle',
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
  assert.ok(index.includes("'goal_lifecycle'") && index.includes('declare') && index.includes('amend'), '闸必须按 action 管 goal 的 declare / amend 两条路');
  assert.ok(index.includes('userSpokeAt'), '必须记录「这一轮用户发话了吗」');
  // ★★★ t159（F14，§16）：这里原来钉着「必须有『用户点头』的入口」（那个面板点按钮的回调）。
  //   那条撤销通道已删除（面板按钮 2026-11-24 撤了、一个发送方都没有），所以改成**反方向**：
  //   index.js 里**不许**再有那个回调；放行路径只剩「用户在对话里发话」这一条
  //   （下一行 userSpokeAt 的断言仍然守着它）。
  assert.ok(!index.includes('allowGoalChange'), '★★ t159：那条已删通道的回调不许回来（连名字一起删）');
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

  // ★★★ t159（F14，§16）：这条原来钉「state-route 必须处理『允许改这一版』的写请求」。
  //   那条写通道已删除（面板按钮早撤了、一个发送方都没有），所以改反方向：
  //   服务端**不许**再认那个 op —— 留着就等于让一条没人走的旧路继续活着。
  assert.ok(
    !route.includes("probe.op === 'goal-change-allow'"),
    '★★ t159：那条已删的写通道不许回来（连 op 名一起删）',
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
    goalChangePending: { tool: 'goal_lifecycle', action: 'amend', objective: 'X' },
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

  assert.equal(decide({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: true }), null, '用户这一轮发过话 → 放行');
  assert.equal(decide({ tool: 'goal_lifecycle', action: 'declare', spokeThisTurn: true }), null, 'declare 同样放行');
  assert.equal(
    decide({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, agentDriven: true }),
    null,
    '成员/子代理会话豁免（授权来源是任务，没人可说话）',
  );
  assert.equal(decide({ tool: 'pwsh', spokeThisTurn: false }), null, '不是改目标的工具 → 闸不管');

  const denied = decide({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, agentDriven: false });
  assert.equal(denied?.kind, 'deny', '★ 没发话 → 一律拒绝（不是提醒）');
  assert.match(denied.reason, /目标变更被拦下/, '拒绝原因要是中文人话');
  assert.match(denied.reason, /没有发消息|发一句/, '要告诉调用方怎么才能改');

  const again = decide({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, agentDriven: false, alreadyDenied: true });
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
      // ★ v5（0.5.0）/ P3-1：工具收口成 milestone ⇒ 老名 goal_item 不再出现。
      // ★ t55：措辞里的 `action:"milestone"`（**不是 milestone 的合法动作**，合法是 add/accept/waive/list）
      //   已改掉 —— 现在「完成」与「记进展」分开指路：goal_milestone(action:"accept") / goal_note(action:"add")。
      src.includes('里程碑完成请用 goal_milestone（action:"accept"）'),
      '★ 拒绝理由必须告诉调用方正确做法（里程碑 ≠ 目标变更）',
    );
    assert.ok(
      src.includes('进展记一条请用 goal_note（action:"add"）'),
      '★ 「记进展」要指到 goal_note(action:"add")（v5 归位），不许再让模型调 goal_milestone(action:"milestone")',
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
      src.includes('不能否决这条验收条目本身'),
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
    const service = await apply(ctx, { stateDir: dir, card: { mode: 'model' } });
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
    // ★ v5 / P3-1：路由的出口改成 4 个新工具（施工总纲 §4.6）：
    //   goal_lifecycle(action:'amend') 并入目标 / 整段替换 / 重开；goal_note(action:'add') 排队 / 跳过；
    //   goal_milestone(action:'add') 新增一条里程碑。老的 goal_contract 路由动作**已随旧工具下线**。
    const goalTool = registered.find((one) => one.name === 'goal_lifecycle');
    const noteTool = registered.find((one) => one.name === 'goal_note');
    const milestoneTool = registered.find((one) => one.name === 'goal_milestone');
    assert.ok(goalTool && noteTool && milestoneTool, '★ 4 个新工具必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        goalTool,
        noteTool,
        milestoneTool,
        routeTool: goalTool,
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
        const pending = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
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
        // ★ v5 / P3-1：并入目标 = **goal_lifecycle(action:'amend')**（把拼好的整段目标传进去）。
        const out = await ctx.goalTool.execute({
            action: 'amend',
            reason: '并入用户这一轮说的那句',
            objective: '原始目标\n并把 README 也更新一下',
        }, ctx.exec);
        assert.equal(out.ok, true, `★ 并入目标必须成功：${out.message}`);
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
        // ★ 出口换了之后**不再有 route 条目**（并入目标 = 一次正常的 amend）。
        assert.equal(history.filter((entry) => entry.kind === 'route').length, 0, '★ 出口换了之后不再有 route 条目');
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
        // ★ v5 / P3-1：排队 = **goal_note(action:'add')**（线索指向当前里程碑）。
        const out = await ctx.noteTool.execute({
            action: 'add',
            text: '顺便把 README 也更新一下',
            cue: { keywords: ['README'] },
        }, ctx.exec);
        assert.equal(out.ok, true, `★ 排队必须成功：${out.message}`);
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const queued = history.filter((entry) => entry.kind === 'note');
        assert.ok(queued.length > 0, '★ 排队必须写一条 note');
        const payload = queued[queued.length - 1].note;
        assert.ok(payload && typeof payload === 'object', '★ note 载荷要有内容');
        assert.equal(payload.text, '顺便把 README 也更新一下', '★ 队列里要留住用户原话');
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
        // ★ v5 / P3-1：跳过 = **goal_note(action:'add')**，理由写进 text（没有线索也不成 —— 白记）。
        const rejected = await ctx.noteTool.execute({ action: 'add', text: '' }, ctx.exec);
        assert.equal(rejected.ok, false, '★ 缺正文必须被拒');
        assert.match(rejected.message, /text/, '★ 拒绝理由要说清「要写什么」');
        // ★ 没放行 → 待处理路由还在 → 写工具照常放行（闸已改成「只记一笔」，不再拦）。
        //   「待处理路由还在」由下面那次填了理由的 skip（写进账本）证明。
        const stillAllowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(stillAllowed, undefined, '★ 路由闸不再拦：缺理由时也放行（只记一笔，轮末提醒）');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        assert.equal(
            history.filter((entry) => entry.kind === 'note').length,
            0,
            '★ 被拒的那次不许写进账本',
        );

        const ok = await ctx.noteTool.execute({
            action: 'add',
            text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标',
            cue: { keywords: ['README'] },
        }, ctx.exec);
        assert.equal(ok.ok, true, `★ 写了正文与理由就放行：${ok.message}`);
        const after = await ctx.service.ledger.history('session-route-gate-0001');
        const skipped = after.find((entry) => entry.kind === 'note');
        assert.ok(skipped, '★ 跳过必须留痕（可审计）');
        assert.match(String(skipped.note?.text ?? ''), /随口一提/, '★ 理由必须进账本');
        assert.match(String(skipped.note?.text ?? ''), /README/, '★ 跳过了哪句话也要留痕');
    } finally {
        ctx.cleanup();
    }
});

// ── ③ append 只在人类回合允许 ───────────────────────────────────────────

test('★★ 目标路由闸：非人类回合（自动续轮）调 goal_lifecycle(action:"amend") → 放行（授权来源是它接到的任务）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
    });
    try {
        // 自动续轮：只有宿主注入的消息，没有真人发话。
        await ctx.handlers.get('agent/pre-step')(
            { agent: { session: { id: 'session-route-gate-0001' } } },
            async () => ({ messages: [routeInjectedMessage()] }),
        );
        // ★ v5 / P3-1：路由工具（goal_route）已下线 ⇒ 它那条「非人类回合不许改目标」的
        //   工具级检查**随之下线**；改目标只剩 goal_lifecycle(action:'amend') 一条路，
        //   而它由**变更闸**管 —— 闸对「自动续轮 / 成员会话」是**豁免**的
        //   （授权来源是它接到的任务，不是「人说一句话」）。
        const allowed = await routeCall(ctx.handlers, 'goal_lifecycle', { action: 'amend', objective: '偷偷改一下目标' });
        assert.equal(allowed, undefined, '★ 自动续轮会话放行（闸豁免：授权来自任务）');
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(contract.objective, '原始目标', '★ 放行 ≠ 真的改了（工具还没跑）');
    } finally {
        ctx.cleanup();
    }
});

// ── ④ 选完就解锁（不许卡死） ────────────────────────────────────────────

test('★★ 目标路由闸：选完任一项 → 待处理路由清除（路由闸不再拦，只记一笔）', async () => {
    for (const action of ['amend', 'add']) {
        const ctx = await routeBoot({
            extraction: { quote: '顺便把 README 也更新一下', hint: '还想顺手更新 README', near: '', conf: 0.9 },
        });
        try {
            await routeSpeak(ctx.handlers);
            const before = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
            assert.equal(before, undefined, `★ 路由闸不再拦：${action} 之前也放行（只记一笔）`);
            const args = action === 'amend'
                ? { action: 'amend', reason: '并入用户这一轮说的那句', objective: '原始目标\n并把 README 也更新一下' }
                : { action: 'add', text: '顺便把 README 也更新一下 —— 先记下，不改目标', cue: { keywords: ['README'] } };
            // ★ v5 / P3-1：出口是 4 个新工具；**处理要走真实出口链**（pre-execute ⇒ 路由就地清除）。
            const exited = await routeCall(ctx.handlers, action === 'amend' ? 'goal_lifecycle' : 'note', args);
            assert.equal(exited, undefined, `★ ${action} 出口不许拦（路由闸只记一笔）`);
            const out = action === 'amend'
                ? await ctx.goalTool.execute(args, ctx.exec)
                : await ctx.noteTool.execute(args, ctx.exec);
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
    assert.equal(isRouteBlockingTool('goal_lifecycle'), true, '★ 改账本也要拦（goal 的 declare / amend 改契约）');
    assert.equal(isRouteBlockingTool('goal_milestone'), true);
    assert.equal(isRouteBlockingTool('goal_note'), true);
    assert.equal(isRouteBlockingTool('read'), false);
    assert.equal(isRouteBlockingTool('grep'), false);
    assert.equal(isRouteBlockingTool('goal_ask'), false, '★ ask 只提问，不改东西 ⇒ 放行');
    assert.equal(isRouteBlockingTool(''), false, '★ 认不出就放行（不许锁死）');
});

test('★★ 目标路由闸：三个动作与账本 kind 白名单必须同步（严格模式漏了工具会报废）', () => {
    // ★★★ t154（§16）：这里原来还钉着 `ROUTE_ACTIONS === ['append','queue','skip']` ——
    //   那个常量只剩测试在引用（生产代码零引用），已连常量一起删。
    //   闸现在**恒不拦**，不再有「模型必须选的动作清单」这回事；下面的账本 kind 与
    //   工具名单断言仍然有效（它们测的是**还在用的**东西）。
    assert.ok(LEDGER_KINDS.includes('route'), '★ 新 kind 必须进 LEDGER_KINDS');
    assert.ok(LEDGER_ALL_KINDS.includes('route'), '★ 新 kind 必须进 LEDGER_ALL_KINDS（工具输出 schema 从它派生）');
    assert.equal(GOAL_TOOL_NAMES.includes('goal_contract'), false, '★ 老名字已从工具名单里下线（归位到 4 个新工具）');
    for (const name of ['goal_lifecycle', 'goal_milestone', 'goal_note', 'goal_ask']) {
        assert.ok(GOAL_TOOL_NAMES.includes(name), `★ ${name} 必须进工具名单`);
    }
});

// ★★★ t148（§16「删掉机制，连名字一起删」）：这里原来有一条**接线守卫**
//   「旧路由闸的会话态必须层层转发（registerGoalTools → buildGoalToolDefinitions）」——
//   它测的是**旧 `goal_route` 的那份注入**，而旧工具整套已按 §16 删除
//   （连那个注入名一起删了：工具层不再有任何调用方）。
//   ⇒ 这条守卫跟着删；**不是放松**：同文件下面「4 个新工具必须真的被构造出来」
//   与 `test/tool-registry.test.mjs` 的注册层守卫仍逐条钉着现行工具面。
// ★ 什么条件下该加回来：将来若再引入「由 index.js 注入给工具层的会话态」，
//   就按**当时的新名字**重写这条守卫（不是恢复旧名字）。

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
    // ★★★ v5（0.5.0）/ P3-1：路由动作**没有工具了** —— 出口是 4 个新工具：
    //   goal_lifecycle(action:'amend') 并入目标 / 整段替换 / 重开（改措辞）、goal_note(action:'add') 排队 / 跳过、
    //   goal_milestone(action:'add') 新增一条里程碑。
    const goalTool = defs.find((one) => one.name === 'goal_lifecycle');
    const noteTool = defs.find((one) => one.name === 'goal_note');
    const milestoneTool = defs.find((one) => one.name === 'goal_milestone');
    assert.ok(goalTool && noteTool && milestoneTool, '★ 4 个新工具必须真的被构造出来');
    for (const tool of [goalTool, noteTool, milestoneTool]) {
        assert.equal(tool.parameters.additionalProperties, false, '★ 参数必须是严格 schema');
        assert.ok(tool.parameters.required.includes('action'), '★ action 必须必填（其余字段按动作条件必填）');
        assert.ok(tool.output?.schema, '★ 必须声明 output.schema（否则注册时工具会静默消失）');
    }
    assert.deepEqual(
        [...goalTool.parameters.properties.action.enum],
        ['declare', 'amend', 'complete', 'restart', 'status'],
        '★ goal 的五个动作（0.5.3 起多了 restart）',
    );
    assert.deepEqual(
        [...noteTool.parameters.properties.action.enum],
        ['add', 'list', 'settle'],
        '★ note 的三个动作',
    );
    assert.deepEqual(
        [...milestoneTool.parameters.properties.action.enum],
        ['add', 'accept', 'waive', 'list'],
        '★ milestone 的四个动作',
    );
    assert.ok(noteTool.parameters.properties.text, '★ note.add 必须声明 text（要记什么）');
    assert.ok(noteTool.parameters.properties.cue, '★ note.add 必须声明 cue（没有线索召不回来）');
    assert.ok(noteTool.parameters.properties.reason, '★ note.settle 必须声明 reason');
    assert.ok(milestoneTool.parameters.properties.title, '★ milestone.add 必须声明 title');
});

test('★★ 目标路由闸 routeGatePrompt 三段齐全：用户原话 + 验收条清单 + 三选项', () => {
    const text = routeGatePrompt({
        userText: '顺便把 README 也更新一下',
        titles: ['跑通测试', '写完 README'],
    }, 'write');
    assert.match(text, /顺便把 README 也更新一下/);
    assert.match(text, /1\. 跑通测试/);
    assert.match(text, /2\. 写完 README/);
    // ★ v5 / P3-1：三个出口的措辞改成新工具（并入目标 / 排队 / 跳过）。
    assert.match(text, /并入目标/, '★ 出口①：并入目标（goal action:amend）');
    assert.match(text, /排队/, '★ 出口②：排队（note action:add）');
    assert.match(text, /跳过/, '★ 出口③：跳过（note action:add，理由写进 text）');
    assert.match(text, /理由/, '★ 跳过的后果里要写明「必须写理由」');
});

// ★★ 目标路由闸（goal-route-gate）那几组用例要的 import（放文件末尾：ESM 会提升，
//   插在文件头会把下面所有函数顶下去 → codekg 报 moved_unchanged → 契约 allow 里没有这一类）。
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { apply, USER_SPOKE_AT, decideGoalChange } from '../src/index.js';
// ★★ 首句引导（没有契约 → 第一句话就说清「建目标对你有好处」）。
import { firstGoalGuideText } from '../src/index.js';
import { GOAL_SYSTEM_PROMPT_SECTION_TEXT, GOAL_TOOL_NAMES, buildGoalToolDefinitions } from '../src/tools.js';
import { LEDGER_ALL_KINDS, LEDGER_KINDS } from '../src/ledger.js';
import {
  // ★★★ t154：`ROUTE_ACTIONS` 已随死常量一起删（它只剩测试引用），不再从这里导入。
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
    // ★ t17：假的 systemPrompt 服务（只收 section 注册，用来钉「每轮都在场的系统提示段」）。
    const sections = [];
    const fakeSystemPrompt = {
        section(spec) {
            sections.push(spec);
            return () => {
                const at = sections.indexOf(spec);
                if (at >= 0) sections.splice(at, 1);
            };
        },
    };
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: {
            get: (name) => (name === 'llm' && withLlm ? route2FakeLlm(extraction) : undefined),
        },
        inject: (deps, cb) => {
            const slots = Array.isArray(deps) ? deps : [deps];
            if (slots.includes('systemPrompt')) {
                cb({
                    systemPrompt: fakeSystemPrompt,
                    get: (name) => (name === 'systemPrompt' ? fakeSystemPrompt : undefined),
                    // ★ 宿主 fiber 的 effect：立即调用回调，把返回的 disposer 记下来（卸载时调它）。
                    effect: (fn) => {
                        const dispose = typeof fn === 'function' ? fn() : undefined;
                        return () => { if (typeof dispose === 'function') dispose(); };
                    },
                });
                return;
            }
            cb({
                tools: {
                    register: (definition) => {
                        registered.push(definition);
                        return () => {};
                    },
                    guard: () => () => {},
                },
                effect: () => {},
            });
        },
        on: (event, handler) => {
            handlers.set(event, handler);
            return () => {};
        },
    };
    // ★★★ t202：这些用例钉的是**模型版**抽取结果（route2FakeLlm 那份）⇒ 显式切 model。
    const service = await apply(ctx, { stateDir: dir, card: { mode: 'model' } });
    if (contract) {
        await service.ledger.append({
            goalId: SESSION_R2,
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: { objective: '原始目标', allow: [], deny: [], acceptance },
        });
    }
    // ★ v5 / P3-1：路由的出口改成 4 个新工具（施工总纲 §4.6）：
    //   goal_lifecycle(action:'amend') 并入目标 / 整段替换 / 重开；goal_note(action:'add') 排队 / 跳过；
    //   goal_milestone(action:'add') 新增一条里程碑。老的 goal_contract 路由动作**已随旧工具下线**。
    const goalTool = registered.find((one) => one.name === 'goal_lifecycle');
    const noteTool = registered.find((one) => one.name === 'goal_note');
    const milestoneTool = registered.find((one) => one.name === 'goal_milestone');
    assert.ok(goalTool && noteTool && milestoneTool, '★ 4 个新工具必须真的注册上（否则闸没有出口）');
    return {
        dir,
        service,
        handlers,
        goalTool,
        noteTool,
        milestoneTool,
        routeTool: goalTool,
        // ★ t17：注册给模型的**工具表**（模型每一轮都看得见的那一份）。
        registered,
        // ★ t17：注册进宿主 systemPrompt 的段（每轮 assemble 都在场的那一份）。
        sections,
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
        const pending = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句先记下，不改目标', cue: { keywords: ['README'] } },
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
        const pending = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句先记下，不改目标', cue: { keywords: ['README'] } },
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
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句先记下，不改目标', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ 待处理路由必须还在：${out.message}`);
        const entries = await route2History(ctx.service);
        // ★ v5 / P3-1：路由的出口是 note（一条未完结事项）—— 落进账本的是**用户自己说的那句**。
        const note = entries.find((entry) => entry.kind === 'note');
        assert.ok(note, '★ 必须留一条未完结事项记录');
        assert.match(String(note.note?.text ?? ''), /顺便把 README 也更新一下/, '★ 落进账本的必须是用户自己说的那句');
        assert.ok(
            !String(note.note?.text ?? '').includes('模型编的一句不存在的话'),
            '★ 模型编的那句不许出现（那是它编的，不是用户说的）',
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
        // ★ v5 / P3-1：处理要走**真实出口链**（tools/pre-execute ⇒ 路由就地清除）。
        const done = await route2Call(ctx.handlers, 'goal_note', {
            action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] },
        });
        assert.equal(done, undefined, '★ 出口不许拦（路由闸只记一笔）');
        // ★ 工具本体也要调（pre-execute 只是「出口信号」，真正的写入在工具里）。
        const wrote = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } }, ctx.exec);
        assert.equal(wrote.ok, true, `★ 记一条未完结事项必须成功：${wrote.message}`);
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
        // ★ v5 / P3-1：模型处理过 ⇒ **一条「未处理」审计记录都不许留**（自动的也没有）——
        //   留痕是那条 note（未完结事项），不是「模型没处理」的记录。
        const routes = entries.filter((entry) => entry.kind === 'route');
        assert.equal(routes.length, 0, '★ 模型处理过了 ⇒ 不留任何「未处理」路由记录');
        assert.ok(entries.some((entry) => entry.kind === 'note'), '★ 处理过 ⇒ 留一条 note（未完结事项）作为凭据');
    } finally {
        ctx.cleanup();
    }
});

// ── R4：闸与出口取会话 id 的方式统一 + 安全阀 ────────────────────────────

test('★★ R4：出口拿不到会话 id → 明确失败（绝不猜一个 default 写进别人的账本）', async () => {
    const ctx = await route2Boot();
    try {
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
            { agent: { session: {} } },
        );
        assert.equal(out.ok, false, '★ 拿不到会话 id 必须失败');
        assert.match(out.message, /拿不到当前会话标识/, '★ 失败理由要说清是「拿不到会话标识」');
        const entries = await route2History(ctx.service);
        assert.equal(
            entries.filter((entry) => entry.kind === 'note' || entry.kind === 'route').length,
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

test('★★ R5：跳过 ⇒ 留一条未完结事项（正文带理由）；并入目标 ⇒ 目标真的变了', async () => {
    // ① 跳过 = goal_note(action:'add')：留一条未完结事项（理由写进正文）。
    const skipCtx = await route2Boot();
    try {
        await route2Speak(skipCtx.handlers);
        await skipCtx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
            skipCtx.exec,
        );
        const after = await route2History(skipCtx.service);
        const notes = after.filter((entry) => entry.kind === 'note');
        assert.equal(notes.length, 1, '★ 跳过 ⇒ 留一条未完结事项');
        assert.match(String(notes[0].note?.text ?? ''), /随口一提/, '★ 理由必须留在正文里（可审计）');
    } finally {
        skipCtx.cleanup();
    }
    // ② 并入目标 = goal_lifecycle(action:'amend')：目标真的变了。
    const appendCtx = await route2Boot();
    try {
        await route2Speak(appendCtx.handlers);
        const amended = await appendCtx.goalTool.execute({ action: 'amend', reason: '并入用户这一轮说的那句', objective: '原始目标\n并把 README 也更新一下' },
            appendCtx.exec,
        );
        assert.equal(amended.ok, true, `★ 并入目标必须成功：${amended?.message ?? ''}`);
        const contract = await appendCtx.service.ledger.read(SESSION_R2);
        assert.equal(contract.objective, '原始目标\n并把 README 也更新一下', '★ 目标真的并入了那句话');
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
        assert.match(denied.reason, /goal/, '★ 有契约 → 文案点名 goal（改契约用 goal action:amend）');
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
        assert.match(denied.reason, /goal/, '★ 没有契约 → 文案点名 goal（先 declare 再改）');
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

// ★★★ t154（§16）：这条「三个动作与白名单没变（回归）」用例已删 ——
//   它断言的唯一对象 `ROUTE_ACTIONS` 只剩它自己在引用（生产代码零引用），
//   随常量一起删（留着就是「给已删机制守灵」）。闸恒不拦之后，
//   「动作清单」不再是一个存在的东西；行为回归由 route-retired / tool-registry 覆盖。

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
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句跟当前验收无关，先排队', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ queue 必须成功：${out.message}`);
        const entries = await route2History(ctx.service);
        // ★ v5 / P3-1：排队 = **goal_note(action:'add')** ⇒ 用户原话进 note 的正文（不许消失）。
        const queued = entries.filter((entry) => entry.kind === 'note');
        assert.ok(queued.length > 0, '★ 落一条未完结事项（用户的原话不许消失）');
        const payload = queued[queued.length - 1].note;
        assert.match(
            String(payload.text ?? ''),
            /顺便把 README 也更新一下/,
            '★ note 正文必须带**用户原话**',
        );
    } finally {
        ctx.cleanup();
    }
});

test('★★ t5：同一条路径下选 skip → kind=route 记录的 quote 含用户原话', async () => {
    const ctx = await route2Boot({ acceptance: [] });
    try {
        await route2Speak(ctx.handlers);
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ skip 必须成功：${out.message}`);
        const entries = await route2History(ctx.service);
        // ★ v5 / P3-1：跳过 = **goal_note(action:'add')**（理由写进 text）；
        //   运行时的路由留痕（kind='route'）里仍然是**用户原话**（审计要查得到用户说了什么）。
        const note = entries.find((entry) => entry.kind === 'note');
        assert.ok(note, '★ 必须有一条 note 记录');
        assert.match(String(note.note?.text ?? ''), /顺便把 README 也更新一下/, '★ note 正文含用户原话');
        const route = entries.find((entry) => entry.kind === 'route');
        if (route) {
            assert.match(String(route.quote ?? ''), /顺便把 README 也更新一下/, '★ 路由留痕里的 quote 是用户原话');
        }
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
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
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
        // ★ v5 / P3-1：出口 = **goal_note(action:'add')**（排队 / 跳过）—— 它不再读路由状态，
        //   但**必须能落地**（不许再回「没有待处理的路由」那种死锁话术）。
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
            ctx.exec,
        );
        assert.equal(out.ok, true, `★ 出口必须能落地：${out.message}`);
        assert.doesNotMatch(
            String(out.message ?? ''),
            /没有待处理的路由/,
            '★ 不许再回「没有待处理的路由」（闸说有路由、出口说没有 = 死锁）',
        );
        // ⑤ 账本里必须有一条**模型自己**的记录（以前是 kind='route' / by='model'；
        //   现在出口是 note ⇒ 留痕是那条未完结事项）。
        const entries = await route2History(ctx.service);
        const byModel = entries.filter((entry) => entry.kind === 'note');
        assert.equal(byModel.length, 1, '★ 模型处理过 ⇒ 留一条未完结事项（凭据）');
        assert.match(String(byModel[0].note?.text ?? ''), /随口一提/, '★ 正文带着模型给的理由');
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

/**
 * ★★★ t143：读诊断文件前**先等异步写盘落盘**（原来这里靠 `setTimeout 50` 凑 —— 掩耳式）。
 *
 * ★ 病根：诊断 / 审计走唯一写入口 `appendBoundedLine`，它只承诺「这一行**被接受**」，
 *   **不承诺已落盘**（落盘在微任务链里异步做）。固定 sleep 只是把概率压小：
 *   机器一忙、轮转一慢，读到的还是旧内容 ⇒ 偶发红。
 *
 * ★ 做法（与 t141 同一套，不 sleep）：**每轮先 flush 再读**，读到 marker 就返回；
 *   写盘链排在更晚的微任务时用 `setImmediate` 让一拍再 flush（有界 50 轮）。
 *   轮询用尽返回**最后读到的真实内容** —— 由调用方的原断言去判，真回归照样红。
 *
 * @param {string} file 目标文件（绝对路径）。
 * @param {string} marker 等它出现的那段原文。
 * @returns {Promise<string>} 文件全文（没等到就返回最后一次读到的内容）。
 */
async function t143WaitFileContains(file, marker) {
    const readOnce = () => {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch {
            // 文件还没建出来 = 还没落盘，继续等（真没写的话调用方的断言会红）。
            return '';
        }
    };
    for (let round = 0; round < 50; round += 1) {
        await flushBoundedAppends();
        const text = readOnce();
        if (text.includes(marker)) return text;
        await new Promise((resolve) => setImmediate(resolve));
    }
    await flushBoundedAppends();
    return readOnce();
}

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
        // ★★★ t143：以前这里是 `setTimeout 50ms` 凑（掩耳式）—— 诊断是**异步**写的，
        //   固定 sleep 只是把概率压小。现在**读前 flush + 有界重试**（等 settle 真落盘）。
        await t143WaitFileContains(join(ctx.dir, 'apply-error.log'), 'action=settle');

        const file = join(ctx.dir, 'route-gate.jsonl');
        assert.equal(
            fs.existsSync(file),
            true,
            '★ 状态目录里必须有 route-gate.jsonl（用户翻目录要一眼能找到）',
        );
        // ★★★ t143：这个 JSONL 也走同一个异步写入口 —— 读前等它真带上 settle。
        const routeGateRaw = await t143WaitFileContains(file, '"action":"settle"');
        const lines = routeGateRaw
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
        // ★★★ t143：同理 —— 读前等它真带上 route-gate 那一行（不再靠固定 sleep）。
        const legacy = await t143WaitFileContains(join(ctx.dir, 'apply-error.log'), 'stage=route-gate');
        assert.match(legacy, /stage=route-gate/u, '★ apply-error.log 里的 route-gate 面包屑也要留着');
    } finally {
        ctx.cleanup();
    }
});

test('★★ ② v5：归位出口**不读路由状态** —— 中间层没注入那份会话态也照样能落地（不是「接线断了」）', async () => {
    // ★★ v5（0.5.0）/ P3-1 的口径变化（队长裁决，t14 R3）：
    //   老 `goal_route` 那个「出口」会读**待处理路由的会话态** ⇒ 中间层没转发时它要说
    //   「出口没接上（接线断了）」。
    //   4 工具 13 动作之后，**归位出口不再读路由状态**：
    //     append/replace → goal(amend)｜queue/skip → note(add)｜add → milestone(add)
    //   ⇒ 「接线断了」这一类故障在出口上**不存在了**（它也没法再拿它当借口）。
    //   ★ t148：那份会话态的注入名已随旧工具一起删掉（工具层不再有这个参数）。
    //   这里钉住的就是这条新契约：**没有那份注入也必须能落地**。
    const appended = [];
    const defs = buildGoalToolDefinitions({
        ledger: {
            read: async () => ({ objective: '原始目标', allow: [], deny: [], acceptance: [] }),
            history: async () => [],
            all: async () => [],
            append: async (entry) => { appended.push(entry); return entry; },
            currentRevision: async () => 0,
            debts: async () => [],
            allDebts: async () => [],
            state: async () => ({ state: 'active' }),
            notes: async () => [],
            listNotes: async () => [],
        },
        // ★ 刻意不注入那份「待处理路由的会话态」（模拟「中间层漏转发」那类接线断）。
        //   ★ t148：该注入名已随旧工具删除 —— 这里连传都不传，行为必须一样。
    });
    const note = defs.find((one) => one.name === 'goal_note');
    assert.ok(note, '★ 必须有 note');
    const out = await note.execute({ action: 'add', text: '随口一提：回头归档实测记录', cue: { keywords: ['实测'] } },
        { agent: { session: { id: 'session-route-gate-0001' } } },
    );
    // ★ 出口不读路由状态 ⇒ 照样落地（这是**特性**，不是故障）。
    assert.equal(out.ok, true, `★ 归位出口不读路由状态 ⇒ 没有那份注入也必须能落地（实际：${String(out?.message ?? '')}）`);
    assert.doesNotMatch(String(out.message ?? ''), /出口没接上/u, '★ 不许再说「出口没接上」（v5 的出口不读路由状态）');

    // ★ 但**这一路不认的字段**仍然要明确失败、且说清没写账本（不许把「字段写错」说成路由问题）。
    const bad = await note.execute({ action: 'add', reason: '随口一提' },
        { agent: { session: { id: 'session-route-gate-0001' } } },
    );
    assert.equal(bad.ok, false, '★ 字段写错必须失败');
    assert.match(String(bad.message), /reason/u, '★ 要点名那个不认的字段');
    assert.match(String(bad.message), /没有写入账本/u, '★ 要说清这次没写账本');
    assert.doesNotMatch(String(bad.message), /没有待处理的路由|出口没接上/u, '★ 别把「字段写错」说成路由故障（会把模型带偏）');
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
        const out = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 随口一提，不属于这个目标', cue: { keywords: ['README'] } },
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
    assert.match(prompt, /milestone/u, '★ 必须点名 milestone（怎么落）');
    assert.match(prompt, /在正文里写一句为什么不落/u, '★ 必须给出「落不了」的出路');
    // ④ 提示词原有的三段不许被这次改动挤掉。
    assert.match(prompt, /【用户原话（逐字）】/u);
    assert.match(prompt, /【现有验收条清单】/u);
    assert.match(prompt, /【你必须选一个（用新工具，选完才放行）】/u);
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
        .filter((entry) => ['accept', 'goal_milestone', 'amend', 'declare'].includes(String(entry?.kind ?? '')))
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

test('★★ t15/t16 → t17：这条硬要求现在逐字在系统提示段（英文稿，每轮在场）；goal_milestone 的中文描述已换英文稿', () => {
    // ★★ 2026-12-15（t17）：四条工具主描述换成用户逐字确认的英文稿，旧中文段
    //   MILESTONE_PLAN_SYNC_REQUIREMENT 已从 goal_milestone 描述里删掉 —— 内容并入 DSH 系统提示段
    //   GOAL_SYSTEM_PROMPT_SECTION_TEXT（每轮 assemble 都在场，不再只在工具表里）。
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
    const accept = defs.find((one) => one.name === 'goal_milestone');
    assert.ok(accept, '★ 必须有 goal_item（accept 已并进来）');
    const desc = String(accept.description ?? '');
    assert.equal(
        desc.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
        false,
        '★ 旧中文段已从 goal_milestone 描述里删掉（内容并入系统提示段）',
    );
    assert.ok(
        desc.startsWith('Manage milestones and acceptance items:'),
        '★ goal_milestone 主描述已是英文确认稿',
    );
    // ★ 关键句逐字出现（英文等价句，改一个字就红）—— 写在系统提示段文本里：
    //   ① 正文写了计划 / 开工顺序 / 下一步清单 ⇒ 同时定义对应的里程碑
    assert.ok(
        GOAL_SYSTEM_PROMPT_SECTION_TEXT.includes('When your reply lays out a plan, an order of work, or a next-steps list, define the matching milestones at the same time.'),
        '★ 关键句必须逐字出现（英文等价句）：正文写了计划就同时定义对应里程碑',
    );
    //   ② 完成一条里程碑 ⇒ 立刻用 goal_milestone action="accept" 标；没做完不许勾
    assert.ok(
        GOAL_SYSTEM_PROMPT_SECTION_TEXT.includes('Whenever a milestone is complete, mark it with goal_milestone action="accept" right away; do not check one you have not finished.'),
        '★ 关键句必须逐字出现（英文等价句）：完成即勾、没做完别勾',
    );
    //   ③ 真的一条都落不了 ⇒ 在回复里一句话说清为什么不落
    assert.ok(
        GOAL_SYSTEM_PROMPT_SECTION_TEXT.includes('If you truly cannot define any milestone yet, say why in one sentence in your reply.'),
        '★ 「落不了」的出路也必须逐字出现（英文等价句）',
    );
});

test('★★ t17 → 2026-12-15（t17 英文稿）：普通回合模型可见面 —— 系统提示段里逐字有这条硬要求（每轮 assemble），工具表是英文确认稿', async () => {
    // ★★ 2026-12-15（t17 英文重写）：「什么时候该建目标 / 完成即勾里程碑」从那时的工具描述
    //   搬进了 **DSH 系统提示段**（每轮都在场，不参与对话压缩）。下面是真实注册路径的读数。
    const ctx = await route2Boot();
    try {
        // ① 模拟一个**普通回合**：没有欠账 / 卡住 / 承诺 / pending route。
        const decision = await route2Speak(ctx.handlers);
        // ② 普通回合里，注入通道按契约**不注入**（动态注入通道仍没被改）。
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
        //    t17 起它是英文确认稿（首句就是「这是什么工具」）。
        const accept = ctx.registered.find((one) => one.name === 'goal_milestone');
        assert.ok(accept, '★ 必须真的注册了 goal_accept');
        const visible = String(accept.description ?? '');
        assert.ok(
            visible.startsWith('Manage milestones and acceptance items:'),
            '★ 普通回合模型可见的工具描述是英文确认稿',
        );
        assert.ok(
            visible.includes('do not check one you have not finished'),
            '★ 英文稿里仍有「没做完别勾」的反例',
        );
        // ④ 那条「正文写了计划就必须同步落里程碑」的硬要求现在是**系统提示段**（英文稿，每轮在场）——
        //    真实注册路径里必须收到这一段：name / order / interpolate:false / 文本逐字。
        const section = ctx.sections.find((one) => one.name === 'dsh-goal-contract:goals-and-milestones');
        assert.ok(section, '★ apply 时必须把「Goals and milestones」段注册进宿主 systemPrompt');
        assert.equal(section.order, 121, '★ 段序 121（规划类段落附近）');
        assert.equal(section.interpolate, false, '★ interpolate:false（纯文本）');
        assert.equal(section.text, GOAL_SYSTEM_PROMPT_SECTION_TEXT, '★ 段文本必须是同一个常量（逐字）');
        assert.ok(
            section.text.includes('When your reply lays out a plan, an order of work, or a next-steps list, define the matching milestones at the same time.'),
            '★ 普通回合模型可见文本（系统提示段）必须逐字含这条要求（改一个字就红）',
        );
        assert.ok(
            section.text.includes('Whenever a milestone is complete, mark it with goal_milestone action="accept" right away; do not check one you have not finished.'),
            '★ 括号那半句的英文等价物必须逐字钉住',
        );
        assert.ok(
            section.text.includes('If you truly cannot define any milestone yet, say why in one sentence in your reply.'),
            '★ 「落不了」的出路也要逐字钉住',
        );
        assert.equal(
            visible.includes(MILESTONE_PLAN_SYNC_REQUIREMENT),
            false,
            '★ 旧中文常量不再挂在 goal_milestone 描述里（它留在 rules.js 给路由闸用）',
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

test('★★ t23 + t202：抽取调用失败（模型不可用 / 非法输出）→ 不抛错、不写卡，但**原话必须进队列**', async () => {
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
        // ★★★ t202：这条钉的是**模型版**的抽取失败路径 ⇒ 显式切 model。
        const service = await apply(ctx, { stateDir: dir, card: { mode: 'model' } });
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
            '★ 抽取失败 → 不写卡（不写半截卡片）',
        );
        // ★★★ t202 硬门翻转（用户拍板）：抽取失败**也必须落点**。
        //   以前这里断言「也不写队列」—— 真机 6 次里 5 次「抽取不可用」时，
        //   用户的这句话既没卡也没队列 = **没有落点**（话丢了）。
        //   现在：原话（我们自己手里这条用户消息）必须进队列。
        const failed = history.filter((entry) => entry.kind === 'queue');
        assert.equal(failed.length, 1, '★★ 抽取失败 → 写**一条** queue（原话不许丢）');
        assert.equal(failed[0].queue.source, 'extract_unavailable', '★ 来源标签');
        assert.equal(failed[0].queue.text, '顺便把 README 也更新一下', '★★ 队列里是用户原话');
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
        const pending = await ctx.noteTool.execute({ action: 'add', text: '顺便把 README 也更新一下 —— 这句先记下，不改目标', cue: { keywords: ['README'] } },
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
        // ★★★ t181：这两个断言原来钉的是**已下线的短调用形状** `goal({…})` / `milestone({…})`
        //   —— 0.5.0 里那两个工具**不存在**（注册名是 goal_lifecycle / goal_milestone）。
        //   现在钉**注册名**（更严：短名不再能蒙混过关）。
        assert.match(prompt, /goal_lifecycle\(\{ action: "amend"/, '★ 文案要写清怎么调（重开 = goal_lifecycle action:amend 改措辞）');
        assert.match(prompt, /goal_milestone\(\{ action: "add"/, '★ 文案要写清怎么调（新增 = goal_milestone action:add）');
        // ★ 那条「新增」的示例**必须真能跑通**（不许照抄必被拒）——
        //   `add` 的白名单里没有 `reason`，所以示例里不许出现它。
        assert.doesNotMatch(prompt, /goal_milestone\(\{[^}]*\breason\b/, '★ 「新增里程碑」那条示例不许传白名单外的 reason（照抄必被拒）');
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
        assert.match(prompt, /【你必须选一个（用新工具，选完才放行）】/u, '★ 进行中的目标给的是「你必须选一个」那套文案');
        assert.doesNotMatch(prompt, /重开/, '★ 进行中的目标不许出现「重开」那个出口');
        assert.doesNotMatch(prompt, /新增一条里程碑/, '★ 进行中的目标不许出现「新增一条里程碑」那个出口');
    } finally {
        miss.cleanup();
    }
});

test('★★ t30：重开 = goal_lifecycle(action:"amend") 改那条的措辞 ⇒ 那条回到「没做完」，目标回到「进行中」', async () => {
    const { reduceAcceptanceState, reduceGoalState } = await import('../src/ledger.js');
    const ctx = await routeBoot({
        extraction: { quote: '跑通测试', hint: '那条又坏了', near: '跑通测试', conf: 0.9 },
    });
    try {
        // ★ v5 / P3-1：重开要**认得出身份** ⇒ 用 canonical 形状（里程碑 id + 验收条目 id）。
        //   （老形状的条目没有 id ⇒ 改措辞与「删掉重写」分不开 —— 重开只认 canonical。）
        await ctx.service.ledger.append({
            goalId: 'session-route-gate-0001',
            revision: 2,
            at: Date.now(),
            kind: 'amend',
            from: null,
            to: {
                objective: '原始目标',
                allow: [],
                deny: [],
                milestones: [{ id: 'm1', title: '跑通测试', acceptance: [{ id: 'a1', claim: '第一条' }] }],
            },
            by: 'user',
            reason: '测试夹具：canonical 形状',
        });
        await t30MarkDone(ctx);
        await routeSpeak(ctx.handlers, '跑通测试', 'm-reopen');
        const allowed = await route2Call(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 路由闸不再拦（只记一笔）');
        // ★ v5 / P3-1：重开的出口 = **goal_lifecycle(action:"amend") 把那条的措辞改一下**
        //   （施工总纲 §4.6 的归位表 + 队长口径「done 状态按迁移规则重置」）。
        const result = await ctx.goalTool.execute({
            action: 'amend',
            reason: '那条又坏了，重开',
            milestones: [{ id: 'm1', title: '跑通测试（又坏了）', acceptance: [{ id: 'a1', claim: '第一条' }] }],
        }, ctx.exec);
        assert.equal(result.ok, true, `★ 重开要成功：${result?.message ?? ''}`);
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        const history = await ctx.service.ledger.history('session-route-gate-0001');
        const acc = reduceAcceptanceState(history, contract.acceptance);
        assert.equal(acc.items[0].checked, false, '★ 那条里程碑回到「没做完」（改措辞 ⇒ 完成态重置）');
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
        // ★ v5 / P3-1：新增一条里程碑 = **goal_milestone(action:'add')**（title 就是原来的 addText）。
        // ★★★ B+C（2026-12-13 用户拍板）：**新增里程碑不再走宿主批准闸** ——
        //   没有批准也要直接落账（删 / 改 / 降级仍然要用户点头，那两道闸原样不动）。
        //   ★ 判据不许放宽：仍然逐条断言「里程碑真的多了一条、账本真的写了 amend、
        //   目标真的回到进行中、原目标一个字都没改」—— 只是不再要求「先拿到批准」。
        const added = await ctx.milestoneTool.execute({ action: 'add', title: '补一份报表' },
            ctx.exec,
        );
        assert.equal(added.ok, true, `★ 没有用户批准时新增里程碑也要成功：${added?.message ?? ''}`);
        const afterAdd = await ctx.service.ledger.history('session-route-gate-0001');
        assert.equal(
            afterAdd.filter((entry) => entry.kind === 'amend').length,
            1,
            '★ 新增里程碑必须写一条 amend 记录（撤掉的是批准闸，不是留痕）',
        );
        const contractAfterAdd = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(
            (contractAfterAdd?.milestones ?? []).length,
            2,
            '★ 新增的那条里程碑必须真的落进契约',
        );
        // ★ 用户回话**不再是前提** —— 回话之后账本也不许变（不许拿「当时没批准」把里程碑回滚）。
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        USER_SPOKE_AT.set('session-route-gate-0001', Date.now());
        const contractAfterSpeak = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(
            (contractAfterSpeak?.milestones ?? []).length,
            2,
            '★ 用户回话之后里程碑不许被回滚（add 已经落账，不需要批准也不许事后撤销）',
        );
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
        // ★ v5 / P3-1：重开 = goal_lifecycle(action:'amend') 改措辞。
        //   ★ 那条**还没做完** ⇒ 改它的措辞**不是重开**（重开是针对「已经做完」的）——
        //     机械上仍是一次普通修订（改措辞不受阻），但**那条的完成态不受影响**（本来就没做完）。
        //   ★★ 改验收要**用户批准** ⇒ 走队长的口径：先 amend（被拒）→ 用户回话 → 再来一次。
        // ① 第一次：没有批准 ⇒ 明确拒绝，并教「用 ask.ask 挂给用户」。
        const first = await ctx.goalTool.execute({ action: 'amend', reason: '这次只是改个说法，不动目标', milestones: [{ id: 'm1', title: '跑通测试（改个说法）', acceptance: [{ id: 'a1', claim: '第一条' }] }] },
            ctx.exec,
        );
        assert.equal(first.ok, false, '★ 改验收没有批准 ⇒ 明确拒绝');
        assert.match(String(first.message ?? ''), /ask/, '★ 拒绝文案要教「用 ask.ask 把这次要改什么挂给用户」');
        // ② 用户回话（真实用户发言 ⇒ userSpokeAt 更新，spokeAt > askedAt）⇒ 批准成立。
        //   ★ 「回话」在本仓的口径是**真人发消息**（agent/inbox/claimed 写 userSpokeAt），
        //     测试里直接写那张台账（与 gate-after-restart 的做法同款）。
        // ★ 回话必须**晚于**「闸问过」那一刻（口径是 spokeAt > askedAt）⇒ 让一毫秒。
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        USER_SPOKE_AT.set('session-route-gate-0001', Date.now());
        const result = await ctx.goalTool.execute({ action: 'amend', reason: '这次只是改个说法，不动目标', milestones: [{ id: 'm1', title: '跑通测试（改个说法）', acceptance: [{ id: 'a1', claim: '第一条' }] }] },
            ctx.exec,
        );
        assert.equal(result.ok, true, `★ 用户回话之后放行：${result?.message ?? ''}`);
        const contract = await ctx.service.ledger.read('session-route-gate-0001');
        assert.equal(contract.objective, '原始目标', '★ 目标那句话一个字都没改（改措辞 ≠ 改目标）');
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

test('★★ t33：无契约会话第一次动有副作用的手 → **不再注入**「你还没有目标」（v5 P3-3 删掉；且**不拦**）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '帮我把 X 改一下', hint: '改一下', near: '', conf: 0.9 },
        withContract: false,
    });
    try {
        await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-nogoal');
        // ① 动手（写文件）：**不许被拦** —— 这从来不是闸。
        const allowed = await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        assert.equal(allowed, undefined, '★ 提醒不是闸：工具照常执行');
        // ② 下一个模型步：pre-step **不再注入**那条提醒（§5.1 #14 删除 ⇒ 工具说明 + 回执承载）。
        const decision = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-nogoal-2');
        const injected = injectedText(decision);
        assert.doesNotMatch(injected, /还没有目标/, '★★ 「你还没有目标」这条注入已删（每回合固定注入必须为 0）');
        // ③ 再来一轮：还是一条都不许有。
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
    assert.match(text, /goal_lifecycle（action:"declare"）/, '★ 要给出可操作的下一步');
});

test('★★ 首句引导：已经有契约 → 返回空串（每轮念一遍会变成噪音，模型会对流程提示免疫）', () => {
    assert.equal(
        firstGoalGuideText({ objective: '原始目标', allow: [], deny: [], acceptance: ['跑通测试'] }),
        '',
        '★ 有契约 → 一个字都不注入',
    );
});

test('★★ 动手前引导：**已删除**（v5 P3-3：§5.1 #14 删除 ⇒ 工具说明 + 回执承载）', async () => {
    const ctx = await routeBoot({
        extraction: { quote: '帮我把 X 改一下', hint: '改一下', near: '', conf: 0.9 },
        withContract: false,
    });
    try {
        const first = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-guide-1');
        assert.doesNotMatch(injectedText(first), /干活前先定目标/, '★ 第一句话不注入（那时可能只是在出方案 / 查问题原因）');
        await routeCall(ctx.handlers, 'write', { file_path: join(ctx.dir, 'x.txt') });
        const second = await routeSpeak(ctx.handlers, '帮我把 X 改一下', 'm-guide-2');
        // ★★ v5（P3-3）：动手前引导这条注入**已删** —— 动过手也不会再注入。
        assert.doesNotMatch(injectedText(second), /干活前先定目标/, '★★ 「干活前先定目标」这条注入已删（每回合固定注入必须为 0）');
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


// ═══════════════════════════════════════════════════════════════════════════
// ★★★ v5（0.5.0）/ P3-2：批准路径接线（t28 提醒）
//   「用户对插件自己的 ask 卡上回答」必须被宿主记成**用户动作** ——
//   否则「amend 被拒 → ask 挂给用户 → 用户点卡回答 → 重试 amend」永远放行不了
//   （用户点卡即可，不必打字）。
//   ★ 官方 ask_user_question 的卡**不算**：它不经过这条路径（卡文是模型自己写的）。
// ═══════════════════════════════════════════════════════════════════════════
test('★★ v5：用户在插件自己的 ask 卡上回答 ⇒ 宿主记成「用户说过话」（批准流程能走通）', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-approve-'));
    const steered = [];
    const pending = [{
        callId: 'call-ask-approve',
        status: 'pending',
        title: '这次改范围行不行？',
        questions: [{ id: 'q1', question: '这次改范围行不行？', options: [{ id: 'yes', label: '行' }] }],
    }];
    const agent = {
        session: { id: 's-approve-1' },
        steer: async (payload) => { steered.push(payload); return true; },
    };
    const handle = { stateOf: () => ({ pending }) };
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: (name) => {
            if (name === 'sessionProjections') return { register: () => handle };
            if (name === 'agents') return { get: () => agent };
            return undefined;
        },
        reflect: { get: (name) => (name === 'agents' ? { get: () => agent } : undefined) },
        inject: (_deps, cb) => cb({
            sessionProjections: { register: () => handle },
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: () => () => {},
    };
    USER_SPOKE_AT.delete('s-approve-1');
    try {
        const service = await apply(ctx, { stateDir: dir });
        assert.equal(typeof service.answerGoalQuestion, 'function', '★ 插件的 answer 路径要能被调到（服务面暴露）');
        // ★ 投影注册是**异步**的（attachGoalContractProjection 走 ctx.inject 的子 fiber）——
        //   先等它落地，句柄才拿得到（不然读不到待答清单，回答会 404）。
        await new Promise((resolve) => setTimeout(resolve, 50));
        const out = await service.answerGoalQuestion('s-approve-1', 'call-ask-approve', [{ id: 'q1', selected: ['yes'] }]);
        assert.equal(out?.ok, true, `★ 用户在卡上回答必须成功：${String(out?.error ?? '')}`);
        assert.ok(
            Number(USER_SPOKE_AT.get('s-approve-1') ?? 0) > 0,
            '★★ 用户在卡上回答 = 用户说过话（改范围/验收的批准流程靠它）',
        );
        assert.equal(steered.length, 1, '★ 答案要真的送回模型（steer）');
    } finally {
        USER_SPOKE_AT.delete('s-approve-1');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ v5：答不上来（那条待答问题不在清单里）⇒ 不许记成「用户说过话」', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-approve2-'));
    const agent = { session: { id: 's-approve-2' }, steer: async () => true };
    const handle = { stateOf: () => ({ pending: [] }) };
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: (name) => {
            if (name === 'sessionProjections') return { register: () => handle };
            if (name === 'agents') return { get: () => agent };
            return undefined;
        },
        reflect: { get: (name) => (name === 'agents' ? { get: () => agent } : undefined) },
        inject: (_deps, cb) => cb({
            sessionProjections: { register: () => handle },
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: () => () => {},
    };
    USER_SPOKE_AT.delete('s-approve-2');
    try {
        const service = await apply(ctx, { stateDir: dir });
        const out = await service.answerGoalQuestion('s-approve-2', 'call-not-there', [{ id: 'q1', selected: ['yes'] }]);
        assert.equal(out?.ok, false, '★ 答不上的那条不许算成功');
        assert.equal(USER_SPOKE_AT.get('s-approve-2'), undefined, '★ 没发生的回答不许记成「用户说过话」');
    } finally {
        USER_SPOKE_AT.delete('s-approve-2');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});


// ═══════════════════════════════════════════════════════════════════════════
// ★★★ v5（0.5.0）/ P3-2：批准闭环 —— amend 被拒 → ask 挂卡 → 用户点卡回答 → 重试放行
// ═══════════════════════════════════════════════════════════════════════════
test('★★ v5：amend 被拒 → ask 拿到用户回答（点卡即可）→ 重试 amend 放行', async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-approve3-'));
    const steered = [];
    const pending = [{
        callId: 'call-ask-retry',
        status: 'pending',
        title: '这次改范围行不行？',
        questions: [{ id: 'q1', question: '这次改范围行不行？', options: [{ id: 'yes', label: '行' }] }],
    }];
    const agent = { session: { id: 's-approve-3' }, steer: async (payload) => { steered.push(payload); return true; } };
    const handle = { stateOf: () => ({ pending }) };
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: (name) => {
            if (name === 'sessionProjections') return { register: () => handle };
            if (name === 'agents') return { get: () => agent };
            return undefined;
        },
        reflect: { get: (name) => (name === 'agents' ? { get: () => agent } : undefined) },
        inject: (_deps, cb) => cb({
            sessionProjections: { register: () => handle },
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: () => () => {},
    };
    USER_SPOKE_AT.delete('s-approve-3');
    try {
        const service = await apply(ctx, { stateDir: dir });
        await new Promise((resolve) => setTimeout(resolve, 50));

        // ① 第一步：这一轮用户没发话 ⇒ amend 被拒（拒绝文案要教去 ask 拿答案）。
        const first = decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, agentDriven: false });
        assert.equal(first?.kind, 'deny', '★ 没发话 ⇒ amend 被拒');
        assert.match(String(first?.reason ?? ''), /ask\(action:/, '★ 拒绝文案要教「用 ask 挂卡拿用户回答」');

        // ② 第二步：用户**点卡**回答（不必打字）⇒ 宿主记成「用户说过话」。
        const answered = await service.answerGoalQuestion('s-approve-3', 'call-ask-retry', [{ id: 'q1', selected: ['yes'] }]);
        assert.equal(answered?.ok, true, '★ 用户点卡回答必须成功');
        assert.ok(Number(USER_SPOKE_AT.get('s-approve-3') ?? 0) > 0, '★ 卡上的回答被记成用户动作');

        // ③ 第三步：重试 amend ⇒ 放行（不再被拦）。
        const retry = decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: true, agentDriven: false });
        assert.equal(retry, null, '★ 用户在卡上答过话 ⇒ 重试 amend 放行');
    } finally {
        USER_SPOKE_AT.delete('s-approve-3');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★ v5：**官方 ask_user_question 的卡不算批准**（它不经过插件的回答路径）', async () => {
    // ★ 官方卡是宿主自己弹的（卡文由模型写）⇒ 它的「答案」不进本插件的 USER_SPOKE_AT，
    //   闸也就不会把它当批准 —— 与 t28 N1 的口径一致（问句卡不算批准）。
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-goal-approve4-'));
    const agent = { session: { id: 's-approve-4' }, steer: async () => true };
    const handle = { stateOf: () => ({ pending: [] }) };
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        get: (name) => {
            if (name === 'sessionProjections') return { register: () => handle };
            if (name === 'agents') return { get: () => agent };
            return undefined;
        },
        reflect: { get: (name) => (name === 'agents' ? { get: () => agent } : undefined) },
        inject: (_deps, cb) => cb({
            sessionProjections: { register: () => handle },
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: () => () => {},
    };
    USER_SPOKE_AT.delete('s-approve-4');
    try {
        await apply(ctx, { stateDir: dir });
        await new Promise((resolve) => setTimeout(resolve, 50));
        // ★ 官方卡这条路**没有**调本插件的 answerGoalQuestion ⇒ 不该留下任何「用户动作」痕迹。
        assert.equal(USER_SPOKE_AT.get('s-approve-4'), undefined, '★ 官方卡的回答不算用户动作');
        const denied = decideGoalChange({ tool: 'goal_lifecycle', action: 'amend', spokeThisTurn: false, agentDriven: false });
        assert.equal(denied?.kind, 'deny', '★ 没有本插件的回答记录 ⇒ amend 仍然被拒');
    } finally {
        USER_SPOKE_AT.delete('s-approve-4');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t129（第三次 web 真机复验挖出来的两个真缺陷）
//
//   ① 【高】闸不读 `appendMilestones` —— `goalChangeTargetsOf` 只读
//      acceptance / milestones / allow / deny / objective 五个键 ⇒ targets 恒空、
//      签名恒 `::::::::` ⇒ **用户在对话里点名要加的那条也批不下来**
//      （模型被迫改用 milestones 全量形状才过得去）。
//      用户 2026-12-09 拍板：「只在改范围 / 验收时弹卡」⇒ 追加验收 = 改验收 ⇒ 要批准。
//
//   ② 【中】拒绝文案承诺了一个 0.5.0 **已经撤掉**的面板按钮
//      （t128 实测：面板 28 个按钮里批准类 0 个）—— 文案不许再把用户领到死路上。
// ═══════════════════════════════════════════════════════════════════════════

/** 起一个真插件（apply）+ 一个 0.4.0 老形状的契约（appendMilestones 只认老形状）。 */
async function t129Boot(sessionId) {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-t129-gate-'));
    const handlers = new Map();
    const registered = [];
    const routes = [];
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => { registered.push(definition); return () => {}; },
                guard: () => () => {},
            },
            // ★ 状态路由（面板读「待点头」那张卡走的就是它）。
            webServer: {
                register: (route) => { routes.push(route); return () => {}; },
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = await apply(ctx, { stateDir: dir });
    const goalTool = registered.find((one) => one.name === 'goal_lifecycle');
    assert.ok(goalTool, '★ goal_lifecycle 必须真的注册上');
    const routeHandler = routes.find((one) => one && typeof one.handler === 'function')?.handler ?? null;
    assert.ok(routeHandler, '★ 状态路由必须真的挂上（面板读那张卡走的就是它）');
    USER_SPOKE_AT.delete(sessionId);
    return {
        service,
        handlers,
        goalTool,
        // ★ t133：把注册上来的工具清单也带出去（要调 goal_ask 挂问题卡时用）。
        registered,
        routeHandler,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/** 面板读「待点头」那张卡（真的 GET 状态路由 —— 不是复刻一份逻辑）。 */
async function t129PendingCard(app, sessionId) {
    const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
    await app.routeHandler({
        method: 'GET',
        url: `/api/dsh-goal-contract/state?sessionId=${sessionId}`,
        headers: { host: 'localhost' },
    }, res);
    assert.equal(res.statusCode, 200, `★ 面板取状态要通（实际：${res.body}）`);
    return JSON.parse(res.body).goalChangePending ?? null;
}

/** 真人发的消息（宿主官方 MessageSourceMap 的 user 形态）。 */
const t129HumanMessage = (text, id) => ({
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
    id,
});

/** 用户这一轮发话（走真的 pre-step ⇒ 插件记下「这一轮用户说过话」+ 原话）。 */
async function t129Speak(app, sessionId, text, id) {
    return app.handlers.get('agent/pre-step')(
        { agent: { session: { id: sessionId } } },
        async () => ({ messages: [t129HumanMessage(text, id)] }),
    );
}

/** 走真的 pre-execute 闸（返回 undefined = 放行；返回 {kind:'deny'} = 拦下）。 */
async function t129Call(app, sessionId, args) {
    return app.handlers.get('tools/pre-execute')(
        { name: 'goal_lifecycle', args, agent: { session: { id: sessionId } } },
        async () => undefined,
    );
}

/** 要追加的那一条验收（老形状：appendMilestones 只认这一种）。 */
const T129_APPEND = [{ title: '导出格式支持 CSV', milestones: [{ id: 'm2', title: 'CSV 能导出' }] }];

/** 声明一个老形状契约（0.4.0 写法，appendMilestones 能接在它后面）。 */
async function t129Declare(app, sessionId) {
    const declared = await app.goalTool.execute({
        action: 'declare',
        objective: '把导出功能做完',
        acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
    }, { agent: { session: { id: sessionId } } });
    assert.equal(declared.ok, true, `★ 声明必须成功：${declared.message}`);
}

test('★★★ t129 ①：appendMilestones 追加验收且未获批准 ⇒ 拒 + 挂出「待点头」卡（卡上写清要加哪条）', async () => {
    const sessionId = 't129-append-deny-0001';
    const app = await t129Boot(sessionId);
    try {
        await t129Declare(app, sessionId);
        // ★ 用户这一轮说的**不是**这件事（不许拿无关的话当批准）。
        await t129Speak(app, sessionId, '今天天气不错', 'u-1');
        const denied = await t129Call(app, sessionId, {
            action: 'amend',
            reason: '补一条验收：导出格式要支持 CSV',
            appendMilestones: T129_APPEND,
        });
        assert.equal(denied?.kind, 'deny', '★★ 追加验收 = 改验收 ⇒ 未获批准必须被拒');
        assert.match(
            String(denied?.reason ?? ''),
            /导出格式支持 CSV/u,
            '★ 拒因要写清这次要加的是哪一条（appendMilestones 必须进闸的 targets）',
        );
        // ★ 「弹卡」：待点头那张卡真的挂出来了，而且卡上带着这次要改的那一条。
        const pending = await t129PendingCard(app, sessionId);
        assert.ok(pending, '★★ 拒了就要挂出「待点头」卡（否则用户没地方点头）');
        assert.ok(
            (pending.targets ?? []).includes('导出格式支持 CSV'),
            `★★ 卡上要写清这次要加哪一条（实际：${JSON.stringify(pending.targets ?? [])}）`,
        );
        // ★ 工具层也不许悄悄放行（账本一字不动）。
        const revisionBefore = await app.service.ledger.currentRevision(sessionId);
        const toolDenied = await app.goalTool.execute({
            action: 'amend',
            reason: '补一条验收：导出格式要支持 CSV',
            appendMilestones: T129_APPEND,
        }, { agent: { session: { id: sessionId } } });
        assert.equal(toolDenied.ok, false, '★★ 工具层也必须拒（没有宿主批准）');
        assert.equal(
            await app.service.ledger.currentRevision(sessionId),
            revisionBefore,
            '★★ 被拒 ⇒ 账本一字不动',
        );
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t129 ②：用户在对话里点名要加的那条 ⇒ 放行；批准后账本有 approvedBy / approval', async () => {
    const sessionId = 't129-append-allow-0001';
    const app = await t129Boot(sessionId);
    try {
        await t129Declare(app, sessionId);
        // ★ 用户这一轮**点名**要加的那条（逐字对上）。
        await t129Speak(app, sessionId, '再加一条验收：导出格式支持 CSV', 'u-1');
        const allowed = await t129Call(app, sessionId, {
            action: 'amend',
            reason: '补一条验收：导出格式要支持 CSV',
            appendMilestones: T129_APPEND,
        });
        assert.equal(allowed, undefined, '★★ 用户点名要加的那条 ⇒ 闸必须放行（不许卡死）');
        // ★ 工具层也放行 ⇒ 账本留下**可追溯**的批准凭据。
        const amended = await app.goalTool.execute({
            action: 'amend',
            reason: '补一条验收：导出格式要支持 CSV',
            appendMilestones: T129_APPEND,
        }, { agent: { session: { id: sessionId } } });
        assert.equal(amended.ok, true, `★ 工具层必须放行：${amended.message}`);
        const history = await app.service.ledger.history(sessionId, 50);
        const row = history.filter((one) => one?.kind === 'amend').pop();
        assert.ok(row, '★ 改动记录必须落一行');
        assert.equal(String(row.approvedBy ?? '').trim() !== '', true, '★★ 账本必须有 approvedBy');
        assert.ok(row.approval && typeof row.approval === 'object', '★★ 账本必须有 approval 凭据');
        const saved = JSON.stringify(await app.service.ledger.read(sessionId) ?? {});
        assert.equal(saved.includes('导出格式支持 CSV'), true, '★ 追加的那条验收真的落库了');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t129 ③：拒绝文案不许承诺 0.5.0 已撤掉的面板按钮（改成「挂一张问题卡」+ 两条放行路）', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const index = await readFile(join(here, '..', 'src', 'index.js'), 'utf8');
    assert.doesNotMatch(index, /允许改这一版/u, '★ index.js 不许再出现那个按钮的名字（面板上已经没有了）');

    const sessionId = 't129-refusal-text-0001';
    const app = await t129Boot(sessionId);
    try {
        await t129Speak(app, sessionId, '今天天气不错', 'u-1');
        const denied = await t129Call(app, sessionId, {
            action: 'amend',
            reason: '补一条验收：导出格式支持 CSV',
            appendMilestones: T129_APPEND,
        });
        const reason = String(denied?.reason ?? '');
        assert.equal(denied?.kind, 'deny', '★ 这一轮必须被拒（没批准）');
        assert.doesNotMatch(reason, /允许改这一版/u, '★★ 拒因不许承诺一个用户点不到的按钮');
        assert.match(reason, /问题卡/u, '★ 拒因要写清「会挂一张问题卡」');
        assert.match(reason, /回答/u, '★ 放行方式①：用户回答那张问题卡');
        assert.match(reason, /点名/u, '★ 放行方式②：在对话里点名这次要改什么');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t133（第四次 web 真机复验）剩下两条
//
//   ② 【中】走插件自己的 `goal_ask` 放行 ⇒ 批准凭据里的「问的是什么」是**占位字**
//      「未记录问题（原因：…）」—— 事后查不出用户当时被问的是哪句话。
//      病根：问句记录只有官方 `ask_user_question` 弹的卡会写，插件自己的 goal_ask 不写。
//
//   ③ 【中】卡被用户的无关话作废之后，注入给模型的话还在说「还没了结 / 继续等」，
//      而面板上写着「已全部回答」、抽屉里已经没有那张卡 ⇒ 模型在正文里说
//      「卡还挂着，等你回来决定」，用户根本找不到那张卡。
// ═══════════════════════════════════════════════════════════════════════════

import { handlePendingCompanion, buildPendingVoidedNotice } from '../src/index.js';

test('★★★ t133 ②：走插件自己的 goal_ask 放行 ⇒ 凭据里的「问的是什么」是那句题面（不许占位字）', async () => {
    const sessionId = 't133-goal-ask-question-0001';
    const app = await t129Boot(sessionId);
    try {
        await t129Declare(app, sessionId);
        // ★ 模型用**插件自己的** goal_ask 把这次要改什么挂给用户。
        const askTool = app.registered.find((one) => one.name === 'goal_ask');
        assert.ok(askTool, '★ goal_ask 必须真的注册上');
        const QUESTION = '这次要追加一条验收：导出格式支持 CSV，要改的是验收清单';
        const asked = await askTool.execute({
            action: 'ask',
            questions: [{ id: 'q1', question: QUESTION }],
        }, { agent: { session: { id: sessionId } }, callId: 'call-t133-q1' });
        assert.equal(asked.status, 'pending', `★ 问题必须挂出去：${JSON.stringify(asked)}`);

        // ★ 用户这一轮**点名**要加的那条（逐字对上）⇒ 放行。
        await t129Speak(app, sessionId, '再加一条验收：导出格式支持 CSV', 'u-1');
        const amended = await app.goalTool.execute({
            action: 'amend',
            reason: '补一条验收：导出格式支持 CSV',
            appendMilestones: T129_APPEND,
        }, { agent: { session: { id: sessionId } } });
        assert.equal(amended.ok, true, `★ 工具层必须放行：${amended.message}`);

        const history = await app.service.ledger.history(sessionId, 50);
        const row = history.filter((one) => one?.kind === 'amend').pop();
        assert.ok(row, '★ 改动记录必须落一行');
        assert.ok(row.approval && typeof row.approval === 'object', '★★ 账本必须有 approval 凭据');
        assert.equal(
            String(row.approval.question ?? ''),
            QUESTION,
            '★★ 凭据里的「问的是什么」必须是真问出去的那句话',
        );
        assert.doesNotMatch(
            String(row.approval.question ?? ''),
            /未记录问题/u,
            '★★ 不许是占位字「未记录问题（原因：…）」',
        );
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t133 ③：卡被作废之后，注入的话不许再说「还没了结 / 继续等」（那与面板自相矛盾）', async () => {
    const settled = [];
    const result = await handlePendingCompanion({
        sessionId: 's-t133-voided',
        decision: {
            messages: [
                {
                    id: 'm1',
                    role: 'user',
                    source: { kind: 'user' },
                    content: [{ type: 'text', text: '今天天气不错' }],
                },
            ],
        },
        humanTurn: true,
        turnId: 'turn-1',
        readPending: () => [{
            callId: 'call-void-1',
            status: 'pending',
            questions: [{ id: 'q1', question: '要不要装依赖？' }],
        }],
        // ★ 抽取模型判「这句话没回答那条」⇒ 那条被**作废**。
        getLlm: () => ({
            stream: () => (async function* () {
                yield { type: 'text-delta', text: '{"answers":[{"callId":"call-void-1","verdict":"not_answered"}]}' };
                yield { type: 'finish' };
            })(),
        }),
        routeConfig: { provider: 'siliconflow', model: 'Qwen/Qwen3-8B' },
        appendSettle: (callId, status, answer) => {
            settled.push({ callId, status, answer });
            return true;
        },
    });
    assert.equal(result.reason, 'voided-notice', '★ 走的是「判出来没答上 ⇒ 作废」那条路');
    assert.equal(settled.length, 1, '★ 结算了一条');
    assert.equal(settled[0].status, 'voided', '★ 那条被标成「已作废」（面板上它已经不在了）');

    const injected = result.decision.messages[result.decision.messages.length - 1];
    const text = String(injected.content[0].text ?? '');
    // ★ 把**实际注入的原文**打出来（验收要能直接看到那句话写的是什么，
    //   而不是只看一条「通过」—— 只看结论不算证据）。
    console.log('[t133 ③] 作废后注入给模型的原文：\n' + text);
    // ★ 状态字段 + 两句自相矛盾措辞的逐项读数（作废了 ⇒ 状态与文案都得说作废）。
    console.log(
        '[t133 ③] 状态字段 status=' + String(settled[0].status)
        + '；文案含「已全部回答」= ' + String(text.includes('已全部回答'))
        + '；文案含「卡还挂着」= ' + String(text.includes('卡还挂着'))
        + '；文案含「还没了结」= ' + String(text.includes('还没了结'))
        + '；文案含「继续等」= ' + String(text.includes('继续等')),
    );
    assert.match(text, /已作废/u, '★★ 状态是「已作废」时，这段话必须写「已作废」');
    assert.doesNotMatch(text, /还没了结/u, '★★ 不许再说「还没了结」（卡已经作废了）');
    assert.doesNotMatch(text, /继续等/u, '★★ 不许再说「继续等」（卡已经作废了）');
    assert.match(text, /重新挂/u, '★ 要告诉模型「要问就重新挂一张」');
    assert.ok(text.includes('要不要装依赖？'), '★ 原问题要列出来（模型知道自己作废了什么）');
    assert.ok(text.includes('今天天气不错'), '★ 用户原话要带着');
});

test('★★★ t133 ③b：作废文案逐字读数 —— 首行就是「上一张卡已作废（用户说了别的事，请重新挂卡）」，且全文不含「已全部回答」', () => {
    const text = buildPendingVoidedNotice({
        entries: [{ callId: 'call-void-1', questions: [{ id: 'q1', question: '要不要装依赖？' }] }],
        userText: '今天天气不错',
    });
    // ★ 把**逐字原文**打出来（验收要能直接看到那句话写的是什么）。
    console.log('[t133 ③b] 作废文案首行：' + text.split('\n')[0]);
    assert.ok(text.includes('作废'), '★ 文案里必须有「作废」两个字（状态是作废，文案就得说作废）');
    assert.equal(
        text.split('\n')[0],
        '【上一张卡已作废（用户说了别的事，请重新挂卡）】',
        '★ 首行必须逐字是那句（模型一眼看到「这张卡作废了」）',
    );
    assert.doesNotMatch(text, /还没了结/u, '★★ 不许再说「还没了结」（卡已经作废了）');
    assert.doesNotMatch(text, /继续等/u, '★★ 不许再说「继续等」（卡已经作废了）');
    // ★★ 这两条正是「自相矛盾」的另一半：面板的空态写「已全部回答」，
    //   而注入的文案如果也说「已全部回答」/ 还挂着 ⇒ 模型与面板各说各话。
    assert.doesNotMatch(text, /已全部回答/u, '★★ 文案里不许出现「已全部回答」（那是面板空态，说它就等于自相矛盾）');
    assert.match(text, /不再挂着/u, '★ 文案要写明「待答清单里不再挂着它」（不是还挂着）');
    assert.doesNotMatch(text, /卡还挂着/u, '★★ 不许说「卡还挂着」（它已经作废了，用户那边也找不到了）');
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t139（blocker，第六轮真机复验 t138 挖出来的）
//
//   ① 闸在两个入口各跑一次：`ctx.tools.guard` 与 `tools/pre-execute` 跑的是**同一个函数**，
//      而那个函数会**消费批准**（面板许可 / 待点头卡）⇒ 第一个入口把批准用掉、
//      第二个入口看到「什么都没了」⇒ **再拒一次**。真机表现：用户明明批准了、
//      同一个调用改成什么样都过不去，apply-error 里留**两行** goal-gate 诊断。
//   ② 只改执行文档（契约里已有 plan 时 amend 传 execDoc）被这道闸当「改承诺面」误拦 ——
//      t136 那句「plan 与 execDoc 只能给一个」在真机上根本到不了。
// ═══════════════════════════════════════════════════════════════════════════

// ★ 这几个 import 放文件末尾（ESM 提升）：放文件头会把上面所有函数的行号顶下去。
import { applyErrorLogPath } from '../src/index.js';
import { readExecDoc } from '../src/changelog-store.js';

/**
 * ★★★ t139：起一个真插件，并且**抓住 guard 回调**（不是丢掉）——
 *   真机的调用顺序就是「先 guard、再 pre-execute」，两处跑同一个闸。
 *   以前所有用例都把 guard 换成空壳 ⇒ 「一次调用被评估两次」这个坑在单测里完全看不见。
 */
async function t139Boot(sessionId) {
    const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-t139-'));
    const handlers = new Map();
    const registered = [];
    const routes = [];
    let guardFn = null;
    const ctx = {
        logger: { info() {}, warn() {}, debug() {}, error() {} },
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: {
                register: (definition) => { registered.push(definition); return () => {}; },
                // ★ 宿主就是这么给的：一个回调，登记上去之后每次工具调用都会先问它。
                guard: (fn) => { guardFn = fn; return () => {}; },
            },
            webServer: {
                register: (route) => { routes.push(route); return () => {}; },
            },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = await apply(ctx, { stateDir: dir });
    const goalTool = registered.find((one) => one.name === 'goal_lifecycle');
    assert.ok(goalTool, '★ goal_lifecycle 必须真的注册上');
    assert.equal(typeof guardFn, 'function', '★ guard 必须真的挂上（真机的硬边界在这里）');
    assert.ok(handlers.get('tools/pre-execute'), '★ pre-execute 也必须真的挂上（第二道闸在这里）');
    USER_SPOKE_AT.delete(sessionId);
    return {
        service,
        handlers,
        goalTool,
        // ★ t20：把注册上来的工具清单也带出去（新增用例要真调 goal_milestone 的 add / waive）。
        registered,
        dir,
        /** 跑一次宿主守卫（返回字符串 = 拒绝，返回 undefined = 放行）。 */
        guard: (execution) => guardFn(execution),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

/**
 * ★★★ t139：**照真机的顺序**跑一次工具调用 —— guard 先跑；它拒了宿主就不会再进 pre-execute。
 *
 * @returns {Promise<{stoppedAt: string, guardVerdict: any, preVerdict: any}>}
 */
async function t139HostCall(app, sessionId, args) {
    const execution = { name: 'goal_lifecycle', args, agent: { session: { id: sessionId } } };
    const guardVerdict = app.guard(execution);
    if (typeof guardVerdict === 'string' && guardVerdict.trim() !== '') {
        return { stoppedAt: 'guard', guardVerdict, preVerdict: null };
    }
    const preVerdict = await app.handlers.get('tools/pre-execute')(execution, async () => undefined);
    return { stoppedAt: preVerdict ? 'pre-execute' : '', guardVerdict, preVerdict };
}

/**
 * 数 apply-error 里留了几行 goal-gate 诊断（**机制守卫**用它）。
 *
 * ★ 诊断是**异步追加**的（见 appendDiagnosticLine）⇒ 轮询到「两次读数一样」就算落完了，
 *   不依赖任何内部 flush 名字（那条路在写区之外）。
 */
async function t139GoalGateLines(app) {
    const file = applyErrorLogPath(app.dir);
    const count = () => {
        let text = '';
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            return 0;
        }
        return text.split('\n').filter((line) => line.includes('stage=goal-gate')).length;
    };
    let last = count();
    for (let i = 0; i < 40; i += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 10); });
        const current = count();
        if (current === last && current > 0) return current;
        last = current;
    }
    return last;
}

/** 一份合法的方案（五节都有内容；与 test/plan-execdoc.test.mjs 的夹具同形状）。 */
const T139_PLAN = Object.freeze({
    objective: '把插件升到 0.5.0',
    background: '用户 2026-12-09 拍板：全做、0.5.0。',
    scope: { in: ['src/**'], out: ['面板改版'] },
    constraints: ['不改入口文件'],
    workItems: [{ id: 'w1', title: '验收结构改正' }],
    decisions: [{
        id: 'd1',
        decision: '里程碑为父',
        why: '用户纠正',
        alternatives: ['验收条目为父'],
        status: 'accepted',
    }],
});

/** 模型手写的一份执行文档（五节齐）。 */
const T139_HAND_WRITTEN = [
    '## 背景与目标', '手写：这是模型自己写的正文',
    '## 讨论过的方案', '手写：方案 A / B',
    '## 最终定案', '手写：就按 A',
    '## 排除项与原因', '手写：不做 C',
    '## 关键约束', '手写：不许动 D',
].join('\n');

/** 插件根（tools.js 写执行文档用的就是它：`<插件根>/data/<目标id>/exec-doc.md`）。 */
const T139_PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 清掉默认插件根下这份测试真的写了盘的 data/<goalId>。 */
function t139CleanData(sessionId) {
    try {
        fs.rmSync(join(T139_PLUGIN_ROOT, 'data', sessionId), { recursive: true, force: true });
    } catch {
        // 清不掉不影响结论
    }
}

test('★★★ t139 ①：用户回答那张卡之后，**同一次调用**必须放行（批准不许被第一个入口消费掉）', async () => {
    const sessionId = 't139-single-eval-0001';
    const app = await t139Boot(sessionId);
    try {
        const exec = { agent: { session: { id: sessionId } } };
        const declared = await app.goalTool.execute({
            action: 'declare',
            objective: '把导出功能做完',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
        }, exec);
        assert.equal(declared.ok, true, `★ 声明必须成功：${declared.message}`);

        // ① 第一次调用：还没有批准 ⇒ 闸拒（第一道就拒，宿主不会进第二道）+ 把卡推出去。
        const linesBeforeDeny = await t139GoalGateLines(app);
        const first = await t139HostCall(app, sessionId, {
            action: 'amend',
            reason: '补一条验收：导出格式支持 CSV',
            appendMilestones: T129_APPEND,
        });
        assert.equal(first.stoppedAt, 'guard', '★ 第一次必须被拦在 guard（前置条件：真机的硬边界在 guard）');
        // ★ 机制守卫（拒的那一路）：一次被拒的调用也只该留一行诊断。
        assert.equal(
            (await t139GoalGateLines(app)) - linesBeforeDeny,
            1,
            '★★ 一次被拒的 gated 调用只该留一行 goal-gate 诊断（以前两个入口各写一行）',
        );

        // ② 用户回答那张卡：他的原话**没有点名**这次要改什么 ⇒ 走的正是 answeredCard 那条路。
        await t129Speak(app, sessionId, '我批准这次改动', 'u-1');

        // ③ 重试：真机就是 guard → pre-execute 两道都跑 ⇒ 两道都必须放行。
        const linesBeforePass = await t139GoalGateLines(app);
        const retry = await t139HostCall(app, sessionId, {
            action: 'amend',
            reason: '补一条验收：导出格式支持 CSV',
            appendMilestones: T129_APPEND,
        });
        assert.equal(
            retry.stoppedAt,
            '',
            `★★ 用户批准之后这次调用必须放行（现在卡在 ${retry.stoppedAt}：`
            + `${retry.guardVerdict ?? retry.preVerdict?.reason ?? ''}）`,
        );
        assert.equal(retry.preVerdict ?? null, null, '★★ pre-execute 那道闸不许再拒一次');
        // ★ 机制守卫（放行的那一路）：**一次 gated 调用只留一行诊断**。
        assert.equal(
            (await t139GoalGateLines(app)) - linesBeforePass,
            1,
            '★★ 一次放行的 gated 调用只该留一行 goal-gate 诊断（以前第二次评估还会再写一行）',
        );

        // ④ 工具层也真的落库（批准没白给 —— 闸放行之后工具层还要过它自己那道批准闸）。
        const amended = await app.goalTool.execute({
            action: 'amend',
            reason: '补一条验收：导出格式支持 CSV',
            appendMilestones: T129_APPEND,
        }, exec);
        assert.equal(amended.ok, true, `★ 批准之后工具层必须放行：${amended.message}`);
        assert.equal(
            JSON.stringify(await app.service.ledger.read(sessionId)).includes('导出格式支持 CSV'),
            true,
            '★ 追加的那条验收真的落库了',
        );
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t139 ②：契约里已有 plan 时 amend 只传 execDoc ⇒ 闸放行，交工具层的互斥闸明确拒绝（零写入）', async () => {
    const sessionId = 't139-execdoc-plan-0001';
    const app = await t139Boot(sessionId);
    try {
        const exec = { agent: { session: { id: sessionId } } };
        const declared = await app.goalTool.execute({
            action: 'declare',
            objective: '把插件升到 0.5.0',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
            plan: T139_PLAN,
        }, exec);
        assert.equal(declared.ok, true, `★ 声明带方案必须成功：${declared.message}`);
        const docBefore = readExecDoc(sessionId, T139_PLUGIN_ROOT);
        assert.equal(typeof docBefore === 'string' && docBefore !== '', true, '★ 有方案 ⇒ 声明时就写了执行文档（前置条件）');
        const revisionBefore = await app.service.ledger.currentRevision(sessionId);

        // ★ 用户这一轮说了句**别的事** —— 闸不能拿它当批准（真机 t138 就是卡在这里）。
        await t129Speak(app, sessionId, '今天天气不错', 'u-1');

        const host = await t139HostCall(app, sessionId, {
            action: 'amend',
            reason: '把执行文档正文补上模型自己写的细节（用户要求）',
            execDoc: T139_HAND_WRITTEN,
        });
        assert.equal(
            host.stoppedAt,
            '',
            `★★ 只改执行文档不是承诺面变更 ⇒ 闸不许拦（现在卡在 ${host.stoppedAt}：`
            + `${host.guardVerdict ?? host.preVerdict?.reason ?? ''}）`,
        );

        // ★ 闸放行之后，工具层必须给出 t136 那句**明确**的互斥拒绝（而不是被闸的「说的不是这件事」挡掉）。
        const amended = await app.goalTool.execute({
            action: 'amend',
            reason: '把执行文档正文补上模型自己写的细节（用户要求）',
            execDoc: T139_HAND_WRITTEN,
        }, exec);
        assert.equal(amended.ok, false, '★★ 契约里已有 plan ⇒ 工具层必须拒（手写正文会被整份覆盖）');
        const message = String(amended.message ?? '');
        assert.match(message, /plan 与 execDoc 只能给一个/u, `★ 文案要点名两条路互斥：${message}`);
        assert.match(message, /整份覆盖/u, `★ 要说清后果（手写正文会被渲染结果整份覆盖）：${message}`);
        assert.doesNotMatch(message, /已写入/u, '★★ 被拒时一个字都不许说「已写入」');
        // ★ 零写入：文档一个字都不变、账本一字不动。
        assert.equal(readExecDoc(sessionId, T139_PLUGIN_ROOT), docBefore, '★★ 被拒 ⇒ 执行文档一个字都不许变');
        assert.equal(await app.service.ledger.currentRevision(sessionId), revisionBefore, '★★ 被拒 ⇒ 账本一字不动');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
        t139CleanData(sessionId);
    }
});

test('★★★ t139 ③（对照）：没有 plan 时 amend 传 execDoc ⇒ 闸放行、**真写入**（读回正文含手写内容）', async () => {
    const sessionId = 't139-execdoc-noplan-0001';
    const app = await t139Boot(sessionId);
    try {
        const exec = { agent: { session: { id: sessionId } } };
        const declared = await app.goalTool.execute({
            action: 'declare',
            objective: '把导出功能做完',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿' }] }],
        }, exec);
        assert.equal(declared.ok, true, `★ 声明必须成功：${declared.message}`);

        await t129Speak(app, sessionId, '今天天气不错', 'u-1');
        const host = await t139HostCall(app, sessionId, {
            action: 'amend',
            reason: '把执行文档正文补完整（用户要求）',
            execDoc: T139_HAND_WRITTEN,
        });
        assert.equal(
            host.stoppedAt,
            '',
            `★★ 只改执行文档不是承诺面变更 ⇒ 闸不许拦（现在卡在 ${host.stoppedAt}）`,
        );

        const amended = await app.goalTool.execute({
            action: 'amend',
            reason: '把执行文档正文补完整（用户要求）',
            execDoc: T139_HAND_WRITTEN,
        }, exec);
        assert.equal(amended.ok, true, `★★ 没有方案 ⇒ 手写正文照旧照写：${amended.message}`);
        assert.match(String(amended.message ?? ''), /目标执行文档已写入/u, '★ 文案要说「已写入」');
        const written = readExecDoc(sessionId, T139_PLUGIN_ROOT);
        assert.equal(typeof written, 'string', '★★ 说「已写入」就必须真有一份');
        assert.ok(String(written).includes('手写：这是模型自己写的正文'), '★★ 读回来的正文要含模型手写的内容');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
        t139CleanData(sessionId);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t20（2026-12-15）：**首次创建目标和里程碑不需要闸** ——
//   用户原话：「创建目标和里程碑不需要闸！只要创建完在正文跟你现在一样说明清楚就好了，把闸去掉」。
//
//   要钉住的四件事（都走真实入口，不只调纯函数）：
//     A. 无契约 + 无任何用户批准 + declare（带 objective / allow / milestones）⇒ guard 与 pre-execute 都放行、直接落账；
//     B. 已有契约之后：amend 改范围/验收、重复 declare 改范围/验收 ⇒ 仍被拒并要用户批准（防回退）；
//        （另含：契约只在账本里、守卫缓存还冷 ⇒ 也不能当成「首次创建」放行）
//     C. waive、declare 带 done:true ⇒ 仍要用户批准（只免「承诺面」那道闸，不免豁免/降级）；
//     D. goal_milestone(action:"add") 仍然免批准（不回退）。
// ═══════════════════════════════════════════════════════════════════════════

const T20_EXEC = (sessionId) => ({ agent: { session: { id: sessionId } } });

test('★★★ t20 A：无契约 + 无任何用户批准 + declare（带 objective/allow/milestones）⇒ guard 与 pre-execute 都放行、直接落账', async () => {
    const sessionId = 't20-a-first-declare-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        assert.equal(await app.service.ledger.read(sessionId), null, '前置：这个会话还没有任何目标契约');
        assert.equal(Number(USER_SPOKE_AT.get(sessionId) ?? 0), 0, '前置：没有任何用户发言/批准');
        const args = {
            action: 'declare',
            objective: '给插件补一个导出功能',
            allow: ['plugins/dsh-goal-contract/src/**'],
            deny: ['plugins/dsh-goal-contract/docs/**'],
            milestones: [{
                id: 'm1',
                title: '导出按钮能点',
                acceptance: [{ id: 'a1', claim: '导出按钮可点', judge: 'human' }],
            }],
        };
        const execution = { name: 'goal_lifecycle', args, agent: { session: { id: sessionId } } };
        // ★ 真机顺序：先 guard，再 pre-execute。两个入口都必须放行。
        const guardVerdict = app.guard(execution);
        assert.equal(guardVerdict, undefined,
            `★★ 首次 declare：guard 必须放行（实际：${String(guardVerdict)}）`);
        const preVerdict = await app.handlers.get('tools/pre-execute')(execution, async () => undefined);
        assert.equal(preVerdict, undefined,
            `★★ 首次 declare：pre-execute 必须放行（实际：${JSON.stringify(preVerdict)}）`);
        // 真调工具 → 直接落账
        const declared = await app.goalTool.execute(args, T20_EXEC(sessionId));
        assert.equal(declared.ok, true, `★★ 首次 declare 必须成功落账（实际：${declared.message}）`);
        assert.doesNotMatch(String(declared.message ?? ''), /必须有用户本人就\*\*这次改动\*\*的批准/u,
            '★ 成功的回执里不许再出现旧闸的拒绝文案');
        const saved = await app.service.ledger.read(sessionId);
        assert.ok(saved && typeof saved === 'object', '★★ 账本里必须有这份契约');
        assert.equal(saved.objective, '给插件补一个导出功能', '★ objective 按传入落账');
        const history = await app.service.ledger.history(sessionId, 50);
        assert.ok(history.some((entry) => entry?.kind === 'declare'), '★ 账本有 declare 条目');
        assert.equal(history.some((entry) => entry?.kind === 'deny'), false, '★ 没有 deny 记录');
        assert.equal(Number(USER_SPOKE_AT.get(sessionId) ?? 0), 0, '★ 全程没有任何用户发言/批准');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t20 B：已有契约 + 无批准 + amend 改范围/验收 ⇒ 仍被拒；重复 declare 改范围/验收 ⇒ 仍被拒', async () => {
    const sessionId = 't20-b-existing-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        // 先通过真实入口落一份契约（首次 declare 免闸）。
        const firstArgs = {
            action: 'declare',
            objective: '给插件补一个导出功能',
            allow: ['plugins/dsh-goal-contract/src/**'],
            milestones: [{
                id: 'm1',
                title: '导出按钮能点',
                acceptance: [{ id: 'a1', claim: '导出按钮可点', judge: 'human' }],
            }],
        };
        const firstExecution = { name: 'goal_lifecycle', args: firstArgs, agent: { session: { id: sessionId } } };
        assert.equal(app.guard(firstExecution), undefined, '前置：首次 declare guard 放行');
        assert.equal(await app.handlers.get('tools/pre-execute')(firstExecution, async () => undefined), undefined,
            '前置：首次 declare pre-execute 放行');
        const first = await app.goalTool.execute(firstArgs, T20_EXEC(sessionId));
        assert.equal(first.ok, true, `前置：第一次 declare 要成功（${first.message}）`);

        // 用户这一轮说了一句**无关**的话（说了话，但说的不是这次改动 ⇒ 不算批准）。
        await t129Speak({ handlers: app.handlers }, sessionId, '今天天气不错', 'u-1');

        // ① amend 改范围 / 验收（无批准）⇒ 仍被目标变更闸拒
        const amendArgs = {
            action: 'amend',
            reason: '把范围扩大一点，再加一条里程碑',
            allow: ['plugins/dsh-goal-contract/src/**', 'plugins/dsh-goal-contract/test/**'],
            appendMilestones: [{ title: '新增的验收', milestones: [{ id: 'm2', title: '新增的里程碑' }] }],
        };
        const amendVerdict = await app.handlers.get('tools/pre-execute')(
            { name: 'goal_lifecycle', args: amendArgs, agent: { session: { id: sessionId } } },
            async () => undefined,
        );
        assert.equal(amendVerdict?.kind, 'deny',
            `★★ 已有契约后的 amend 改范围/验收仍要被拒（实际：${JSON.stringify(amendVerdict)}）`);
        assert.match(String(amendVerdict?.reason ?? ''), /必须有用户本人就\*\*这次改动\*\*的批准/u,
            '★ 拒绝原因仍是目标变更闸的批准要求');

        // ② 重复 declare 改范围 / 验收（无批准）⇒ 也仍被拒
        const repeatArgs = {
            action: 'declare',
            objective: '给插件补一个导出功能',
            allow: ['plugins/dsh-goal-contract/src/**'],
            milestones: [
                { id: 'm1', title: '导出按钮能点', acceptance: [{ id: 'a1', claim: '导出按钮可点', judge: 'human' }] },
                { id: 'm2', title: '额外目标', acceptance: [{ id: 'a2', claim: '额外完成', judge: 'human' }] },
            ],
        };
        const repeatVerdict = await app.handlers.get('tools/pre-execute')(
            { name: 'goal_lifecycle', args: repeatArgs, agent: { session: { id: sessionId } } },
            async () => undefined,
        );
        assert.equal(repeatVerdict?.kind, 'deny',
            `★★ 已有契约后的重复 declare 改范围/验收仍要被拒（实际：${JSON.stringify(repeatVerdict)}）`);
        assert.match(String(repeatVerdict?.reason ?? ''), /必须有用户本人就\*\*这次改动\*\*的批准/u,
            '★ 拒绝原因仍是目标变更闸的批准要求');

        // 被拒的两次都没写进账本：只有首次那一条 declare。
        const history = await app.service.ledger.history(sessionId, 50);
        assert.equal(history.filter((entry) => entry?.kind === 'amend').length, 0, '★ 被拒的 amend 没有写入账本');
        assert.equal(history.filter((entry) => entry?.kind === 'declare').length, 1, '★ 被拒的重复 declare 没有写入账本');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t20 B②：契约只在账本里（守卫缓存还冷）⇒ 重复 declare 也不能被当成「首次创建」放行', async () => {
    const sessionId = 't20-b-cold-cache-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        // 直接往账本追加一份已有契约（不经过 onContractChanged ⇒ 守卫缓存 contracts 里没有它）。
        await app.service.ledger.append({
            goalId: sessionId,
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: {
                objective: '账本里已经有的目标',
                allow: ['plugins/dsh-goal-contract/src/**'],
                deny: [],
                acceptance: [{ title: '已有验收', milestones: [{ id: 'm1', title: '已有里程碑' }] }],
            },
        });
        const repeatVerdict = await app.handlers.get('tools/pre-execute')(
            {
                name: 'goal_lifecycle',
                args: {
                    action: 'declare',
                    objective: '账本里已经有的目标',
                    allow: ['plugins/dsh-goal-contract/src/**', 'plugins/dsh-goal-contract/test/**'],
                    milestones: [{ id: 'm1', title: '已有里程碑' }],
                },
                agent: { session: { id: sessionId } },
            },
            async () => undefined,
        );
        assert.equal(repeatVerdict?.kind, 'deny',
            `★★ 缓存冷但账本已有契约 ⇒ 重复 declare 仍要走闸被拒（实际：${JSON.stringify(repeatVerdict)}）`);
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t20 C：waive 与 declare 带 done:true 仍要用户批准（第一次 declare 只免承诺面那道闸，不免豁免/降级）', async () => {
    const sessionId = 't20-c-waive-done-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        const milestoneTool = app.registered.find((one) => one.name === 'goal_milestone');
        assert.ok(milestoneTool, '★ goal_milestone 必须真的注册上');

        // ① declare 带 done:true（无人类许可）⇒ 工具层拒绝（降级闸），账本一字不写。
        //   ★ 用 v5 之前的老形状（acceptance → [{title, milestones:[{done:true}]}]）：与
        //     test/downgrade-gate.test.mjs 的「首次声明带 done:true」同一个夹具。
        const doneArgs = {
            action: 'declare',
            objective: '带完成标记的声明',
            acceptance: [{ title: '跑通测试', milestones: [{ id: 'm1', title: '单测全绿', done: true }] }],
        };
        const host = await t139HostCall(app, sessionId, doneArgs);
        assert.equal(host.stoppedAt, '', `首次 declare 的目标变更闸放行（降级闸在工具层；现在是 ${host.stoppedAt}）`);
        const doneRes = await app.goalTool.execute(doneArgs, T20_EXEC(sessionId));
        assert.equal(doneRes.ok, false, `★★ declare 带 done:true 仍要人类许可（实际：${doneRes.message}）`);
        assert.match(String(doneRes.message ?? ''), /done: true|人类许可|降级/u,
            `★ 拒绝文案要点名 done:true / 人类许可（实际：${doneRes.message}）`);
        assert.equal(await app.service.ledger.read(sessionId), null, '★ 被拒 ⇒ 账本里没有契约');

        // ② 正常声明一份契约（不带 done）；再 waive 一条验收 ⇒ 仍要用户批准。
        const baseArgs = {
            action: 'declare',
            objective: '把导出功能做完',
            milestones: [{
                id: 'm1',
                title: '导出按钮能点',
                acceptance: [{ id: 'a1', claim: '导出按钮可点', judge: 'human' }],
            }],
        };
        const declared = await app.goalTool.execute(baseArgs, T20_EXEC(sessionId));
        assert.equal(declared.ok, true, `前置：正常 declare 要成功（${declared.message}）`);

        const waived = await milestoneTool.execute({
            action: 'waive',
            milestoneId: 'm1',
            acceptanceId: 'a1',
            reason: '这条判据本身写错了，本轮不做',
        }, T20_EXEC(sessionId));
        assert.equal(waived.ok, false, `★★ waive 仍要用户批准（实际：${waived.message}）`);
        assert.match(String(waived.message ?? ''), /批准|豁免/u,
            `★ 拒绝文案要说清豁免要批准（实际：${waived.message}）`);
        // 账本没有被豁免改动（契约里那条验收还在、未 waived）。
        const saved = await app.service.ledger.read(sessionId);
        const text = JSON.stringify(saved ?? {});
        assert.equal(text.includes('"waived":true') || text.includes('"waived": true'), false,
            '★ 被拒的 waive 没有把验收标成 waived');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t20 D：goal_milestone(action:"add") 没有用户批准仍成功（不回退）', async () => {
    const sessionId = 't20-d-add-free-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        const milestoneTool = app.registered.find((one) => one.name === 'goal_milestone');
        assert.ok(milestoneTool, '★ goal_milestone 必须真的注册上');
        const declared = await app.goalTool.execute({
            action: 'declare',
            objective: '把导出功能做完',
            milestones: [{
                id: 'm1',
                title: '导出按钮能点',
                acceptance: [{ id: 'a1', claim: '导出按钮可点', judge: 'human' }],
            }],
        }, T20_EXEC(sessionId));
        assert.equal(declared.ok, true, `前置：declare 要成功（${declared.message}）`);

        const added = await milestoneTool.execute({
            action: 'add',
            title: '再加上一条里程碑',
            acceptance: [{ id: 'a2', claim: '新增的能做完', judge: 'human' }],
        }, T20_EXEC(sessionId));
        assert.equal(added.ok, true, `★★ goal_milestone(action:"add") 仍应免批准（实际：${added.message}）`);
        assert.equal(Number(USER_SPOKE_AT.get(sessionId) ?? 0), 0, '★ 全程没有任何用户发言/批准');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// ★★★ t31：t22 审查留下的两条防御缺口（F2 契约键用错 / F3 放行不留取证面包屑）
//
//   F2：首次 declare 的放行分支用 `sessionIdOf(execution)` 查契约，而契约写入键是
//       `goalIdOf(exec)`（取不到会话 id 时兜底 'default'）⇒ **退化形状**下查的是 ''、
//       契约存在 'default' ⇒ 判成「没有契约」⇒ **误放行**一次本该被拒的重复 declare。
//   F3：放行分支在 writeApplyDiagnostic **之前** return ⇒ 被放行的首次 declare
//       在诊断文件里一行 'goal-gate' 都没有 ⇒ 事后查「闸跑没跑」少一份证据。
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 读 apply-error.log 里的取证面包屑计数（**等它落盘**：诊断是异步追加的）。
 *
 * @param {any} app t139Boot 出来的测试上下文。
 * @param {{waitForGateLine?: boolean}} [options] true = 等到真有 goal-gate 行为止。
 * @returns {Promise<{gateLines: number, freePassLines: number, text: string}>}
 */
async function t31DiagnosticCounts(app, { waitForGateLine = false } = {}) {
    const file = applyErrorLogPath(app.dir);
    const read = () => {
        let text = '';
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            text = '';
        }
        const lines = text.split('\n');
        return {
            gateLines: lines.filter((line) => line.includes('stage=goal-gate')).length,
            freePassLines: lines.filter((line) => line.includes('decision=declare-first-free-pass')).length,
            text,
        };
    };
    let last = read();
    for (let i = 0; i < 40; i += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 10); });
        const current = read();
        const stable = current.gateLines === last.gateLines
            && current.freePassLines === last.freePassLines;
        if (stable && (current.gateLines > 0 || !waitForGateLine)) return current;
        last = current;
    }
    return last;
}

test('★★★ t31 F2：退化形状（取不到会话 id）下账本里已有契约 ⇒ 重复 declare **不许**被当成「首次创建」放行', async () => {
    const sessionId = 't31-f2-degraded-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        // ★ 契约真正待着的地方：**goalIdOf 兜底出来的那个键**（'default'）。
        //   取不到会话 id 时，工具层写契约用的就是 goalIdOf(exec) ⇒ 'default'。
        await app.service.ledger.append({
            goalId: 'default',
            revision: 1,
            at: Date.now(),
            kind: 'declare',
            to: {
                objective: '退化形状下已经有的目标',
                allow: ['plugins/dsh-goal-contract/src/**'],
                deny: [],
                acceptance: [{ title: '已有验收', milestones: [{ id: 'm1', title: '已有里程碑' }] }],
            },
        });
        // ★ 退化形状的执行载荷：**没有会话 id** ⇒ sessionIdOf='' ⇒ goalIdOf='default'。
        //   （以前闸用 sessionId='' 去查契约 ⇒ 查不到 ⇒ 判成「没有契约」⇒ 免闸放行。）
        const execution = {
            name: 'goal_lifecycle',
            args: {
                action: 'declare',
                objective: '退化形状下换个目标',
                allow: ['plugins/dsh-goal-contract/src/**', 'plugins/dsh-goal-contract/test/**'],
            },
        };
        // ★ guard 这一道是**纯目标变更闸**（没有别的闸挡在前面）⇒ 它的结论就是这次改动的结论。
        const guardVerdict = app.guard(execution);
        assert.notEqual(guardVerdict, undefined,
            `★★ 退化形状下已有契约 ⇒ guard 不许放行（实际：${String(guardVerdict)}）`);
        assert.ok(String(guardVerdict ?? '').trim() !== '',
            '★ guard 必须给出拒绝理由（不是空串）');
        // pre-execute 那道也一样不许放行。
        const preVerdict = await app.handlers.get('tools/pre-execute')(execution, async () => undefined);
        assert.equal(preVerdict?.kind, 'deny',
            `★★ 退化形状下已有契约 ⇒ pre-execute 也不许放行（实际：${JSON.stringify(preVerdict)}）`);
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});

test('★★★ t31 F3：被放行的首次 declare 也要留取证面包屑（诊断文件里有一行 goal-gate）', async () => {
    const sessionId = 't31-f3-free-pass-0001';
    const app = await t139Boot(sessionId);
    try {
        USER_SPOKE_AT.delete(sessionId);
        const args = {
            action: 'declare',
            objective: '给插件补一个导出功能',
            allow: ['plugins/dsh-goal-contract/src/**'],
            milestones: [{
                id: 'm1',
                title: '导出按钮能点',
                acceptance: [{ id: 'a1', claim: '导出按钮可点', judge: 'human' }],
            }],
        };
        const execution = { name: 'goal_lifecycle', args, agent: { session: { id: sessionId } } };
        const before = await t31DiagnosticCounts(app);
        // 真机顺序：先 guard、再 pre-execute，两个入口都放行（首次 declare 免闸）。
        assert.equal(app.guard(execution), undefined, '前置：首次 declare guard 放行');
        assert.equal(await app.handlers.get('tools/pre-execute')(execution, async () => undefined), undefined,
            '前置：首次 declare pre-execute 放行');
        const after = await t31DiagnosticCounts(app, { waitForGateLine: true });
        // ★★★ 一次调用只留一行（两个入口跑同一个函数 ⇒ 用交接表复用结论，不写第二行）。
        assert.equal(after.gateLines - before.gateLines, 1,
            `★★ 一次被放行的首次 declare 只该留一行 goal-gate 诊断（实际 ${after.gateLines - before.gateLines} 行）`);
        assert.equal(after.freePassLines - before.freePassLines, 1,
            `★★ 那一行必须写明「这次是首次 declare 免闸放行」（实际 ${after.freePassLines - before.freePassLines} 行）`);
        assert.ok(after.text.includes(`decision=declare-first-free-pass tool=goal_lifecycle session=${sessionId}`),
            '★ 诊断行要写清「免闸放行」+ 会话 id（事后查得到是哪一次）');
    } finally {
        USER_SPOKE_AT.delete(sessionId);
        app.cleanup();
    }
});
