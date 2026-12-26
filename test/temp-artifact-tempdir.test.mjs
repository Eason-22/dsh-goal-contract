/**
 * 系统临时目录里的验证脚本临时物（temp-artifact）—— 纯化口径测试（T-C4 / T-C5 的 B 侧）。
 *
 * 钉住（docs/requirements-simplify-20261217.md §2.3.1–§2.3.3）：
 *   · isUnderSystemTempDir / isSystemTempArtifactNote / actionableOpenNotes 正反例；
 *   · 新捕获：os.tmpdir() 下的验证脚本不再新建 temp-artifact note / 欠账（不写账本）；
 *   · captureNote 自身防线：系统临时目录 temp-artifact 返回 {ok:true, skipped:true} 且零写入；
 *     非系统临时目录 / 其它来源照旧写入；
 *   · 历史遗留 open 的此类 note：读侧 open 立即排除；turn-stopping 自动 settle done 留固定理由痕；
 *     原 add 历史仍在；文件仍在也结清（不依赖文件是否删除）；再次 turn-stopping 不重复 settle；
 *   · 对照：普通 note 仍在 open 里。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { apply, captureNote } from '../src/index.js';
import {
    TEMP_DIR_ARTIFACT_CLEAR_REASON,
    actionableOpenNotes,
    isSystemTempArtifactNote,
    isUnderSystemTempDir,
} from '../src/notes.js';
import { createSandboxOnce } from './_dsh-sandbox.mjs';

// 每轮一个 DSH 专用运行根（~/.dsh-scratch/test-runs/dsh-goal-contract/<runId>）：本文件的临时夹具全部落进它的 os-temp，
// 不再逐个手工删；正常退出、断言失败、超时/信号都由共享守卫整根回收，回收失败会写 stderr（不再静默吞错）。
const __dshSandbox = createSandboxOnce({ kind: 'test', owner: 'dsh-goal-contract', label: 'test/temp-artifact-tempdir.test.mjs' });

console.log = () => {};
console.warn = () => {};

const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const TMP = os.tmpdir();

const makeApi = (dir) => {
    const handlers = new Map();
    const ctx = {
        logger: quiet,
        provide: () => {},
        reflect: { get: () => undefined },
        inject: (_deps, cb) => cb({
            tools: { register: () => () => {}, guard: () => () => {} },
            effect: () => {},
        }),
        on: (event, handler) => { handlers.set(event, handler); return () => {}; },
    };
    const service = apply(ctx, { stateDir: dir });
    return {
        dir, handlers, service,
        stopTurn: async (sid) => handlers.get('agent/turn-stopping')({ agent: { session: { id: sid } } }),
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
};

// ── 谓词正反例 ───────────────────────────────────────────────────────────────

test('isUnderSystemTempDir：严格在 tmpDir 之下才 true；相对路径 / 兄弟目录 / 自身 / 坏输入一律 false', () => {
    const tmpDir = path.join(TMP, 'dsh-fake-tmp-0001');
    assert.equal(isUnderSystemTempDir(path.join(tmpDir, 'verify-abc.mjs'), { tmpDir }), true, '★ 目录内的文件 true');
    assert.equal(isUnderSystemTempDir(path.join(tmpDir, 'sub', 'deep', 'x.tmp'), { tmpDir }), true, '★ 子目录 true');
    assert.equal(isUnderSystemTempDir(path.join(`${tmpDir}2`, 'x.mjs'), { tmpDir }), false, '★ 前缀相同的兄弟目录 false');
    assert.equal(isUnderSystemTempDir(tmpDir, { tmpDir }), false, '★ target === tmpDir（不严格在下面）false');
    assert.equal(isUnderSystemTempDir(path.dirname(tmpDir), { tmpDir }), false, '★ 上级目录 false');
    assert.equal(isUnderSystemTempDir('verify-abc.mjs', { tmpDir }), false, '★ 相对路径一律 false（不按 cwd 猜）');
    assert.equal(isUnderSystemTempDir('C:/workspace/docs/x.md', { tmpDir }), false, '★ 工作区绝对路径不在 tmpDir 下 false');
    assert.equal(isUnderSystemTempDir('', { tmpDir }), false);
    assert.equal(isUnderSystemTempDir(null, { tmpDir }), false);
    assert.equal(isUnderSystemTempDir(123, { tmpDir }), false);
    assert.equal(isUnderSystemTempDir(path.join(tmpDir, 'x'), { tmpDir: '' }), false, '★ 坏 tmpDir false');
    assert.equal(isUnderSystemTempDir(path.join(TMP, 'x'), null), true, '★ 坏 options 不抛，按默认 tmpDir 处理');
    // 默认真实 os.tmpdir()。
    assert.equal(isUnderSystemTempDir(path.join(TMP, 'dsh-verify-real.mjs')), true, '★ 默认取 os.tmpdir()');
    assert.equal(isUnderSystemTempDir(path.resolve(process.cwd(), 'src', 'x.tmp')), false, '★ 工作区路径 false');
});

test('isSystemTempArtifactNote：仅 source=temp-artifact 且所有非空路径都在 tmpDir 下才 true', () => {
    const tmpDir = path.join(TMP, 'dsh-fake-tmp-0002');
    const inside = path.join(tmpDir, 'verify-abc.mjs');
    const workspace = path.resolve(process.cwd(), 'docs', 'x.md');
    assert.equal(isSystemTempArtifactNote({ source: 'temp-artifact', cue: { paths: [inside] } }, { tmpDir }), true, '★ 单路径在 tmpDir true');
    assert.equal(isSystemTempArtifactNote({ source: 'temp-artifact', cue: { paths: ['', inside, '  '] } }, { tmpDir }), true, '★ 空 / 空白路径忽略');
    assert.equal(isSystemTempArtifactNote({ source: 'temp-artifact', cue: { paths: [inside, workspace] } }, { tmpDir }), false, '★ 混入工作区路径 false');
    assert.equal(isSystemTempArtifactNote({ source: 'temp-artifact', cue: { paths: [workspace] } }, { tmpDir }), false, '★ 全在工作区 false');
    assert.equal(isSystemTempArtifactNote({ source: 'temp-artifact', cue: { paths: ['', '  '] } }, { tmpDir }), false, '★ 没有非空路径 false');
    assert.equal(isSystemTempArtifactNote({ source: 'temp-artifact', cue: {} }, { tmpDir }), false, '★ 没 paths false');
    assert.equal(isSystemTempArtifactNote({ source: 'user-request', cue: { paths: [inside] } }, { tmpDir }), false, '★ 其它来源即使路径在 tmpDir 也不排除');
    assert.equal(isSystemTempArtifactNote({ source: 'model-promise', cue: { paths: [inside] } }, { tmpDir }), false);
    assert.equal(isSystemTempArtifactNote({ source: 'assumption', cue: { paths: [inside] } }, { tmpDir }), false);
    for (const bad of [null, undefined, [], 'x', 3, { source: 'temp-artifact', cue: null }, { source: 'temp-artifact', cue: { paths: 'x' } }]) {
        assert.equal(isSystemTempArtifactNote(bad, { tmpDir }), false, '★ 坏形状一律 false 不抛');
    }
});

test('actionableOpenNotes：只留可处理的 open 项（排除系统临时目录 temp-artifact），保序不改入参', () => {
    const tmpDir = path.join(TMP, 'dsh-fake-tmp-0003');
    const input = [
        { id: 'a', status: 'open', source: 'temp-artifact', cue: { paths: [path.join(tmpDir, 'x.tmp')] } },   // 排除
        { id: 'b', status: 'done', source: 'user-request', cue: { keywords: ['x'] } },                          // 非 open
        { id: 'c', status: 'open', source: 'user-request', cue: { paths: [path.join(tmpDir, 'y.tmp')] } },       // 非 temp-artifact 保留
        { id: 'd', status: 'open', source: 'temp-artifact', cue: { paths: [path.resolve(process.cwd(), 'x.tmp')] } }, // 工作区保留
        { id: 'e', status: 'open' },                                                                            // 缺省 open source 空保留
    ];
    const snapshot = JSON.stringify(input);
    const out = actionableOpenNotes(input, { tmpDir });
    assert.deepEqual(out.map((one) => one.id), ['c', 'd', 'e'], '★ 仅排除系统临时目录的 temp-artifact，顺序保持');
    assert.equal(JSON.stringify(input), snapshot, '★ 不改入参');
    assert.deepEqual(actionableOpenNotes(null), []);
    assert.deepEqual(actionableOpenNotes('x'), []);
    assert.equal(TEMP_DIR_ARTIFACT_CLEAR_REASON, '系统临时目录里的验证脚本不是待办，自动结清留痕', '★ 结清理由逐字固定');
});

// ── 新捕获不创建 ─────────────────────────────────────────────────────────────

test('captureNote 防线：source=temp-artifact 且全部路径在 os.tmpdir() 下 ⇒ {ok:true,skipped:true} 且零账本写入', async () => {
    const dir = fs.mkdtempSync(path.join(TMP, 'dsh-tempdir-capture-'));
    const api = makeApi(dir);
    try {
        const tmpFile = path.join(TMP, `dsh-verify-${process.pid}.tmp`);
        const skipped = await captureNote({
            notes: api.service.notes,
            ledger: api.service.ledger,
            sessionId: 's-tempdir-skip',
            text: '验证脚本还在临时目录里',
            cue: { paths: [tmpFile] },
            source: 'temp-artifact',
            logger: quiet,
        });
        assert.deepEqual(skipped, { ok: true, skipped: true }, '★ 不写账本、无 noteId、不抛错');
        const history = await api.service.ledger.history('s-tempdir-skip');
        assert.equal(history.filter((entry) => entry.kind === 'note').length, 0, '★ 零 note 账本条目');
        assert.equal(history.some((entry) => entry.kind === 'owe' || entry.kind === 'debt'), false, '★ 零欠账条目');

        // 对照：同一来源但路径在工作区（不在 os.tmpdir() 下）⇒ 照旧写入。
        const workspacePath = path.resolve(process.cwd(), 'proof.tmp');
        const kept = await captureNote({
            notes: api.service.notes,
            ledger: api.service.ledger,
            sessionId: 's-tempdir-control-workspace',
            text: '工作区里的临时脚本还没删',
            cue: { paths: [workspacePath] },
            source: 'temp-artifact',
            logger: quiet,
        });
        assert.equal(kept.ok, true);
        assert.equal(kept.skipped, undefined);
        assert.ok(typeof kept.noteId === 'string' && kept.noteId !== '', '★ 工作区路径照旧记 note');
        const controlNotes = await api.service.notes.list('s-tempdir-control-workspace');
        const note = controlNotes.find((one) => one.source === 'temp-artifact');
        assert.ok(note, '★ 工作区 temp-artifact note 存在');
        assert.deepEqual(note.cue.paths, [workspacePath]);

        // 对照：非 temp-artifact 来源即使路径在 tmpdir 下也不跳过（用户明确要求记的照记）。
        const userNote = await captureNote({
            notes: api.service.notes,
            ledger: api.service.ledger,
            sessionId: 's-tempdir-control-user',
            text: '用户要求记住临时目录里这份文件',
            cue: { paths: [path.join(TMP, 'user-asked.tmp')] },
            source: 'user-request',
            logger: quiet,
        });
        assert.equal(userNote.ok, true);
        assert.equal(userNote.skipped, undefined, '★ 非 temp-artifact 来源不适用跳过');
        assert.ok((await api.service.notes.open('s-tempdir-control-user')).some((one) => one.id === userNote.noteId));
    } finally {
        api.cleanup();
    }
});

test('turn-stopping 新捕获：os.tmpdir() 下仍存在的验证脚本不创建 note / 欠账（其它候选不受影响）', async () => {
    const dir = fs.mkdtempSync(path.join(TMP, 'dsh-tempdir-turn-'));
    const tmpFile = path.join(TMP, `dsh-verify-script-${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(tmpFile, '// verify script\n', 'utf8');
    const api = makeApi(dir);
    const sid = 's-tempdir-new-capture';
    try {
        await api.handlers.get('tools/pre-execute')({
            name: 'write',
            args: { file_path: tmpFile },
            agent: { session: { id: sid } },
        }, async () => undefined);
        await api.stopTurn(sid);
        const history = await api.service.ledger.history(sid);
        const noteEntries = history.filter((entry) => entry.kind === 'note');
        assert.equal(noteEntries.some((entry) => {
            const paths = Array.isArray(entry?.note?.cue?.paths) ? entry.note.cue.paths : [];
            return paths.some((one) => String(one).includes(path.basename(tmpFile)));
        }), false, '★ 系统临时目录里的验证脚本不创建 temp-artifact note');
        assert.equal(noteEntries.some((entry) => entry?.note?.source === 'temp-artifact'), false, '★ 没有 temp-artifact note');
        const owed = history.filter((entry) => entry.kind === 'owe' || entry.kind === 'debt');
        assert.equal(owed.some((entry) => JSON.stringify(entry).includes(path.basename(tmpFile))), false, '★ 也不写欠账');
        assert.equal(fs.existsSync(tmpFile), true, '★ 文件本身不被删（只是不当待办）');
    } finally {
        fs.rmSync(tmpFile, { force: true });
        api.cleanup();
    }
});

// ── 历史遗留：读侧排除 / 自动结清留痕 / 不重复 ────────────────────────────────

test('历史遗留 open 的 temp-artifact note：open 列表立即排除；turn-stopping 自动 settle done 留固定理由痕；不重复 settle', async () => {
    const dir = fs.mkdtempSync(path.join(TMP, 'dsh-tempdir-legacy-'));
    // 文件**仍在磁盘上**：它不是待办，不依赖「文件已删」才结清。
    const tmpFile = path.join(TMP, `dsh-legacy-verify-${process.pid}-${Date.now()}.mjs`);
    fs.writeFileSync(tmpFile, '// legacy verify\n', 'utf8');
    const api = makeApi(dir);
    const sid = 's-tempdir-legacy';
    try {
        // ① 预置历史账本：一条系统临时目录 temp-artifact open note + 一条普通 open note。
        await api.service.ledger.append({
            goalId: sid, revision: 1, at: 1000, kind: 'note', reason: '历史捕获', by: 'model',
            note: {
                id: 'n01-tempdir', event: 'add', text: '本会话写过的临时文件还在：验证脚本',
                cue: { paths: [tmpFile], at: '收尾时' }, status: 'open', source: 'temp-artifact',
                fingerprint: 'fp-tempdir',
            },
        });
        await api.service.ledger.append({
            goalId: sid, revision: 1, at: 1100, kind: 'note', reason: '普通备忘', by: 'model',
            note: {
                id: 'n02-real', event: 'add', text: '回头把导出补上',
                cue: { keywords: ['导出'] }, status: 'open', source: 'user-request',
                fingerprint: 'fp-real',
            },
        });
        // ② 读侧立即排除：未结清单（open）不含 temp-dir 项；普通 note 仍在。
        const openBefore = await api.service.notes.open(sid);
        assert.equal(openBefore.some((one) => one.id === 'n01-tempdir'), false, '★ open 列表立即排除（即使还没结清）');
        assert.equal(openBefore.some((one) => one.id === 'n02-real'), true, '★ 普通 note 仍在 open');
        // 纯函数对照：同一份 list 走 actionableOpenNotes 也是同样结果。
        const listedBefore = await api.service.notes.list(sid);
        assert.equal(actionableOpenNotes(listedBefore).some((one) => one.id === 'n01-tempdir'), false);
        assert.equal(isSystemTempArtifactNote(listedBefore.find((one) => one.id === 'n01-tempdir')), true);

        // ③ turn-stopping：自动结清留痕（固定理由），原 add 历史仍在。
        await api.stopTurn(sid);
        let history = await api.service.ledger.history(sid);
        const settles = () => history.filter((entry) => entry.kind === 'note' && entry.note?.id === 'n01-tempdir' && entry.note?.event === 'settle');
        assert.equal(settles().length, 1, '★ 追加了一条 settle 事件');
        assert.equal(settles()[0].note.status, 'done');
        assert.equal(settles()[0].note.reason, TEMP_DIR_ARTIFACT_CLEAR_REASON, '★ 理由为固定文案');
        assert.ok(history.some((entry) => entry.kind === 'note' && entry.note?.id === 'n01-tempdir' && entry.note?.event === 'add'), '★ 原 add 历史仍在（append-only）');
        assert.ok(history.some((entry) => entry.kind === 'note' && entry.note?.id === 'n02-real' && entry.note?.event === 'add'), '★ 普通 note 未被误结清');
        assert.equal(history.some((entry) => entry.kind === 'note' && entry.note?.id === 'n02-real' && entry.note?.event === 'settle'), false, '★ 普通 note 不自动结清');

        // ④ 再跑一次 turn-stopping：不重复 settle。
        await api.stopTurn(sid);
        history = await api.service.ledger.history(sid);
        assert.equal(settles().length, 1, '★ 已结清的不重复 settle（settle 记录仍只有一条）');

        // ⑤ 结清后 open 仍不含；done 视图能查到留痕（status 读侧见 A 侧测试；这里用 list 归约确认状态）。
        const openAfter = await api.service.notes.open(sid);
        assert.equal(openAfter.some((one) => one.id === 'n01-tempdir'), false);
        assert.equal(openAfter.some((one) => one.id === 'n02-real'), true);
        const listedAfter = await api.service.notes.list(sid);
        const closed = listedAfter.find((one) => one.id === 'n01-tempdir');
        assert.equal(closed?.status, 'done', '★ 结清后归约状态 done 可查留痕');
        assert.equal(closed?.reason, TEMP_DIR_ARTIFACT_CLEAR_REASON);
    } finally {
        fs.rmSync(tmpFile, { force: true });
        api.cleanup();
    }
});
