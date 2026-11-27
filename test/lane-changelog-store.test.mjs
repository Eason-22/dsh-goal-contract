import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
    applyCleanup,
    decideExpiry,
    listTrackedGoals,
    planCleanup,
    readExecDoc,
    resolveDataDir,
    writeChangelogDoc,
} from '../src/changelog-store.js';
import { buildChangelog, formatChangelogLine } from '../src/changelog.js';

/**
 * 「目标执行文档 / 调整记录」的**落盘** + **两级过期清理**。
 *
 * ★ 用户原话（口径不能偏）：
 *   「存放要在插件目录不要放在别的外部区域比如就属于这个插件的/data」
 *   「避免用户单纯就是忘了结尾或者手动停止了并不想继续了」
 *
 * ★ 本文件守的是**行为**，不是源码字样：
 *   ① 写出来的每一行都来自 `formatChangelogLine`（逐行比对）
 *   ② 14 天规则：20 天没更新 + **进行中** → 不删
 *   ③ 30 天规则：31 天没更新 + **进行中** → 删（而且真删得掉）
 *   ④ 对照组：2 天前刚更新 + **已结束** → 不删（防「非进行中就删」）
 *   ⑤ 15 天没更新 + 已结束 → 删
 *   ⑥ 活跃目标：60 天前创建、但 **1 天前更新过** → 不删（基准是 mtime 不是创建时间）
 *   ⑦ 原子写：不留 `*.tmp` 残留；内容要么旧版要么新版，不出现半截
 *
 * ★★ 夹具**只在系统临时目录**（`os.tmpdir()`）里造，用完删干净 ——
 *   **绝不许往插件仓的 data/ 里写测试数据**（那是用户本机目标文档的家）。
 *
 * ★★ 「不该删的没删」比「该删的删了」更重要：清理逻辑写错会**删掉用户的目标文档**。
 */

/** 一天多少毫秒。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** 判定基准时刻：2026-11-26 15:00 (+08:00)。 */
const NOW = Date.UTC(2026, 10, 26, 7, 0);

/** 首次声明时的契约（`from` 是 null —— declare 与 amend 的第一个差别）。 */
const FIRST_CONTRACT = {
    objective: '把调整记录写到磁盘上',
    allow: ['plugins/dsh-goal-contract/src/**'],
    deny: [],
    acceptance: ['调整记录落盘到插件目录 data/<目标id>/changelog.md'],
};

/** 修订后的契约。 */
const NEXT_CONTRACT = {
    objective: '把调整记录写到磁盘上',
    allow: [
        'plugins/dsh-goal-contract/src/**',
        'plugins/dsh-goal-contract/test/**',
    ],
    deny: [],
    acceptance: [
        {
            title: '调整记录落盘到插件目录 data/<目标id>/changelog.md',
            milestones: [{ id: 'm1', title: '文件写出来了' }],
        },
    ],
};

/** 一条 `declare` 事件。 */
const DECLARE_ENTRY = {
    kind: 'declare',
    at: Date.UTC(2026, 10, 26, 6, 0),
    revision: 1,
    goalId: 'sess-1',
    from: null,
    to: FIRST_CONTRACT,
    reason: '首次声明目标契约',
    by: 'model',
    plain: '把调整记录写到磁盘上',
};

/** 一条 `amend` 事件（模型顺手写了「人话一句」`plain`）。 */
const AMEND_ENTRY = {
    kind: 'amend',
    at: Date.UTC(2026, 10, 26, 6, 43),
    revision: 2,
    goalId: 'sess-1',
    from: FIRST_CONTRACT,
    to: NEXT_CONTRACT,
    reason: '用户觉得三级太复杂',
    by: 'user',
    plain: '轮次控制从三档改成两档',
};

/**
 * 在**系统临时目录**里造一个「插件根」夹具；用例结束自动删干净。
 * @param {import('node:test').TestContext} t
 * @returns {string} 插件根目录（临时目录）。
 */
function tmpPluginRoot(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-changelog-store-'));
    t.after(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });
    return root;
}

/**
 * 造一个目标目录，并把里面的文档 mtime 压到指定时刻。
 * @param {string} pluginRoot
 * @param {string} goalId
 * @param {{changelogMs?: number, execDocMs?: number, dirMs?: number}} spec
 * @returns {string} 目标目录绝对路径。
 */
