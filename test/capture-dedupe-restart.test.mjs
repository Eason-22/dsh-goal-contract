/**
 * 捕获提醒 · 去重状态跨重启（**任务 B 的核心机制**）。
 *
 * 为什么单独一份：用户的原话是「同一个未完结事项不要每轮都来提醒我」。
 * 只要去重状态只在内存里，**DSH 一重启就全忘**，同一句原话又提醒一次 ——
 * 那等于没修。真正管用的是「落盘 + 重启后读回来」这条机制，
 * 这里把它钉死：用同一个磁盘底层造两个仓库实例，模拟一次重启。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptureReminderStore } from '../src/index.js';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** 造一块「磁盘」：两个仓库实例共用它，相当于插件重载前后读同一份文件。 */
function makeDisk() {
    const map = new Map();
    return {
        map,
        loadSeen: () => new Map(map),
        saveSeen: (seen) => {
            for (const [key, at] of seen) map.set(key, at);
            return true;
        },
    };
}

test('★★★ 任务 B：同一句原话在「重启之后」不再重复提醒（去重状态落盘）', () => {
    const disk = makeDisk();
    const quote = '帮我把周报发给张三';

    const before = createCaptureReminderStore({ ...disk, logger: quiet });
    const first = before.register('s1', quote);
    assert.ok(first, '第一次必须登记成功（否则后面测的就不是去重）');
    assert.ok(disk.map.size > 0, '登记后必须已经写进磁盘，否则重启必然忘');

    // —— 模拟重启：全新的仓库实例，只共享磁盘 ——
    const after = createCaptureReminderStore({ ...disk, logger: quiet });
    const again = after.register('s1', quote);
    assert.equal(again, null, '重启后同一句原话不许再提醒一次');
});

test('★★ 反证：重启后换成另一句，照常提醒（去重不能把通道焊死）', () => {
    const disk = makeDisk();
    const before = createCaptureReminderStore({ ...disk, logger: quiet });
    before.register('s1', '帮我把周报发给张三');

    const after = createCaptureReminderStore({ ...disk, logger: quiet });
    const other = after.register('s1', '另外把季度预算表也发我一份');
    assert.ok(other, '不同内容必须照常登记 —— 永久静音等于把提示通道焊死');
});

test('★★ 磁盘坏了不许瘫痪：saveSeen 抛错时，这一条照样登记', () => {
    const store = createCaptureReminderStore({
        loadSeen: () => new Map(),
        saveSeen: () => { throw new Error('磁盘满了'); },
        logger: quiet,
    });
    const one = store.register('s1', '这条必须照常提醒');
    assert.ok(one, '写盘失败只该 warn，不能连带把捕获提醒整个废掉');
});
