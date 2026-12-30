/**
 * 「待答结算」落**插件自己的状态文件** —— **一个会话一份文件**（`src/index.js`，2026-12-06 新口径）。
 *
 * ★★★ 口径（背景已核实，这里不重新论证）：
 *   宿主读会话日志的硬规则是「事件类型不在宿主已知清单里、且没有 `ignorable:true`
 *   ⇒ **整份日志拒绝解释**（会话下次打不开）」；普通 `session.append(type, data)`
 *   **写不出** `ignorable`（宿主只给 `appendPluginRecord` 那一路打标记，
 *   且宿主文档明写「仓库外插件不许调它」）⇒ 写一条就把这个会话写坏。
 *   ⇒ `goal-contract/pending-settle` 这条自定义事件**停写**；结算改落到插件状态目录里的旁挂文件。
 *
 * ★ 2026-12-06 再翻一次口径：从「**一个文件装所有会话**」改成「**一个会话一份文件**」
 *   （`<stateDir>/pending-settle/<清洗后的 sessionId>.json`），因为：
 *   ① 写放大（每结算一次都要「读整份 → 改 → 写整份」）；
 *   ② **跨会话互相覆盖**（两个会话同时结算，后写的把先写的整份盖掉 —— 读-改-写不是原子的）；
 *   ③ 旧会话的桶**永不清理**。
 *   改完之后：每个会话只读只写自己那一份（互不影响）；清理靠「会话目录还在不在」
 *   ——那是**可算出来的事实**，不靠时间猜（`<DSH_HOME>/sessions/<工作区目录>/<会话id>/`）。
 *
 * ★ 这份用例钉住的行为：
 *   ① 写成功 ⇒ 返回 `true`，**该会话那一份文件**里有这条（**没有外层会话键**）；
 *   ② 写不进去 ⇒ 返回 `false` 且**绝不抛**；
 *   ③ **两个会话各写各的，互不覆盖**（本次改动的核心收益）；
 *   ④ 同一会话同 callId 再写 ⇒ **覆盖**（后写的赢）；
 *   ⑤ 读不到 / 坏 JSON / 形状不对 ⇒ 降级成「没有结算」，绝不抛；
 *   ⑥ `readPendingEntriesFrom` 把结算合并进待答清单（answered / voided），没结算的仍 pending，
 *      且**按会话隔离**（别的会话不受影响）；
 *   ⑦ **清理**：会话目录不在了 ⇒ 删掉它那份；会话目录还在 ⇒ 留着；
 *      **读不到会话目录 ⇒ 一个都不删**；清理失败只 warn、不抛、**不影响本次写入**；
 *   ⑧ **文件名安全**：带 `../` / 路径分隔符 ⇒ 清洗成安全名或拒绝写，**绝不写到目录外**；
 *   ⑨ `answer` **原样全存，一字不截**（用户拍板：不限长）；
 *   ⑩ **老单文件兼容**：分文件没有但老文件里有 ⇒ 读得到（顺手写成分文件），**老文件不删**。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
    PENDING_SETTLE_CLEAN_MAX_FILES,
    PENDING_SETTLE_DIR_NAME,
    PENDING_SETTLE_FILE_NAME,
    apply,
    appendPendingSettleEvent,
    cleanupPendingSettleFiles,
    mergePendingSettles,
    pendingSettleDir,
    pendingSettleFileName,
    pendingSettlePath,
    readPendingEntriesForSession,
    readPendingEntriesFrom,
    readPendingSettle,
    writePendingSettle,
} from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/pending-settle-file.test.mjs' });

/** 临时根目录（用例完自己删）。 */
function tempRoot() {
    return mkdtempSync(path.join(tmpdir(), 'dsh-goal-contract-settle-'));
}

/** 插件状态目录（放在临时根**里面** ⇒ 「写到目录外」这件事能被发现）。 */
function stateDirOf(root) {
    return path.join(root, 'state');
}

/** 结算的分文件目录（`<stateDir>/pending-settle/`）。 */
function settleDirOf(stateDir) {
    return path.join(stateDir, PENDING_SETTLE_DIR_NAME);
}

/** 不吵的日志出口（诊断那条路自己会 warn）。 */
const quietLogger = { warn() {}, debug() {}, info() {}, error() {} };

/** 收集 warn 的日志出口（用来看「是不是只降级 warn 了」）。 */
function collectingLogger() {
    const warns = [];
    return {
        warns,
        warn: (message) => warns.push(String(message)),
        debug() {},
        info() {},
        error() {},
    };
}

/**
 * 临时把 `DSH_HOME` 指到某个目录（清理那条路要看 `<DSH_HOME>/sessions/…`）。
 * ★ 用完必须还原 —— 后面的用例还要用真实的 DSH_HOME。
 */
