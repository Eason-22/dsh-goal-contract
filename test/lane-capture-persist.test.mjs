/**
 * lane-capture-persist：捕获提醒去重状态的**落盘接线**（读 / 写 capture-seen.json）。
 *
 * 缺口（用户 2026-11-26 报障「【捕获】同一句话连续多轮反复出现」）：
 *   `createCaptureReminderStore` 的去重状态活在一只**内存 Map**里 ——
 *   插件一重载 / DSH 一重启就清空，同一句被当成新话再提醒。
 *   纯函数层在 src/capture-seen.js（另一条车道）；本车道盯**磁盘接线**：
 *   路径怎么定位、文件怎么读回来、怎么原子写、磁盘坏了怎么退化。
 *
 * ★ 口径**照抄二审配置覆盖那一组**（critic-config.json）：
 *   ENOENT 静默返回空；JSON 坏了 warn 后返回空；**绝不抛错**；
 *   写文件先写临时文件再改名（原子写），失败只 warn、返回 false。
 *
 * 本文件盯九件事（每条用例名都带 ★，跑全量时一眼能认出这条车道）：
 *   ① captureSeenPath 指向 <stateDir>/capture-seen.json；文件不存在 → 读回空 Map（不抛、ENOENT 不 warn）
 *   ② 写 → 读往返：writeCaptureSeen 后 readCaptureSeen 读回同一指纹
 *   ③ **核心**：同一句登记两次，第二次（模拟重启：新建 store、从磁盘读回 seen）不再提醒
 *   ④ **对照组**：磁盘里的时间改成 31 分钟前 → 同一句**又提醒**（不是永久静音）
 *   ⑤ 坏文件（not json）→ 读回空且不抛；store 仍能正常工作（退化成内存去重）
 *   ⑥ saveSeen 抛错 → register 仍成功返回 item（磁盘坏了不影响功能）
 *   ⑦ 原子写：写完之后目录里不残留临时文件
 *   ⑧ 退化守卫：loadSeen / saveSeen 缺失或抛错 → 退化成纯内存行为（不崩、不少提醒）
 *   ⑨ 接线守卫：挂载处必须把 loadSeen / saveSeen 传进 createCaptureReminderStore
 *
 * ⚠ 本文件**只用系统临时目录**（os.tmpdir()）—— 一个字节都不许碰仓库内的路径，
 *   也不许碰用户真实的 ~/.dsh 状态目录。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    CAPTURE_SEEN_FILE_NAME,
    captureQuoteFingerprint,
    captureSeenPath,
    createCaptureReminderStore,
    readCaptureSeen,
    writeCaptureSeen,
} from '../src/index.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根：下面所有 os.tmpdir() 夹具都落进它的 os-temp，
// 不再自己逐个删（正常/断言失败/信号退出都由统一守卫整根回收，失败会写 stderr）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/lane-capture-persist.test.mjs' });

const MINUTE = 60 * 1000;

/**
 * 造一个**系统临时目录**（绝不碰仓库内的任何路径，也不碰用户真实的 ~/.dsh）。
 * @returns {string}
 */
function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-capture-persist-'));
}

/**
 * 一个收集 warn 的日志出口（证明「失败只 warn、不抛错」这条口径）。
 * @returns {{warns: string[], warn: (msg: any) => void}}
 */
function makeLogger() {
    const warns = [];
    return { warns, warn: (msg) => warns.push(String(msg)) };
}

/**
 * 造一个「接了盘」的 store（读 / 写都指向同一个临时目录）。
 * @param {string} dir 状态目录。
 * @param {{saveSeen?: any, loadSeen?: any}} [override] 覆盖注入（模拟磁盘坏掉）。
 */
function diskStore(dir, override = {}) {
    return createCaptureReminderStore({
        loadSeen: override.loadSeen ?? (() => readCaptureSeen(dir, { logger: makeLogger() })),
        saveSeen: override.saveSeen ?? ((seen) => writeCaptureSeen(dir, seen, { logger: makeLogger() })),
        logger: override.logger ?? makeLogger(),
    });
}

