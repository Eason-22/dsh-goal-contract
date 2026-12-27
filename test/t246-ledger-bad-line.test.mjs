/**
 * ★★★ t246：账本**坏行** —— 跳过坏行、保住其余，并且**点名**（行号 / 原因）。
 *
 * ── 病根（2026-12-12 审计确认）────────────────────────────────────────────
 *   ① 读：分片账本里**任何一行** JSON 解析不了 ⇒ 整份按「读不出来」处理（`return []`）
 *      ⇒ 这个目标的**整本历史**（契约 / 里程碑 / accept）读成「不存在」。
 *      而坏行只可能是**一次写崩了留下的半截行** —— 为半截行丢掉另外几千行，
 *      是用一行坏的代价换掉整本历史。
 *   ② 写：分片是**纯追加**（`appendFile`），没有「临时文件 + rename」⇒
 *      崩在写一半会留下**半截行**；不收尾的话，下一条记录会**粘**在那半截行后面
 *      ⇒ 两条一起变成坏行。
 *
 * ── 这份文件钉什么 ────────────────────────────────────────────────────────
 *   ① 塞一行坏 JSON ⇒ **其余记录照常读出**（读数：坏行数 / 可读条数）；
 *   ② 坏行在日志里**被点名**（行号 + 原因），不许静默；
 *   ③ 写入侧收尾：上一行是半截行时，追加**不许**把它粘住；
 *   ④ 「改坏必红」：把修法撤掉（退回「一行坏 ⇒ 整份作废」/ 撤掉点名），
 *      同一份判据必须当场判它不合格。
 *
 * ★ 用户侧（用户说的话）行为**一个字都不许变** —— 本次只动账本分片的读写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { shardLedgerPort, parseLedgerJsonl } from '../src/ledger.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/t246-ledger-bad-line.test.mjs' });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');

/** 临时目录（每条用例一个，绝不碰真账本目录）。 */
const tmpDir = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `dsh-t246-${label}-`));

/** 把 `src/` 整份复制到临时目录（变异用；不碰真仓库文件）。 */
const copySrcForMutation = () => {
    const dir = tmpDir('mut');
    fs.cpSync(SRC, path.join(dir, 'src'), { recursive: true });
    return dir;
};

// ══ ① 坏行跳过、其余照常读出 ═══════════════════════════════════════════════

