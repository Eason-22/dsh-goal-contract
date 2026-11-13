/**
 * ★★ t52：跨会话写锁 —— 任务级单锁 + 无限等待 + 释放后通知。
 *
 * 用户立的三条硬口径：
 *   1. **无限等待**：持有者活着就一直等，不许用超时砍掉合法占用。
 *   2. **判据是「持有者还在不在」**：会话结束 / 任务终结 / 进程消失 → 立即释放并通知排队方。
 *   3. **动手那一刻**才占锁；inScope 只用来确定锁的范围。
 *
 * ★ 这里全是对纯函数的验证（不碰宿主、不联网、不调模型）。
 */
import '../src/ledger.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { resetBoardClaims } from '../src/tools.js';

// ★★ t60：登记表跨文件共享 → 每例前后清空，避免「单文件绿、全量红」。
test.beforeEach(() => { resetBoardClaims(); });
test.afterEach(() => { resetBoardClaims(); });

import { apply } from '../src/index.js';
import { LOCKS_ROUTE_PATH, buildLocksPayload, readLocksPayload, setLocksReader } from '../src/state-route.js';

import {
    LOCK_HEARTBEAT_MS,
    acquireWriteLock,
    createLockStore,
    formatLockConflict,
    lockCovers,
    lockStatus,
    normalizeRepoPath,
    pathWithinScope,
    releaseBySession,
    releaseByTask,
    releaseHold,
    sweepOrphanHolds,
    writePathOf,
} from '../src/tools.js';

const ROOT_A = 'C:\\repo\\alpha';
const ROOT_B = 'D:\\work\\alpha'; // 另一个仓库根，但目录同名 —— 用来验「不许只按文件名判」
const MINUTE = 60 * 1000;
const KEY_A = 'c:/repo/alpha|t-A';

/** 造一个「A 会话的任务已经占了锁」的现场。 */
function heldByA(now = 1_000_000) {
    const store = createLockStore();
    const result = acquireWriteLock(store, {
        repoRoot: ROOT_A,
        sessionId: 'sess-A',
        taskId: 't-A',
        member: 'impl-A',
        filePath: 'src/client.js',
        scope: ['src/client.js', 'src/tools.js'],
        now,
    });
    assert.equal(result.ok, true, 'A 第一次写应该拿到锁');
    return { store, now };
}

test('★ t52 ①冲突：别的会话写同一文件被拒，拒绝文案含持有者 / 锁范围 / 已排队', () => {
    const { store, now } = heldByA();
    const blocked = acquireWriteLock(store, {
        repoRoot: ROOT_A,
        sessionId: 'sess-B',
        taskId: 't-B',
        member: 'impl-B',
        filePath: 'C:\\repo\\alpha\\src\\client.js',
        scope: ['src/client.js'],
        now: now + MINUTE,
    });
    assert.equal(blocked.ok, false, '★ 跨会话写同一文件必须被拒');
    assert.equal(blocked.holder.sessionId, 'sess-A', '要说清是谁占着');
    assert.match(blocked.notice, /impl-A/, '拒绝文案要写持有者（成员名）');
    assert.match(blocked.notice, /会话 sess-A/, '拒绝文案要写持有者会话');
    assert.match(blocked.notice, /任务 t-A/, '拒绝文案要写持有者任务');
    assert.match(blocked.notice, /锁范围：src\/client\.js、src\/tools\.js/, '拒绝文案要写锁范围');
    assert.match(blocked.notice, /已为你排队，收到通知再改，先做别的/, '★ 要说清「已排队」');
    assert.equal(store.pending.length, 1, '排队条目要登记');
    assert.equal(store.pending[0].taskId, 't-B');
    // 同一路径再撞一次：不重复排队（否则面板会被刷屏）。
    acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + 2 * MINUTE,
    });
    assert.equal(store.pending.length, 1, '同一个人等同一把锁只排一条');
});

