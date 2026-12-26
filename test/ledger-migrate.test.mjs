/**
 * 账本**一次性迁移**（`domainLedgerPort` 路径 C：分片优先 + 迁移）的用例。
 *
 * ★ 这单（S2b）要证明三件事：
 *   1. 整本 `ledger.json` 能被一次性拆成分片目录（**一个目标一个 `.jsonl`**），内容一致，
 *      而且**原文件一个字节都不动**（它变成**迁移前的冻结快照**，不是回退办法）；
 *   2. 迁移**幂等**：判据只有「`ledger/` 目录在不在」，第二次调用不再迁移（文件数、mtime 都不变）；
 *   3. 迁移**失败也不破坏现状**：账本坏了就退回文件账本（`kind === 'file'`），不抛错、不删原文件。
 *
 * ⚠ 本文件**不写命名辅助函数**（图谱闸按「新增函数」授权，测试里的辅助函数也会被
 *   算成未授权的 fn_added）——一律用内联表达式与常量。
 *
 * ⚠ 本文件**只用临时目录**（`os.tmpdir()` 下的 mkdtemp），绝不碰真实账本目录
 *   `C:/Users/Administrator/.dsh/storages/dsh-goal-contract/`。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { domainLedgerPort, encodeGoalId } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/ledger-migrate.test.mjs' });

test('迁移：ledger/ 不在 + 整本 ledger.json 在 ⇒ 拆成分片，内容一致，原文件保留', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        const original = {
            g1: [{ kind: 'declare', n: 1 }, { kind: 'amend', n: 2 }],
            g2: [{ kind: 'declare', n: 3 }],
            g3: [], // ★ 空数组：迁移后这个目标不能凭空消失
            '中文 目标/带斜杠': [{ kind: 'declare', n: 4 }], // ★ 目标 id 要过编码
        };
        const ledgerFile = path.join(stateDir, 'ledger.json');
        fs.writeFileSync(ledgerFile, JSON.stringify(original), 'utf8');
        const before = fs.readFileSync(ledgerFile);

        const port = domainLedgerPort({}, { stateDir, logger: { warn() {} } });

        // ★ 后端换成分片了
        assert.equal(port.kind, 'shard');

        const shardDir = path.join(stateDir, 'ledger');
        assert.ok(fs.existsSync(shardDir), '迁移后必须有 ledger 目录');
        const names = fs.readdirSync(shardDir);
        assert.equal(names.length, Object.keys(original).length, '一个目标一个分片文件');
        assert.ok(names.every((name) => name.endsWith('.jsonl')), '分片文件都得是 .jsonl');

        // ★ 逐个目标比对内容（条目数 + 每一条）
        for (const [goalId, entries] of Object.entries(original)) {
            const file = path.join(shardDir, `${encodeGoalId(goalId)}.jsonl`);
            assert.ok(fs.existsSync(file), `缺少分片文件：${goalId}`);
            const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
            assert.equal(lines.length, entries.length, `${goalId} 的条目数必须一致`);
            assert.deepEqual(
                lines.map((line) => JSON.parse(line)),
                entries,
                `${goalId} 的内容必须一致`,
            );
        }

        // ★ 迁移前后目标数一致（`listGoalIds()` 数量不变）
        const ids = await port.listGoalIds();
        assert.equal(ids.length, Object.keys(original).length, '迁移前后目标数必须一致');
        assert.deepEqual([...ids].sort(), Object.keys(original).sort());

        // ★ 原文件一个字节都没动（它变成迁移前的冻结快照，不是回退办法）
        assert.ok(fs.existsSync(ledgerFile), '原 ledger.json 必须还在');
        assert.deepEqual(fs.readFileSync(ledgerFile), before, '原 ledger.json 内容不许变');
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

test('迁移幂等：ledger/ 已在 ⇒ 再调用一次不再迁移（文件数、mtime 都不变）', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        fs.writeFileSync(
            path.join(stateDir, 'ledger.json'),
            JSON.stringify({ g1: [{ n: 1 }], g2: [{ n: 2 }] }),
            'utf8',
        );
        domainLedgerPort({}, { stateDir, logger: { warn() {} } });

        const shardDir = path.join(stateDir, 'ledger');
        const before = fs
            .readdirSync(shardDir)
            .map((name) => [name, fs.statSync(path.join(shardDir, name)).mtimeMs]);
        const ledgerMtime = fs.statSync(path.join(stateDir, 'ledger.json')).mtimeMs;

        // ★ 等一会儿再调：保证「没重写」不是因为同一毫秒的巧合
        await delay(30);

        const port = domainLedgerPort({}, { stateDir, logger: { warn() {} } });
        assert.equal(port.kind, 'shard');

        const after = fs
            .readdirSync(shardDir)
            .map((name) => [name, fs.statSync(path.join(shardDir, name)).mtimeMs]);
        assert.equal(after.length, before.length, '文件数不许变');
        assert.deepEqual(after.map((item) => item[0]), before.map((item) => item[0]), '文件名不许变');
        assert.deepEqual(
            after.map((item) => item[1]),
            before.map((item) => item[1]),
            'mtime 不许变（= 没重写）',
        );
        assert.equal(
            fs.statSync(path.join(stateDir, 'ledger.json')).mtimeMs,
            ledgerMtime,
            '原 ledger.json 也不许被改',
        );
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

test('迁移失败：ledger.json 坏了 / 缺字段 ⇒ 回退文件账本，不抛错、不删原文件', async () => {
    // 三种坏法：不是合法 JSON / 顶层不是对象 / 某个目标的值不是数组（缺「记录数组」这一层）
    for (const bad of ['{ 这不是 JSON', '[]', JSON.stringify({ g1: { n: 1 } })]) {
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
        try {
            const ledgerFile = path.join(stateDir, 'ledger.json');
            fs.writeFileSync(ledgerFile, bad, 'utf8');
            const warns = [];
            const port = domainLedgerPort(
                {},
                {
                    stateDir,
                    logger: {
                        warn(message) {
                            warns.push(message);
                        },
                    },
                },
            );

            assert.equal(port.kind, 'file', `坏账本必须回退到文件账本：${bad}`);
            assert.equal(warns.length, 1, '回退只 warn 一次（不许刷屏）');
            assert.ok(fs.existsSync(ledgerFile), '原文件不许被删');
            assert.equal(fs.readFileSync(ledgerFile, 'utf8'), bad, '原文件不许被改');
            assert.deepEqual(
                fs.readdirSync(stateDir),
                ['ledger.json'],
                '迁移失败不许留下 ledger 目录或临时目录',
            );

            // ★ 回退后的文件账本照样能读出原来那份（现状没被破坏）
            const entries = await port.load('g1');
            assert.deepEqual(entries, [], '回退后读的是原文件账本（坏内容读不出是正常的）');
        } finally {
            fs.rmSync(stateDir, { recursive: true, force: true });
        }
    }
});

test('全新安装：ledger/ 与 ledger.json 都不在 ⇒ 分片后端（空账本）', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        const port = domainLedgerPort({}, { stateDir, logger: { warn() {} } });

        assert.equal(port.kind, 'shard', '两个都不在 ⇒ 直接上分片后端（等价新装）');
        assert.deepEqual(await port.listGoalIds(), [], '新装必须是空账本');
        assert.equal(fs.existsSync(path.join(stateDir, 'ledger.json')), false, '不许凭空造出 ledger.json');

        const shardDir = path.join(stateDir, 'ledger');
        // 分片目录在第一次 append 之前还不存在 —— 有的话也必须是空的
        if (fs.existsSync(shardDir)) {
            assert.deepEqual(fs.readdirSync(shardDir), [], '新装的 ledger 目录必须是空的');
        }

        // ★ 而且这个空账本是真能写的（不是只返回一个壳）
        await port.append('g1', { kind: 'declare', n: 1 });
        assert.ok(fs.existsSync(path.join(shardDir, 'g1.jsonl')), '空账本第一次 append 要落盘');
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

test('空账本（ledger.json 是 {}）不是「损坏」⇒ 迁移成空分片目录，原文件仍保留', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        const ledgerFile = path.join(stateDir, 'ledger.json');
        fs.writeFileSync(ledgerFile, JSON.stringify({}), 'utf8');

        const port = domainLedgerPort({}, { stateDir, logger: { warn() {} } });

        assert.equal(port.kind, 'shard', '形状合法的空账本迁移成功 ⇒ 分片后端');
        assert.deepEqual(await port.listGoalIds(), [], '空账本迁移后还是空账本');
        assert.ok(fs.existsSync(ledgerFile), '原 ledger.json 仍保留');
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

// ── 复核打回后的补充用例（2026-11-15）：告警不许教人做会静默丢数据的操作 ─────────

test('迁移告警：文案不许再把「删掉 ledger/ 目录」说成回退办法（那会用旧快照覆盖现有数据）', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        fs.writeFileSync(
            path.join(stateDir, 'ledger.json'),
            JSON.stringify({ g1: [{ n: 1 }] }),
            'utf8',
        );

        const warns = [];
        domainLedgerPort({}, { stateDir, logger: { warn(message) { warns.push(String(message)); } } });

        const migrationWarn = warns.find((line) => line.includes('迁移成分片账本'));
        assert.ok(migrationWarn, '迁移成功必须有一条告警');
        assert.ok(migrationWarn.includes('不要删除'), '告警要写明「不要删除 ledger/ 目录」');
        assert.ok(migrationWarn.includes('旧快照'), '告警要点明旧快照');
        assert.ok(migrationWarn.includes('覆盖'), '告警要点明覆盖后果');
        assert.ok(migrationWarn.includes('丢数据'), '告警要点明会丢数据');
        assert.ok(!migrationWarn.includes('回退只需删'), '告警不许再出现「回退只需删掉」这种危险表述');
        assert.ok(
            !warns.some((line) => line.includes('回退只需删')),
            '整条告警链都不许出现「回退只需删掉」',
        );
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

test('删掉 ledger/ 目录后重建端口 ⇒ 用迁移前的旧快照重建（迁移后的写入会丢），但必须明确告警', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        fs.writeFileSync(
            path.join(stateDir, 'ledger.json'),
            JSON.stringify({ g1: [{ n: 1 }] }),
            'utf8',
        );

        const port = domainLedgerPort({}, { stateDir, logger: { warn() {} } });
        assert.equal(port.kind, 'shard');
        assert.deepEqual(await port.load('g1'), [{ n: 1 }]);

        // ★ 迁移之后又写了一条 —— 这条只存在于分片文件里
        await port.append('g1', { n: 2 });
        assert.deepEqual(await port.load('g1'), [{ n: 1 }, { n: 2 }]);

        // ⚠ 删掉 ledger/ 目录（= 用户以为的「回退」）⇒ 端口会用迁移前的旧快照重建
        fs.rmSync(path.join(stateDir, 'ledger'), { recursive: true, force: true });

        const warns = [];
        const port2 = domainLedgerPort({}, { stateDir, logger: { warn(message) { warns.push(String(message)); } } });
        assert.equal(port2.kind, 'shard');

        // ★ 物理事实：旧快照里没有第 2 条 ⇒ 它没了。
        //   （规格禁止写标记文件 ⇒ 无标记就无法分辨「首次迁移」与「目录被删」，所以只能靠告警提醒）
        assert.deepEqual(
            await port2.load('g1'),
            [{ n: 1 }],
            '删掉分片目录后只剩迁移前的旧快照内容',
        );

        // ★ 但绝不能静默：必须明确告警「旧快照覆盖 / 迁移后的写入会丢」
        const migrationWarn = warns.find((line) => line.includes('迁移成分片账本'));
        assert.ok(migrationWarn, '重建时必须有迁移告警');
        assert.ok(migrationWarn.includes('旧快照'), '告警要点明旧快照');
        assert.ok(migrationWarn.includes('覆盖'), '告警要点明覆盖后果');
        assert.ok(migrationWarn.includes('丢数据'), '告警要点明会丢数据');
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

test('分片目录被清空（0 个 .jsonl）而旧账本仍非空 ⇒ 必须告警（不许静默丢数据）', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        fs.writeFileSync(
            path.join(stateDir, 'ledger.json'),
            JSON.stringify({ g1: [{ n: 1 }] }),
            'utf8',
        );
        // 分片目录在，但里面被清空了
        fs.mkdirSync(path.join(stateDir, 'ledger'), { recursive: true });

        const warns = [];
        const port = domainLedgerPort({}, { stateDir, logger: { warn(message) { warns.push(String(message)); } } });

        // ★ 判据不变：「ledger/ 目录在不在」仍是唯一判据 ⇒ 仍然是分片后端
        assert.equal(port.kind, 'shard', 'ledger/ 在 ⇒ 仍按已迁移处理');
        assert.ok(
            warns.some((line) => line.includes('分片目录为空')),
            '空分片目录 + 非空旧账本必须告警',
        );
        assert.ok(
            warns.some((line) => line.includes('非空')),
            '告警要说明旧账本文件仍存在且非空',
        );
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});

test('迁移启动时清理上次崩掉留下的孤儿临时目录', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
    try {
        fs.writeFileSync(
            path.join(stateDir, 'ledger.json'),
            JSON.stringify({ g1: [{ n: 1 }] }),
            'utf8',
        );
        const orphan = path.join(stateDir, '.ledger.migrating-orphan-1');
        fs.mkdirSync(orphan, { recursive: true });
        fs.writeFileSync(path.join(orphan, 'g1.jsonl'), '{"half":true}\n', 'utf8');

        const warns = [];
        const port = domainLedgerPort({}, { stateDir, logger: { warn(message) { warns.push(String(message)); } } });

        assert.equal(port.kind, 'shard');
        assert.equal(fs.existsSync(orphan), false, '孤儿临时目录必须被清掉');
        assert.ok(
            warns.some((line) => line.includes('清理了 1 个')),
            '告警里要说明清理了几个孤儿临时目录',
        );
        // ★ 清理没污染迁移结果
        assert.deepEqual(await port.load('g1'), [{ n: 1 }]);
    } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
    }
});