// ── ① 路径 + 文件不存在 ──────────────────────────────────────────────────────
test('★ ① captureSeenPath 指向 <stateDir>/capture-seen.json；文件不存在时读回空 Map（不抛）', () => {
    const dir = tempDir();
    const file = captureSeenPath(dir);
    assert.equal(file, path.join(dir, CAPTURE_SEEN_FILE_NAME));
    assert.equal(fs.existsSync(file), false);

    const logger = makeLogger();
    const seen = readCaptureSeen(dir, { logger });
    assert.ok(seen instanceof Map, '必须返回 Map');
    assert.equal(seen.size, 0);
    // 文件不存在 = 不是故障 → 静默（照抄 critic 的 ENOENT 口径：不 warn）。
    assert.equal(logger.warns.length, 0);
});

// ── ② 写 → 读往返 ───────────────────────────────────────────────────────────
test('★ ② 写 → 读往返：writeCaptureSeen 后 readCaptureSeen 读回同一指纹', () => {
    const dir = tempDir();
    const at = Date.now();
    assert.equal(writeCaptureSeen(dir, new Map([['fp-a', at]])), true);

    const seen = readCaptureSeen(dir, { logger: makeLogger() });
    assert.equal(seen.size, 1);
    assert.equal(seen.get('fp-a'), at);
    assert.equal(fs.existsSync(captureSeenPath(dir)), true);
});

// ── ③ 核心：重启后同一句不再提醒 ────────────────────────────────────────────
test('★ ③ 核心：同一句登记两次，第二次（模拟重启：新建 store、从磁盘读回 seen）不再提醒', () => {
    const dir = tempDir();
    const quote = '把这条需求落成验收标准';

    // 第一次：登记成功 + 落盘。
    const before = diskStore(dir);
    const item = before.register('sess-a', quote);
    assert.ok(item, '第一次登记必须成功');
    assert.equal(item.fingerprint, captureQuoteFingerprint(quote));
    assert.equal(fs.existsSync(captureSeenPath(dir)), true, '登记后必须落盘');

    // ★ 模拟「插件重载 / DSH 重启」= **新建一个 store**（内存态全空），
    //   seen 只能从磁盘读回来。
    const afterRestart = diskStore(dir);
    assert.equal(afterRestart.register('sess-a', quote), null, '重启后同一句不该再提醒');
    // 磁盘态是全局的：换个会话说同一句，窗口内也不该再提醒。
    assert.equal(afterRestart.register('sess-b', quote), null, '换个会话说同一句也不该再提醒');
});

// ── ④ 对照组：窗口外必须重新提醒 ────────────────────────────────────────────
test('★ ④ 对照组：磁盘里的时间改成 31 分钟前 → 同一句**又提醒**（不是永久静音）', () => {
    const dir = tempDir();
    const quote = '把这条需求落成验收标准';
    const fingerprint = captureQuoteFingerprint(quote);
    // 直接把落盘文件写成「31 分钟前」（模拟上次提醒就是那会儿）。
    fs.writeFileSync(
        captureSeenPath(dir),
        JSON.stringify({ [fingerprint]: Date.now() - 31 * MINUTE }),
        'utf8',
    );

    const store = diskStore(dir);
    const item = store.register('sess-a', quote);
    assert.ok(item, '窗口外必须重新提醒（否则提示通道被焊死）');
    assert.equal(item.fingerprint, fingerprint);
});

// ── ⑤ 坏文件 ────────────────────────────────────────────────────────────────
test('★ ⑤ 坏文件（not json）→ readCaptureSeen 返回空且不抛；store 仍能正常工作（退化成内存去重）', () => {
    const dir = tempDir();
    fs.writeFileSync(captureSeenPath(dir), 'not json', 'utf8');

    const logger = makeLogger();
    const seen = readCaptureSeen(dir, { logger });
    assert.ok(seen instanceof Map, '坏文件也要返回 Map');
    assert.equal(seen.size, 0, '坏文件 = 当没去重处理');
    assert.equal(logger.warns.length, 1, '坏文件要 warn 一次（照抄 critic 的口径）');

    // ★ 磁盘坏了，store 仍能正常工作：写不进去 + 读出来是空 → 退化成「同一会话内的内存去重」。
    const broken = diskStore(dir, { saveSeen: () => false });
    const first = broken.register('sess-a', '磁盘坏了也要能提醒');
    assert.ok(first, '磁盘坏了不能就不提醒');
    assert.equal(broken.register('sess-a', '磁盘坏了也要能提醒'), null, '同一个会话内仍要去重');
});