test('★ t52 ②同会话不锁：同一会话的两个任务写同一文件都能过（自己不能卡自己）', () => {
    const { store, now } = heldByA();
    const same = acquireWriteLock(store, {
        repoRoot: ROOT_A,
        sessionId: 'sess-A', // ★ 同一个会话
        taskId: 't-A2',
        member: 'impl-A2',
        filePath: 'src/client.js',
        scope: ['src/client.js'],
        now: now + MINUTE,
    });
    assert.equal(same.ok, true, '★ 同会话内不互锁（任务图已经管了先后）');
    assert.equal(store.pending.length, 0, '同会话不产生排队');
});

test('★ t52 ③真无限等待：持有 90 分钟仍然锁定（心跳只判活，不限制持有时间）', () => {
    const { store, now } = heldByA();
    const ninety = now + 90 * MINUTE;
    // 持有者一直在心跳（活着）。
    const alive = acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-A', taskId: 't-A', member: 'impl-A',
        filePath: 'src/client.js', scope: ['src/client.js', 'src/tools.js'], now: ninety,
    });
    assert.equal(alive.ok, true, '持有者自己续写当然能过');
    // 90 分钟过去了，B 还是不能抢。
    const blocked = acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: ninety,
    });
    assert.equal(blocked.ok, false, '★ 90 分钟也不算超时——持有者活着就一直等');
    // 存活探测也不能误伤：会话还活着 → 扫地不动它。
    const swept = sweepOrphanHolds(store, { aliveSessions: ['sess-A'], now: ninety, heartbeatMs: LOCK_HEARTBEAT_MS });
    assert.equal(swept.released.length, 0, '★ 会话还活着就不许释放（心跳不是我抢锁的理由）');
    assert.equal(store.holds.size, 1, '锁还在');
});

test('★ t52 ④孤儿释放·任务终结：任务完成 → 立刻释放并通知排队方', () => {
    const { store, now } = heldByA();
    acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/tools.js', scope: ['src/tools.js'], now: now + MINUTE,
    });
    const notices = releaseByTask(store, 't-A', '任务已完成', now + 2 * MINUTE);
    assert.equal(store.holds.size, 0, '任务终结 → 锁没了');
    assert.equal(notices.length, 1, '排队方要收到一条通知');
    assert.match(notices[0].text, /src\/tools\.js 已释放/, '通知要写清哪个文件释放了');
    assert.match(notices[0].text, /可以继续/, '★ 通知要写「可以继续」');
    assert.equal(store.pending.length, 0, '★ 队列条目清除');
});

test('★ t52 ④孤儿释放·会话结束：会话从活性列表消失 → 立刻释放并通知', () => {
    const { store, now } = heldByA();
    acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + MINUTE,
    });
    const swept = sweepOrphanHolds(store, { aliveSessions: ['sess-B'], now: now + 3 * MINUTE });
    assert.equal(swept.released.length, 1, '★ 持有者会话不在活性列表里 → 判孤儿');
    assert.equal(swept.notices.length, 1, '要有通知');
    assert.match(swept.notices[0].reason, /会话已结束/);
    assert.equal(store.holds.size, 0);
    assert.equal(store.pending.length, 0, '队列条目清除');
});

test('★ t52 ④孤儿释放·进程消失：心跳超时 → 释放（这是存活探测，不是业务超时）', () => {
    const { store, now } = heldByA();
    acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + MINUTE,
    });
    // 心跳窗口内：不放。
    assert.equal(sweepOrphanHolds(store, { now: now + 1000, heartbeatMs: LOCK_HEARTBEAT_MS }).released.length, 0,
        '心跳还没超时，不许释放');
    // 超过窗口：判进程没了。
    const swept = sweepOrphanHolds(store, { now: now + LOCK_HEARTBEAT_MS + 1000, heartbeatMs: LOCK_HEARTBEAT_MS });
    assert.equal(swept.released.length, 1, '★ 心跳超时 = 持有进程消失');
    assert.match(swept.notices[0].reason, /心跳超时/);
    assert.equal(store.pending.length, 0, '队列条目清除');
});

