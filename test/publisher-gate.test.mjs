import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    createGatedGoalContractPublisher,
    lastVisibleAtReaderOf,
    visibleWaterMarkOf,
} from '../src/index.js';

/**
 * 「可见水位闸」的用例（2026-12-12 性能清亮 · T2）。
 *
 * ★ 这道闸解决什么：
 *   每轮 goal 工具跑完都会走一遍**完整状态构建**（`readGoalContractState`）——
 *   一次读 4 遍分片账本、拼 3~5MB 回包（实测 ≈140ms），
 *   **哪怕账本里一个可见字节都没变**。
 *   ⇒ 闸的判据只有一条：**面板可见数据真的变了才构建**。
 *
 * ★ 可见水位 = 该会话最近一条**可见**账本条目的 at（`ledger.lastVisibleAt`）；
 *   记账类留痕（action / route / capture-sample）不算可见（口径在 src/ledger.js）。
 *
 * ★ fail-open 是硬约束：闸只允许**省掉构建**，绝不允许**少发状态** ——
 *   账本没就绪 / `lastVisibleAt` 抛错 ⇒ 一律照旧构建并发布。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src', 'index.js');

/**
 * 造一个「会数次数的构建器」—— 它扮演 `readGoalContractState`（完整状态构建）。
 *
 * @param {object} [options]
 * @param {any} [options.result] 构建完之后发布器要返回的那一份。
 * @returns {{calls: number, readGoalContractState: (sessionId: string) => Promise<any>}}
 */
const makeStateBuilder = ({ result = { appended: true } } = {}) => {
    const box = { calls: 0, result };
    /**
     * 「完整状态构建」本体（这里只数次数）。
     *
     * @param {string} sessionId 会话 id。
     * @returns {Promise<any>}
     */
    box.readGoalContractState = async (sessionId) => {
        box.calls += 1;
        return { sessionId, payload: {} };
    };
    return box;
};

/**
 * 造一个假账本（只带闸要用的那个方法）。
 *
 * @param {number|(() => number)} value 水位（数字，或一个会抛错的函数）。
 * @returns {any} 假账本。
 */
const makeLedger = (value) => ({
    lastVisibleAt: typeof value === 'function' ? value : () => value,
});

// ══════════════════════════════════════════════════════════════════════════
// ① 水位没变 ⇒ 一个字节都不构建
// ══════════════════════════════════════════════════════════════════════════

