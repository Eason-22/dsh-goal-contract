// task-38：同步按钮的第四态「同步丢了」——
//
// ★ 起因（用户 m03912 报障）：目标被标成 complete 之后，DSH 底部的「进行中目标」横幅消失了，
//   但插件的「同步」按钮仍然写着「已同步」—— 显示在骗人。
// ★ 根因：`formatSyncButtonState` 的 state 判定只看开关（enabled / available / broken），
//   「原生目标还在不在」（nativeGoalPresent）只喂给了 formatSyncOutcome（判失败原因），
//   从来没参与过 state 判定 ⇒ 没有失败原因 ⇒ state 永远是 'synced'。
// ★ 本单只做第一步「让显示如实」（加第四态），**不做自动重建**（另开单）。
//
// ★ 判定的关键（最容易做错的一处）：`sync` 参数**有两个调用点** ——
//   横幅那处 `formatSyncButtonState(nativeSync, failed, translate, loadFailure, { outcome, nativeGoal })` 带了 nativeGoal；
//   面板那处 `formatSyncButtonState(state?.nativeSync)` **根本不传 sync**。
//   所以「原生目标丢了」这个结论**只有调用方真的带了 nativeGoal 这个键时才成立**
//   —— 必须用 hasOwnProperty 判「键在不在」，绝不能只看 `syncInfo !== null`
//   （那样会把「只知道开关开着」的调用误判成「同步丢了」，面板那处就会假报）。
//
// ★ 本文件直接 `import { SYNC_BUTTON_STATES, formatSyncButtonState }`（这两个符号在 HEAD 上就已存在）
//   ⇒ 在 HEAD 版本上跑时报的是**断言失败**，不是 ERR_MODULE_NOT_FOUND（后者是假红）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { SYNC_BUTTON_STATES, formatSyncButtonState } from '../src/client.js';

/** 宿主有 goals 服务、开关开着（横幅与面板读到的都是这个形状）。 */
const ON = { available: true, enabled: true };

test('★ 同步按钮第四态「同步丢了」在状态表里：状态/图标/文案/翻译键齐全', () => {
  assert.deepEqual(
    Object.keys(SYNC_BUTTON_STATES).sort(),
    ['idle', 'lost', 'synced', 'unavailable'],
    '状态表正好四态（多一个少一个都不行）',
  );
  assert.equal(SYNC_BUTTON_STATES.lost.state, 'lost');
  assert.equal(SYNC_BUTTON_STATES.lost.icon, 'warn', '警告三角：和「无法同步」同一个图标');
  assert.equal(SYNC_BUTTON_STATES.lost.text, '同步丢了');
  assert.equal(SYNC_BUTTON_STATES.lost.localeKey, 'sync.lost');
});

test('★ 开关开着 + 原生目标还在 → 仍是「已同步」（第四态不许抢正常态）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: { id: 'x' } });
  assert.equal(view.state, 'synced');
  assert.equal(view.text, '已同步');
  assert.equal(view.icon, 'check');
});

test('★ 开关开着 + 原生目标已经不在（键在、值为 null）→ 「同步丢了」（本单的正题）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.equal(view.state, 'lost', '原生目标没了，不能再写「已同步」');
  assert.equal(view.text, '同步丢了');
  assert.equal(view.icon, 'warn');
  assert.equal(view.problem, false, '不是「这次同步失败」，是「目标已经不在」');
  assert.match(view.ariaLabel, /原生目标已经不在了/, '屏幕阅读器也读到真相');
});

test('★ 面板调用点（不传 sync）→ 旧行为不许回归：开关开着仍是「已同步」', () => {
  // 面板那处就是 `formatSyncButtonState(state?.nativeSync)` —— 一个参数都不多传。
  const view = formatSyncButtonState(ON);
  assert.equal(view.state, 'synced', '不知道原生目标还在不在时，不许瞎报「丢了」');
  assert.equal(view.text, '已同步');
  assert.equal(view.icon, 'check');
});

test('★ 只知道开关开着（sync 里没有 nativeGoal 这个键）→ 不许被误判成「同步丢了」', () => {
  const view = formatSyncButtonState(ON, false, null, null, { enabled: true });
  assert.equal(view.state, 'synced', '键不在 = 不知道，不是「没了」');
  assert.equal(view.text, '已同步');
});

test('★ 开关没开 → 「追踪目标设为本会话目标」（第四态与开关无关）', () => {
  const view = formatSyncButtonState({ available: true, enabled: false });
  assert.equal(view.state, 'idle');
  assert.equal(view.text, '追踪目标设为本会话目标');
  const view2 = formatSyncButtonState(
    { available: true, enabled: false },
    false,
    null,
    null,
    { nativeGoal: null },
  );
  assert.equal(view2.state, 'idle', '开关没开时说「丢了」是胡话');
});

test('★ 宿主没有 goals 服务 → 仍是「无法同步」（第四态不抢宿主的锅）', () => {
  const view = formatSyncButtonState(
    { available: false, enabled: true },
    false,
    null,
    null,
    { nativeGoal: null },
  );
  assert.equal(view.state, 'unavailable');
  assert.equal(view.text, '无法同步');
});

test('★ 这次同步真的失败 → 仍然显示真实原因（第四态不盖掉失败原因）', () => {
  const view = formatSyncButtonState(
    ON,
    false,
    null,
    null,
    { outcome: { status: 'skipped', reason: 'no-native-goal', message: '' }, nativeGoal: null },
  );
  assert.equal(view.state, 'unavailable');
  assert.equal(view.text, '原生目标不存在', '显示原因，不写「已同步」');
});

test('★ 「同步丢了」的 tooltip 不许说「已同步到 DSH 原生目标」（那是在骗人）', () => {
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.match(view.tooltip, /原生目标已经不在了/);
  assert.doesNotMatch(view.tooltip, /已同步到 DSH 原生目标/);
});

// ★★ 真值来源（不是猜的，是照着代码读出来的）：
//   · 客户端 toggle（src/client.js 的 GoalSyncButton）：`const next = !view.enabled;`
//     lost 态 view.enabled 仍是 true ⇒ **第一下**发出的是 `{ enabled: false }`（只关开关）。
//   · 服务端 src/state-route.js：只有 `parsed.value.enabled` 为真才调 `syncNativeGoalNow` 真重建；
//     否则走 `describeNativeSyncOutcome('disabled', 'switch-off')`（不重建）。
//   ⇒ 按钮上「点一下就能补回来」是**假话**：补回来要**连点两下**（先关、再开）。
//     所以文案必须承认两步，否则用户会以为第一下就该把原生目标建回来。
test('★ 「同步丢了」的文案必须承认：要连点两下才能补回来（第一下只是关开关）', () => {
  assert.match(
    SYNC_BUTTON_STATES.lost.aria,
    /连点两下|再点一下/,
    'aria 必须承认要两步（toggle 第一下是关开关，不是重建）',
  );
  assert.doesNotMatch(
    SYNC_BUTTON_STATES.lost.aria,
    /点一下补回来/,
    '不许说「点一下补回来」——第一下只是把同步开关关掉',
  );
  const view = formatSyncButtonState(ON, false, null, null, { nativeGoal: null });
  assert.match(
    view.tooltip,
    /连点两下|再点一下才会/,
    'tooltip 必须承认要两步（toggle 第一下是关开关，不是重建）',
  );
  assert.doesNotMatch(
    view.tooltip,
    /再点一次可补回来/,
    '不许说「再点一次可补回来」——第一下只是把同步开关关掉',
  );
});