test('★★★ t246：分片里塞一行坏 JSON ⇒ 其余记录照常读出（坏行 1 / 可读 N）', async () => {
    const dir = tmpDir('skip');
    try {
        const warnings = [];
        const shard = shardLedgerPort({ dir, logger: { warn: (m) => warnings.push(String(m)) } });
        fs.mkdirSync(dir, { recursive: true });
        // 三条好记录 + **一条坏行**（夹在中间）。
        fs.writeFileSync(
            path.join(dir, 'g1.jsonl'),
            [
                JSON.stringify({ kind: 'declare', revision: 1 }),
                '{ 这不是合法 JSON',
                JSON.stringify({ kind: 'accept', revision: 2 }),
                JSON.stringify({ kind: 'amend', revision: 3 }),
                '',
            ].join('\n'),
            'utf8',
        );

        const entries = await shard.load('g1');
        // ★ 读数：坏行 1 条、可读 3 条（旧口径是 0 条 —— 整本历史读成不存在）。
        assert.equal(entries.length, 3, '★★ 坏行跳过，其余三条必须照常读出（旧口径是 0）');
        assert.deepEqual(
            entries.map((one) => one.kind),
            ['declare', 'accept', 'amend'],
            '★★ 读出来的必须是剩下的三条（顺序不变）',
        );
        assert.ok(
            !entries.some((one) => typeof one === 'string' || one === null || one === undefined),
            '★★ 坏行不许以「半个对象」的形式混进来',
        );

        // ★ 坏行必须**被点名**（行号 + 原因），不许静默。
        assert.equal(warnings.length, 1, '★★ 坏行必须 warn 一次（不许静默丢）');
        const message = warnings[0];
        assert.match(message, /第 2 行/u, `★★ 告警必须点名行号（实际：${message}）`);
        assert.match(message, /g1\.jsonl/u, `★★ 告警必须点名是哪个文件（实际：${message}）`);
        assert.match(message, /JSON/u, `★★ 告警必须说清原因（实际：${message}）`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t246：坏行在**第一行 / 最后一行**也照样跳（其余照常读出）', async () => {
    const dir = tmpDir('edge');
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'head.jsonl'), '{ 坏行\n{"kind":"a"}\n', 'utf8');
        fs.writeFileSync(path.join(dir, 'tail.jsonl'), '{"kind":"a"}\n{ 坏行\n', 'utf8');

        assert.deepEqual(
            (await shard.load('head')).map((one) => one.kind),
            ['a'],
            '★★ 坏行在第一行 ⇒ 后面的记录照常读出',
        );
        assert.deepEqual(
            (await shard.load('tail')).map((one) => one.kind),
            ['a'],
            '★★ 坏行在最后一行 ⇒ 前面的记录照常读出',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t246：**整份**都是坏行 ⇒ 读出 0 条（但仍逐行点名，不静默）', async () => {
    const dir = tmpDir('allbad');
    try {
        const warnings = [];
        const shard = shardLedgerPort({ dir, logger: { warn: (m) => warnings.push(String(m)) } });
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'g.jsonl'), '{ 坏\n{ 也坏\n', 'utf8');

        assert.deepEqual(await shard.load('g'), [], '★★ 整份坏 ⇒ 读出 0 条');
        assert.equal(warnings.length, 2, '★★ 两条坏行 ⇒ 点名两次（每条一行）');
        assert.match(warnings[0], /第 1 行/u, '★★ 第一条点名第 1 行');
        assert.match(warnings[1], /第 2 行/u, '★★ 第二条点名第 2 行');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t246：snapshotSync 与 load **同一套读法、同一句告警**（不是两条路）', async () => {
    const dir = tmpDir('snap');
    try {
        const warnings = [];
        const shard = shardLedgerPort({ dir, logger: { warn: (m) => warnings.push(String(m)) } });
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'g1.jsonl'), '{"kind":"a"}\n{ 坏行\n{"kind":"b"}\n', 'utf8');

        const snapshot = shard.snapshotSync();
        assert.deepEqual(
            (snapshot.g1 ?? []).map((one) => one.kind),
            ['a', 'b'],
            '★★ 快照路径也必须跳过坏行、保住其余',
        );
        assert.equal(warnings.length, 1, '★★ 快照也必须点名坏行');
        assert.match(warnings[0], /第 2 行/u, '★★ 快照的告警也要点名行号');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t246：parseLedgerJsonl 是**唯一的**解析入口（读数：坏行数 / 可读条数）', () => {
    const text = ['{"kind":"a"}', '{ 坏', '{"kind":"b"}', '   ', '{"kind":"c"}'].join('\n');
    const seen = [];
    const { entries, badLines } = parseLedgerJsonl(text, { onBadLine: (info) => seen.push(info) });
    assert.equal(entries.length, 3, '★ 可读条数 = 3（空行不算）');
    assert.equal(badLines.length, 1, '★ 坏行数 = 1');
    assert.deepEqual(seen, badLines, '★ onBadLine 收到的与 badLines 一致');
    assert.equal(badLines[0].line, 2, '★ 坏行的行号 = 2（从 1 起）');
    assert.ok(String(badLines[0].reason).length > 0, '★ 坏行必须带原因');
});

// ══ ② 写入侧：上一行是半截行时，追加不许把它粘住 ═══════════════════════════