function makeGoalDir(pluginRoot, goalId, spec) {
    const dir = path.join(resolveDataDir(pluginRoot), goalId);
    fs.mkdirSync(dir, { recursive: true });
    const changelog = path.join(dir, 'changelog.md');
    const execDoc = path.join(dir, 'exec-doc.md');
    fs.writeFileSync(changelog, '2026-11-26 14:43 · 目标变更 · 轮次控制从三档改成两档 | 原因：用户觉得三级太复杂\n', 'utf8');
    fs.writeFileSync(execDoc, '# 目标执行文档\n\n- 里程碑 1：还没做\n', 'utf8');
    if (typeof spec.changelogMs === 'number') {
        const at = new Date(spec.changelogMs);
        fs.utimesSync(changelog, at, at);
    }
    if (typeof spec.execDocMs === 'number') {
        const at = new Date(spec.execDocMs);
        fs.utimesSync(execDoc, at, at);
    }
    // ★ 目录自身的 mtime 最后压（写文件会把它顶到「现在」）。
    //   它扮演「目标创建时间」的角色 —— 用来证明基准是**文档 mtime**。
    if (typeof spec.dirMs === 'number') {
        const at = new Date(spec.dirMs);
        fs.utimesSync(dir, at, at);
    }
    return dir;
}

test('① writeChangelogDoc 写出的每一行都来自 formatChangelogLine（逐行比对）', (t) => {
    const root = tmpPluginRoot(t);
    const entries = buildChangelog([DECLARE_ENTRY, AMEND_ENTRY]);
    const file = writeChangelogDoc('sess-1', entries, { pluginRoot: root });
    assert.ok(file, '必须写成功并返回文件路径');
    // ★ 目录在**插件自己**的目录下（用户原话：不要放在别的外部区域）。
    assert.equal(file, path.join(resolveDataDir(root), 'sess-1', 'changelog.md'));
    assert.ok(path.resolve(file).startsWith(path.resolve(root)), '文件必须落在插件目录里面');
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
    assert.equal(lines.length, 2, '两条变更 → 两行');
    // ★ 逐行比对：本模块**不重新实现格式化**，每一行都必须是 formatChangelogLine 的原样输出。
    assert.deepEqual(lines, entries.map((entry) => formatChangelogLine(entry)));
});

test('② 14 天规则：20 天没更新 + 目标进行中 → 不删', () => {
    const plan = planCleanup(
        [{ goalId: 'g-running', mtimeMs: NOW - 20 * DAY_MS, execDocMtimeMs: 0 }],
        { now: NOW, isActive: () => true },
    );
    assert.deepEqual(plan.toDelete.map((one) => one.goalId), [], '20 天没更新但还在进行中 → 不许删');
    assert.deepEqual(plan.toKeep.map((one) => one.goalId), ['g-running']);
});

test('③ 30 天规则：31 天没更新 + 目标进行中 → 删（而且真删得掉）', (t) => {
    const root = tmpPluginRoot(t);
    const dir = makeGoalDir(root, 'g-stale', { changelogMs: NOW - 31 * DAY_MS, execDocMs: NOW - 31 * DAY_MS });
    const goals = listTrackedGoals(root);
    assert.deepEqual(goals.map((one) => one.goalId), ['g-stale']);
    const plan = planCleanup(goals, { now: NOW, isActive: () => true, pluginRoot: root });
    assert.deepEqual(plan.toDelete.map((one) => one.goalId), ['g-stale'], '31 天没更新 → 一律删（不管进行中）');
    assert.deepEqual(plan.toKeep.map((one) => one.goalId), []);
    // 真删：applyCleanup 才碰磁盘。
    const applied = applyCleanup(plan, { pluginRoot: root });
    assert.deepEqual(applied.deleted, ['g-stale']);
    assert.deepEqual(applied.failed, []);
    assert.equal(fs.existsSync(dir), false, '该删的必须真删掉');
});

test('④ 对照组：2 天前刚更新 + 目标已结束 → 不删（防规则写成「非进行中就删」）', () => {
    const plan = planCleanup(
        [{ goalId: 'g-done', mtimeMs: NOW - 2 * DAY_MS, execDocMtimeMs: 0 }],
        { now: NOW, isActive: () => false },
    );
    assert.deepEqual(plan.toDelete.map((one) => one.goalId), [], '刚更新过 → 一律留');
    assert.deepEqual(plan.toKeep.map((one) => one.goalId), ['g-done']);
});