function withDshHome(homeDir, fn) {
    const prev = process.env.DSH_HOME;
    process.env.DSH_HOME = homeDir;
    try {
        return fn();
    } finally {
        if (prev === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = prev;
    }
}

/** 造一条待答问题（形状与投影状态里的 pending 一致）。 */
function pendingEntry(callId, status = 'pending') {
    return {
        callId,
        status,
        questions: [{ id: 'q1', question: '做哪一件？' }],
    };
}

/**
 * 造一个假投影句柄：`stateOf(会话对象)` 给回带 pending 的状态。
 * ★ 投影句柄收的是**会话对象**（不是会话 id）。
 */
function fakeHandle(pending) {
    return {
        stateOf: () => ({ payload: null, pending, refreshSeq: 0, goalCallIds: [] }),
    };
}

/**
 * 直接造一份「某会话的结算文件」（内容形状 = `{ callId: {status, answer, at} }`）。
 * ★ 用它造**清理**那条路的样本：这样不经过写路径，清理触发时机不会干扰断言。
 */
function writeSettleFixture(stateDir, sessionId, bucket) {
    const dir = settleDirOf(stateDir);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sessionId}.json`);
    writeFileSync(file, `${JSON.stringify(bucket, null, 2)}\n`, 'utf8');
    return file;
}

/** 目标目录之外一个文件都不许多出来（文件名安全那条路）。 */
function assertNothingOutside(root, stateDir) {
    const stateName = path.basename(stateDir);
    const outside = readdirSync(root).filter((name) => name !== stateName);
    assert.deepEqual(outside, [], '★★ 临时根目录里除了状态目录不许多出任何东西（没写到目录外）');
    if (!fs.existsSync(stateDir)) return;
    const inside = readdirSync(stateDir).filter((name) => name !== PENDING_SETTLE_DIR_NAME);
    assert.deepEqual(inside, [], '★★ 状态目录里除了结算目录不许多出任何东西');
    const settleDir = settleDirOf(stateDir);
    if (!fs.existsSync(settleDir)) return;
    const base = path.resolve(settleDir) + path.sep;
    for (const name of readdirSync(settleDir)) {
        const resolved = path.resolve(settleDir, name);
        assert.ok(resolved.startsWith(base), `★★ 文件必须落在结算目录里面（跑出去了）：${name}`);
    }
}

// ── ① 写成功：返回 true + 该会话那一份文件里有这条 ──────────────────────────

test('★★★ appendPendingSettleEvent：写成功 ⇒ 返回 true，**分文件**里有这条结算', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const ok = appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', '先做 A', {
            stateDir,
            logger: quietLogger,
        });
        assert.strictEqual(ok, true, '★★ 写成功要回报 true（调用方靠它决定要不要重试）');

        const file = path.join(settleDirOf(stateDir), 'sess-1.json');
        assert.ok(fs.existsSync(file), '★★ 该会话那一份文件必须真的落盘');

        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        assert.strictEqual(parsed['sess-1'], undefined, '★★ 分文件里**没有外层会话键**（桶就是这一份）');
        const record = parsed['call-1'];
        assert.ok(record, '★★ 那条结算必须能读到');
        assert.strictEqual(record.status, 'answered', '★ 状态是 answered');
        assert.strictEqual(record.answer, '先做 A', '★ 答复原样');
        assert.ok(Number.isFinite(record.at), '★ 带落盘时刻');

        assert.ok(
            !fs.existsSync(pendingSettlePath(stateDir)),
            '★★ 新写入不许再落回老单文件（pending-settle.json 只读不写）',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ appendPendingSettleEvent：作废也写得进去（voided）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const ok = appendPendingSettleEvent(null, 'sess-1', 'call-1', 'voided', null, {
            stateDir,
            logger: quietLogger,
        });
        assert.strictEqual(ok, true, '★ 写成功');
        const parsed = JSON.parse(readFileSync(path.join(settleDirOf(stateDir), 'sess-1.json'), 'utf8'));
        assert.strictEqual(parsed['call-1'].status, 'voided', '★ 状态是 voided');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ② 核心收益：两个会话各写各的，互不覆盖 ─────────────────────────────────

test('★★★ 两个会话各写各的 ⇒ **互不覆盖**（先写 A 再写 B，两个文件都在、内容都对）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        assert.strictEqual(
            appendPendingSettleEvent(null, 'sess-A', 'call-A', 'answered', '答 A', { stateDir, logger: quietLogger }),
            true,
            '★ A 写进去了',
        );
        assert.strictEqual(
            appendPendingSettleEvent(null, 'sess-B', 'call-B', 'voided', null, { stateDir, logger: quietLogger }),
            true,
            '★ B 写进去了',
        );

        // ★★ 两个文件都在（不是同一份文件被改来改去）。
        assert.deepEqual(
            readdirSync(settleDirOf(stateDir)).sort(),
            ['sess-A.json', 'sess-B.json'],
            '★★ 两个会话 ⇒ 两个文件',
        );

        const a = JSON.parse(readFileSync(path.join(settleDirOf(stateDir), 'sess-A.json'), 'utf8'));
        const b = JSON.parse(readFileSync(path.join(settleDirOf(stateDir), 'sess-B.json'), 'utf8'));
        assert.deepEqual(Object.keys(a), ['call-A'], '★★ A 那份里只有 A 自己的结算');
        assert.strictEqual(a['call-A'].status, 'answered', '★ A 的状态没被 B 改掉');
        assert.strictEqual(a['call-A'].answer, '答 A', '★ A 的答复没被 B 改掉');
        assert.deepEqual(Object.keys(b), ['call-B'], '★★ B 那份里只有 B 自己的结算');
        assert.strictEqual(b['call-B'].status, 'voided', '★ B 的状态对');
        assert.strictEqual(b['call-B'].answer, null, '★ B 没答复');

        // ★★ 写完 B 之后回头读 A，A 的那条还在（没被整份盖掉）。
        const readA = readPendingSettle(stateDir, 'sess-A', { logger: quietLogger });
        assert.deepEqual(Object.keys(readA), ['call-A'], '★★ 写 B 之后 A 的结算还在');
        assert.strictEqual(readA['call-A'].answer, '答 A', '★ A 的答复一字不差');
        const readB = readPendingSettle(stateDir, 'sess-B', { logger: quietLogger });
        assert.deepEqual(Object.keys(readB), ['call-B'], '★ B 那份读得出来');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ③ 写不进去：返回 false 且绝不抛 ────────────────────────────────────────

test('★★★ appendPendingSettleEvent：**写不进去** ⇒ 返回 false 且**绝不抛**', () => {
    const root = tempRoot();
    try {
        // ★ 造一个「父级是文件」的目录 ⇒ mkdir 一定失败。
        const blocker = path.join(root, 'blocker');
        writeFileSync(blocker, 'not a directory', 'utf8');

        let result = null;
        assert.doesNotThrow(() => {
            result = appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', '答了', {
                stateDir: path.join(blocker, 'nested'),
                logger: quietLogger,
            });
        }, '★★ 结算失败绝不许把异常抛出去（会连累整个回合）');
        assert.strictEqual(result, false, '★★ 写不进去就回报 false（调用方自己决定怎么办）');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ appendPendingSettleEvent：会话 id / callId 是空串 ⇒ 返回 false 且不抛', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        assert.strictEqual(
            appendPendingSettleEvent(null, '', 'call-1', 'answered', null, { stateDir, logger: quietLogger }),
            false,
            '★ 没有会话 id ⇒ 不记',
        );
        assert.strictEqual(
            appendPendingSettleEvent(null, 'sess-1', '  ', 'answered', null, { stateDir, logger: quietLogger }),
            false,
            '★ 没有 callId ⇒ 不记',
        );
        assert.ok(
            !fs.existsSync(settleDirOf(stateDir)),
            '★ 一条都没记 ⇒ 不许留下空目录 / 空文件',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ④ 覆盖 / 原子写 ───────────────────────────────────────────────────────

test('★★ 同一个 callId 再结算一次 ⇒ **覆盖**（后写的赢）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'voided', null, { stateDir, logger: quietLogger });
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', '后来答了', { stateDir, logger: quietLogger });

        const parsed = JSON.parse(readFileSync(path.join(settleDirOf(stateDir), 'sess-1.json'), 'utf8'));
        assert.strictEqual(parsed['call-1'].status, 'answered', '★★ 后写的赢');
        assert.strictEqual(parsed['call-1'].answer, '后来答了', '★ 答复也是后写的');
        assert.deepEqual(Object.keys(parsed), ['call-1'], '★ 同一个 callId 不许多出一份');

        const list = readPendingEntriesFrom('sess-1', { id: 'sess-1' }, {
            handle: fakeHandle([pendingEntry('call-1')]),
            stateDir,
            logger: quietLogger,
        });
        assert.strictEqual(list[0].status, 'answered', '★ 清单里也是最新那条');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ 写结算是**原子写**（不留临时文件）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        writePendingSettle(stateDir, 'sess-1', 'call-1', { status: 'answered', answer: 'A' }, { logger: quietLogger });
        const leftovers = readdirSync(settleDirOf(stateDir)).filter((name) => name.endsWith('.tmp'));
        assert.deepEqual(leftovers, [], '★★ 临时文件必须已经被 rename 掉（不许留半截文件）');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑤ 读不出来 / 坏了 ⇒ 降级成「没有结算」，绝不抛 ────────────────────────

test('★★ 结算文件**读不出来 / 坏了 / 形状不对** ⇒ 降级成「没有结算」，绝不抛', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);

        // ★ 文件根本不存在。
        assert.deepEqual(
            readPendingSettle(stateDir, 'sess-1', { logger: quietLogger }),
            {},
            '★ 没有文件 ⇒ 空',
        );

        // ★ 文件是坏 JSON。
        const file = path.join(settleDirOf(stateDir), 'sess-1.json');
        mkdirSync(settleDirOf(stateDir), { recursive: true });
        writeFileSync(file, '这不是 JSON', 'utf8');
        assert.deepEqual(
            readPendingSettle(stateDir, 'sess-1', { logger: quietLogger }),
            {},
            '★ 坏 JSON ⇒ 当没有结算',
        );

        // ★ 文件形状不对（数组）。
        writeFileSync(file, '[]', 'utf8');
        assert.deepEqual(
            readPendingSettle(stateDir, 'sess-1', { logger: quietLogger }),
            {},
            '★ 形状不对 ⇒ 当没有结算',
        );

        // ★ 记录形状不对（值不是对象）⇒ 那条当没有，其余照旧。
        writeFileSync(file, JSON.stringify({ 'call-1': '不是记录' }), 'utf8');
        assert.deepEqual(
            readPendingSettle(stateDir, 'sess-1', { logger: quietLogger }),
            {},
            '★ 记录形状不对 ⇒ 当没有结算',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ readPendingSettle：也接受 `{ sessionId, logger }` 这种写法（兼容调用方）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', '先做 A', { stateDir, logger: quietLogger });
        const bucket = readPendingSettle(stateDir, { sessionId: 'sess-1', logger: quietLogger });
        assert.strictEqual(bucket['call-1'].answer, '先做 A', '★ 这种写法读得到同一个会话的桶');
        assert.deepEqual(
            readPendingSettle(stateDir, { sessionId: 'sess-2', logger: quietLogger }),
            {},
            '★ 别的会话读不到东西',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑥ readPendingEntries：把结算合并进待答清单 ─────────────────────────────

test('★★★ readPendingEntries：合并结算 ⇒ 对应的 callId 变 **answered**', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', '先做 A', { stateDir, logger: quietLogger });

        const handle = fakeHandle([pendingEntry('call-1'), pendingEntry('call-2')]);
        const list = readPendingEntriesFrom('sess-1', { id: 'sess-1' }, { handle, stateDir, logger: quietLogger });

        assert.strictEqual(list.length, 2, '★ 还是两条（不许凭空多、也不许少）');
        const first = list.find((one) => one.callId === 'call-1');
        assert.strictEqual(first.status, 'answered', '★★ 结算过的那条变成 answered');
        assert.strictEqual(first.answer, '先做 A', '★ 答复原样');
        const second = list.find((one) => one.callId === 'call-2');
        assert.strictEqual(second.status, 'pending', '★ 没结算的那条仍然挂着');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★★ readPendingEntries：合并结算 ⇒ 对应的 callId 变 **voided**', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'voided', null, { stateDir, logger: quietLogger });

        const list = readPendingEntriesFrom('sess-1', { id: 'sess-1' }, {
            handle: fakeHandle([pendingEntry('call-1')]),
            stateDir,
            logger: quietLogger,
        });
        assert.strictEqual(list.length, 1, '★ 还是一条');
        assert.strictEqual(list[0].status, 'voided', '★★ 作废的那条变成 voided');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ readPendingEntries：没有结算记录 ⇒ 待答清单**原样**（不许多动）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const pending = [pendingEntry('call-1')];
        const list = readPendingEntriesFrom('sess-1', { id: 'sess-1' }, {
            handle: fakeHandle(pending),
            stateDir,
            logger: quietLogger,
        });
        assert.strictEqual(list.length, 1, '★ 还是一条');
        assert.strictEqual(list[0].status, 'pending', '★ 仍然挂着（没有结算记录）');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★★ readPendingEntries：结算**按会话隔离** ⇒ 别的会话不受影响', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', '先做 A', { stateDir, logger: quietLogger });

        const other = readPendingEntriesFrom('sess-2', { id: 'sess-2' }, {
            handle: fakeHandle([pendingEntry('call-1')]),
            stateDir,
            logger: quietLogger,
        });
        assert.strictEqual(other.length, 1, '★ 还是一条');
        assert.strictEqual(other[0].status, 'pending', '★★ 别的会话不许被这条结算影响');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ readPendingEntries：读不到投影句柄 ⇒ **返回空数组**（降级，绝不抛）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const list = readPendingEntriesFrom('sess-1', { id: 'sess-1' }, {
            handle: null,
            stateDir,
            logger: quietLogger,
        });
        assert.deepEqual(list, [], '★ 没有句柄 ⇒ 空数组（不许抛）');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ mergePendingSettles：清单是空的 / 会话 id 是空串 ⇒ **原样返回**', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', 'A', { stateDir, logger: quietLogger });
        assert.deepEqual(mergePendingSettles([], 'sess-1', stateDir, { logger: quietLogger }), [], '★ 空清单 ⇒ 原样');
        const pending = [pendingEntry('call-1')];
        assert.deepEqual(
            mergePendingSettles(pending, '', stateDir, { logger: quietLogger }),
            pending,
            '★ 没有会话 id ⇒ 原样（不许乱结算）',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑥' P6：重启后会话对象暂时取不到（agents.get 返回 null）仍读得回待答问题 ──

test('★★★ P6：agents.get 返回 null、sessions 服务也没有该会话 ⇒ 从持久化事件重放读到 pending 项（不因重启/时间清掉）', async () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const questions = [{ id: 'q1', question: '重启后还挂着的这一件？', header: 'P6' }];
        const persistedEvents = [
            { type: 'session/end-seed', seq: 0, time: 1, data: {} },
            {
                type: 'tool/call',
                seq: 1,
                time: 1000,
                data: { name: 'goal_ask', callId: 'call-cold', arguments: JSON.stringify({ questions }) },
            },
            { type: 'session/end-seed', seq: 2, time: 1001, data: {} },
        ];
        const agentsWithNull = { get: () => null };
        // ★ 重启后：agents.get 返回 null（旧会话没在新进程加载）、sessions 服务取不到；
        //   投影句柄即使还在也读不到会话对象 ⇒ 必须走持久化会话事件重放。
        const list = await readPendingEntriesForSession('sess-cold', null, {
            handle: fakeHandle([]),
            resolveAgents: () => agentsWithNull,
            resolveSession: () => null,
            loadEvents: async (requestedId) => {
                assert.equal(requestedId, 'sess-cold', '★ 读的是会话存储里这个会话的事件');
                return persistedEvents;
            },
            stateDir,
            logger: quietLogger,
        });
        assert.equal(list.length, 1, '★★ 仍能读到那条挂起的问题（不是空清单）');
        assert.equal(list[0].callId, 'call-cold');
        assert.equal(list[0].status, 'pending', '★★ 仍是 pending（不按时间/重启过期）');
        assert.deepEqual(list[0].questions, questions, '★ 题目原样');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ P6：投影句柄还没注册 / stateOf 抛错 ⇒ 仍能从持久化事件重放读到 pending（fail-open）', async () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const persistedEvents = [{
            type: 'tool/call',
            seq: 0,
            time: 5,
            data: { name: 'goal_ask', callId: 'call-cold-2', arguments: JSON.stringify({ questions: [{ id: 'q1', question: '还在吗？' }] }) },
        }];
        const noHandle = await readPendingEntriesForSession('sess-cold', null, {
            handle: null,
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            loadEvents: async () => persistedEvents,
            stateDir,
            logger: quietLogger,
        });
        assert.equal(noHandle.length, 1, '★ 没有投影句柄也能从持久化事件读到');
        assert.equal(noHandle[0].status, 'pending');
        const throwingHandle = await readPendingEntriesForSession('sess-cold', null, {
            handle: { stateOf: () => { throw new Error('session not loaded'); } },
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            loadEvents: async () => persistedEvents,
            stateDir,
            logger: quietLogger,
        });
        assert.equal(throwingHandle.length, 1, '★ stateOf 抛错 ⇒ 退到持久化重放');
        assert.equal(throwingHandle[0].callId, 'call-cold-2');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ P6：sessions 服务能拿到会话对象（agents.get 仍是 null）⇒ 走 live 投影读到 pending，不必重放事件', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const list = readPendingEntriesFrom('sess-1', null, {
            handle: fakeHandle([pendingEntry('call-1')]),
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => ({ id: 'sess-1' }),
            stateDir,
            logger: quietLogger,
        });
        assert.equal(list.length, 1, '★ agents.get 返回 null 但 sessions 服务拿到会话对象 ⇒ 读 live 投影');
        assert.equal(list[0].status, 'pending');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★★ P6：只有 pending-settle 标记 answered / voided 后才不算是待答（冷读同样合并结算）', async () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const persistedEvents = [{
            type: 'tool/call',
            seq: 0,
            time: 1000,
            data: { name: 'goal_ask', callId: 'call-settle', arguments: JSON.stringify({ questions: [{ id: 'q1', question: '答过了吗？' }] }) },
        }];
        const readCold = () => readPendingEntriesForSession('sess-cold', null, {
            handle: null,
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            loadEvents: async () => persistedEvents,
            stateDir,
            logger: quietLogger,
        });
        const before = await readCold();
        assert.equal(before[0].status, 'pending', '★ 没结算 ⇒ 仍然 pending');
        appendPendingSettleEvent(null, 'sess-cold', 'call-settle', 'answered', '答过了', { stateDir, logger: quietLogger });
        const answered = await readCold();
        assert.equal(answered.length, 1);
        assert.equal(answered[0].status, 'answered', '★★ 结算 answered ⇒ 不再是 pending');
        assert.equal(answered[0].answer, '答过了', '★ 答案原样');
        assert.equal(answered.filter((one) => one.status === 'pending').length, 0, '★ 待答清单里没有还挂着的');
        appendPendingSettleEvent(null, 'sess-cold', 'call-settle', 'voided', null, { stateDir, logger: quietLogger });
        const voided = await readCold();
        assert.equal(voided[0].status, 'voided', '★★ 结算 voided ⇒ 不再是 pending');
        assert.equal(voided.filter((one) => one.status === 'pending').length, 0, '★ 待答清单里没有还挂着的');
        // ★ 别的会话不受影响（冷读亦按会话读结算文件）。
        const other = await readPendingEntriesForSession('sess-other', null, {
            handle: null,
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            loadEvents: async () => persistedEvents,
            stateDir,
            logger: quietLogger,
        });
        assert.equal(other[0].status, 'pending', '★★ 结算按会话隔离');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ P6：持久化事件读不到 / 抛错 / 损坏 / 形状不对 ⇒ 空数组（fail-open，绝不抛）', async () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const base = {
            handle: fakeHandle([]),
            resolveAgents: () => ({ get: () => null }),
            resolveSession: () => null,
            stateDir,
            logger: quietLogger,
        };
        const thrown = await readPendingEntriesForSession('sess-cold', null, {
            ...base,
            loadEvents: async () => { throw new Error('session store exploded'); },
        });
        assert.deepEqual(thrown, [], '★ loadEvents 抛错 ⇒ 空数组，不抛');
        const corrupt = await readPendingEntriesForSession('sess-cold', null, {
            ...base,
            loadEvents: async () => '这不是事件数组',
        });
        assert.deepEqual(corrupt, [], '★ 形状不对 ⇒ 空数组');
        const badEvents = await readPendingEntriesForSession('sess-cold', null, {
            ...base,
            loadEvents: async () => [null, 42, { type: 'tool/call', data: { name: 'goal_ask', callId: 'c', arguments: '坏 JSON' } }],
        });
        assert.deepEqual(badEvents, [], '★ 坏事件 ⇒ 不记坏数据，空数组');
        const noLoader = await readPendingEntriesForSession('sess-cold', null, base);
        assert.deepEqual(noLoader, [], '★ 没有持久化读取器 ⇒ 空数组，不抛');
        assert.deepEqual(await readPendingEntriesForSession('', null, { ...base, loadEvents: async () => [{ type: 'x' }] }), [], '★ 空会话 id ⇒ 空数组');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑥'' P6 真接线：apply 之后状态路由在 agents.get 返回 null 时仍读回待答问题 ──

test('★★★ P6 接线：apply 后状态路由在 agents.get 返回 null（会话未加载）时仍从持久化事件读回 pendingCount=1', async () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const routes = [];
        const services = {
            agents: { get: () => null },
            sessions: { get: () => null },
            sessionQuery: {
                readSession: async () => ({
                    events: [{
                        type: 'tool/call',
                        seq: 0,
                        time: 1000,
                        data: {
                            name: 'goal_ask',
                            callId: 'call-wired',
                            arguments: JSON.stringify({ questions: [{ id: 'q1', question: '接线后的重启冷读？' }] }),
                        },
                    }],
                }),
            },
        };
        const ctx = {
            logger: quietLogger,
            provide: () => {},
            reflect: { get: (serviceName) => services[serviceName] ?? undefined },
            get: (serviceName) => services[serviceName] ?? null,
            inject: (deps, callback) => {
                if (Array.isArray(deps) && deps.includes('sessionProjections')) {
                    return callback({
                        sessionProjections: { register: () => ({ stateOf: () => ({ pending: [] }), dispose: () => {} }) },
                        effect: () => {},
                    });
                }
                if (Array.isArray(deps) && deps.includes('webServer')) {
                    return callback({
                        webServer: { register: (route) => { routes.push(route); return () => {}; } },
                        effect: () => {},
                    });
                }
                return callback({
                    tools: { register: () => () => {}, guard: () => () => {} },
                    effect: () => {},
                });
            },
            on: () => () => {},
        };
        const service = apply(ctx, { stateDir });
        await service.ledger.append({
            goalId: 'sess-wired',
            revision: 1,
            at: 1000,
            kind: 'declare',
            from: null,
            to: { objective: 'P6 重启冷读', allow: ['**'], deny: [], milestones: [] },
            reason: '首次声明目标契约',
            by: 'model',
        });
        assert.equal(routes.length, 1, '★ apply 后状态路由挂上了');
        const res = { statusCode: 0, body: '', end(body) { this.body = body; return this; } };
        await routes[0].handler(
            { method: 'GET', url: '/api/dsh-goal-contract/state?sessionId=sess-wired', headers: { host: 'localhost' } },
            res,
        );
        assert.equal(res.statusCode, 200, '★ 重启后状态路由照常 200');
        const parsed = JSON.parse(res.body);
        assert.equal(parsed.pendingCount, 1, '★★ 状态路由 pendingCount 不为 0');
        assert.equal(parsed.pending[0].callId, 'call-wired');
        assert.equal(parsed.pending[0].status, 'pending');
        assert.equal(parsed.pending[0].title, '接线后的重启冷读？');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑦ 清理：会话目录不在了 ⇒ 删掉它那份；还在 ⇒ 留着 ───────────────────────

test('★★★ 清理：**会话目录不在了**的那个会话 ⇒ 被删掉；**会话目录还在**的 ⇒ 留着', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const home = path.join(root, 'home');
        mkdirSync(path.join(home, 'sessions', 'ws1', 'sess-alive'), { recursive: true });

        // ★ 直接造两份结算文件（不走写路径 ⇒ 清理触发时机不会干扰断言）。
        writeSettleFixture(stateDir, 'sess-alive', { 'call-1': { status: 'answered', answer: 'A', at: 1 } });
        writeSettleFixture(stateDir, 'sess-dead', { 'call-2': { status: 'answered', answer: 'D', at: 2 } });
        assert.deepEqual(
            readdirSync(settleDirOf(stateDir)).sort(),
            ['sess-alive.json', 'sess-dead.json'],
            '★ 两份都在',
        );

        const result = withDshHome(home, () => cleanupPendingSettleFiles(stateDir, { logger: quietLogger }));
        assert.strictEqual(result.skipped, false, '★★ 会话目录读得到 ⇒ 这一轮照常清理');
        assert.strictEqual(result.removed, 1, '★★ 正好删掉一份（会话目录不在了的那个）');

        assert.ok(
            fs.existsSync(path.join(settleDirOf(stateDir), 'sess-alive.json')),
            '★★ 会话目录还在的 ⇒ 留着',
        );
        assert.ok(
            !fs.existsSync(path.join(settleDirOf(stateDir), 'sess-dead.json')),
            '★★ 会话目录不在了的 ⇒ 删掉',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★ 清理：走**写路径**结算的文件也一样按「会话还在不在」处理', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const home = path.join(root, 'home');
        mkdirSync(path.join(home, 'sessions', 'ws1', 'sess-alive'), { recursive: true });

        withDshHome(home, () => {
            assert.strictEqual(
                writePendingSettle(stateDir, 'sess-alive', 'call-1', { status: 'answered', answer: 'A' }, { logger: quietLogger }),
                true,
                '★ 活着的会话写进去了',
            );
            assert.strictEqual(
                writePendingSettle(stateDir, 'sess-dead', 'call-2', { status: 'answered', answer: 'D' }, { logger: quietLogger }),
                true,
                '★ 死会话也写进去了（写的时候它还在）',
            );
            cleanupPendingSettleFiles(stateDir, { logger: quietLogger });
        });

        assert.ok(
            fs.existsSync(path.join(settleDirOf(stateDir), 'sess-alive.json')),
            '★★ 会话目录还在的 ⇒ 留着',
        );
        assert.ok(
            !fs.existsSync(path.join(settleDirOf(stateDir), 'sess-dead.json')),
            '★★ 会话目录不在了的 ⇒ 被清掉',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★★ 清理：**读不到会话目录** ⇒ 一个文件都不删（宁可多留，不可误删）', () => {
    // 两种「读不到」：会话根目录压根没有 / 会话根目录是个文件（读不动）。
    for (const broken of ['missing-root', 'root-is-file']) {
        const root = tempRoot();
        try {
            const stateDir = stateDirOf(root);
            const home = path.join(root, 'home');
            if (broken === 'root-is-file') {
                mkdirSync(home, { recursive: true });
                writeFileSync(path.join(home, 'sessions'), 'not a directory', 'utf8');
            }

            writeSettleFixture(stateDir, 'sess-x', { 'call-1': { status: 'answered', answer: 'A', at: 1 } });
            writeSettleFixture(stateDir, 'sess-y', { 'call-2': { status: 'answered', answer: 'D', at: 2 } });

            const result = withDshHome(home, () => cleanupPendingSettleFiles(stateDir, { logger: quietLogger }));
            assert.strictEqual(result.skipped, true, `★★ 读不到会话目录（${broken}）⇒ 这一轮跳过`);
            assert.strictEqual(result.removed, 0, `★★ 读不到会话目录（${broken}）⇒ 一个都不删`);
            assert.deepEqual(
                readdirSync(settleDirOf(stateDir)).sort(),
                ['sess-x.json', 'sess-y.json'],
                `★★ 读不到会话目录（${broken}）⇒ 文件全都还在`,
            );
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    }
});

test('★★★ 清理失败 ⇒ **只 warn，不抛，不影响本次写入**', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const home = path.join(root, 'home');
        // ★ 会话根目录读得到（⇒ 清理照常跑），里面只有 sess-live ⇒ 别的都算「过期」。
        mkdirSync(path.join(home, 'sessions', 'ws1', 'sess-live'), { recursive: true });

        const settleDir = settleDirOf(stateDir);
        mkdirSync(settleDir, { recursive: true });
        // ★ 造一个**删不掉**的条目：同名**目录** ⇒ rmSync 非递归会抛（EISDIR）。
        mkdirSync(path.join(settleDir, 'sess-dead.json'), { recursive: true });
        // ★ 造够多的过期文件 ⇒ 触发「结算目录文件数超阈值」那条清理触发条件。
        //   ★★ 不用「写满 N 次」那条：那个计数器是**模块级**的（别的用例也在写），
        //      触发时机跟用例顺序有关 ⇒ 这条用例会变成「有时绿有时红」的假不稳定。
        for (let i = 0; i < PENDING_SETTLE_CLEAN_MAX_FILES; i += 1) {
            writeFileSync(path.join(settleDir, `stale-${i}.json`), '{}', 'utf8');
        }

        const logger = collectingLogger();
        let ok = null;
        // ★★ 必须把 DSH_HOME 指到自己的临时 home（别的用例可能改过它）⇒ 这条用例自洽。
        withDshHome(home, () => {
            assert.doesNotThrow(() => {
                ok = appendPendingSettleEvent(null, 'sess-live', 'call-1', 'answered', '答', {
                    stateDir,
                    logger,
                });
            }, '★★ 清理失败绝不许把异常抛到写结算这条路上');
        });

        assert.strictEqual(ok, true, '★★ 清理失败**不影响本次写入**（仍然写进去了）');
        assert.ok(
            logger.warns.some((one) => one.includes('删不掉')),
            '★★ 清理失败**只降级 warn**（不许抛、也不许闷掉）',
        );
        assert.ok(
            fs.existsSync(path.join(settleDir, 'sess-dead.json')),
            '★ 删不掉的那份留着（不强删）',
        );
        const written = JSON.parse(readFileSync(path.join(settleDir, 'sess-live.json'), 'utf8'));
        assert.strictEqual(written['call-1'].answer, '答', '★ 本次写入的内容真的落盘了');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑧ 文件名安全：带 ../ / 路径分隔符 ⇒ 清洗成安全名或拒绝写 ───────────────

test('★★★ 会话 id 带 `../` / 路径分隔符 ⇒ 清洗成安全文件名，**没写到目录外**', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);

        assert.strictEqual(
            appendPendingSettleEvent(null, '../../evil', 'call-1', 'answered', '答', { stateDir, logger: quietLogger }),
            true,
            '★ 带 ../ 的会话 id 也能记（但必须落在结算目录里面）',
        );

        const settleDir = settleDirOf(stateDir);
        const names = readdirSync(settleDir);
        assert.deepEqual(names, ['.._.._evil.json'], '★★ 清洗成安全文件名（路径分隔符换成 _）');
        const resolved = path.resolve(settleDir, names[0]);
        assert.ok(
            resolved.startsWith(path.resolve(settleDir) + path.sep),
            '★★ 文件必须落在结算目录里面（不许 .. 跑出去）',
        );
        assertNothingOutside(root, stateDir);

        // ★ 清洗口径本身：只留 [A-Za-z0-9._-]。
        assert.strictEqual(pendingSettleFileName('sess-1'), 'sess-1', '★ 正常 id 原样');
        assert.strictEqual(pendingSettleFileName('a/b\\c'), 'a_b_c', '★ 路径分隔符换成 _');
        assert.strictEqual(pendingSettleFileName('a:b*c'), 'a_b_c', '★ 其它危险字符换成 _');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('★★★ 会话 id 是**纯危险字符 / 全是点** ⇒ 拒绝写入，目录外一个文件都没多', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);

        assert.strictEqual(pendingSettleFileName('///'), '', '★ 全是危险字符 ⇒ 没有安全文件名');
        assert.strictEqual(pendingSettleFileName('..'), '', '★ 全是点 ⇒ 没有安全文件名');
        assert.strictEqual(pendingSettleFileName('...'), '', '★ 全是点 ⇒ 没有安全文件名');
        assert.strictEqual(pendingSettleFileName(''), '', '★ 空串 ⇒ 没有安全文件名');

        assert.strictEqual(
            appendPendingSettleEvent(null, '///', 'call-1', 'answered', '答', { stateDir, logger: quietLogger }),
            false,
            '★★ 纯危险字符的会话 id ⇒ 拒绝写（返回 false，不抛）',
        );
        assert.strictEqual(
            appendPendingSettleEvent(null, '..', 'call-1', 'answered', '答', { stateDir, logger: quietLogger }),
            false,
            '★★ 全是点的会话 id ⇒ 拒绝写（返回 false，不抛）',
        );
        assert.strictEqual(
            appendPendingSettleEvent(null, '../../evil2', 'call-1', 'answered', '答', { stateDir, logger: quietLogger }),
            true,
            '★ 带 ../ 但还有安全字符的 ⇒ 允许写（清洗后落在目录里）',
        );
        assertNothingOutside(root, stateDir);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑨ answer 原样全存，一字不截 ────────────────────────────────────────────

test('★★★ `answer` **不截断**：5000 字的答复原样存进去，一个字不少', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        const long = '答'.repeat(5000);
        assert.strictEqual(
            appendPendingSettleEvent(null, 'sess-1', 'call-1', 'answered', long, { stateDir, logger: quietLogger }),
            true,
            '★ 写进去了',
        );
        const parsed = JSON.parse(readFileSync(path.join(settleDirOf(stateDir), 'sess-1.json'), 'utf8'));
        assert.strictEqual(parsed['call-1'].answer.length, 5000, '★★ 长度一个不少');
        assert.strictEqual(parsed['call-1'].answer, long, '★★ 内容一字不差（原样全存）');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑩ 老单文件兼容（迁移不丢数据） ─────────────────────────────────────────

test('★★★ 老单文件兼容：分文件没有 + 老文件里有这个会话的桶 ⇒ 读得到（顺手写成分文件，老文件不删）', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        mkdirSync(stateDir, { recursive: true });
        const legacy = pendingSettlePath(stateDir);
        assert.ok(legacy.endsWith(PENDING_SETTLE_FILE_NAME), '★ 老文件还是那个名字');
        writeFileSync(legacy, JSON.stringify({
            'sess-old': { 'call-1': { status: 'answered', answer: '老答', at: 111 } },
            'sess-other': { 'call-9': { status: 'voided', answer: null, at: 222 } },
        }), 'utf8');

        const bucket = readPendingSettle(stateDir, 'sess-old', { logger: quietLogger });
        assert.ok(bucket['call-1'], '★★ 老文件里这个会话的桶读得到');
        assert.strictEqual(bucket['call-1'].answer, '老答', '★ 答复原样');
        assert.strictEqual(bucket['call-1'].status, 'answered', '★ 状态原样');

        const split = path.join(settleDirOf(stateDir), 'sess-old.json');
        assert.ok(fs.existsSync(split), '★★ 读到就顺手写成分文件（迁移）');
        const parsed = JSON.parse(readFileSync(split, 'utf8'));
        assert.strictEqual(parsed['call-1'].answer, '老答', '★ 分文件里的内容对');

        assert.ok(fs.existsSync(legacy), '★★ 老文件**不被删**（留给迁移）');

        assert.deepEqual(
            readPendingSettle(stateDir, 'sess-nobody', { logger: quietLogger }),
            {},
            '★ 老文件里没有的会话 ⇒ 没有结算',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// ── ⑪ 目录取法与常量（跟实现口径对齐，防止以后有人改回去） ─────────────────

test('★★ 结算目录取法：分文件目录 = `<stateDir>/pending-settle/`', () => {
    const root = tempRoot();
    try {
        const stateDir = stateDirOf(root);
        assert.strictEqual(pendingSettleDir(stateDir), settleDirOf(stateDir), '★ 分文件目录');
        assert.strictEqual(PENDING_SETTLE_DIR_NAME, 'pending-settle', '★ 目录名');
        assert.strictEqual(PENDING_SETTLE_FILE_NAME, 'pending-settle.json', '★ 老单文件名');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