test('★★★ t246：上一行是半截行（没有换行）⇒ 追加**不许**把它粘住（两条不许一起坏）', async () => {
    const dir = tmpDir('torn');
    try {
        const shard = shardLedgerPort({ dir, logger: { warn() {} } });
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'g1.jsonl');
        // 模拟「崩在写一半」：半截行 + 没有行尾换行。
        fs.writeFileSync(file, '{"kind":"a"}\n{"kind":"half', 'utf8');

        await shard.append('g1', { kind: 'b' });

        const raw = fs.readFileSync(file, 'utf8');
        // ★ 半截行 = `{"kind":"half`（**没有收尾引号**，模拟写崩了）。
        //   收尾之后它必须**独占一行**（后面紧跟换行）⇒ 下一条记录不会被粘上去。
        assert.match(raw, /\{"kind":"half\n/u, '★★ 半截行必须被**收尾**（补一个换行），不许被下一条粘住');
        assert.match(raw, /\n\{"kind":"b"\}\n$/u, '★★ 新记录必须**另起一行**（不许与半截行同处一行）');
        const entries = await shard.load('g1');
        assert.deepEqual(
            entries.map((one) => one.kind),
            ['a', 'b'],
            '★★ 收尾后：半截行被跳过（读出时点名），新记录**完整**读出',
        );
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ══ ③「改坏必红」：撤掉修法 ⇒ 同一份判据必须判它不合格 ══════════════════════

test('★★★ t246 改坏必红：把读法退回「一行坏 ⇒ 整份作废」⇒ 判据必须判它不合格', async () => {
    const dir = copySrcForMutation();
    try {
        const target = path.join(dir, 'src', 'ledger.js');
        const source = fs.readFileSync(target, 'utf8');
        // ★ 变异：把「跳过坏行、其余照常读出」改回**旧口径**（一行坏 ⇒ 整份 []）。
        //   ★ 锚点包含 T1 新加的**读缓存**那两行（解析完进缓存）——
        //     改动 `load` 的读法时锚点要跟着改（否则这条用例会因为「锚点不存在」而红）。
        const marker = '                const { entries } = parseLedgerJsonl(text, {\n'
            + '                    onBadLine: (info) => warnBadLedgerLine(logger, file, info),\n'
            + '                });\n'
            + '                // ★★★ T1：解析出来的结果**进缓存**（下一次同一个分片只 stat）。\n'
            + '                shardCache.set(file, { key, entries });\n'
            + '                return entries;';
        assert.ok(source.includes(marker), '★ 变异锚点必须存在（load 里的读法那几行）');
        const mutated = source.replace(marker,
            '                const { entries, badLines } = parseLedgerJsonl(text, {\n'
            + '                    onBadLine: (info) => warnBadLedgerLine(logger, file, info),\n'
            + '                });\n'
            + '                return badLines.length > 0 ? [] : entries;');
        fs.writeFileSync(target, mutated, 'utf8');
        const mutatedModule = await import(pathToFileURL(target).href);

        // ★ 同一份判据跑在**变异体**上：必须判它不合格（读不出那三条 = 整本历史作废）。
        const work = tmpDir('mut-run');
        try {
            const shard = mutatedModule.shardLedgerPort({ dir: work, logger: { warn() {} } });
            fs.mkdirSync(work, { recursive: true });
            fs.writeFileSync(path.join(work, 'g1.jsonl'),
                '{"kind":"declare"}\n{ 坏\n{"kind":"accept"}\n', 'utf8');
            const entries = await shard.load('g1');
            assert.equal(
                entries.length,
                0,
                '★★ 变异体（旧口径）会把整本历史读成 0 条 ⇒ 证明本文件的第一条判据**有牙齿**'
                + '（真代码读到 3 条，撤掉修法就变成 0 条）',
            );
        } finally {
            fs.rmSync(work, { recursive: true, force: true });
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('★★★ t246 改坏必红：把「点名」撤掉（静默跳过）⇒ 判据必须判它不合格', async () => {
    const dir = copySrcForMutation();
    try {
        const target = path.join(dir, 'src', 'ledger.js');
        const source = fs.readFileSync(target, 'utf8');
        // ★ 变异：解析照旧跳过坏行，但**不点名**（静默）。
        const marker = '            if (onBadLine) onBadLine(info);';
        assert.ok(source.includes(marker), '★ 变异锚点必须存在（坏行的点名那一行）');
        fs.writeFileSync(target, source.replace(marker, '            // 变异：静默跳过（不点名）'), 'utf8');
        const mutatedModule = await import(pathToFileURL(target).href);

        const work = tmpDir('mut-silent');
        try {
            const warnings = [];
            const shard = mutatedModule.shardLedgerPort({ dir: work, logger: { warn: (m) => warnings.push(String(m)) } });
            fs.mkdirSync(work, { recursive: true });
            fs.writeFileSync(path.join(work, 'g1.jsonl'), '{"kind":"a"}\n{ 坏\n{"kind":"b"}\n', 'utf8');
            const entries = await shard.load('g1');
            assert.equal(entries.length, 2, '★ 变异体仍然读出两条（数据没丢）');
            assert.equal(
                warnings.length,
                0,
                '★★ 变异体（静默跳过）一条 warn 都不发 ⇒ 证明本文件的「点名」判据**有牙齿**'
                + '（真代码点名一次，撤掉就变成 0 次）',
            );
        } finally {
            fs.rmSync(work, { recursive: true, force: true });
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