test('⑤ 15 天没更新 + 目标已结束 → 删（14 天规则）', () => {
    const plan = planCleanup(
        [{ goalId: 'g-idle', mtimeMs: NOW - 15 * DAY_MS, execDocMtimeMs: 0 }],
        { now: NOW, isActive: () => false },
    );
    assert.deepEqual(plan.toDelete.map((one) => one.goalId), ['g-idle'], '15 天没更新且已结束 → 删');
    assert.deepEqual(plan.toKeep.map((one) => one.goalId), []);
});

test('⑥ 活跃目标：60 天前创建、但 1 天前更新过 → 不删（基准是 mtime 不是创建时间）', (t) => {
    const root = tmpPluginRoot(t);
    makeGoalDir(root, 'g-long', {
        changelogMs: NOW - 1 * DAY_MS,
        execDocMs: NOW - 1 * DAY_MS,
        dirMs: NOW - 60 * DAY_MS, // ← 目录 mtime 扮演「60 天前创建」
    });
    const goals = listTrackedGoals(root);
    assert.equal(goals.length, 1);
    assert.equal(goals[0].goalId, 'g-long');
    const ageDays = (NOW - goals[0].mtimeMs) / DAY_MS;
    assert.ok(
        Math.abs(ageDays - 1) < 0.01,
        `mtimeMs 必须是「文档最后一次写入」（1 天前），实际 ${ageDays.toFixed(3)} 天`,
    );
    // 目标进行中 → 不删
    const planActive = planCleanup(goals, { now: NOW, isActive: () => true, pluginRoot: root });
    assert.deepEqual(planActive.toDelete.map((one) => one.goalId), [], '每天在更新的目标永远不许被删');
    // 目标已结束，但 1 天前刚更新过 → 同样不删（14 天内一律留）
    const planClosed = planCleanup(goals, { now: NOW, isActive: () => false, pluginRoot: root });
    assert.deepEqual(planClosed.toDelete.map((one) => one.goalId), []);
    // 执行文档读得出来（本单只负责可读可删）。
    assert.equal(readExecDoc('g-long', root), '# 目标执行文档\n\n- 里程碑 1：还没做\n');
});

test('⑦ 原子写：不留 *.tmp 残留；内容要么旧版要么新版，不出现半截', (t) => {
    const root = tmpPluginRoot(t);
    const payloadA = buildChangelog([DECLARE_ENTRY]);
    const payloadB = buildChangelog([DECLARE_ENTRY, AMEND_ENTRY]);
    const textA = `${payloadA.map((one) => formatChangelogLine(one)).join('\n')}\n`;
    const textB = `${payloadB.map((one) => formatChangelogLine(one)).join('\n')}\n`;
    const dir = path.join(resolveDataDir(root), 'g-atomic');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'changelog.md');

    writeChangelogDoc('g-atomic', payloadA, { pluginRoot: root });
    // ★ 反复交替写：任何一次读到的内容都必须**完整**等于 A 或 B —— 绝不会是半截。
    for (let i = 0; i < 20; i += 1) {
        const payload = i % 2 === 0 ? payloadB : payloadA;
        const written = writeChangelogDoc('g-atomic', payload, { pluginRoot: root });
        assert.equal(written, file);
        const text = fs.readFileSync(file, 'utf8');
        assert.ok(
            text === textA || text === textB,
            `第 ${i + 1} 次写入后内容既不是旧版也不是新版（半截？）：${JSON.stringify(text)}`,
        );
    }
    // 一个 *.tmp 都不许留下。
    const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], `不许留临时文件残留：${leftovers.join(', ')}`);
    // 写失败时：不抛错、如实返回 null、既有的东西一个字都不许坏、也不许留 *.tmp。
    const failRoot = path.join(root, 'fail');
    fs.mkdirSync(path.join(failRoot, 'data'), { recursive: true });
    const blocked = path.join(failRoot, 'data', 'g-x');
    fs.writeFileSync(blocked, '原内容', 'utf8');
    const failed = writeChangelogDoc('g-x', payloadA, { pluginRoot: failRoot, logger: { warn() {} } });
    assert.equal(failed, null, '写不进去必须如实返回 null');
    assert.equal(fs.readFileSync(blocked, 'utf8'), '原内容', '失败不许动既有内容');
    const leftovers2 = fs.readdirSync(path.join(failRoot, 'data')).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers2, [], '失败也不许留临时文件残留');
    // 判定函数本身也是纯的（同一个输入 → 同一个结论）。
    const verdict = decideExpiry({ goalId: 'g-atomic', mtimeMs: NOW - 31 * DAY_MS, execDocMtimeMs: 0 }, { now: NOW });
    assert.equal(verdict.expired, true);
    assert.equal(verdict.reason, 'stale-30d');
});