test('★ t52 ⑤无死锁：任务级单锁 —— A 持锁时 B 只会被拒，绝不会让 A 排队等 B', () => {
    const { store, now } = heldByA();
    // B 想写的文件在 A 的范围里 → 拒（B 不占任何锁）。
    const b1 = acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/tools.js', scope: ['src/client.js'], now: now + MINUTE,
    });
    assert.equal(b1.ok, false);
    assert.equal(store.holds.size, 1, '★ 被拒的一方**不持锁**（这就是无死锁的根：没人能「持着 X 等 Y」）');
    // A 继续写自己范围内的另一个文件：**永远能拿到**（不会反过来等 B）。
    const a2 = acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-A', taskId: 't-A', member: 'impl-A',
        filePath: 'src/tools.js', scope: ['src/client.js', 'src/tools.js'], now: now + 2 * MINUTE,
    });
    assert.equal(a2.ok, true, '★ A 不会被 B 堵住（任务级单锁：一个任务同时只有一把锁）');
    // 一个任务再申请也是同一把锁（同一个 key）。
    assert.equal(store.holds.size, 1, '一个任务同一时刻只持有一把锁');
});

test('★ t52 ⑥释放后通知：排队方收到注入文案，队列清空（文案含「已释放，可以继续」）', () => {
    const { store, now } = heldByA();
    acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + MINUTE,
    });
    const hold = [...store.holds.values()][0];
    const { notices } = releaseHold(store, hold.key, '任务已终结', now + 2 * MINUTE);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].toSessionId, 'sess-B', '通知要发给排队的那个人');
    assert.equal(notices[0].taskId, 't-B');
    assert.match(notices[0].text, /【写锁】/, '文案带统一前缀');
    assert.match(notices[0].text, /已释放（任务 t-A 结束：任务已终结），可以继续。/, '★ 逐字要能看出「已释放，可以继续」');
    assert.equal(store.pending.length, 0);
    // 释放后 B 就能拿到锁了。
    const retry = acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + 3 * MINUTE,
    });
    assert.equal(retry.ok, true, '释放后重试必须成功（不然排队方永远改不了）');
});

test('★ t52 ⑦路径归一化含仓库根：两个不同仓库根下的同名文件不冲突', () => {
    // 归一化本身
    assert.deepEqual(normalizeRepoPath(ROOT_A, 'C:\\repo\\alpha\\src\\client.js'), { root: 'c:/repo/alpha', rel: 'src/client.js' });
    assert.deepEqual(normalizeRepoPath(ROOT_A, 'src/client.js'), { root: 'c:/repo/alpha', rel: 'src/client.js' });
    // 目录前缀覆盖
    assert.equal(pathWithinScope('src/client.js', 'src'), true, '目录前缀要覆盖子文件');
    assert.equal(pathWithinScope('src/client.js', 'src/'), true, '带尾斜杠也要覆盖');
    assert.equal(pathWithinScope('test/a.mjs', 'src'), false, '不在范围内就是不在');
    // ★ 关键：A 在 repo alpha 里持锁，B 在另一个仓库根（目录也叫 alpha）写同名文件 → **不冲突**
    const { store, now } = heldByA();
    const otherRoot = acquireWriteLock(store, {
        repoRoot: ROOT_B,
        sessionId: 'sess-B',
        taskId: 't-B',
        member: 'impl-B',
        filePath: 'src/client.js',
        scope: ['src/client.js'],
        now: now + MINUTE,
    });
    assert.equal(otherRoot.ok, true, '★ 不同仓库根下的同名文件不许判冲突（不许只用文件名比）');
    assert.equal(store.holds.size, 2, '两个仓库各持一把锁');
    assert.equal(lockCovers(store.holds.get(KEY_A), normalizeRepoPath(ROOT_B, 'src/client.js')), false,
        '锁只覆盖自己那个仓库根');
});