test('★ 水位没变 ⇒ 不构建状态（readGoalContractState 一次都不许被调用）', async () => {
    const published = new Map();
    const builder = makeStateBuilder();
    const ledger = makeLedger(1000);
    const gated = createGatedGoalContractPublisher({
        ledger,
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    // ── 第一次：没有水位记录 ⇒ 照旧构建并发布。
    const first = await gated('sess-a');
    assert.equal(first.appended, true, '★ 首次照旧构建并发布');
    assert.equal(builder.calls, 1, '★ 首次构建一次');
    assert.equal(published.get('sess-a'), 1000, '★ 发布成功后记下水位');

    // ── 第二次：水位没变 ⇒ 直接返回，**一个字节都不构建**。
    const second = await gated('sess-a');
    assert.deepEqual(second, { appended: false, reason: 'unchanged' }, '★ 水位没变 ⇒ 不发布');
    assert.equal(builder.calls, 1, '★★ 水位没变 ⇒ readGoalContractState 一次都不许再被调用');
});

// ══════════════════════════════════════════════════════════════════════════
// ② 水位变了 / 首次 ⇒ 走原流程
// ══════════════════════════════════════════════════════════════════════════

test('★ 水位变了 ⇒ 照旧构建并发布', async () => {
    const published = new Map();
    const builder = makeStateBuilder();
    let waterMark = 1000;
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger(() => waterMark),
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    await gated('sess-b');
    assert.equal(builder.calls, 1, '★ 首次构建一次');

    waterMark = 2000;
    const second = await gated('sess-b');
    assert.equal(second.appended, true, '★ 水位变了 ⇒ 照旧发布');
    assert.equal(builder.calls, 2, '★ 水位变了 ⇒ 构建第二次');
    assert.equal(published.get('sess-b'), 2000, '★ 水位跟着更新');
});

test('★ 首次调用（没有水位记录）⇒ 照旧构建并发布', async () => {
    const published = new Map();
    const builder = makeStateBuilder();
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger(0),
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    const first = await gated('sess-c');
    assert.equal(first.appended, true, '★ 首次照旧发布');
    assert.equal(builder.calls, 1, '★ 首次构建一次');
    assert.equal(published.has('sess-c'), true, '★ 首次之后才有水位记录');
});

test('★ 两个会话各记各的水位（互不干扰）', async () => {
    const published = new Map();
    const builder = makeStateBuilder();
    const waterMarks = new Map([['sess-d1', 10], ['sess-d2', 20]]);
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger((sessionId) => waterMarks.get(sessionId)),
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    await gated('sess-d1');
    await gated('sess-d2');
    assert.equal(builder.calls, 2, '★ 两个会话各构建一次');
    await gated('sess-d1');
    assert.equal(builder.calls, 2, '★ sess-d1 水位没变 ⇒ 不再构建');
    await gated('sess-d2');
    assert.equal(builder.calls, 2, '★ sess-d2 水位没变 ⇒ 不再构建');
});

// ══════════════════════════════════════════════════════════════════════════
// ③ 构建完被指纹判定 unchanged ⇒ 水位也要更新（别每轮重复构建）
// ══════════════════════════════════════════════════════════════════════════

test('★ 构建后被判定 unchanged ⇒ 水位照样更新（下一轮不再重复构建）', async () => {
    const published = new Map();
    const builder = makeStateBuilder({ result: { appended: false, reason: 'unchanged' } });
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger(777),
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    const first = await gated('sess-e');
    assert.equal(first.appended, false, '★ 指纹判定 unchanged ⇒ 没发布');
    assert.equal(first.reason, 'unchanged', '★ 原因如实带出来');
    assert.equal(builder.calls, 1, '★ 第一次还是构建了（指纹判定在构建之后）');
    assert.equal(published.get('sess-e'), 777, '★ unchanged 也要记水位');

    const second = await gated('sess-e');
    assert.deepEqual(second, { appended: false, reason: 'unchanged' }, '★ 水位没变 ⇒ 直接返回');
    assert.equal(builder.calls, 1, '★★ unchanged 之后不许每轮重复构建');
});

test('★ 发布失败（read-failed）⇒ 不记水位（下一轮照旧重试构建）', async () => {
    const published = new Map();
    let calls = 0;
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger(555),
        publish: async () => {
            calls += 1;
            return { appended: false, reason: 'read-failed' };
        },
        published,
    });

    await gated('sess-f');
    assert.equal(calls, 1, '★ 第一次照旧构建');
    assert.equal(published.has('sess-f'), false, '★ 失败不记水位（否则这轮的状态就永远丢了）');
    await gated('sess-f');
    assert.equal(calls, 2, '★ 失败后下一轮还会再构建（fail-open）');
});

// ══════════════════════════════════════════════════════════════════════════
// ④ fail-open：任何异常 ⇒ 照旧构建并发布
// ══════════════════════════════════════════════════════════════════════════

test('★ lastVisibleAt 抛错 ⇒ 降级为照旧构建（绝不许因为闸把状态丢掉）', async () => {
    const published = new Map();
    const builder = makeStateBuilder();
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger(() => { throw new Error('水位读不出来'); }),
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    const first = await gated('sess-g');
    assert.equal(first.appended, true, '★ 抛错也要照旧发布');
    assert.equal(builder.calls, 1, '★ 抛错时照旧构建');
    const second = await gated('sess-g');
    assert.equal(second.appended, true, '★ 再来一次还是照旧发布');
    assert.equal(builder.calls, 2, '★ 抛错时不会误判成「没变化」');
});

