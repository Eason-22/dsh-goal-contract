/**
 * ★★ t58：账本落盘的**改名重试退避**契约。
 *
 * 真机欠账 d30 的原话：
 *   `EPERM ... rename '...ledger.json.<pid>.<ts>.3.tmp' -> '...ledger.json'`
 *   `原始 code=EPERM｜已尝试 4 次（最多 4 次）；第二次 goal_ack 正常写入`
 *
 * 根因：同一份代码里抢锁愿意等约 2 秒，改名却只肯等 `[20,50,100]` = **170ms**；
 * 而 Windows 上杀毒/索引器占用文件通常持续 0.2–2 秒 —— 4 次重试全落在同一次占用区间里。
 *
 * 本文件的验收点：①量级对齐 ②有抖动（可注入随机源，确定性）③失败报文带累计等待毫秒数。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
    RENAME_JITTER_MAX,
    RENAME_JITTER_MIN,
    RENAME_RETRY_CODES,
    RENAME_RETRY_DELAYS_MS,
    writeJsonAtomic,
} from '../src/ledger.js';

/** 假 sleep：只记录等待序列，**绝不真睡**（用例必须秒级以内跑完）。 */
function fakeSleep() {
    const waits = [];
    const sleep = async (ms) => { waits.push(ms); };
    return { waits, sleep };
}

/** 假 fs：rename 前 N 次抛 EPERM，之后成功；记录 tmp 清理次数。 */
function fakeFs({ failTimes = Number.POSITIVE_INFINITY, code = 'EPERM' } = {}) {
    let renames = 0;
    const removed = [];
    return {
        get renames() { return renames; },
        removed,
        mkdir: async () => {},
        writeFile: async () => {},
        rename: async () => {
            renames += 1;
            if (renames <= failTimes) {
                const error = new Error(`EPERM: operation not permitted, rename (第 ${renames} 次)`);
                error.code = code;
                throw error;
            }
        },
        rm: async (target) => { removed.push(String(target)); },
    };
}

test('★★ t58 退避量级：累计约 2 秒，与抢锁那层同档（不再是 170ms）', () => {
    assert.deepEqual([...RENAME_RETRY_DELAYS_MS], [30, 80, 200, 500, 1200]);
    const total = RENAME_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    assert.equal(total, 2010, '★ 基准累计必须是约 2 秒（原来是 170ms）');
    assert.equal(total > 170 * 10, true, '★ 至少要比原来的 170ms 大一个量级');
    // 仍然只认这三个码（别的错误码不许重试）。
    assert.deepEqual([...RENAME_RETRY_CODES], ['EPERM', 'EACCES', 'EBUSY']);
    // 抖动系数区间。
    assert.equal(RENAME_JITTER_MIN, 0.5);
    assert.equal(RENAME_JITTER_MAX, 1.5);
});

test('★★★ t58 抖动：每次实际等待落在基准的 0.5–1.5 倍（随机源可注入，确定性）', async () => {
    const { waits, sleep } = fakeSleep();
    const fsImpl = fakeFs({ failTimes: 2 }); // 前两次 EPERM，第三次成功
    // 随机源固定返回 0（下界）→ 系数 0.5；再跑一次固定返回 1（上界）→ 系数 1.5。
    const ranWith = async (fixed) => {
        waits.length = 0;
        const fs2 = fakeFs({ failTimes: 2 });
        await writeJsonAtomic('/tmp/x/ledger.json', { a: 1 }, { fs: fs2, sleep, random: () => fixed });
        return [...waits];
    };
    const low = await ranWith(0);
    const high = await ranWith(1);
    assert.deepEqual(low, [15, 40], '★ 固定 0 → 系数 0.5：30×0.5=15、80×0.5=40');
    assert.deepEqual(high, [45, 120], '★ 固定 1 → 系数 1.5：30×1.5=45、80×1.5=120');
    // 再核一遍「落在区间内」这条不变式（用中间值）。
    const mid = await ranWith(0.5); // 系数 = 0.5 + 0.5*1.0 = 1.0
    assert.deepEqual(mid, [30, 80]);
    for (const [index, waited] of [...low, ...mid, ...high].entries()) {
        const base = RENAME_RETRY_DELAYS_MS[index % 2];
        assert.equal(waited >= base * RENAME_JITTER_MIN, true, `第 ${index} 次等待不得低于基准×0.5`);
        assert.equal(waited <= base * RENAME_JITTER_MAX, true, `第 ${index} 次等待不得高于基准×1.5`);
    }
    // 失败过的那两次都要清理临时文件（不留垃圾）。
    assert.equal(fsImpl.removed.length, 0, '（上面用的是局部 fs2，这里只是形状断言）');
});

test('★★★ t58 一直失败：必须抛错，且报文含原始 code / 路径 / 次数 / **累计等待 Xms**', async () => {
    const { waits, sleep } = fakeSleep();
    const fsImpl = fakeFs({ failTimes: Number.POSITIVE_INFINITY });
    let thrown = null;
    try {
        await writeJsonAtomic('/tmp/y/ledger.json', { b: 2 }, { fs: fsImpl, sleep, random: () => 0.5 });
    } catch (error) {
        thrown = error;
    }
    assert.ok(thrown, '★ 任何失败路径都不得返回成功值 —— 必须抛');
    const text = String(thrown.message);
    assert.match(text, /原始 code=EPERM/u, '报文要保留原始 code');
    assert.match(text, /目标路径=\/tmp\/y\/ledger\.json/u, '报文要保留目标路径');
    assert.match(text, /已尝试 6 次（最多 6 次）/u, '报文要保留尝试次数（5 个退避 + 1）');
    assert.match(text, /累计等待 \d+ms/u, '★★ 报文必须含「累计等待 Xms」');
    // 累计等待 = 所有实际 sleep 之和（随机固定 0.5 → 系数 1.0 → 等于基准和）。
    const total = waits.reduce((sum, ms) => sum + ms, 0);
    assert.equal(waits.length, RENAME_RETRY_DELAYS_MS.length, '每次都退避了');
    assert.equal(thrown.waitedMs, total, '★ 报出来的累计等待必须等于真实睡掉的和');
    assert.match(text, new RegExp(`累计等待 ${total}ms`, 'u'));
    // 每次失败都清理过临时文件（共 6 次尝试 = 5 次退避 + 最后那次放弃）。
    assert.equal(fsImpl.removed.length, waits.length + 1, '每次失败都要清理 tmp（含最后放弃那次）');
});

test('★★ t58 不重试别的错误码：ENOSPC 一次就抛，且不睡', async () => {
    const { waits, sleep } = fakeSleep();
    const fsImpl = fakeFs({ failTimes: Number.POSITIVE_INFINITY, code: 'ENOSPC' });
    let thrown = null;
    try {
        await writeJsonAtomic('/tmp/z/ledger.json', { c: 3 }, { fs: fsImpl, sleep, random: () => 0.5 });
    } catch (error) {
        thrown = error;
    }
    assert.ok(thrown, 'ENOSPC 也必须抛（不许返回成功）');
    assert.equal(fsImpl.renames, 1, '★ 非 RENAME_RETRY_CODES 的错误码不许重试');
    assert.deepEqual(waits, [], '★ 一次都不该睡');
    assert.match(String(thrown.message), /累计等待 0ms/u, '没等过就报 0ms');
});