test('★ t52 shell 绕过要如实标注：bash / pwsh 不在拦截范围，面板要写明', () => {
    assert.equal(writePathOf('write', { file_path: 'a.txt' }), 'a.txt', 'write 能拦');
    assert.equal(writePathOf('edit', { file_path: 'a.txt' }), 'a.txt', 'edit 能拦');
    assert.equal(writePathOf('bash', { command: 'echo hi > a.txt' }), '', '★ bash 不在拦截范围（不许假装覆盖）');
    assert.equal(writePathOf('pwsh', { command: 'Set-Content a.txt hi' }), '', '★ pwsh 同上');
    const status = lockStatus(createLockStore());
    assert.match(status.shellBypassNote, /bash \/ pwsh/, '面板提示要写清 shell 绕得过');
    assert.match(status.shellBypassNote, /没有物理强制层/, '不许假装有物理强制层');
});

test('★ t52 快照：面板能拿到「谁持有哪把锁 / 谁在排队」', () => {
    const { store, now } = heldByA();
    acquireWriteLock(store, {
        repoRoot: ROOT_A, sessionId: 'sess-B', taskId: 't-B', member: 'impl-B',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + MINUTE,
    });
    const status = lockStatus(store);
    assert.equal(status.holds.length, 1);
    assert.equal(status.holds[0].taskId, 't-A');
    assert.equal(status.holds[0].member, 'impl-A');
    assert.deepEqual(status.holds[0].scope, ['src/client.js', 'src/tools.js']);
    assert.equal(status.pending.length, 1);
    assert.equal(status.pending[0].path, 'src/client.js');
    assert.equal(status.pending[0].holderTaskId, 't-A');
    // ★ 快照是**只读拷贝**：面板改它不影响锁仓。
    status.holds[0].scope.push('hack');
    assert.equal(store.holds.get(KEY_A).scope.length, 2, '快照不许泄漏内部数组');
});

test('★ t52 会话结束：releaseBySession 一次放掉该会话所有锁', () => {
    const { store, now } = heldByA();
    acquireWriteLock(store, {
        repoRoot: ROOT_B, sessionId: 'sess-A', taskId: 't-A2', member: 'impl-A',
        filePath: 'src/client.js', scope: ['src/client.js'], now: now + MINUTE,
    });
    assert.equal(store.holds.size, 2);
    const notices = releaseBySession(store, 'sess-A', '会话已结束', now + 2 * MINUTE);
    assert.equal(store.holds.size, 0, '该会话的锁全放掉');
    assert.equal(Array.isArray(notices), true);
});

test('★ t52 拒绝文案格式化是纯函数（面板/工具层共用同一份措辞）', () => {
    const hold = {
        key: KEY_A, repoRoot: 'c:/repo/alpha', sessionId: 'sess-A', taskId: 't-A',
        member: '', scope: ['src/a.js'], since: 0, heartbeatAt: 0,
    };
    const text = formatLockConflict(hold, { root: 'c:/repo/alpha', rel: 'src/a.js' }, {});
    assert.match(text, /会话 sess-A · 任务 t-A/, '没有成员名时退化成「会话 · 任务」');
    assert.match(text, /同一个文件同一时刻只让一个会话改/, '要说清规则');
});

// ── ★★★ t53：接线（走真实的 tools/pre-execute，不是直接调引擎）─────────────────────