test('★ 账本没就绪（null / 没有 lastVisibleAt 方法）⇒ 降级为照旧构建', async () => {
    const published = new Map();
    const builder = makeStateBuilder();
    const gated = createGatedGoalContractPublisher({
        ledger: null,
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published,
    });

    const first = await gated('sess-h');
    assert.equal(first.appended, true, '★ 账本没就绪也要照旧发布');
    assert.equal(builder.calls, 1, '★ 账本没就绪时照旧构建');

    // 账本在但**没有** lastVisibleAt 方法（旧版账本）⇒ 同样降级。
    const builder2 = makeStateBuilder();
    const gated2 = createGatedGoalContractPublisher({
        ledger: { read: async () => ({}) },
        publish: async (sessionId) => {
            await builder2.readGoalContractState(sessionId);
            return builder2.result;
        },
        published: new Map(),
    });
    const third = await gated2('sess-h2');
    assert.equal(third.appended, true, '★ 方法不存在也要照旧发布');
    assert.equal(builder2.calls, 1, '★ 方法不存在时照旧构建');
});

test('★ 水位 Map 读写出错 ⇒ 降级为照旧构建', async () => {
    const builder = makeStateBuilder();
    const brokenMap = {
        has() { throw new Error('Map 坏了'); },
        get() { throw new Error('Map 坏了'); },
        set() { throw new Error('Map 坏了'); },
    };
    const gated = createGatedGoalContractPublisher({
        ledger: makeLedger(1000),
        publish: async (sessionId) => {
            await builder.readGoalContractState(sessionId);
            return builder.result;
        },
        published: brokenMap,
    });

    const first = await gated('sess-i');
    assert.equal(first.appended, true, '★ Map 坏了也要照旧发布');
    assert.equal(builder.calls, 1, '★ Map 坏了时照旧构建');
});

// ══════════════════════════════════════════════════════════════════════════
// ⑤ 投影注册链拿到的那个读取器（lastVisibleAtOf）
// ══════════════════════════════════════════════════════════════════════════

test('★★ T16：可见水位读取器**透传三态** —— 拿不到给 null（未知），0 原样（已知）', () => {
    // ★★ 这一条钉的是 B3 残留的修法：把「未知」塌成 0 会让投影的 fail-open 分支永远走不到，
    //   而 0 又被当成「已知且没有可见条目」⇒ 真正读不到水位时面板会**静默不刷**（错的方向）。
    const reader = lastVisibleAtReaderOf(() => null);
    assert.equal(reader('sess-j'), null, '★★ 账本没就绪 ⇒ null（未知），不是 0');
    const reader2 = lastVisibleAtReaderOf(() => ({ read: async () => ({}) }));
    assert.equal(reader2('sess-j'), null, '★★ 方法不存在 ⇒ null（未知）');
    const reader4 = lastVisibleAtReaderOf(() => makeLedger(() => { throw new Error('炸了'); }));
    assert.equal(reader4('sess-j'), null, '★★ 抛错 ⇒ null（未知，且不抛出去）');
    // ★ 反向断言：**已知**的 0 不许被改成 null（否则每轮都会多刷一次）。
    const reader0 = lastVisibleAtReaderOf(() => makeLedger(0));
    assert.equal(reader0('sess-j'), 0, '★★ 真水位 0 ⇒ 原样 0（已知：还没有可见条目）');
    const reader3 = lastVisibleAtReaderOf(() => makeLedger(4321));
    assert.equal(reader3('sess-j'), 4321, '★ 有水位 ⇒ 时间戳原样');
    // ★ 账本**延迟取**：拿到真账本之后读数要跟着变（不是按值捕获）。
    let ledger = null;
    const readerLazy = lastVisibleAtReaderOf(() => ledger);
    assert.equal(readerLazy('sess-j'), null, '★ 账本还没建好 ⇒ null');
    ledger = makeLedger(777);
    assert.equal(readerLazy('sess-j'), 777, '★ 账本建好之后 ⇒ 真值');
});

