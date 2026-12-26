/**
 * ★★★ 0.5.3 真机修复（t24）：进度条左侧「同步按钮」的状态必须与账本实况一致。
 *
 * 真机报障（2026-12-16）：用户点确认 → 目标「已完成」→ 模型调 restart ⇒ 账本里
 * `restart` state=active、13/13 勾选一条不丢；可输入框上方进度条左侧那颗按钮还挂着
 * 绿色「✓ 已完成」。根因：`finished = goalDone || nativeDone || contractCompleted`
 * —— 「契约全勾完」（勾选不随 restart 清空）与「原生目标 phase=complete」都在绕开账本猜「完成了」。
 *
 * 修法（一个决定一条路）：**已完成 ⇔ 账本归约状态是 complete**（nativeSync.goalState，
 * 服务端按全量账本 reduceGoalState 算出来的）；「申请完成、等你确认」（账本里有 pending 的
 * 完成申请，自动续跑暂停）单独一态 awaiting「等你确认完成」；原生目标收尾了、账本却说
 * 还在进行中 ⇒ 错位告警 lost「同步丢了」（不是已完成、也不能说推进中）。
 *
 * ★ 判别力：本文件的用例在把 `finished` 改回旧公式（|| contractCompleted / || nativeDone）后
 *   必红 —— 见「反证」那条（临时副本改回旧公式 ⇒ 同一条 restart 场景算出 done）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    formatSyncButtonState,
    SYNC_BUTTON_STATES,
    createGoalSyncButton,
    createGoalPanel,
} from '../src/client.js';
import { reduceGoalState } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/sync-button-restart-state.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// 账本条目（时间正序）—— 与真机账本 session-5e257200 的 569–574 同形。
const E_DECLARE = { kind: 'declare', at: 1, state: 'active', reason: '首次声明目标契约' };
const E_ACCEPT_A = { kind: 'accept', at: 2, accept: { text: 'A1', checked: true } };
const E_ACCEPT_B = { kind: 'accept', at: 3, accept: { text: 'A2', checked: true } };
const E_REQUEST_PENDING = { kind: 'complete-requested', at: 10, request: { status: 'pending', at: 10 } };
const E_REQUEST_DECLINED = { kind: 'complete-requested', at: 11, request: { status: 'declined', at: 11 } };
const E_COMPLETE = { kind: 'complete', at: 20, state: 'complete', reason: '用户点了确认收尾' };
const E_RESTART = { kind: 'restart', at: 30, state: 'active', reason: '恢复目标：继续开工' };
const E_PAUSE_HUMAN = { kind: 'pause', at: 12, state: 'paused', reason: '等你拍板：方案 A 还是 B' };

const ALL_ACCEPTED = [E_DECLARE, E_ACCEPT_A, E_ACCEPT_B];
const PENDING_ENTRIES = [...ALL_ACCEPTED, E_REQUEST_PENDING];
const DECLINED_ENTRIES = [...ALL_ACCEPTED, E_REQUEST_DECLINED];
const COMPLETE_ENTRIES = [...ALL_ACCEPTED, E_REQUEST_PENDING, E_COMPLETE];
const RESTART_ENTRIES = [...COMPLETE_ENTRIES, E_RESTART];
const PAUSED_ENTRIES = [...ALL_ACCEPTED, E_PAUSE_HUMAN];

// 原生目标还活着（重启后重新同步成功：phase active）。
const NATIVE_ACTIVE_RUNNING = { state: 'active', phase: 'active', roundsStarted: 3 };
const NATIVE_ACTIVE_JUST_STARTED = { state: 'active', phase: 'active', roundsStarted: 0 };

const ON = { available: true, enabled: true, source: 'session', goalState: 'active' };

// 一次性组装「同步现场」（不抽命名函数，和别处一样用内联）。
const syncNow = (goalState, entries, nativeGoal, extra = {}) => formatSyncButtonState(
    { ...ON, goalState },
    false,
    null,
    null,
    { outcome: null, nativeGoal, entries, ...extra },
    true,
);

// ── 1. 真机 bug：完成 → 用户确认 → restart ⇒ 账本 active ⇒ 绝不许再「已完成」 ─────────────
test('★★★ t24 真机 bug：完成（用户点确认）→ restart（账本 active、勾选一条没丢）⇒ 按钮绝不许再显示「已完成」', () => {
    // 账本实况：restart 后状态归约回 active（权威读侧）。
    assert.equal(reduceGoalState(RESTART_ENTRIES).state, 'active', 'restart 后账本归约状态 = active');
    // 真机现场：验收全勾完（contractCompleted=true —— restart 不清勾选，所以它恒为 true）。
    // 原生目标已重新同步（phase active、跑过 3 轮）。
    const view = syncNow('active', RESTART_ENTRIES, NATIVE_ACTIVE_RUNNING, {
        contractCompleted: true,
        contractPending: false,
    });
    assert.notEqual(view.state, 'done', '★★ restart 后账本 active ⇒ 不许是完成态');
    assert.notEqual(view.text, '已完成', '★★ 不许再显示「已完成」');
    assert.equal(view.state, 'synced', '★ 账本 active + 原生目标在跑 ⇒ 已同步');
    assert.equal(view.text, '已同步 · 推进中', '★ 恢复后如实说「推进中」');
    assert.equal(view.icon, 'check', '★ 图标由同一份状态数据出');
    // 刚恢复、原生目标还没跑起来（roundsStarted=0）⇒ 「已同步 · 待启动」（同样是进行中类文案）。
    const fresh = syncNow('active', RESTART_ENTRIES, NATIVE_ACTIVE_JUST_STARTED, {
        contractCompleted: true,
        contractPending: false,
    });
    assert.equal(fresh.state, 'synced');
    assert.equal(fresh.text, '已同步 · 待启动', '★ 跑过 0 轮 ⇒ 「待启动」，不是「已完成」也还没到「推进中」');
    assert.ok(!/已完成/u.test(fresh.text));
});

// ── 2. 逐场景：每个场景都既断言 state 也断言文案（不只断言 state） ────────────────────────
test('★★ t24 逐场景：declare / 有进度 / 申请完成待确认 / 拒绝 / 真完成 / 恢复 / 暂停 各有各的态', () => {
    const rows = [];
    // a 首次 declare（进行中、无进度）
    rows.push(['a declare 新建进行中', syncNow('active', [E_DECLARE], NATIVE_ACTIVE_RUNNING), 'synced', '已同步 · 推进中']);
    // b 进行中、有进度（验收勾了一部分 → contractCompleted=false）
    rows.push(['b 进行中、有进度', syncNow('active', [E_DECLARE, E_ACCEPT_A], NATIVE_ACTIVE_RUNNING, { contractCompleted: false }), 'synced', '已同步 · 推进中']);
    // c 申请完成、等你确认（pending_confirmation；自动续跑暂停；验收全勾完）
    rows.push(['c 申请完成等你确认', syncNow('active', PENDING_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: true }), 'awaiting', '等你确认完成']);
    // d 用户拒绝（declined）仍进行中
    rows.push(['d 用户拒绝仍进行中', syncNow('active', DECLINED_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: true }), 'synced', '已同步 · 推进中']);
    // e 真正完成（用户确认后，账本 complete）
    rows.push(['e 真正完成', syncNow('complete', COMPLETE_ENTRIES, { state: 'complete', phase: 'complete' }, { contractCompleted: true }), 'done', '已完成']);
    // f 完成后 restart（active，勾选保留）← 真机 bug
    rows.push(['f 完成后 restart', syncNow('active', RESTART_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: true }), 'synced', '已同步 · 推进中']);
    // i paused 等你拍板（账本 paused；原生目标也许还活着）
    rows.push(['i 等你拍板（pause）', syncNow('paused', PAUSED_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: false }), 'paused', '同步已暂停']);
    for (const [label, view, state, text] of rows) {
        assert.equal(view.state, state, `${label}：state 应为 ${state}（实际 ${view.state} / ${view.text}）`);
        assert.equal(view.text, text, `${label}：文案应为 ${text}（实际 ${view.text}）`);
    }
    // 只有「真完成」那一行是已完成；其余任何一行都不许是 done / 已完成。
    for (const [label, view] of rows.filter(([name]) => !name.startsWith('e '))) {
        assert.notEqual(view.state, 'done', `${label}：不许是完成态`);
    }
    assert.notEqual(rows[5][1].text, '已完成', '★ restart 那行绝不能是「已完成」');
    // 暂停那一行的 tooltip 要说清是暂停（不是「已完成 / 同步丢了」那套话）。
    assert.match(rows[6][1].tooltip, /已暂停|暂停/u);
    // 「等你确认完成」那一行的 tooltip 说清「点了确认才结案、期间自动续跑暂停」。
    assert.match(rows[2][1].tooltip, /确认/u);
    assert.match(rows[2][1].tooltip, /自动续跑/u);
});

// ── 3. pending_confirmation 单独钉一条：验收全勾完 + 账本 active + 待确认 ⇒ 绝不「已完成」 ────
test('★★ t24：申请完成待确认（pending_confirmation）⇒ 按钮是「等你确认完成」，不是「已完成」', () => {
    // 即使验收全勾完、原生目标在跑：等候确认期间目标仍是「进行中」+ 自动续跑暂停。
    const view = syncNow('active', PENDING_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: true });
    assert.equal(view.state, 'awaiting');
    assert.equal(view.text, '等你确认完成');
    assert.notEqual(view.state, 'done');
    assert.notEqual(view.state, 'synced', '停着等你 —— 不是「推进中」');
    assert.ok(!/已完成/u.test(view.text));
    assert.ok(!/推进中/u.test(view.text));
    assert.equal(SYNC_BUTTON_STATES.awaiting.text, '等你确认完成', '状态表与判定器同一份文案');
    // 对照组 1：用户拒绝（declined）⇒ 不等了，回到推进中。
    const declined = syncNow('active', DECLINED_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: true });
    assert.equal(declined.state, 'synced');
    assert.equal(declined.text, '已同步 · 推进中');
    // 对照组 2：用户点了确认（账本写 complete）⇒ 才是已完成。
    const closed = syncNow('complete', COMPLETE_ENTRIES, { state: 'complete', phase: 'complete' }, { contractCompleted: true });
    assert.equal(closed.state, 'done');
    assert.equal(closed.text, '已完成');
});

// ── 4. 原生目标同步开启 / 关闭 / 错位 ────────────────────────────────────────────────
test('★ t24 原生目标同步：关闭时只表达开关；开启且原生 completed 但账本 active ⇒ 错位告警（不是已完成）', () => {
    // ① 同步关着：按钮只表达开关（「点此开启同步」/「未创建目标」），绝不显示「已完成」。
    const off = formatSyncButtonState(
        { available: true, enabled: false, source: 'session', goalState: 'complete' },
        false, null, null,
        { outcome: null, nativeGoal: { state: 'complete', phase: 'complete' }, entries: COMPLETE_ENTRIES, contractCompleted: true },
        true,
    );
    assert.equal(off.state, 'idle');
    assert.equal(off.text, '已创建目标，点此开启同步');
    assert.ok(!/已完成/u.test(off.text), '开关关着时按钮只说开关，不说已完成');
    // ② 同步开着 + 原生目标 completed + 账本 active（restart 没重同步成 / 别处把原生结了）⇒ 错位。
    const skewed = syncNow('active', RESTART_ENTRIES, { state: 'complete', phase: 'complete' }, { contractCompleted: true });
    assert.notEqual(skewed.state, 'done', '★★ 账本 active ⇒ 哪怕原生 phase=complete 也不许说已完成');
    assert.notEqual(skewed.text, '已同步 · 推进中', '★ 原生目标已经不会再推进了，不许说在推进');
    assert.equal(skewed.state, 'lost', '★ 原生目标收尾了、账本说还在进行中 ⇒ 告警（同步丢了），提示里本来就说「可能被标成完成」');
    assert.ok(!/已完成/u.test(skewed.text));
    // ③ 同步开着 + 原生目标不在（被收走）+ 账本 active ⇒ 同步丢了（旧口径保持）。
    const gone = syncNow('active', ALL_ACCEPTED, null, { contractCompleted: false });
    assert.equal(gone.state, 'lost');
    // ④ 同步开着 + 原生目标 completed + 账本 complete ⇒ 真正完成（账本优先）。
    const done = syncNow('complete', COMPLETE_ENTRIES, { state: 'complete', phase: 'complete' }, { contractCompleted: true });
    assert.equal(done.state, 'done');
    // ⑤ 原生 paused/blocked + 账本 active ⇒ 同步已暂停（旧口径保持）。
    const nativePaused = syncNow('active', ALL_ACCEPTED, { state: 'paused', phase: 'paused' }, { contractCompleted: false });
    assert.equal(nativePaused.state, 'paused');
    assert.equal(nativePaused.text, '同步已暂停');
    // ⑥ 账本 paused（等你拍板）+ 原生目标还在跑 ⇒ 也是已暂停（以前这里会显示「推进中」—— t24 一并收口）。
    const ledgerPaused = syncNow('paused', PAUSED_ENTRIES, NATIVE_ACTIVE_RUNNING, { contractCompleted: false });
    assert.equal(ledgerPaused.state, 'paused');
    assert.equal(ledgerPaused.text, '同步已暂停');
});

// ── 5. 刷新后从账本重放（不依赖内存态） ────────────────────────────────────────────────
test('★ t24 刷新重放：不依赖任何内存态 —— 只拿账本 entries + reduceGoalState 重算，restart 后照样是「进行中」类文案', () => {
    // 重放器：只吃「账本条目」与「原生目标当前状态」，完全从零算起（等价于刷新后重新拉状态路由）。
    const replay = (entries, nativeGoal, extra = {}) => {
        const board = reduceGoalState(entries);
        return formatSyncButtonState(
            { available: true, enabled: true, source: 'session', goalState: board.state },
            false, null, null,
            {
                outcome: null,
                nativeGoal,
                entries,
                contractCompleted: true,
                contractPending: extra.contractPending === true,
            },
            true,
        );
    };
    assert.equal(replay(RESTART_ENTRIES, NATIVE_ACTIVE_RUNNING).state, 'synced');
    assert.equal(replay(RESTART_ENTRIES, NATIVE_ACTIVE_RUNNING).text, '已同步 · 推进中');
    assert.equal(replay(COMPLETE_ENTRIES, { state: 'complete', phase: 'complete' }).state, 'done');
    assert.equal(replay(PENDING_ENTRIES, NATIVE_ACTIVE_RUNNING).state, 'awaiting');
    // 两条 idempotent：重启前后同一份账本 ⇒ 同一份结论（不靠“上次看到过什么”）。
    assert.deepEqual(replay(RESTART_ENTRIES, NATIVE_ACTIVE_RUNNING), replay(RESTART_ENTRIES, NATIVE_ACTIVE_RUNNING));
});

// ── 6. 旁路：phase 是历史、契约是现在 ────────────────────────────────────────────────
test('★ t24：账本 complete 但契约又追加了没勾完的验收（contractPending）⇒ 不算已完成', () => {
    const view = formatSyncButtonState(
        { ...ON, goalState: 'complete' },
        false, null, null,
        { outcome: null, nativeGoal: NATIVE_ACTIVE_RUNNING, entries: COMPLETE_ENTRIES, contractCompleted: false, contractPending: true },
        true,
    );
    assert.notEqual(view.state, 'done', '账本说完成、可当前契约还有没勾完的验收 ⇒ 不许说已完成');
    assert.notEqual(view.text, '已完成');
});

// ── 7. 判别力：改回旧公式必红 ──────────────────────────────────────────────────────────
test('★★★ t24 反证：把 finished 改回旧公式（|| nativeDone || contractCompleted）⇒ 同一条 restart 场景算出「已完成」（当场红）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-t24-mut-'));
    try {
        fs.cpSync(path.join(ROOT, 'src'), path.join(tmp, 'src'), { recursive: true });
        const mutatedPath = path.join(tmp, 'src', 'client.js');
        const text = fs.readFileSync(mutatedPath, 'utf8');
        const needle = 'const finished = ledgerKnown && goalDone;';
        assert.ok(text.includes(needle), '★ 源码里要有 t24/t32 的 finished 推导（测试锚点）');
        // ★★ t32（中-3）：旧兜底里的 contractCompleted 已删 ⇒ 变异体直接写出等价旧公式
        //   `goalDone || nativeDone || (contractCompleted 看输入)`（模拟「账本未知也退回旧口径」）。
        fs.writeFileSync(
            mutatedPath,
            text.replace(needle, 'const finished = goalDone || nativeDone || (syncInfo !== null && syncInfo.contractCompleted === true);'),
            'utf8',
        );
        const mutated = await import(`${pathToFileURL(mutatedPath).href}?t24=${Date.now()}`);
        const inputs = [
            { available: true, enabled: true, source: 'session', goalState: 'active' },
            false, null, null,
            { outcome: null, nativeGoal: NATIVE_ACTIVE_RUNNING, entries: RESTART_ENTRIES, contractCompleted: true, contractPending: false },
            true,
        ];
        // 改回旧公式 ⇒ 契约全勾完 / 原生完成都会绕过账本 ⇒ restart 后照样判「已完成」。
        const broken = mutated.formatSyncButtonState(...inputs);
        assert.equal(broken.state, 'done', '★ 旧公式下 restart 后确实是 done ⇒ 本文件的用例改回必红');
        assert.equal(broken.text, '已完成');
        // 修好的这份（真源码）：同输入 ⇒ synced / 推进中。
        const fixed = formatSyncButtonState(...inputs);
        assert.equal(fixed.state, 'synced');
        assert.equal(fixed.text, '已同步 · 推进中');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

// ── 8. R10-F3：账本状态**未知**时，不许说「同步丢了」 ──────────────────────────
//
// ★ 病根（t36 复审）：「错位 lost」那一支只看「原生目标已收尾 + 账本不是已完成」，
//   而**账本状态未知**（调用方没传 goalState / 取数失败）时它也成立
//   ⇒ 按钮显示「同步丢了」—— 那是**指控**（「原生目标已经不在了」），
//   而实情只是「**不知道**账本状态」⇒ 莫须有的指控。
// ★ 修法：那一支要求**账本状态已知**（ledgerKnown）；未知走保守口径。
test('★★ R10-F3：账本状态未知 + 原生目标 complete ⇒ 不许显示「同步丢了」（不知道 ≠ 丢了）', () => {
    const unknown = formatSyncButtonState(
        { available: true, enabled: true, source: 'session' },
        false,
        null,
        null,
        { outcome: null, nativeGoal: { state: 'complete', phase: 'complete', roundsStarted: 3 }, entries: [] },
        true,
    );
    assert.notEqual(unknown.state, 'lost', '★★ 账本状态未知 ⇒ 不许指控「同步丢了」（实际 ' + unknown.state + '）');
    assert.notEqual(unknown.text, '同步丢了', '★★ 文案也不许是「同步丢了」');
    assert.equal(unknown.state, 'synced', '★ 未知时走保守口径（同步那条线本身没坏）');

    // ★ 对照组：账本状态**已知**（active）+ 原生目标已收尾 ⇒ 那才是真的「错位」⇒ lost。
    const known = syncNow('active', ALL_ACCEPTED, { state: 'complete', phase: 'complete', roundsStarted: 3 });
    assert.equal(known.state, 'lost', '★ 账本说还在跑、原生已收尾 ⇒ 那才是「同步丢了」');
    assert.equal(known.text, '同步丢了');
});

// ── 8. 界面级：真渲染同步按钮（进度条左侧那颗）＋ 面板徽标 ─────────────────────────────
const FAKE_REACT = [
    (harness) => Object.fromEntries([
        ['createElement', (type, props, ...children) => ({ type, props: props ?? {}, children })],
        ['useState', (initial) => {
            const i = harness.cursor++;
            if (harness.list.length <= i) {
                harness.list[i] = typeof initial === 'function' ? initial() : initial;
            }
            const set = (next) => {
                harness.list[i] = typeof next === 'function' ? next(harness.list[i]) : next;
            };
            return [harness.list[i], set];
        }],
        ['useEffect', (effect) => {
            const cleanup = effect();
            if (typeof cleanup === 'function') harness.cleanups.push(cleanup);
        }],
        ['useRef', () => ({ current: null })],
    ]),
];
const WALK = [
    (tree) => {
        const stack = [{ node: tree, parent: null }];
        const out = [];
        while (stack.length > 0) {
            const entry = stack.pop();
            const node = entry.node;
            if (Array.isArray(node)) {
                for (const item of node) stack.push({ node: item, parent: entry.parent });
                continue;
            }
            if (!node || typeof node !== 'object') continue;
            if (typeof node.type === 'string' || node.props) out.push({ node, parent: entry.parent });
            for (const child of node.children ?? []) stack.push({ node: child, parent: node });
        }
        return out;
    },
];
const TEXT = [
    (node, out = []) => {
        if (typeof node === 'string') { out.push(node); return out; }
        if (Array.isArray(node)) { for (const item of node) TEXT[0](item, out); return out; }
        if (!node || typeof node !== 'object') return out;
        for (const child of node.children ?? []) TEXT[0](child, out);
        return out;
    },
];

test('★★ t24 界面级：真渲染同步按钮 —— restart 后显示「已同步 · 推进中」；待确认显示「等你确认完成」；都不是「已完成」', async () => {
    const HARNESS = () => ({ list: [], cursor: 0, cleanups: [] });
    const originalFetch = globalThis.fetch;
    const renderButton = async (payload) => {
        const harness = HARNESS();
        try {
            globalThis.fetch = async () => ({ status: 200, json: async () => payload });
            const React = FAKE_REACT[0](harness);
            harness.cursor = 0;
            // 第一遍：把初始取数发出去（effect 真跑）。
            createGoalSyncButton(React)({ sessionId: 's1' }).type({ sessionId: 's1' });
            await new Promise((resolve) => { setTimeout(resolve, 30); });
            // 第二遍：状态已到位 → 取按钮节点。
            harness.cursor = 0;
            const tree = createGoalSyncButton(React)({ sessionId: 's1' }).type({ sessionId: 's1' });
            const nodes = WALK[0](tree);
            return nodes.find((entry) => entry.node.type === 'button');
        } finally {
            for (const cleanup of harness.cleanups) {
                try { cleanup(); } catch { /* 清理失败不影响结论 */ }
            }
        }
    };
    const BASE_CONTRACT = {
        objective: '把导出功能补齐',
        acceptance: [{ title: 'A1', milestones: [{ id: 'a1', title: '验收一' }, { id: 'a2', title: '验收二' }] }],
    };
    try {
        // ① restart 之后：账本 active、勾选全在（contractCompleted=true）、原生目标在跑。
        const restarted = await renderButton({
            ok: true,
            contract: BASE_CONTRACT,
            revision: 3,
            entries: RESTART_ENTRIES,
            nativeSync: { available: true, enabled: true, source: 'session', goalState: 'active' },
            nativeGoal: { phase: 'active', state: 'active', roundsStarted: 3 },
        });
        assert.ok(restarted, '按钮要渲染出来');
        assert.equal(restarted.node.props['data-state'], 'synced', '★★ restart 后按钮的 data-state 是 synced，不是 done');
        const restartedText = TEXT[0](restarted.node).join('');
        assert.match(restartedText, /已同步 · 推进中/u, `按钮文案（实际 ${restartedText}）`);
        assert.ok(!/已完成/u.test(restartedText), '★★ 按钮上不许出现「已完成」');
        assert.ok(!/已完成/u.test(String(restarted.node.props['aria-label'] ?? '')), 'aria 也不许说已完成');

        // ② 申请完成、等你确认：账本 active + pending 的完成申请、验收全勾完。
        const pending = await renderButton({
            ok: true,
            contract: BASE_CONTRACT,
            revision: 3,
            entries: PENDING_ENTRIES,
            nativeSync: { available: true, enabled: true, source: 'session', goalState: 'active' },
            nativeGoal: { phase: 'active', state: 'active', roundsStarted: 3 },
        });
        assert.equal(pending.node.props['data-state'], 'awaiting', '★★ wait 确认期间按钮是 awaiting');
        assert.equal(TEXT[0](pending.node).join(''), '等你确认完成');
        assert.ok(!/已完成/u.test(TEXT[0](pending.node).join('')), '待确认时不许显示已完成');

        // ③ 真正完成（账本 complete）⇒ 才显示「已完成」。
        const done = await renderButton({
            ok: true,
            contract: BASE_CONTRACT,
            revision: 3,
            entries: COMPLETE_ENTRIES,
            nativeSync: { available: true, enabled: true, source: 'session', goalState: 'complete' },
            nativeGoal: { phase: 'complete', state: 'complete', roundsStarted: 3 },
        });
        assert.equal(done.node.props['data-state'], 'done');
        assert.equal(TEXT[0](done.node).join(''), '已完成');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('★★ t24 界面级：面板徽标与按钮同一套状态 —— restart 后不写「已完成」；待确认写「等你确认完成」', () => {
    const CONTRACT = { objective: '把导出功能补齐', acceptance: [{ title: 'A1', milestones: [{ id: 'a1', title: '验收一' }] }] };
    const renderPanelBadge = (state) => {
        const states = [state, null, 'all', true, null, '', { loaded: true, options: [], unavailable: false, notice: '' }, 0];
        let index = 0;
        const React = {
            createElement: (type, props, ...children) => ({ type, props, children }),
            useState: () => [states[index++], () => {}],
            useEffect: () => {},
            useRef: () => ({ current: null }),
        };
        const tree = createGoalPanel(React)({ sessionId: 's1' });
        const badge = WALK[0](tree).find((entry) => entry.node.props?.key === 'sync');
        return badge ? badge.node : null;
    };
    // restart 后：账本 active、勾选全在。
    const restarted = renderPanelBadge({
        contract: CONTRACT, revision: 3, entries: RESTART_ENTRIES,
        nativeSync: { available: true, enabled: true, goalState: 'active' },
        nativeGoal: { phase: 'active', roundsStarted: 3 },
    });
    assert.ok(restarted, '面板同步徽标在');
    assert.equal(TEXT[0](restarted).join(''), '已同步', '★ restart 后面板徽标说「已同步」，不是「已完成」');
    assert.ok(!/已完成/u.test(TEXT[0](restarted).join('')));
    // 待确认：徽标写「等你确认完成」（警告色），与按钮同一个判定器。
    const pending = renderPanelBadge({
        contract: CONTRACT, revision: 3, entries: PENDING_ENTRIES,
        nativeSync: { available: true, enabled: true, goalState: 'active' },
        nativeGoal: { phase: 'active', roundsStarted: 3 },
    });
    assert.equal(TEXT[0](pending).join(''), '等你确认完成');
    assert.equal(pending.props.style.color, 'var(--dsw-alias-state-warn-primary)');
    // 真正完成：徽标才写「已完成」。
    const done = renderPanelBadge({
        contract: CONTRACT, revision: 3, entries: COMPLETE_ENTRIES,
        nativeSync: { available: true, enabled: true, goalState: 'complete' },
        nativeGoal: { phase: 'complete', roundsStarted: 3 },
    });
    assert.equal(TEXT[0](done).join(''), '已完成');
});