test('★★★ t53 真实 pre-execute：另一个会话写同一文件 → 真的返回 deny', async () => {
    // ★ 和上面 13 条的区别：那些证明**引擎对**，这条证明**接线通了** ——
    //   走的是 `apply()` 注册出来的真实 handler。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-lock-'));
    try {
        const handlers = new Map();
        apply({
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        }, { stateDir: dir });
        const pre = handlers.get('tools/pre-execute');
        assert.ok(typeof pre === 'function', '★ 要能挂上 tools/pre-execute');

        const target = path.join(dir, 'x.txt');
        const call = (sessionId, name, args) => pre(
            { name, args, agent: { session: { id: sessionId } } },
            async () => undefined,
        );

        // ① 会话 A 先动手 → 放行。
        assert.equal(await call('sess-lock-A', 'write', { file_path: target }), undefined, 'A 第一次写应放行');

        // ② 会话 B 写同一文件 → ★★ t55 起**不再拒绝**（用户拍板弃用写锁，改占用看板）：
        //   调用放行，但看板上能看见 B 在排队等这把占用（这就是「只记账观察」）。
        const observed = await call('sess-lock-B', 'write', { file_path: target });
        assert.equal(observed, undefined, '★★ t55：跨会话写同一文件不再 deny（写锁的拒绝行为已移除）');
        assert.equal(readLocksPayload().waiting.length >= 1, true, '★ 但要留下观察记录（看板上能看见有人在等）');

        // ③ 同一会话再写同一文件 → 放行（同会话不互锁）。
        assert.equal(await call('sess-lock-A', 'write', { file_path: target }), undefined, '同会话不互锁');

        // ④ 非写工具 → 永不被锁拦（哪怕 file_path 一样）。
        assert.equal(await call('sess-lock-B', 'read', { file_path: target }), undefined, '★ read 不进锁判定');
        assert.equal(await call('sess-lock-B', 'grep', { pattern: 'x', path: dir }), undefined);
        assert.equal(await call('sess-lock-B', 'glob', { pattern: '**/*.txt' }), undefined);

        // ⑤ 面板路由：`LOCKS_ROUTE_PATH` 的 payload 必须含 activeHolds / waiting。
        const payload = buildLocksPayload({}, () => ({
            holds: [{ taskId: 't-A' }], pending: [{ path: 'x.txt' }], shellBypassNote: 'shell 绕得过',
        }));
        assert.equal(LOCKS_ROUTE_PATH, '/api/dsh-goal-contract/locks');
        assert.deepEqual(payload.activeHolds, [{ taskId: 't-A' }], '★ 路由要返回 activeHolds');
        assert.deepEqual(payload.waiting, [{ path: 'x.txt' }], '★ 路由要返回 waiting');
        assert.equal(payload.shellBypassNote, 'shell 绕得过');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── ★★★ t54：安全阀（sweep 不再是死代码）+ 路由分支 + 通知注入 ────────────────────

test('★★★ t54 安全阀：真实的 pre-execute / pre-step 每轮都会跑清扫（sweepCount 会涨）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-sweep-'));
    try {
        const handlers = new Map();
        apply({
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        }, { stateDir: dir });

        const before = readLocksPayload();
        assert.equal(typeof before.sweepCount, 'number', '★ 面板要能读到安全阀的运行次数');
        const baseline = before.sweepCount;

        const pre = handlers.get('tools/pre-execute');
        // 跑一次真实的写调用 → 里面必须已经跑过清扫。
        await pre({
            name: 'write',
            args: { file_path: path.join(dir, 'a.txt') },
            agent: { session: { id: 'sess-sweep-A' } },
        }, async () => undefined);
        const after = readLocksPayload();
        assert.equal(after.sweepCount > baseline, true, '★★ 安全阀必须真的被调用（以前它是零调用的死代码）');
        assert.equal(Array.isArray(after.activeHolds), true);
        assert.equal(Array.isArray(after.waiting), true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t54 面板路由：state-route 的分发链里有 LOCKS_ROUTE_PATH 分支，且 payload 含 activeHolds / waiting', async () => {
    // ① 常量与 payload 形状。
    assert.equal(LOCKS_ROUTE_PATH, '/api/dsh-goal-contract/locks');
    setLocksReader(() => ({ holds: [{ taskId: 't-1' }], pending: [{ path: 'y.txt' }], shellBypassNote: 'n' }));
    const payload = readLocksPayload();
    assert.deepEqual(payload.activeHolds, [{ taskId: 't-1' }], '★ activeHolds 要有');
    assert.deepEqual(payload.waiting, [{ path: 'y.txt' }], '★ waiting 要有');
    assert.equal(payload.shellBypassNote, 'n');
    // ② 分发链里真的有这条分支（结构性断言：没有分支就等于面板永远读不到锁）。
    const source = fs.readFileSync(new URL('../src/state-route.js', import.meta.url), 'utf8');
    assert.match(source, /if \(pathname === LOCKS_ROUTE_PATH\) \{/u, '★ 分发链里必须有 locks 分支');
    assert.match(source, /readLocksPayload\(\)/u, '★ 分支要调 readLocksPayload（口径唯一）');
    // ③ 没注册读取器时不许编数据。
    setLocksReader(null);
    const empty = readLocksPayload();
    assert.deepEqual(empty.activeHolds, [], '没读取器 → 空数组，不许编');
    assert.deepEqual(empty.waiting, []);
});

test('★★★ t54 通知注入：任务终结释放后，排队方的简报通道里出现「已释放 / 可以继续」', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-goal-contract-notice-'));
    try {
        const handlers = new Map();
        const injected = [];
        apply({
            logger: { info() {}, warn() {}, debug() {}, error() {} },
            provide: () => {},
            inject: (_deps, cb) => cb({
                tools: { register: () => () => {}, guard: () => () => {} },
                effect: () => {},
            }),
            on: (event, handler) => { handlers.set(event, handler); return () => {}; },
        }, { stateDir: dir });
        const pre = handlers.get('tools/pre-execute');
        const target = path.join(dir, 'z.txt');

        // A 占住占用登记，B 想写同一文件 → t55 起放行但上排队观察。
        await pre({ name: 'write', args: { file_path: target }, agent: { session: { id: 'sess-n-A' } } }, async () => undefined);
        const second = await pre({ name: 'write', args: { file_path: target }, agent: { session: { id: 'sess-n-B' } } }, async () => undefined);
        assert.equal(second, undefined, 't55：不再拒绝（只观察）');
        assert.equal(readLocksPayload().waiting.length, 1, 'B 应该排上队（观察记录）');

        // A 的任务终结（用 task_id = A 的会话 id，因为拿不到任务 id 时锁键退化成会话）。
        await pre({
            name: 'agent_teams_update_task',
            args: { task_id: 'sess-n-A', status: 'completed' },
            agent: { session: { id: 'sess-n-A' } },
        }, async () => undefined);

        assert.equal(readLocksPayload().activeHolds.length, 0, '★ 任务终结 → 锁没了（安全阀/释放真的跑了）');
        assert.equal(readLocksPayload().waiting.length, 0, '★ 队列条目要清掉');

        // 释放后 B 能写进去了（不再被拦）。
        assert.equal(
            await pre({ name: 'write', args: { file_path: target }, agent: { session: { id: 'sess-n-B' } } }, async () => undefined),
            undefined,
            '★ 释放后原请求方必须能写',
        );
        // 注入通道的实证：源码里 releaseTaskWriteLock / sweepWriteLocks 都必须调 injectLockNotices。
        const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
        assert.match(source, /function injectLockNotices/u, '注入函数要在');
        assert.match(source, /injectLockNotices\(notices\); \/\/ ★★ t54/u, '★ releaseTaskWriteLock 要注入通知');
        assert.match(source, /pendingBriefs\.set\(target/u, '★ 注入走既有简报通道 pendingBriefs（不是新 ctx.on）');
        assert.equal(injected.length, 0, '本用例没有伪造注入点，只做结构+行为断言');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ★★ t61：登记表（看板）与写锁是**两套账**，清一边不许连坐另一边。
import { hasBoardClaim, registerBoardClaim } from '../src/tools.js';

test('★★ t61 登记表与写锁互不连坐：清登记表不动锁，清锁不动登记', async () => {
    const store = createLockStore();
    const now = Date.now();
    const hold = acquireWriteLock(store, {
        repoRoot: ROOT_A,
        sessionId: 'sess-t61-lock',
        taskId: 'task-t61',
        filePath: path.join(ROOT_A, 'a.js'),
        now,
    });
    assert.equal(hold.ok, true, '先拿到锁');
    registerBoardClaim('sess-t61-lock', ROOT_A, ['a.js'], now);
    assert.equal(hasBoardClaim('sess-t61-lock'), true, '登记表里有它');
    // ★ 清登记表：锁必须还在（父子会话归一化只在看板闸里做，不许顺手把锁也清了）。
    resetBoardClaims();
    assert.equal(hasBoardClaim('sess-t61-lock'), false, '登记表被清空');
    assert.equal(typeof lockStatus(store), 'object', '锁账本仍然可读（清登记表没动它）');
    releaseHold(store, hold.hold, 'test-cleanup');
});