test('★★ T16：投影侧对 null 走 fail-open、对 0 走正常比较（三态口径一致）', async () => {
    // ★ 这条是「读法改了之后投影那边接得住」的**联动**断言：
    //   null（未知）⇒ bump 一次并把 visibleAt 归零；0（已知）⇒ 与 visibleAt 相等就不刷。
    const { createGoalContractProjectionDefinition } = await import('../src/projection.js');

    const unknownDef = createGoalContractProjectionDefinition({ lastVisibleAtOf: lastVisibleAtReaderOf(() => null) });
    const beforeUnknown = { ...unknownDef.init({ id: 'sess-t16' }, 0), visibleAt: 6000 };
    const bumped = unknownDef.apply(beforeUnknown, { type: 'turn/end', data: {} });
    assert.notEqual(bumped, beforeUnknown, '★★ 水位未知 ⇒ 必须换引用（fail-open 多刷一次）');
    assert.equal(bumped.refreshSeq, 1, '★★ 未知 ⇒ refreshSeq +1');
    assert.equal(bumped.visibleAt, 0, '★★ 未知 ⇒ visibleAt 归零（下一次真读数才能触发刷新）');

    const zeroDef = createGoalContractProjectionDefinition({ lastVisibleAtOf: lastVisibleAtReaderOf(() => makeLedger(0)) });
    const beforeZero = { ...zeroDef.init({ id: 'sess-t16' }, 0), visibleAt: 0 };
    const same = zeroDef.apply(beforeZero, { type: 'turn/end', data: {} });
    assert.equal(same, beforeZero, '★★ 读得到且与 visibleAt 相等（0 === 0）⇒ 原样返回同一个引用（不许每轮刷）');
    assert.equal(same.refreshSeq, 0, '★★ 已知 0 ⇒ 不 bump');
});

test('★ visibleWaterMarkOf：拿不到就是 null（不是 0）', () => {
    assert.equal(visibleWaterMarkOf(null, 'sess-k'), null, '★ 账本没就绪 ⇒ null');
    assert.equal(visibleWaterMarkOf({}, 'sess-k'), null, '★ 方法不存在 ⇒ null');
    assert.equal(visibleWaterMarkOf(makeLedger(0), 'sess-k'), 0, '★ 真水位 0 ⇒ 0');
    assert.equal(visibleWaterMarkOf(makeLedger(88), 'sess-k'), 88, '★ 真水位 ⇒ 真值');
});

// ══════════════════════════════════════════════════════════════════════════
// ⑥ 接线守卫（源码级）：闸与水位真的接在生产路径上
// ══════════════════════════════════════════════════════════════════════════

test('★ 源码级：投影注册链带上了 lastVisibleAtOf，且水位读法**透传 null**（T16）', () => {
    const src = fs.readFileSync(SRC, 'utf8');
    const attachAt = src.indexOf('attachGoalContractProjection(ctx, {');
    assert.ok(attachAt > 0, '★ 找到投影注册调用点');
    const block = src.slice(attachAt, attachAt + 1200);
    assert.match(block, /lastVisibleAtOf\s*:\s*lastVisibleAtReaderOf\(/u, '★★ 投影注册链带上了 lastVisibleAtOf');
    assert.match(block, /\(\)\s*=>\s*goalContractLedger/u, '★★ 水位取的是外层那个真账本（延迟取，不按值捕获）');
    // ★★ T16：读法这一层只**搬运**三态，不许再把「未知」塌成 0（那会让投影的 fail-open 变成死代码）。
    const readerAt = src.indexOf('export function lastVisibleAtReaderOf(');
    assert.ok(readerAt > 0, '★ 找到水位读法');
    const readerBlock = src.slice(readerAt, readerAt + 600);
    assert.doesNotMatch(readerBlock, /\?\s*0\s*:/u, '★★ 不许出现「拿不到 ⇒ 0」的三元塌陷');
    assert.match(readerBlock, /return visibleWaterMarkOf\(/u, '★★ 原样透传 visibleWaterMarkOf 的三态结果');
});

test('★ 源码级：发布器先问水位再构建（闸在构建之前）', () => {
    const src = fs.readFileSync(SRC, 'utf8');
    const gateAt = src.indexOf('goalContractGatedPublisher = createGatedGoalContractPublisher({');
    assert.ok(gateAt > 0, '★ 找到闸的接线点');
    const block = src.slice(gateAt, gateAt + 800);
    assert.match(block, /ledger:\s*\(\)\s*=>\s*goalContractLedger/u, '★ 闸取的是延迟取的账本');
    assert.match(block, /publish:\s*\(targetSessionId\)\s*=>\s*goalContractPublisher\.publish\(targetSessionId\)/u,
        '★★ 闸包住的是「构建 + 发布」那一步');
});