// ── ⑥ saveSeen 抛错 ─────────────────────────────────────────────────────────
test('★ ⑥ saveSeen 抛错时，register 仍成功返回 item（磁盘坏了不影响功能）', () => {
    const dir = tempDir();
    const logger = makeLogger();
    const store = diskStore(dir, {
        saveSeen: () => {
            throw new Error('磁盘炸了');
        },
        logger,
    });

    const item = store.register('sess-a', '写盘炸了也要能提醒');
    assert.ok(item, 'saveSeen 抛错不能影响这一条登记');
    assert.equal(typeof item.fingerprint, 'string');
    assert.equal(logger.warns.length, 1, '失败只 warn，不抛');
});

// ── ⑦ 原子写 ────────────────────────────────────────────────────────────────
test('★ ⑦ 原子写：writeCaptureSeen 之后目录里不残留临时文件', () => {
    const dir = tempDir();
    assert.equal(writeCaptureSeen(dir, new Map([['fp-a', Date.now()]])), true);

    const files = fs.readdirSync(dir);
    assert.deepEqual(files, [CAPTURE_SEEN_FILE_NAME], '只该留下正式文件');
    assert.equal(files.some((f) => f.endsWith('.tmp')), false, '不许残留临时文件');
});

// ── ⑧ 退化守卫 ──────────────────────────────────────────────────────────────
test('★ ⑧ 退化守卫：loadSeen / saveSeen 缺失或抛错 → 退化成纯内存行为（不崩、不少提醒）', () => {
    // ① 完全不给注入 = 纯内存（与本单之前一模一样）。
    const plain = createCaptureReminderStore();
    assert.ok(plain.register('sess-a', '没有注入也要能提醒'), '没有注入不能不提醒');
    assert.equal(plain.register('sess-a', '没有注入也要能提醒'), null, '同一个会话内仍要去重');

    // ② loadSeen 抛错 → 只 warn、保留已知副本，照旧提醒。
    const logger = makeLogger();
    const throwing = createCaptureReminderStore({
        loadSeen: () => {
            throw new Error('读盘炸了');
        },
        saveSeen: () => false,
        logger,
    });
    assert.ok(throwing.register('sess-a', '读盘炸了也要能提醒'), 'loadSeen 抛错不能导致不提醒');
    assert.equal(throwing.register('sess-a', '读盘炸了也要能提醒'), null);
    assert.equal(logger.warns.length >= 1, true, '读失败要 warn');
});

// ── ⑨ 接线守卫 ──────────────────────────────────────────────────────────────
test('★ ⑨ 接线守卫：挂载处必须把 loadSeen / saveSeen 传进 createCaptureReminderStore', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    // ★ 锚点必须是**调用处**（`const captureStore = createCaptureReminderStore({`），
    //   不是函数定义处 —— 定义处是 `({ loadSeen, saveSeen, ... } = {})`，形态不一样。
    const at = source.indexOf('const captureStore = createCaptureReminderStore({');
    assert.notEqual(at, -1, '挂载处必须用带注入的写法建这个仓库');
    const block = source.slice(at, at + 600);
    assert.equal(block.includes('loadSeen:'), true, '挂载处必须传 loadSeen');
    assert.equal(block.includes('saveSeen:'), true, '挂载处必须传 saveSeen');
    assert.equal(block.includes('readCaptureSeen('), true, 'loadSeen 必须接 readCaptureSeen');
    assert.equal(block.includes('writeCaptureSeen('), true, 'saveSeen 必须接 writeCaptureSeen');
});
